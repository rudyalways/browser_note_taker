# Browser Note Taker — Deployment Guide

This guide covers deploying the Browser Note Taker system, which consists of:
1. **FastAPI Web Server** — Stores sessions and activities
2. **Chrome Extension** — Records and replays browser activity

---

## Quick Start (Local Development)

### 1. Start the Server

```bash
cd webserver
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python run.py
```

Server starts at `http://127.0.0.1:8500` (or next available port).

### 2. Load the Extension

1. Open `chrome://extensions/`
2. Enable **Developer mode** (top right toggle)
3. Click **Load unpacked**
4. Select the `extension/` folder

### 3. Enable PDF Support (Optional)

To use the extension with local PDF files (`file:///...`):

1. Go to `chrome://extensions/`
2. Find **Browser Note Taker** in the list
3. Click **Details** button
4. Scroll down and toggle **Allow access to file URLs** to ON

![Extension Details](https://developer.chrome.com/static/docs/extensions/mv3/declare_permissions/image/allow-access-file-urls.png)

Without this setting, the extension cannot interact with local files due to Chrome's security restrictions.

---

## Production Deployment

### Web Server Deployment

#### Option A: Docker

```dockerfile
# Dockerfile
FROM python:3.11-slim

WORKDIR /app
COPY webserver/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY webserver/ .

# Create data directory
RUN mkdir -p /app/data/sessions

ENV BNT_DATA_DIR=/app/data

EXPOSE 8500
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8500"]
```

```bash
# Build and run
docker build -t browser-note-taker .
docker run -d -p 8500:8500 -v bnt-data:/app/data browser-note-taker
```

#### Option B: Systemd Service (Linux)

```ini
# /etc/systemd/system/browser-note-taker.service
[Unit]
Description=Browser Note Taker Server
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/browser-note-taker/webserver
Environment="BNT_DATA_DIR=/var/lib/browser-note-taker/data"
ExecStart=/opt/browser-note-taker/webserver/.venv/bin/uvicorn app:app --host 127.0.0.1 --port 8500
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
# Install and start
sudo systemctl daemon-reload
sudo systemctl enable browser-note-taker
sudo systemctl start browser-note-taker
```

#### Option C: Cloud Platforms

**Render / Railway / Fly.io:**

```yaml
# render.yaml
services:
  - type: web
    name: browser-note-taker
    env: python
    buildCommand: pip install -r webserver/requirements.txt
    startCommand: uvicorn webserver.app:app --host 0.0.0.0 --port $PORT
    envVars:
      - key: BNT_DATA_DIR
        value: /var/data
    disk:
      name: bnt-data
      mountPath: /var/data
      sizeGB: 1
```

**Heroku:**

```bash
# Procfile
web: uvicorn webserver.app:app --host 0.0.0.0 --port $PORT
```

Note: Heroku's ephemeral filesystem means data won't persist. Use a database or external storage for production.

---

### Reverse Proxy (Nginx)

For production, put the server behind Nginx:

```nginx
# /etc/nginx/sites-available/browser-note-taker
server {
    listen 80;
    server_name notes.example.com;

    location / {
        proxy_pass http://127.0.0.1:8500;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

For HTTPS, add Let's Encrypt:

```bash
sudo certbot --nginx -d notes.example.com
```

---

### Chrome Extension Distribution

#### Option A: Chrome Web Store (Public)

1. **Prepare the package:**
   ```bash
   cd extension
   zip -r ../browser-note-taker-extension.zip . -x "*.DS_Store"
   ```

2. **Submit to Chrome Web Store:**
   - Go to [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole)
   - Pay one-time $5 developer fee
   - Upload the ZIP file
   - Fill in listing details, screenshots, privacy policy
   - Submit for review (takes 1-3 days)

3. **Update `manifest.json` for production:**
   ```json
   {
     "name": "Browser Note Taker",
     "version": "1.0.0",
     "description": "Record and replay browser activity with text selections.",
     "homepage_url": "https://github.com/yourname/browser-note-taker"
   }
   ```

#### Option B: Private Distribution (Enterprise)

For internal/team use without publishing:

1. **Host the CRX file:**
   ```bash
   # Package as CRX (requires Chrome)
   chrome --pack-extension=./extension --pack-extension-key=./extension.pem
   ```

2. **Self-host update manifest:**
   ```xml
   <!-- updates.xml -->
   <?xml version='1.0' encoding='UTF-8'?>
   <gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>
     <app appid='YOUR_EXTENSION_ID'>
       <updatecheck codebase='https://example.com/extension.crx' version='1.0.0' />
     </app>
   </gupdate>
   ```

3. **Add to manifest.json:**
   ```json
   {
     "update_url": "https://example.com/updates.xml"
   }
   ```

#### Option C: Manual Installation (Development/Testing)

Share the `extension/` folder and have users:
1. Open `chrome://extensions/`
2. Enable Developer mode
3. Click "Load unpacked"
4. Select the folder

---

## Configuration

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `BNT_DATA_DIR` | Data storage directory | `./webserver/data` |

### Extension Settings

The extension stores settings in `chrome.storage.local`:

| Key | Description | Default |
|-----|-------------|---------|
| `serverBaseUrl` | API server URL | `http://127.0.0.1:8500` |
| `currentSessionId` | Active session name | `""` |
| `sessionStatus` | Recording state | `"stopped"` |

To change the default server URL, edit `popup.js`:

```javascript
const DEFAULT_BASE_URL = "https://your-server.com";
```

---

## Data Backup

### Manual Backup

```bash
# Backup sessions
tar -czvf bnt-backup-$(date +%Y%m%d).tar.gz /path/to/data/sessions/

# Restore
tar -xzvf bnt-backup-20260206.tar.gz -C /path/to/data/
```

### Automated Backup (Cron)

```bash
# /etc/cron.daily/bnt-backup
#!/bin/bash
BACKUP_DIR=/var/backups/browser-note-taker
DATA_DIR=/var/lib/browser-note-taker/data
DATE=$(date +%Y%m%d)

mkdir -p $BACKUP_DIR
tar -czvf $BACKUP_DIR/bnt-$DATE.tar.gz -C $DATA_DIR .

# Keep last 30 days
find $BACKUP_DIR -name "bnt-*.tar.gz" -mtime +30 -delete
```

---

## Security Considerations

### Server Security

1. **Run behind reverse proxy** — Don't expose uvicorn directly
2. **Use HTTPS** — Required for extension to work on HTTPS sites
3. **Restrict CORS** — In production, limit `allow_origins` in `app.py`:
   ```python
   app.add_middleware(
       CORSMiddleware,
       allow_origins=["chrome-extension://YOUR_EXTENSION_ID"],
       # ...
   )
   ```
4. **Add authentication** — For multi-user deployments, add API keys or OAuth

### Extension Security

1. **Minimize permissions** — Only request what's needed
2. **Content Security Policy** — Already configured in manifest
3. **File URL access** — Only enable if needed for PDFs

---

## Monitoring

### Health Check

```bash
curl http://localhost:8500/health
# {"identity": "browser_note_taker"}
```

### Logs

```bash
# Systemd logs
journalctl -u browser-note-taker -f

# Docker logs
docker logs -f browser-note-taker
```

### Metrics (Optional)

Add Prometheus metrics:

```python
# In app.py
from prometheus_fastapi_instrumentator import Instrumentator

Instrumentator().instrument(app).expose(app)
```

---

## Troubleshooting

### Server Issues

| Problem | Solution |
|---------|----------|
| Port already in use | Change port or kill existing process: `lsof -ti:8500 \| xargs kill` |
| Permission denied on data dir | Check directory ownership: `chown -R www-data:www-data /var/lib/bnt` |
| CORS errors | Verify `allow_origins` includes extension origin |

### Extension Issues

| Problem | Solution |
|---------|----------|
| "Extension context invalidated" | Reload the page after extension update |
| Can't access file:// URLs | Enable "Allow access to file URLs" in extension settings |
| Recording indicator not showing | Check if session is in "running" state |
| Duplicate sessions in dropdown | Reload extension (fixed in latest version) |

---

## Updating

### Server Update

```bash
cd /opt/browser-note-taker
git pull
source webserver/.venv/bin/activate
pip install -r webserver/requirements.txt
sudo systemctl restart browser-note-taker
```

### Extension Update

For unpacked extensions:
1. Pull latest code
2. Go to `chrome://extensions/`
3. Click the refresh icon on the extension

For Chrome Web Store:
1. Update version in `manifest.json`
2. Create new ZIP
3. Upload to Developer Dashboard

---

## Support

- **Issues:** [GitHub Issues](https://github.com/yourname/browser-note-taker/issues)
- **Documentation:** See `README.md`, `extension/README.md`, `webserver/README.md`
