// Core replay function injected into pages
// allUrlNotes: all notes for this URL from the session
// currentAct: the current step's activity
// index: current step index, total: total steps in session
function executeReplayOnPage(currentAct, index, total, allUrlNotes) {
  const scrollX = currentAct.page_state?.scroll_x ?? 0;
  const scrollY = currentAct.page_state?.scroll_y ?? 0;
  const elementRect = currentAct.element_rect || null;
  
  // Distinct colors for different notes (lighter backgrounds for text highlights)
  const COLORS = [
    { bg: "rgba(255, 99, 71, 0.2)", solid: "#ff6347", name: "tomato" },      // Red-orange
    { bg: "rgba(50, 205, 50, 0.2)", solid: "#32cd32", name: "lime" },        // Lime green
    { bg: "rgba(30, 144, 255, 0.2)", solid: "#1e90ff", name: "dodgerblue" }, // Blue
    { bg: "rgba(255, 215, 0, 0.25)", solid: "#ffd700", name: "gold" },       // Gold/yellow
    { bg: "rgba(238, 130, 238, 0.2)", solid: "#ee82ee", name: "violet" },    // Violet
    { bg: "rgba(0, 206, 209, 0.2)", solid: "#00ced1", name: "turquoise" },   // Turquoise
    { bg: "rgba(255, 165, 0, 0.2)", solid: "#ffa500", name: "orange" },      // Orange
    { bg: "rgba(147, 112, 219, 0.2)", solid: "#9370db", name: "purple" },    // Medium purple
    { bg: "rgba(60, 179, 113, 0.2)", solid: "#3cb371", name: "seagreen" },   // Sea green
    { bg: "rgba(255, 105, 180, 0.2)", solid: "#ff69b4", name: "hotpink" },   // Hot pink
  ];
  
  function getColor(idx) {
    return COLORS[idx % COLORS.length];
  }
  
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
    setTimeout(() => el.remove(), isError ? 5000 : 3000);
  }
  
  // Normalize text for matching (handle ellipsis, whitespace variations)
  function normalizeText(text) {
    return text
      .replace(/\.\.\./g, "…")  // Normalize ... to …
      .replace(/…/g, "...")     // Then back to ... for consistency
      .replace(/\s+/g, " ")     // Normalize whitespace
      .replace(/[\u00A0]/g, " "); // Non-breaking space to regular space
  }
  
  // Highlight all notes at once, handling overlaps with mixed colors
  function highlightAllNotes(notesArray, currentAct, getColorFn) {
    // Collect all text nodes
    const textNodes = [];
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: (node) => {
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          const tag = parent.tagName.toLowerCase();
          if (tag === "script" || tag === "style" || tag === "noscript") return NodeFilter.FILTER_REJECT;
          if (parent.id && parent.id.startsWith("bnt-")) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
      }
    );
    
    let node;
    while ((node = walker.nextNode())) {
      textNodes.push(node);
    }
    
    // Build full text and position map (with original positions)
    let fullText = "";
    const nodeMap = [];
    for (const textNode of textNodes) {
      const start = fullText.length;
      fullText += textNode.textContent;
      nodeMap.push({ node: textNode, start, end: fullText.length });
    }
    
    // Create normalized version for searching
    const normalizedFullText = normalizeText(fullText);
    
    // Find all note positions in the full text
    const notePositions = []; // { noteIdx, start, end, color, isCurrent }
    const notFoundNotes = []; // Notes that couldn't be found by text
    
    notesArray.forEach((note, idx) => {
      const searchText = note.selected_text || "";
      if (searchText.length < 3) return;
      
      const normalizedSearch = normalizeText(searchText);
      const isCurrent = note.activity_id === currentAct.activity_id ||
                        (note.selected_text === currentAct.selected_text && note.timestamp_iso === currentAct.timestamp_iso);
      
      // Try exact match first, then normalized
      let pos = fullText.indexOf(searchText);
      if (pos === -1) {
        pos = normalizedFullText.indexOf(normalizedSearch);
      }
      
      if (pos !== -1) {
        notePositions.push({
          noteIdx: idx,
          start: pos,
          end: pos + searchText.length,
          color: getColorFn(idx),
          isCurrent
        });
      } else {
        // Text not found - save for element-based fallback
        notFoundNotes.push({ note, idx, color: getColorFn(idx), isCurrent });
      }
    });
    
    const highlightedElements = {};
    
    // Build segments with overlap info (only if we have text-based matches)
    if (notePositions.length > 0) {
      const boundaries = new Set();
      notePositions.forEach(np => {
        boundaries.add(np.start);
        boundaries.add(np.end);
      });
      const sortedBoundaries = Array.from(boundaries).sort((a, b) => a - b);
      
      // Create segments between boundaries
      const segments = [];
      for (let i = 0; i < sortedBoundaries.length - 1; i++) {
        const segStart = sortedBoundaries[i];
        const segEnd = sortedBoundaries[i + 1];
        
        const coveringNotes = notePositions.filter(np => np.start <= segStart && np.end >= segEnd);
        if (coveringNotes.length > 0) {
          segments.push({ start: segStart, end: segEnd, notes: coveringNotes });
        }
      }
    
    // Process segments in reverse order (to avoid position shifts when wrapping)
    for (let s = segments.length - 1; s >= 0; s--) {
      const seg = segments[s];
      
      // Find all text nodes that contain parts of this segment
      const affectedNodes = [];
      for (const nm of nodeMap) {
        if (nm.end > seg.start && nm.start < seg.end) {
          // This node overlaps with the segment
          const localStart = Math.max(0, seg.start - nm.start);
          const localEnd = Math.min(nm.node.textContent.length, seg.end - nm.start);
          if (localEnd > localStart) {
            affectedNodes.push({ node: nm.node, localStart, localEnd, nmStart: nm.start });
          }
        }
      }
      
      // Process affected nodes in reverse to avoid position shifts
      for (let a = affectedNodes.length - 1; a >= 0; a--) {
        const an = affectedNodes[a];
        const localStart = an.localStart;
        const localEnd = an.localEnd;
        
        // Create background color for highlight
        let bgColor;
        if (seg.notes.length === 1) {
          bgColor = seg.notes[0].color.bg;
        } else {
          // Multiple notes overlap - create striped gradient
          const colors = seg.notes.map(n => n.color.solid);
          const gradientStops = colors.map((c, i) => {
            const start = (i / colors.length) * 100;
            const end = ((i + 1) / colors.length) * 100;
            return `${c}50 ${start}%, ${c}50 ${end}%`;
          }).join(", ");
          bgColor = `repeating-linear-gradient(135deg, ${gradientStops})`;
        }
        
        try {
          const range = document.createRange();
          range.setStart(an.node, localStart);
          range.setEnd(an.node, localEnd);
          
          const span = document.createElement("span");
          span.dataset.bntHighlight = seg.notes.map(n => n.noteIdx).join(",");
          span.style.background = bgColor;
          span.style.borderRadius = "2px";
          span.style.cursor = "pointer";
          span.style.transition = "background 0.15s, box-shadow 0.15s";
          
          // Add outline if current step is in this segment
          const currentNote = seg.notes.find(n => n.isCurrent);
          if (currentNote) {
            span.dataset.bntCurrent = "true";
            span.dataset.bntCurrentColor = currentNote.color.solid;
            span.style.outline = `2px solid ${currentNote.color.solid}`;
            span.style.outlineOffset = "1px";
          }
          
          range.surroundContents(span);
          
          // Track first element for each note
          seg.notes.forEach(n => {
            if (!highlightedElements[n.noteIdx]) {
              highlightedElements[n.noteIdx] = span;
            }
          });
        } catch (e) {
          // Skip if wrapping fails
        }
      }
    }
    } // End of if (notePositions.length > 0)
    
    // Fallback: highlight notes that weren't found by text using element selector or containing element
    for (const nf of notFoundNotes) {
      if (highlightedElements[nf.idx]) continue; // Already highlighted
      
      const note = nf.note;
      const selector = note.element_selector || {};
      let element = null;
      
      // Try xpath
      if (selector.xpath) {
        try {
          const result = document.evaluate(selector.xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
          if (result.singleNodeValue) element = result.singleNodeValue;
        } catch (e) {}
      }
      
      // Try css selector
      if (!element && selector.css) {
        try {
          element = document.querySelector(selector.css);
        } catch (e) {}
      }
      
      // Try finding containing element by text
      if (!element && note.selected_text) {
        element = findContainingElement(note.selected_text);
      }
      
      if (element) {
        // Highlight the element with background color
        element.dataset.bntHighlight = nf.idx.toString();
        element.dataset.bntOrigBg = element.style.backgroundColor || "";
        element.style.backgroundColor = nf.color.bg;
        element.style.cursor = "pointer";
        element.style.transition = "background-color 0.15s, box-shadow 0.15s";
        
        if (nf.isCurrent) {
          element.dataset.bntCurrent = "true";
          element.dataset.bntCurrentColor = nf.color.solid;
          element.style.outline = `2px solid ${nf.color.solid}`;
          element.style.outlineOffset = "1px";
        }
        
        highlightedElements[nf.idx] = element;
      }
    }
    
    return highlightedElements;
  }
  
  // Find element containing text (fallback)
  function findContainingElement(searchText) {
    if (!searchText || searchText.length < 5) return null;
    
    const allElements = document.querySelectorAll("p, div, span, li, td, th, h1, h2, h3, h4, h5, h6, a, article, section");
    let bestMatch = null, bestSize = Infinity;
    for (const el of allElements) {
      const text = (el.textContent || "").trim();
      if (text.includes(searchText) && text.length < bestSize) {
        bestSize = text.length;
        bestMatch = el;
      }
    }
    return bestMatch;
  }
  
  // Find element by selector (for scrolling)
  function findElementBySelector(activity) {
    const selector = activity.element_selector || {};
    let element = null;
    
    if (selector.xpath) {
      try {
        const result = document.evaluate(selector.xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
        if (result.singleNodeValue) element = result.singleNodeValue;
      } catch (e) {}
    }
    
    if (!element && selector.css) {
      try {
        element = document.querySelector(selector.css);
      } catch (e) {}
    }
    
    return element;
  }
  
  // Clear old highlights (unwrap spans we created, restore element-level highlights)
  document.querySelectorAll("[data-bnt-highlight]").forEach(el => {
    if (el.tagName === "SPAN" && el.dataset.bntHighlight) {
      // Unwrap span
      const parent = el.parentNode;
      while (el.firstChild) {
        parent.insertBefore(el.firstChild, el);
      }
      parent.removeChild(el);
    } else {
      // Element-level highlight - restore original style
      el.style.backgroundColor = el.dataset.bntOrigBg || "";
      el.style.outline = "";
      el.style.cursor = "";
      delete el.dataset.bntHighlight;
      delete el.dataset.bntOrigBg;
      delete el.dataset.bntCurrent;
      delete el.dataset.bntCurrentColor;
    }
  });
  // Normalize to merge adjacent text nodes
  document.body.normalize();
  
  // Highlight ALL activities for this URL with different colors (handles overlaps)
  const notes = allUrlNotes || [];
  const highlightedElements = highlightAllNotes(notes, currentAct, getColor);
  
  // Find current element for scrolling
  const currentNoteIdx = notes.findIndex(n => 
    n.activity_id === currentAct.activity_id ||
    (n.selected_text === currentAct.selected_text && n.timestamp_iso === currentAct.timestamp_iso)
  );
  const currentElement = highlightedElements[currentNoteIdx];
  
  // Scroll to current step's element
  if (currentElement) {
    currentElement.scrollIntoView({ behavior: "smooth", block: "center" });
  } else if (elementRect && elementRect.absolute_top) {
    window.scrollTo(0, Math.max(0, elementRect.absolute_top - window.innerHeight / 2));
  } else {
    window.scrollTo(scrollX, scrollY);
  }
  
  // Show toast for current step
  const currentSelectedText = currentAct.selected_text || "";
  if (currentElement) {
    showToast(`✓ ${index + 1}/${total}: "${currentSelectedText.substring(0, 40)}..."`);
  } else {
    showToast(`⚠️ ${index + 1}/${total}: Element not found`, true);
  }
  
  // Show ALL notes for this URL - in a fixed column on the far right, with hover interaction
  function showAllNotes() {
    const containerId = "bnt-replay-notes-panel";
    const oldContainer = document.getElementById(containerId);
    if (oldContainer) oldContainer.remove();
    
    // Also remove any old anchored notes
    document.querySelectorAll(".bnt-anchored-note").forEach(el => el.remove());
    
    if (notes.length === 0) return;
    
    // Fixed notes column width
    const NOTES_COLUMN_WIDTH = 260;
    const NOTES_GAP = 8;
    const NOTES_RIGHT_MARGIN = 10;
    
    // Create a fixed container on the far right for all notes
    const notesColumn = document.createElement("div");
    notesColumn.id = containerId;
    Object.assign(notesColumn.style, {
      position: "fixed",
      top: "10px",
      right: NOTES_RIGHT_MARGIN + "px",
      bottom: "10px",
      width: NOTES_COLUMN_WIDTH + "px",
      zIndex: 2147483640,
      display: "flex",
      flexDirection: "column",
      gap: NOTES_GAP + "px",
      overflowY: "auto",
      overflowX: "visible", // Allow scaled notes to overflow horizontally
      pointerEvents: "none", // Allow clicks to pass through to page, notes will have pointer-events: auto
      fontFamily: "system-ui, sans-serif",
      paddingLeft: "20px", // Extra space for scaled notes to expand into
      marginLeft: "-20px"
    });
    
    document.body.appendChild(notesColumn);
    
    // Function to bring a note to top (visually emphasize)
    function bringNoteToTop(noteIdx) {
      const allNotes = notesColumn.querySelectorAll(".bnt-anchored-note");
      allNotes.forEach(note => {
        const color = note.dataset.bntColor || "#888";
        if (parseInt(note.dataset.bntNoteIdx) === noteIdx) {
          note.style.zIndex = "2147483645"; // Below note modal
          // Scroll note into view within the column
          note.scrollIntoView({ behavior: "smooth", block: "nearest" });
        } else {
          note.style.zIndex = "2147483638";
          note.style.transform = "";
          note.style.boxShadow = `0 4px 12px rgba(0,0,0,0.2), inset 0 0 0 1px rgba(255,255,255,0.3)`;
          note.style.border = `3px solid ${color}`;
        }
      });
    }
    
    // Navigation state
    let currentFocusIdx = currentNoteIdx >= 0 ? currentNoteIdx : 0;
    
    // Create individual note boxes stacked in the column
    notes.forEach((n, i) => {
      const color = getColor(i);
      const isCurrent = n.activity_id === currentAct.activity_id ||
                        (n.selected_text === currentAct.selected_text && n.timestamp_iso === currentAct.timestamp_iso);
      const noteText = (n.note || "").trim();
      const textPreview = (n.selected_text || "").substring(0, 35);
      
      // Find the highlighted element for this note (for hover interaction)
      let highlightEl = highlightedElements[i];
      if (!highlightEl) {
        const allHighlights = document.querySelectorAll("[data-bnt-highlight]");
        for (const h of allHighlights) {
          const indices = h.dataset.bntHighlight.split(",").map(Number);
          if (indices.includes(i)) {
            highlightEl = h;
            break;
          }
        }
      }
      if (!highlightEl) {
        highlightEl = findContainingElement(n.selected_text);
      }
      
      // Create note element with light, semi-transparent background (30% opaque)
      const noteBox = document.createElement("div");
      noteBox.className = "bnt-anchored-note";
      noteBox.dataset.bntNoteIdx = i;
      noteBox.dataset.bntColor = color.solid;
      if (isCurrent) noteBox.dataset.bntCurrent = "true";
      
      // Use 30% opaque version of the color for background
      const bgColor = color.bg.replace(/0\.\d+\)/, "0.3)");
      
      Object.assign(noteBox.style, {
        background: bgColor,
        color: "#222",
        border: `3px solid ${color.solid}`,
        borderRadius: "10px",
        boxShadow: `0 4px 12px rgba(0,0,0,0.2), inset 0 0 0 1px rgba(255,255,255,0.3)`,
        fontSize: "12px",
        pointerEvents: "auto",
        flexShrink: "0",
        transition: "all 0.25s cubic-bezier(0.4, 0, 0.2, 1)",
        zIndex: isCurrent ? "2147483645" : "2147483638",
        backdropFilter: "blur(8px)",
        transformOrigin: "right center" // Scale from right side to avoid clipping
      });
      
      // Note header with text preview
      const noteHeader = document.createElement("div");
      Object.assign(noteHeader.style, {
        display: "flex",
        alignItems: "center",
        gap: "5px",
        padding: "6px 8px",
        borderBottom: noteText ? `1px solid ${color.solid}40` : "none",
        cursor: "pointer"
      });
      noteHeader.innerHTML = `
        <span style="width:10px;height:10px;border-radius:50%;background:${color.solid};flex-shrink:0;border:2px solid rgba(255,255,255,0.8);box-shadow:0 0 4px ${color.solid};"></span>
        <span style="font-size:10px;color:#222;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;">
          ${isCurrent ? "▶ " : ""}${textPreview}${textPreview.length < (n.selected_text || "").length ? "..." : ""}
        </span>
      `;
      noteBox.appendChild(noteHeader);
      
      // Note content
      if (noteText) {
        const noteContent = document.createElement("div");
        Object.assign(noteContent.style, {
          padding: "6px 8px",
          whiteSpace: "pre-wrap",
          lineHeight: "1.35",
          color: "#222",
          maxHeight: "100px",
          overflowY: "auto",
          fontSize: "11px",
          fontWeight: "500"
        });
        noteContent.textContent = noteText;
        noteBox.appendChild(noteContent);
      }
      
      notesColumn.appendChild(noteBox);
      
      // Click on note header to scroll to highlighted element
      noteHeader.addEventListener("click", () => {
        bringNoteToTop(i);
        currentFocusIdx = i;
        if (highlightEl) {
          highlightEl.scrollIntoView({ behavior: "smooth", block: "center" });
          // Flash the highlight with pulsing animation
          highlightEl.style.outline = `4px solid ${color.solid}`;
          highlightEl.style.outlineOffset = "3px";
          highlightEl.style.boxShadow = `0 0 20px ${color.solid}, 0 0 40px ${color.solid}50`;
          highlightEl.style.transform = "scale(1.02)";
          setTimeout(() => {
            highlightEl.style.outline = "";
            highlightEl.style.outlineOffset = "";
            highlightEl.style.boxShadow = "";
            highlightEl.style.transform = "";
          }, 1500);
        }
      });
      
      // Hover on note brings it to top with dramatic effect
      noteBox.addEventListener("mouseenter", () => {
        bringNoteToTop(i);
        currentFocusIdx = i;
        // Make note bigger and glow
        noteBox.style.transform = "scale(1.08)";
        noteBox.style.boxShadow = `0 8px 30px ${color.solid}80, 0 0 20px ${color.solid}60, inset 0 0 0 1px rgba(255,255,255,0.5)`;
        noteBox.style.border = `4px solid ${color.solid}`;
        // Emphasize the corresponding highlight with pulsing glow
        if (highlightEl) {
          highlightEl.style.outline = `4px solid ${color.solid}`;
          highlightEl.style.outlineOffset = "3px";
          highlightEl.style.boxShadow = `0 0 15px ${color.solid}, 0 0 30px ${color.solid}50`;
          highlightEl.style.transform = "scale(1.01)";
        }
      });
      noteBox.addEventListener("mouseleave", () => {
        noteBox.style.transform = "";
        noteBox.style.boxShadow = `0 4px 12px rgba(0,0,0,0.2), inset 0 0 0 1px rgba(255,255,255,0.3)`;
        noteBox.style.border = `3px solid ${color.solid}`;
        if (highlightEl) {
          highlightEl.style.outline = "";
          highlightEl.style.outlineOffset = "";
          highlightEl.style.boxShadow = "";
          highlightEl.style.transform = "";
        }
      });
      
      // Add hover handlers to the highlight element
      if (highlightEl) {
        // Add transition to highlight element for smooth animations
        highlightEl.style.transition = "all 0.25s cubic-bezier(0.4, 0, 0.2, 1)";
        
        const onHighlightEnter = () => {
          bringNoteToTop(i);
          currentFocusIdx = i;
          // Make highlight glow and pulse
          highlightEl.style.outline = `4px solid ${color.solid}`;
          highlightEl.style.outlineOffset = "3px";
          highlightEl.style.boxShadow = `0 0 15px ${color.solid}, 0 0 30px ${color.solid}50`;
          highlightEl.style.transform = "scale(1.01)";
          // Also emphasize the note
          noteBox.style.transform = "scale(1.08)";
          noteBox.style.boxShadow = `0 8px 30px ${color.solid}80, 0 0 20px ${color.solid}60, inset 0 0 0 1px rgba(255,255,255,0.5)`;
          noteBox.style.border = `4px solid ${color.solid}`;
        };
        const onHighlightLeave = () => {
          highlightEl.style.outline = "";
          highlightEl.style.outlineOffset = "";
          highlightEl.style.boxShadow = "";
          highlightEl.style.transform = "";
          noteBox.style.transform = "";
          noteBox.style.boxShadow = `0 4px 12px rgba(0,0,0,0.2), inset 0 0 0 1px rgba(255,255,255,0.3)`;
          noteBox.style.border = `3px solid ${color.solid}`;
        };
        
        highlightEl.addEventListener("mouseenter", onHighlightEnter);
        highlightEl.addEventListener("mouseleave", onHighlightLeave);
        
        // Store handlers for cleanup
        highlightEl._bntHoverHandlers = highlightEl._bntHoverHandlers || [];
        highlightEl._bntHoverHandlers.push({ enter: onHighlightEnter, leave: onHighlightLeave });
      }
    });
    
    // Scroll to current note initially
    if (currentNoteIdx >= 0) {
      bringNoteToTop(currentNoteIdx);
    }
  }
  
  showAllNotes();
  
  // Update floating widget counter
  const counter = document.getElementById("bnt-widget-counter");
  if (counter) counter.textContent = `${index + 1}/${total}`;
}

