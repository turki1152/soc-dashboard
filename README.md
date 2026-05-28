# SOC Dashboard — Personal Security & System Monitor

A **real-time, self-hosted security operations dashboard** for your Windows PC.  
Monitor your system like a mini SOC — live CPU/RAM charts, active connections, open ports, running processes, event logs, and an integrated **AI analyst powered by Ollama** that has access to your live data.

Built with Python (Flask + Socket.IO) and a pure HTML/CSS/JS frontend. No cloud. No account. Everything runs on your machine.

---

## Features

### Live System Monitoring
- Real-time **CPU usage** — overall + per-core bars (color-coded green → yellow → red)
- **RAM usage** — live line chart + animated donut gauge
- **Disk partitions** — large visual bars showing used/free/total per drive
- **CPU frequency**, core count (physical & logical)
- **Swap/virtual memory** usage
- **System uptime** counter
- **CPU temperatures** (where available via sensors)
- **Battery status** — charge %, plugged/on-battery, time remaining

### Network Monitoring
- **Live download/upload speed** — 60-second rolling graph
- Total bytes sent/received for the session
- **Active connection count**
- Packet counters (sent/received)
- **Network interface** list with IP and netmask

### Security Monitoring
- **Open port detection** — every listening port shown, highlighted green (whitelisted) or red (suspicious)
- **Configurable port whitelist** — add/remove trusted ports from the Settings tab
- **Active connections table** — filterable by status (ALL / ESTABLISHED / LISTEN / SUSPICIOUS)
- **Failed login attempts** — counts Windows Security Event ID 4625
- **USB device enumeration** — lists all currently connected USB devices
- Security alerts logged automatically to the event log

### Process Manager
- Top 30 processes sorted by CPU, RAM, PID, or Name
- **Mini CPU and RAM bar** per process (color-coded)
- CPU% normalized across all cores — no fake 1800% readings
- Windows pseudo-processes (`System Idle Process`, `Idle`) filtered out
- **Kill any process** with a single click — confirmation dialog before terminating
- Live search/filter by name or PID

### Event Log
- All security and system events logged with timestamp, severity, and category
- Filter by **INFO / WARNING / CRITICAL**
- Auto-scroll toggle
- **Export to CSV** for offline analysis

### AI System Analyst (Ollama)
- Floating chat panel powered by your **local Ollama instance** — no API key, no cloud
- **Auto-detects installed models** (`llama3.2`, `mistral`, etc.) from your Ollama installation
- Every message automatically sends your **live system snapshot** as context:
  - CPU %, RAM %, disk usage, network speed
  - Open ports, active connections, failed logins, USB devices
  - Top 10 processes by CPU
- Ask questions like:
  - *"What's using the most CPU right now?"*
  - *"Is my C:\\ drive running low?"*
  - *"Any suspicious connections I should worry about?"*
  - *"How long until my RAM starts swapping?"*
- Animated typing indicator, chat bubble UI, quick-suggestion buttons

### Settings
- Edit **port whitelist** — click tags to remove, type to add
- **CPU and RAM alert thresholds** — sliders (default 90% CPU / 85% RAM)
- All settings persisted to `config.json`

---

## Screenshots

> Dashboard tab — CPU chart, RAM donut, security summary, mini event feed

> System tab — per-core CPU bars, disk partition cards, battery

> Processes tab — sortable table with kill button

> Security tab — port tags, USB devices, connections filter

> AI Chat — Ollama-powered analyst with live system context

---

## Project Structure

```
soc-dashboard/
│
├── app.py              # Flask + Socket.IO server
│                       # Routes: /, /api/kill, /api/export, /api/config,
│                       #         /api/ai/models, /api/ai/chat
│
├── collector.py        # System data collector (psutil)
│                       # Collects: CPU, RAM, disk, network, security, processes
│                       # Uses TTL caching to avoid hammering the OS every second
│
├── db.py               # SQLite event logger (thread-safe)
│                       # Deduplicates repeated alerts
│
├── config.json         # User configuration (port whitelist, alert thresholds)
│
├── requirements.txt    # Python dependencies
│
├── launch.bat          # Windows launcher (double-click to start)
│
└── static/
    ├── index.html      # Single-page application (7 tabs)
    ├── css/
    │   └── style.css   # Dark cyberpunk theme, glassmorphism, animations
    └── js/
        └── dashboard.js # Socket.IO client, Chart.js charts, all UI logic
```

---

## Getting Started

### Prerequisites

