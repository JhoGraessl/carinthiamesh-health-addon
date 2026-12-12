'use strict';

const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const express = require('express');
const mqtt = require('mqtt');
const Database = require('better-sqlite3');
const { version: APP_VERSION } = require('./package.json');

// ---------------------------------------------------------------------------
// Configuration via Environment Variables
// ---------------------------------------------------------------------------
const CONFIG = {
  port: parseInt(process.env.PORT || '3080', 10),
  mqttUrl: process.env.MQTT_URL || 'mqtt://10.110.100.121:1883',
  mqttUser: process.env.MQTT_USER || '',
  mqttPass: process.env.MQTT_PASS || '',
  mqttTopic: process.env.MQTT_TOPIC || 'carinthiamesh/health/#',
  dbPath: process.env.DB_PATH || './data/health.db',
  retentionDays: Math.max(35, parseInt(process.env.RETENTION_DAYS || '35', 10)),
  githubRepo: (process.env.GITHUB_REPO || '').trim(),
  githubToken: (process.env.GITHUB_TOKEN || '').trim(),
};

// ---------------------------------------------------------------------------
// Web-Flasher Board Definitions (extensible)
// ---------------------------------------------------------------------------
const DEFAULT_BOARDS = [
  {
    id: 'heltec_v3',
    name: 'Heltec WiFi LoRa 32 V3',
    chip: 'ESP32-S3',
    manufacturer: 'Heltec',
    features: 'OLED · Status-LED · ADC',
    assetPattern: 'heltec_v3',
    flashSize: '8MB',
    tested: true,
    otaTested: false,
    offset: 0,
  },
  {
    id: 'heltec_v4',
    name: 'Heltec WiFi LoRa 32 V4',
    chip: 'ESP32-S3',
    manufacturer: 'Heltec',
    features: 'OLED · PA/FEM · ADC',
    assetPattern: 'heltec_v4',
    flashSize: '8MB',
    tested: true,
    otaTested: true,
    offset: 0,
  },
  {
    id: 'heltec_wsl3',
    name: 'Heltec Wireless Stick Lite V3',
    chip: 'ESP32-S3',
    manufacturer: 'Heltec',
    features: 'Headless · Status-LED · ADC',
    assetPattern: 'heltec_wsl3',
    flashSize: '8MB',
    tested: false,
    otaTested: false,
    offset: 0,
  },
  {
    id: 'lilygo_t3s3',
    name: 'LilyGO T3-S3 (SX1262)',
    chip: 'ESP32-S3',
    manufacturer: 'LilyGO',
    features: 'OLED · USB-CDC · ADC',
    assetPattern: 'lilygo_t3s3',
    flashSize: '4MB',
    tested: false,
    otaTested: false,
    offset: 0,
  },
  {
    id: 'xiao_esp32s3',
    name: 'Seeed XIAO ESP32-S3',
    chip: 'ESP32-S3',
    manufacturer: 'Seeed',
    features: 'Headless · Status-LED · USB-CDC',
    assetPattern: 'xiao_esp32s3',
    flashSize: '8MB',
    tested: false,
    otaTested: false,
    offset: 0,
  },
];

const FLASHER_CACHE_TTL_MS = 5 * 60 * 1000;
let flasherReleasesCache = {
  fetchedAt: 0,
  boards: DEFAULT_BOARDS,
  releases: [],
  assetIndex: new Map(), // `${tag}::${assetName}` -> { browser_download_url, api_url, size, name }
};

// ---------------------------------------------------------------------------
// SQLite Database Setup (WAL Mode)
// ---------------------------------------------------------------------------
const resolvedDbPath = path.resolve(CONFIG.dbPath);
fs.mkdirSync(path.dirname(resolvedDbPath), { recursive: true });

const db = new Database(resolvedDbPath);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 5000');

db.exec(`
  CREATE TABLE IF NOT EXISTS repeater_latest (
    pubkey TEXT PRIMARY KEY,
    name TEXT,
    observer_id TEXT,
    observer_name TEXT,
    last_seen TEXT,
    online INTEGER,
    rtt_ms REAL,
    rssi REAL,
    snr REAL,
    batt_mv REAL,
    batt_pct REAL,
    uptime_s INTEGER,
    noise_floor REAL,
    packets_recv INTEGER,
    packets_sent INTEGER,
    tx_duty_cycle_pct REAL,
    rx_duty_cycle_pct REAL,
    temp_c REAL,
    humidity REAL,
    pressure_hpa REAL,
    owner_info TEXT,
    raw_json TEXT,
    consecutive_misses INTEGER DEFAULT 0,
    last_ok_seen TEXT
  );

  CREATE TABLE IF NOT EXISTS repeater_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pubkey TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    online INTEGER,
    rtt_ms REAL,
    rssi REAL,
    snr REAL,
    batt_mv REAL,
    batt_pct REAL,
    uptime_s INTEGER,
    noise_floor REAL,
    tx_duty_cycle_pct REAL,
    rx_duty_cycle_pct REAL,
    temp_c REAL,
    humidity REAL,
    pressure_hpa REAL
  );

  CREATE INDEX IF NOT EXISTS idx_repeater_history_pubkey
    ON repeater_history (pubkey);

  CREATE INDEX IF NOT EXISTS idx_repeater_history_timestamp
    ON repeater_history (timestamp);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_repeater_history_pubkey_ts
    ON repeater_history (pubkey, timestamp);
`);

