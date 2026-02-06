const DEFAULT_BASE_URL = "http://127.0.0.1:8500";

function $(id) {
  return document.getElementById(id);
}

function setStatus(msg, type = "info") {
  const box = $("statusBox");
  box.textContent = msg;
  box.className = "card status";
  if (type === "error") {
    box.classList.add("error");
  } else if (type === "success") {
    box.classList.add("success");
  } else if (type === "info") {
    box.classList.add("info");
  }
}

function randomSessionId() {
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  return `session-${ts}`;
}

async function getState() {
  const data = await chrome.storage.local.get([
    "serverBaseUrl",
    "currentSessionId",
    "sessionStatus",
    "replayActivities",
    "replayIndex",
    "replayIndexes",  // Per-session indexes: { sessionId: index }
    "pdfImports"
  ]);
  const sessionId = data.currentSessionId || "";
  const indexes = data.replayIndexes || {};
  // Get index for current session (fallback to global replayIndex for backwards compat)
  const sessionIndex = indexes[sessionId];
  const globalIndex = typeof data.replayIndex === "number" ? data.replayIndex : -1;
  const replayIndex = typeof sessionIndex === "number" ? sessionIndex : globalIndex;
  
  return {
    serverBaseUrl: data.serverBaseUrl || DEFAULT_BASE_URL,
    currentSessionId: sessionId,
    sessionStatus: data.sessionStatus || "stopped", // running | paused | stopped
    replayActivities: data.replayActivities || [],
    replayIndex: replayIndex,
    replayIndexes: indexes,
    pdfImports: data.pdfImports || {}
  };
}

async function setState(patch) {
  // Use atomic updates to avoid race conditions
  const current = await chrome.storage.local.get(Object.keys(patch));
  const updated = { ...current, ...patch };
  await chrome.storage.local.set(updated);
}

async function refreshUi() {
  const s = await getState();

  $("serverBaseUrl").value = s.serverBaseUrl;
  $("sessionId").value = s.currentSessionId;
  $("currentSession").textContent = s.currentSessionId || "-";
  $("currentStatus").textContent = s.sessionStatus;
  
  // Compute state flags FIRST before using them
  const hasSession = !!s.currentSessionId;
  const isRunning = s.sessionStatus === "running";
  const isPaused = s.sessionStatus === "paused";
  const isStopped = s.sessionStatus === "stopped";
  
  // Update status hint to explain what buttons do
  const hint = $("statusHint");
  if (!hasSession) {
    hint.textContent = "Enter a session name and click 'New' to start";
  } else if (isStopped) {
    hint.textContent = "Click 'Start' to begin recording";
  } else if (isPaused) {
    hint.textContent = "Session paused. Click 'Resume' to continue or 'Stop' to end";
  } else if (isRunning) {
    hint.textContent = "Recording active. Select text on page → click 'Add to session'";
  } else {
    hint.textContent = "";
  }

  // ===========================================
  // BUTTON STATE MACHINE
  // ===========================================
  // stopped  → Only "Start" enabled, others disabled
  // running  → "Record", "Pause", "Stop" enabled; "Resume" disabled
  // paused   → "Resume", "Stop" enabled; "Record", "Pause" disabled
  // ===========================================
  
  // Helper to set button state
  function setBtn(btn, enabled, activeClass) {
    btn.disabled = !enabled;
    btn.classList.remove("btn-record", "btn-pause", "btn-resume", "btn-stop", "btn-disabled");
    btn.classList.add(enabled ? activeClass : "btn-disabled");
  }
  
  const recordBtn = $("recordBtn");
  const pauseBtn = $("pauseBtn");
  const resumeBtn = $("resumeBtn");
  const stopBtn = $("stopBtn");
  
  if (!hasSession) {
    // No session: all disabled
    setBtn(recordBtn, false, "btn-record");
    setBtn(pauseBtn, false, "btn-pause");
    setBtn(resumeBtn, false, "btn-resume");
    setBtn(stopBtn, false, "btn-stop");
    recordBtn.textContent = "📝 Record";
    recordBtn.title = "Create a session first";
  } else if (isStopped) {
    // STOPPED: Only Start enabled
    setBtn(recordBtn, true, "btn-record");
    setBtn(pauseBtn, false, "btn-pause");
    setBtn(resumeBtn, false, "btn-resume");
    setBtn(stopBtn, false, "btn-stop");
    recordBtn.textContent = "▶ Start";
    recordBtn.title = "Click to START recording session";
  } else if (isRunning) {
    // RUNNING: Pause, Stop enabled; Start shows as "Started" (disabled), Resume disabled
    setBtn(recordBtn, false, "btn-record");
    setBtn(pauseBtn, true, "btn-pause");
    setBtn(resumeBtn, false, "btn-resume");
    setBtn(stopBtn, true, "btn-stop");
    recordBtn.textContent = "✓ Started";
    recordBtn.title = "Session is running. Select text on page to record.";
  } else if (isPaused) {
    // PAUSED: Resume, Stop enabled; Record, Pause disabled
    setBtn(recordBtn, false, "btn-record");
    setBtn(pauseBtn, false, "btn-pause");
    setBtn(resumeBtn, true, "btn-resume");
    setBtn(stopBtn, true, "btn-stop");
    recordBtn.textContent = "📝 Record";
    recordBtn.title = "Resume session first to record";
  }

  const total = s.replayActivities.length;
  const idx = s.replayIndex;
  
  $("activityTotal").textContent = String(total);
  // Display: 0/N when not started (index -1), 1/N to N/N when navigating
  $("activityIndex").textContent = String(total === 0 ? 0 : (idx < 0 ? 0 : idx + 1));
  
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

  // Keep sessions list selection in sync
  const list = $("sessionsList");
  if (list.options.length) {
    const opt = Array.from(list.options).find((o) => o.value === s.currentSessionId);
    list.value = opt ? opt.value : "";
  }
}

let isLoadingSessionsList = false;

async function loadSessionsList() {
  // Prevent concurrent calls
  if (isLoadingSessionsList) return;
  isLoadingSessionsList = true;
  
  try {
    await _loadSessionsListImpl();
  } finally {
    isLoadingSessionsList = false;
  }
}

