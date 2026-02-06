const DEFAULT_BASE_URL = "http://127.0.0.1:8500";

// Track if "always on top" is enabled.
// Important UX: if this is true, we refocus the replay window after each step,
// which can hide the injected page overlay (highlight + note) behind the replay window.
// Default to false; user can opt-in via the 📌 button.
let alwaysOnTop = false;

function $(id) {
  return document.getElementById(id);
}

function syncPinUi() {
  const btn = $("pinBtn");
  if (!btn) return;
  if (alwaysOnTop) {
    btn.classList.remove("unpinned");
    btn.title = "Keep window on top (enabled)";
  } else {
    btn.classList.add("unpinned");
    btn.title = "Keep window on top (disabled)";
  }
}

// Bring this replay window back to front
async function bringToFront() {
  if (!alwaysOnTop) return;
  try {
    const currentWindow = await chrome.windows.getCurrent();
    await chrome.windows.update(currentWindow.id, { focused: true });
  } catch (e) {
    // Ignore errors (window might be closing)
  }
}

function setStatus(msg, type = "info") {
  const box = $("statusBox");
  box.textContent = msg;
  box.className = `status ${type}`;
  box.style.display = "block";
}

function hideStatus() {
  $("statusBox").style.display = "none";
}

async function getState() {
  const data = await chrome.storage.local.get([
    "serverBaseUrl",
    "currentSessionId",
    "replayActivities",
    "replayIndex"
  ]);
  return {
    serverBaseUrl: data.serverBaseUrl || DEFAULT_BASE_URL,
    currentSessionId: data.currentSessionId || "",
    replayActivities: data.replayActivities || [],
    replayIndex: typeof data.replayIndex === "number" ? data.replayIndex : -1
  };
}

async function setState(patch) {
  // Use atomic updates to avoid race conditions
  const current = await chrome.storage.local.get(Object.keys(patch));
  const updated = { ...current, ...patch };
  await chrome.storage.local.set(updated);
}

function refreshUI() {
  getState().then(s => {
    $("sessionName").textContent = s.currentSessionId || "-";
    $("totalCount").textContent = String(s.replayActivities.length);
    
    // replayIndex: -1 means "not started", 0+ means "at activity N"
    const idx = s.replayIndex;
    const total = s.replayActivities.length;
    
    // Display: 0/N when not started, 1/N to N/N when navigating
    $("currentIndex").textContent = String(idx < 0 ? 0 : idx + 1);
    
    $("loadBtn").disabled = !s.currentSessionId;
    // Prev disabled if: no activities, or at start (idx <= 0)
    $("prevBtn").disabled = total === 0 || idx <= 0;
    // Next disabled if: no activities, or past the last one (idx >= total - 1)
    $("nextBtn").disabled = total === 0 || idx >= total - 1;
    
    // Update goto input
    const gotoInput = $("gotoInput");
    const gotoBtn = $("gotoBtn");
    if (gotoInput && gotoBtn) {
      gotoInput.max = total;
      gotoInput.disabled = !s.currentSessionId;
      gotoBtn.disabled = !s.currentSessionId;
    }
    
    // Helper to show/hide note in preview
    function showPreviewNote(act) {
      const noteBox = $("previewNote");
      const noteText = $("previewNoteText");
      const note = (act.note || "").trim();
      if (note) {
        noteText.textContent = note;
        noteBox.style.display = "block";
      } else {
        noteBox.style.display = "none";
      }
    }
    
    // Show activity preview
    if (total === 0) {
      $("previewBox").style.display = "none";
    } else if (idx < 0) {
      // Not started yet - show first activity as "Next"
      const act = s.replayActivities[0];
      $("previewBox").style.display = "block";
      $("previewUrl").textContent = act.url || "-";
      $("previewText").textContent = act.selected_text ? 
        `"${act.selected_text.substring(0, 60)}${act.selected_text.length > 60 ? '...' : ''}"` : 
        "(no text selected)";
      $("previewLabel").textContent = "Next Activity:";
      showPreviewNote(act);
    } else {
      // Show current activity (the one we just navigated to)
      const act = s.replayActivities[idx];
      $("previewBox").style.display = "block";
      $("previewUrl").textContent = act.url || "-";
      $("previewText").textContent = act.selected_text ? 
        `"${act.selected_text.substring(0, 60)}${act.selected_text.length > 60 ? '...' : ''}"` : 
        "(no text selected)";
      $("previewLabel").textContent = "Current Activity:";
      showPreviewNote(act);
    }
  });
}

async function apiHealth(baseUrl) {
  const r = await fetch(`${baseUrl}/health`);
  if (!r.ok) throw new Error(`Health failed: ${r.status}`);
  const j = await r.json();
  if (j.identity !== "browser_note_taker") throw new Error("Unexpected identity");
}

async function loadActivities() {
  const s = await getState();
  if (!s.currentSessionId) {
    setStatus("No session selected. Open extension popup to select a session.", "error");
    return;
  }
  
  const baseUrl = s.serverBaseUrl;
  try {
    await apiHealth(baseUrl);
  } catch (e) {
    setStatus(`❌ Server not reachable: ${e.message}`, "error");
    return;
  }
  
  let r;
  try {
    r = await fetch(`${baseUrl}/sessions/${encodeURIComponent(s.currentSessionId)}/activities`);
  } catch (e) {
    setStatus(`❌ Network error: ${e.message}`, "error");
    return;
  }
  
  if (!r.ok) {
    const errorText = await r.text();
    setStatus(`❌ Failed (${r.status}): ${errorText || r.statusText}`, "error");
    return;
  }
  
  let j;
  try {
    j = await r.json();
  } catch (e) {
    setStatus(`❌ Invalid response: ${e.message}`, "error");
    return;
  }
  
  const activities = Array.isArray(j.activities) ? j.activities : [];
  
  // Set index to -1 (not started) - first Next will go to activity 0
  // Also set replaySessionId so note-adding during replay works
  await setState({ 
    replayActivities: activities, 
    replayIndex: -1,
    replaySessionId: s.currentSessionId  // Track which session is being replayed
  });
  refreshUI();
  
  if (activities.length === 0) {
    setStatus(`⚠️ No activities found for ${s.currentSessionId}`, "info");
  } else {
    setStatus(`✅ Loaded ${activities.length} activities. Click Next to start.`, "success");
    setTimeout(hideStatus, 3000);
  }
}