// Function to refresh the notes panel when new notes are added during recording
function refreshNotesPanel(notes, replayIndex = 0, replayTotal = 0) {
  const containerId = "bnt-replay-notes-panel";
  const index = replayIndex;
  const total = replayTotal;
  const oldContainer = document.getElementById(containerId);
  if (!oldContainer) return; // No panel to refresh
  
  // Same color scheme as executeReplayOnPage (lighter backgrounds)
  const COLORS = [
    { bg: "rgba(255, 99, 71, 0.2)", solid: "#ff6347" },
    { bg: "rgba(50, 205, 50, 0.2)", solid: "#32cd32" },
    { bg: "rgba(30, 144, 255, 0.2)", solid: "#1e90ff" },
    { bg: "rgba(255, 215, 0, 0.25)", solid: "#ffd700" },
    { bg: "rgba(238, 130, 238, 0.2)", solid: "#ee82ee" },
    { bg: "rgba(0, 206, 209, 0.2)", solid: "#00ced1" },
    { bg: "rgba(255, 165, 0, 0.2)", solid: "#ffa500" },
    { bg: "rgba(147, 112, 219, 0.2)", solid: "#9370db" },
    { bg: "rgba(60, 179, 113, 0.2)", solid: "#3cb371" },
    { bg: "rgba(255, 105, 180, 0.2)", solid: "#ff69b4" },
  ];
  function getColor(idx) { return COLORS[idx % COLORS.length]; }
  
  // Helper to find containing element
  function findContainingElement(searchText) {
    if (!searchText || searchText.length < 5) return null;
    const allElements = document.querySelectorAll("p, div, span, li, td, th, h1, h2, h3, h4, h5, h6, a, article, section");
    let bestMatch = null, bestSize = Infinity;
    for (const el of allElements) {
      const text = (el.textContent || "").trim();
      if (text.includes(searchText) && text.length < bestSize) {
        bestSize = text.length;
        bestMatch = el;
      }
    }
    return bestMatch;
  }
  
  // Remove old container
  oldContainer.remove();
  
  if (notes.length === 0) return;
  
  // Fixed notes column width
  const NOTES_COLUMN_WIDTH = 260;
  const NOTES_GAP = 8;
  const NOTES_RIGHT_MARGIN = 10;
  
  // Create a fixed container on the far right for all notes
  const notesColumn = document.createElement("div");
  notesColumn.id = containerId;
  Object.assign(notesColumn.style, {
    position: "fixed",
    top: "10px",
    right: NOTES_RIGHT_MARGIN + "px",
    bottom: "10px",
    width: NOTES_COLUMN_WIDTH + "px",
    zIndex: 2147483640,
    display: "flex",
    flexDirection: "column",
    gap: NOTES_GAP + "px",
    overflowY: "auto",
    overflowX: "visible", // Allow scaled notes to overflow horizontally
    pointerEvents: "none",
    fontFamily: "system-ui, sans-serif",
    paddingLeft: "20px", // Extra space for scaled notes to expand into
    marginLeft: "-20px"
  });
  
  document.body.appendChild(notesColumn);
  
  // Function to bring a note to top
  function bringNoteToTop(noteIdx) {
    const allNotes = notesColumn.querySelectorAll(".bnt-anchored-note");
    allNotes.forEach(note => {
      const color = note.dataset.bntColor || "#888";
      if (parseInt(note.dataset.bntNoteIdx) === noteIdx) {
        note.style.zIndex = "2147483645"; // Below note modal
        note.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } else {
        note.style.zIndex = "2147483638";
        note.style.transform = "";
        note.style.boxShadow = `0 4px 12px rgba(0,0,0,0.2), inset 0 0 0 1px rgba(255,255,255,0.3)`;
        note.style.border = `3px solid ${color}`;
      }
    });
  }
  
  // Navigation state
  let currentFocusIdx = notes.length - 1;
  
  // Create individual note boxes stacked in the column
  notes.forEach((n, i) => {
    const color = getColor(i);
    const isNew = i === notes.length - 1;
    const noteText = (n.note || "").trim();
    const textPreview = (n.selected_text || "").substring(0, 35);
    
    // Find highlight element - check existing highlights first
    let highlightEl = null;
    let needsHighlight = false;
    const allHighlights = document.querySelectorAll("[data-bnt-highlight]");
    for (const h of allHighlights) {
      const indices = h.dataset.bntHighlight.split(",").map(Number);
      if (indices.includes(i)) {
        highlightEl = h;
        break;
      }
    }
    if (!highlightEl) {
      highlightEl = findContainingElement(n.selected_text);
      needsHighlight = true; // This element needs to be highlighted
    }
    
    // Apply highlight to new notes' containing elements
    if (highlightEl && needsHighlight && isNew) {
      const existingIndices = highlightEl.dataset.bntHighlight 
        ? highlightEl.dataset.bntHighlight.split(",").map(Number) 
        : [];
      existingIndices.push(i);
      highlightEl.dataset.bntHighlight = existingIndices.join(",");
      highlightEl.style.background = color.bg;
      highlightEl.style.cursor = "pointer";
      highlightEl.style.transition = "all 0.25s cubic-bezier(0.4, 0, 0.2, 1)";
    }
    
    // Create note element with light, semi-transparent background (30% opaque)
    const noteBox = document.createElement("div");
    noteBox.className = "bnt-anchored-note";
    noteBox.dataset.bntNoteIdx = i;
    noteBox.dataset.bntColor = color.solid;
    
    // Use 30% opaque version of the color for background
    const bgColor = color.bg.replace(/0\.\d+\)/, "0.3)");
    
    Object.assign(noteBox.style, {
      background: bgColor,
      color: "#222",
      border: `3px solid ${color.solid}`,
      borderRadius: "10px",
      boxShadow: isNew ? `0 8px 24px ${color.solid}80, 0 0 15px ${color.solid}60` : `0 4px 12px rgba(0,0,0,0.2), inset 0 0 0 1px rgba(255,255,255,0.3)`,
      fontSize: "12px",
      pointerEvents: "auto",
      flexShrink: "0",
      transition: "all 0.25s cubic-bezier(0.4, 0, 0.2, 1)",
      zIndex: isNew ? "2147483645" : "2147483638",
      backdropFilter: "blur(8px)",
      transformOrigin: "right center" // Scale from right side to avoid clipping
    });
    
    // Note header
    const noteHeader = document.createElement("div");
    Object.assign(noteHeader.style, {
      display: "flex",
      alignItems: "center",
      gap: "5px",
      padding: "6px 8px",
      borderBottom: noteText ? `1px solid ${color.solid}40` : "none",
      cursor: "pointer"
    });
    noteHeader.innerHTML = `
      <span style="width:10px;height:10px;border-radius:50%;background:${color.solid};flex-shrink:0;border:2px solid rgba(255,255,255,0.8);box-shadow:0 0 4px ${color.solid};"></span>
      <span style="font-size:10px;color:#222;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;">
        ${isNew ? "🆕 " : ""}${textPreview}${textPreview.length < (n.selected_text || "").length ? "..." : ""}
      </span>
    `;
    noteBox.appendChild(noteHeader);
    
    // Note content
    if (noteText) {
      const noteContent = document.createElement("div");
      Object.assign(noteContent.style, {
        padding: "6px 8px",
        whiteSpace: "pre-wrap",
        lineHeight: "1.35",
        color: "#222",
        maxHeight: "100px",
        overflowY: "auto",
        fontSize: "11px",
        fontWeight: "500"
      });
      noteContent.textContent = noteText;
      noteBox.appendChild(noteContent);
    }
    
    notesColumn.appendChild(noteBox);
    
    // Click on note header to scroll to highlighted element
    noteHeader.addEventListener("click", () => {
      bringNoteToTop(i);
      currentFocusIdx = i;
      if (highlightEl) {
        highlightEl.scrollIntoView({ behavior: "smooth", block: "center" });
        highlightEl.style.outline = `4px solid ${color.solid}`;
        highlightEl.style.outlineOffset = "3px";
        highlightEl.style.boxShadow = `0 0 20px ${color.solid}, 0 0 40px ${color.solid}50`;
        highlightEl.style.transform = "scale(1.02)";
        setTimeout(() => {
          highlightEl.style.outline = "";
          highlightEl.style.outlineOffset = "";
          highlightEl.style.boxShadow = "";
          highlightEl.style.transform = "";
        }, 1500);
      }
    });
    
    // Hover effects with dramatic animations
    noteBox.addEventListener("mouseenter", () => {
      bringNoteToTop(i);
      currentFocusIdx = i;
      noteBox.style.transform = "scale(1.08)";
      noteBox.style.boxShadow = `0 8px 30px ${color.solid}80, 0 0 20px ${color.solid}60, inset 0 0 0 1px rgba(255,255,255,0.5)`;
      noteBox.style.border = `4px solid ${color.solid}`;
      if (highlightEl) {
        highlightEl.style.outline = `4px solid ${color.solid}`;
        highlightEl.style.outlineOffset = "3px";
        highlightEl.style.boxShadow = `0 0 15px ${color.solid}, 0 0 30px ${color.solid}50`;
        highlightEl.style.transform = "scale(1.01)";
      }
    });
    noteBox.addEventListener("mouseleave", () => {
      noteBox.style.transform = "";
      noteBox.style.boxShadow = `0 4px 12px rgba(0,0,0,0.2), inset 0 0 0 1px rgba(255,255,255,0.3)`;
      noteBox.style.border = `3px solid ${color.solid}`;
      if (highlightEl) {
        highlightEl.style.outline = "";
        highlightEl.style.outlineOffset = "";
        highlightEl.style.boxShadow = "";
        highlightEl.style.transform = "";
      }
    });
    
    // Add hover handlers to highlight element with dramatic effects
    if (highlightEl) {
      highlightEl.style.transition = "all 0.25s cubic-bezier(0.4, 0, 0.2, 1)";
      
      highlightEl.addEventListener("mouseenter", () => {
        bringNoteToTop(i);
        currentFocusIdx = i;
        highlightEl.style.outline = `4px solid ${color.solid}`;
        highlightEl.style.outlineOffset = "3px";
        highlightEl.style.boxShadow = `0 0 15px ${color.solid}, 0 0 30px ${color.solid}50`;
        highlightEl.style.transform = "scale(1.01)";
        noteBox.style.transform = "scale(1.08)";
        noteBox.style.boxShadow = `0 8px 30px ${color.solid}80, 0 0 20px ${color.solid}60, inset 0 0 0 1px rgba(255,255,255,0.5)`;
        noteBox.style.border = `4px solid ${color.solid}`;
      });
      highlightEl.addEventListener("mouseleave", () => {
        highlightEl.style.outline = "";
        highlightEl.style.outlineOffset = "";
        highlightEl.style.boxShadow = "";
        highlightEl.style.transform = "";
        noteBox.style.transform = "";
        noteBox.style.boxShadow = `0 4px 12px rgba(0,0,0,0.2), inset 0 0 0 1px rgba(255,255,255,0.3)`;
        noteBox.style.border = `3px solid ${color.solid}`;
      });
    }
    
    // Fade out "new" highlight
    if (isNew) {
      setTimeout(() => {
        noteBox.style.boxShadow = `0 4px 12px rgba(0,0,0,0.2), inset 0 0 0 1px rgba(255,255,255,0.3)`;
      }, 1500);
    }
  });
}

