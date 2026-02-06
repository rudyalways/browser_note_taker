# Browser Note Taker — Chrome Extension

Chrome extension for recording and replaying browsing activity within named sessions.

## Features

### Session management

- **Create** a new session
- **Stop** the current session
- **Pause** / **Resume** the current session

### Recording

- When the user **selects text** on a page, a popup appears with a button to **record** the current browsing activity.
- Recorded data is sent to the web server as JSON for the **current session** (session created automatically if needed).

### Activity data format (JSON)

Each recorded activity is sent in this shape so the same URL and page state can be restored on replay:

```json
{
  "url": "https://example.com/page",
  "selected_text": "the highlighted text",
  "element_id": "id-of-element-if-any",
  "element_selector": {
    "xpath": "/html/body/div[1]/p[2]",
    "css": "div.container > p.highlight",
    "attributes": {
      "data-testid": "article-text",
      "class": "highlight"
    },
    "text_context": {
      "before": "...preceding text...",
      "after": "...following text..."
    }
  },
  "page_state": {
    "scroll_x": 0,
    "scroll_y": 420
  },
  "timestamp_iso": "2025-02-06T12:00:00.000Z",
  "title": "Page Title"
}
```

| Field              | Description                                      |
|-------------------|--------------------------------------------------|
| `url`             | Full page URL                                   |
| `selected_text`   | Text selected when recording                    |
| `element_id`      | DOM element id if present                       |
| `element_selector`| Multiple ways to locate the element on replay   |
| `element_selector.xpath` | XPath to the element                     |
| `element_selector.css`   | CSS selector path                        |
| `element_selector.attributes` | Key attributes (data-*, aria-*, etc) |
| `element_selector.text_context` | Surrounding text for fuzzy matching |
| `page_state`      | `scroll_x` / `scroll_y` for scroll position      |
| `timestamp_iso`   | When the activity was recorded (ISO 8601)       |
| `title`           | `document.title` at record time                 |

### Replay

- **Query** session history from the web server for the current session.
- **Replay** step-by-step: a **Next** button advances to the next activity.
  - If the activity URL is not open in the current window, open it in a new tab.
  - If it is already open, reuse that tab.
  - Restore URL and scroll position.
  - **Locate the element** using multiple methods (ID → XPath → CSS → text matching).
  - **Highlight** the element with yellow background and red outline for 3 seconds.
  - **Show error** if the element cannot be found (page may have changed).

## Setup

1. Point the extension’s config to the web server base URL (e.g. `http://localhost:8500`).
2. Load the extension in Chrome (Developer mode → Load unpacked → select the extension directory).
3. Ensure the web server is running and returns `{"identity": "browser_note_taker"}` at `/health`.

## Quick usage

1. Start the web server.
2. Click the extension icon:
   - Set **Server base URL** (default is `http://127.0.0.1:8500`)
   - Type a session name (e.g., "my research notes") or select from the **Sessions** dropdown
   - Click **New** to start recording (status becomes `running`)
3. When recording:
   - Extension icon shows a **red "REC" badge**
   - Pages show a small **"Recording" indicator** in the top-right corner
   - Select text on any page → an **"Add to session"** button appears
   - Click it to save the activity (URL, selected text, scroll position)
4. To replay:
   - Click **Load** to fetch all activities for the current session
   - Click **Next** to step through each activity (opens/reuses tabs and restores scroll position)

## Visual indicators

- **Extension icon badge**:
  - `REC` (red) = recording
  - `||` (orange) = paused
  - (empty) = stopped
- **On-page indicator**: Small "Recording" badge in top-right when recording is active
- **Selection button**: "Add to session" button appears near selected text when recording

## Session management

- **Sessions persist** across browser restarts
- Use **Pause** to temporarily stop recording without losing the session
- Use **Resume** to continue recording
- Use **Stop** to end the session (you can restart it later)
- Session names can include spaces (e.g., "code model news")

## Element location during replay

The extension uses multiple strategies to locate elements on changed pages:

1. **Element ID** (fastest, most reliable if present)
2. **XPath** (exact DOM path)
3. **CSS selector** (class-based path)
4. **Text content matching** (fuzzy match using surrounding text)

During replay:
- ✅ **Element found**: Yellow highlight + green toast notification
- ❌ **Element not found**: Red error toast with the selected text (useful for dynamic pages like x.com/Twitter home feed)

**Example error message:**
```
⚠️ Element not found! Page may have changed.
Text: "Breaking: New AI model released..."
```

This helps you understand which activities couldn't be replayed on pages that have changed.

## Dependencies

- Chrome extension manifest v3.
- Fetch (or XHR) to the web server APIs; see [Web server README](../webserver/README.md) for endpoints.