async function findOrCreateTabWithUrl(url, pdfPage = null) {
  // For PDFs, we may need to add/update the page fragment
  let targetUrl = url;
  if (pdfPage && (url.toLowerCase().endsWith('.pdf') || url.includes('/pdf/'))) {
    // Remove existing page fragment and add new one
    const baseUrl = url.split('#')[0];
    targetUrl = `${baseUrl}#page=${pdfPage}`;
  }
  
  // Check for existing tab with same base URL (ignoring hash)
  // Performance: avoid querying all tabs if possible.
  const baseTargetUrl = targetUrl.split("#")[0];
  let tabs = [];
  try {
    // `chrome.tabs.query({url})` expects match patterns, not full URLs.
    // Using `${baseTargetUrl}*` usually narrows results drastically.
    tabs = await chrome.tabs.query({ url: `${baseTargetUrl}*` });
  } catch {
    // Fallback if pattern is invalid for some URLs (e.g. unusual schemes)
    tabs = await chrome.tabs.query({});
  }
  const existing = tabs.find((t) => {
    if (!t.url) return false;
    return t.url.split("#")[0] === baseTargetUrl;
  });
  
  if (existing) {
    // Update URL to navigate to correct page (for PDFs with page fragment)
    await chrome.tabs.update(existing.id, { active: true, url: targetUrl });
    return existing;
  }
  
  const created = await chrome.tabs.create({ url: targetUrl, active: true });
  return created;
}

// Wait for tab to reach at least "loading" state (DOM is usually injectable).
// This is intentionally fast; the element-finding code below already retries.
async function waitForTabInteractive(tabId, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === "loading" || tab.status === "complete") {
        // Small delay to let initial DOM render
        await new Promise((r) => setTimeout(r, 200));
        return tab.status;
      }
    } catch (e) {
      // Tab might not exist yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return "timeout";
}