// Safe schema migration for existing databases
const latestColumns = new Set(
  db.prepare('PRAGMA table_info(repeater_latest)').all().map((col) => col.name)
);
if (!latestColumns.has('consecutive_misses')) {
  db.exec('ALTER TABLE repeater_latest ADD COLUMN consecutive_misses INTEGER DEFAULT 0');
}
if (!latestColumns.has('last_ok_seen')) {
  db.exec('ALTER TABLE repeater_latest ADD COLUMN last_ok_seen TEXT');
}
if (!latestColumns.has('observer_name')) {
  db.exec('ALTER TABLE repeater_latest ADD COLUMN observer_name TEXT');
}

// Prepared statements
const stmtUpsertLatest = db.prepare(`
  INSERT INTO repeater_latest (
    pubkey, name, observer_id, observer_name, last_seen, online,
    rtt_ms, rssi, snr, batt_mv, batt_pct,
    uptime_s, noise_floor, packets_recv, packets_sent,
    tx_duty_cycle_pct, rx_duty_cycle_pct,
    temp_c, humidity, pressure_hpa, owner_info, raw_json,
    consecutive_misses, last_ok_seen
  ) VALUES (
    @pubkey, @name, @observer_id, @observer_name, @last_seen, @online,
    @rtt_ms, @rssi, @snr, @batt_mv, @batt_pct,
    @uptime_s, @noise_floor, @packets_recv, @packets_sent,
    @tx_duty_cycle_pct, @rx_duty_cycle_pct,
    @temp_c, @humidity, @pressure_hpa, @owner_info, @raw_json,
    @consecutive_misses, @last_ok_seen
  )
  ON CONFLICT(pubkey) DO UPDATE SET
    name              = COALESCE(excluded.name, repeater_latest.name),
    observer_id       = COALESCE(excluded.observer_id, repeater_latest.observer_id),
    observer_name     = COALESCE(excluded.observer_name, repeater_latest.observer_name),
    last_seen         = excluded.last_seen,
    online            = excluded.online,
    consecutive_misses = CASE
      WHEN excluded.online = 1 THEN 0
      WHEN repeater_latest.last_seen IS NOT NULL AND excluded.last_seen = repeater_latest.last_seen
        THEN COALESCE(repeater_latest.consecutive_misses, 0)
      ELSE COALESCE(repeater_latest.consecutive_misses, 0) + 1
    END,
    last_ok_seen      = CASE
      WHEN excluded.online = 1 THEN excluded.last_seen
      ELSE repeater_latest.last_ok_seen
    END,
    rtt_ms            = CASE WHEN excluded.online = 1 THEN excluded.rtt_ms ELSE COALESCE(excluded.rtt_ms, repeater_latest.rtt_ms) END,
    rssi              = CASE WHEN excluded.online = 1 THEN excluded.rssi ELSE COALESCE(excluded.rssi, repeater_latest.rssi) END,
    snr               = CASE WHEN excluded.online = 1 THEN excluded.snr ELSE COALESCE(excluded.snr, repeater_latest.snr) END,
    batt_mv           = CASE WHEN excluded.online = 1 THEN excluded.batt_mv ELSE COALESCE(excluded.batt_mv, repeater_latest.batt_mv) END,
    batt_pct          = CASE WHEN excluded.online = 1 THEN excluded.batt_pct ELSE COALESCE(excluded.batt_pct, repeater_latest.batt_pct) END,
    uptime_s          = CASE WHEN excluded.online = 1 THEN excluded.uptime_s ELSE COALESCE(excluded.uptime_s, repeater_latest.uptime_s) END,
    noise_floor       = CASE WHEN excluded.online = 1 THEN excluded.noise_floor ELSE COALESCE(excluded.noise_floor, repeater_latest.noise_floor) END,
    packets_recv      = CASE WHEN excluded.online = 1 THEN excluded.packets_recv ELSE COALESCE(excluded.packets_recv, repeater_latest.packets_recv) END,
    packets_sent      = CASE WHEN excluded.online = 1 THEN excluded.packets_sent ELSE COALESCE(excluded.packets_sent, repeater_latest.packets_sent) END,
    tx_duty_cycle_pct = CASE WHEN excluded.online = 1 THEN excluded.tx_duty_cycle_pct ELSE COALESCE(excluded.tx_duty_cycle_pct, repeater_latest.tx_duty_cycle_pct) END,
    rx_duty_cycle_pct = CASE WHEN excluded.online = 1 THEN excluded.rx_duty_cycle_pct ELSE COALESCE(excluded.rx_duty_cycle_pct, repeater_latest.rx_duty_cycle_pct) END,
    temp_c            = CASE WHEN excluded.online = 1 THEN excluded.temp_c ELSE COALESCE(excluded.temp_c, repeater_latest.temp_c) END,
    humidity          = CASE WHEN excluded.online = 1 THEN excluded.humidity ELSE COALESCE(excluded.humidity, repeater_latest.humidity) END,
    pressure_hpa      = CASE WHEN excluded.online = 1 THEN excluded.pressure_hpa ELSE COALESCE(excluded.pressure_hpa, repeater_latest.pressure_hpa) END,
    owner_info        = COALESCE(excluded.owner_info, repeater_latest.owner_info),
    raw_json          = CASE WHEN excluded.online = 1 THEN excluded.raw_json ELSE COALESCE(repeater_latest.raw_json, excluded.raw_json) END
  WHERE repeater_latest.last_seen IS NULL
     OR excluded.last_seen >= repeater_latest.last_seen
`);