async function _loadSessionsListImpl() {
  const s = await getState();
  const list = $("sessionsList");
  const currentSessionId = s.currentSessionId;
  const serverSessions = new Set();
  
  // Remember current selection before clearing
  const previousSelection = list.value;
  
  // Clear and rebuild dropdown
  list.innerHTML = '<option value="">— select or type above —</option>';
  
  try {
    await apiHealth(s.serverBaseUrl);
    const r = await fetch(`${s.serverBaseUrl}/sessions`);
    if (!r.ok) throw new Error(`Sessions: ${r.status}`);
    const j = await r.json();
    const sessions = Array.isArray(j.sessions) ? j.sessions : [];
    for (const name of sessions) {
      serverSessions.add(name);
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = name;
      list.appendChild(opt);
    }
  } catch (e) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = `Error: ${e.message}`;
    list.appendChild(opt);
    // Don't update UI if there's an error, keep current state
    return;
  }
  
  // Add current session to dropdown if it's not already there (new sessions not yet on server)
  if (currentSessionId && !serverSessions.has(currentSessionId)) {
    const opt = document.createElement("option");
    opt.value = currentSessionId;
    opt.textContent = currentSessionId + " (new)";
    list.appendChild(opt);
  }
  
  // Restore selection: prefer currentSessionId, then previousSelection
  if (currentSessionId) {
    const opt = Array.from(list.options).find((o) => o.value === currentSessionId);
    if (opt) {
      list.value = currentSessionId;
    }
  } else if (previousSelection) {
    const opt = Array.from(list.options).find((o) => o.value === previousSelection);
    if (opt) {
      list.value = previousSelection;
    }
  }
  
  // Update delete button state
  const deleteBtn = $("deleteSessionBtn");
  if (deleteBtn) {
    deleteBtn.disabled = !list.value;
  }
  
  await refreshUi();
}

async function apiHealth(baseUrl) {
  const r = await fetch(`${baseUrl}/health`);
  if (!r.ok) throw new Error(`Health failed: ${r.status}`);
  const j = await r.json();
  if (j.identity !== "browser_note_taker") throw new Error("Unexpected identity");
}

async function createOrSelectSession(sessionId) {
  // When creating/selecting a session, start it as "running" so user can immediately record
  await setState({ currentSessionId: sessionId, sessionStatus: "running" });
  await chrome.runtime.sendMessage({ type: "updateBadge" });
  await refreshUi();
  setStatus(`Session started: ${sessionId}. Select text and click Record to capture.`);
}

async function pauseSession() {
  await setState({ sessionStatus: "paused" });
  await chrome.runtime.sendMessage({ type: "updateBadge" });
  await refreshUi();
  setStatus("Paused.");
}

async function resumeSession() {
  await setState({ sessionStatus: "running" });
  await chrome.runtime.sendMessage({ type: "updateBadge" });
  await refreshUi();
  setStatus("Resumed.");
}

async function stopSession() {
  await setState({ sessionStatus: "stopped" });
  await chrome.runtime.sendMessage({ type: "updateBadge" });
  await refreshUi();
  setStatus("Stopped.");
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tabs.length) throw new Error("No active tab");
  return tabs[0];
}

