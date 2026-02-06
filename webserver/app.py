from __future__ import annotations

import json
import os
import socket
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import FastAPI, HTTPException, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from pydantic.config import ConfigDict


IDENTITY = "browser_note_taker"


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class PageState(BaseModel):
    scroll_x: int = 0
    scroll_y: int = 0


class Activity(BaseModel):
    # Preserve forward-compatible fields from the extension (pdf_page, element selectors, etc.)
    model_config = ConfigDict(extra="allow")

    url: str
    selected_text: str = ""
    element_id: str | None = None
    page_state: PageState = Field(default_factory=PageState)
    timestamp_iso: str = Field(default_factory=utc_now_iso)
    title: str | None = None
    # Common optional fields used by the extension
    is_pdf: bool | None = None
    pdf_page: int | None = None
    pdf_import_id: str | None = None
    activity_id: str | None = None
    note: str | None = None


class SessionsResponse(BaseModel):
    sessions: list[str]


def _data_dir() -> Path:
    """
    Storage root:
    - default: <repo>/webserver/data
    - override with BNT_DATA_DIR env var
    """
    override = os.getenv("BNT_DATA_DIR")
    if override:
        return Path(override).expanduser().resolve()
    return (Path(__file__).parent / "data").resolve()


def _slugify(name: str) -> str:
    """Convert display name (e.g. 'code model news') to a path-safe folder name."""
    s = name.strip()
    if not s:
        raise ValueError("invalid session_id")
    # Replace spaces with '-', collapse multiple, allow letters digits - _
    parts = "".join(ch if ch.isalnum() or ch in ("-", "_", " ") else "-" for ch in s).split()
    safe = "-".join(parts).strip("-") if parts else ""
    if not safe:
        raise ValueError("invalid session_id")
    return safe


def _session_dir(session_id: str) -> Path:
    return _data_dir() / "sessions" / _slugify(session_id)


def _meta_path(session_id: str) -> Path:
    return _session_dir(session_id) / "meta.json"


def _activities_path(session_id: str) -> Path:
    return _session_dir(session_id) / "activities.jsonl"


def _pdfs_dir() -> Path:
    return _data_dir() / "pdfs"


def _ensure_session_meta(session_id: str) -> None:
    """Write meta.json with display name so list_sessions can return it."""
    session_dir = _session_dir(session_id)
    session_dir.mkdir(parents=True, exist_ok=True)
    meta = _meta_path(session_id)
    if not meta.exists():
        meta.write_text(json.dumps({"name": session_id}, ensure_ascii=False), encoding="utf-8")


def list_sessions() -> list[str]:
    root = _data_dir() / "sessions"
    if not root.exists():
        return []
    names: list[str] = []
    for p in sorted(root.iterdir()):
        if not p.is_dir():
            continue
        meta = p / "meta.json"
        if meta.exists():
            try:
                data = json.loads(meta.read_text(encoding="utf-8"))
                names.append(data.get("name", p.name))
            except (json.JSONDecodeError, OSError):
                names.append(p.name)
        else:
            names.append(p.name)
    return names


def append_activity(session_id: str, activity: Activity) -> dict[str, Any]:
    _ensure_session_meta(session_id)
    path = _activities_path(session_id)
    # Server-side de-dup: if the last line is identical JSON, skip.
    # (This prevents accidental double-saves from rapid selection events.)
    new_line = activity.model_dump_json()
    new_obj = activity.model_dump()
    activity_id = (new_obj.get("activity_id") or "").strip()

    # If activity_id is present, upsert (replace first match).
    if activity_id and path.exists():
        try:
            raw_lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
            out_lines: list[str] = []
            replaced = False
            for ln in raw_lines:
                s = ln.strip()
                if not s:
                    continue
                if not replaced:
                    try:
                        obj = json.loads(s)
                        if str(obj.get("activity_id") or "").strip() == activity_id:
                            out_lines.append(new_line)
                            replaced = True
                            continue
                    except json.JSONDecodeError:
                        pass
                out_lines.append(s)
            if replaced:
                path.write_text("\n".join(out_lines) + "\n", encoding="utf-8")
                return {"ok": True, "updated": True}
        except OSError:
            # fallthrough to append behavior
            pass

    if path.exists():
        try:
            # Read last ~64KB to find last non-empty line
            size = path.stat().st_size
            read_size = min(size, 65536)
            with path.open("rb") as f:
                f.seek(size - read_size)
                tail = f.read(read_size).decode("utf-8", errors="ignore")
            lines = [ln for ln in tail.splitlines() if ln.strip()]
            if lines:
                last = lines[-1].strip()
                if last == new_line:
                    return {"ok": True, "deduped": True}
        except OSError:
            # If we can't read tail, proceed to append.
            pass

    with path.open("a", encoding="utf-8") as f:
        f.write(new_line)
        f.write("\n")
    return {"ok": True, "created": True}