const stmtInsertHistory = db.prepare(`
  INSERT OR IGNORE INTO repeater_history (
    pubkey, timestamp, online, rtt_ms, rssi, snr,
    batt_mv, batt_pct, uptime_s, noise_floor,
    tx_duty_cycle_pct, rx_duty_cycle_pct,
    temp_c, humidity, pressure_hpa
  ) VALUES (
    @pubkey, @timestamp, @online, @rtt_ms, @rssi, @snr,
    @batt_mv, @batt_pct, @uptime_s, @noise_floor,
    @tx_duty_cycle_pct, @rx_duty_cycle_pct,
    @temp_c, @humidity, @pressure_hpa
  )
`);

const stmtGetAllRepeaters = db.prepare(`
  SELECT *
  FROM repeater_latest
  ORDER BY
    CASE WHEN name IS NULL OR TRIM(name) = '' THEN 1 ELSE 0 END,
    LOWER(name) ASC,
    pubkey ASC
`);

const stmtGetLatestByPubkey = db.prepare(`
  SELECT *
  FROM repeater_latest
  WHERE LOWER(pubkey) = LOWER(?)
  LIMIT 1
`);

const stmtGetHistoryByPubkey = db.prepare(`
  SELECT
    id, pubkey, timestamp, online, rtt_ms, rssi, snr,
    batt_mv, batt_pct, uptime_s, noise_floor,
    tx_duty_cycle_pct, rx_duty_cycle_pct,
    temp_c, humidity, pressure_hpa
  FROM repeater_history
  WHERE LOWER(pubkey) = LOWER(?)
    AND timestamp >= ?
  ORDER BY timestamp ASC
`);

const stmtCleanupHistory = db.prepare(`
  DELETE FROM repeater_history
  WHERE timestamp < ?
`);

const stmtCountRepeaters = db.prepare(`
  SELECT COUNT(*) AS count FROM repeater_latest
`);

const ingestTransaction = db.transaction((record) => {
  stmtUpsertLatest.run(record);
  stmtInsertHistory.run({
    pubkey: record.pubkey,
    timestamp: record.last_seen,
    online: record.online,
    rtt_ms: record.rtt_ms,
    rssi: record.rssi,
    snr: record.snr,
    batt_mv: record.batt_mv,
    batt_pct: record.batt_pct,
    uptime_s: record.uptime_s,
    noise_floor: record.noise_floor,
    tx_duty_cycle_pct: record.tx_duty_cycle_pct,
    rx_duty_cycle_pct: record.rx_duty_cycle_pct,
    temp_c: record.temp_c,
    humidity: record.humidity,
    pressure_hpa: record.pressure_hpa,
  });
});

// ---------------------------------------------------------------------------
// Daily Retention Cleanup Job
// ---------------------------------------------------------------------------
function runRetentionCleanup() {
  try {
    const cutoff = new Date(
      Date.now() - CONFIG.retentionDays * 24 * 60 * 60 * 1000
    ).toISOString();
    const info = stmtCleanupHistory.run(cutoff);
    if (info.changes > 0) {
      console.log(
        `[cleanup] Deleted ${info.changes} history rows older than ${CONFIG.retentionDays}d (cutoff ${cutoff})`
      );
    }
  } catch (err) {
    console.error('[cleanup] Failed to clean old history rows:', err.message);
  }
}

runRetentionCleanup();
const cleanupInterval = setInterval(runRetentionCleanup, 24 * 60 * 60 * 1000);
cleanupInterval.unref();

