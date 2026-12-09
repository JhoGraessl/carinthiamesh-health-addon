# carinthiamesh-health-addon

Eigenständiges CoreScope-Addon für **CarinthiaMesh** (`map.carinthiamesh.com`), das Repeater-Health-Checks per MQTT einsammelt, in SQLite (WAL-Mode) historisiert und als update-sicheres Vanilla-JS-Plugin direkt in die CoreScope-Oberfläche integriert.

## Schnellstart (Docker)

```bash
cp .env.example .env
# Optional: MQTT_USER / MQTT_PASS in .env anpassen
docker compose up -d --build
```

Die Standalone-Vorschau ist danach unter `http://localhost:3080/` erreichbar.

## Umgebungsvariablen

| Variable | Default | Beschreibung |
| --- | --- | --- |
| `PORT` | `3080` | HTTP-Port des Express-Servers |
| `MQTT_URL` | `mqtt://10.110.100.121:1883` | MQTT-Broker-URL |
| `MQTT_USER` | *(leer)* | Optionaler MQTT-Benutzername |
| `MQTT_PASS` | *(leer)* | Optionales MQTT-Passwort |
| `MQTT_TOPIC` | `carinthiamesh/health/#` | Abonniertes Health-Topic |
| `DB_PATH` | `./data/health.db` | Pfad zur SQLite-Datenbank (im Container `/app/data/health.db`) |
| `RETENTION_DAYS` | `35` | Aufbewahrungsdauer für `repeater_history` in Tagen (mind. 35 Tage für die `30d`-Ansicht, täglicher Cleanup) |
| `GITHUB_REPO` | *(leer)* | GitHub-Repository für den Web-Flasher (z. B. `deinuser/carinthiamesh-observer`) |
| `GITHUB_TOKEN` | *(leer)* | Optionaler GitHub-Token für höheres API-Rate-Limit / private Repos |

## API-Endpunkte

- `GET /api/health/repeaters` – Alle Repeater aus `repeater_latest` (sortiert nach Name)
- `GET /api/health/node/:pubkey?hours=24` – `{ latest, history }` für einen Repeater (`hours`: `1`–`720` / bis `30d` inkl. Downsampling)
- `GET /api/health/status` – Service-, Versions- und MQTT-Status (u. a. für Docker Healthcheck)
- `GET /addon/health-addon.js` – Frontend-Plugin (Vanilla JS, ohne Abhängigkeiten)
- `GET /flasher` – Web-Flasher UI (`esptool-js@0.5.4`, USB-Serial Config Backup/Restore & Quick-Setup)
- `GET /flasher/api/releases` – Gecachte GitHub-Releases (5 Min.) + Board-Mapping
- `GET /flasher/api/manifest?board=<id>&tag=<tag>` – Dynamisches `esp-web-tools`-Manifest
- `GET /flasher/api/download/:tag/:asset` – CORS-freier Binary-Download-Proxy von GitHub
- `GET /` – Standalone-Vorschauseite für lokale Tests

## Nginx-Integration für `map.carinthiamesh.com`

### 1. Reverse-Proxy-Regeln

Im `server { ... }`-Block von `map.carinthiamesh.com` ergänzen (Upstream ggf. auf Container-Namen/IP anpassen):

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

### 2. Update-sichere Einbindung in CoreScope

**Variante A (empfohlen, komplett update-sicher per Nginx `sub_filter`):**

Im CoreScope-`location /`-Block einfügen (CoreScope-Dateien müssen nicht angefasst werden):

```nginx
    location / {
        proxy_pass http://127.0.0.1:8080; # CoreScope-Upstream
        proxy_set_header Accept-Encoding ""; # wichtig für sub_filter bei gzip-Upstream

        sub_filter '</body>' '<script src="/addon/health-addon.js" defer></script></body>';
        sub_filter_once on;
        sub_filter_types text/html;
    }
```

**Variante B (direktes `<script>`-Tag in der CoreScope-`index.html`):**

```html
<script src="/addon/health-addon.js" defer></script>
```