async function recordSelection() {
  const s = await getState();
  if (!s.currentSessionId) throw new Error("No session id");
  
  // If stopped or paused, start/resume the session first
  if (s.sessionStatus === "stopped") {
    await setState({ sessionStatus: "running" });
    await chrome.runtime.sendMessage({ type: "updateBadge" });
    await refreshUi();
    setStatus("Session started. Now select text and click Record to capture it.");
    return;
  }
  
  if (s.sessionStatus === "paused") {
    await setState({ sessionStatus: "running" });
    await chrome.runtime.sendMessage({ type: "updateBadge" });
    await refreshUi();
    setStatus("Session resumed. Now select text and click Record to capture it.");
    return;
  }
  
  if (s.sessionStatus !== "running") {
    throw new Error("Session not running");
  }

  const tab = await getActiveTab();
  
  // Check if we can inject scripts (some pages like chrome:// or extensions block it)
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => { return true; }
    });
  } catch (e) {
    throw new Error(`Cannot access this page. Try selecting text on a regular webpage (not chrome:// or extension pages).`);
  }
  
  // Use the same robust selection capture logic as content script
  let result;
  try {
    const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      // Copy of getSelectionPayload logic from content.js
      function getXPath(element) {
        if (!element) return null;
        if (element.id) return `//*[@id="${element.id}"]`;
        const parts = [];
        let current = element;
        let depth = 0;
        const maxDepth = 15;
        while (current && current.nodeType === Node.ELEMENT_NODE && depth < maxDepth) {
          if (current.id) {
            parts.unshift(`*[@id="${current.id}"]`);
            break;
          }
          const testId = current.getAttribute('data-testid');
          if (testId) {
            parts.unshift(`*[@data-testid="${testId}"]`);
            break;
          }
          let index = 1;
          let sibling = current.previousSibling;
          while (sibling) {
            if (sibling.nodeType === Node.ELEMENT_NODE && sibling.nodeName === current.nodeName) {
              index++;
            }
            sibling = sibling.previousSibling;
          }
          const tagName = current.nodeName.toLowerCase();
          const part = index > 1 ? `${tagName}[${index}]` : tagName;
          parts.unshift(part);
          current = current.parentNode;
          depth++;
          if (current && (current.tagName === 'BODY' || current.tagName === 'HTML')) break;
        }
        return parts.length ? '//' + parts.join('/') : null;
      }
      
      function getCssSelector(element) {
        if (!element) return null;
        if (element.id) return `#${CSS.escape(element.id)}`;
        const parts = [];
        let current = element;
        let depth = 0;
        const maxDepth = 8;
        while (current && current.nodeType === Node.ELEMENT_NODE && depth < maxDepth) {
          let selector = current.nodeName.toLowerCase();
          if (current.id) {
            parts.unshift(`#${CSS.escape(current.id)}`);
            break;
          }
          const testId = current.getAttribute('data-testid');
          if (testId) {
            parts.unshift(`${selector}[data-testid="${CSS.escape(testId)}"]`);
            break;
          }
          if (current.className && typeof current.className === 'string') {
            const classes = current.className.trim().split(/\s+/)
              .filter(c => c && !/^(js-|is-|has-|active|selected|hover|focus)/.test(c))
              .slice(0, 2);
            if (classes.length) {
              selector += '.' + classes.map(c => CSS.escape(c)).join('.');
            }
          }
          if (current.parentNode) {
            const siblings = Array.from(current.parentNode.children);
            const index = siblings.indexOf(current);
            if (index > 0 && siblings.length > 1) {
              selector += `:nth-child(${index + 1})`;
            }
          }
          parts.unshift(selector);
          current = current.parentNode;
          depth++;
          if (current && current.tagName === 'BODY') break;
        }
        return parts.join(' > ');
      }
      
      function getTextContext(element, selectedText) {
        if (!element) return null;
        try {
          const fullText = element.textContent || "";
          const index = fullText.indexOf(selectedText);
          if (index === -1) return null;
          const before = fullText.substring(Math.max(0, index - 50), index).trim();
          const after = fullText.substring(index + selectedText.length, index + selectedText.length + 50).trim();
          return { before, after };
        } catch (e) {
          return null;
        }
      }
      
      let sel = window.getSelection();
      let selected_text = sel ? String(sel.toString() || "").trim() : "";
      
      // For PDFs: try to get selection from embed element or use copy command
      if (!selected_text) {
        // Check if this is a PDF
        const isPdf = location.href.toLowerCase().endsWith('.pdf') || 
                     document.contentType === 'application/pdf' ||
                     document.querySelector('embed[type="application/pdf"]');
        
        if (isPdf) {
          // Try to get selection via execCommand (works in some PDF viewers)
          try {
            // Create a temporary textarea to receive copied text
            const textarea = document.createElement('textarea');
            textarea.style.cssText = 'position:fixed;left:-9999px;top:-9999px;';
            document.body.appendChild(textarea);
            textarea.focus();
            
            // Try to copy selected text
            if (document.execCommand('copy')) {
              // Read from clipboard via paste (may not work due to permissions)
              // This is a fallback attempt
            }
            textarea.remove();
          } catch (e) {}
          
          // Still try getSelection as some PDF viewers expose it
          sel = window.getSelection();
          selected_text = sel ? String(sel.toString() || "").trim() : "";
        }
      }
      
      if (!selected_text) return null;
      
      // Find best element containing selection
      let node = null;
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        const commonAncestor = range.commonAncestorContainer;
        node = commonAncestor.nodeType === Node.ELEMENT_NODE 
          ? commonAncestor 
          : commonAncestor.parentElement;
        let current = node;
        while (current && current !== document.body) {
          if (current.id || 
              current.getAttribute('data-testid') || 
              current.getAttribute('data-id') ||
              (current.tagName && ['P', 'DIV', 'SPAN', 'LI', 'TD', 'TH', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'A', 'ARTICLE', 'SECTION'].includes(current.tagName))) {
            node = current;
            break;
          }
          current = current.parentElement;
        }
      }
      
      if (!node) return null;
      
      const element_id = node.id ? node.id : null;
      const element_tag = node.tagName ? node.tagName.toLowerCase() : null;
      const element_class = node.className && typeof node.className === 'string' ? node.className.trim() : null;
      const xpath = getXPath(node);
      const css_selector = getCssSelector(node);
      const text_context = getTextContext(node, selected_text);
      
      // Get element attributes - expanded list for better identification
      const attrs = {};
      if (node) {
        const attrList = [
          'data-testid', 'data-id', 'data-key', 'data-index', 'data-type',
          'aria-label', 'aria-labelledby', 'aria-describedby',
          'role', 'name', 'title', 'alt', 'href', 'src',
          'class', 'id', 'type', 'placeholder', 'value'
        ];
        attrList.forEach(attr => {
          const val = node.getAttribute(attr);
          if (val) attrs[attr] = val;
        });
      }
      
      // Get element's position for replay on long/dynamic pages
      let element_rect = null;
      let element_in_viewport = false;
      try {
        const rect = node.getBoundingClientRect();
        element_rect = {
          top: Math.round(rect.top),
          left: Math.round(rect.left),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          absolute_top: Math.round(rect.top + window.scrollY),
          absolute_left: Math.round(rect.left + window.scrollX)
        };
        element_in_viewport = (
          rect.top >= 0 &&
          rect.left >= 0 &&
          rect.bottom <= window.innerHeight &&
          rect.right <= window.innerWidth
        );
      } catch (e) {}
      
      // PDF-specific: try to detect page number
      let pdf_page = null;
      let is_pdf = false;
      try {
        const isPdfUrl = location.href.toLowerCase().endsWith('.pdf') || 
                        location.href.includes('/pdf/') ||
                        document.contentType === 'application/pdf';
        const hasPdfViewer = document.querySelector('embed[type="application/pdf"]') ||
                            document.querySelector('embed[name="plugin"]');
        
        is_pdf = isPdfUrl || hasPdfViewer;
        
        if (is_pdf) {
          // Try to get page from URL hash
          const hashMatch = location.hash.match(/page=(\d+)/i);
          if (hashMatch) {
            pdf_page = parseInt(hashMatch[1], 10);
          }
          
          // Try to detect current page from Chrome's PDF viewer toolbar
          if (!pdf_page) {
            const pageInput = document.querySelector('input[type="text"][aria-label*="Page"]') ||
                             document.querySelector('#page-selector input') ||
                             document.querySelector('input.toolbarField');
            if (pageInput && pageInput.value) {
              const pageNum = parseInt(pageInput.value, 10);
              if (!isNaN(pageNum)) pdf_page = pageNum;
            }
          }
        }
      } catch (e) {}
      
      return {
        url: location.href,
        selected_text,
        element_id,
        element_tag,
        element_class,
        element_selector: {
          xpath,
          css: css_selector,
          attributes: Object.keys(attrs).length ? attrs : null,
          text_context
        },
        element_rect,
        page_state: {
          scroll_x: window.scrollX || 0,
          scroll_y: window.scrollY || 0,
          viewport_width: window.innerWidth || 0,
          viewport_height: window.innerHeight || 0,
          document_height: Math.max(
            document.body?.scrollHeight || 0,
            document.documentElement?.scrollHeight || 0
          ),
          document_width: Math.max(
            document.body?.scrollWidth || 0,
            document.documentElement?.scrollWidth || 0
          )
        },
        element_in_viewport,
        is_pdf,
        pdf_page,
        timestamp_iso: new Date().toISOString(),
        title: document.title || null
      };
    }
    });
    
    if (!results || !results.length || !results[0].result) {
      // Check if this might be a PDF
      const tab = await getActiveTab();
      const isPdf = tab.url && (tab.url.toLowerCase().endsWith('.pdf') || tab.url.includes('/pdf/'));
      if (isPdf) {
        throw new Error("Could not capture PDF selection. Try: 1) Select text in the PDF, 2) Copy it (Cmd/Ctrl+C), 3) Use manual entry below.");
      }
      throw new Error("Could not capture selection. Make sure you have selected some text on the page.");
    }
    
    result = results[0].result;
    
    if (!result) {
      throw new Error("No text selected. Please select some text on the page first, then click Record.");
    }
    
    if (!result.selected_text || !result.selected_text.trim()) {
      // Check if this might be a PDF
      const tab = await getActiveTab();
      const isPdf = tab.url && (tab.url.toLowerCase().endsWith('.pdf') || tab.url.includes('/pdf/'));
      if (isPdf) {
        throw new Error("PDF selection not detected. Chrome's PDF viewer has limited selection access. Try copying the text manually.");
      }
      throw new Error("No selected text. Please select some text on the page first.");
    }
  } catch (e) {
    // Re-throw user-friendly errors as-is
    if (e.message.includes("Cannot access") || e.message.includes("No text selected") || e.message.includes("Could not capture") || e.message.includes("No selected text")) {
      throw e;
    }
    // Wrap other errors with context
    throw new Error(`Failed to capture selection: ${e.message}. Make sure you're on a regular webpage and have selected some text.`);
  }

  const baseUrl = s.serverBaseUrl;
  
  // Check server health first
  try {
    await apiHealth(baseUrl);
  } catch (e) {
    throw new Error(`❌ Server not reachable at ${baseUrl}. Error: ${e.message}. Make sure the server is running.`);
  }

  // Check for duplicates before sending
  let isDuplicate = false;
  try {
    const existingR = await fetch(`${baseUrl}/sessions/${encodeURIComponent(s.currentSessionId)}/activities`);
    if (existingR.ok) {
      const existingData = await existingR.json();
      const existingActivities = Array.isArray(existingData.activities) ? existingData.activities : [];
      
      // Check if this exact activity already exists
      isDuplicate = existingActivities.some(act => {
        return act.url === result.url &&
               act.selected_text === result.selected_text &&
               act.page_state?.scroll_x === result.page_state?.scroll_x &&
               act.page_state?.scroll_y === result.page_state?.scroll_y;
      });
    }
  } catch (e) {
    // If we can't check for duplicates, proceed anyway (don't block recording)
    console.debug("Could not check for duplicates:", e);
  }

  if (isDuplicate) {
    setStatus(`⚠️ Activity already exists (duplicate). Skipping.`, "info");
    return;
  }

  // Send activity to server
  let r;
  let errorText = "";
  try {
    r = await fetch(`${baseUrl}/sessions/${encodeURIComponent(s.currentSessionId)}/activities`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(result)
    });
    
    if (!r.ok) {
      errorText = await r.text();
    }
  } catch (e) {
    // Network error (CORS, connection refused, etc.)
    throw new Error(`❌ Network error: ${e.message}. Check:\n1. Server is running at ${baseUrl}\n2. CORS is enabled\n3. No firewall blocking`);
  }
  
  if (!r.ok) {
    // Server returned error status
    const statusText = r.statusText || "Unknown error";
    throw new Error(`❌ Server error (${r.status} ${statusText}): ${errorText || "No details"}\nSession: ${s.currentSessionId}\nURL: ${baseUrl}`);
  }
  
  // Success - refresh sessions list
  try {
    await loadSessionsList();
    const preview = result.selected_text.substring(0, 50) + (result.selected_text.length > 50 ? "..." : "");
    setStatus(`✅ Recorded activity to ${s.currentSessionId}.\n"${preview}"`, "success");
  } catch (e) {
    // Activity was saved but couldn't refresh list - not critical
    setStatus(`✅ Activity recorded, but couldn't refresh session list: ${e.message}`, "success");
  }
}