// ---------------------------------------------------------------------------
// Payload Parsing Helpers
// ---------------------------------------------------------------------------
function toNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function toInt(val) {
  const n = toNumber(val);
  return n === null ? null : Math.round(n);
}

function toIsoTimestamp(val) {
  if (val === null || val === undefined || val === '') {
    return new Date().toISOString();
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    // Detect seconds vs milliseconds
    const ms = val < 1e12 ? val * 1000 : val;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      return toIsoTimestamp(Number(trimmed));
    }
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }
  return new Date().toISOString();
}

function firstDefined(...values) {
  for (const v of values) {
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
}

function extractTelemetryFields(telemetry) {
  const result = { temp_c: null, humidity: null, pressure_hpa: null, batt_mv: null };
  if (!telemetry) return result;

  if (Array.isArray(telemetry)) {
    for (const item of telemetry) {
      if (!item || typeof item !== 'object') continue;
      const type = String(item.type || item.name || item.sensor || '').toLowerCase();
      const val = toNumber(firstDefined(item.value, item.val));
      if (val === null) continue;
      if (result.temp_c === null && (type.includes('temp') || type === 'temperature')) {
        result.temp_c = val;
      } else if (result.humidity === null && (type.includes('hum') || type === 'rh')) {
        result.humidity = val;
      } else if (
        result.pressure_hpa === null &&
        (type.includes('press') || type.includes('baro'))
      ) {
        result.pressure_hpa = val;
      } else if (result.batt_mv === null && type.includes('volt')) {
        result.batt_mv = val < 50 ? Math.round(val * 1000) : val;
      }
    }
    return result;
  }

  if (typeof telemetry === 'object') {
    result.temp_c = toNumber(
      firstDefined(telemetry.temp_c, telemetry.temperature, telemetry.temp)
    );
    result.humidity = toNumber(
      firstDefined(telemetry.humidity, telemetry.humidity_pct, telemetry.rh)
    );
    result.pressure_hpa = toNumber(
      firstDefined(telemetry.pressure_hpa, telemetry.pressure, telemetry.barometer)
    );
    const v = toNumber(
      firstDefined(telemetry.batt_mv, telemetry.battery_mv, telemetry.voltage_mv)
    );
    if (v !== null) {
      result.batt_mv = v;
    } else {
      const volts = toNumber(firstDefined(telemetry.voltage, telemetry.battery_v));
      if (volts !== null) {
        result.batt_mv = volts < 50 ? Math.round(volts * 1000) : volts;
      }
    }
  }
  return result;
}

function parseHealthPayload(topic, rawString) {
  let payload;
  try {
    payload = JSON.parse(rawString);
  } catch (err) {
    return null;
  }

  if (!payload || typeof payload !== 'object') return null;

  // Extract pubkey from topic `carinthiamesh/health/<pubkey>` or payload
  const topicParts = String(topic || '').split('/').filter(Boolean);
  const topicPubkey = topicParts.length >= 3 ? topicParts[topicParts.length - 1] : null;
  const rawPubkey = firstDefined(
    topicPubkey,
    payload.pubkey,
    payload.public_key,
    payload.node_id
  );
  if (!rawPubkey) return null;

  const pubkey = String(rawPubkey).trim().toLowerCase();
  if (!pubkey || pubkey === 'status' || pubkey === 'meta') return null;

  const statusObj =
    payload.status && typeof payload.status === 'object' ? payload.status : {};
  const tel = extractTelemetryFields(payload.telemetry);

  const lastSeen = toIsoTimestamp(
    firstDefined(
      payload.timestamp,
      payload.last_seen,
      payload.checked_at,
      payload.ts,
      statusObj.timestamp
    )
  );

  // Online flag
  let online = 0;
  const onlineRaw = firstDefined(
    payload.online,
    payload.reachable,
    statusObj.online,
    typeof payload.status === 'string' ? payload.status : null
  );
  if (typeof onlineRaw === 'boolean') {
    online = onlineRaw ? 1 : 0;
  } else if (typeof onlineRaw === 'number') {
    online = onlineRaw ? 1 : 0;
  } else if (typeof onlineRaw === 'string') {
    online = ['1', 'true', 'online', 'ok', 'up'].includes(onlineRaw.toLowerCase()) ? 1 : 0;
  } else if (Object.keys(statusObj).length > 0) {
    online = 1;
  }

  const uptimeS = toInt(
    firstDefined(payload.uptime_s, payload.uptime, statusObj.uptime_s, statusObj.uptime)
  );

  const battMv = toNumber(
    firstDefined(
      payload.batt_mv,
      payload.battery_mv,
      statusObj.batt_mv,
      statusObj.battery_mv,
      statusObj.bat,
      tel.batt_mv
    )
  );

  const battPct = toNumber(
    firstDefined(
      payload.batt_pct,
      payload.battery_pct,
      statusObj.batt_pct,
      statusObj.battery_pct
    )
  );

  // Duty cycle: use explicit value or calculate from tx_air_secs / rx_air_secs & uptime
  let txDuty = toNumber(
    firstDefined(
      payload.tx_duty_cycle_pct,
      statusObj.tx_duty_cycle_pct,
      payload.tx_duty_pct
    )
  );
  if (txDuty === null && uptimeS && uptimeS > 0) {
    const txAir = toNumber(firstDefined(statusObj.tx_air_secs, payload.tx_air_secs));
    if (txAir !== null) {
      txDuty = Number(((txAir / uptimeS) * 100).toFixed(3));
    }
  }

  let rxDuty = toNumber(
    firstDefined(
      payload.rx_duty_cycle_pct,
      statusObj.rx_duty_cycle_pct,
      payload.rx_duty_pct
    )
  );
  if (rxDuty === null && uptimeS && uptimeS > 0) {
    const rxAir = toNumber(firstDefined(statusObj.rx_air_secs, payload.rx_air_secs));
    if (rxAir !== null) {
      rxDuty = Number(((rxAir / uptimeS) * 100).toFixed(3));
    }
  }

  let ownerInfo = firstDefined(payload.owner_info, payload.owner, statusObj.owner_info);
  if (ownerInfo !== null && typeof ownerInfo === 'object') {
    ownerInfo = JSON.stringify(ownerInfo);
  } else if (ownerInfo !== null) {
    ownerInfo = String(ownerInfo);
  }

  return {
    pubkey,
    name: firstDefined(payload.name, payload.node_name, payload.adv_name),
    observer_id: firstDefined(payload.observer_id, payload.observer, payload.collector),
    observer_name: firstDefined(
      payload.observer_name,
      payload.observer_label,
      payload.collector_name
    ),
    last_seen: lastSeen,
    online,
    rtt_ms: toNumber(firstDefined(payload.rtt_ms, payload.rtt, statusObj.rtt_ms)),
    rssi: toNumber(firstDefined(payload.rssi, statusObj.last_rssi, statusObj.rssi)),
    snr: toNumber(firstDefined(payload.snr, statusObj.last_snr, statusObj.snr)),
    batt_mv: battMv,
    batt_pct: battPct,
    uptime_s: uptimeS,
    noise_floor: toNumber(firstDefined(payload.noise_floor, statusObj.noise_floor)),
    packets_recv: toInt(
      firstDefined(payload.packets_recv, statusObj.packets_recv, statusObj.nb_recv)
    ),
    packets_sent: toInt(
      firstDefined(payload.packets_sent, statusObj.packets_sent, statusObj.nb_sent)
    ),
    tx_duty_cycle_pct: txDuty,
    rx_duty_cycle_pct: rxDuty,
    temp_c: toNumber(firstDefined(payload.temp_c, payload.temperature, tel.temp_c)),
    humidity: toNumber(firstDefined(payload.humidity, tel.humidity)),
    pressure_hpa: toNumber(firstDefined(payload.pressure_hpa, tel.pressure_hpa)),
    owner_info: ownerInfo,
    raw_json: rawString,
    consecutive_misses: online === 1 ? 0 : 1,
    last_ok_seen: online === 1 ? lastSeen : null,
  };
}

// ---------------------------------------------------------------------------
// MQTT Client & Ingest
// ---------------------------------------------------------------------------
let mqttConnected = false;

const mqttOptions = {
  reconnectPeriod: 5000,
  connectTimeout: 15000,
  clean: true,
};
if (CONFIG.mqttUser) mqttOptions.username = CONFIG.mqttUser;
if (CONFIG.mqttPass) mqttOptions.password = CONFIG.mqttPass;

const mqttClient = mqtt.connect(CONFIG.mqttUrl, mqttOptions);

mqttClient.on('connect', () => {
  mqttConnected = true;
  console.log(`[mqtt] Connected to ${CONFIG.mqttUrl}`);
  mqttClient.subscribe(CONFIG.mqttTopic, { qos: 0 }, (err) => {
    if (err) {
      console.error(`[mqtt] Subscribe error (${CONFIG.mqttTopic}):`, err.message);
    } else {
      console.log(`[mqtt] Subscribed to ${CONFIG.mqttTopic}`);
    }
  });
});

mqttClient.on('reconnect', () => {
  console.log('[mqtt] Reconnecting...');
});

mqttClient.on('close', () => {
  mqttConnected = false;
});

mqttClient.on('error', (err) => {
  console.error('[mqtt] Error:', err.message);
});

mqttClient.on('message', (topic, messageBuffer) => {
  const rawString = messageBuffer.toString('utf8').trim();
  if (!rawString) return;

  const record = parseHealthPayload(topic, rawString);
  if (!record) return;

  try {
    ingestTransaction(record);
  } catch (err) {
    console.error(`[db] Failed to ingest message for ${record.pubkey}:`, err.message);
  }
});

// ---------------------------------------------------------------------------
// Express HTTP Server & REST API
// ---------------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');

// CORS headers enabled by default for all routes
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Disposition');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  return next();
});