- **Python 3.8+** — [python.org](https://www.python.org/downloads/)
- **Ollama** *(optional, for AI chat)* — [ollama.com](https://ollama.com)

### Install & Run

**Option 1 — Double-click launcher (easiest):**

```
launch.bat
```

This automatically installs dependencies and starts the server.

---

**Option 2 — Manual:**

```bash
# 1. Clone the repo
git clone https://github.com/turki1152/soc-dashboard.git
cd soc-dashboard

# 2. Install Python dependencies
pip install -r requirements.txt

# 3. Start the server
python app.py
```

Then open **http://localhost:5000** in your browser.

### Setting Up the AI (Optional)

```bash
# Install Ollama from https://ollama.com, then:

ollama serve          # Start the Ollama server

ollama pull llama3.2  # Download a model (recommended)
# or
ollama pull mistral
ollama pull gemma3
```

Once Ollama is running, the AI chat button (bottom-right of the dashboard) will automatically detect your installed models.

---

## Configuration

The dashboard reads/writes `config.json` in the project root.

**Default config:**
```json
{
  "safe_ports": [
    21, 22, 25, 53, 67, 68, 80, 110, 135, 137, 138, 139,
    143, 443, 445, 587, 993, 995, 1433, 3306, 3389,
    5000, 5001, 5432, 8080, 8443
  ],
  "alert_threshold_cpu": 90,
  "alert_threshold_ram": 85
}
```

| Key | Description |
|---|---|
| `safe_ports` | Ports that won't be flagged as suspicious when listening |
| `alert_threshold_cpu` | CPU % that triggers a WARNING event log entry |
| `alert_threshold_ram` | RAM % that triggers a WARNING event log entry |

You can also edit these live from the **Settings** tab in the dashboard.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Backend | Python 3, Flask, Flask-SocketIO |
| System Data | psutil |
| Database | SQLite (via `sqlite3` stdlib) |
| AI Proxy | urllib (stdlib) → Ollama REST API |
| Frontend | Vanilla HTML5 / CSS3 / JavaScript (no framework) |
| Charts | Chart.js (CDN) |
| Real-time | Socket.IO (WebSocket push, 1 Hz) |
| Fonts | JetBrains Mono, Inter (Google Fonts) |

No React, no Vue, no Webpack, no npm. Just Python + browser.

---

## API Reference

All endpoints are served at `http://localhost:5000`.

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/` | Serves the dashboard SPA |
| `POST` | `/api/kill` | Kill a process by PID. Body: `{"pid": 1234}` |
| `GET` | `/api/export` | Download all events as `soc_events.csv` |
| `GET` | `/api/config` | Get current configuration |
| `POST` | `/api/config` | Update configuration |
| `GET` | `/api/ai/models` | List available Ollama models |
| `POST` | `/api/ai/chat` | Chat with Ollama AI (live stats injected as context) |
| `WS` | `socket.io` | WebSocket — server pushes `stats_update` event every 1 second |

### WebSocket Event: `stats_update`

Emitted every second to all connected browsers. Payload structure:

```json
{
  "timestamp": "2026-05-29T02:00:00",
  "system": {
    "cpu": { "percent": 12.5, "per_core": [...], "count": 16, "freq": {...} },
    "ram": { "total": 17179869184, "used": 10737418240, "percent": 62.5 },
    "swap": { "used": 0, "percent": 0 },
    "disks": [{ "mountpoint": "C:\\", "fstype": "NTFS", "percent": 74.9, ... }],
    "temps": {},
    "battery": null,
    "uptime": 86400
  },
  "network": {
    "download_speed": 125000,
    "upload_speed": 8000,
    "bytes_sent": 1073741824,
    "bytes_recv": 5368709120,
    "connections_count": 43,
    "interfaces": [...]
  },
  "security": {
    "connections": [...],
    "open_ports": [80, 443, 5000],
    "suspicious_ports": [],
    "failed_logins": 0,
    "usb_devices": [{ "name": "USB Input Device" }]
  },
  "processes": [
    { "pid": 1234, "name": "chrome.exe", "cpu": 3.2, "ram": 1.42, "status": "running", "username": "tottc" }
  ],
  "events": [...]
}
```

---

## Security Notes

- The dashboard binds to `127.0.0.1` (localhost only) — it is **not accessible from other machines** on your network.
- No authentication is required by default (it's for personal use on a single machine).
- Process kill requires a confirmation dialog. No PIN or password is enforced.
- All data stays on your machine — no telemetry, no cloud services.
- The AI chat is fully local via Ollama — your system data never leaves your PC.

---

## Windows-Specific Notes

- **Failed logins** are read from the Windows Security Event Log using `wevtutil`. Requires no special permissions for reading.
- **USB devices** are listed via PowerShell `Get-PnpDevice`.
- **CPU temperatures** are typically not available on Windows (psutil limitation). GPU temperature requires additional tools.
- **Killing system processes** (PID < 10) will be denied by Windows — this is intentional.
- Run as **Administrator** if you want to kill elevated processes.

---

## .gitignore

Create a `.gitignore` to avoid committing generated files:

```
__pycache__/
*.pyc
*.db
soc_events.db
*.log
config.json
```

> **Warning:** `config.json` is excluded above since it may contain your personal port list. You can include it if you want defaults tracked.

---

## License

MIT License — free to use, modify, and distribute.

---

## Acknowledgements

- [psutil](https://github.com/giampaolo/psutil) — the backbone of all system data collection
- [Flask](https://flask.palletsprojects.com/) + [Flask-SocketIO](https://flask-socketio.readthedocs.io/) — web server and real-time push
- [Chart.js](https://www.chartjs.org/) — beautiful live charts
- [Ollama](https://ollama.com/) — local LLM runtime for the AI analyst
- [JetBrains Mono](https://www.jetbrains.com/lp/mono/) — the perfect monospace font for dashboards