async function loadActivities() {
  const s = await getState();
  if (!s.currentSessionId) throw new Error("No session id");
  const baseUrl = s.serverBaseUrl;
  
  try {
    await apiHealth(baseUrl);
  } catch (e) {
    throw new Error(`❌ Server not reachable: ${e.message}`);
  }

  let r;
  try {
    r = await fetch(`${baseUrl}/sessions/${encodeURIComponent(s.currentSessionId)}/activities`);
  } catch (e) {
    throw new Error(`❌ Network error fetching activities: ${e.message}`);
  }
  
  if (!r.ok) {
    const errorText = await r.text();
    throw new Error(`❌ GET activities failed (${r.status}): ${errorText || r.statusText}`);
  }
  
  let j;
  try {
    j = await r.json();
  } catch (e) {
    throw new Error(`❌ Invalid JSON response: ${e.message}`);
  }
  
  const activities = Array.isArray(j.activities) ? j.activities : [];
  
  // Restore saved index for this session, or start at -1
  const savedIndex = s.replayIndexes[s.currentSessionId];
  const index = typeof savedIndex === "number" ? savedIndex : -1;
  // Clamp index to valid range
  const clampedIndex = activities.length === 0 ? -1 : Math.min(index, activities.length - 1);
  
  if (activities.length === 0) {
    setStatus(`⚠️ No activities found for session: ${s.currentSessionId}`, "info");
  } else {
    const pos = clampedIndex < 0 ? "start" : `step ${clampedIndex + 1}`;
    setStatus(`✅ Loaded ${activities.length} activities (at ${pos}).`, "success");
  }
  
  // Save index per session
  const updatedIndexes = { ...s.replayIndexes, [s.currentSessionId]: clampedIndex };
  await setState({ replayActivities: activities, replayIndex: clampedIndex, replayIndexes: updatedIndexes });
  await refreshUi();
  
  // Log for debugging
  console.log("Loaded activities:", activities.length, activities.map(a => ({ url: a.url, text: a.selected_text?.substring(0, 30) })));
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
  const tabs = await chrome.tabs.query({ currentWindow: true });
  const baseTargetUrl = targetUrl.split('#')[0];
  const existing = tabs.find((t) => {
    if (!t.url) return false;
    const baseTabUrl = t.url.split('#')[0];
    return baseTabUrl === baseTargetUrl;
  });
  
  if (existing) {
    // Update URL to navigate to correct page (for PDFs with page fragment)
    await chrome.tabs.update(existing.id, { url: targetUrl });
    return existing;
  }
  
  const created = await chrome.tabs.create({ url: targetUrl, active: true });
  return created;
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

// Wait for page to be ready for interaction
async function waitForPageReady(tabId, url, timeoutMs = 20000) {
  const start = Date.now();
  
  // First, wait for basic page load
  while (Date.now() - start < timeoutMs) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === "complete") {
        break;
      }
    } catch (e) {
      // Tab might not exist yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  
  // Add extra wait time for JS-heavy sites
  const jsHeavySites = ['twitter.com', 'x.com', 'facebook.com', 'instagram.com', 'linkedin.com', 'reddit.com'];
  const isJsHeavy = jsHeavySites.some(site => url.includes(site));
  
  if (isJsHeavy) {
    await new Promise((r) => setTimeout(r, 1500));
  } else {
    await new Promise((r) => setTimeout(r, 300));
  }
  
  return true;
}