// Health / status endpoint for monitoring & Docker healthcheck
app.get('/api/health/status', (req, res) => {
  const row = stmtCountRepeaters.get();
  res.json({
    ok: true,
    version: APP_VERSION,
    mqtt_connected: mqttConnected,
    repeaters_count: row ? row.count : 0,
    uptime_s: Math.floor(process.uptime()),
  });
});

function computeHealthState(consecutiveMisses) {
  const misses = Number.isFinite(Number(consecutiveMisses)) ? Number(consecutiveMisses) : 0;
  if (misses <= 2) return 'online';
  if (misses <= 4) return 'uncertain';
  return 'offline';
}

function enrichLatestRow(row) {
  if (!row) return row;
  const consecutive_misses = Number.isFinite(Number(row.consecutive_misses))
    ? Number(row.consecutive_misses)
    : 0;
  return {
    ...row,
    consecutive_misses,
    health_state: computeHealthState(consecutive_misses),
  };
}

// GET /api/health/repeaters -> All entries from repeater_latest sorted by name
app.get('/api/health/repeaters', (req, res) => {
  try {
    const rows = stmtGetAllRepeaters.all().map(enrichLatestRow);
    res.json(rows);
  } catch (err) {
    console.error('[api] Error fetching repeaters:', err.message);
    res.status(500).json({ error: 'Database error' });
  }
});