def read_activities(session_id: str) -> list[dict[str, Any]]:
    path = _activities_path(session_id)
    if not path.exists():
        return []
    activities: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                activities.append(json.loads(line))
            except json.JSONDecodeError:
                # Skip corrupted lines, but keep the rest.
                continue
    return activities


app = FastAPI(title="Browser Note Taker")

# Allow extension (and local dev tools) to talk to this server.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Static files directory
STATIC_DIR = Path(__file__).parent / "static"
if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/favicon.ico")
def favicon():
    """Return empty response for favicon to suppress 404 errors."""
    from fastapi.responses import Response
    return Response(content=b"", media_type="image/x-icon")


@app.get("/")
def root() -> RedirectResponse:
    """Redirect root to replay page."""
    return RedirectResponse(url="/replay")


@app.get("/replay")
def replay_page() -> FileResponse:
    """Serve the web replay interface."""
    replay_file = STATIC_DIR / "replay.html"
    if not replay_file.exists():
        raise HTTPException(status_code=404, detail="Replay page not found")
    return FileResponse(replay_file, media_type="text/html")


@app.get("/pdf-viewer")
def pdf_viewer_page() -> FileResponse:
    """Serve the PDF.js viewer page (supports upload + highlight)."""
    viewer_file = STATIC_DIR / "pdf_viewer.html"
    if not viewer_file.exists():
        raise HTTPException(status_code=404, detail="PDF viewer page not found")
    return FileResponse(viewer_file, media_type="text/html")


@app.get("/health")
def health() -> dict[str, str]:
    return {"identity": IDENTITY}


@app.get("/sessions", response_model=SessionsResponse)
def get_sessions() -> SessionsResponse:
    return SessionsResponse(sessions=list_sessions())


@app.post("/sessions/{session_id}/activities")
def post_activity(session_id: str, activity: Activity) -> dict[str, Any]:
    try:
        return append_activity(session_id, activity)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/sessions/{session_id}/activities")
def get_activities(session_id: str, url: str | None = None) -> dict[str, Any]:
    """
    Get activities for a session.
    Optional query param `url` filters to activities matching that URL (ignoring hash/fragment).
    """
    try:
        _session_dir(session_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    
    activities = read_activities(session_id)
    
    # If url filter provided, filter activities by URL (ignoring fragment)
    if url:
        def normalize_url(u: str) -> str:
            return u.split("#")[0] if u else ""
        
        target = normalize_url(url)
        activities = [a for a in activities if normalize_url(a.get("url", "")) == target]
    
    return {"session_id": session_id, "activities": activities}


@app.delete("/sessions/{session_id}")
def delete_session(session_id: str) -> dict[str, Any]:
    """Delete a session and all its activities."""
    import shutil
    try:
        session_dir = _session_dir(session_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    
    if not session_dir.exists():
        raise HTTPException(status_code=404, detail=f"Session '{session_id}' not found")
    
    try:
        shutil.rmtree(session_dir)
    except OSError as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete session: {e}")
    
    return {"ok": True, "deleted": session_id}


@app.post("/pdfs")
async def upload_pdf(file: UploadFile = File(...)) -> dict[str, Any]:
    """
    Upload a PDF to the server so we can replay + highlight it via PDF.js.

    Returns:
      { ok: true, pdf_id: "...", path: "/pdfs/<pdf_id>" }
    """
    ct = (file.content_type or "").lower()
    # Some browsers send application/octet-stream; allow it.
    if ct not in ("application/pdf", "application/octet-stream", ""):
        raise HTTPException(status_code=400, detail=f"Unsupported content_type: {file.content_type}")

    pdf_id = uuid4().hex
    out_dir = _pdfs_dir()
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"{pdf_id}.pdf"

    try:
        data = await file.read()
        if not data:
            raise HTTPException(status_code=400, detail="Empty upload")
        out_path.write_bytes(data)
    finally:
        try:
            await file.close()
        except Exception:
            pass

    return {"ok": True, "pdf_id": pdf_id, "path": f"/pdfs/{pdf_id}"}


@app.get("/pdfs/{pdf_id}")
def get_pdf(pdf_id: str) -> FileResponse:
    """Serve an uploaded PDF by id."""
    safe = "".join(ch for ch in pdf_id if ch.isalnum())
    if safe != pdf_id:
        raise HTTPException(status_code=400, detail="Invalid pdf_id")
    path = _pdfs_dir() / f"{pdf_id}.pdf"
    if not path.exists():
        raise HTTPException(status_code=404, detail="PDF not found")
    return FileResponse(path, media_type="application/pdf", filename=path.name)


def pick_port(start_port: int = 8500) -> int:
    port = start_port
    while port < start_port + 200:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("127.0.0.1", port))
            except OSError:
                port += 1
                continue
            return port
    raise RuntimeError("no free port found in range")

