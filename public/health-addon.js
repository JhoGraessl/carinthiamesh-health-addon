(function () {
  'use strict';

  if (window.__carinthiameshHealthAddonLoaded) return;
  window.__carinthiameshHealthAddonLoaded = true;

  // -------------------------------------------------------------------------
  // Configuration & API Base Detection
  // -------------------------------------------------------------------------
  function detectApiBase() {
    if (typeof window.CARINTHIAMESH_HEALTH_API === 'string') {
      return window.CARINTHIAMESH_HEALTH_API.replace(/\/+$/, '');
    }
    const scriptEl =
      document.currentScript ||
      document.querySelector('script[src*="health-addon.js"]');
    if (scriptEl) {
      const attr = scriptEl.getAttribute('data-api-base');
      if (attr) return attr.replace(/\/+$/, '');
      if (scriptEl.src) {
        try {
          const url = new URL(scriptEl.src, window.location.href);
          if (url.origin !== window.location.origin) {
            return url.origin;
          }
        } catch (_) {
          // ignore
        }
      }
    }
    return '';
  }

  const API_BASE = detectApiBase();
  const REFRESH_INTERVAL_MS = 60000;
  const NODE_CACHE_TTL_MS = 60000;

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------
  const state = {
    repeaters: [],
    loadingList: false,
    listError: null,
    searchQuery: '',
    sortKey: 'name',
    sortDir: 'asc',
    selectedPubkey: null,
    detailHours: 24,
    detailData: null,
    loadingDetail: false,
    detailError: null,
    lastFetchedAt: null,
    refreshTimer: null,
    hiddenSiblings: [],
    nodeCache: new Map(), // key: `${pubkey}:${hours}` -> { ts, data, notFound }
    lastInjectedPubkey: null,
    injectionDebounceTimer: null,
    navDebounceTimer: null,
  };

  // -------------------------------------------------------------------------
  // Scoped Styles (CarinthiaMesh themeDark)
  // -------------------------------------------------------------------------
  const STYLES = `
    .cmh-root, .cmh-injected {
      --cmh-bg: #0f0a24;
      --cmh-surface: #1e1045;
      --cmh-card: #1a1338;
      --cmh-hover: #221a48;
      --cmh-border: #352a55;
      --cmh-accent: #a78bfa;
      --cmh-green: #4ade80;
      --cmh-yellow: #facc15;
      --cmh-red: #f87171;
      --cmh-text: #ede9fe;
      --cmh-muted: #a59ec4;
      color: var(--cmh-text);
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      box-sizing: border-box;
    }
    [data-cm-health-row="1"] {
      --cmh-bg: #0f0a24;
      --cmh-surface: #1e1045;
      --cmh-card: #1a1338;
      --cmh-hover: #221a48;
      --cmh-border: #352a55;
      --cmh-accent: #a78bfa;
      --cmh-green: #4ade80;
      --cmh-yellow: #facc15;
      --cmh-red: #f87171;
      --cmh-text: #ede9fe;
      --cmh-muted: #9d8abf;
    }
    .cmh-root *, .cmh-injected * {
      box-sizing: border-box;
    }
    .cmh-num {
      font-variant-numeric: tabular-nums;
    }
    .cmh-mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
    }

    /* Main Health View Container */
    .cmh-root {
      width: 100%;
      min-height: calc(100vh - 56px);
      background: var(--cmh-bg);
      padding: 20px 24px 40px;
    }
    .cmh-container {
      max-width: 1440px;
      margin: 0 auto;
    }

    /* Header & Toolbar */
    .cmh-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 16px;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--cmh-border);
    }
    .cmh-title-group {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .cmh-title {
      margin: 0;
      font-size: 1.25rem;
      font-weight: 600;
      color: var(--cmh-text);
      letter-spacing: -0.01em;
    }
    .cmh-subtitle {
      font-size: 0.8125rem;
      color: var(--cmh-muted);
    }
    .cmh-controls {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .cmh-input {
      background: var(--cmh-card);
      border: 1px solid var(--cmh-border);
      color: var(--cmh-text);
      border-radius: 6px;
      padding: 6px 10px;
      font-size: 0.8125rem;
      outline: none;
      min-width: 210px;
      transition: border-color 0.15s ease;
    }
    .cmh-input:focus {
      border-color: var(--cmh-accent);
    }
    .cmh-input::placeholder {
      color: var(--cmh-muted);
    }
    .cmh-btn {
      background: var(--cmh-card);
      border: 1px solid var(--cmh-border);
      color: var(--cmh-text);
      border-radius: 6px;
      padding: 6px 11px;
      font-size: 0.8125rem;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
      text-decoration: none;
    }
    .cmh-btn:hover {
      background: var(--cmh-hover);
      border-color: var(--cmh-accent);
    }
    .cmh-btn-active {
      border-color: var(--cmh-accent);
      color: var(--cmh-accent);
      background: var(--cmh-surface);
    }

    /* KPI Strip (clean hairline cards, no filled badges) */
    .cmh-kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 10px;
      margin-bottom: 16px;
    }
    .cmh-kpi {
      background: var(--cmh-card);
      border: 1px solid var(--cmh-border);
      border-radius: 8px;
      padding: 11px 14px;
    }
    .cmh-kpi-label {
      font-size: 0.72rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--cmh-muted);
      margin-bottom: 4px;
    }
    .cmh-kpi-value {
      font-size: 1.15rem;
      font-weight: 600;
      color: var(--cmh-text);
    }
    .cmh-kpi-sub {
      font-size: 0.75rem;
      color: var(--cmh-muted);
      margin-top: 2px;
    }

    /* Repeater Table */
    .cmh-table-wrap {
      background: var(--cmh-card);
      border: 1px solid var(--cmh-border);
      border-radius: 8px;
      overflow-x: auto;
    }
    .cmh-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.8125rem;
      white-space: nowrap;
    }
    .cmh-table thead th {
      background: var(--cmh-surface);
      color: var(--cmh-muted);
      font-weight: 600;
      font-size: 0.72rem;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      text-align: left;
      padding: 10px 12px;
      border-bottom: 1px solid var(--cmh-border);
      cursor: pointer;
      user-select: none;
    }
    .cmh-table thead th:hover {
      color: var(--cmh-text);
    }
    .cmh-table thead th.cmh-align-right,
    .cmh-table tbody td.cmh-align-right {
      text-align: right;
    }
    .cmh-sort-ind {
      margin-left: 4px;
      color: var(--cmh-accent);
      font-size: 0.7rem;
    }
    .cmh-table tbody tr {
      border-bottom: 1px solid var(--cmh-border);
      cursor: pointer;
      transition: background 0.12s ease;
    }
    .cmh-table tbody tr:last-child {
      border-bottom: none;
    }
    .cmh-table tbody tr:hover {
      background: var(--cmh-hover);
    }
    .cmh-table tbody td {
      padding: 9px 12px;
      vertical-align: middle;
    }
    .cmh-name-cell {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .cmh-name-primary {
      font-weight: 500;
      color: var(--cmh-text);
    }
    .cmh-name-key {
      font-size: 0.72rem;
      color: var(--cmh-muted);
    }

    /* Status Indicator (dot + text, no filled badge) */
    .cmh-status {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-weight: 500;
    }
    .cmh-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .cmh-dot-online {
      background: var(--cmh-green);
      box-shadow: 0 0 6px rgba(74, 222, 128, 0.55);
    }
    .cmh-dot-uncertain {
      background: var(--cmh-yellow);
      box-shadow: 0 0 6px rgba(250, 204, 21, 0.5);
    }
    .cmh-dot-offline {
      background: #94a3b8;
      box-shadow: none;
    }
    .cmh-status-sub {
      font-size: 0.78em;
      font-weight: 400;
      color: var(--cmh-muted);
      font-variant-numeric: tabular-nums;
    }
    .cmh-c-green { color: var(--cmh-green); }
    .cmh-c-yellow { color: var(--cmh-yellow); }
    .cmh-c-red { color: var(--cmh-red); }
    .cmh-c-unreachable { color: #94a3b8; }
    .cmh-c-accent { color: var(--cmh-accent); }
    .cmh-c-muted { color: var(--cmh-muted); }

    /* Detail View */
    .cmh-detail-topbar {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-bottom: 16px;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--cmh-border);
    }
    .cmh-detail-head-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .cmh-detail-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 10px;
      font-size: 0.79rem;
      color: var(--cmh-muted);
    }
    .cmh-meta-sep {
      color: var(--cmh-border);
      user-select: none;
    }
    .cmh-copy-key {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: var(--cmh-accent);
      cursor: pointer;
      background: none;
      border: none;
      padding: 0;
      font-size: 0.78rem;
    }
    .cmh-copy-key:hover {
      text-decoration: underline;
    }
    .cmh-charts-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
      gap: 14px;
      margin-bottom: 16px;
    }
    .cmh-card {
      background: var(--cmh-card);
      border: 1px solid var(--cmh-border);
      border-radius: 8px;
      padding: 14px 16px;
    }
    .cmh-card-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 10px;
    }
    .cmh-card-title {
      font-size: 0.82rem;
      font-weight: 600;
      color: var(--cmh-text);
      margin: 0;
    }
    .cmh-card-stat {
      font-size: 0.82rem;
      font-weight: 600;
    }

    /* SVG Chart */
    .cmh-chart-wrap {
      position: relative;
      width: 100%;
    }
    .cmh-svg {
      width: 100%;
      height: auto;
      display: block;
      overflow: visible;
    }
    .cmh-chart-tooltip {
      position: absolute;
      pointer-events: none;
      background: var(--cmh-surface);
      border: 1px solid var(--cmh-accent);
      border-radius: 5px;
      padding: 5px 8px;
      font-size: 0.74rem;
      color: var(--cmh-text);
      white-space: nowrap;
      z-index: 20;
      display: none;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
    }

    /* Info / Packet Grid */
    .cmh-two-col {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
      gap: 14px;
    }
    .cmh-stat-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
      gap: 10px;
    }
    .cmh-stat-item {
      border-left: 2px solid var(--cmh-border);
      padding: 4px 0 4px 10px;
    }
    .cmh-stat-label {
      font-size: 0.72rem;
      color: var(--cmh-muted);
      margin-bottom: 2px;
    }
    .cmh-stat-val {
      font-size: 0.92rem;
      font-weight: 600;
      color: var(--cmh-text);
    }
    .cmh-owner-pre {
      margin: 0;
      white-space: pre-wrap;
      word-break: break-word;
      font-size: 0.82rem;
      line-height: 1.5;
      color: var(--cmh-text);
      font-family: inherit;
    }
    .cmh-ratio-bar {
      height: 4px;
      background: var(--cmh-border);
      border-radius: 2px;
      overflow: hidden;
      display: flex;
      margin: 10px 0 12px;
    }
    .cmh-ratio-flood {
      background: var(--cmh-accent);
      height: 100%;
    }
    .cmh-ratio-direct {
      background: var(--cmh-green);
      height: 100%;
    }
    .cmh-empty {
      padding: 28px 16px;
      text-align: center;
      color: var(--cmh-muted);
      font-size: 0.85rem;
    }

    /* Injected Node Analytics Section (Full-Width Card, no box-in-box) */
    .cmh-injected {
      width: 100%;
      grid-column: 1 / -1;
      margin: 16px 0;
      background: var(--cmh-card);
      border: 1px solid var(--cmh-border);
      border-radius: 8px;
      padding: 16px 20px;
    }
    .cmh-injected-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding-bottom: 12px;
      margin-bottom: 14px;
      border-bottom: 1px solid var(--cmh-border);
    }
    .cmh-injected-title {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 0.95rem;
      font-weight: 600;
      margin: 0;
      color: var(--cmh-text);
    }
    .cmh-injected-metrics {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 12px 16px;
      margin-bottom: 14px;
    }
    .cmh-injected-metrics:last-child {
      margin-bottom: 0;
    }
    .cmh-injected-metrics .cmh-stat-item {
      min-width: 0;
      border-left: 2px solid var(--cmh-border);
      padding: 2px 0 2px 10px;
    }
    .cmh-injected-metrics .cmh-stat-label {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cmh-injected-metrics .cmh-stat-val {
      font-size: 0.86rem;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cmh-injected-charts {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
      padding-top: 14px;
      border-top: 1px solid var(--cmh-border);
    }
    .cmh-injected-charts.cmh-charts-single {
      grid-template-columns: 1fr;
    }
    @media (max-width: 720px) {
      .cmh-injected-charts {
        grid-template-columns: 1fr;
      }
    }
    .cmh-inj-chart-panel {
      min-width: 0;
      background: var(--cmh-bg);
      border-radius: 6px;
      padding: 12px 14px;
    }

    /* CoreScope-aligned Navbar Tab (Fallback & Hover/Active) */
    [data-cmh-nav="health"].cmh-nav-fallback,
    [data-cmh-nav="flasher"].cmh-nav-fallback {
      color: #9d8abf;
      font-weight: 500;
      text-decoration: none;
      transition: color 0.15s ease, background-color 0.15s ease;
    }
    [data-cmh-nav="health"].cmh-nav-fallback:hover,
    [data-cmh-nav="flasher"].cmh-nav-fallback:hover {
      color: #ffffff;
    }
    [data-cmh-nav="health"].cmh-nav-active-fallback,
    [data-cmh-nav="flasher"].cmh-nav-active-fallback {
      color: #ffffff !important;
      background-color: rgba(167, 139, 250, 0.16) !important;
    }
    .cmh-root.cmh-flasher-mode {
      padding: 0;
    }
    .cmh-flasher-frame {
      width: 100%;
      height: calc(100vh - 56px);
      min-height: 680px;
      border: 0;
      display: block;
      background: #0f0a24;
    }

    /* Compact Node-Detail Table Rows (#/nodes/<pubkey>) */
    .cmh-kv-val {
      display: inline-flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px 10px;
      font-variant-numeric: tabular-nums;
      color: #ede9fe;
    }
    .cmh-kv-muted {
      color: #9d8abf;
      font-size: 0.82em;
    }
    .cmh-kv-link {
      color: #a78bfa;
      text-decoration: none;
      font-size: 0.82em;
      margin-left: 4px;
      transition: color 0.15s ease;
    }
    .cmh-kv-link:hover {
      color: #ffffff;
      text-decoration: underline;
    }
    .cmh-kv-bar {
      display: inline-flex;
      width: 96px;
      height: 6px;
      background: #2a2048;
      border-radius: 999px;
      overflow: hidden;
      flex-shrink: 0;
    }
    .cmh-kv-bar-fill {
      height: 100%;
      border-radius: 999px;
    }
    .cmh-kv-bar-seg {
      height: 100%;
    }
    .cmh-kv-fallback-card {
      width: 100%;
      margin: 14px 0;
      background: #1a1338;
      border: 1px solid #352a55;
      border-radius: 8px;
      overflow: hidden;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .cmh-kv-fallback-row {
      display: grid;
      grid-template-columns: minmax(140px, 200px) 1fr;
      align-items: center;
      gap: 12px;
      padding: 10px 16px;
      border-top: 1px solid #352a55;
      font-size: 0.85rem;
    }
    .cmh-kv-fallback-row:first-child {
      border-top: none;
    }
    .cmh-kv-fallback-label {
      color: #9d8abf;
    }
  `;

  function injectStyles() {
    if (document.getElementById('cmh-addon-styles')) return;
    const style = document.createElement('style');
    style.id = 'cmh-addon-styles';
    style.textContent = STYLES;
    document.head.appendChild(style);
  }

  // -------------------------------------------------------------------------
  // Formatting & Helper Utilities
  // -------------------------------------------------------------------------
  function escHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function shortKey(pubkey, headLen = 8, tailLen = 5) {
    if (!pubkey) return '—';
    const s = String(pubkey).trim();
    return s.length > headLen + tailLen + 3 ? s.slice(0, headLen) + '…' + s.slice(-tailLen) : s;
  }

  function getHealthStatus(row) {
    let st = row && row.health_state;
    const misses =
      row && isFiniteNum(Number(row.consecutive_misses)) ? Number(row.consecutive_misses) : null;
    if (!st) {
      if (misses !== null) {
        st = misses <= 2 ? 'online' : misses <= 4 ? 'uncertain' : 'offline';
      } else {
        st = row && row.online === 1 ? 'online' : 'offline';
      }
    }

    if (st === 'online') {
      return {
        state: 'online',
        label: 'Online',
        colorClass: 'cmh-c-green',
        dotClass: 'cmh-dot-online',
        subText: '',
        rank: 2,
      };
    }
    if (st === 'uncertain') {
      const m = misses !== null ? misses : 3;
      return {
        state: 'uncertain',
        label: 'Unsicher',
        colorClass: 'cmh-c-yellow',
        dotClass: 'cmh-dot-uncertain',
        subText: `${m}/5 verpasst`,
        rank: 1,
      };
    }
    return {
      state: 'offline',
      label: 'Nicht erreichbar',
      colorClass: 'cmh-c-unreachable',
      dotClass: 'cmh-dot-offline',
      subText: '',
      tooltip: 'Kein direkter Health-Check möglich (Repeater kann auf der Map trotzdem aktiv sein)',
      rank: 0,
    };
  }

  function renderStatusHtml(row, inlineStyle) {
    const info = getHealthStatus(row);
    const styleAttr = inlineStyle ? ` style="${inlineStyle}"` : '';
    const titleAttr = info.tooltip ? ` title="${escHtml(info.tooltip)}"` : '';
    const subHtml = info.subText
      ? `<span class="cmh-status-sub">(${escHtml(info.subText)})</span>`
      : '';
    return `<span class="cmh-status ${info.colorClass}"${styleAttr}${titleAttr}><span class="cmh-dot ${info.dotClass}"></span>${escHtml(info.label)}${subHtml}</span>`;
  }

  function getObserverDisplay(latest) {
    let readableName =
      latest && latest.observer_name ? String(latest.observer_name).trim() : null;

    if (!readableName && latest && latest.raw_json) {
      try {
        const raw = JSON.parse(latest.raw_json) || {};
        const fallbackName =
          raw.observer_name ||
          raw.observer_label ||
          raw.collector_name ||
          (raw.observer && typeof raw.observer === 'object' ? raw.observer.name : null) ||
          null;
        if (fallbackName) readableName = String(fallbackName).trim();
      } catch (_) {
        // ignore
      }
    }

    const rawId = latest && latest.observer_id ? String(latest.observer_id).trim() : '';
    if (readableName) {
      return {
        label: readableName,
        copyValue: rawId || readableName,
        tooltip: rawId || readableName,
        isMono: false,
      };
    }
    if (!rawId) return null;

    const looksLikeHexOrKey = rawId.length > 16 && /^[0-9a-fA-F:_-]+$/.test(rawId);
    return {
      label: looksLikeHexOrKey ? shortKey(rawId, 8, 4) : rawId,
      copyValue: rawId,
      tooltip: rawId,
      isMono: looksLikeHexOrKey,
    };
  }

  function formatUptime(sec) {
    if (!isFiniteNum(sec) || sec < 0) return '—';
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  function formatRelativeTime(iso) {
    if (!iso) return '—';
    const ts = Date.parse(iso);
    if (Number.isNaN(ts)) return '—';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return `vor ${diffSec}s`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `vor ${diffMin}m`;
    const diffH = Math.floor(diffMin / 60);
    if (diffH < 48) return `vor ${diffH}h ${diffMin % 60}m`;
    const diffD = Math.floor(diffH / 24);
    return `vor ${diffD}d`;
  }

  function formatExactTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('de-AT', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  function formatAxisTime(iso, hours) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    if (hours > 36) {
      return d.toLocaleDateString('de-AT', { day: '2-digit', month: '2-digit' });
    }
    return d.toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' });
  }

  function batteryColorClass(mv, pct) {
    if (isFiniteNum(pct)) {
      if (pct >= 50) return 'cmh-c-green';
      if (pct >= 25) return 'cmh-c-yellow';
      return 'cmh-c-red';
    }
    if (isFiniteNum(mv)) {
      if (mv >= 3800) return 'cmh-c-green';
      if (mv >= 3550) return 'cmh-c-yellow';
      return 'cmh-c-red';
    }
    return 'cmh-c-muted';
  }

  function formatBattery(mv, pct) {
    const parts = [];
    if (isFiniteNum(mv)) parts.push(`${Math.round(mv)} mV`);
    if (isFiniteNum(pct)) parts.push(`${Math.round(pct)}%`);
    return parts.length ? parts.join(' · ') : '—';
  }

  function tempColorClass(tempC) {
    if (!isFiniteNum(tempC)) return 'cmh-c-muted';
    if (tempC < -5 || tempC > 50) return 'cmh-c-red';
    if (tempC < 2 || tempC > 40) return 'cmh-c-yellow';
    return '';
  }

  function formatTemp(tempC) {
    return isFiniteNum(tempC) ? `${tempC.toFixed(1)} °C` : '—';
  }

  function formatNoiseFloor(nf) {
    return isFiniteNum(nf) ? `${Math.round(nf)} dBm` : '—';
  }

  function formatDutyCycle(tx, rx) {
    if (!isFiniteNum(tx) && !isFiniteNum(rx)) return '—';
    const txStr = isFiniteNum(tx) ? `${tx.toFixed(1)}%` : '—';
    const rxStr = isFiniteNum(rx) ? `${rx.toFixed(1)}%` : '—';
    return `${txStr} / ${rxStr}`;
  }

  function formatRttSignal(row) {
    const parts = [];
    if (isFiniteNum(row.rtt_ms)) parts.push(`${Math.round(row.rtt_ms)} ms`);
    const sig = [];
    if (isFiniteNum(row.rssi)) sig.push(`${Math.round(row.rssi)} dBm`);
    if (isFiniteNum(row.snr)) sig.push(`${row.snr.toFixed(1)} dB`);
    if (sig.length) parts.push(sig.join(' / '));
    return parts.length ? parts.join(' · ') : '—';
  }

  function parsePacketStats(latest) {
    let raw = {};
    if (latest && latest.raw_json) {
      try {
        raw = JSON.parse(latest.raw_json) || {};
      } catch (_) {
        raw = {};
      }
    }
    const st = raw.status && typeof raw.status === 'object' ? raw.status : {};
    const num = (...vals) => {
      for (const v of vals) {
        if (v !== null && v !== undefined && v !== '') {
          const n = Number(v);
          if (Number.isFinite(n)) return n;
        }
      }
      return null;
    };

    return {
      packets_recv: num(latest.packets_recv, st.nb_recv, raw.packets_recv),
      packets_sent: num(latest.packets_sent, st.nb_sent, raw.packets_sent),
      recv_flood: num(st.recv_flood, raw.recv_flood, raw.flood_recv),
      sent_flood: num(st.sent_flood, raw.sent_flood, raw.flood_sent),
      recv_direct: num(st.recv_direct, raw.recv_direct, raw.direct_recv),
      sent_direct: num(st.sent_direct, raw.sent_direct, raw.direct_sent),
      tx_air_secs: num(st.tx_air_secs, raw.tx_air_secs),
      rx_air_secs: num(st.rx_air_secs, raw.rx_air_secs),
      err_events: num(st.err_events, raw.err_events),
      tx_queue_len: num(st.tx_queue_len, raw.tx_queue_len),
    };
  }

  // -------------------------------------------------------------------------
  // API Fetching
  // -------------------------------------------------------------------------
  async function fetchRepeaters() {
    const res = await fetch(`${API_BASE}/api/health/repeaters`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return Array.isArray(data) ? data : data.repeaters || [];
  }

  async function fetchNodeHealth(pubkey, hours, bypassCache) {
    const normalized = String(pubkey).trim().toLowerCase();
    const cacheKey = `${normalized}:${hours}`;
    const cached = state.nodeCache.get(cacheKey);
    if (!bypassCache && cached && Date.now() - cached.ts < NODE_CACHE_TTL_MS) {
      if (cached.notFound) return null;
      return cached.data;
    }

    const res = await fetch(
      `${API_BASE}/api/health/node/${encodeURIComponent(normalized)}?hours=${hours}`,
      { headers: { Accept: 'application/json' } }
    );
    if (res.status === 404) {
      state.nodeCache.set(cacheKey, { ts: Date.now(), data: null, notFound: true });
      return null;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.nodeCache.set(cacheKey, { ts: Date.now(), data, notFound: false });
    return data;
  }

  // -------------------------------------------------------------------------
  // Pure SVG Sparkline / Line Chart Builder
  // -------------------------------------------------------------------------
  function buildMonotoneCubicPath(coords, minY, maxY) {
    const n = coords.length;
    if (n === 0) return '';
    if (n === 1) return `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
    if (n === 2) {
      return `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)} L ${coords[1].x.toFixed(1)} ${coords[1].y.toFixed(1)}`;
    }

    const clampY = (y) => Math.max(minY, Math.min(maxY, y));
    const dx = new Array(n - 1);
    const d = new Array(n - 1);
    for (let i = 0; i < n - 1; i++) {
      dx[i] = coords[i + 1].x - coords[i].x;
      d[i] = dx[i] > 1e-6 ? (coords[i + 1].y - coords[i].y) / dx[i] : 0;
    }

    const m = new Array(n);
    m[0] = d[0];
    m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) {
      if (d[i - 1] * d[i] <= 0) {
        m[i] = 0;
      } else {
        const w1 = dx[i - 1] + 2 * dx[i];
        const w2 = 2 * dx[i - 1] + dx[i];
        m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
      }
    }

    // Fritsch-Carlson monotonicity preservation (prevents overshooting)
    for (let i = 0; i < n - 1; i++) {
      if (Math.abs(d[i]) < 1e-9) {
        m[i] = 0;
        m[i + 1] = 0;
      } else {
        const alpha = m[i] / d[i];
        const beta = m[i + 1] / d[i];
        const sq = alpha * alpha + beta * beta;
        if (sq > 9) {
          const tau = 3 / Math.sqrt(sq);
          m[i] = tau * alpha * d[i];
          m[i + 1] = tau * beta * d[i];
        }
      }
    }

    let path = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
    for (let i = 0; i < n - 1; i++) {
      const h = dx[i] / 3;
      const cp1x = coords[i].x + h;
      const cp1y = clampY(coords[i].y + m[i] * h);
      const cp2x = coords[i + 1].x - h;
      const cp2y = clampY(coords[i + 1].y - m[i + 1] * h);
      path += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${coords[i + 1].x.toFixed(1)} ${coords[i + 1].y.toFixed(1)}`;
    }
    return path;
  }

  function buildSvgChart(containerEl, options) {
    const {
      points, // [{ timestamp, value, extra }]
      color,
      unit,
      hours,
      decimals = 1,
      emptyText = 'Keine Verlaufsdaten',
      width = 460,
      height = 150,
    } = options;

    const valid = (points || []).filter((p) => isFiniteNum(p.value));
    if (valid.length === 0) {
      containerEl.innerHTML = `<div class="cmh-empty">${escHtml(emptyText)}</div>`;
      return;
    }

    const W = width;
    const H = height;
    const padL = 46;
    const padR = 12;
    const padT = 12;
    const padB = 24;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const values = valid.map((p) => p.value);
    let minV = Math.min(...values);
    let maxV = Math.max(...values);
    if (minV === maxV) {
      const delta = Math.abs(minV) * 0.05 || 1;
      minV -= delta;
      maxV += delta;
    } else {
      const margin = (maxV - minV) * 0.08;
      minV -= margin;
      maxV += margin;
    }

    const times = valid.map((p) => Date.parse(p.timestamp));
    const minT = Math.min(...times);
    const maxT = Math.max(...times);
    const spanT = maxT - minT || 1;

    const coords = valid.map((p, idx) => {
      const x =
        valid.length === 1
          ? padL + plotW / 2
          : padL + ((times[idx] - minT) / spanT) * plotW;
      const y = padT + (1 - (p.value - minV) / (maxV - minV)) * plotH;
      return { x, y, ...p };
    });

    const linePath = buildMonotoneCubicPath(coords, padT, padT + plotH);
    const areaPath =
      `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} ` +
      `L ${coords[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

    const gradId = 'cmh-grad-' + Math.random().toString(36).slice(2, 9);
    const midV = (minV + maxV) / 2;

    const yTicks = [
      { v: maxV, y: padT },
      { v: midV, y: padT + plotH / 2 },
      { v: minV, y: padT + plotH },
    ];

    const firstLabel = formatAxisTime(valid[0].timestamp, hours);
    const midLabel = formatAxisTime(valid[Math.floor(valid.length / 2)].timestamp, hours);
    const lastLabel = formatAxisTime(valid[valid.length - 1].timestamp, hours);

    const gridHtml = yTicks
      .map(
        (t) => `
        <line x1="${padL}" y1="${t.y.toFixed(1)}" x2="${W - padR}" y2="${t.y.toFixed(1)}"
              stroke="#352a55" stroke-width="1" stroke-dasharray="3 3" />
        <text x="${padL - 6}" y="${(t.y + 3.5).toFixed(1)}" text-anchor="end"
              fill="#a59ec4" font-size="10" style="font-variant-numeric:tabular-nums">
          ${t.v.toFixed(decimals)}
        </text>`
      )
      .join('');

    const xLabelsHtml = `
      <text x="${padL}" y="${H - 5}" text-anchor="start" fill="#a59ec4" font-size="10" style="font-variant-numeric:tabular-nums">${escHtml(firstLabel)}</text>
      ${valid.length > 2 ? `<text x="${padL + plotW / 2}" y="${H - 5}" text-anchor="middle" fill="#a59ec4" font-size="10" style="font-variant-numeric:tabular-nums">${escHtml(midLabel)}</text>` : ''}
      <text x="${W - padR}" y="${H - 5}" text-anchor="end" fill="#a59ec4" font-size="10" style="font-variant-numeric:tabular-nums">${escHtml(lastLabel)}</text>
    `;

    containerEl.innerHTML = `
      <div class="cmh-chart-wrap">
        <svg class="cmh-svg" viewBox="0 0 ${W} ${H}">
          <defs>
            <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="${color}" stop-opacity="0.28" />
              <stop offset="100%" stop-color="${color}" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          ${gridHtml}
          ${valid.length > 1 ? `<path d="${areaPath}" fill="url(#${gradId})" />` : ''}
          ${valid.length > 1 ? `<path d="${linePath}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />` : ''}
          ${valid.length === 1 ? `<circle cx="${coords[0].x.toFixed(1)}" cy="${coords[0].y.toFixed(1)}" r="3.5" fill="${color}" />` : ''}
          <line class="cmh-hover-line" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="#a78bfa" stroke-width="1" stroke-dasharray="2 2" style="display:none" />
          <circle class="cmh-hover-dot" cx="0" cy="0" r="3.5" fill="${color}" stroke="#0f0a24" stroke-width="1.5" style="display:none" />
          <rect class="cmh-hover-zone" x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="transparent" />
          ${xLabelsHtml}
        </svg>
        <div class="cmh-chart-tooltip cmh-num"></div>
      </div>
    `;

    const svg = containerEl.querySelector('svg');
    const zone = containerEl.querySelector('.cmh-hover-zone');
    const hoverLine = containerEl.querySelector('.cmh-hover-line');
    const hoverDot = containerEl.querySelector('.cmh-hover-dot');
    const tooltip = containerEl.querySelector('.cmh-chart-tooltip');

    if (!zone) return;

    zone.addEventListener('mousemove', (e) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((e.clientX - rect.left) / rect.width) * W;
      let nearest = coords[0];
      let minDist = Math.abs(coords[0].x - relX);
      for (let i = 1; i < coords.length; i++) {
        const d = Math.abs(coords[i].x - relX);
        if (d < minDist) {
          minDist = d;
          nearest = coords[i];
        }
      }
      hoverLine.setAttribute('x1', nearest.x.toFixed(1));
      hoverLine.setAttribute('x2', nearest.x.toFixed(1));
      hoverLine.style.display = '';
      hoverDot.setAttribute('cx', nearest.x.toFixed(1));
      hoverDot.setAttribute('cy', nearest.y.toFixed(1));
      hoverDot.style.display = '';

      const extraText = nearest.extra ? ` (${nearest.extra})` : '';
      tooltip.innerHTML =
        `<div style="font-weight:600;color:${color}">${nearest.value.toFixed(decimals)} ${escHtml(unit)}${escHtml(extraText)}</div>` +
        `<div style="color:#a59ec4;font-size:0.7rem">${escHtml(formatExactTime(nearest.timestamp))}</div>`;
      tooltip.style.display = 'block';

      const pxX = (nearest.x / W) * rect.width;
      const tipW = tooltip.offsetWidth || 120;
      const left = Math.min(Math.max(4, pxX - tipW / 2), rect.width - tipW - 4);
      tooltip.style.left = `${left}px`;
      tooltip.style.top = '4px';
    });

    zone.addEventListener('mouseleave', () => {
      hoverLine.style.display = 'none';
      hoverDot.style.display = 'none';
      tooltip.style.display = 'none';
    });
  }

  // -------------------------------------------------------------------------
  // Navbar Integration (Idempotent via MutationObserver)
  // -------------------------------------------------------------------------
  function isNavLinkActive(a) {
    if (!a) return false;
    if (a.getAttribute('aria-current') === 'page') return true;
    const cls = a.className || '';
    if (/\b(active|current|selected)\b/i.test(cls)) return true;
    const href = (a.getAttribute('href') || '').toLowerCase();
    const cur = (window.location.hash || '').toLowerCase();
    if (href && href.length > 2 && cur.startsWith(href)) return true;
    return false;
  }

  function isBrandLink(a, allLinks) {
    if (!a) return false;
    if (a.querySelector('img')) return true;
    const cls = (a.className || '').toLowerCase();
    if (/brand|logo/.test(cls)) return true;
    const href = (a.getAttribute('href') || '').trim();
    if ((href === '#' || href === '#/' || href === '/') && allLinks.length > 1) {
      return true;
    }
    return false;
  }

  function findNavContainer() {
    const selectors = [
      'header nav',
      'nav[class*="nav"]',
      'header [class*="nav"]',
      'nav',
      '.navbar',
      '.top-nav',
      'header',
    ];
    for (const sel of selectors) {
      const candidates = document.querySelectorAll(sel);
      for (const el of candidates) {
        if (el.closest('.cmh-root, .cmh-injected')) continue;
        const allHashLinks = Array.from(
          el.querySelectorAll('a[href^="#/"], a[href^="#"]')
        ).filter((a) => !a.hasAttribute('data-cmh-nav'));
        if (allHashLinks.length === 0) continue;

        const tabLinks = allHashLinks.filter((a) => !isBrandLink(a, allHashLinks));
        const pool = tabLinks.length > 0 ? tabLinks : allHashLinks;

        // Prefer a known CoreScope tab (Nodes, Analytics, Map, Packets) as reference
        const preferredInactive =
          pool.find(
            (a) =>
              !isNavLinkActive(a) &&
              /nodes|analytics|map|packets|observers|channels/i.test(a.textContent || '')
          ) || pool.find((a) => !isNavLinkActive(a));
        const activeLink = pool.find((a) => isNavLinkActive(a)) || null;
        const sampleLink = preferredInactive || pool[0];
        const nodesLink =
          pool.find(
            (a) =>
              /^#\/nodes?(?:$|[/?#])/i.test((a.getAttribute('href') || '').trim()) ||
              /^nodes$/i.test((a.textContent || '').trim())
          ) || null;

        const firstParent = sampleLink.parentElement;
        if (firstParent && firstParent.tagName === 'LI' && firstParent.parentElement) {
          return {
            container: firstParent.parentElement,
            sampleLink,
            inactiveLink: preferredInactive || null,
            activeLink,
            nodesLink,
            wrapLi: true,
          };
        }
        return {
          container: firstParent || el,
          sampleLink,
          inactiveLink: preferredInactive || null,
          activeLink,
          nodesLink,
          wrapLi: false,
        };
      }
    }
    return null;
  }

  function captureNavStyles(navInfo) {
    if (!navInfo) return;
    if (!state.navStyle) state.navStyle = {};

    if (navInfo.inactiveLink) {
      const cs = window.getComputedStyle(navInfo.inactiveLink);
      state.navStyle.inactiveClassName = navInfo.inactiveLink.className || '';
      state.navStyle.computedInactive = {
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        padding: cs.padding,
        borderRadius: cs.borderRadius,
        lineHeight: cs.lineHeight,
        color: cs.color,
      };
    }

    if (navInfo.activeLink) {
      const cs = window.getComputedStyle(navInfo.activeLink);
      state.navStyle.activeClassName = navInfo.activeLink.className || '';
      state.navStyle.computedActive = {
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        fontWeight: cs.fontWeight,
        borderBottomColor: cs.borderBottomColor,
      };
    }
  }

  function insertHealthAfterNodes(container, nodeToInsert, nodesLink, wrapLi) {
    if (nodesLink) {
      const anchor = wrapLi ? nodesLink.closest('li') || nodesLink : nodesLink;
      if (anchor && anchor.parentElement === container) {
        anchor.insertAdjacentElement('afterend', nodeToInsert);
        return;
      }
    }
    container.appendChild(nodeToInsert);
  }

  function ensureMobileNavItem(desktopContainer) {
    // Detect dynamically opened mobile "More" overlay / drawer / menu containing CoreScope nav links.
    // Never touch action buttons inside <main> or deep-links with query/subpaths (e.g. Node Detail actions).
    const allNavLinks = Array.from(document.querySelectorAll('a[href^="#/"]')).filter(
      (a) =>
        !a.hasAttribute('data-cmh-nav') &&
        !a.closest('.cmh-root, .cmh-injected, main, [role="main"], #app') &&
        (!desktopContainer || !desktopContainer.contains(a)) &&
        a.offsetParent !== null
    );
    if (allNavLinks.length < 2) return;

    // Group candidate links by their direct list/menu container
    const groups = new Map();
    for (const a of allNavLinks) {
      const href = (a.getAttribute('href') || '').trim().toLowerCase();
      if (!/^#\/(nodes|channels|analytics|packets|observers|map|stats|topology|messages)\/?$/i.test(href)) {
        continue;
      }
      const itemEl = a.parentElement && a.parentElement.tagName === 'LI' ? a.parentElement : a;
      const listEl = itemEl.parentElement;
      if (!listEl || listEl === document.body) continue;
      if (!groups.has(listEl)) groups.set(listEl, []);
      groups.get(listEl).push({ link: a, item: itemEl });
    }

    for (const [listEl, entries] of groups.entries()) {
      if (entries.length < 2) continue;
      if (listEl.querySelector('[data-cmh-nav="health-mobile"]')) continue;

      const nodesEntry = entries.find(
        (e) =>
          /^#\/nodes?(?:$|[/?#])/i.test((e.link.getAttribute('href') || '').trim()) ||
          /^nodes$/i.test((e.link.textContent || '').trim())
      );
      const channelsEntry = entries.find(
        (e) =>
          /^#\/channels?(?:$|[/?#])/i.test((e.link.getAttribute('href') || '').trim()) ||
          /^channels$/i.test((e.link.textContent || '').trim())
      );
      const sampleEntry =
        entries.find((e) => !isNavLinkActive(e.link)) || nodesEntry || entries[0];

      const clonedItem = sampleEntry.item.cloneNode(true);
      const clonedLink =
        clonedItem.tagName === 'A' ? clonedItem : clonedItem.querySelector('a');
      if (!clonedLink) continue;

      clonedLink.setAttribute('href', '#/health');
      clonedLink.setAttribute('data-cmh-nav', 'health-mobile');
      clonedLink.removeAttribute('aria-current');
      clonedLink.classList.remove('active', 'current', 'selected');

      // Replace icon SVG with clean Health pulse icon matching the original size/classes
      const svg = clonedLink.querySelector('svg');
      if (svg) {
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.innerHTML = '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>';
      }

      // Replace label text while preserving icon/span structure
      let replacedText = false;
      const walker = document.createTreeWalker(clonedLink, NodeFilter.SHOW_TEXT);
      let textNode;
      while ((textNode = walker.nextNode())) {
        if (textNode.nodeValue && textNode.nodeValue.trim()) {
          if (!replacedText) {
            textNode.nodeValue = textNode.nodeValue.replace(/\S[\s\S]*/, 'Health');
            replacedText = true;
          } else {
            textNode.nodeValue = '';
          }
        }
      }
      if (!replacedText) {
        clonedLink.appendChild(document.createTextNode('Health'));
      }

      if (nodesEntry) {
        nodesEntry.item.insertAdjacentElement('afterend', clonedItem);
      } else if (channelsEntry) {
        channelsEntry.item.insertAdjacentElement('beforebegin', clonedItem);
      } else {
        listEl.insertBefore(clonedItem, listEl.firstChild);
      }

      // Also inject Flasher directly after Health in the mobile "More" menu
      if (!listEl.querySelector('[data-cmh-nav="flasher-mobile"]')) {
        const flasherItem = sampleEntry.item.cloneNode(true);
        const flasherLink =
          flasherItem.tagName === 'A' ? flasherItem : flasherItem.querySelector('a');
        if (flasherLink) {
          flasherLink.setAttribute('href', '#/flasher');
          flasherLink.setAttribute('data-cmh-nav', 'flasher-mobile');
          flasherLink.removeAttribute('aria-current');
          flasherLink.classList.remove('active', 'current', 'selected');

          const fSvg = flasherLink.querySelector('svg');
          if (fSvg) {
            fSvg.setAttribute('viewBox', '0 0 24 24');
            fSvg.setAttribute('fill', 'none');
            fSvg.setAttribute('stroke', 'currentColor');
            fSvg.setAttribute('stroke-width', '2');
            fSvg.setAttribute('stroke-linecap', 'round');
            fSvg.setAttribute('stroke-linejoin', 'round');
            fSvg.innerHTML = '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>';
          }

          let replacedFlashText = false;
          const fWalker = document.createTreeWalker(flasherLink, NodeFilter.SHOW_TEXT);
          let fText;
          while ((fText = fWalker.nextNode())) {
            if (fText.nodeValue && fText.nodeValue.trim()) {
              if (!replacedFlashText) {
                fText.nodeValue = fText.nodeValue.replace(/\S[\s\S]*/, 'Flasher');
                replacedFlashText = true;
              } else {
                fText.nodeValue = '';
              }
            }
          }
          if (!replacedFlashText) {
            flasherLink.appendChild(document.createTextNode('Flasher'));
          }

          clonedItem.insertAdjacentElement('afterend', flasherItem);
        }
      }
    }
  }

  function createNavTabItem(href, navKey, label, sampleLink, wrapLi) {
    const link = document.createElement('a');
    link.href = href;
    link.setAttribute('data-cmh-nav', navKey);
    link.textContent = label;

    if (wrapLi) {
      const li = document.createElement('li');
      const sampleLi = sampleLink ? sampleLink.parentElement : null;
      if (sampleLi) {
        const liClasses = Array.from(sampleLi.classList).filter(
          (c) => !/active|current|selected/i.test(c)
        );
        if (liClasses.length) li.className = liClasses.join(' ');
      }
      li.appendChild(link);
      return { link, wrapper: li };
    }
    return { link, wrapper: link };
  }

  function ensureNavTab() {
    const navInfo = findNavContainer();
    captureNavStyles(navInfo);

    if (!navInfo) {
      ensureMobileNavItem(null);
      return;
    }

    const { container, sampleLink, nodesLink, wrapLi } = navInfo;

    let healthLink = document.querySelector('[data-cmh-nav="health"]');
    let healthWrapper;
    if (healthLink && document.body.contains(healthLink)) {
      healthWrapper = wrapLi ? healthLink.closest('li') || healthLink : healthLink;
    } else {
      const created = createNavTabItem('#/health', 'health', 'Health', sampleLink, wrapLi);
      healthLink = created.link;
      healthWrapper = created.wrapper;
      insertHealthAfterNodes(container, healthWrapper, nodesLink, wrapLi);
    }

    if (nodesLink) {
      const anchor = wrapLi ? nodesLink.closest('li') || nodesLink : nodesLink;
      if (
        anchor &&
        anchor.parentElement === container &&
        anchor.nextElementSibling !== healthWrapper
      ) {
        anchor.insertAdjacentElement('afterend', healthWrapper);
      }
    }

    // Ensure Flasher tab sits cleanly right after Health
    let flasherLink = document.querySelector('[data-cmh-nav="flasher"]');
    let flasherWrapper;
    if (flasherLink && document.body.contains(flasherLink)) {
      flasherWrapper = wrapLi ? flasherLink.closest('li') || flasherLink : flasherLink;
    } else {
      const created = createNavTabItem('#/flasher', 'flasher', 'Flasher', sampleLink, wrapLi);
      flasherLink = created.link;
      flasherWrapper = created.wrapper;
      if (healthWrapper && healthWrapper.parentElement === container) {
        healthWrapper.insertAdjacentElement('afterend', flasherWrapper);
      } else {
        container.appendChild(flasherWrapper);
      }
    }

    if (
      healthWrapper &&
      healthWrapper.parentElement === container &&
      healthWrapper.nextElementSibling !== flasherWrapper
    ) {
      healthWrapper.insertAdjacentElement('afterend', flasherWrapper);
    }

    ensureMobileNavItem(container);
    updateNavActiveState();
  }

  function applyNavLinkState(link, isActive) {
    if (!link) return;
    const ns = state.navStyle || {};

    if (isActive) {
      if (ns.activeClassName) {
        link.className = ns.activeClassName;
      } else if (ns.inactiveClassName) {
        link.className = `${ns.inactiveClassName} active cmh-nav-active-fallback`;
      } else {
        link.className = 'cmh-nav-fallback active cmh-nav-active-fallback';
      }
      link.setAttribute('aria-current', 'page');

      if (!ns.activeClassName && ns.computedActive) {
        if (ns.computedActive.backgroundColor && ns.computedActive.backgroundColor !== 'rgba(0, 0, 0, 0)') {
          link.style.backgroundColor = ns.computedActive.backgroundColor;
        }
        if (ns.computedActive.color) {
          link.style.color = ns.computedActive.color;
        }
      } else {
        link.style.backgroundColor = '';
        link.style.color = '';
      }
    } else {
      if (ns.inactiveClassName) {
        link.className = ns.inactiveClassName;
      } else {
        link.className = 'cmh-nav-fallback';
      }
      link.removeAttribute('aria-current');
      link.style.backgroundColor = '';
      link.style.color = '';
    }

    if (!ns.inactiveClassName && ns.computedInactive) {
      link.style.fontSize = ns.computedInactive.fontSize || '';
      link.style.fontWeight = ns.computedInactive.fontWeight || '500';
      link.style.padding = ns.computedInactive.padding || '';
      link.style.borderRadius = ns.computedInactive.borderRadius || '';
      link.style.lineHeight = ns.computedInactive.lineHeight || '';
    }
  }

  function updateNavActiveState() {
    applyNavLinkState(document.querySelector('[data-cmh-nav="health"]'), isHealthRoute());
    applyNavLinkState(document.querySelector('[data-cmh-nav="flasher"]'), isFlasherRoute());
  }

  // -------------------------------------------------------------------------
  // Route Handling: #/health, #/health/<pubkey> & #/flasher
  // -------------------------------------------------------------------------
  function parseHealthRoute() {
    const hash = window.location.hash || '';
    const match = hash.match(/^#\/health(?:\/([0-9a-fA-F]{8,64}))?(?:[/?#].*)?$/i);
    if (!match) return null;
    return { pubkey: match[1] ? match[1].toLowerCase() : null };
  }

  function isHealthRoute() {
    return parseHealthRoute() !== null;
  }

  function isFlasherRoute() {
    return /^#\/flasher(?:[/?#].*)?$/i.test(window.location.hash || '');
  }

  function renderFlasherView() {
    const root = mountHealthView();
    root.classList.add('cmh-flasher-mode');
    if (!root.querySelector('.cmh-flasher-frame')) {
      const src = `${API_BASE}/flasher?embed=1`;
      root.innerHTML = `<iframe class="cmh-flasher-frame" src="${escHtml(src)}" title="CarinthiaMesh Observer Web-Flasher" allow="serial; clipboard-write"></iframe>`;
    }
    syncDocumentTitle();
  }

  function findMainMountTarget() {
    const selectors = ['main', '#app main', '#root main', '.main-content', '#content', '#app', '#root'];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && !el.closest('.cmh-root')) return el;
    }
    return document.body;
  }

  function hideNonAddonSiblings(target) {
    if (!target) return;
    for (const child of Array.from(target.children)) {
      if (child.id === 'cmh-health-view') continue;
      // Do not hide header/nav if target is #app or body
      const tag = child.tagName;
      if (
        tag === 'HEADER' ||
        tag === 'NAV' ||
        child.querySelector('[data-cmh-nav="health"]') ||
        child.querySelector('[data-cmh-nav="flasher"]')
      ) {
        continue;
      }
      const alreadyTracked = state.hiddenSiblings.some((item) => item.el === child);
      if (!alreadyTracked) {
        state.hiddenSiblings.push({ el: child, prevDisplay: child.style.display });
      }
      if (child.style.display !== 'none') {
        child.style.display = 'none';
      }
    }
  }

  function restoreHiddenSiblings() {
    for (const item of state.hiddenSiblings) {
      if (item.el && document.body.contains(item.el)) {
        item.el.style.display = item.prevDisplay;
      }
    }
    state.hiddenSiblings = [];
  }

  function mountHealthView() {
    const target = findMainMountTarget();
    let viewEl = document.getElementById('cmh-health-view');

    // If CoreScope finished rendering <main> after we mounted into a fallback container, re-parent cleanly
    if (viewEl && document.body.contains(viewEl)) {
      if (viewEl.parentElement !== target) {
        restoreHiddenSiblings();
        target.appendChild(viewEl);
      }
      hideNonAddonSiblings(target);
      return viewEl;
    }

    restoreHiddenSiblings();
    hideNonAddonSiblings(target);

    viewEl = document.createElement('div');
    viewEl.id = 'cmh-health-view';
    viewEl.className = 'cmh-root';
    target.appendChild(viewEl);
    return viewEl;
  }

  function unmountHealthView() {
    stopRefreshLoop();
    const viewEl = document.getElementById('cmh-health-view');
    if (viewEl) viewEl.remove();

    restoreHiddenSiblings();
  }

  function ensureMountedAddonView() {
    if (isFlasherRoute()) {
      renderFlasherView();
    } else if (isHealthRoute()) {
      const existing = document.getElementById('cmh-health-view');
      const hadContent = existing && document.body.contains(existing) && existing.children.length > 0;
      mountHealthView();
      if (!hadContent) {
        renderHealthView();
      }
    }
  }

  function startRefreshLoop() {
    stopRefreshLoop();
    state.refreshTimer = setInterval(() => {
      if (!isHealthRoute()) return;
      if (state.selectedPubkey) {
        loadDetail(state.selectedPubkey, state.detailHours, true);
      } else {
        loadRepeaterList(true);
      }
    }, REFRESH_INTERVAL_MS);
  }

  function stopRefreshLoop() {
    if (state.refreshTimer) {
      clearInterval(state.refreshTimer);
      state.refreshTimer = null;
    }
  }

  // -------------------------------------------------------------------------
  // Rendering: #/health List View
  // -------------------------------------------------------------------------
  async function loadRepeaterList(silent) {
    if (!silent) {
      state.loadingList = true;
      state.listError = null;
      renderHealthView();
    }
    try {
      state.repeaters = await fetchRepeaters();
      state.lastFetchedAt = new Date().toISOString();
      state.listError = null;
    } catch (err) {
      state.listError = err.message || 'Verbindungsfehler';
    } finally {
      state.loadingList = false;
      if (isHealthRoute() && !state.selectedPubkey) {
        renderHealthView();
      }
    }
  }

  function getSortedFilteredRepeaters() {
    const q = state.searchQuery.trim().toLowerCase();
    const filtered = state.repeaters.filter((r) => {
      if (!q) return true;
      return (
        (r.name && r.name.toLowerCase().includes(q)) ||
        (r.pubkey && r.pubkey.toLowerCase().includes(q)) ||
        (r.observer_name && r.observer_name.toLowerCase().includes(q)) ||
        (r.observer_id && r.observer_id.toLowerCase().includes(q))
      );
    });

    const dir = state.sortDir === 'asc' ? 1 : -1;
    const key = state.sortKey;

    filtered.sort((a, b) => {
      let va = a[key];
      let vb = b[key];
      if (key === 'name') {
        va = (a.name || a.pubkey || '').toLowerCase();
        vb = (b.name || b.pubkey || '').toLowerCase();
        return va.localeCompare(vb) * dir;
      }
      if (key === 'online') {
        va = getHealthStatus(a).rank;
        vb = getHealthStatus(b).rank;
      }
      if (key === 'batt') {
        va = isFiniteNum(a.batt_pct) ? a.batt_pct : isFiniteNum(a.batt_mv) ? a.batt_mv / 100 : -Infinity;
        vb = isFiniteNum(b.batt_pct) ? b.batt_pct : isFiniteNum(b.batt_mv) ? b.batt_mv / 100 : -Infinity;
      }
      if (key === 'last_seen') {
        va = a.last_seen ? Date.parse(a.last_seen) : -Infinity;
        vb = b.last_seen ? Date.parse(b.last_seen) : -Infinity;
      }
      const na = isFiniteNum(va) ? va : -Infinity;
      const nb = isFiniteNum(vb) ? vb : -Infinity;
      if (na === nb) return 0;
      return (na > nb ? 1 : -1) * dir;
    });
    return filtered;
  }

  function renderListView(root) {
    const total = state.repeaters.length;
    const onlineCount = state.repeaters.filter((r) => getHealthStatus(r).state === 'online').length;
    const uncertainCount = state.repeaters.filter((r) => getHealthStatus(r).state === 'uncertain').length;
    const battVals = state.repeaters.map((r) => r.batt_mv).filter(isFiniteNum);
    const avgBatt = battVals.length
      ? Math.round(battVals.reduce((a, b) => a + b, 0) / battVals.length)
      : null;
    const tempVals = state.repeaters.map((r) => r.temp_c).filter(isFiniteNum);
    const minTemp = tempVals.length ? Math.min(...tempVals) : null;
    const maxTemp = tempVals.length ? Math.max(...tempVals) : null;

    const rows = getSortedFilteredRepeaters();

    const sortArrow = (k) =>
      state.sortKey === k
        ? `<span class="cmh-sort-ind">${state.sortDir === 'asc' ? '▲' : '▼'}</span>`
        : '';

    const tableBody = state.loadingList && total === 0
      ? `<tr><td colspan="9" class="cmh-empty">Lade Repeater-Health-Daten…</td></tr>`
      : state.listError && total === 0
      ? `<tr><td colspan="9" class="cmh-empty cmh-c-red">Fehler beim Laden: ${escHtml(state.listError)}</td></tr>`
      : rows.length === 0
      ? `<tr><td colspan="9" class="cmh-empty">Keine Repeater gefunden.</td></tr>`
      : rows
          .map((r) => {
            const battClass = batteryColorClass(r.batt_mv, r.batt_pct);
            const tempClass = tempColorClass(r.temp_c);
            return `
              <tr data-cmh-row="${escHtml(r.pubkey)}">
                <td>
                  <div class="cmh-name-cell">
                    <span class="cmh-name-primary">${escHtml(r.name || 'Unbenannter Repeater')}</span>
                    <span class="cmh-name-key cmh-mono" title="${escHtml(r.pubkey)}">${escHtml(shortKey(r.pubkey))}</span>
                  </div>
                </td>
                <td>
                  ${renderStatusHtml(r)}
                </td>
                <td class="cmh-num cmh-align-right ${battClass}">${escHtml(formatBattery(r.batt_mv, r.batt_pct))}</td>
                <td class="cmh-num cmh-align-right">${escHtml(formatUptime(r.uptime_s))}</td>
                <td class="cmh-num cmh-align-right ${tempClass}">${escHtml(formatTemp(r.temp_c))}</td>
                <td class="cmh-num cmh-align-right">${escHtml(formatNoiseFloor(r.noise_floor))}</td>
                <td class="cmh-num cmh-align-right">${escHtml(formatDutyCycle(r.tx_duty_cycle_pct, r.rx_duty_cycle_pct))}</td>
                <td class="cmh-num cmh-align-right">${escHtml(formatRttSignal(r))}</td>
                <td class="cmh-num cmh-align-right cmh-c-muted" title="${escHtml(formatExactTime(r.last_seen))}">${escHtml(formatRelativeTime(r.last_seen))}</td>
              </tr>
            `;
          })
          .join('');

    root.innerHTML = `
      <div class="cmh-container">
        <div class="cmh-header">
          <div class="cmh-title-group">
            <h1 class="cmh-title">Repeater Health</h1>
            <span class="cmh-subtitle cmh-num">${
              state.lastFetchedAt
                ? `Aktualisiert: ${formatExactTime(state.lastFetchedAt)}`
                : ''
            }</span>
          </div>
          <div class="cmh-controls">
            <input type="search" class="cmh-input" id="cmh-search" placeholder="Name, Pubkey oder Observer…" value="${escHtml(state.searchQuery)}" />
            <button type="button" class="cmh-btn" id="cmh-refresh">Aktualisieren</button>
          </div>
        </div>

        <div class="cmh-kpis">
          <div class="cmh-kpi">
            <div class="cmh-kpi-label">Repeater Online</div>
            <div class="cmh-kpi-value cmh-num">
              <span class="cmh-c-green">${onlineCount}</span>
              <span class="cmh-c-muted"> / ${total}</span>
            </div>
            <div class="cmh-kpi-sub cmh-num">${
              total > 0
                ? `${Math.round((onlineCount / total) * 100)}% erreichbar${uncertainCount > 0 ? ` · ${uncertainCount} unsicher` : ''}`
                : '—'
            }</div>
          </div>
          <div class="cmh-kpi">
            <div class="cmh-kpi-label">Ø Akkuspannung</div>
            <div class="cmh-kpi-value cmh-num ${batteryColorClass(avgBatt, null)}">${avgBatt !== null ? avgBatt + ' mV' : '—'}</div>
            <div class="cmh-kpi-sub cmh-num">${battVals.length} Sensoren</div>
          </div>
          <div class="cmh-kpi">
            <div class="cmh-kpi-label">Temperatur (Min / Max)</div>
            <div class="cmh-kpi-value cmh-num">${
              minTemp !== null ? `${minTemp.toFixed(1)}° / ${maxTemp.toFixed(1)} °C` : '—'
            }</div>
            <div class="cmh-kpi-sub cmh-num">${tempVals.length} Sensoren</div>
          </div>
        </div>

        <div class="cmh-table-wrap">
          <table class="cmh-table">
            <thead>
              <tr>
                <th data-sort="name">Name${sortArrow('name')}</th>
                <th data-sort="online">Status${sortArrow('online')}</th>
                <th data-sort="batt" class="cmh-align-right">Akku${sortArrow('batt')}</th>
                <th data-sort="uptime_s" class="cmh-align-right">Uptime${sortArrow('uptime_s')}</th>
                <th data-sort="temp_c" class="cmh-align-right">Temp${sortArrow('temp_c')}</th>
                <th data-sort="noise_floor" class="cmh-align-right">Noise Floor${sortArrow('noise_floor')}</th>
                <th data-sort="tx_duty_cycle_pct" class="cmh-align-right">Duty Cycle (TX / RX)${sortArrow('tx_duty_cycle_pct')}</th>
                <th data-sort="rtt_ms" class="cmh-align-right">RTT / Signal${sortArrow('rtt_ms')}</th>
                <th data-sort="last_seen" class="cmh-align-right">Letzter Check${sortArrow('last_seen')}</th>
              </tr>
            </thead>
            <tbody>
              ${tableBody}
            </tbody>
          </table>
        </div>
      </div>
    `;

    // Bind events
    const searchEl = root.querySelector('#cmh-search');
    if (searchEl) {
      searchEl.addEventListener('input', (e) => {
        state.searchQuery = e.target.value;
        renderListView(root);
        const refocus = root.querySelector('#cmh-search');
        if (refocus) {
          refocus.focus();
          refocus.setSelectionRange(refocus.value.length, refocus.value.length);
        }
      });
    }

    const refreshBtn = root.querySelector('#cmh-refresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => loadRepeaterList(false));
    }

    root.querySelectorAll('thead th[data-sort]').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.getAttribute('data-sort');
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.sortKey = key;
          state.sortDir = key === 'name' ? 'asc' : 'desc';
        }
        renderListView(root);
      });
    });

    root.querySelectorAll('tbody tr[data-cmh-row]').forEach((tr) => {
      tr.addEventListener('click', () => {
        const pk = tr.getAttribute('data-cmh-row');
        if (pk) {
          window.location.hash = `#/health/${pk}`;
        }
      });
    });
  }

  // -------------------------------------------------------------------------
  // Rendering: #/health/<pubkey> Detail View
  // -------------------------------------------------------------------------
  async function loadDetail(pubkey, hours, silent) {
    state.selectedPubkey = pubkey;
    state.detailHours = hours;
    if (!silent) {
      state.loadingDetail = true;
      state.detailError = null;
      renderHealthView();
    }
    try {
      const data = await fetchNodeHealth(pubkey, hours, true);
      if (!data) {
        state.detailData = null;
        state.detailError = 'Für diesen Pubkey liegen keine Health-Daten vor.';
      } else {
        state.detailData = data;
        state.detailError = null;
      }
    } catch (err) {
      state.detailError = err.message || 'Fehler beim Laden';
    } finally {
      state.loadingDetail = false;
      if (isHealthRoute() && state.selectedPubkey === pubkey) {
        renderHealthView();
      }
    }
  }

  function renderDetailView(root) {
    if (state.loadingDetail && !state.detailData) {
      root.innerHTML = `
        <div class="cmh-container">
          <div class="cmh-detail-topbar">
            <a href="#/health" class="cmh-btn">← Zurück zur Übersicht</a>
          </div>
          <div class="cmh-empty">Lade Repeater-Details…</div>
        </div>
      `;
      return;
    }

    if (state.detailError || !state.detailData || !state.detailData.latest) {
      root.innerHTML = `
        <div class="cmh-container">
          <div class="cmh-detail-topbar">
            <a href="#/health" class="cmh-btn">← Zurück zur Übersicht</a>
          </div>
          <div class="cmh-empty cmh-c-red">${escHtml(state.detailError || 'Keine Daten verfügbar.')}</div>
        </div>
      `;
      return;
    }

    const latest = state.detailData.latest;
    const history = state.detailData.history || [];
    const pkt = parsePacketStats(latest);
    const observerInfo = getObserverDisplay(latest);

    const totalFlood = (pkt.recv_flood || 0) + (pkt.sent_flood || 0);
    const totalDirect = (pkt.recv_direct || 0) + (pkt.sent_direct || 0);
    const hasSplit = totalFlood + totalDirect > 0;
    const floodPct = hasSplit ? (totalFlood / (totalFlood + totalDirect)) * 100 : 0;

    const battUseMv = history.some((h) => isFiniteNum(h.batt_mv));
    const rangeLabel =
      state.detailHours >= 720 ? '30d' : state.detailHours >= 168 ? '7d' : '24h';

    root.innerHTML = `
      <div class="cmh-container">
        <div class="cmh-detail-topbar">
          <div class="cmh-detail-head-row">
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
              <a href="#/health" class="cmh-btn">← Übersicht</a>
              <h1 class="cmh-title">${escHtml(latest.name || 'Unbenannter Repeater')}</h1>
              ${renderStatusHtml(latest)}
            </div>
            <div class="cmh-controls">
              <button type="button" class="cmh-btn ${state.detailHours === 24 ? 'cmh-btn-active' : ''}" data-hours="24">24h</button>
              <button type="button" class="cmh-btn ${state.detailHours === 168 ? 'cmh-btn-active' : ''}" data-hours="168">7d</button>
              <button type="button" class="cmh-btn ${state.detailHours === 720 ? 'cmh-btn-active' : ''}" data-hours="720">30d</button>
              <button type="button" class="cmh-btn" id="cmh-detail-refresh">Aktualisieren</button>
            </div>
          </div>
          <div class="cmh-detail-meta">
            <button type="button" class="cmh-copy-key cmh-mono" data-copy="${escHtml(latest.pubkey)}" title="${escHtml(latest.pubkey)} – klicken zum Kopieren">
              ${escHtml(shortKey(latest.pubkey))}
            </button>
            ${
              observerInfo
                ? `<span class="cmh-meta-sep">·</span>
                   <span>Observer: <button type="button" class="cmh-copy-key ${observerInfo.isMono ? 'cmh-mono' : ''}" data-copy="${escHtml(observerInfo.copyValue)}" title="${escHtml(observerInfo.tooltip)}" style="color:#ede9fe">${escHtml(observerInfo.label)}</button></span>`
                : ''
            }
            <span class="cmh-meta-sep">·</span>
            <span class="cmh-num" title="${escHtml(formatExactTime(latest.last_seen))}">
              Letzter Check: ${escHtml(formatRelativeTime(latest.last_seen))} (${escHtml(formatExactTime(latest.last_seen))})
            </span>
          </div>
        </div>

        <div class="cmh-kpis">
          <div class="cmh-kpi">
            <div class="cmh-kpi-label">Akku</div>
            <div class="cmh-kpi-value cmh-num ${batteryColorClass(latest.batt_mv, latest.batt_pct)}">${escHtml(formatBattery(latest.batt_mv, latest.batt_pct))}</div>
          </div>
          <div class="cmh-kpi">
            <div class="cmh-kpi-label">Uptime</div>
            <div class="cmh-kpi-value cmh-num">${escHtml(formatUptime(latest.uptime_s))}</div>
          </div>
          <div class="cmh-kpi">
            <div class="cmh-kpi-label">Temperatur</div>
            <div class="cmh-kpi-value cmh-num ${tempColorClass(latest.temp_c)}">${escHtml(formatTemp(latest.temp_c))}</div>
            <div class="cmh-kpi-sub cmh-num">${
              [
                isFiniteNum(latest.humidity) ? `${latest.humidity.toFixed(0)}% rF` : null,
                isFiniteNum(latest.pressure_hpa) ? `${latest.pressure_hpa.toFixed(1)} hPa` : null,
              ]
                .filter(Boolean)
                .join(' · ') || '—'
            }</div>
          </div>
          <div class="cmh-kpi">
            <div class="cmh-kpi-label">Noise Floor</div>
            <div class="cmh-kpi-value cmh-num">${escHtml(formatNoiseFloor(latest.noise_floor))}</div>
          </div>
          <div class="cmh-kpi">
            <div class="cmh-kpi-label">Duty Cycle (TX / RX)</div>
            <div class="cmh-kpi-value cmh-num">${escHtml(formatDutyCycle(latest.tx_duty_cycle_pct, latest.rx_duty_cycle_pct))}</div>
          </div>
          <div class="cmh-kpi">
            <div class="cmh-kpi-label">RTT / Signal</div>
            <div class="cmh-kpi-value cmh-num">${escHtml(formatRttSignal(latest))}</div>
          </div>
        </div>

        <div class="cmh-charts-grid">
          <div class="cmh-card">
            <div class="cmh-card-head">
              <h2 class="cmh-card-title">Akku (${battUseMv ? 'mV' : '%'}) · ${rangeLabel}</h2>
              <span class="cmh-card-stat cmh-num ${batteryColorClass(latest.batt_mv, latest.batt_pct)}">${escHtml(formatBattery(latest.batt_mv, latest.batt_pct))}</span>
            </div>
            <div id="cmh-chart-batt"></div>
          </div>

          <div class="cmh-card">
            <div class="cmh-card-head">
              <h2 class="cmh-card-title">Temperatur (°C) · ${rangeLabel}</h2>
              <span class="cmh-card-stat cmh-num ${tempColorClass(latest.temp_c)}">${escHtml(formatTemp(latest.temp_c))}</span>
            </div>
            <div id="cmh-chart-temp"></div>
          </div>

          <div class="cmh-card">
            <div class="cmh-card-head">
              <h2 class="cmh-card-title">Noise Floor (dBm) · ${rangeLabel}</h2>
              <span class="cmh-card-stat cmh-num cmh-c-accent">${escHtml(formatNoiseFloor(latest.noise_floor))}</span>
            </div>
            <div id="cmh-chart-noise"></div>
          </div>
        </div>

        <div class="cmh-two-col">
          <div class="cmh-card">
            <div class="cmh-card-head">
              <h2 class="cmh-card-title">Flood / Direct Paketstatistik</h2>
              <span class="cmh-subtitle cmh-num">${
                hasSplit ? `Flood ${floodPct.toFixed(0)}% · Direct ${(100 - floodPct).toFixed(0)}%` : ''
              }</span>
            </div>
            ${
              hasSplit
                ? `<div class="cmh-ratio-bar">
                     <div class="cmh-ratio-flood" style="width:${floodPct.toFixed(1)}%"></div>
                     <div class="cmh-ratio-direct" style="width:${(100 - floodPct).toFixed(1)}%"></div>
                   </div>`
                : ''
            }
            <div class="cmh-stat-grid cmh-num">
              <div class="cmh-stat-item">
                <div class="cmh-stat-label">Empfangen (Gesamt)</div>
                <div class="cmh-stat-val">${pkt.packets_recv !== null ? pkt.packets_recv.toLocaleString('de-AT') : '—'}</div>
              </div>
              <div class="cmh-stat-item">
                <div class="cmh-stat-label">Gesendet (Gesamt)</div>
                <div class="cmh-stat-val">${pkt.packets_sent !== null ? pkt.packets_sent.toLocaleString('de-AT') : '—'}</div>
              </div>
              <div class="cmh-stat-item">
                <div class="cmh-stat-label">Flood Empfangen</div>
                <div class="cmh-stat-val cmh-c-accent">${pkt.recv_flood !== null ? pkt.recv_flood.toLocaleString('de-AT') : '—'}</div>
              </div>
              <div class="cmh-stat-item">
                <div class="cmh-stat-label">Flood Gesendet</div>
                <div class="cmh-stat-val cmh-c-accent">${pkt.sent_flood !== null ? pkt.sent_flood.toLocaleString('de-AT') : '—'}</div>
              </div>
              <div class="cmh-stat-item">
                <div class="cmh-stat-label">Direct Empfangen</div>
                <div class="cmh-stat-val cmh-c-green">${pkt.recv_direct !== null ? pkt.recv_direct.toLocaleString('de-AT') : '—'}</div>
              </div>
              <div class="cmh-stat-item">
                <div class="cmh-stat-label">Direct Gesendet</div>
                <div class="cmh-stat-val cmh-c-green">${pkt.sent_direct !== null ? pkt.sent_direct.toLocaleString('de-AT') : '—'}</div>
              </div>
              ${
                pkt.tx_air_secs !== null || pkt.rx_air_secs !== null
                  ? `<div class="cmh-stat-item">
                       <div class="cmh-stat-label">Airtime (TX / RX)</div>
                       <div class="cmh-stat-val">${pkt.tx_air_secs ?? '—'}s / ${pkt.rx_air_secs ?? '—'}s</div>
                     </div>`
                  : ''
              }
              ${
                pkt.err_events !== null
                  ? `<div class="cmh-stat-item">
                       <div class="cmh-stat-label">Error Events</div>
                       <div class="cmh-stat-val ${pkt.err_events > 0 ? 'cmh-c-yellow' : ''}">${pkt.err_events}</div>
                     </div>`
                  : ''
              }
            </div>
          </div>

          <div class="cmh-card">
            <div class="cmh-card-head">
              <h2 class="cmh-card-title">Owner Info</h2>
            </div>
            ${
              latest.owner_info
                ? `<pre class="cmh-owner-pre">${escHtml(latest.owner_info)}</pre>`
                : `<div class="cmh-c-muted" style="font-size:0.82rem">Keine Owner-Info hinterlegt.</div>`
            }
          </div>
        </div>
      </div>
    `;

    // Render SVG Charts
    buildSvgChart(root.querySelector('#cmh-chart-batt'), {
      points: history.map((h) => ({
        timestamp: h.timestamp,
        value: battUseMv ? h.batt_mv : h.batt_pct,
        extra: battUseMv && isFiniteNum(h.batt_pct) ? `${Math.round(h.batt_pct)}%` : null,
      })),
      color: '#4ade80',
      unit: battUseMv ? 'mV' : '%',
      hours: state.detailHours,
      decimals: 0,
    });

    buildSvgChart(root.querySelector('#cmh-chart-temp'), {
      points: history.map((h) => ({ timestamp: h.timestamp, value: h.temp_c })),
      color: '#facc15',
      unit: '°C',
      hours: state.detailHours,
      decimals: 1,
    });

    buildSvgChart(root.querySelector('#cmh-chart-noise'), {
      points: history.map((h) => ({ timestamp: h.timestamp, value: h.noise_floor })),
      color: '#a78bfa',
      unit: 'dBm',
      hours: state.detailHours,
      decimals: 0,
    });

    // Bind buttons
    root.querySelectorAll('button[data-hours]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hrs = parseInt(btn.getAttribute('data-hours'), 10);
        if (hrs && hrs !== state.detailHours) {
          loadDetail(latest.pubkey, hrs, false);
        }
      });
    });

    const refreshBtn = root.querySelector('#cmh-detail-refresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => loadDetail(latest.pubkey, state.detailHours, false));
    }

    root.querySelectorAll('button[data-copy]').forEach((copyBtn) => {
      copyBtn.addEventListener('click', () => {
        const val = copyBtn.getAttribute('data-copy');
        if (val && navigator.clipboard) {
          navigator.clipboard.writeText(val).then(() => {
            const orig = copyBtn.textContent;
            copyBtn.textContent = 'Kopiert!';
            setTimeout(() => {
              copyBtn.textContent = orig;
            }, 1200);
          });
        }
      });
    });
  }

  function renderHealthView() {
    const root = mountHealthView();
    root.classList.remove('cmh-flasher-mode');
    if (state.selectedPubkey) {
      renderDetailView(root);
    } else {
      renderListView(root);
    }
    syncDocumentTitle();
  }

  // -------------------------------------------------------------------------
  // Node-Analytics Injection (#/analytics, #/nodes, etc.)
  // -------------------------------------------------------------------------
  const PUBKEY_REGEX = /\b([0-9a-fA-F]{64})\b/;

  function detectActivePubkey() {
    // 1. Check URL hash & search params first
    const hashMatch = (window.location.hash || '').match(PUBKEY_REGEX);
    if (hashMatch) return hashMatch[1].toLowerCase();

    const searchMatch = (window.location.search || '').match(PUBKEY_REGEX);
    if (searchMatch) return searchMatch[1].toLowerCase();

    // 2. Only scan DOM on relevant CoreScope pages (analytics, nodes, node, detail)
    const hashLower = (window.location.hash || '').toLowerCase();
    const isRelevantPage =
      hashLower.includes('analytics') ||
      hashLower.includes('node') ||
      hashLower.includes('repeater') ||
      hashLower === '' ||
      hashLower === '#/';
    if (!isRelevantPage) return null;

    // Look for data-pubkey attribute first
    const attrEl = document.querySelector('[data-pubkey]');
    if (attrEl && !attrEl.closest('.cmh-root, .cmh-injected')) {
      const m = (attrEl.getAttribute('data-pubkey') || '').match(PUBKEY_REGEX);
      if (m) return m[1].toLowerCase();
    }

    // Scan detail panels / monospace / code elements for a 64-char hex pubkey
    const candidates = document.querySelectorAll(
      'main code, main pre, main [class*="key"], main [class*="mono"], main [class*="detail"], [class*="modal"] code, [class*="drawer"] code, [class*="panel"] code'
    );
    for (const el of candidates) {
      if (el.closest('.cmh-root, .cmh-injected')) continue;
      if (el.offsetParent === null) continue; // skip hidden elements
      const text = el.textContent || '';
      const m = text.match(PUBKEY_REGEX);
      if (m) return m[1].toLowerCase();
    }

    return null;
  }

  function isNodesDetailRoute() {
    return /^#\/nodes?\/[0-9a-fA-F]{64}(?:[/?#].*)?$/i.test(window.location.hash || '');
  }

  function removeNodeDetailRows() {
    document.querySelectorAll('[data-cm-health-row="1"]').forEach((el) => el.remove());
  }

  function removeInjectedSection() {
    document.querySelectorAll('.cmh-injected').forEach((el) => el.remove());
    removeNodeDetailRows();
    state.lastInjectedPubkey = null;
  }

  function findNodeDetailTable() {
    const scope = document.querySelector('main') || document.getElementById('app') || document.body;
    const labelRegex = /^(status|last heard|traffic share|bridge score|location|first seen|advertised)$/i;

    const allEls = scope.querySelectorAll('th, td, dt, span, div, label, p');
    let matchedLabel = null;
    for (const el of allEls) {
      if (el.closest('.cmh-root, .cmh-injected, [data-cm-health-row="1"], header, nav')) continue;
      if (el.children.length > 0) continue;
      if (el.offsetParent === null) continue;
      const txt = (el.textContent || '').trim();
      if (labelRegex.test(txt)) {
        matchedLabel = el;
        // Prefer Traffic share / Bridge score / Location as they are strictly inside the bottom detail table
        if (/^(traffic share|bridge score|location|last heard)$/i.test(txt)) {
          break;
        }
      }
    }

    if (!matchedLabel) return null;

    // Case 1: Standard HTML <table>
    const table = matchedLabel.closest('table');
    if (table) {
      const sampleRow = matchedLabel.closest('tr');
      const tbody = (sampleRow && sampleRow.parentElement) || table.querySelector('tbody') || table;
      return { kind: 'table', container: tbody, sampleRow };
    }

    // Case 2: Definition list <dl>
    const dl = matchedLabel.closest('dl');
    if (dl) {
      const sampleDt = matchedLabel.closest('dt') || matchedLabel;
      const sampleDd = sampleDt.nextElementSibling;
      return { kind: 'dl', container: dl, sampleLabel: sampleDt, sampleValue: sampleDd };
    }

    // Case 3: Div/Flex/Grid key-value rows
    let row = matchedLabel.parentElement;
    while (
      row &&
      row !== scope &&
      row !== document.body &&
      row.parentElement &&
      row.parentElement !== document.body
    ) {
      const parent = row.parentElement;
      const siblings = Array.from(parent.children).filter(
        (c) => !c.hasAttribute('data-cm-health-row') && c.offsetParent !== null
      );
      if (row.children.length >= 2 && siblings.length >= 3) {
        return {
          kind: 'rows',
          container: parent,
          sampleRow: row,
          sampleLabel: row.children[0],
          sampleValue: row.children[1],
        };
      }
      row = parent;
    }

    return null;
  }

  function buildNodeDetailHealthRows(latest) {
    const rows = [];

    // 1. Health Status
    const statusHtml = `
      <span class="cmh-kv-val">
        ${renderStatusHtml(latest)}
        <span class="cmh-kv-muted" title="${escHtml(formatExactTime(latest.last_seen))}">
          Check ${escHtml(formatRelativeTime(latest.last_seen))}
        </span>
        <a href="#/health/${escHtml(latest.pubkey)}" class="cmh-kv-link">Details →</a>
      </span>
    `;
    rows.push({ label: 'Health Status', html: statusHtml });

    // 2. Akku (progress bar + % + mV)
    if (isFiniteNum(latest.batt_pct) || isFiniteNum(latest.batt_mv)) {
      const pct = isFiniteNum(latest.batt_pct)
        ? Math.max(0, Math.min(100, latest.batt_pct))
        : null;
      const barColor =
        pct !== null
          ? pct >= 50
            ? '#4ade80'
            : pct >= 25
            ? '#facc15'
            : '#f87171'
          : isFiniteNum(latest.batt_mv)
          ? latest.batt_mv >= 3800
            ? '#4ade80'
            : latest.batt_mv >= 3550
            ? '#facc15'
            : '#f87171'
          : '#a78bfa';

      const barHtml =
        pct !== null
          ? `<span class="cmh-kv-bar"><span class="cmh-kv-bar-fill" style="width:${pct.toFixed(0)}%;background:${barColor}"></span></span>`
          : '';
      const pctText = pct !== null ? `<span style="color:${barColor};font-weight:500">${Math.round(pct)}%</span>` : '';
      const mvText = isFiniteNum(latest.batt_mv)
        ? `<span class="cmh-kv-muted">${Math.round(latest.batt_mv)} mV</span>`
        : '';

      rows.push({
        label: 'Akku',
        html: `<span class="cmh-kv-val">${barHtml}${pctText}${mvText}</span>`,
      });
    }

    // 3. Duty Cycle (compact TX/RX bar + TX X% · RX Y%)
    if (isFiniteNum(latest.tx_duty_cycle_pct) || isFiniteNum(latest.rx_duty_cycle_pct)) {
      const tx = isFiniteNum(latest.tx_duty_cycle_pct) ? Math.max(0, latest.tx_duty_cycle_pct) : 0;
      const rx = isFiniteNum(latest.rx_duty_cycle_pct) ? Math.max(0, latest.rx_duty_cycle_pct) : 0;
      const txW = Math.min(100, tx);
      const rxW = Math.min(100 - txW, rx);
      const txStr = isFiniteNum(latest.tx_duty_cycle_pct) ? `TX ${tx.toFixed(1)}%` : 'TX —';
      const rxStr = isFiniteNum(latest.rx_duty_cycle_pct) ? `RX ${rx.toFixed(1)}%` : 'RX —';

      rows.push({
        label: 'Duty Cycle',
        html: `
          <span class="cmh-kv-val">
            <span class="cmh-kv-bar" title="${escHtml(txStr + ' · ' + rxStr)}">
              <span class="cmh-kv-bar-seg" style="width:${txW.toFixed(1)}%;background:#a78bfa"></span>
              <span class="cmh-kv-bar-seg" style="width:${rxW.toFixed(1)}%;background:#4ade80"></span>
            </span>
            <span>${escHtml(txStr)} <span class="cmh-kv-muted">·</span> ${escHtml(rxStr)}</span>
          </span>
        `,
      });
    }

    // 4. Uptime
    if (isFiniteNum(latest.uptime_s)) {
      rows.push({
        label: 'Uptime',
        html: `<span class="cmh-kv-val">${escHtml(formatUptime(latest.uptime_s))}</span>`,
      });
    }

    // 5. Noise Floor / RTT
    const nfRttParts = [];
    if (isFiniteNum(latest.noise_floor)) {
      nfRttParts.push(`${Math.round(latest.noise_floor)} dBm`);
    }
    const rttPart = isFiniteNum(latest.rtt_ms) ? `${Math.round(latest.rtt_ms)} ms` : null;
    const sigInner = [];
    if (isFiniteNum(latest.rssi)) sigInner.push(`${Math.round(latest.rssi)} dBm`);
    if (isFiniteNum(latest.snr)) sigInner.push(`${latest.snr.toFixed(1)} dB`);
    if (rttPart && sigInner.length) {
      nfRttParts.push(`${rttPart} (${sigInner.join(' / ')})`);
    } else if (rttPart) {
      nfRttParts.push(rttPart);
    } else if (sigInner.length) {
      nfRttParts.push(sigInner.join(' / '));
    }

    if (nfRttParts.length) {
      rows.push({
        label: 'Noise Floor / RTT',
        html: `<span class="cmh-kv-val">${escHtml(nfRttParts.join(' · '))}</span>`,
      });
    }

    // 6. Temperatur (only when a real sensor value is present)
    if (isFiniteNum(latest.temp_c)) {
      const extra = [];
      if (isFiniteNum(latest.humidity)) extra.push(`${latest.humidity.toFixed(0)}% rF`);
      if (isFiniteNum(latest.pressure_hpa)) extra.push(`${latest.pressure_hpa.toFixed(1)} hPa`);
      const extraHtml = extra.length
        ? `<span class="cmh-kv-muted">(${escHtml(extra.join(' · '))})</span>`
        : '';
      rows.push({
        label: 'Temperatur',
        html: `<span class="cmh-kv-val ${tempColorClass(latest.temp_c)}">${escHtml(formatTemp(latest.temp_c))} ${extraHtml}</span>`,
      });
    }

    return rows;
  }

  function renderNodeDetailTableRows(data) {
    const { latest } = data;
    if (!latest) return;

    // Ensure no big analytics card is shown on #/nodes/<pubkey>
    document.querySelectorAll('.cmh-injected').forEach((el) => el.remove());

    const existingRows = document.querySelectorAll(
      `[data-cm-health-row="1"][data-cmh-pubkey="${latest.pubkey}"]`
    );
    if (existingRows.length > 0) return;

    removeNodeDetailRows();

    const rowDefs = buildNodeDetailHealthRows(latest);
    if (rowDefs.length === 0) return;

    const target = findNodeDetailTable();

    if (target && target.kind === 'table' && target.container) {
      const sampleCells = target.sampleRow ? Array.from(target.sampleRow.children) : [];
      const labelTag = sampleCells[0] ? sampleCells[0].tagName.toLowerCase() : 'td';
      const valTag = sampleCells[1] ? sampleCells[1].tagName.toLowerCase() : 'td';
      const rowCls = target.sampleRow ? target.sampleRow.className : '';
      const labelCls = sampleCells[0] ? sampleCells[0].className : '';
      const valCls = sampleCells[1] ? sampleCells[1].className : '';

      for (const def of rowDefs) {
        const tr = document.createElement('tr');
        if (rowCls) tr.className = rowCls;
        tr.setAttribute('data-cm-health-row', '1');
        tr.setAttribute('data-cmh-pubkey', latest.pubkey);

        const c1 = document.createElement(labelTag);
        if (labelCls) c1.className = labelCls;
        if (!labelCls) c1.style.color = '#9d8abf';
        c1.textContent = def.label;

        const c2 = document.createElement(valTag);
        if (valCls) c2.className = valCls;
        c2.innerHTML = def.html;

        tr.appendChild(c1);
        tr.appendChild(c2);
        target.container.appendChild(tr);
      }
      state.lastInjectedPubkey = latest.pubkey;
      return;
    }

    if (target && target.kind === 'dl' && target.container) {
      const dtCls = target.sampleLabel ? target.sampleLabel.className : '';
      const ddCls = target.sampleValue ? target.sampleValue.className : '';

      for (const def of rowDefs) {
        const dt = document.createElement('dt');
        if (dtCls) dt.className = dtCls;
        else dt.style.color = '#9d8abf';
        dt.setAttribute('data-cm-health-row', '1');
        dt.setAttribute('data-cmh-pubkey', latest.pubkey);
        dt.textContent = def.label;

        const dd = document.createElement('dd');
        if (ddCls) dd.className = ddCls;
        dd.setAttribute('data-cm-health-row', '1');
        dd.setAttribute('data-cmh-pubkey', latest.pubkey);
        dd.innerHTML = def.html;

        target.container.appendChild(dt);
        target.container.appendChild(dd);
      }
      state.lastInjectedPubkey = latest.pubkey;
      return;
    }

    if (target && target.kind === 'rows' && target.container) {
      const rowTag = target.sampleRow ? target.sampleRow.tagName.toLowerCase() : 'div';
      const labelTag = target.sampleLabel ? target.sampleLabel.tagName.toLowerCase() : 'div';
      const valTag = target.sampleValue ? target.sampleValue.tagName.toLowerCase() : 'div';
      const rowCls = target.sampleRow ? target.sampleRow.className : '';
      const labelCls = target.sampleLabel ? target.sampleLabel.className : '';
      const valCls = target.sampleValue ? target.sampleValue.className : '';

      for (const def of rowDefs) {
        const rowEl = document.createElement(rowTag);
        if (rowCls) rowEl.className = rowCls;
        rowEl.setAttribute('data-cm-health-row', '1');
        rowEl.setAttribute('data-cmh-pubkey', latest.pubkey);

        const c1 = document.createElement(labelTag);
        if (labelCls) c1.className = labelCls;
        if (!labelCls) c1.style.color = '#9d8abf';
        c1.textContent = def.label;

        const c2 = document.createElement(valTag);
        if (valCls) c2.className = valCls;
        c2.innerHTML = def.html;

        rowEl.appendChild(c1);
        rowEl.appendChild(c2);
        target.container.appendChild(rowEl);
      }
      state.lastInjectedPubkey = latest.pubkey;
      return;
    }

    // Fallback: visually identical key-value card appended to main content below the map
    const fallbackCard = document.createElement('div');
    fallbackCard.className = 'cmh-kv-fallback-card';
    fallbackCard.setAttribute('data-cm-health-row', '1');
    fallbackCard.setAttribute('data-cmh-pubkey', latest.pubkey);
    fallbackCard.innerHTML = rowDefs
      .map(
        (def) => `
        <div class="cmh-kv-fallback-row">
          <div class="cmh-kv-fallback-label">${escHtml(def.label)}</div>
          <div>${def.html}</div>
        </div>
      `
      )
      .join('');

    const anchor = findInjectionAnchor();
    if (anchor.mode === 'append' && anchor.el) {
      anchor.el.appendChild(fallbackCard);
    } else {
      const mainEl = document.querySelector('main') || document.body;
      mainEl.appendChild(fallbackCard);
    }
    state.lastInjectedPubkey = latest.pubkey;
  }

  function isHorizontalFlexRow(el) {
    if (!el || el === document.body) return false;
    const cs = window.getComputedStyle(el);
    return (
      (cs.display === 'flex' || cs.display === 'inline-flex') &&
      cs.flexDirection !== 'column' &&
      cs.flexDirection !== 'column-reverse'
    );
  }

  function isBackOrTitleBar(el) {
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'HEADER' || tag === 'NAV') return true;
    const rect = el.getBoundingClientRect();
    if (rect.height > 0 && rect.height < 85 && isHorizontalFlexRow(el)) {
      const txt = (el.textContent || '').trim();
      if (txt.includes('←') || el.querySelector('a[href="#/nodes"]')) return true;
    }
    return false;
  }

  function hasCardVisuals(el) {
    if (!el || el === document.body) return false;
    const cs = window.getComputedStyle(el);
    const hasBorder =
      cs.borderTopWidth && parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none';
    const hasBg =
      cs.backgroundColor &&
      cs.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
      cs.backgroundColor !== 'transparent';
    const hasRadius = cs.borderRadius && parseFloat(cs.borderRadius) >= 4;
    return (hasBorder && hasRadius) || (hasBg && hasRadius);
  }

  function findNodeHeaderCard() {
    const scope = document.querySelector('main') || document.getElementById('app') || document.body;
    const actionEls = Array.from(scope.querySelectorAll('button, a')).filter((el) => {
      if (el.closest('.cmh-root, .cmh-injected, header, nav')) return false;
      if (el.offsetParent === null) return false;
      const txt = (el.textContent || '').trim().toLowerCase();
      return (
        txt === 'copy url' ||
        txt === 'open in map' ||
        txt === 'analytics' ||
        txt.includes('copy url') ||
        txt.includes('open in map')
      );
    });

    if (actionEls.length === 0) return null;

    // Walk up from the action button to find the enclosing Node-Header-Card
    // whose parent is a vertical page layout container (not a flex row).
    let bestCard = null;
    let cur = actionEls[0].parentElement;
    while (
      cur &&
      cur !== document.body &&
      cur !== document.documentElement &&
      cur.tagName !== 'MAIN' &&
      cur.id !== 'app' &&
      cur.id !== 'root'
    ) {
      const rect = cur.getBoundingClientRect();
      const parent = cur.parentElement;
      if (
        rect.width >= 360 &&
        rect.height >= 64 &&
        !isBackOrTitleBar(cur) &&
        hasCardVisuals(cur) &&
        parent &&
        !isHorizontalFlexRow(parent)
      ) {
        bestCard = cur;
      }
      cur = parent;
    }
    return bestCard;
  }

  function findInjectionAnchor() {
    // 1. Best placement: directly below the Node-Header-Card (Copy URL / Analytics / Open in Map)
    const headerCard = findNodeHeaderCard();
    if (headerCard) {
      return { mode: 'after', el: headerCard };
    }

    // 2. Fallback: find vertical main content container (never a horizontal header/back bar)
    const selectors = [
      'main > div',
      'main',
      '#content',
      '#app',
    ];
    for (const sel of selectors) {
      const candidates = document.querySelectorAll(sel);
      for (const el of candidates) {
        if (el.closest('.cmh-root, .cmh-injected, header, nav')) continue;
        if (el.offsetParent === null) continue;
        if (isBackOrTitleBar(el) || isHorizontalFlexRow(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width >= 360) {
          return { mode: 'append', el };
        }
      }
    }
    return { mode: 'append', el: document.body };
  }

  function renderInjectedSection(data) {
    const { latest, history = [] } = data;
    const battUseMv = history.some((h) => isFiniteNum(h.batt_mv));
    const hasBattHistory = history.some((h) => isFiniteNum(h.batt_mv) || isFiniteNum(h.batt_pct));
    const hasTempHistory = history.some((h) => isFiniteNum(h.temp_c));
    const chartCount = (hasBattHistory ? 1 : 0) + (hasTempHistory ? 1 : 0);

    const existing = document.querySelector(`.cmh-injected[data-cmh-pubkey="${latest.pubkey}"]`);
    const section = existing || document.createElement('section');
    section.className = 'cmh-injected';
    section.setAttribute('data-cmh-pubkey', latest.pubkey);

    const battVal = formatBattery(latest.batt_mv, latest.batt_pct);
    const uptimeVal = formatUptime(latest.uptime_s);
    const tempVal = formatTemp(latest.temp_c);
    const noiseVal = formatNoiseFloor(latest.noise_floor);
    const dutyVal = formatDutyCycle(latest.tx_duty_cycle_pct, latest.rx_duty_cycle_pct);
    const rttSigVal = formatRttSignal(latest);

    const chartsHtml =
      chartCount > 0
        ? `<div class="cmh-injected-charts ${chartCount === 1 ? 'cmh-charts-single' : ''}">
            ${
              hasBattHistory
                ? `<div class="cmh-inj-chart-panel">
                    <div class="cmh-card-head">
                      <h4 class="cmh-card-title">Akku 24h (${battUseMv ? 'mV' : '%'})</h4>
                      <span class="cmh-card-stat cmh-num ${batteryColorClass(latest.batt_mv, latest.batt_pct)}">${escHtml(battVal)}</span>
                    </div>
                    <div class="cmh-inj-chart-batt"></div>
                  </div>`
                : ''
            }
            ${
              hasTempHistory
                ? `<div class="cmh-inj-chart-panel">
                    <div class="cmh-card-head">
                      <h4 class="cmh-card-title">Temperatur 24h (°C)</h4>
                      <span class="cmh-card-stat cmh-num ${tempColorClass(latest.temp_c)}">${escHtml(tempVal)}</span>
                    </div>
                    <div class="cmh-inj-chart-temp"></div>
                  </div>`
                : ''
            }
          </div>`
        : '';

    section.innerHTML = `
      <div class="cmh-injected-head">
        <h3 class="cmh-injected-title">
          <span>Repeater Health &amp; Telemetrie</span>
          ${renderStatusHtml(latest, 'font-size:0.8rem')}
        </h3>
        <div class="cmh-controls">
          <span class="cmh-subtitle cmh-num" title="${escHtml(formatExactTime(latest.last_seen))}">
            Check ${escHtml(formatRelativeTime(latest.last_seen))}
          </span>
          <a href="#/health/${escHtml(latest.pubkey)}" class="cmh-btn">Details in Health →</a>
        </div>
      </div>

      <div class="cmh-injected-metrics cmh-num">
        <div class="cmh-stat-item">
          <div class="cmh-stat-label">Akku</div>
          <div class="cmh-stat-val ${batteryColorClass(latest.batt_mv, latest.batt_pct)}" title="${escHtml(battVal)}">${escHtml(battVal)}</div>
        </div>
        <div class="cmh-stat-item">
          <div class="cmh-stat-label">Uptime</div>
          <div class="cmh-stat-val" title="${escHtml(uptimeVal)}">${escHtml(uptimeVal)}</div>
        </div>
        <div class="cmh-stat-item">
          <div class="cmh-stat-label">Temperatur</div>
          <div class="cmh-stat-val ${tempColorClass(latest.temp_c)}" title="${escHtml(tempVal)}">${escHtml(tempVal)}</div>
        </div>
        <div class="cmh-stat-item">
          <div class="cmh-stat-label">Noise Floor</div>
          <div class="cmh-stat-val" title="${escHtml(noiseVal)}">${escHtml(noiseVal)}</div>
        </div>
        <div class="cmh-stat-item">
          <div class="cmh-stat-label">Duty Cycle (TX / RX)</div>
          <div class="cmh-stat-val" title="${escHtml(dutyVal)}">${escHtml(dutyVal)}</div>
        </div>
        <div class="cmh-stat-item">
          <div class="cmh-stat-label">RTT / Signal</div>
          <div class="cmh-stat-val" title="${escHtml(rttSigVal)}">${escHtml(rttSigVal)}</div>
        </div>
      </div>

      ${chartsHtml}
    `;

    if (!existing) {
      removeInjectedSection();
      const anchor = findInjectionAnchor();
      if (anchor.mode === 'after' && anchor.el && anchor.el.parentElement) {
        const cs = window.getComputedStyle(anchor.el);
        if (cs.borderRadius && parseFloat(cs.borderRadius) > 0) {
          section.style.borderRadius = cs.borderRadius;
        }
        anchor.el.insertAdjacentElement('afterend', section);
      } else {
        anchor.el.appendChild(section);
      }
    }

    const chartW = chartCount === 1 ? 920 : 460;

    if (hasBattHistory) {
      buildSvgChart(section.querySelector('.cmh-inj-chart-batt'), {
        points: history.map((h) => ({
          timestamp: h.timestamp,
          value: battUseMv ? h.batt_mv : h.batt_pct,
          extra: battUseMv && isFiniteNum(h.batt_pct) ? `${Math.round(h.batt_pct)}%` : null,
        })),
        color: '#4ade80',
        unit: battUseMv ? 'mV' : '%',
        hours: 24,
        decimals: 0,
        width: chartW,
        height: 150,
      });
    }

    if (hasTempHistory) {
      buildSvgChart(section.querySelector('.cmh-inj-chart-temp'), {
        points: history.map((h) => ({ timestamp: h.timestamp, value: h.temp_c })),
        color: '#facc15',
        unit: '°C',
        hours: 24,
        decimals: 1,
        width: chartW,
        height: 150,
      });
    }

    state.lastInjectedPubkey = latest.pubkey;
  }

  async function checkNodeAnalyticsInjection() {
    if (isHealthRoute()) {
      removeInjectedSection();
      return;
    }

    const pubkey = detectActivePubkey();
    if (!pubkey) {
      removeInjectedSection();
      return;
    }

    // Route-specific behavior: #/nodes/<pubkey> gets compact rows in the bottom detail table
    if (isNodesDetailRoute()) {
      document.querySelectorAll('.cmh-injected').forEach((el) => el.remove());

      const existingRows = document.querySelectorAll(
        `[data-cm-health-row="1"][data-cmh-pubkey="${pubkey}"]`
      );
      if (existingRows.length > 0 && state.lastInjectedPubkey === pubkey) {
        // If fallback card was used before CoreScope rendered the detail table, upgrade into table
        const isFallback = existingRows[0].classList.contains('cmh-kv-fallback-card');
        if (!isFallback || !findNodeDetailTable()) {
          return;
        }
        removeNodeDetailRows();
      }

      try {
        const data = await fetchNodeHealth(pubkey, 24, false);
        if (isHealthRoute() || !isNodesDetailRoute() || detectActivePubkey() !== pubkey) return;

        if (data && data.latest) {
          renderNodeDetailTableRows(data);
        } else {
          removeNodeDetailRows();
        }
      } catch (_) {
        // Silently ignore network errors
      }
      return;
    }

    // #/analytics and other pages: keep existing full Health & Chart card untouched
    removeNodeDetailRows();
    const existing = document.querySelector(`.cmh-injected[data-cmh-pubkey="${pubkey}"]`);
    if (existing && state.lastInjectedPubkey === pubkey) {
      // If CoreScope finished rendering the Node-Header-Card asynchronously, reposition directly below it
      const headerCard = findNodeHeaderCard();
      if (headerCard && headerCard.parentElement && existing.previousElementSibling !== headerCard) {
        const cs = window.getComputedStyle(headerCard);
        if (cs.borderRadius && parseFloat(cs.borderRadius) > 0) {
          existing.style.borderRadius = cs.borderRadius;
        }
        headerCard.insertAdjacentElement('afterend', existing);
      }
      return;
    }

    try {
      const data = await fetchNodeHealth(pubkey, 24, false);
      // Verify route/pubkey hasn't changed while fetching
      if (isHealthRoute() || isNodesDetailRoute() || detectActivePubkey() !== pubkey) return;

      if (data && data.latest) {
        renderInjectedSection(data);
      } else {
        removeInjectedSection();
      }
    } catch (_) {
      // Silently ignore network errors on analytics injection
    }
  }

  function scheduleAnalyticsCheck() {
    clearTimeout(state.injectionDebounceTimer);
    state.injectionDebounceTimer = setTimeout(checkNodeAnalyticsInjection, 250);
  }

  // -------------------------------------------------------------------------
  // Browser Tab Title Guard (#/health & #/health/<pubkey>)
  // -------------------------------------------------------------------------
  function getExpectedHealthTitle() {
    if (isFlasherRoute()) {
      return 'Observer Web-Flasher — CarinthiaMesh';
    }
    const route = parseHealthRoute();
    if (!route) return null;
    if (route.pubkey) {
      const latest = state.detailData && state.detailData.latest;
      if (latest && latest.pubkey === route.pubkey && latest.name) {
        return `${latest.name} · Health — CarinthiaMesh`;
      }
      const fromList = state.repeaters.find(
        (r) => r.pubkey && r.pubkey.toLowerCase() === route.pubkey
      );
      if (fromList && fromList.name) {
        return `${fromList.name} · Health — CarinthiaMesh`;
      }
    }
    return 'Health — CarinthiaMesh';
  }

  function syncDocumentTitle() {
    const expected = getExpectedHealthTitle();
    if (expected && document.title !== expected) {
      document.title = expected;
    }
  }

  function setupTitleObserver() {
    const target = document.querySelector('title') || document.head;
    if (!target) return;
    const titleObserver = new MutationObserver(() => {
      syncDocumentTitle();
    });
    titleObserver.observe(target, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }

  // -------------------------------------------------------------------------
  // Main Route & Observer Coordination
  // -------------------------------------------------------------------------
  function handleRouteChange() {
    ensureNavTab();
    updateNavActiveState();

    const healthRoute = parseHealthRoute();
    if (isFlasherRoute()) {
      removeInjectedSection();
      stopRefreshLoop();
      renderFlasherView();
    } else if (healthRoute) {
      removeInjectedSection();
      mountHealthView();
      syncDocumentTitle();
      startRefreshLoop();

      if (healthRoute.pubkey) {
        if (state.selectedPubkey !== healthRoute.pubkey || !state.detailData) {
          state.detailData = null;
          loadDetail(healthRoute.pubkey, state.detailHours, false);
        } else {
          renderHealthView();
        }
      } else {
        state.selectedPubkey = null;
        state.detailData = null;
        loadRepeaterList(false);
      }
    } else {
      unmountHealthView();
      scheduleAnalyticsCheck();
    }
  }

  function init() {
    injectStyles();
    setupTitleObserver();
    ensureNavTab();
    handleRouteChange();

    window.addEventListener('hashchange', handleRouteChange);

    // Observe DOM changes for CoreScope nav re-renders & Node-Analytics pubkey appearance
    const observer = new MutationObserver((mutations) => {
      let relevant = false;
      for (const m of mutations) {
        if (
          m.target &&
          m.target.closest &&
          m.target.closest('.cmh-root, .cmh-injected, [data-cm-health-row="1"]')
        ) {
          continue;
        }
        relevant = true;
        break;
      }
      if (!relevant) return;

      clearTimeout(state.navDebounceTimer);
      state.navDebounceTimer = setTimeout(() => {
        ensureNavTab();
        if (isFlasherRoute() || isHealthRoute()) {
          ensureMountedAddonView();
        }
      }, 100);

      if (isFlasherRoute() || isHealthRoute()) {
        ensureMountedAddonView();
      } else {
        scheduleAnalyticsCheck();
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