const HISTORY_NUMERIC_FIELDS = [
  'rtt_ms',
  'rssi',
  'snr',
  'batt_mv',
  'batt_pct',
  'noise_floor',
  'tx_duty_cycle_pct',
  'rx_duty_cycle_pct',
  'temp_c',
  'humidity',
  'pressure_hpa',
];

function downsampleHistory(rows, maxPoints = 240) {
  if (!Array.isArray(rows) || rows.length <= maxPoints) return rows;

  const firstTs = Date.parse(rows[0].timestamp);
  const lastTs = Date.parse(rows[rows.length - 1].timestamp);
  const span = lastTs - firstTs;
  if (!Number.isFinite(span) || span <= 0) {
    return rows.slice(-maxPoints);
  }

  const bucketMs = span / maxPoints;
  const buckets = new Map();

  for (const row of rows) {
    const ts = Date.parse(row.timestamp);
    if (!Number.isFinite(ts)) continue;
    const idx = Math.min(maxPoints - 1, Math.floor((ts - firstTs) / bucketMs));
    let b = buckets.get(idx);
    if (!b) {
      b = {
        pubkey: row.pubkey,
        tsSum: 0,
        count: 0,
        online: 0,
        uptime_s: row.uptime_s,
        sums: {},
        counts: {},
      };
      buckets.set(idx, b);
    }
    b.tsSum += ts;
    b.count += 1;
    if (row.online === 1) b.online = 1;
    if (row.uptime_s !== null && row.uptime_s !== undefined) b.uptime_s = row.uptime_s;

    for (const field of HISTORY_NUMERIC_FIELDS) {
      const val = row[field];
      if (typeof val === 'number' && Number.isFinite(val)) {
        b.sums[field] = (b.sums[field] || 0) + val;
        b.counts[field] = (b.counts[field] || 0) + 1;
      }
    }
  }

  const result = [];
  const sortedKeys = Array.from(buckets.keys()).sort((a, b) => a - b);
  for (const k of sortedKeys) {
    const b = buckets.get(k);
    const point = {
      pubkey: b.pubkey,
      timestamp: new Date(Math.round(b.tsSum / b.count)).toISOString(),
      online: b.online,
      uptime_s: b.uptime_s,
    };
    for (const field of HISTORY_NUMERIC_FIELDS) {
      point[field] = b.counts[field]
        ? Number((b.sums[field] / b.counts[field]).toFixed(2))
        : null;
    }
    result.push(point);
  }
  return result;
}

// GET /api/health/node/:pubkey?hours=24 -> { latest, history } (1..720 hours / up to 30d)
app.get('/api/health/node/:pubkey', (req, res) => {
  try {
    const pubkey = String(req.params.pubkey || '').trim().toLowerCase();
    if (!pubkey) {
      return res.status(400).json({ error: 'Invalid pubkey' });
    }

    const rawHours = parseInt(req.query.hours, 10);
    const hours = Number.isFinite(rawHours)
      ? Math.min(720, Math.max(1, rawHours))
      : 24;

    const latestRow = stmtGetLatestByPubkey.get(pubkey);
    if (!latestRow) {
      return res.status(404).json({ error: 'Repeater not found' });
    }
    const latest = enrichLatestRow(latestRow);

    const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
    const rawHistory = stmtGetHistoryByPubkey.all(pubkey, since);
    const history = hours > 48 ? downsampleHistory(rawHistory, 240) : rawHistory;

    return res.json({ latest, history });
  } catch (err) {
    console.error('[api] Error fetching node health:', err.message);
    return res.status(500).json({ error: 'Database error' });
  }
});

