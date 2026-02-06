(function () {
  const WIDGET_ID = "browser-note-taker-record-widget";
  const INDICATOR_ID = "browser-note-taker-recording-indicator";
  const NOTE_MODAL_ID = "browser-note-taker-note-modal";
  
  let isRecording = false;
  let lastSelectionKey = null;
  
  // Check if extension context is still valid (not invalidated after reload)
  function isContextValid() {
    try {
      // This will throw if context is invalidated
      return !!(chrome && chrome.runtime && chrome.runtime.id);
    } catch (e) {
      return false;
    }
  }

  function getXPath(element) {
    if (!element) return null;
    
    // Prefer ID-based XPath (most stable)
    if (element.id) {
      return `//*[@id="${element.id}"]`;
    }
    
    // Build path from element up to body/html
    const parts = [];
    let current = element;
    let depth = 0;
    const maxDepth = 15;
    
    while (current && current.nodeType === Node.ELEMENT_NODE && depth < maxDepth) {
      // Prefer unique attributes
      if (current.id) {
        parts.unshift(`*[@id="${current.id}"]`);
        break;
      }
      
      // Use data-testid or other stable attributes if available
      const testId = current.getAttribute('data-testid');
      if (testId) {
        parts.unshift(`*[@data-testid="${testId}"]`);
        break;
      }
      
      // Calculate position among siblings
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
      
      // Stop at body or html
      if (current && (current.tagName === 'BODY' || current.tagName === 'HTML')) {
        break;
      }
    }
    
    return parts.length ? '//' + parts.join('/') : null;
  }
  
  function getCssSelector(element) {
    if (!element) return null;
    
    // Prefer ID selector (most stable)
    if (element.id) {
      return `#${CSS.escape(element.id)}`;
    }
    
    const parts = [];
    let current = element;
    let depth = 0;
    const maxDepth = 8;
    
    while (current && current.nodeType === Node.ELEMENT_NODE && depth < maxDepth) {
      let selector = current.nodeName.toLowerCase();
      
      // Prefer stable attributes
      if (current.id) {
        parts.unshift(`#${CSS.escape(current.id)}`);
        break;
      }
      
      const testId = current.getAttribute('data-testid');
      if (testId) {
        parts.unshift(`${selector}[data-testid="${CSS.escape(testId)}"]`);
        break;
      }
      
      // Add classes if they seem stable (not auto-generated)
      if (current.className && typeof current.className === 'string') {
        const classes = current.className.trim().split(/\s+/)
          .filter(c => c && !/^(js-|is-|has-|active|selected|hover|focus)/.test(c))
          .slice(0, 2);
        if (classes.length) {
          selector += '.' + classes.map(c => CSS.escape(c)).join('.');
        }
      }
      
      // Add nth-child for better specificity if needed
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
      
      // Stop at body
      if (current && current.tagName === 'BODY') {
        break;
      }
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

  function hashStringDjb2(input) {
    // Deterministic, fast, non-crypto hash to create stable IDs.
    let h = 5381;
    const s = String(input || "");
    for (let i = 0; i < s.length; i++) {
      h = ((h << 5) + h) ^ s.charCodeAt(i);
    }
    // Force unsigned 32-bit
    return (h >>> 0).toString(16);
  }

  function getSelectionPayload() {
    // Check if extension context is still valid
    if (!isContextValid()) {
      return null;
    }
    
    let sel, selected_text;
    try {
      sel = window.getSelection();
      selected_text = sel ? String(sel.toString() || "").trim() : "";
    } catch (e) {
      return null;
    }
    if (!selected_text) return null;
    
    // Try to find the best element containing the selection
    let node = null;
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      const commonAncestor = range.commonAncestorContainer;
      
      // Start from the common ancestor and walk up to find a good element
      node = commonAncestor.nodeType === Node.ELEMENT_NODE 
        ? commonAncestor 
        : commonAncestor.parentElement;
      
      // Prefer elements with IDs or stable attributes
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
    
    // Get element attributes that might help identify it - expanded list
    const attrs = {};
    if (node) {
      // Common stable attributes for element identification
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
        // Position relative to document (not viewport)
        absolute_top: Math.round(rect.top + window.scrollY),
        absolute_left: Math.round(rect.left + window.scrollX)
      };
      // Check if element is currently visible in viewport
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
      // Check if this is a PDF (Chrome's PDF viewer or file URL)
      const isPdfUrl = location.href.toLowerCase().endsWith('.pdf') || 
                       location.href.includes('/pdf/') ||
                       document.contentType === 'application/pdf';
      const hasPdfViewer = document.querySelector('embed[type="application/pdf"]') ||
                          document.querySelector('embed[name="plugin"]');
      
      is_pdf = isPdfUrl || hasPdfViewer;
      
      if (is_pdf) {
        // Try to get page from URL hash (e.g., #page=5)
        const hashMatch = location.hash.match(/page=(\d+)/i);
        if (hashMatch) {
          pdf_page = parseInt(hashMatch[1], 10);
        }
        
        // Try to detect current page from Chrome's PDF viewer
        // The viewer shows "Page X of Y" in the toolbar
        if (!pdf_page) {
          const pageInput = document.querySelector('input[type="text"][aria-label*="Page"]') ||
                           document.querySelector('#page-selector input') ||
                           document.querySelector('input.toolbarField');
          if (pageInput && pageInput.value) {
            const pageNum = parseInt(pageInput.value, 10);
            if (!isNaN(pageNum)) pdf_page = pageNum;
          }
        }
        
        // Fallback: try to find page indicator in shadow DOM or visible text
        if (!pdf_page) {
          const pageText = document.body?.innerText?.match(/Page\s+(\d+)\s+of\s+\d+/i);
          if (pageText) {
            pdf_page = parseInt(pageText[1], 10);
          }
        }
      }
    } catch (e) {
      console.debug("PDF detection error:", e);
    }
    
    const activity_id = (() => {
      // A stable key for "same selection on same page".
      // Include structural selectors + approximate position to reduce collisions.
      const keyObj = {
        url: location.href.split("#")[0],
        selected_text,
        xpath,
        css: css_selector,
        attrs,
        abs_top: element_rect?.absolute_top ?? null,
        abs_left: element_rect?.absolute_left ?? null
      };
      return "act_" + hashStringDjb2(JSON.stringify(keyObj));
    })();

    return {
      activity_id,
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
        scroll_x: Math.round(window.scrollX || 0),
        scroll_y: Math.round(window.scrollY || 0),
        viewport_width: Math.round(window.innerWidth || 0),
        viewport_height: Math.round(window.innerHeight || 0),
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

  function hideWidget() {
    const el = document.getElementById(WIDGET_ID);
    if (el) el.remove();
  }

  function hideNoteModal() {
    const el = document.getElementById(NOTE_MODAL_ID);
    if (el) el.remove();
  }

  function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // Show a note modal near the selection (side of the text, not covering it).
  // Payload/range captured at show time.
  function showNoteModal(x, y, payload, savedRange, selectionRect) {
    // If modal is already open, don't recreate it (even if selection changed slightly)
    const existingModal = document.getElementById(NOTE_MODAL_ID);
    if (existingModal) return;
    
    // De-dupe: don't keep re-creating modal for the same selection
    const key = `${payload?.url || ""}::${payload?.selected_text || ""}`;
    lastSelectionKey = key;

    hideNoteModal();

    const selectedPreview = (payload?.selected_text || "").slice(0, 140);

    const modal = document.createElement("div");
    modal.id = NOTE_MODAL_ID;

    // Place beside selection (prefer right side, else left side), clamped to viewport.
    // Account for notes panel on the right side if it exists (during replay)
    const r = selectionRect || { left: x, right: x, top: y, bottom: y, width: 0, height: 0 };
    const gap = 12;
    const modalW = 320;
    const modalH = 220;
    
    // Check if notes panel exists and reserve space for it
    const notesPanel = document.getElementById("bnt-replay-notes-panel");
    const notesPanelWidth = notesPanel ? 280 : 0; // 260px width + 20px margin
    const availableRight = window.innerWidth - notesPanelWidth - 8;
    
    const canFitRight = r.right + gap + modalW <= availableRight;
    const canFitLeft = r.left - gap - modalW >= 8;
    const left = canFitRight
      ? r.right + gap
      : canFitLeft
        ? r.left - gap - modalW
        : clamp(availableRight - modalW - 16, 10, availableRight - modalW);
    const top = clamp(r.top, 8, window.innerHeight - modalH - 8);

    Object.assign(modal.style, {
      position: "fixed",
      left: `${left}px`,
      top: `${top}px`,
      zIndex: 2147483647,
      width: "320px",
      background: "rgba(17, 24, 39, 0.98)",
      color: "#fff",
      border: "1px solid rgba(148, 163, 184, 0.25)",
      borderRadius: "12px",
      boxShadow: "0 10px 30px rgba(0,0,0,0.45)",
      padding: "10px",
      fontFamily: "system-ui, sans-serif"
    });

    modal.innerHTML = `
      <div id="bnt-note-header" style="display:flex;align-items:center;gap:8px;cursor:move;">
        <div style="font-weight:600;font-size:13px;flex:1;">Add note</div>
        <button id="bnt-note-close" style="border:none;background:transparent;color:#cbd5e1;font-size:16px;cursor:pointer;">×</button>
      </div>
      <div style="margin-top:6px;font-size:11px;color:#94a3b8;line-height:1.3;">
        <div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(selectedPreview || "(selection)")} </div>
      </div>
      <textarea id="bnt-note-text" placeholder="Write a note…" style="margin-top:8px;width:100%;height:84px;resize:vertical;border-radius:10px;border:1px solid rgba(148,163,184,0.25);background:rgba(2,6,23,0.65);color:#e2e8f0;padding:8px;font-size:12px;outline:none;"></textarea>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:8px;">
        <button id="bnt-note-skip" style="padding:7px 10px;border-radius:10px;border:1px solid rgba(148,163,184,0.25);background:rgba(148,163,184,0.12);color:#e2e8f0;cursor:pointer;font-size:12px;">Save w/o note</button>
        <button id="bnt-note-save" style="padding:7px 10px;border-radius:10px;border:none;background:#38bdf8;color:#082f49;cursor:pointer;font-size:12px;font-weight:600;">Save</button>
      </div>
    `;

    document.body.appendChild(modal);

    // Drag logic (attach removable listeners to avoid leaks)
    const header = modal.querySelector("#bnt-note-header");
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;
    const onMouseDown = (e) => {
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = modal.getBoundingClientRect();
      startLeft = rect.left;
      startTop = rect.top;
      e.preventDefault();
    };
    const onMouseMove = (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const left = clamp(startLeft + dx, 8, window.innerWidth - 80);
      const top = clamp(startTop + dy, 8, window.innerHeight - 80);
      modal.style.left = `${left}px`;
      modal.style.top = `${top}px`;
    };
    const onMouseUp = () => {
      dragging = false;
    };
    header.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);

    function cleanupDrag() {
      try {
        header.removeEventListener("mousedown", onMouseDown);
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
      } catch (e) {}
    }

    function doSend(noteText) {
      // Check runtime availability
      if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
        showToast("Extension context not available. Try reloading the page.");
        return;
      }

      // Ensure a session is selected and recording is on (auto-start if needed)
      chrome.storage.local.get(["currentSessionId", "sessionStatus"], function (data) {
        if (!isContextValid()) return;
        const currentSessionId = data.currentSessionId || "";
        const sessionStatus = data.sessionStatus || "stopped";

        if (!currentSessionId) {
          showToast("No session selected. Open the extension and pick a session.");
          return;
        }

        if (sessionStatus !== "running") {
          chrome.storage.local.set({ sessionStatus: "running" }, function () {
            chrome.runtime.sendMessage({ type: "updateBadge" }).catch(() => {});
          });
        }

        const fullPayload = { ...payload, note: noteText || "" };

        chrome.runtime.sendMessage({ type: "recordActivity", payload: fullPayload }, function (response) {
          if (chrome.runtime.lastError) {
            const errMsg = chrome.runtime.lastError.message || "";
            showToast(`❌ Error: ${errMsg}`);
            return;
          }
          if (response && response.error) {
            showToast(`❌ ${response.error}`);
            return;
          }
          if (response && response.duplicate) {
            showToast("⚠️ Already recorded (duplicate)");
            return;
          }

          if (savedRange) {
            highlightRange(savedRange, 30000);
          }
          showToast("✅ Added to session!");
          cleanupDrag();
          hideNoteModal();
          hideWidget();
        });
      });
    }

    modal.querySelector("#bnt-note-close").addEventListener("click", () => {
      cleanupDrag();
      hideNoteModal();
    });

    modal.querySelector("#bnt-note-save").addEventListener("click", () => {
      const note = (modal.querySelector("#bnt-note-text").value || "").trim();
      doSend(note);
    });

    modal.querySelector("#bnt-note-skip").addEventListener("click", () => {
      doSend("");
    });

    const ta = modal.querySelector("#bnt-note-text");
    ta.focus();
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cleanupDrag();
        hideNoteModal();
      }
      // Enter to save, Shift+Enter for newline
      if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        modal.querySelector("#bnt-note-save").click();
      }
    });
  }

  function showWidget(x, y) {
    hideWidget();
    const btn = document.createElement("button");
    btn.id = WIDGET_ID;
    btn.textContent = "Add to session";
    btn.type = "button";
    Object.assign(btn.style, {
      position: "fixed",
      left: `${Math.min(x, window.innerWidth - 120)}px`,
      top: `${Math.max(20, y - 44)}px`,
      zIndex: 2147483647,
      padding: "8px 12px",
      fontSize: "13px",
      fontFamily: "system-ui, sans-serif",
      background: "#111",
      color: "#fff",
      border: "none",
      borderRadius: "8px",
      cursor: "pointer",
      boxShadow: "0 2px 12px rgba(0,0,0,0.3)"
    });

    btn.addEventListener("click", function () {
      // Check if extension context is still valid
      if (!isContextValid()) {
        showToast("Extension reloaded. Please refresh the page.");
        hideWidget();
        return;
      }
      
      const payload = getSelectionPayload();
      if (!payload) return;
      
      // Capture the selection range BEFORE hiding widget (selection may be lost after)
      let savedRange = null;
      try {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          savedRange = sel.getRangeAt(0).cloneRange();
        }
      } catch (e) {}
      
      hideWidget();
      
      // Check if chrome.runtime is available (might not be in iframes or restricted contexts)
      if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
        showToast("Extension context not available. Try reloading the page.");
        console.error("chrome.runtime.sendMessage not available");
        return;
      }
      
      try {
        chrome.runtime.sendMessage({ type: "recordActivity", payload }, function (response) {
          // Check for context invalidation in callback
          if (chrome.runtime.lastError) {
            const errMsg = chrome.runtime.lastError.message || "";
            if (errMsg.includes("context invalidated") || errMsg.includes("Extension context")) {
              showToast("Extension reloaded. Please refresh the page.");
            } else {
              showToast(`❌ Error: ${errMsg}`);
            }
            console.error("sendMessage error:", chrome.runtime.lastError);
            return;
          }
          if (response && response.error) {
            showToast(`❌ ${response.error}`);
          } else if (response && response.duplicate) {
            showToast(`⚠️ Already recorded (duplicate)`);
          } else {
            // Success! Highlight the saved range for 30 seconds
            if (savedRange) {
              highlightRange(savedRange, 30000);
            }
            showToast(`✅ Added to session!`);
          }
        });
      } catch (e) {
        if (e.message && e.message.includes("Extension context invalidated")) {
          showToast("Extension reloaded. Please refresh the page.");
        } else {
          showToast(`❌ Error: ${e.message}`);
        }
      }
    });

    document.body.appendChild(btn);
  }

  // Highlight a range for specified duration (default 30 seconds)
  function highlightRange(range, durationMs = 30000) {
    if (!range || range.collapsed) return null;
    
    try {
      // Detect if background is dark or light
      const container = range.commonAncestorContainer;
      const parentEl = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
      let isDark = false;
      if (parentEl) {
        const bgColor = window.getComputedStyle(parentEl).backgroundColor;
        const rgb = bgColor.match(/\d+/g);
        isDark = rgb ? (parseInt(rgb[0]) * 0.299 + parseInt(rgb[1]) * 0.587 + parseInt(rgb[2]) * 0.114) < 128 : false;
      }
      const highlightBg = isDark ? "rgba(0, 255, 255, 0.3)" : "rgba(255, 255, 0, 0.4)";
      
      // Create a highlight wrapper
      const highlightId = "bnt-highlight-" + Date.now();
      const highlight = document.createElement("mark");
      highlight.id = highlightId;
      highlight.className = "bnt-selection-highlight";
      Object.assign(highlight.style, {
        backgroundColor: highlightBg,
        borderRadius: "2px",
        padding: "1px 0",
        boxDecorationBreak: "clone",
        transition: "background-color 0.5s, opacity 0.5s"
      });
      
      // Try to wrap the range with the highlight
      try {
        range.surroundContents(highlight);
      } catch (e) {
        // surroundContents fails if selection spans multiple elements
        // Fall back to highlighting the common ancestor element
        const el = parentEl;
        if (el) {
          // Store original styles
          const origBg = el.style.backgroundColor;
          const origTransition = el.style.transition;
          
          el.style.transition = "background-color 0.3s";
          el.style.backgroundColor = highlightBg;
          el.dataset.bntHighlight = "true";
          
          // Fade out before removing
          setTimeout(function() {
            el.style.transition = "background-color 0.5s";
            el.style.backgroundColor = origBg;
            setTimeout(function() {
              el.style.transition = origTransition;
            }, 500);
            delete el.dataset.bntHighlight;
          }, durationMs);
          
          return el;
        }
        return null;
      }
      
      // Clear any active selection
      try {
        const sel = window.getSelection();
        if (sel) sel.removeAllRanges();
      } catch (e) {}
      
      // Fade out and remove highlight after duration
      setTimeout(function() {
        const h = document.getElementById(highlightId);
        if (h) {
          // Fade out first
          h.style.opacity = "0";
          
          // Then unwrap after fade
          setTimeout(function() {
            if (h.parentNode) {
              const parent = h.parentNode;
              while (h.firstChild) {
                parent.insertBefore(h.firstChild, h);
              }
              h.remove();
            }
          }, 500);
        }
      }, durationMs);
      
      return highlight;
    } catch (e) {
      console.debug("Could not highlight range:", e);
      return null;
    }
  }

  function showToast(msg) {
    const id = "bnt-toast-" + Date.now();
    const el = document.createElement("div");
    el.id = id;
    el.textContent = msg;
    Object.assign(el.style, {
      position: "fixed",
      bottom: "24px",
      left: "50%",
      transform: "translateX(-50%)",
      zIndex: 2147483647,
      padding: "10px 16px",
      fontSize: "13px",
      fontFamily: "system-ui, sans-serif",
      background: "#333",
      color: "#fff",
      borderRadius: "8px",
      boxShadow: "0 2px 12px rgba(0,0,0,0.3)"
    });
    document.body.appendChild(el);
    setTimeout(function () {
      el.remove();
    }, 2500);
  }

  function onSelectionChange() {
    // Skip if extension context is invalidated
    if (!isContextValid()) {
      hideWidget();
      return;
    }
    
    try {
      // If the note modal is open, do NOT auto-hide it.
      // Focusing the textarea clears the selection and triggers selectionchange,
      // which previously caused the modal to disappear immediately.
      const modalOpen = !!document.getElementById(NOTE_MODAL_ID);

      // Always pop up after selection is done.
      const payload = getSelectionPayload();
      if (!payload) {
        hideWidget();
        if (!modalOpen) {
          hideNoteModal();
          lastSelectionKey = null;
        }
        return;
      }
      
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) {
        hideWidget();
        return;
      }
      
      const range = sel.getRangeAt(0);
      const savedRange = range.cloneRange();
      const r = range.getBoundingClientRect();
      
      // Check if the selection has visible dimensions
      if (r.width === 0 && r.height === 0) {
        hideWidget();
        return;
      }
      
      // Position the button near the end of the selection
      const x = r.right;
      const y = r.top;
      showWidget(x, y);

      // Pop up note modal automatically
      showNoteModal(x, y, payload, savedRange, r);
    } catch (e) {
      // Silently handle errors (e.g., in iframes or restricted contexts)
      hideWidget();
      // Don't auto-hide an already-open modal on random selection errors
      if (!document.getElementById(NOTE_MODAL_ID)) {
        hideNoteModal();
      }
    }
  }

  // Debounce timer
  let selectionTimer = null;
  
  // Cache the selection payload immediately on mouseup (before sites like Twitter can clear it)
  let cachedPayload = null;
  let cachedRange = null;
  let cachedRect = null;

  // Some sites (notably X/Twitter) mutate/clear selection quickly after mouseup.
  // So we capture the selection ASAP in capture phase, then process.
  function handleSelectionFast(e) {
    // Immediately capture selection data before any site JS can clear it
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && sel.toString().trim()) {
        cachedPayload = getSelectionPayload();
        cachedRange = sel.getRangeAt(0).cloneRange();
        cachedRect = cachedRange.getBoundingClientRect();
      }
    } catch (err) {
      // Ignore capture errors
    }
    
    if (selectionTimer) clearTimeout(selectionTimer);
    selectionTimer = setTimeout(onSelectionChangeWithCache, 0);
  }

  function handleSelectionSlow() {
    // Also capture selection data immediately
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && sel.toString().trim()) {
        cachedPayload = getSelectionPayload();
        cachedRange = sel.getRangeAt(0).cloneRange();
        cachedRect = cachedRange.getBoundingClientRect();
      }
    } catch (err) {
      // Ignore capture errors
    }
    
    if (selectionTimer) clearTimeout(selectionTimer);
    selectionTimer = setTimeout(onSelectionChangeWithCache, 100);
  }
  
  function onSelectionChangeWithCache() {
    // Skip if extension context is invalidated
    if (!isContextValid()) {
      hideWidget();
      return;
    }
    
    // If note modal is open, don't interfere
    const modalOpen = !!document.getElementById(NOTE_MODAL_ID);
    
    // Try to get current selection, fall back to cache
    let payload = null;
    let savedRange = null;
    let rect = null;
    
    // First try current selection
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && sel.toString().trim()) {
        payload = getSelectionPayload();
        if (payload) {
          savedRange = sel.getRangeAt(0).cloneRange();
          rect = savedRange.getBoundingClientRect();
        }
      }
    } catch (e) {
      // Selection access failed
    }
    
    // Fall back to cached data if no current selection
    if (!payload && cachedPayload && cachedRange && cachedRect) {
      payload = cachedPayload;
      savedRange = cachedRange;
      rect = cachedRect;
    }
    
    // Clear cache after use
    cachedPayload = null;
    cachedRange = null;
    cachedRect = null;
    
    if (!payload || !rect || rect.width === 0 && rect.height === 0) {
      hideWidget();
      if (!modalOpen) {
        hideNoteModal();
        lastSelectionKey = null;
      }
      return;
    }
    
    // Show widget and modal
    const x = rect.right;
    const y = rect.top;
    showWidget(x, y);
    showNoteModal(x, y, payload, savedRange, rect);
  }

  // Capture phase improves reliability on JS-heavy sites
  document.addEventListener("mouseup", handleSelectionFast, true);
  document.addEventListener("keyup", handleSelectionSlow, true);
  
  // Only listen to selectionchange on document, not individual elements
  // to avoid excessive firing
  document.addEventListener("selectionchange", function() {
    if (selectionTimer) clearTimeout(selectionTimer);
    selectionTimer = setTimeout(onSelectionChangeWithCache, 200);
  });
  
  // Show/hide recording indicator based on session status
  function updateRecordingIndicator() {
    // Check if extension context is still valid
    if (!isContextValid()) {
      // Remove indicator if context is invalidated
      const existing = document.getElementById(INDICATOR_ID);
      if (existing) existing.remove();
      return;
    }
    
    // Check if chrome.storage is available
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
      console.debug("chrome.storage not available in this context");
      return;
    }
    
    try {
      chrome.storage.local.get(["sessionStatus"], function(data) {
        // Check context again in callback
        if (!isContextValid()) return;
        
        if (chrome.runtime.lastError) {
          console.debug("Storage error:", chrome.runtime.lastError);
          return;
        }
        const status = data.sessionStatus || "stopped";
        const nowRecording = status === "running";
        
        if (nowRecording === isRecording) return;
        isRecording = nowRecording;
        
        const existing = document.getElementById(INDICATOR_ID);
        if (existing) existing.remove();
        
        if (!isRecording) return;
        
        const indicator = document.createElement("div");
        indicator.id = INDICATOR_ID;
        indicator.innerHTML = `
          <svg width="12" height="12" viewBox="0 0 12 12">
            <circle cx="6" cy="6" r="5" fill="#e53e3e"/>
          </svg>
          <span>Recording</span>
        `;
        Object.assign(indicator.style, {
          position: "fixed",
          top: "10px",
          right: "10px",
          zIndex: 2147483646,
          padding: "6px 10px",
          fontSize: "12px",
          fontFamily: "system-ui, sans-serif",
          background: "rgba(0,0,0,0.85)",
          color: "#fff",
          borderRadius: "6px",
          boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
          display: "flex",
          alignItems: "center",
          gap: "6px",
          pointerEvents: "none"
        });
        document.body.appendChild(indicator);
      });
    } catch (e) {
      console.debug("Error updating recording indicator:", e);
    }
  }
  
  // Update indicator when page loads (only if chrome APIs are available)
  if (isContextValid() && typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    updateRecordingIndicator();
    
    // Update indicator when storage changes
    if (chrome.storage.onChanged) {
      try {
        chrome.storage.onChanged.addListener(function(changes, area) {
          // Check context validity before processing
          if (!isContextValid()) return;
          if (area === "local" && changes.sessionStatus) {
            updateRecordingIndicator();
          }
        });
      } catch (e) {
        console.debug("Could not add storage listener:", e);
      }
    }
  }
  
  // Check for pending highlight from web replay
  // The web replay stores highlight info in localStorage when opening a new tab
  function checkPendingHighlight() {
    try {
      const pending = localStorage.getItem('bnt_pending_highlight');
      if (!pending) return;
      
      const data = JSON.parse(pending);
      
      // Check if this is for the current URL and recent (within 10 seconds)
      const isCurrentUrl = window.location.href === data.url || 
                          window.location.href.startsWith(data.url.split('?')[0]);
      const isRecent = Date.now() - data.timestamp < 10000;
      
      if (!isCurrentUrl || !isRecent) {
        // Clear stale data
        if (Date.now() - data.timestamp > 30000) {
          localStorage.removeItem('bnt_pending_highlight');
        }
        return;
      }
      
      // Clear the pending highlight
      localStorage.removeItem('bnt_pending_highlight');
      
      // Scroll to position first
      if (data.scrollY) {
        window.scrollTo(0, data.scrollY);
      }
      
      // Wait a bit for page to settle, then highlight
      setTimeout(function() {
        if (data.text && data.text.trim().length >= 3) {
          highlightTextOnPage(data.text);
        }
      }, 500);
      
    } catch (e) {
      console.debug('Error checking pending highlight:', e);
    }
  }
  
  // Find and highlight text on the current page
  function highlightTextOnPage(searchText) {
    const searchNormalized = searchText.trim();
    
    // Create TreeWalker to find text nodes
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null, false);
    const textNodes = [];
    let node;
    
    while (node = walker.nextNode()) {
      if (node.textContent.trim()) textNodes.push(node);
    }
    
    // Try exact match first
    for (const textNode of textNodes) {
      const nodeText = textNode.textContent;
      const idx = nodeText.indexOf(searchNormalized);
      
      if (idx !== -1) {
        try {
          const range = document.createRange();
          range.setStart(textNode, idx);
          range.setEnd(textNode, idx + searchNormalized.length);
          
          // Detect background color
          const parentEl = textNode.parentElement;
          const bgColor = window.getComputedStyle(parentEl).backgroundColor;
          const rgb = bgColor.match(/\d+/g);
          const isDark = rgb ? (parseInt(rgb[0]) * 0.299 + parseInt(rgb[1]) * 0.587 + parseInt(rgb[2]) * 0.114) < 128 : false;
          const highlightBg = isDark ? "rgba(0, 255, 255, 0.3)" : "rgba(255, 255, 0, 0.4)";
          
          const highlightId = "bnt-web-highlight-" + Date.now();
          const mark = document.createElement("mark");
          mark.id = highlightId;
          mark.className = "bnt-web-replay-highlight";
          Object.assign(mark.style, {
            backgroundColor: highlightBg,
            borderRadius: "2px",
            padding: "1px 0",
            transition: "background-color 0.5s, opacity 0.5s"
          });
          
          range.surroundContents(mark);
          mark.scrollIntoView({ behavior: "smooth", block: "center" });
          
          // Show toast
          showToast("✓ Text found and highlighted", false);
          
          // Remove highlight after 30 seconds
          setTimeout(function() {
            const h = document.getElementById(highlightId);
            if (h) {
              h.style.opacity = "0";
              setTimeout(function() {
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
          }, 30000);
          
          return true;
        } catch (e) {
          console.debug("Could not wrap text:", e);
        }
      }
    }
    
    // Fallback: partial match
    const partialSearch = searchNormalized.substring(0, 50);
    for (const textNode of textNodes) {
      const nodeText = textNode.textContent;
      const idx = nodeText.indexOf(partialSearch);
      
      if (idx !== -1) {
        const el = textNode.parentElement;
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          
          const bgColor = window.getComputedStyle(el).backgroundColor;
          const rgb = bgColor.match(/\d+/g);
          const isDark = rgb ? (parseInt(rgb[0]) * 0.299 + parseInt(rgb[1]) * 0.587 + parseInt(rgb[2]) * 0.114) < 128 : false;
          const highlightBg = isDark ? "rgba(0, 255, 255, 0.25)" : "rgba(255, 255, 0, 0.35)";
          
          const origBg = el.style.backgroundColor;
          el.style.transition = "background-color 0.3s";
          el.style.backgroundColor = highlightBg;
          
          showToast("✓ Partial match found", false);
          
          setTimeout(function() {
            el.style.backgroundColor = origBg;
          }, 30000);
          
          return true;
        }
      }
    }
    
    showToast("⚠️ Text not found on page", true);
    return false;
  }
  
  // Check for pending highlight when page loads
  if (document.readyState === 'complete') {
    checkPendingHighlight();
  } else {
    window.addEventListener('load', checkPendingHighlight);
  }
})();