async function replayNext() {
  const s = await getState();
  // If index is -1 (not started), go to 0. Otherwise go to next.
  const idx = s.replayIndex < 0 ? 0 : s.replayIndex + 1;
  if (idx >= s.replayActivities.length) return;
  const act = s.replayActivities[idx];
  if (!act || !act.url) throw new Error("Bad activity");

  // Pass PDF page number if available
  const pdfPage = act.pdf_page || null;
  const tab = await findOrCreateTabWithUrl(act.url, pdfPage);
  await chrome.tabs.update(tab.id, { active: true });
  
  // Wait for page to be ready
  const isPdf = act.is_pdf || act.url.toLowerCase().endsWith('.pdf');
  if (isPdf) {
    await waitForTabComplete(tab.id);
    await new Promise((r) => setTimeout(r, 1000));
  } else {
    await waitForPageReady(tab.id, act.url);
  }

  const scrollX = act.page_state?.scroll_x ?? 0;
  const scrollY = act.page_state?.scroll_y ?? 0;
  const elementSelector = act.element_selector || {};
  const selectedText = act.selected_text || "";

  // Exponential backoff retry strategy
  let result = null;
  let attempts = 0;
  const maxAttempts = 4;
  
  while (attempts < maxAttempts && !result?.found) {
    if (attempts > 0) {
      // Exponential backoff: 500, 1000, 2000ms
      const delay = 500 * Math.pow(2, attempts - 1);
      await new Promise((r) => setTimeout(r, delay));
    }
    attempts++;
    
    const [{ result: attemptResult }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (x, y, selectedText, selector, elementId, elementRect) => {
        // Show toast notification helper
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
        
        // Validate element contains the selected text
        function validateElement(el, text) {
          if (!el || !text) return false;
          const elementText = (el.textContent || "").trim();
          const normalizedText = text.trim();
          // Check if element or its children contain the text
          return elementText.includes(normalizedText) || 
                 Array.from(el.querySelectorAll('*')).some(child => 
                   (child.textContent || "").includes(normalizedText)
                 );
        }
        
        // Strategy for long pages: scroll to absolute position first
        if (elementRect && elementRect.absolute_top) {
          const targetY = Math.max(0, elementRect.absolute_top - (window.innerHeight / 2));
          window.scrollTo(0, targetY);
        } else {
          window.scrollTo(x, y);
        }
        
        let element = null;
        let method = null;
        
        // Helper: check if element is near expected position
        function isNearExpectedPosition(el, tolerance = 200) {
          if (!elementRect || !elementRect.absolute_top) return true;
          const rect = el.getBoundingClientRect();
          const absTop = rect.top + window.scrollY;
          return Math.abs(absTop - elementRect.absolute_top) < tolerance;
        }
        
        // Helper: find smallest element containing text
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
        
        // PRIORITY ORDER (optimized):
        
        // 1. ID lookup - O(1), most reliable
        if (elementId) {
          element = document.getElementById(elementId);
          if (element && validateElement(element, selectedText) && isNearExpectedPosition(element)) {
            method = 'id';
          } else {
            element = null;
          }
        }
        
        // 2. data-testid - stable across deploys
        if (!element && selector.attributes?.['data-testid']) {
          try {
            const candidates = document.querySelectorAll(`[data-testid="${selector.attributes['data-testid']}"]`);
            element = findSmallestContaining(candidates, selectedText);
            if (element) method = 'data-testid';
          } catch (e) {}
        }
        
        // 3. Text + position search (EARLY) - most reliable for content
        if (!element && selectedText && selectedText.trim().length >= 10) {
          const searchText = selectedText.trim();
          const viewportTop = window.scrollY;
          const viewportBottom = viewportTop + window.innerHeight * 2;
          
          const allElements = document.querySelectorAll('p, div, span, li, td, th, h1, h2, h3, h4, h5, h6, a, article, section, blockquote, pre, code');
          const nearbyElements = [];
          
          for (const el of allElements) {
            const rect = el.getBoundingClientRect();
            const absTop = rect.top + window.scrollY;
            if (absTop >= viewportTop - 500 && absTop <= viewportBottom + 500) {
              const text = (el.textContent || "").trim();
              if (text.includes(searchText)) {
                nearbyElements.push(el);
              }
            }
          }
          
          element = findSmallestContaining(nearbyElements, searchText);
          if (element) method = 'text-position';
        }
        
        // 4. XPath with ID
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
        
        // 5. data-id, data-key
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
        
        // 6. aria-label
        if (!element && selector.attributes?.['aria-label']) {
          try {
            const candidates = document.querySelectorAll(`[aria-label="${selector.attributes['aria-label']}"]`);
            element = findSmallestContaining(candidates, selectedText);
            if (element) method = 'aria-label';
          } catch (e) {}
        }
        
        // 7. Full XPath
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
        
        // 8. CSS selector
        if (!element && selector.css) {
          try {
            const el = document.querySelector(selector.css);
            if (el && validateElement(el, selectedText) && isNearExpectedPosition(el)) {
              element = el;
              method = 'css';
            }
          } catch (e) {}
        }
        
        // 9. Text context matching
        if (!element && selectedText && selector.text_context) {
          const allElements = document.querySelectorAll('p, div, span, li, td, th, h1, h2, h3, h4, h5, h6, a, article, section, blockquote, pre, code');
          const candidates = [];
          
          for (const el of allElements) {
            const text = (el.textContent || "").trim();
            if (!text.includes(selectedText.trim())) continue;
            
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
        
        // 10. Broad text search (last resort)
        if (!element && selectedText && selectedText.trim().length >= 15) {
          const searchText = selectedText.trim();
          const allElements = document.querySelectorAll('*');
          let bestMatch = null;
          let bestSize = Infinity;
          
          for (const el of allElements) {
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
        
        if (!element) {
          return { 
            found: false, 
            error: `Element not found. The page may have changed.\nSelected text: "${selectedText}"`
          };
        }
        
        // Function to find and highlight exact text within element
        function highlightTextInElement(el, searchText, durationMs) {
          if (!searchText || searchText.trim().length < 3) return false;
          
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
                const highlightBg = isDark ? 'rgba(0, 255, 255, 0.3)' : 'rgba(255, 255, 0, 0.4)';
                
                Object.assign(mark.style, {
                  backgroundColor: highlightBg,
                  borderRadius: '2px',
                  padding: '1px 0',
                  boxDecorationBreak: 'clone',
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
                
                return true;
              } catch (e) {
                console.debug('Could not wrap text:', e);
              }
            }
          }
          
          // Fallback: try partial match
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
                
                // Detect if background is dark or light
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
                
                return true;
              } catch (e) {
                console.debug('Could not wrap partial text:', e);
              }
            }
          }
          
          return false;
        }
        
        // Try to highlight the exact selected text first
        const textHighlighted = highlightTextInElement(element, selectedText, 30000);
        
        if (!textHighlighted) {
          // Fallback: highlight the whole element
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
          
          setTimeout(() => {
            element.style.transition = 'background-color 0.5s';
            element.style.backgroundColor = originalBg;
            setTimeout(() => {
              element.style.transition = originalTransition;
            }, 500);
          }, 30000);
        }
        
        showToast(`✓ Found via ${method}: "${selectedText.substring(0, 50)}${selectedText.length > 50 ? '...' : ''}"`, false);
        
        return { 
          found: true, 
          method,
          text: selectedText,
          textHighlighted
        };
      },
      args: [scrollX, scrollY, selectedText, elementSelector, act.element_id || null, act.element_rect || null]
    });
    
    result = attemptResult;
    if (result?.found) break;
  }

  // Save index both globally and per-session
  const updatedIndexes = { ...s.replayIndexes, [s.currentSessionId]: idx };
  await setState({ replayIndex: idx, replayIndexes: updatedIndexes });
  await refreshUi();
  
  if (result && !result.found) {
    const errorMsg = result.error || 'Element not found';
    setStatus(`⚠️ Activity ${idx + 1}/${s.replayActivities.length}: ${errorMsg}`);
  } else if (result && result.found) {
    setStatus(`✓ Replayed ${idx + 1}/${s.replayActivities.length} (found via ${result.method}): "${result.text.substring(0, 60)}${result.text.length > 60 ? '...' : ''}"`);
  } else {
    setStatus(`Replayed ${idx + 1}/${s.replayActivities.length} (scroll only)`);
  }
}