// GET /addon/health-addon.js -> Serve frontend plugin
const addonScriptPath = path.join(__dirname, 'public', 'health-addon.js');
app.get('/addon/health-addon.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(addonScriptPath);
});

// GET / -> Standalone preview page for local testing
const previewHtmlPath = path.join(__dirname, 'public', 'index.html');
app.get('/', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.sendFile(previewHtmlPath);
});

// ---------------------------------------------------------------------------
// Web-Flasher Backend (/flasher & /flasher/api/*)
// ---------------------------------------------------------------------------
function matchBoardAsset(binAssets, board) {
  const pattern = String(board.assetPattern || '').toLowerCase();
  const matches = binAssets.filter((a) => a.name.toLowerCase().includes(pattern));
  if (matches.length === 0) return null;
  // Prefer merged/factory full flash images if multiple .bin assets match
  const preferred = matches.find((a) => /merged|factory|full/i.test(a.name));
  return preferred || matches[0];
}

async function fetchBoardsFromRepo() {
  if (!CONFIG.githubRepo) return DEFAULT_BOARDS;

  const rawUrl = `https://raw.githubusercontent.com/${CONFIG.githubRepo}/main/boards.json`;
  const headers = {
    'User-Agent': 'carinthiamesh-health-addon',
    Accept: 'application/json',
  };
  if (CONFIG.githubToken) {
    headers.Authorization = `Bearer ${CONFIG.githubToken}`;
  }

  try {
    const res = await fetch(rawUrl, { headers });
    if (!res.ok) {
      console.warn(`[flasher] boards.json fetch HTTP ${res.status}, using fallback`);
      return flasherReleasesCache.boards && flasherReleasesCache.boards.length > 0
        ? flasherReleasesCache.boards
        : DEFAULT_BOARDS;
    }
    const parsed = await res.json();
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed && parsed.boards) ? parsed.boards : null;
    if (!list || list.length === 0) {
      return DEFAULT_BOARDS;
    }

    const normalized = list
      .filter((b) => b && typeof b.id === 'string' && b.id.trim() && typeof b.name === 'string')
      .map((b) => ({
        id: b.id.trim(),
        name: b.name.trim(),
        chip: String(b.chip || 'ESP32-S3'),
        manufacturer: String(b.manufacturer || ''),
        features: String(b.features || ''),
        assetPattern: String(b.assetPattern || b.id).trim(),
        flashSize: String(b.flashSize || '8MB'),
        tested: Boolean(b.tested),
        otaTested: Boolean(b.otaTested),
        offset: Number.isFinite(Number(b.offset)) ? Number(b.offset) : 0,
      }));

    return normalized.length > 0 ? normalized : DEFAULT_BOARDS;
  } catch (err) {
    console.warn(`[flasher] Failed to fetch boards.json (${err.message}), using fallback`);
    return flasherReleasesCache.boards && flasherReleasesCache.boards.length > 0
      ? flasherReleasesCache.boards
      : DEFAULT_BOARDS;
  }
}

async function getFlasherReleases(forceRefresh = false) {
  if (!CONFIG.githubRepo) {
    const err = new Error('GITHUB_REPO ist nicht konfiguriert');
    err.statusCode = 503;
    throw err;
  }

  const now = Date.now();
  if (
    !forceRefresh &&
    flasherReleasesCache.fetchedAt > 0 &&
    now - flasherReleasesCache.fetchedAt < FLASHER_CACHE_TTL_MS
  ) {
    return flasherReleasesCache;
  }

  const apiUrl = `https://api.github.com/repos/${CONFIG.githubRepo}/releases?per_page=10`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'carinthiamesh-health-addon',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (CONFIG.githubToken) {
    headers.Authorization = `Bearer ${CONFIG.githubToken}`;
  }

  const [response, boards] = await Promise.all([
    fetch(apiUrl, { headers }),
    fetchBoardsFromRepo(),
  ]);
  if (!response.ok) {
    // Fall back to stale cache if available
    if (flasherReleasesCache.fetchedAt > 0 && flasherReleasesCache.releases.length > 0) {
      console.warn(
        `[flasher] GitHub API HTTP ${response.status}, serving stale cache`
      );
      return flasherReleasesCache;
    }
    const err = new Error(`GitHub API Fehler (HTTP ${response.status})`);
    err.statusCode = response.status === 404 ? 404 : 502;
    throw err;
  }

  const rawReleases = await response.json();
  const assetIndex = new Map();

  const releases = (Array.isArray(rawReleases) ? rawReleases : [])
    .filter((rel) => rel && !rel.draft && rel.tag_name)
    .slice(0, 10)
    .map((rel) => {
      const binAssets = (Array.isArray(rel.assets) ? rel.assets : []).filter(
        (a) => a && typeof a.name === 'string' && a.name.toLowerCase().endsWith('.bin')
      );

      const mappedAssets = {};
      for (const board of boards) {
        const matched = matchBoardAsset(binAssets, board);
        if (matched) {
          mappedAssets[board.id] = {
            name: matched.name,
            size: matched.size || 0,
            download_path: `/flasher/api/download/${encodeURIComponent(rel.tag_name)}/${encodeURIComponent(matched.name)}`,
          };
          assetIndex.set(`${rel.tag_name}::${matched.name}`, {
            name: matched.name,
            size: matched.size || 0,
            browser_download_url: matched.browser_download_url,
            api_url: matched.url,
          });
        }
      }

      return {
        tag: rel.tag_name,
        name: rel.name || rel.tag_name,
        published_at: rel.published_at || rel.created_at || null,
        prerelease: Boolean(rel.prerelease),
        html_url: rel.html_url || null,
        body: rel.body || '',
        assets: mappedAssets,
      };
    });

  flasherReleasesCache = {
    fetchedAt: now,
    boards,
    releases,
    assetIndex,
  };
  return flasherReleasesCache;
}

