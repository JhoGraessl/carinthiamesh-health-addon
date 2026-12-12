# Changelog

## v1.4.0 (2026-12-12)

### Web-Flasher & CoreScope-Integration
- **Dynamischer Board-Teststatus aus dem Firmware-Repo (`boards.json`):** `server.js` lädt Board-Definitionen inkl. `tested`/`otaTested`-Status direkt aus `boards.json` in `carinthiamesh/observer-firmware` (mit 5-Minuten-Cache und eingebautem Fallback), sodass neue Boards oder Status-Updates ohne Redeploy im Flasher erscheinen (Heltec V3 & Heltec V4 jetzt als `Getestet`).
- **Direktaufruf von `#/flasher` & `#/health` gefixt (`observer-firmware#6`):** `public/health-addon.js` erkennt jetzt, wenn CoreScope nach dem initialen Seitenaufbau asynchron `<main>` bzw. „Page not implemented yet“ rendert, hängt die Flasher-/Health-View sauber in `<main>` um und blendet CoreScopes Fallback sofort aus.

## v1.3.4 (2026-12-11)

### Web-Flasher (`/flasher`) – Bugfix für USB-Serial-Konfiguration (Heltec V4 / ESP32-S3)
- **Kein False-Positive mehr auf `Saved PC:0x...`:** `CM_CFG_SET` akzeptiert jetzt strikt `CM_CFG_OK` (und bricht bei `CM_CFG_ERR` ab), statt auf das Wort `SAVED` in der ESP-ROM-Bootloader-Ausgabe (`Saved PC:0x420d601e`) anzuschlagen.
- **Saubere Boot-Erkennung & Queue-Flush:** Veraltete serielle Zeilen im Puffer werden vor jedem Befehl geleert; bei erneutem Boot-Output (`ESP-ROM:`/`rst:0x`) wird sauber bis `[SYS] Setup abgeschlossen.` gewartet (Timeout auf 25 s erhöht) und der Befehl nach einem späten Neustart automatisch wiederholt.
- **Chunked Serial-Write (64 Bytes / 5 ms):** Verhindert RX-Pufferüberläufe auf ESP32-S3 USB-CDC/UART beim Schreiben größerer JSON-Configs.
- **Quick-Setup MQTT-Payload korrigiert:** Sendet jetzt das kanonische `mqtt_brokers`-Array (`transport`, `use_tls`, `verify_tls`, `ws_path`, `user`, `pass`) sowie `wifi: { ssid, password }`, `node_name` und `iata` passend zu `ConfigManager::mergeFromJson()`.

## v1.3.3 (2026-12-10)
- `ensureMobileNavItem()` in `public/health-addon.js` präzisiert, sodass `Health`/`Flasher` nicht mehr versehentlich doppelt in Node-Detail-Aktionsleisten eingefügt werden.

## v1.3.2 (2026-12-10)
- `Owner Public Key` aus dem Web-Flasher entfernt und einsteigerfreundliches Willkommens-/Anleitungs-Modal beim ersten Besuch ergänzt.

## v1.3.0 (2026-12-10)

### CoreScope-Integration & Web-Flasher
- **Flasher direkt in CoreScope integriert (`#/flasher`):** Eigener `Flasher`-Tab in der Desktop-Navbar direkt neben `Health` sowie im mobilen „More“-Menü (inkl. Blitz-Icon), nahtlos im CarinthiaMesh `themeDark` eingebettet (`?embed=1` ohne doppelten Header, `allow="serial; clipboard-write"`, `document.title`-Guard).
- **SEO, OpenGraph & CoreScope-Favicon (`/flasher`):** `/favicon.ico` & `/favicon.svg` von CoreScope übernommen, Meta-Description, Canonical, OpenGraph/Twitter-Link-Previews (`og-image.png`), `theme-color: #0f0a24`, JSON-LD (`SoftwareApplication`) sowie 1:1-Farbabgleich auf `#0f0a24` / `#1a1338` / `#1e1045`.

## v1.2.0 (2026-12-10)

### Web-Flasher (`/flasher`)
- Neue ESP32-S3 Board-Targets im Flasher ergänzt: **Heltec WiFi LoRa 32 V4** (`heltec_v4`), **Heltec Wireless Stick Lite V3** (`heltec_wsl3`) und **LilyGO T3-S3 (SX1262)** (`lilygo_t3s3`).
- Klare Status-Kennzeichnung pro Board-Karte (`Getestet` für Heltec V3, `Vorbereitet (ungetestet)` für alle weiteren Boards) inkl. eigener SVG-Board-Grafiken.
- Dynamische `flashSize` pro Board (`4MB` für LilyGO T3-S3, `8MB` für alle übrigen ESP32-S3-Boards) beim `esptool-js` Flash-Vorgang.

## v1.1.1 (2026-12-10)

### Health-Addon
- Status-Label `Offline` überall (`#/health`, Detailansicht, `#/nodes/<pubkey>`, `#/analytics`) durch `Nicht erreichbar` ersetzt (inkl. Tooltip-Hinweis).
- Status-Farbe für `Nicht erreichbar` von Alarm-Rot auf ruhiges neutrales Grau (`#94a3b8`) umgestellt.

## v1.1.0 (2026-12-09)

### Web-Flasher (`/flasher`)
- Umbau von `esp-web-tools` auf direktes `esptool-js@0.5.4` im CarinthiaMesh Dark-Design (kein weißes Modal mehr).
- Explizite 8-MB-ESP32-S3-Flash-Konfiguration (`flashSize: '8MB'`, `compress: true`, Byte-für-Byte Latin-1-Konvertierung) inkl. eingebauter RFC-1321-MD5-Verifikation (`calculateMD5Hash`).
- Explizite CP2102-Hard-Reset-Sequenz (`DTR`/`RTS`) vor dem Schließen des Ports für zuverlässigen Normal-Boot am Heltec V3 (mit Fallback auf `esptool-js` Hard-Reset für USB-CDC-Boards wie XIAO ESP32-S3) sowie 2500 ms Boot-Wartezeit.
- Fortschrittsanzeige ab >95 % mit klarem Hinweis für das 8-MB-Padding / LittleFS-Dateisystem.
- USB-Serial Config Backup/Restore (`CM_CFG_GET`, `CM_CFG_SET`, `CM_REBOOT` bei 115200 Baud) & Quick-Setup (inkl. CarinthiaMesh-MQTT-Defaults, Boot-Erkennung, 3× Auto-Retry bei Timeout und zuverlässigem USB-Auswahldialog).

### Health-Addon & CoreScope-Integration
- `Health`-Tab in der Desktop-Navbar direkt rechts neben `Nodes` positioniert und zusätzlich im mobilen „More“-Menü (per `MutationObserver` inkl. Pulse-Icon) integriert.
- Smoothe Verlaufslinien in allen SVG-Charts (monotone kubische Bézier-Kurven ohne Overshooting).
- `30d`-Ansicht (`hours=720`) mit Backend-Downsampling (`<= 240` Punkte) und erhöhter DB-Retention (`RETENTION_DAYS >= 35`).
- 3-Stufen-Status (`online`, `uncertain`, `offline` über `consecutive_misses`), `observer_name`-Unterstützung, aufgeräumter `#/health/<pubkey>`-Header, Browser-Tab-Titel-Guard und kompakte Health-Zeilen in der `#/nodes/<pubkey>`-Detailtabelle.

## v1.0.0 (2026-12-06)
- Initiales Release: MQTT-Ingest + SQLite (WAL-Mode), REST-API, CoreScope-Frontend-Plugin (`public/health-addon.js`), Docker-Setup und Nginx-Integration.