// Injects the floating replay widget (used when navigating to a new page during replay)
function injectFloatingReplayWidget(sessionId, total, currentIndex) {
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
  
  // Following behavior
  let isFollowing = true;
  let lastMouseX = window.innerWidth / 2;
  let lastMouseY = window.innerHeight / 2;
  let speedUpTime = 0;
  let wasSlowOrStopped = true;
  const followDistance = 150;
  const speedThreshold = 5;
  const followDelay = 500;
  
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
    let x = mx + followDistance;
    let y = my - 50;
    
    if (x + widget.offsetWidth + 20 > window.innerWidth) {
      x = mx - followDistance - widget.offsetWidth;
    }
    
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
    
    if (speed < speedThreshold) {
      wasSlowOrStopped = true;
      speedUpTime = 0;
    } else if (wasSlowOrStopped) {
      speedUpTime = now;
      wasSlowOrStopped = false;
    }
    
    if (isFollowing) {
      if (wasSlowOrStopped || (now - speedUpTime >= followDelay)) {
        positionWidget(e.clientX, e.clientY);
      }
    }
  }
  
  document.addEventListener("mousemove", onMouseMove);
  
  widget.addEventListener("mouseenter", () => {
    isFollowing = false;
    updateWidgetState();
  });
  
  widget.addEventListener("mouseleave", () => {
    isFollowing = true;
    updateWidgetState();
  });
  
  // Drag functionality
  const header = document.getElementById("bnt-widget-header");
  let isDragging = false;
  let dragOffsetX = 0;
  let dragOffsetY = 0;
  
  header.addEventListener("mousedown", (e) => {
    if (e.target.id === "bnt-widget-close") return;
    isDragging = true;
    isFollowing = false;
    updateWidgetState();
    const rect = widget.getBoundingClientRect();
    dragOffsetX = e.clientX - rect.left;
    dragOffsetY = e.clientY - rect.top;
    header.style.cursor = "grabbing";
  });
  
  document.addEventListener("mousemove", (e) => {
    if (!isDragging) return;
    let x = e.clientX - dragOffsetX;
    let y = e.clientY - dragOffsetY;
    x = Math.max(0, Math.min(x, window.innerWidth - widget.offsetWidth));
    y = Math.max(0, Math.min(y, window.innerHeight - widget.offsetHeight));
    widget.style.left = x + "px";
    widget.style.top = y + "px";
    widget.style.right = "auto";
  });
  
  document.addEventListener("mouseup", () => {
    if (isDragging) {
      isDragging = false;
      header.style.cursor = "grab";
    }
  });
  
  // Button handlers
  document.getElementById("bnt-widget-prev").addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "floatingReplayPrev" });
  });
  
  document.getElementById("bnt-widget-next").addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "floatingReplayNext" });
  });
  
  document.getElementById("bnt-widget-close").addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "floatingCloseReplay" });
    widget.remove();
  });
  
  // Listen for updates
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "updateFloatingWidget") {
      const counter = document.getElementById("bnt-widget-counter");
      if (counter) {
        counter.textContent = `${msg.index + 1}/${msg.total}`;
      }
    }
  });
  
  updateWidgetState();
}

