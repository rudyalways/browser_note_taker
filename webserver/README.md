# Browser Note Taker — Web Server

FastAPI server that stores browser activity sessions on disk and exposes REST APIs for the Chrome extension.

## Web Replay Interface

The server includes a built-in web replay interface accessible at:

- **`/`** or **`/replay`** — Opens the web replay page

Features:
- Select any session from a dropdown
- Navigate through activities with Prev/Next buttons
- Loads pages in an iframe and attempts to highlight the selected text
- Keyboard shortcuts: `←` Prev, `→` Next, `L` Load
- Adaptive highlight colors (yellow on light backgrounds, cyan on dark)

**Note:** Due to browser same-origin policy, highlighting only works for pages served from the same domain. External sites will load but highlighting may not work.

## Identity / health

- **GET** `/health`  
  Returns: `{"identity": "browser_note_taker"}`  
  Used to verify the server and discover the correct port (server tries 8500, 8501, … until one is free).

## Sessions

- **GET** `/sessions`  
  Returns all available session IDs (or session list).  
  Used by the extension to show sessions and to support “replay session” flows.

- **POST** `/sessions/{session_id}/activities`  
  Body: one activity object (JSON).  
  Creates the session if it does not exist. Appends the activity to that session’s history stored under the project data directory.

- **GET** `/sessions/{session_id}/activities`  
  Returns the activity history for the given session (ordered list of activities).  
  Used by the extension for replay (e.g. “Next” advances through this list).

## Activity JSON shape

Stored and returned activities follow the same format as in the [extension README](../extension/README.md), for example:

```json
{
  "url": "https://example.com/page",
  "selected_text": "the highlighted text",
  "element_id": "id-of-element-if-any",
  "element_selector": {
    "xpath": "/html/body/div[1]/p[2]",
    "css": "div.container > p.highlight",
    "attributes": { "data-testid": "article-text" },
    "text_context": { "before": "...", "after": "..." }
  },
  "page_state": { "scroll_x": 0, "scroll_y": 420 },
  "timestamp_iso": "2025-02-06T12:00:00.000Z",
  "title": "Page Title"
}
```

## Storage

- Sessions and activities are stored under **project directories** (e.g. a data directory under the repo or a configured path).
- One file or folder per session; activities appended or stored as a list per session.

## Run

- Port: try from **8500** incrementally until a port is available.

### Option A: run via `run.py` (auto-picks port)

```bash
cd webserver
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python run.py
```

### Option B: run via `uvicorn` (fixed port)

```bash
cd webserver
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app:app --host 127.0.0.1 --port 8500 --reload
```

Verify with: `curl http://localhost:<port>/health` → `{"identity": "browser_note_taker"}`.