async function init() {
  const s = await getState();
  await setState({ serverBaseUrl: s.serverBaseUrl });
  
  // Update badge on popup open to ensure consistency
  await chrome.runtime.sendMessage({ type: "updateBadge" });
  
  // Load sessions list automatically
  await loadSessionsList();
  
  // Listen for storage changes to keep UI in sync
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local") {
      // Refresh UI when state changes (from other windows/components)
      refreshUi();
      
      // Reload sessions list if session-related data changed
      if (changes.currentSessionId || changes.serverBaseUrl) {
        loadSessionsList();
      }
    }
  });

  $("serverBaseUrl").addEventListener("change", async (e) => {
    await setState({ serverBaseUrl: e.target.value.trim() || DEFAULT_BASE_URL });
    await loadSessionsList();
  });

  $("refreshSessionsBtn").addEventListener("click", async () => {
    try {
      await loadSessionsList();
      setStatus("Sessions refreshed.");
    } catch (e) {
      setStatus(String(e));
    }
  });

  // Delete session functionality
  let sessionToDelete = null;
  
  function updateDeleteButton() {
    const list = $("sessionsList");
    const selected = list.value;
    $("deleteSessionBtn").disabled = !selected;
  }
  
  function showDeleteModal(sessionId) {
    sessionToDelete = sessionId;
    $("deleteSessionName").textContent = sessionId;
    $("deleteModal").classList.add("visible");
  }
  
  function hideDeleteModal() {
    sessionToDelete = null;
    $("deleteModal").classList.remove("visible");
  }
  
  async function deleteSession(sessionId) {
    const s = await getState();
    const baseUrl = s.serverBaseUrl;
    
    try {
      await apiHealth(baseUrl);
    } catch (e) {
      throw new Error(`Server not available: ${e.message}`);
    }
    
    const r = await fetch(`${baseUrl}/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE"
    });
    
    if (!r.ok) {
      const text = await r.text();
      throw new Error(`Delete failed (${r.status}): ${text}`);
    }
    
    return await r.json();
  }
  
  $("deleteSessionBtn").addEventListener("click", () => {
    const list = $("sessionsList");
    const selected = list.value;
    if (selected) {
      // Remove "(new)" suffix if present
      const cleanId = selected.replace(/\s*\(new\)$/, "");
      showDeleteModal(cleanId);
    }
  });
  
  $("cancelDeleteBtn").addEventListener("click", () => {
    hideDeleteModal();
  });
  
  $("confirmDeleteBtn").addEventListener("click", async () => {
    if (!sessionToDelete) return;
    
    const sessionId = sessionToDelete;
    hideDeleteModal();
    
    try {
      setStatus(`Deleting session "${sessionId}"...`);
      await deleteSession(sessionId);
      
      // If we deleted the current session, clear it
      const s = await getState();
      if (s.currentSessionId === sessionId) {
        await setState({ 
          currentSessionId: "", 
          sessionStatus: "stopped",
          replayActivities: [],
          replayIndex: -1
        });
        $("sessionId").value = "";
      }
      
      await loadSessionsList();
      setStatus(`✅ Session "${sessionId}" deleted.`, "success");
    } catch (e) {
      setStatus(`❌ Delete failed: ${e.message}`, "error");
    }
  });
  
  // Close modal on overlay click
  $("deleteModal").addEventListener("click", (e) => {
    if (e.target === $("deleteModal")) {
      hideDeleteModal();
    }
  });

  $("sessionsList").addEventListener("change", async (e) => {
    updateDeleteButton();
    const id = e.target.value;
    if (id) {
      try {
        // Remove "(new)" suffix if present
        const cleanId = id.replace(/\s*\(new\)$/, "");
        $("sessionId").value = cleanId;
        await createOrSelectSession(cleanId);
        // Refresh dropdown but preserve selection
        await loadSessionsList();
        setStatus(`Switched to session: ${cleanId}`);
      } catch (e) {
        setStatus(`Error switching session: ${e.message}`);
        // Reload list on error
        await loadSessionsList();
      }
    }
  });

  $("newSessionBtn").addEventListener("click", async () => {
    try {
      const id = $("sessionId").value.trim() || randomSessionId();
      if (!id) {
        setStatus("Please enter a session name.");
        return;
      }
      $("sessionId").value = id;
      await createOrSelectSession(id);
      await loadSessionsList(); // This will add the new session to dropdown
    } catch (e) {
      setStatus(`Error creating session: ${e.message}`, "error");
      console.error("New session error:", e);
    }
  });

  $("pauseBtn").addEventListener("click", async () => {
    try {
      await pauseSession();
    } catch (e) {
      setStatus(String(e));
    }
  });
  $("resumeBtn").addEventListener("click", async () => {
    try {
      await resumeSession();
    } catch (e) {
      setStatus(String(e));
    }
  });
  $("stopBtn").addEventListener("click", async () => {
    try {
      await stopSession();
    } catch (e) {
      setStatus(String(e));
    }
  });

  $("recordBtn").addEventListener("click", async () => {
    try {
      setStatus("Recording...");
      await recordSelection();
    } catch (e) {
      // Show detailed error message
      const errorMsg = e.message || String(e);
      setStatus(`❌ Error: ${errorMsg}`, "error");
      console.error("Record selection error:", e);
    }
  });

  // Manual text entry for PDFs
  $("manualRecordBtn").addEventListener("click", async () => {
    try {
      const s = await getState();
      if (!s.currentSessionId) {
        setStatus("Please create or select a session first.", "error");
        return;
      }
      
      const manualText = $("manualText").value.trim();
      if (!manualText) {
        setStatus("Please enter some text to record.", "error");
        return;
      }
      
      // Ensure session is running
      if (s.sessionStatus !== "running") {
        await setState({ sessionStatus: "running" });
        await chrome.runtime.sendMessage({ type: "updateBadge" });
      }
      
      // Get current tab info
      const tab = await getActiveTab();

      // Attach imported-PDF mapping if available
      let pdfImport = null;
      try {
        pdfImport = s.pdfImports && tab.url ? s.pdfImports[tab.url] : null;
      } catch (e) {}
      
      // Create activity payload
      const payload = {
        url: tab.url,
        selected_text: manualText,
        element_id: null,
        element_tag: null,
        element_class: null,
        element_selector: null,
        element_rect: null,
        page_state: {
          scroll_x: 0,
          scroll_y: 0,
          viewport_width: 0,
          viewport_height: 0,
          document_height: 0,
          document_width: 0
        },
        element_in_viewport: false,
        is_pdf: tab.url.toLowerCase().endsWith('.pdf') || tab.url.includes('/pdf/'),
        pdf_page: null,
        pdf_import_id: pdfImport ? pdfImport.pdf_id : null,
        timestamp_iso: new Date().toISOString(),
        title: tab.title || null
      };
      
      // Try to get PDF page from URL hash
      try {
        const hashMatch = tab.url.match(/#page=(\d+)/i);
        if (hashMatch) {
          payload.pdf_page = parseInt(hashMatch[1], 10);
        }
      } catch (e) {}
      
      // Post to server
      const baseUrl = s.serverBaseUrl;
      await apiHealth(baseUrl);
      
      const r = await fetch(`${baseUrl}/sessions/${encodeURIComponent(s.currentSessionId)}/activities`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      
      if (!r.ok) {
        const text = await r.text();
        throw new Error(`Server error (${r.status}): ${text}`);
      }
      
      // Clear the textarea
      $("manualText").value = "";
      
      setStatus(`✅ Added to session: "${manualText.substring(0, 30)}${manualText.length > 30 ? '...' : ''}"`, "success");
      await refreshUi();
    } catch (e) {
      setStatus(`❌ Error: ${e.message}`, "error");
    }
  });

  // Import current PDF to server (enables robust replay/highlighting via PDF.js)
  async function refreshImportPdfButton() {
    const btn = $("importPdfBtn");
    const status = $("importPdfStatus");
    if (!btn || !status) return;
    status.textContent = "";
    try {
      const tab = await getActiveTab();
      const url = tab?.url || "";
      const isPdf = !!url && (url.toLowerCase().endsWith(".pdf") || url.includes("/pdf/") || url.startsWith("file://"));
      btn.disabled = !isPdf;
      if (!isPdf) status.textContent = "Open a PDF tab to import.";
    } catch (e) {
      btn.disabled = true;
    }
  }

  $("importPdfBtn").addEventListener("click", async () => {
    const status = $("importPdfStatus");
    try {
      const s = await getState();
      const tab = await getActiveTab();
      if (!tab?.url) throw new Error("No active tab");
      status.textContent = "Importing...";
      const resp = await chrome.runtime.sendMessage({
        type: "importPdfToServer",
        url: tab.url,
        serverBaseUrl: s.serverBaseUrl
      });
      if (resp?.error) throw new Error(resp.error);
      if (!resp?.success) throw new Error("Import failed");
      status.textContent = `Imported: ${resp.pdf_id}`;
    } catch (e) {
      status.textContent = `Import failed. Open /pdf-viewer to upload manually.`;
      console.debug("Import PDF error:", e);
    } finally {
      // Reload state so manual-record can attach pdf_import_id
      await refreshUi();
    }
  });

  await refreshImportPdfButton();

  $("loadActivitiesBtn").addEventListener("click", async () => {
    try {
      setStatus("Loading activities...");
      await loadActivities();
      // Open floating replay window and go to current step
      await openReplayWindow(true); // true = show current step highlights
    } catch (e) {
      const errorMsg = e.message || String(e);
      setStatus(`❌ Error: ${errorMsg}`, "error");
      console.error("Load activities error:", e);
    }
  });

  $("prevBtn").addEventListener("click", async () => {
    try {
      // Inject floating widget and go to prev
      await openReplayWindow();
      chrome.runtime.sendMessage({ type: "floatingReplayPrev" }).catch(() => {});
    } catch (e) {
      setStatus(`Error: ${e.message}`, "error");
    }
  });

  $("nextBtn").addEventListener("click", async () => {
    try {
      // Inject floating widget and go to next
      await openReplayWindow();
      chrome.runtime.sendMessage({ type: "floatingReplayNext" }).catch(() => {});
    } catch (e) {
      setStatus(`Error: ${e.message}`, "error");
    }
  });

  $("gotoBtn").addEventListener("click", async () => {
    const input = $("gotoInput");
    const stepNumber = parseInt(input.value, 10);
    if (isNaN(stepNumber) || stepNumber < 1) {
      setStatus("Enter a valid step number", "error");
      return;
    }
    try {
      // Inject floating widget and go to specific step
      await openReplayWindow();
      chrome.runtime.sendMessage({ type: "floatingReplayGoTo", step: stepNumber }).catch(() => {});
      input.value = ""; // Clear input after sending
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
  
  async function openReplayWindow(showCurrentStep = false) {
    // Inject floating replay widget into the active tab instead of opening a window
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) {
      setStatus("No active tab found", "error");
      return;
    }
    
    const s = await getState();
    const sessionId = s.currentSessionId || "";
    const activities = s.replayActivities || [];
    let index = s.replayIndex;
    
    // If showCurrentStep and index is -1, start at 0 (first step)
    if (showCurrentStep && index < 0 && activities.length > 0) {
      index = 0;
      // Save the new index
      const updatedIndexes = { ...s.replayIndexes, [sessionId]: index };
      await setState({ replayIndex: index, replayIndexes: updatedIndexes });
    }
    
    // Check if we can inject into this tab
    const url = tab.url || "";
    const isRestricted = url.startsWith("chrome://") || url.startsWith("chrome-extension://") || 
        url.startsWith("about:") || url.startsWith("edge://") || !url.startsWith("http");
    
    if (isRestricted) {
      // If we have activities, navigate to the first one's URL
      if (activities.length > 0) {
        const firstActivity = activities[index >= 0 ? index : 0];
        if (firstActivity && firstActivity.url) {
          await chrome.tabs.update(tab.id, { url: firstActivity.url });
          setStatus("Navigating to activity page...", "info");
          // Wait for navigation then inject widget
          await new Promise(r => setTimeout(r, 2000));
        } else {
          setStatus("Navigate to a website first", "error");
          return;
        }
      } else {
        setStatus("Load activities first, then navigate to a website", "error");
        return;
      }
    }
    
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (sessionId, total, currentIndex) => {
        const WIDGET_ID = "bnt-floating-replay-widget";
        
        // Remove existing widget
        const existing = document.getElementById(WIDGET_ID);
        if (existing) existing.remove();
        
        const widget = document.createElement("div");
        widget.id = WIDGET_ID;
        
        Object.assign(widget.style, {
          position: "fixed",
          zIndex: 2147483646,
          padding: "0",
          background: "rgba(224, 240, 255, 0.9)",
          backdropFilter: "blur(8px)",
          color: "#1e3a5f",
          borderRadius: "12px",
          boxShadow: "0 4px 20px rgba(0,0,0,0.15)",
          fontFamily: "system-ui, sans-serif",
          fontSize: "13px",
          cursor: "default",
          userSelect: "none",
          transition: "left 0.15s ease-out, top 0.15s ease-out, opacity 0.2s, border 0.2s",
          top: "100px",
          right: "100px",
          border: "1px solid rgba(100, 149, 237, 0.4)"
        });
        
        widget.innerHTML = `
          <div id="bnt-widget-header" style="display:flex;align-items:center;gap:10px;padding:8px 12px;cursor:grab;background:rgba(70,130,200,0.85);border-radius:11px 11px 0 0;border-bottom:1px solid rgba(70,130,200,0.5);">
            <span style="font-weight:600;font-size:12px;color:#fff;">📼 Replay</span>
            <span style="font-size:11px;color:rgba(255,255,255,0.8);max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" id="bnt-widget-session">${sessionId || "-"}</span>
            <button id="bnt-widget-close" style="margin-left:auto;border:none;background:transparent;color:rgba(255,255,255,0.8);font-size:16px;cursor:pointer;padding:0 4px;">×</button>
          </div>
          <div style="display:flex;align-items:center;gap:8px;padding:10px 12px;">
            <button id="bnt-widget-prev" style="padding:6px 10px;border:none;border-radius:6px;background:rgba(70,130,200,0.3);color:#1e3a5f;cursor:pointer;font-size:12px;">⏮</button>
            <span style="min-width:50px;text-align:center;font-weight:500;color:#1e3a5f;" id="bnt-widget-counter">${currentIndex < 0 ? 0 : currentIndex + 1}/${total}</span>
            <button id="bnt-widget-next" style="padding:6px 10px;border:none;border-radius:6px;background:#48bb78;color:#fff;cursor:pointer;font-size:12px;">⏭</button>
          </div>
        `;
        
        document.body.appendChild(widget);
        
        // Following behavior:
        // - Widget always stays 150px away from cursor (when following)
        // - When cursor speeds up after being slow, wait 0.5s before following (so user can catch it)
        // - Mouse enters widget → stops following
        // - Mouse leaves widget → starts following again
        let isFollowing = true;
        let lastMouseX = window.innerWidth / 2;
        let lastMouseY = window.innerHeight / 2;
        let speedUpTime = 0;  // When cursor started moving fast
        let wasSlowOrStopped = true;
        const followDistance = 150;
        const speedThreshold = 5;
        const followDelay = 500;  // Wait 0.5s after speeding up before following
        
        function updateWidgetState() {
          if (isFollowing) {
            widget.style.opacity = "0.9";
            widget.style.border = "1px solid rgba(100, 149, 237, 0.4)";
          } else {
            widget.style.opacity = "1";
            widget.style.border = "1px solid rgba(72, 187, 120, 0.6)";
          }
        }
        
        function positionWidget(mx, my) {
          // Position widget 150px away from cursor (to the right and slightly up)
          let x = mx + followDistance;
          let y = my - 50;
          
          // If would go off right edge, put it on the left
          if (x + widget.offsetWidth + 20 > window.innerWidth) {
            x = mx - followDistance - widget.offsetWidth;
          }
          
          // Clamp to viewport
          x = Math.max(20, Math.min(x, window.innerWidth - widget.offsetWidth - 20));
          y = Math.max(20, Math.min(y, window.innerHeight - widget.offsetHeight - 20));
          
          widget.style.left = x + "px";
          widget.style.top = y + "px";
          widget.style.right = "auto";
        }
        
        function onMouseMove(e) {
          const dx = e.clientX - lastMouseX;
          const dy = e.clientY - lastMouseY;
          const speed = Math.sqrt(dx * dx + dy * dy);
          const now = Date.now();
          
          lastMouseX = e.clientX;
          lastMouseY = e.clientY;
          
          if (!isFollowing) return;  // Stopped on widget, don't move
          
          const isMovingFast = speed > speedThreshold;
          
          if (isMovingFast && wasSlowOrStopped) {
            // Just started moving fast - record time, wait before following
            speedUpTime = now;
            wasSlowOrStopped = false;
          } else if (!isMovingFast) {
            wasSlowOrStopped = true;
            speedUpTime = 0;
          }
          
          // Only follow if: moving fast AND 0.5s has passed since speeding up
          // OR if was already following (continuous fast movement)
          if (isMovingFast && (speedUpTime === 0 || now - speedUpTime > followDelay)) {
            positionWidget(e.clientX, e.clientY);
          } else if (!isMovingFast) {
            // Slow/stopped - still follow to maintain distance
            positionWidget(e.clientX, e.clientY);
          }
        }
        
        // Drag state (declared early for use in mouseleave)
        let dragging = false;
        let dragStartX = 0, dragStartY = 0, startLeft = 0, startTop = 0;
        const header = widget.querySelector("#bnt-widget-header");
        
        // Mouse enters widget → stop following
        widget.addEventListener("mouseenter", () => {
          isFollowing = false;
          updateWidgetState();
        });
        
        // Mouse leaves widget → start following again
        widget.addEventListener("mouseleave", () => {
          if (dragging) return;  // Don't resume if dragging
          isFollowing = true;
          wasSlowOrStopped = true;
          speedUpTime = 0;
          updateWidgetState();
        });
        
        document.addEventListener("mousemove", onMouseMove);
        updateWidgetState();
        
        header.addEventListener("mousedown", (e) => {
          if (e.target.tagName === "BUTTON") return;
          dragging = true;
          dragStartX = e.clientX;
          dragStartY = e.clientY;
          const rect = widget.getBoundingClientRect();
          startLeft = rect.left;
          startTop = rect.top;
          header.style.cursor = "grabbing";
          e.preventDefault();
        });
        
        document.addEventListener("mousemove", (e) => {
          if (!dragging) return;
          const x = Math.max(20, Math.min(startLeft + e.clientX - dragStartX, window.innerWidth - widget.offsetWidth - 20));
          const y = Math.max(20, Math.min(startTop + e.clientY - dragStartY, window.innerHeight - widget.offsetHeight - 20));
          widget.style.left = x + "px";
          widget.style.top = y + "px";
        });
        
        document.addEventListener("mouseup", () => {
          if (dragging) {
            dragging = false;
            header.style.cursor = "grab";
          }
        });
        
        // Initial position
        positionWidget(lastMouseX, lastMouseY);
        
        // Button handlers
        widget.querySelector("#bnt-widget-close").addEventListener("click", () => widget.remove());
        
        widget.querySelector("#bnt-widget-prev").addEventListener("click", () => {
          chrome.runtime.sendMessage({ type: "floatingReplayPrev" });
        });
        
        widget.querySelector("#bnt-widget-next").addEventListener("click", () => {
          chrome.runtime.sendMessage({ type: "floatingReplayNext" });
        });
        
        // Listen for state updates
        chrome.runtime.onMessage.addListener((msg) => {
          if (msg.type === "updateFloatingWidget") {
            const counter = document.getElementById("bnt-widget-counter");
            if (counter) {
              counter.textContent = `${msg.index < 0 ? 0 : msg.index + 1}/${msg.total}`;
            }
          }
        });
      },
      args: [sessionId, activities.length, index]
    });
    
    // If showCurrentStep, trigger replay for the current step to show highlights
    if (showCurrentStep && activities.length > 0 && index >= 0) {
      // Small delay to let widget render
      await new Promise(r => setTimeout(r, 100));
      // Use GoTo to show current step (1-indexed)
      chrome.runtime.sendMessage({ type: "floatingReplayGoTo", step: index + 1 }).catch(() => {});
    }
  }
}

init().catch((e) => setStatus(String(e)));