// Wait for tab to be fully loaded
async function waitForTabComplete(tabId, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === "complete") {
        return true;
      }
    } catch (e) {
      // Tab might not exist yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function replayActivity(index) {
  const s = await getState();
  if (index < 0 || index >= s.replayActivities.length) return;
  
  const act = s.replayActivities[index];
  if (!act || !act.url) {
    setStatus("Invalid activity", "error");
    return;
  }
  
  setStatus(`Loading ${index + 1}/${s.replayActivities.length}...`, "info");
  
  // Pass PDF page number if available
  const pdfPage = act.pdf_page || null;
  const selectedText = act.selected_text || "";
  const noteText = (act.note || "").trim();

  // Robust PDF solution:
  // If the activity references an imported PDF, open our PDF.js viewer instead of Chrome's PDF viewer.
  // This enables reliable page navigation + highlighting.
  const isPdfByUrl = act.url.toLowerCase().endsWith(".pdf") || act.url.startsWith("file://");
  const pdfImportId = act.pdf_import_id || null;
  if (isPdfByUrl && pdfImportId && s.serverBaseUrl) {
    const base = String(s.serverBaseUrl || "").replace(/\/+$/, "");
    const src = `/pdfs/${encodeURIComponent(pdfImportId)}`;
    const viewerUrl =
      `${base}/pdf-viewer?src=${encodeURIComponent(src)}` +
      `&page=${encodeURIComponent(String(pdfPage || 1))}` +
      `&text=${encodeURIComponent(selectedText)}`;

    const viewerTab = await findOrCreateTabWithUrl(viewerUrl, null);
    // Only wait for basic load; viewer does its own highlight.
    await waitForTabInteractive(viewerTab.id);

    await setState({ replayIndex: index });
    refreshUI();
    setStatus(`✅ ${index + 1}/${s.replayActivities.length} (pdf-viewer): "${selectedText.substring(0, 40)}..."`, "success");
    setTimeout(hideStatus, 2000);
    setTimeout(bringToFront, 1500);
    return;
  }

  const tab = await findOrCreateTabWithUrl(act.url, pdfPage);
  
  // Keep existing replay behavior, but faster:
  // - PDFs: wait for complete + small buffer
  // - Non-PDFs: wait only until "loading"/"complete", then rely on retries
  const isPdf = act.is_pdf || act.url.toLowerCase().endsWith('.pdf');
  if (isPdf) {
    await waitForTabComplete(tab.id);
    await new Promise((r) => setTimeout(r, 1000)); // Extra time for PDF viewer
  } else {
    await waitForTabInteractive(tab.id);
  }
  
  const scrollX = act.page_state?.scroll_x ?? 0;
  const scrollY = act.page_state?.scroll_y ?? 0;
  const elementSelector = act.element_selector || {};
  
  let result = null;
  let attempts = 0;
  const maxAttempts = 5;
  // Performance: fast early retries, slower later ones.
  const retryDelays = [0, 300, 600, 1200, 2000];
  while (attempts < maxAttempts && !result?.found) {
    if (attempts > 0) {
      await new Promise((r) => setTimeout(r, retryDelays[attempts] || 2000));
    }
    attempts++;
    const allowExpensiveSearch = attempts >= 3;
    
    let attemptResult;
    try {
      const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (x, y, selectedText, noteText, activityId, selector, elementId, elementRect, isPdf, pdfPage, allowExpensiveSearch, isFinalAttempt) => {
        function showToast(msg, isError = false) {
          const id = "bnt-replay-toast-" + Date.now();
          const el = document.createElement("div");
          el.id = id;
          el.textContent = msg;
          Object.assign(el.style, {
            position: "fixed",
            bottom: "24px",
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 2147483647,
            padding: "12px 20px",
            fontSize: "14px",
            fontFamily: "system-ui, sans-serif",
            background: isError ? "#e53e3e" : "#48bb78",
            color: "#fff",
            borderRadius: "8px",
            boxShadow: "0 4px 16px rgba(0,0,0,0.3)",
            maxWidth: "80%",
            textAlign: "center"
          });
          document.body.appendChild(el);
          setTimeout(function () {
            el.remove();
          }, isError ? 5000 : 3000);
        }

        // Draggable note popup shown during replay - same style as the recording note modal.
        // Shows beside the highlighted text, or top-right if no anchor.
        function showReplayNote(note, anchorRect, activityId, themeColor) {
          function clamp(n, min, max) {
            return Math.max(min, Math.min(max, n));
          }

          const safeNote = (note || "").trim();
          const boxId = "bnt-replay-note";
          
          // Always remove old box first to avoid stale event listeners
          const oldBox = document.getElementById(boxId);
          if (oldBox) oldBox.remove();
          
          if (!safeNote) {
            return;
          }

          const box = document.createElement("div");
          box.id = boxId;
          
          // Use same dark style as recording note modal
          Object.assign(box.style, {
            position: "fixed",
            zIndex: 2147483647,
            width: "320px",
            maxWidth: "90vw",
            background: "rgba(17, 24, 39, 0.98)",
            color: "#fff",
            border: "1px solid rgba(148, 163, 184, 0.25)",
            borderRadius: "12px",
            boxShadow: "0 10px 30px rgba(0,0,0,0.45)",
            fontFamily: "system-ui, sans-serif",
            padding: "0"
          });

          const contentHtml = safeNote
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/\n/g, "<br>");

          box.innerHTML = `
            <div id="bnt-replay-note-header" style="display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:move;border-bottom:1px solid rgba(148,163,184,0.2);">
              <div style="font-weight:600;font-size:13px;flex:1;color:#fff;">📝 Note</div>
              <button id="bnt-replay-note-reset" title="Reset position" style="border:none;background:transparent;color:#94a3b8;font-size:14px;cursor:pointer;padding:2px 6px;">↺</button>
              <button id="bnt-replay-note-close" style="border:none;background:transparent;color:#94a3b8;font-size:18px;cursor:pointer;padding:2px 6px;">×</button>
            </div>
            <div id="bnt-replay-note-body" style="padding:12px;font-size:13px;white-space:pre-wrap;line-height:1.5;color:#e2e8f0;max-height:300px;overflow-y:auto;">${contentHtml}</div>
          `;

          document.body.appendChild(box);

          // Position logic
          const actId = String(activityId || "").trim();
          const posKey = actId ? `bnt_replay_note_pos_${location.origin}_${actId}` : "";
          box.dataset.bntActivityId = actId;

          let positioned = false;
          
          // Try to restore saved position first
          if (posKey) {
            try {
              const saved = JSON.parse(localStorage.getItem(posKey) || "null");
              if (saved && typeof saved.left === "number" && typeof saved.top === "number") {
                box.style.left = clamp(saved.left, 8, window.innerWidth - 80) + "px";
                box.style.top = clamp(saved.top, 8, window.innerHeight - 80) + "px";
                positioned = true;
              }
            } catch (e) {}
          }

          // Position beside anchor if available and no saved position
          if (!positioned && anchorRect) {
            const gap = 16;
            const boxW = 320;
            const boxH = 200;
            const canRight = anchorRect.right + gap + boxW <= window.innerWidth - 8;
            const canLeft = anchorRect.left - gap - boxW >= 8;
            const left = canRight
              ? anchorRect.right + gap
              : canLeft
                ? anchorRect.left - gap - boxW
                : clamp(window.innerWidth - boxW - 20, 10, window.innerWidth - boxW);
            const top = clamp(anchorRect.top, 8, window.innerHeight - boxH - 8);
            box.style.left = left + "px";
            box.style.top = top + "px";
            positioned = true;
          }
          
          // Default: top-right corner if no anchor
          if (!positioned) {
            box.style.top = "20px";
            box.style.right = "20px";
          }

          // Event handlers
          box.querySelector("#bnt-replay-note-close").addEventListener("click", () => box.remove());
          box.querySelector("#bnt-replay-note-reset").addEventListener("click", () => {
            try {
              if (posKey) localStorage.removeItem(posKey);
            } catch (e) {}
            // Re-anchor beside highlight or default top-right
            if (anchorRect) {
              const gap = 16;
              const boxW = 320;
              const boxH = 200;
              const canRight = anchorRect.right + gap + boxW <= window.innerWidth - 8;
              const canLeft = anchorRect.left - gap - boxW >= 8;
              const left = canRight
                ? anchorRect.right + gap
                : canLeft
                  ? anchorRect.left - gap - boxW
                  : clamp(window.innerWidth - boxW - 20, 10, window.innerWidth - boxW);
              const top = clamp(anchorRect.top, 8, window.innerHeight - boxH - 8);
              box.style.left = left + "px";
              box.style.top = top + "px";
              box.style.right = "auto";
            } else {
              box.style.left = "auto";
              box.style.top = "20px";
              box.style.right = "20px";
            }
          });

          // Drag functionality
          const header = box.querySelector("#bnt-replay-note-header");
          let dragging = false;
          let sx = 0, sy = 0, sl = 0, st = 0;
          
          header.addEventListener("mousedown", (e) => {
            dragging = true;
            const rect = box.getBoundingClientRect();
            sx = e.clientX; sy = e.clientY;
            sl = rect.left; st = rect.top;
            e.preventDefault();
          });
          
          const onMouseMove = (e) => {
            if (!dragging) return;
            const dx = e.clientX - sx;
            const dy = e.clientY - sy;
            box.style.left = clamp(sl + dx, 8, window.innerWidth - 80) + "px";
            box.style.top = clamp(st + dy, 8, window.innerHeight - 80) + "px";
            box.style.right = "auto";
          };
          
          const onMouseUp = () => {
            if (!dragging) return;
            dragging = false;
            // Save position
            try {
              if (posKey) {
                const rect = box.getBoundingClientRect();
                localStorage.setItem(posKey, JSON.stringify({ left: rect.left, top: rect.top }));
              }
            } catch (e) {}
          };
          
          window.addEventListener("mousemove", onMouseMove);
          window.addEventListener("mouseup", onMouseUp);
        }

        // Try to access Chrome PDF viewer DOM (may be closed shadow root)
        function getPdfViewerRoot() {
          try {
            const pv = document.querySelector("pdf-viewer");
            if (!pv) return null;
            return pv.shadowRoot || null; // if closed, this is null
          } catch (e) {
            return null;
          }
        }

        function findPdfPageEl(root, pageNumber) {
          if (!root || !pageNumber) return null;
          const n = String(pageNumber);
          // Common structure in Chrome PDF viewer
          let page =
            root.querySelector(`.page[data-page-number="${n}"]`) ||
            root.querySelector(`[data-page-number="${n}"]`);
          if (page) return page;

          // Fallback: scan for any element with matching attribute
          const all = root.querySelectorAll("[data-page-number]");
          for (const el of all) {
            if (el.getAttribute("data-page-number") === n) return el;
          }
          return null;
        }

        function scrollPdfToPage(root, pageNumber) {
          const pageEl = findPdfPageEl(root, pageNumber);
          if (!pageEl) return false;
          pageEl.scrollIntoView({ behavior: "smooth", block: "center" });
          return true;
        }
        
        function validateElement(el, text) {
          if (!el || !text) return false;
          const elementText = (el.textContent || "").trim();
          const normalizedText = text.trim();
          return elementText.includes(normalizedText) || 
                 Array.from(el.querySelectorAll('*')).some(child => 
                   (child.textContent || "").includes(normalizedText)
                 );
        }
        
        // Strategy for long pages with lazy-loaded content:
        // 1. First scroll to the approximate position using absolute coordinates
        // 2. Wait a bit for lazy content to load
        // 3. Then try to find the element
        
        // If we have element_rect with absolute position, scroll there first
        if (elementRect && elementRect.absolute_top) {
          // Scroll to position element in center of viewport
          const targetY = Math.max(0, elementRect.absolute_top - (window.innerHeight / 2));
          window.scrollTo(0, targetY);
        } else {
          // Fallback to recorded scroll position
          window.scrollTo(x, y);
        }
        
        let element = null;
        let method = null;
        
        // Helper: check if element is near expected position (within tolerance)
        function isNearExpectedPosition(el, tolerance = 200) {
          if (!elementRect || !elementRect.absolute_top) return true; // No position data, skip check
          const rect = el.getBoundingClientRect();
          const absTop = rect.top + window.scrollY;
          return Math.abs(absTop - elementRect.absolute_top) < tolerance;
        }
        
        // Helper: find smallest element containing text (more precise than parent containers)
        function findSmallestContaining(candidates, text) {
          let best = null;
          let bestSize = Infinity;
          for (const el of candidates) {
            if (!validateElement(el, text)) continue;
            if (!isNearExpectedPosition(el)) continue;
            const size = (el.textContent || "").length;
            if (size < bestSize) {
              bestSize = size;
              best = el;
            }
          }
          return best;
        }
        
        // PRIORITY ORDER (optimized for reliability and speed):
        
        // 1. ID lookup - O(1), most reliable if ID exists
        if (elementId) {
          element = document.getElementById(elementId);
          if (element && validateElement(element, selectedText) && isNearExpectedPosition(element)) {
            method = 'id';
          } else {
            element = null;
          }
        }
        
        // 2. data-testid - stable across deploys, commonly used in modern apps
        if (!element && selector.attributes?.['data-testid']) {
          try {
            const candidates = document.querySelectorAll(`[data-testid="${selector.attributes['data-testid']}"]`);
            element = findSmallestContaining(candidates, selectedText);
            if (element) method = 'data-testid';
          } catch (e) {}
        }
        
        // 3. Text + position search (EARLY) - most reliable for content pages
        // Search in viewport area first, then expand if needed
        if (!element && selectedText) {
          const searchText = selectedText.trim();
          if (searchText.length >= 10) { // Only for substantial text
            // Get elements near the scroll position first (viewport + buffer)
            const viewportTop = window.scrollY;
            const viewportBottom = viewportTop + window.innerHeight * 2;
            
            const allElements = document.querySelectorAll('p, div, span, li, td, th, h1, h2, h3, h4, h5, h6, a, article, section, blockquote, pre, code');
            const nearbyElements = [];
            
            for (const el of allElements) {
              const rect = el.getBoundingClientRect();
              const absTop = rect.top + window.scrollY;
              // Check if element is in or near viewport
              if (absTop >= viewportTop - 500 && absTop <= viewportBottom + 500) {
                const text = (el.textContent || "").trim();
                if (text.includes(searchText)) {
                  nearbyElements.push(el);
                }
              }
            }
            
            // Find smallest matching element (most specific)
            element = findSmallestContaining(nearbyElements, searchText);
            if (element) {
              method = 'text-position';
            }
          }
        }
        
        // 4. XPath with ID - fast lookup
        if (!element && selector.xpath && selector.xpath.includes('@id=')) {
          const idMatch = selector.xpath.match(/@id="([^"]+)"/);
          if (idMatch) {
            const el = document.getElementById(idMatch[1]);
            if (el && validateElement(el, selectedText) && isNearExpectedPosition(el)) {
              element = el;
              method = 'xpath-id';
            }
          }
        }
        
        // 5. data-id, data-key - other stable attributes
        if (!element && selector.attributes) {
          const attrs = selector.attributes;
          const stableAttrs = ['data-id', 'data-key', 'data-index'];
          for (const attr of stableAttrs) {
            if (element) break;
            if (attrs[attr]) {
              try {
                const candidates = document.querySelectorAll(`[${attr}="${attrs[attr]}"]`);
                element = findSmallestContaining(candidates, selectedText);
                if (element) method = attr;
              } catch (e) {}
            }
          }
        }
        
        // 6. aria-label - accessibility attribute, often stable
        if (!element && selector.attributes?.['aria-label']) {
          try {
            const candidates = document.querySelectorAll(`[aria-label="${selector.attributes['aria-label']}"]`);
            element = findSmallestContaining(candidates, selectedText);
            if (element) method = 'aria-label';
          } catch (e) {}
        }
        
        // 7. Full XPath - can break if DOM structure changes
        if (!element && selector.xpath) {
          try {
            const xpathResult = document.evaluate(selector.xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
            const el = xpathResult.singleNodeValue;
            if (el && validateElement(el, selectedText) && isNearExpectedPosition(el)) {
              element = el;
              method = 'xpath';
            }
          } catch (e) {}
        }
        
        // 8. CSS selector - can break if classes change
        if (!element && selector.css) {
          try {
            const el = document.querySelector(selector.css);
            if (el && validateElement(el, selectedText) && isNearExpectedPosition(el)) {
              element = el;
              method = 'css';
            }
          } catch (e) {}
        }
        
        // 9. Text context matching - slower but reliable fallback
        if (!element && selectedText && selector.text_context) {
          const allElements = document.querySelectorAll('p, div, span, li, td, th, h1, h2, h3, h4, h5, h6, a, article, section, blockquote, pre, code');
          const candidates = [];
          
          for (const el of allElements) {
            const text = (el.textContent || "").trim();
            if (!text.includes(selectedText.trim())) continue;
            
            // Verify context matches
            let contextMatch = true;
            if (selector.text_context.before) {
              const before = selector.text_context.before.trim();
              if (before && before.length > 5 && !text.includes(before)) contextMatch = false;
            }
            if (selector.text_context.after) {
              const after = selector.text_context.after.trim();
              if (after && after.length > 5 && !text.includes(after)) contextMatch = false;
            }
            
            if (contextMatch) candidates.push(el);
          }
          
          element = findSmallestContaining(candidates, selectedText);
          if (element) method = 'text-context';
        }
        
        // 10. Broad text search without context validation (expensive)
        if (allowExpensiveSearch && !element && selectedText && selectedText.trim().length >= 15) {
          const searchText = selectedText.trim();
          const allElements = document.querySelectorAll('*');
          let bestMatch = null;
          let bestSize = Infinity;
          
          for (const el of allElements) {
            // Skip script, style, and other non-content elements
            if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'META', 'LINK'].includes(el.tagName)) continue;
            
            const text = (el.textContent || "").trim();
            if (text.includes(searchText) && text.length < bestSize) {
              bestSize = text.length;
              bestMatch = el;
            }
          }
          
          if (bestMatch) {
            element = bestMatch;
            method = 'text-broad';
          }
        }
        
        // 11. Normalized text search (expensive)
        if (allowExpensiveSearch && !element && selectedText && selectedText.trim().length >= 10) {
          // Normalize: collapse whitespace, lowercase for comparison
          const normalizeText = (t) => t.replace(/\s+/g, ' ').trim().toLowerCase();
          const searchNorm = normalizeText(selectedText);
          
          // Also try with just the first 50 chars for partial match
          const searchShort = searchNorm.substring(0, 50);
          
          const allElements = document.querySelectorAll('p, div, span, article, section, blockquote, li, td, th, h1, h2, h3, h4, h5, h6, a');
          let bestMatch = null;
          let bestSize = Infinity;
          
          for (const el of allElements) {
            if (['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName)) continue;
            
            const textNorm = normalizeText(el.textContent || "");
            // Check for full match or partial match
            if ((textNorm.includes(searchNorm) || textNorm.includes(searchShort)) && textNorm.length < bestSize && textNorm.length > 10) {
              bestSize = textNorm.length;
              bestMatch = el;
            }
          }
          
          if (bestMatch) {
            element = bestMatch;
            method = 'text-normalized';
          }
        }
        
        // 12. Last resort: find any element containing significant portion of the text (very expensive)
        if (allowExpensiveSearch && !element && selectedText && selectedText.trim().length >= 20) {
          // Take first 30 chars as search key
          const searchKey = selectedText.trim().substring(0, 30).toLowerCase();
          const allElements = document.querySelectorAll('*');
          let bestMatch = null;
          let bestSize = Infinity;
          
          for (const el of allElements) {
            if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'META', 'LINK', 'HEAD', 'HTML', 'BODY'].includes(el.tagName)) continue;
            
            const text = (el.textContent || "").toLowerCase();
            if (text.includes(searchKey) && text.length < bestSize && text.length > 20 && text.length < 5000) {
              bestSize = text.length;
              bestMatch = el;
            }
          }
          
          if (bestMatch) {
            element = bestMatch;
            method = 'text-partial';
          }
        }
        
        if (!element) {
          // Don't show scary errors while we're still in retry/backoff.
          if (isFinalAttempt) {
            showToast(
              `⚠️ Element not found! Page may have changed.\nText: "${selectedText.substring(0, 60)}${selectedText.length > 60 ? '...' : ''}"`,
              true
            );
          }
          return { found: false, retrying: !isFinalAttempt, error: `Element not found. Selected text: "${selectedText}"` };
        }
        
        // Function to find and highlight exact text within element
        function highlightTextInElement(el, searchText, durationMs) {
          if (!searchText || searchText.trim().length < 3) return null;
          
          const highlightId = 'bnt-replay-highlight-' + Date.now();
          
          // Create a TreeWalker to find text nodes
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null, false);
          const textNodes = [];
          let node;
          while (node = walker.nextNode()) {
            if (node.textContent.trim()) textNodes.push(node);
          }
          
          // Try to find the exact text across text nodes
          const searchNormalized = searchText.trim();
          
          for (const textNode of textNodes) {
            const nodeText = textNode.textContent;
            const idx = nodeText.indexOf(searchNormalized);
            
            if (idx !== -1) {
              // Found the text in this node - create a range and wrap it
              try {
                const range = document.createRange();
                range.setStart(textNode, idx);
                range.setEnd(textNode, idx + searchNormalized.length);
                
                const mark = document.createElement('mark');
                mark.id = highlightId;
                mark.className = 'bnt-replay-text-highlight';
                
                // Detect if background is dark or light
                const parentEl = textNode.parentElement;
                const bgColor = window.getComputedStyle(parentEl).backgroundColor;
                const rgb = bgColor.match(/\d+/g);
                const isDark = rgb ? (parseInt(rgb[0]) * 0.299 + parseInt(rgb[1]) * 0.587 + parseInt(rgb[2]) * 0.114) < 128 : false;
                
                // Use yellow for light backgrounds, cyan for dark backgrounds
                const highlightBg = isDark ? 'rgba(0, 255, 255, 0.3)' : 'rgba(255, 255, 0, 0.4)';
                mark.dataset.bntHighlightBg = highlightBg;
                
                Object.assign(mark.style, {
                  backgroundColor: highlightBg,
                  borderRadius: '2px',
                  padding: '1px 0',
                  boxDecorationBreak: 'clone',
                  transition: 'background-color 0.5s, opacity 0.5s'
                });
                
                range.surroundContents(mark);
                mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
                
                // Remove after duration with fade
                setTimeout(() => {
                  const h = document.getElementById(highlightId);
                  if (h) {
                    h.style.opacity = '0';
                    setTimeout(() => {
                      if (h.parentNode) {
                        const parent = h.parentNode;
                        while (h.firstChild) {
                          parent.insertBefore(h.firstChild, h);
                        }
                        h.remove();
                        parent.normalize(); // Merge adjacent text nodes
                      }
                    }, 500);
                  }
                }, durationMs);
                
                return highlightId;
              } catch (e) {
                // surroundContents can fail - continue to fallback
                console.debug('Could not wrap text:', e);
              }
            }
          }
          
          // Fallback: try partial match (first 50 chars)
          const partialSearch = searchNormalized.substring(0, 50);
          for (const textNode of textNodes) {
            const nodeText = textNode.textContent;
            const idx = nodeText.indexOf(partialSearch);
            
            if (idx !== -1) {
              try {
                const range = document.createRange();
                range.setStart(textNode, idx);
                range.setEnd(textNode, Math.min(idx + searchNormalized.length, nodeText.length));
                
                const mark = document.createElement('mark');
                mark.id = highlightId;
                mark.className = 'bnt-replay-text-highlight';
                
                // Detect if background is dark or light
                const parentEl = textNode.parentElement;
                const bgColor = window.getComputedStyle(parentEl).backgroundColor;
                const rgb = bgColor.match(/\d+/g);
                const isDark = rgb ? (parseInt(rgb[0]) * 0.299 + parseInt(rgb[1]) * 0.587 + parseInt(rgb[2]) * 0.114) < 128 : false;
                const highlightBg = isDark ? 'rgba(0, 255, 255, 0.3)' : 'rgba(255, 255, 0, 0.4)';
                mark.dataset.bntHighlightBg = highlightBg;
                
                Object.assign(mark.style, {
                  backgroundColor: highlightBg,
                  borderRadius: '2px',
                  padding: '1px 0',
                  transition: 'background-color 0.5s, opacity 0.5s'
                });
                
                range.surroundContents(mark);
                mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
                
                setTimeout(() => {
                  const h = document.getElementById(highlightId);
                  if (h) {
                    h.style.opacity = '0';
                    setTimeout(() => {
                      if (h.parentNode) {
                        const parent = h.parentNode;
                        while (h.firstChild) {
                          parent.insertBefore(h.firstChild, h);
                        }
                        h.remove();
                        parent.normalize();
                      }
                    }, 500);
                  }
                }, durationMs);
                
                return highlightId;
              } catch (e) {
                console.debug('Could not wrap partial text:', e);
              }
            }
          }
          
          // Fallback: try case-insensitive and normalized whitespace search
          const searchLower = searchNormalized.toLowerCase();
          const searchWords = searchLower.split(/\s+/).filter(w => w.length > 3);
          if (searchWords.length >= 2) {
            // Find text node containing first few words
            const firstWords = searchWords.slice(0, 3).join(' ');
            for (const textNode of textNodes) {
              const nodeTextLower = textNode.textContent.toLowerCase();
              if (nodeTextLower.includes(firstWords)) {
                try {
                  const idx = nodeTextLower.indexOf(firstWords);
                  const range = document.createRange();
                  range.setStart(textNode, idx);
                  range.setEnd(textNode, Math.min(idx + Math.min(searchNormalized.length, textNode.textContent.length - idx), textNode.textContent.length));
                  
                  const mark = document.createElement('mark');
                  mark.id = highlightId;
                  mark.className = 'bnt-replay-text-highlight';
                  
                  const parentEl = textNode.parentElement;
                  const bgColor = window.getComputedStyle(parentEl).backgroundColor;
                  const rgb = bgColor.match(/\d+/g);
                  const isDark = rgb ? (parseInt(rgb[0]) * 0.299 + parseInt(rgb[1]) * 0.587 + parseInt(rgb[2]) * 0.114) < 128 : false;
                  const highlightBg = isDark ? 'rgba(0, 255, 255, 0.3)' : 'rgba(255, 255, 0, 0.4)';
                  
                  Object.assign(mark.style, {
                    backgroundColor: highlightBg,
                    borderRadius: '2px',
                    padding: '1px 0',
                    transition: 'background-color 0.5s, opacity 0.5s'
                  });
                  
                  range.surroundContents(mark);
                  mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  
                  setTimeout(() => {
                    const h = document.getElementById(highlightId);
                    if (h) {
                      h.style.opacity = '0';
                      setTimeout(() => {
                        if (h.parentNode) {
                          const parent = h.parentNode;
                          while (h.firstChild) {
                            parent.insertBefore(h.firstChild, h);
                          }
                          h.remove();
                          parent.normalize();
                        }
                      }, 500);
                    }
                  }, durationMs);
                  
                  return highlightId;
                } catch (e) {
                  console.debug('Could not wrap normalized text:', e);
                }
              }
            }
          }
          
          return null;
        }

        // PDF special-case: even if we can't access the text layer, don't fail hard.
        if (isPdf) {
          const root = getPdfViewerRoot();
          if (root) {
            // Try to scroll to the page inside the PDF viewer (more reliable than window.scrollY)
            let scrolled = false;
            if (pdfPage) {
              scrolled = scrollPdfToPage(root, pdfPage);
              if (scrolled) {
                // Give the text layer a brief moment to settle after scrolling
                // (some builds render text layer lazily per-page)
                // eslint-disable-next-line no-unused-vars
                const _ = 0;
              }
            }

            // Try highlighting within the page element first (if we found it), else whole viewer root
            const pageEl = pdfPage ? findPdfPageEl(root, pdfPage) : null;
            const container = pageEl || root;
            const highlightId = highlightTextInElement(container, selectedText, 30000);
            const markEl = highlightId ? document.getElementById(highlightId) : null;
            const themeColor = markEl ? (markEl.dataset.bntHighlightBg || markEl.style.backgroundColor) : null;

            // Position near the PDF page element if possible
            let anchor = null;
            try {
              const pageEl = pdfPage ? findPdfPageEl(root, pdfPage) : null;
              if (pageEl) anchor = pageEl.getBoundingClientRect();
            } catch (e) {}
            showReplayNote(noteText, anchor, activityId, themeColor);
            if (highlightId) {
              showToast(
                `✓ PDF: highlighted text${pdfPage ? ` (page ${pdfPage})` : ""}`,
                false
              );
              return { found: true, method: "pdf-text", text: selectedText, textHighlighted: true, pdf: true };
            }

            // Could access viewer DOM, but couldn't find text—still consider success (page navigation happened)
            showToast(
              `ℹ️ PDF: navigated${pdfPage ? ` to page ${pdfPage}` : ""} (text not found to highlight)`,
              false
            );
            return { found: true, method: "pdf-page", text: selectedText, textHighlighted: false, pdf: true };
          }

          // Shadow root not accessible (common). We still navigated via #page=, so treat as success.
          showToast(
            `ℹ️ PDF: navigated${pdfPage ? ` to page ${pdfPage}` : ""}. Chrome PDF viewer blocks text highlighting.`,
            false
          );
          return { found: true, method: "pdf-page", text: selectedText, textHighlighted: false, pdf: true, warning: "pdf_shadow_closed" };
        }
        
        // Try to highlight the exact selected text first
        const highlightId = highlightTextInElement(element, selectedText, 30000);

        // Prefer anchoring note to the highlight <mark> if it exists, else element rect.
        let anchor = null;
        let themeColor = null;
        try {
          const markEl = highlightId ? document.getElementById(highlightId) : null;
          anchor = markEl ? markEl.getBoundingClientRect() : (element ? element.getBoundingClientRect() : null);
          themeColor = markEl ? (markEl.dataset.bntHighlightBg || markEl.style.backgroundColor) : null;
        } catch (e) {}
        showReplayNote(noteText, anchor, activityId, themeColor);
        
        if (!highlightId) {
          // Fallback: highlight the whole element if text not found
          const originalBg = element.style.backgroundColor;
          const originalTransition = element.style.transition;
          
          // Detect if background is dark or light
          const bgColor = window.getComputedStyle(element).backgroundColor;
          const rgb = bgColor.match(/\d+/g);
          const isDark = rgb ? (parseInt(rgb[0]) * 0.299 + parseInt(rgb[1]) * 0.587 + parseInt(rgb[2]) * 0.114) < 128 : false;
          const highlightBg = isDark ? 'rgba(0, 255, 255, 0.25)' : 'rgba(255, 255, 0, 0.35)';
          
          element.style.transition = 'background-color 0.3s';
          element.style.backgroundColor = highlightBg;
          element.scrollIntoView({ behavior: 'smooth', block: 'center' });

          // Update note to match fallback highlight color and anchor
          try {
            const rect = element.getBoundingClientRect();
            showReplayNote(noteText, rect, activityId, highlightBg);
          } catch (e) {}
          
          // Keep highlight for 30 seconds, then fade out
          setTimeout(() => {
            element.style.transition = 'background-color 0.5s';
            element.style.backgroundColor = originalBg;
            setTimeout(() => {
              element.style.transition = originalTransition;
            }, 500);
          }, 30000);
        }
        
        showToast(`✓ Found via ${method}: "${selectedText.substring(0, 50)}${selectedText.length > 50 ? '...' : ''}"`, false);
        
        return { found: true, method, text: selectedText, textHighlighted: !!highlightId };
      },
      args: [
        scrollX,
        scrollY,
        selectedText,
        noteText,
        act.activity_id || "",
        elementSelector,
        act.element_id || null,
        act.element_rect || null,
        isPdf,
        pdfPage,
        allowExpensiveSearch,
        attempts >= maxAttempts
      ]
      });
      
      if (!results || !results.length || !results[0].result) {
        // Script executed but returned null/undefined - might be permission issue
        if (attempts === maxAttempts) {
          result = { found: false, error: `Cannot inject script into ${act.url}. Check extension permissions.` };
        }
        continue;
      }
      
      attemptResult = results[0].result;
    } catch (e) {
      // Script injection failed - likely permission issue
      if (e.message && e.message.includes("Cannot access contents")) {
        result = { 
          found: false, 
          error: `Permission denied for ${act.url}. Extension needs permission to access this site. Reload extension after updating permissions.` 
        };
        break;
      }
      if (attempts === maxAttempts) {
        result = { found: false, error: `Script injection failed: ${e.message}` };
      }
      continue;
    }
    
    result = attemptResult;
    if (result?.found) break;
  }
  
  await setState({ replayIndex: index });
  refreshUI();
  
  if (result && !result.found) {
    setStatus(`⚠️ Activity ${index + 1}/${s.replayActivities.length}: ${result.error || 'Element not found'}`, "error");
  } else if (result && result.found) {
    setStatus(`✅ ${index + 1}/${s.replayActivities.length} (${result.method}): "${result.text.substring(0, 40)}..."`, "success");
    setTimeout(hideStatus, 2000);
  } else {
    setStatus(`✅ ${index + 1}/${s.replayActivities.length} (scroll only)`, "success");
    setTimeout(hideStatus, 2000);
  }
  
  // Bring replay window back to front after a short delay
  // (allows user to see the highlighted content briefly first)
  setTimeout(bringToFront, 1500);
}

