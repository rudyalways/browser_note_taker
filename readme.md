# Browser Note Taker

Record browsing activity (URL, scroll position, selected text) into sessions and replay them later. Consists of a **Chrome extension** and a **FastAPI web server**.

## Quick Start

```bash
# 1. Start the server
cd webserver
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python run.py

# 2. Load the extension
# Open chrome://extensions/ → Enable Developer mode → Load unpacked → Select extension/
```

## Overview

- **Chrome extension**: Create sessions, record activities on text selection, send data to the server, and replay session history step-by-step.
- **Web server**: Stores sessions and activities on disk, exposes REST APIs for listing sessions and reading/writing activity history.
- **Web replay**: Built-in web interface at `/replay` for reviewing sessions without the extension.

## Features

- 📝 **Record** — Select text on any webpage, click "Add to session"
- 🔄 **Replay** — Navigate through recorded activities, auto-scroll and highlight
- 📄 **PDF Support** — Works with local PDFs (manual text entry)
- 🎨 **Smart Highlighting** — Adaptive colors for light/dark backgrounds
- 💾 **Persistent Storage** — Sessions stored as JSONL files on server
- 🗑️ **Session Management** — Create, select, delete sessions

## Verification

- Server tries ports starting from **8500** until one is free.
- Health/identity: `GET http://localhost:<port>/health` should return:
  ```json
  { "identity": "browser_note_taker" }
  ```
- Web replay: Open `http://localhost:<port>/replay` in browser.

## Documentation

- [Chrome Extension](./extension/README.md) — Features, activity format, setup
- [Web Server](./webserver/README.md) — API endpoints, storage, configuration
- [Deployment Guide](./DEPLOYMENT.md) — Production deployment, Docker, distribution
