# CarinthiaMesh Health Addon & Web-Flasher

Eigenständiges, update-sicheres **CoreScope-Addon** (Node.js, Express, SQLite im WAL-Mode, Docker) für [map.carinthiamesh.com](https://map.carinthiamesh.com). Es sammelt Repeater-Health-Daten per MQTT, speichert Verlaufsdaten lokal in SQLite, integriert ein natives Dark-Theme-Dashboard direkt in CoreScope und stellt unter `/flasher` einen Browser-basierten Web-Serial-Flasher bereit.

> **Ökosystem – zugehörige Firmware:** [**JhoGraessl/carinthiamesh-observer**](https://github.com/JhoGraessl/carinthiamesh-observer)  
> Die **CarinthiaMesh Observer**-Nodes (ESP32-S3 + SX1262) fragen MeshCore-Repeater periodisch ab und senden Status-, Telemetrie- und Owner-Daten per MQTT. Dieses Addon empfängt und historisiert genau diese Daten für das Health-Dashboard in CoreScope und liefert gleichzeitig den Web-Flasher, um neue Observer-Nodes direkt im Browser zu flashen und einzurichten.

---

## Features

### Health-Dashboard (CoreScope-Plugin)
- **Übersicht (`#/health`) & Detailansicht (`#/health/<pubkey>`):** Kompakte, sortier- und filterbare Repeater-Tabelle mit Akku (`mV` / `%`), Uptime, Temperatur, Noise Floor, Duty Cycle (`TX / RX`), RTT/Signal, Owner Info und Flood/Direct-Paketstatistik.
- **Smoothe Verlaufs-Charts (`24h` / `7d` / `30d`):** Reine SVG-Charts ohne externe Chart-Libraries mit geglätteten Verlaufslinien (monotone kubische Kurven ohne Overshooting), interaktivem Hover-Tooltip und Backend-Downsampling für flüssige 30-Tage-Ansichten.
- **Fehlversuch-Toleranz:** 3-stufiger Status (`Online` / `Unsicher` / `Nicht erreichbar`), sodass einzelne verpasste Funk-Abfragen keinen Fehlalarm auslösen und letzte bekannte Messwerte erhalten bleiben.
- **Nahtlose CoreScope-Integration:** Reines Vanilla JS im CarinthiaMesh Dark-Theme – bindet den `Health`-Tab in der Desktop-Navbar (direkt neben `Nodes`) sowie im mobilen „More“-Menü ein und ergänzt kompakte Health-Werte in `#/nodes/<pubkey>` und `#/analytics`.

### Web-Flasher (`/flasher`)
- **Direktes Flashen im Browser (Web Serial):** Nutzt direktes `esptool-js` (Chrome / Edge Desktop) mit 8-MB-ESP32-S3-Konfiguration, `zlib`-Kompression, MD5-Verifikation und automatischer CP2102-Hard-Reset-Sequenz.
- **GitHub-Release-Proxy:** Lädt Releases direkt aus dem konfigurierten Firmware-Repository (5-Min.-Cache) und streamt `.bin`-Dateien CORS-frei inkl. `Content-Length`-Fortschrittsanzeige.
- **Quick-Setup über USB-Serial (115200 Baud):** Direkt nach dem Flashen oder jederzeit eigenständig WLAN, Observer-Name, IATA-Code, Owner Public Key und MQTT-Einstellungen per `CM_CFG_SET` + `CM_REBOOT` aufs Gerät schreiben.
- **Config Backup & Restore (`.json`):** Bestehende Geräte-Konfiguration inkl. Keys vor einem Update per `CM_CFG_GET` sichern und mit einem Klick wiederherstellen.

---

## Hardware-Hinweis

- **`Heltec WiFi LoRa 32 V3` (ESP32-S3 + SX1262):** ✅ Aktiv getestet (Web-Flasher, CP2102-Reset & USB-Serial-Config).
- **Weitere Firmware-Targets** (z. B. `Seeed XIAO ESP32-S3`): ⚠️ Experimentell / ungetestet – vorbereitet im Board-Register, Community-Feedback erwünscht.

---

## Deployment & Betrieb (Docker Compose)

### 1. Einrichtung & Start

```bash
git clone https://github.com/JhoGraessl/carinthiamesh-health-addon.git
cd carinthiamesh-health-addon
cp .env.example .env
# .env mit eigenem MQTT-Broker, Zugangsdaten und GITHUB_REPO ausfüllen
docker compose up -d --build
```

Der Container lauscht standardmäßig auf Port `3080` und persistiert die SQLite-Datenbank unter `./data:/app/data`.

### 2. Umgebungsvariablen (`.env`)

| Variable | Default | Beschreibung |
| :--- | :--- | :--- |
| `PORT` | `3080` | HTTP-Port des Express-Servers |
| `MQTT_URL` | `mqtt://mqtt-broker:1883` | URL des MQTT-Brokers (`mqtt://` oder `mqtts://`) |
| `MQTT_USER` | *(leer)* | Optionaler MQTT-Benutzername |
| `MQTT_PASS` | *(leer)* | Optionales MQTT-Passwort |
| `MQTT_TOPIC` | `carinthiamesh/health/#` | Abonniertes MQTT-Topic für Repeater-Health-Payloads |
| `DB_PATH` | `/app/data/health.db` | Pfad zur SQLite-Datenbank (WAL-Mode) |
| `RETENTION_DAYS` | `35` | Aufbewahrungsdauer für `repeater_history` in Tagen (mind. 35 Tage für die `30d`-Ansicht) |
| `GITHUB_REPO` | *(leer)* | GitHub-Repository für den Web-Flasher (z. B. `JhoGraessl/carinthiamesh-observer`) |
| `GITHUB_TOKEN` | *(leer)* | Optionaler GitHub-Token für höheres API-Rate-Limit |

### 3. Update im laufenden Betrieb

```bash
git pull
docker compose up -d --build
docker compose ps
```

---

## API-Endpunkte

| Endpoint | Beschreibung |
| :--- | :--- |
| `GET /api/health/repeaters` | Alle Repeater aus `repeater_latest` inkl. `health_state`, sortiert nach Name |
| `GET /api/health/node/:pubkey?hours=24` | `{ latest, history }` für einen Repeater (`hours`: `1`–`720` / bis `30d` inkl. Downsampling) |
| `GET /api/health/status` | Service-, Versions- und MQTT-Status (u. a. für Docker Healthcheck) |
| `GET /addon/health-addon.js` | Frontend-Plugin für CoreScope (Vanilla JS) |
| `GET /flasher` | Web-Flasher UI (`esptool-js`, Quick-Setup & Config Backup/Restore) |
| `GET /flasher/api/releases` | Gecachte GitHub-Releases (5 Min.) + Board-Mapping |
| `GET /flasher/api/download/:tag/:asset` | CORS-freier `.bin`-Download-Proxy von GitHub |
| `GET /` | Standalone-Vorschauseite für lokale Tests |

---

## Nginx-Integration in CoreScope

### Reverse-Proxy-Regeln

```nginx
    # Health-Addon REST-API
    location /api/health/ {
        proxy_pass http://127.0.0.1:3080/api/health/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # Health-Addon Frontend-Plugin
    location = /addon/health-addon.js {
        proxy_pass http://127.0.0.1:3080/addon/health-addon.js;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        add_header Cache-Control "no-cache";
    }

    # Web-Flasher (UI + API + Binary-Streaming)
    location /flasher {
        proxy_pass http://127.0.0.1:3080/flasher;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
    }
```

### Update-sichere Einbindung per `sub_filter`

Im CoreScope-`location /`-Block ergänzen (CoreScope-Dateien bleiben unverändert):

```nginx
    location / {
        proxy_pass http://127.0.0.1:8080; # CoreScope-Upstream
        proxy_set_header Accept-Encoding ""; # erforderlich für sub_filter

        sub_filter '</body>' '<script src="/addon/health-addon.js" defer></script></body>';
        sub_filter_once on;
        sub_filter_types text/html;
    }
```

---

## Lizenz & Mitwirkende

Dieses Projekt steht unter der **[MIT-Lizenz](LICENSE)** (`Copyright (c) 2026 Thomas`).

- **Projektinitiator & Maintainer:** Thomas (`JhoGraessl`)
- **AI-Co-Entwicklung:** Antigravity (Google DeepMind)