// Auto-load activities if not loaded yet
async function ensureActivitiesLoaded() {
  const s = await getState();
  if (s.replayActivities.length === 0 && s.currentSessionId) {
    setStatus("Loading activities...", "info");
    await loadActivities();
    return await getState(); // Return fresh state
  }
  return s;
}

// Lock to prevent concurrent replay operations
let isReplaying = false;

async function replayNext() {
  if (isReplaying) {
    setStatus("Please wait, replay in progress...", "info");
    return;
  }
  
  let s = await ensureActivitiesLoaded();
  
  if (s.replayActivities.length === 0) {
    setStatus("No activities to replay. Load a session first.", "info");
    return;
  }
  
  // If index is -1 (not started), go to 0. Otherwise go to next.
  const nextIdx = s.replayIndex < 0 ? 0 : s.replayIndex + 1;
  if (nextIdx >= s.replayActivities.length) {
    setStatus("No more activities", "info");
    return;
  }
  
  isReplaying = true;
  try {
    await replayActivity(nextIdx);
  } finally {
    isReplaying = false;
  }
}

async function replayPrev() {
  if (isReplaying) {
    setStatus("Please wait, replay in progress...", "info");
    return;
  }
  
  let s = await ensureActivitiesLoaded();
  
  if (s.replayActivities.length === 0) {
    setStatus("No activities to replay. Load a session first.", "info");
    return;
  }
  
  const prevIdx = s.replayIndex - 1;
  if (prevIdx < 0) {
    setStatus("Already at first activity", "info");
    return;
  }
  
  isReplaying = true;
  try {
    await replayActivity(prevIdx);
  } finally {
    isReplaying = false;
  }
}