// GET /flasher -> Serve Web-Flasher UI
const flasherHtmlPath = path.join(__dirname, 'public', 'flasher.html');
app.get('/flasher', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(flasherHtmlPath);
});

// GET /flasher/api/releases -> { boards, releases }
app.get('/flasher/api/releases', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const cache = await getFlasherReleases(force);
    return res.json({
      repo: CONFIG.githubRepo,
      boards: cache.boards || DEFAULT_BOARDS,
      releases: cache.releases,
    });
  } catch (err) {
    console.error('[flasher] Error fetching releases:', err.message);
    return res.status(err.statusCode || 500).json({
      error: err.message,
      repo: CONFIG.githubRepo,
      boards: flasherReleasesCache.boards || DEFAULT_BOARDS,
      releases: [],
    });
  }
});

// GET /flasher/api/download/:tag/:asset -> Proxy & stream .bin from GitHub (solves CORS)
app.get('/flasher/api/download/:tag/:asset', async (req, res) => {
  try {
    const tag = String(req.params.tag || '').trim();
    const assetName = String(req.params.asset || '').trim();

    const cache = await getFlasherReleases(false);
    const entry = cache.assetIndex.get(`${tag}::${assetName}`);
    if (!entry) {
      return res.status(404).json({ error: 'Asset nicht im gecachten Release gefunden' });
    }

    const useApiUrl = Boolean(CONFIG.githubToken && entry.api_url);
    const targetUrl = useApiUrl ? entry.api_url : entry.browser_download_url;
    const headers = {
      'User-Agent': 'carinthiamesh-health-addon',
      Accept: 'application/octet-stream',
      'Accept-Encoding': 'identity',
    };
    if (useApiUrl) {
      headers.Authorization = `Bearer ${CONFIG.githubToken}`;
    }

    const upstream = await fetch(targetUrl, {
      headers,
      redirect: 'follow',
    });

    if (!upstream.ok || !upstream.body) {
      return res.status(502).json({
        error: `Download von GitHub fehlgeschlagen (HTTP ${upstream.status})`,
      });
    }

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${entry.name.replace(/"/g, '')}"`
    );
    const contentLength = upstream.headers.get('content-length') || (entry.size ? String(entry.size) : null);
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    }
    res.setHeader('Cache-Control', 'public, max-age=300');

    const nodeStream = Readable.fromWeb(upstream.body);
    nodeStream.on('error', (streamErr) => {
      console.error('[flasher] Stream error:', streamErr.message);
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.end();
      }
    });
    return nodeStream.pipe(res);
  } catch (err) {
    console.error('[flasher] Download proxy error:', err.message);
    if (!res.headersSent) {
      return res.status(err.statusCode || 500).json({ error: err.message });
    }
    return res.end();
  }
});

const server = app.listen(CONFIG.port, () => {
  console.log(`[http] carinthiamesh-health-addon listening on port ${CONFIG.port}`);
  console.log(`[db]   SQLite database: ${resolvedDbPath} (retention: ${CONFIG.retentionDays}d)`);
});

// ---------------------------------------------------------------------------
// Graceful Shutdown
// ---------------------------------------------------------------------------
function shutdown(signal) {
  console.log(`[sys] Received ${signal}, shutting down...`);
  clearInterval(cleanupInterval);
  mqttClient.end(true);
  server.close(() => {
    try {
      db.close();
    } catch (_) {
      // ignore
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