chrome.runtime.onInstalled.addListener(async () => {
  // On fresh install, reset session status to stopped
  const { sessionStatus } = await chrome.storage.local.get(["sessionStatus"]);
  // Only reset if no status exists (fresh install)
  if (!sessionStatus) {
    await chrome.storage.local.set({ sessionStatus: "stopped" });
  }
  updateBadge();
});

chrome.runtime.onStartup.addListener(() => {
  updateBadge();
});

// Update badge whenever storage changes
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.sessionStatus) {
    updateBadge();
  }
});

async function updateBadge() {
  const { sessionStatus } = await chrome.storage.local.get(["sessionStatus"]);
  const status = sessionStatus || "stopped";
  
  if (status === "running") {
    chrome.action.setBadgeText({ text: "REC" });
    chrome.action.setBadgeBackgroundColor({ color: "#e53e3e" }); // red
  } else if (status === "paused") {
    chrome.action.setBadgeText({ text: "||" });
    chrome.action.setBadgeBackgroundColor({ color: "#d69e2e" }); // orange
  } else {
    chrome.action.setBadgeText({ text: "" });
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "updateBadge") {
    updateBadge();
    sendResponse({});
    return true;
  }
  
  if (msg.type === "replayNext") {
    // Forward to replay window if open
    chrome.runtime.sendMessage({ type: "replayNext" }).catch(() => {});
    sendResponse({});
    return true;
  }
  
  // Floating widget replay controls
  if (msg.type === "floatingReplayNext" || msg.type === "floatingReplayPrev" || msg.type === "floatingReplayGoTo") {
    (async () => {
      try {
        const data = await chrome.storage.local.get(["replayActivities", "replayIndex", "replayIndexes", "currentSessionId", "serverBaseUrl"]);
        const activities = data.replayActivities || [];
        const sessionId = data.currentSessionId || "";
        const indexes = data.replayIndexes || {};
        const serverBaseUrl = (data.serverBaseUrl || "http://127.0.0.1:8500").replace(/\/+$/, "");
        let index = typeof data.replayIndex === "number" ? data.replayIndex : -1;
        
        if (activities.length === 0) {
          sendResponse({ error: "No activities loaded" });
          return;
        }
        
        // Calculate new index
        if (msg.type === "floatingReplayNext") {
          index = index < 0 ? 0 : index + 1;
        } else if (msg.type === "floatingReplayPrev") {
          index = index - 1;
        } else if (msg.type === "floatingReplayGoTo" && typeof msg.step === "number") {
          index = msg.step - 1; // Convert 1-based to 0-based
        }
        
        if (index < 0 || index >= activities.length) {
          sendResponse({ error: "No more activities" });
          return;
        }
        
        // Save new index (both globally and per-session)
        const updatedIndexes = { ...indexes, [sessionId]: index };
        await chrome.storage.local.set({ replayIndex: index, replayIndexes: updatedIndexes });
        
        // Get the activity
        const act = activities[index];
        
        // Get active tab and perform replay
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab || !tab.id) {
          sendResponse({ error: "No active tab" });
          return;
        }
        
        // Check if current tab is restricted
        const tabUrl = tab.url || "";
        if (tabUrl.startsWith("chrome://") || tabUrl.startsWith("chrome-extension://") || 
            tabUrl.startsWith("about:") || tabUrl.startsWith("edge://")) {
          // Need to navigate to the activity URL in a new tab or this tab
          if (act.url) {
            await chrome.tabs.update(tab.id, { url: act.url });
            await new Promise(r => setTimeout(r, 2500));
          } else {
            sendResponse({ error: "Cannot replay on restricted page" });
            return;
          }
        }
        
        // Navigate to URL if different
        const currentUrl = tab.url ? tab.url.split("#")[0] : "";
        const targetUrl = act.url ? act.url.split("#")[0] : "";
        
        if (currentUrl !== targetUrl && act.url) {
          await chrome.tabs.update(tab.id, { url: act.url });
          // Wait for page load
          await new Promise(r => setTimeout(r, 2000));
        }
        
        // Fetch all activities for this URL from server
        let allUrlNotes = [];
        if (act.url && sessionId) {
          try {
            const urlParam = encodeURIComponent(act.url.split("#")[0]);
            const resp = await fetch(`${serverBaseUrl}/sessions/${encodeURIComponent(sessionId)}/activities?url=${urlParam}`);
            if (resp.ok) {
              const data = await resp.json();
              allUrlNotes = data.activities || [];
            }
          } catch (e) {
            // If server fetch fails, fall back to filtering local activities
            allUrlNotes = activities.filter(a => (a.url || "").split("#")[0] === targetUrl);
          }
        } else {
          // Fall back to filtering local activities
          allUrlNotes = activities.filter(a => (a.url || "").split("#")[0] === targetUrl);
        }
        
        // Inject replay script with all URL notes
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: executeReplayOnPage,
          args: [act, index, activities.length, allUrlNotes]
        });
        
        // Re-inject floating widget (in case page changed)
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: injectFloatingReplayWidget,
          args: [sessionId, activities.length, index]
        });
        
        sendResponse({ success: true });
      } catch (e) {
        sendResponse({ error: e.message });
      }
    })();
    return true;
  }

  // Close replay from floating control bar
  if (msg.type === "floatingCloseReplay") {
    (async () => {
      try {
        // Clear replay state
        await chrome.storage.local.remove(["replaySessionId", "replayActivities", "replayIndex"]);
        
        // Remove the notes panel from the active tab
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab && tab.id && tab.url && !tab.url.startsWith("chrome://")) {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => {
              // Remove notes panel
              const panel = document.getElementById("bnt-replay-notes-panel");
              if (panel) panel.remove();
              
              // Remove all highlights
              document.querySelectorAll("[data-bnt-highlight]").forEach(el => {
                el.style.backgroundColor = "";
                el.style.outline = "";
                el.style.outlineOffset = "";
                el.style.boxShadow = "";
                el.style.transition = "";
                delete el.dataset.bntHighlight;
              });
              
              // Remove mark elements
              document.querySelectorAll("mark.bnt-replay-highlight").forEach(mark => {
                const parent = mark.parentNode;
                while (mark.firstChild) {
                  parent.insertBefore(mark.firstChild, mark);
                }
                mark.remove();
              });
            }
          });
        }
        
        sendResponse({ success: true });
      } catch (e) {
        sendResponse({ error: e.message });
      }
    })();
    return true;
  }

  if (msg.type === "importPdfToServer" && msg.url) {
    (async () => {
      const { serverBaseUrl } = await chrome.storage.local.get(["serverBaseUrl"]);
      const baseUrl = (msg.serverBaseUrl || serverBaseUrl || "http://127.0.0.1:8500").replace(/\/+$/, "");

      try {
        // Health check
        const healthR = await fetch(`${baseUrl}/health`);
        if (!healthR.ok) {
          sendResponse({ error: `Server not responding at ${baseUrl} (status ${healthR.status}).` });
          return;
        }
        const healthData = await healthR.json();
        if (healthData.identity !== "browser_note_taker") {
          sendResponse({ error: `Wrong server at ${baseUrl}. Expected identity: browser_note_taker` });
          return;
        }

        // Fetch PDF bytes from the tab URL (works for http(s); file:// may work if user enabled file access)
        let pdfResp;
        try {
          pdfResp = await fetch(msg.url);
        } catch (e) {
          sendResponse({
            error:
              `Could not read PDF from ${msg.url}.\n` +
              `If this is a local PDF, Chrome may block extensions from reading it.\n` +
              `Workaround: open ${baseUrl}/pdf-viewer and upload the PDF manually.`
          });
          return;
        }

        if (!pdfResp.ok) {
          sendResponse({ error: `Failed to read PDF (${pdfResp.status}): ${msg.url}` });
          return;
        }

        const blob = await pdfResp.blob();
        const filename = (() => {
          try {
            const u = new URL(msg.url);
            const parts = u.pathname.split("/");
            return decodeURIComponent(parts[parts.length - 1] || "document.pdf");
          } catch {
            return "document.pdf";
          }
        })();

        const form = new FormData();
        form.append("file", blob, filename.endsWith(".pdf") ? filename : `${filename}.pdf`);

        const up = await fetch(`${baseUrl}/pdfs`, { method: "POST", body: form });
        if (!up.ok) {
          const t = await up.text();
          sendResponse({ error: `Upload failed (${up.status}): ${t || up.statusText}` });
          return;
        }
        const j = await up.json();

        // Persist mapping so manual PDF activities can reference it
        const { pdfImports } = await chrome.storage.local.get(["pdfImports"]);
        const next = { ...(pdfImports || {}) };
        next[msg.url] = {
          pdf_id: j.pdf_id,
          server_path: j.path, // "/pdfs/<id>"
          server_base: baseUrl,
          imported_at: new Date().toISOString()
        };
        await chrome.storage.local.set({ pdfImports: next });

        sendResponse({ success: true, pdf_id: j.pdf_id, path: j.path, baseUrl });
      } catch (e) {
        sendResponse({ error: `Import failed: ${e.message || String(e)}` });
      }
    })();

    return true;
  }
  
  if (msg.type !== "recordActivity" || !msg.payload) {
    sendResponse({ error: "Invalid message" });
    return true;
  }

  (async () => {
    const { serverBaseUrl, currentSessionId, sessionStatus, replaySessionId } = await chrome.storage.local.get([
      "serverBaseUrl",
      "currentSessionId",
      "sessionStatus",
      "replaySessionId"
    ]);
    const baseUrl = serverBaseUrl || "http://127.0.0.1:8500";
    
    // During replay, use the replay session; otherwise use the current recording session
    const targetSessionId = replaySessionId || currentSessionId;
    
    if (!targetSessionId) {
      sendResponse({ error: "No session selected. Open the extension and create or pick a session." });
      return;
    }
    
    // Allow notes during recording OR during replay
    const isRecording = sessionStatus === "running";
    const isReplaying = !!replaySessionId;
    
    if (!isRecording && !isReplaying) {
      sendResponse({ error: "Session is not recording or replaying. Open the extension to start." });
      return;
    }

    try {
      // Check server health first
      const healthR = await fetch(`${baseUrl}/health`);
      if (!healthR.ok) {
        sendResponse({ error: `Server not responding at ${baseUrl}. Status: ${healthR.status}. Make sure the server is running.` });
        return;
      }
      const healthData = await healthR.json();
      if (healthData.identity !== "browser_note_taker") {
        sendResponse({ error: `Wrong server at ${baseUrl}. Expected identity: browser_note_taker` });
        return;
      }
      
      // IMPORTANT: Client-side de-dup removed.
      // The server performs a simple "consecutive identical line" de-dup now.
      
      // Send activity
      const r = await fetch(
        `${baseUrl}/sessions/${encodeURIComponent(targetSessionId)}/activities`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(msg.payload)
        }
      );
      
      if (!r.ok) {
        const t = await r.text();
        sendResponse({ 
          error: `Server error (${r.status}): ${t || r.statusText}\nSession: ${targetSessionId}\nURL: ${baseUrl}` 
        });
        return;
      }
      
      sendResponse({ success: true, message: "Activity added successfully" });
      
      // Refresh notes panel on the page if replay is active
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab && tab.id && tab.url && !tab.url.startsWith("chrome://")) {
          const notesPanelExists = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => !!document.getElementById("bnt-replay-notes-panel")
          });
          
          if (notesPanelExists?.[0]?.result) {
            // Fetch updated notes for this URL
            const tabUrl = tab.url.split("#")[0];
            const urlParam = encodeURIComponent(tabUrl);
            const resp = await fetch(`${baseUrl}/sessions/${encodeURIComponent(targetSessionId)}/activities?url=${urlParam}`);
            if (resp.ok) {
              const data = await resp.json();
              const allUrlNotes = data.activities || [];
              
              // Get current replay state for control bar
              const replayState = await chrome.storage.local.get(["replayIndex", "replayActivities"]);
              const replayIndex = replayState.replayIndex || 0;
              const replayTotal = (replayState.replayActivities || []).length;
              
              // Refresh the notes panel with control bar
              await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                func: refreshNotesPanel,
                args: [allUrlNotes, replayIndex, replayTotal]
              });
            }
          }
        }
      } catch (e) {
        // Ignore refresh errors - not critical
      }
    } catch (e) {
      if (e.message.includes("Failed to fetch") || e.message.includes("NetworkError")) {
        sendResponse({ 
          error: `Network error: Cannot reach server at ${baseUrl}.\nCheck:\n1. Server is running\n2. Correct URL\n3. No firewall blocking` 
        });
      } else {
        sendResponse({ error: `Failed to send activity: ${e.message}` });
      }
    }
  })();

  return true;
});