async function replayGoTo(stepNumber) {
  if (isReplaying) {
    setStatus("Please wait, replay in progress...", "info");
    return;
  }
  
  let s = await ensureActivitiesLoaded();
  
  if (s.replayActivities.length === 0) {
    setStatus("No activities to replay. Load a session first.", "info");
    return;
  }
  
  // stepNumber is 1-based (user-facing), convert to 0-based index
  const index = stepNumber - 1;
  
  if (index < 0 || index >= s.replayActivities.length) {
    setStatus(`Invalid step. Enter 1-${s.replayActivities.length}`, "error");
    return;
  }
  
  isReplaying = true;
  try {
    await replayActivity(index);
  } finally {
    isReplaying = false;
  }
}

// Listen for messages from popup
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "replayNext") {
    replayNext().then(() => sendResponse({})).catch(e => sendResponse({ error: e.message }));
    return true; // Keep channel open for async response
  }
  if (msg.type === "replayPrev") {
    replayPrev().then(() => sendResponse({})).catch(e => sendResponse({ error: e.message }));
    return true;
  }
  if (msg.type === "replayGoTo") {
    replayGoTo(msg.step).then(() => sendResponse({})).catch(e => sendResponse({ error: e.message }));
    return true;
  }
  if (msg.type === "refresh") {
    refreshUI();
    sendResponse({});
  }
});

// Listen for storage changes to stay in sync
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local") {
    // Refresh UI when state changes (from popup or other components)
    refreshUI();
  }
});

// Initialize
refreshUI();
syncPinUi();
// Refresh UI periodically to catch any missed updates
setInterval(refreshUI, 2000);

$("closeBtn").addEventListener("click", async () => {
  // Clear replay session ID when closing
  await chrome.storage.local.remove("replaySessionId");
  window.close();
});

$("loadBtn").addEventListener("click", async () => {
  try {
    await loadActivities();
  } catch (e) {
    setStatus(`Error: ${e.message}`, "error");
  }
});

$("nextBtn").addEventListener("click", async () => {
  try {
    await replayNext();
  } catch (e) {
    setStatus(`Error: ${e.message}`, "error");
  }
});

$("prevBtn").addEventListener("click", async () => {
  try {
    await replayPrev();
  } catch (e) {
    setStatus(`Error: ${e.message}`, "error");
  }
});

$("gotoBtn").addEventListener("click", async () => {
  const input = $("gotoInput");
  const stepNumber = parseInt(input.value, 10);
  if (isNaN(stepNumber)) {
    setStatus("Enter a valid step number", "error");
    return;
  }
  try {
    await replayGoTo(stepNumber);
    input.value = ""; // Clear input after successful navigation
  } catch (e) {
    setStatus(`Error: ${e.message}`, "error");
  }
});

// Allow pressing Enter in the goto input
$("gotoInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    $("gotoBtn").click();
  }
});

// Pin button to toggle "always on top" behavior
$("pinBtn").addEventListener("click", () => {
  alwaysOnTop = !alwaysOnTop;
  syncPinUi();
});
