// content/immersive.js — the Alt+A immersive bilingual page: paragraph scanning, streamed translation, the floating
// bar, and the "annotate hard words" labels with their known / undo handling.
// Loaded as a content script before content.js. It only defines a factory on globalThis.BiliContent.immersive: nothing
// here touches the page, registers a listener or calls a chrome API until content.js calls create(ctx).
(function (root) {
  "use strict";

  const IMM_BAR_ID = "bili-index-imm-bar";

  /**
   * ctx (what the immersive page needs from content.js, all read-only):
   *   tr(key, ...args)             the UI string for the current language
   *   fromReader(event)            true for the reader's own click or key press (see content.js)
   *   drawOnNextFrame, cancelFrameJob, setOnlyText   the per-frame text drawing helpers
   *   nameFromTitle                the model name shown for a backend model title
   *   PANEL_ID, STUDY_PANEL_ID, SNIP_MASK_ID         ids of the page elements the translation must skip
   *   MAX_LEN                      the longest text sent in one request
   * Returns { toggleImmersivePage, stopImmersivePage, ensureImmBar, onAnnotateKnownChanged,
   *           getImmBar, setImmBar, isImmActive }.
   */
  function create(ctx) {
    const {
      tr, fromReader, drawOnNextFrame, cancelFrameJob, setOnlyText, nameFromTitle, PANEL_ID, STUDY_PANEL_ID, SNIP_MASK_ID, MAX_LEN
    } = ctx;

    const IMM_BLOCK_SELECTOR = "p, li, h1, h2, h3, h4, h5, h6, blockquote, figcaption, dd, td";
    const IMM_SKIP_ANCESTOR =
      "pre, code, script, style, noscript, svg, math, canvas, textarea, input, select, button, nav, footer, [contenteditable='true'], [translate='no'], .notranslate, #" +
      PANEL_ID +
      ", #" +
      STUDY_PANEL_ID +
      ", #" +
      IMM_BAR_ID +
      ", #" +
      SNIP_MASK_ID;
    const IMM_MAX_CONCURRENCY = 2;
    const IMM_MAX_BATCH_ITEMS = 4;
    const IMM_MAX_BATCH_CHARS = 960;
    const IMM_RESCAN_SETTLE_MS = 260;
    const IMM_RESCAN_MAX_WAIT_MS = 2000;
    // The browser re-checks every observed paragraph on each frame that scrolls or changes layout, so
    // a page with thousands of paragraphs pays for all of them on every frame. Only this many waiting
    // paragraphs, the ones nearest the viewport, are observed; the choice is renewed after scrolling.
    const IMM_MAX_OBSERVED = 400;
    const IMM_REOBSERVE_MS = 150;
    // How often a translation the page removed is put back before the paragraph is left alone.
    const IMM_MAX_RESTORES = 3;

    let immActive = false;
    let immViewMode = "bilingual"; // "bilingual" | "target-only"
    let immModelOverride = ""; // "" uses options immersiveModel (default 2B); toggles 2B <-> 9B
    let immResolvedModel = "Index-Translate-2B";
    let immModelSwitch = true; // false when the backend has no model to choose (DeepLX API format)
    let immTargetLang = "中文";
    let immBar = null;
    let immStatusEl = null;
    let immModeBtn = null;
    let immModelBtn = null;

    // "Annotate hard words only" mode. immAnnotateAvail comes from the background (feature switched on and
    // the backend supports it); immAnnotate is the mode currently in use and defaults to on when available.
    const IMM_ANNOTATE_LANGS = ["zh", "en", "es"];
    const IMM_NOTICE_UNDO_MS = 6000;
    const IMM_NOTICE_ERROR_MS = 4000;
    const newImmKeySets = () => ({ zh: new Set(), en: new Set(), es: new Set() });
    let immAnnotateAvail = false;
    let immAnnotate = false;
    let immAnnotBtn = null;
    let immNoticeEl = null;
    let immNoticeTimer = null;
    let immNoticeEntry = null; // the undo entry the floating bar currently offers
    let immAnnotatedKeys = newImmKeySets(); // keys shown as a label on this page
    let immKnownKeys = newImmKeySets(); // keys marked as known while this page is open
    const immStash = new Map(); // "lang|key" -> [{ rec, note }] labels taken off the page, for undo
    const immPendingMarks = new Set(); // "lang|key" with a mark or undo request in flight
    let immGen = 0; // bumped on stop/restart so late replies leave the new page alone
    let immOpenNote = null; // { tag, known } the label whose "known" button is open

    let immIntersectionObs = null;
    let immMutationObs = null;
    let immMutationTimer = null;
    let immMutationSince = 0; // when the oldest change that still waits for a rescan was seen
    let immObserved = new Set(); // elements the intersection observer is watching
    let immObserveOverflow = false; // more paragraphs are waiting than are being observed
    let immReobserveTimer = null;
    const immChanged = new Set(); // records whose paragraph the page has modified since it was recorded
    let immTotalCount = 0;
    let immDoneCount = 0;
    let immInFlight = 0;
    const immQueue = [];
    const immActivePorts = new Set();
    const immRecords = new Map(); // hostEl -> { source, span, state: "observed"|"queued"|"running"|"done" }

    function ensureImmBar() {
      if (immBar && document.documentElement.contains(immBar)) return immBar;

      immBar = document.createElement("div");
      immBar.id = IMM_BAR_ID;
      immBar.setAttribute("data-bit-imm", "1");

      const dot = document.createElement("span");
      dot.className = "bit-imm-dot";

      immStatusEl = document.createElement("span");
      immStatusEl.className = "bit-imm-status";
      immStatusEl.textContent = tr("imm.title");

      immNoticeEl = document.createElement("span");
      immNoticeEl.className = "bit-imm-notice";
      immNoticeEl.setAttribute("role", "status");
      immNoticeEl.setAttribute("aria-live", "polite");

      immAnnotBtn = document.createElement("button");
      immAnnotBtn.className = "bit-imm-annot-btn";
      immAnnotBtn.type = "button";
      immAnnotBtn.title = tr("imm.annotateTitle");
      immAnnotBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!fromReader(e)) return;
        immAnnotate = !immAnnotate;
        if (immAnnotate) immViewMode = "bilingual"; // target-only would hide the source text
        syncImmModeUi();
        syncImmBar();
        if (immActive) restartImmersiveWithNewModel();
      });

      immModeBtn = document.createElement("button");
      immModeBtn.className = "bit-imm-btn";
      immModeBtn.type = "button";
      immModeBtn.title = tr("imm.modeTitle");
      immModeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!fromReader(e)) return;
        immViewMode = immViewMode === "bilingual" ? "target-only" : "bilingual";
        syncImmModeUi();
      });

      immModelBtn = document.createElement("button");
      immModelBtn.className = "bit-imm-btn";
      immModelBtn.type = "button";
      immModelBtn.title = tr("imm.modelTitle");
      immModelBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!fromReader(e)) return;
        const curIs9B = /9b/i.test(immModelOverride || immResolvedModel);
        immModelOverride = curIs9B ? "Index-Translate-2B" : "Index-Translate-9B";
        immResolvedModel = immModelOverride;
        syncImmBar();
        // Re-translate current immersive blocks cleanly with the newly chosen model
        if (immActive) {
          restartImmersiveWithNewModel();
        }
      });

      const closeBtn = document.createElement("button");
      closeBtn.className = "bit-imm-close";
      closeBtn.type = "button";
      closeBtn.title = tr("imm.closeTitle");
      nameFromTitle(closeBtn);
      closeBtn.textContent = "\u00d7";
      closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!fromReader(e)) return;
        stopImmersivePage();
      });

      ["mousedown", "mouseup", "click", "dblclick"].forEach((ev) => {
        immBar.addEventListener(ev, (e) => e.stopPropagation());
      });

      immBar.appendChild(dot);
      immBar.appendChild(immStatusEl);
      immBar.appendChild(immNoticeEl);
      immBar.appendChild(immAnnotBtn);
      immBar.appendChild(immModeBtn);
      immBar.appendChild(immModelBtn);
      immBar.appendChild(closeBtn);
      document.documentElement.appendChild(immBar);
      syncImmModeUi();
      syncImmBar();
      return immBar;
    }

    function syncImmModeUi() {
      // Annotation keeps the source text; target-only would hide it.
      if (immViewMode === "target-only" && !immAnnotate) {
        document.documentElement.setAttribute("data-bit-imm-mode", "target-only");
        if (immModeBtn) {
          immModeBtn.setAttribute("data-active", "");
          immModeBtn.textContent = tr("imm.targetOnly");
        }
      } else {
        document.documentElement.removeAttribute("data-bit-imm-mode");
        if (immModeBtn) {
          immModeBtn.removeAttribute("data-active");
          immModeBtn.textContent = tr("imm.bilingual");
        }
      }
    }

    function syncImmBar() {
      if (!immBar) return;
      const busy = immInFlight > 0 || immQueue.length > 0;
      immBar.setAttribute("data-busy", busy ? "1" : "0");
      if (immStatusEl) {
        if (immTotalCount === 0) {
          immStatusEl.textContent = tr("imm.none");
        } else if (busy) {
          immStatusEl.textContent = tr("imm.busy", immDoneCount, immTotalCount);
        } else {
          immStatusEl.textContent = tr("imm.ready", immDoneCount, immTotalCount);
        }
      }
      if (immAnnotBtn) {
        immAnnotBtn.style.display = immAnnotateAvail ? "" : "none";
        immAnnotBtn.textContent = immAnnotate ? tr("imm.annotate") : tr("imm.translate");
        if (immAnnotate) immAnnotBtn.setAttribute("data-active", "");
        else immAnnotBtn.removeAttribute("data-active");
      }
      if (immModeBtn) immModeBtn.style.display = immAnnotate ? "none" : "";
      if (immModelBtn) {
        immModelBtn.style.display = immModelSwitch && !immAnnotate ? "" : "none";
        const m = immModelOverride || immResolvedModel || "Index-Translate-2B";
        const shortLabel = m.replace(/^Index-Translate-/i, "").replace(/-A3B$/i, "");
        immModelBtn.textContent = shortLabel;
        if (/9b|35b/i.test(shortLabel)) immModelBtn.setAttribute("data-active", "");
        else immModelBtn.removeAttribute("data-active");
      }
    }

    // Extract clean text while wrapping inline <code>foo</code> in backticks so instTrans preserves identifiers
    function extractBlockSourceText(el) {
      let out = "";
      const walk = (node) => {
        if (!node) return;
        if (node.nodeType === 3) {
          out += node.nodeValue || "";
          return;
        }
        if (node.nodeType !== 1) return;
        if (node.hasAttribute("data-bit-imm")) return;
        const tag = node.tagName.toLowerCase();
        if (tag === "script" || tag === "style" || tag === "noscript" || tag === "svg" || tag === "math" || tag === "button") {
          return;
        }
        if (tag === "br") {
          out += "\n";
          return;
        }
        if (tag === "code" && !node.querySelector("pre")) {
          const codeTxt = (node.textContent || "").trim();
          if (codeTxt && !codeTxt.includes("`") && codeTxt.length <= 100) {
            out += " `" + codeTxt + "` ";
            return;
          }
        }
        for (let c = node.firstChild; c; c = c.nextSibling) {
          walk(c);
        }
      };
      walk(el);
      return out.replace(/[ \t\f\v]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    }

    function isAlreadyTargetLanguage(text) {
      // Only skip Chinese-dominant paragraphs when target is Chinese AND there is zero Japanese Kana
      const t = String(immTargetLang || "中文");
      const tgtIsZh = t === "中文" || t === "简体中文" || /^zh/i.test(t) || /chinese/i.test(t);
      if (!tgtIsZh) return false;
      if (/[\u3040-\u30ff]/.test(text)) return false; // Japanese Kana present -> definitely translate!
      const letters = text.match(/[\p{L}\p{N}]/gu) || [];
      if (letters.length === 0) return true;
      const han = text.match(/[\u4e00-\u9fff]/g) || [];
      return han.length / letters.length > 0.65;
    }

    function isEligibleBlock(el) {
      if (!el || el.nodeType !== 1) return false;
      if (immRecords.has(el) || el.hasAttribute("data-bit-imm")) return false;
      if (el.closest(IMM_SKIP_ANCESTOR)) return false;

      // Skip container blocks that hold nested block candidates (only translate leaf blocks)
      const nested = el.querySelector(IMM_BLOCK_SELECTOR);
      if (nested) return false;

      const rects = el.getClientRects();
      if (!rects || rects.length === 0) return false;

      const text = extractBlockSourceText(el);
      if (text.length < 4 || text.length > MAX_LEN) return false;
      // Skip pure numbers, punctuation, or raw URLs
      if (!/\p{L}/u.test(text)) return false;
      if (/^https?:\/\/\S+$/i.test(text)) return false;
      if (isAlreadyTargetLanguage(text)) return false;

      return text;
    }

    function scanAndObserveBlocks(root) {
      if (!immActive || !immIntersectionObs) return;
      const scope = root && root.querySelectorAll ? root : document.body;
      if (!scope) return;

      const candidates = scope.matches && scope.matches(IMM_BLOCK_SELECTOR)
        ? [scope, ...scope.querySelectorAll(IMM_BLOCK_SELECTOR)]
        : Array.from(scope.querySelectorAll(IMM_BLOCK_SELECTOR));

      const vh = window.innerHeight || 800;
      const immediate = [];

      for (let i = 0; i < candidates.length; i++) {
        const el = candidates[i];
        const source = isEligibleBlock(el);
        if (!source) continue;

        const rec = { source: source, el: el, span: null, state: "observed" };
        immRecords.set(el, rec);
        immTotalCount++;

        const r = el.getBoundingClientRect();
        if (r.bottom >= -120 && r.top <= vh + 260) immediate.push(rec);
      }

      // Enqueue immediately visible viewport blocks in reading order
      for (const rec of immediate) {
        enqueueImmRecord(rec);
      }
      refreshImmObserved();
      syncImmBar();
      pumpImmQueue();
    }

    // Observes the waiting paragraphs: all of them while there are few, otherwise the IMM_MAX_OBSERVED
    // nearest the viewport. Paragraphs that are no longer chosen stop being observed.
    function refreshImmObserved() {
      if (!immActive || !immIntersectionObs) return;
      let waiting = [];
      for (const rec of immRecords.values()) {
        if (rec.state === "observed") waiting.push(rec);
      }

      immObserveOverflow = waiting.length > IMM_MAX_OBSERVED;
      if (immObserveOverflow) {
        const mid = (window.innerHeight || 800) / 2;
        for (const rec of waiting) {
          const r = rec.el.getBoundingClientRect();
          // Hidden since it was recorded: it cannot come into view by scrolling, so it goes last.
          if (r.width === 0 && r.height === 0) rec.distance = Infinity;
          else rec.distance = r.bottom < mid ? mid - r.bottom : r.top > mid ? r.top - mid : 0;
        }
        waiting.sort((a, b) => a.distance - b.distance);
        waiting = waiting.slice(0, IMM_MAX_OBSERVED);
      }

      const next = new Set();
      for (const rec of waiting) next.add(rec.el);
      for (const el of immObserved) {
        if (!next.has(el)) immIntersectionObs.unobserve(el);
      }
      for (const el of next) {
        if (!immObserved.has(el)) immIntersectionObs.observe(el);
      }
      immObserved = next;
    }

    // Scrolling (the page or a scrollable area in it) and resizing move other paragraphs near the
    // viewport. This only matters while some waiting paragraphs are not observed.
    function onImmViewportMoved() {
      if (!immActive || !immObserveOverflow || immReobserveTimer) return;
      immReobserveTimer = setTimeout(() => {
        immReobserveTimer = null;
        refreshImmObserved();
      }, IMM_REOBSERVE_MS);
    }

    // Forgets a paragraph: it is no longer counted, observed, queued or drawn, and what was added to
    // it is removed. A batch that is still translating it finds the record gone and skips it.
    function dropImmRecord(rec) {
      immRecords.delete(rec.el);
      immChanged.delete(rec);
      cancelFrameJob(rec);
      if (immIntersectionObs && immObserved.delete(rec.el)) {
        try { immIntersectionObs.unobserve(rec.el); } catch (_) {}
      }
      const queued = immQueue.indexOf(rec);
      if (queued >= 0) immQueue.splice(queued, 1);
      immTotalCount = Math.max(0, immTotalCount - 1);
      if (rec.state === "done") immDoneCount = Math.max(0, immDoneCount - 1);
      if (rec.span) rec.span.remove();
      releaseImmShownKeys(rec);
      rec.el.removeAttribute("data-bit-imm-host");
      rec.el.removeAttribute("data-bit-imm-ready");
    }

    // The labels of a forgotten paragraph are gone, so their words may be annotated again where they
    // appear next. A key is shown by one paragraph at most (applyImmNotes skips keys already shown),
    // so no other record needs to be checked; a route change can forget thousands of records at once.
    function releaseImmShownKeys(rec) {
      if (!rec.shownKeys) return;
      const mine = rec.shownKeys;
      rec.shownKeys = null;
      for (const { lang, key } of mine) {
        immAnnotatedKeys[lang].delete(key);
      }
    }

    // Paragraphs the page has removed since they were recorded (route changes, virtual lists). Their
    // records would otherwise keep the detached nodes alive and stay in the total for as long as
    // Alt+A is on.
    function forgetDetachedImmRecords() {
      for (const rec of Array.from(immRecords.values())) {
        if (!rec.el.isConnected) dropImmRecord(rec);
      }
    }

    // Paragraphs the page modified after they were recorded. Once such a paragraph has been left
    // alone for the settle time: if its text is different, the record is dropped and the scan that
    // follows records and translates it again; if only the translation is gone (the page rebuilt the
    // paragraph with the same text), the translation is put back. Returns whether some paragraph is
    // still being modified and needs another look.
    function refreshChangedImmRecords() {
      const now = performance.now();
      let stillChanging = false;
      for (const rec of Array.from(immChanged)) {
        if (immRecords.get(rec.el) !== rec || !rec.el.isConnected) {
          immChanged.delete(rec);
          continue;
        }
        if (now - rec.changedAt < IMM_RESCAN_SETTLE_MS - 20) {
          stillChanging = true;
          continue;
        }
        immChanged.delete(rec);
        if (extractBlockSourceText(rec.el) !== rec.source) {
          dropImmRecord(rec);
          continue;
        }
        const shown = rec.span && rec.el.contains(rec.span);
        // A paragraph that was annotated has its labels put back; a paragraph whose labels were all
        // marked as known has nothing to put back.
        const hasContent = rec.notes ? rec.notes.length > 0 : Boolean(rec.translation);
        if (rec.state === "done" && hasContent && !shown && (rec.restores || 0) < IMM_MAX_RESTORES) {
          rec.restores = (rec.restores || 0) + 1;
          rec.span = null;
          if (rec.notes) drawImmNotes(rec, rec.notes);
          else drawImmSegment(rec, rec.translation, true);
        }
      }
      return stillChanging;
    }

    // Waits for the page to settle, but not forever: a page that keeps changing (a ticker, a chat, an
    // endless feed) would otherwise push the rescan back every time and never be scanned.
    function scheduleImmRescan() {
      const now = performance.now();
      if (!immMutationSince) immMutationSince = now;
      const wait = Math.max(0, Math.min(IMM_RESCAN_SETTLE_MS, immMutationSince + IMM_RESCAN_MAX_WAIT_MS - now));
      clearTimeout(immMutationTimer);
      immMutationTimer = setTimeout(() => {
        immMutationSince = 0;
        if (!immActive) return;
        forgetDetachedImmRecords();
        const stillChanging = refreshChangedImmRecords();
        scanAndObserveBlocks(document.body);
        if (stillChanging) scheduleImmRescan();
      }, wait);
    }

    function ensureImmSpan(rec) {
      if (rec.span && rec.el.contains(rec.span)) return rec.span;
      const cs = window.getComputedStyle(rec.el);
      const span = document.createElement("span");
      span.className = "bit-imm-block";
      span.setAttribute("data-bit-imm", "1");
      span.setAttribute("data-loading", "1");
      span.style.setProperty("--bit-host-fs", cs.fontSize || "15px");
      span.style.setProperty("--bit-host-fw", cs.fontWeight || "400");
      span.style.setProperty("--bit-host-color", cs.color || "inherit");
      span.textContent = "\u00b7\u00b7\u00b7";
      rec.el.setAttribute("data-bit-imm-host", "1");
      rec.el.appendChild(span);
      rec.span = span;
      return span;
    }

    function enqueueImmRecord(rec) {
      if (!immActive || !rec || rec.state !== "observed") return;
      rec.state = "queued";
      if (immIntersectionObs && immObserved.delete(rec.el)) {
        try { immIntersectionObs.unobserve(rec.el); } catch (_) {}
      }
      immQueue.push(rec);
    }

    function pumpImmQueue() {
      if (!immActive) return;

      while (immInFlight < IMM_MAX_CONCURRENCY && immQueue.length > 0) {
        const batch = [];
        let charSum = 0;

        while (immQueue.length > 0 && batch.length < IMM_MAX_BATCH_ITEMS) {
          const next = immQueue[0];
          if (!document.documentElement.contains(next.el)) {
            immQueue.shift();
            immTotalCount = Math.max(0, immTotalCount - 1);
            continue;
          }
          if (batch.length > 0 && charSum + next.source.length > IMM_MAX_BATCH_CHARS) {
            break;
          }
          immQueue.shift();
          next.state = "running";
          ensureImmSpan(next);
          batch.push(next);
          charSum += next.source.length;
        }

        if (batch.length > 0) {
          runImmBatch(batch);
        }
      }
      syncImmBar();
    }

    // A record is current while Alt+A is on and it is still the one registered for its element;
    // stopping or restarting drops every record, and nothing may be drawn for a dropped one.
    function isCurrentImmRecord(rec) {
      return immActive && Boolean(rec && rec.el) && immRecords.get(rec.el) === rec && rec.el.isConnected;
    }

    function drawImmSegment(rec, text, isFinal) {
      if (!isCurrentImmRecord(rec)) return;
      const span = ensureImmSpan(rec);
      if (span.hasAttribute("data-loading")) span.removeAttribute("data-loading");
      if (isFinal) {
        span.removeAttribute("data-streaming");
        rec.el.setAttribute("data-bit-imm-ready", "1");
        rec.translation = text;
      } else if (!span.hasAttribute("data-streaming")) {
        span.setAttribute("data-streaming", "1");
      }
      setOnlyText(span, text);
    }

    // ---- Annotate mode: labels under a paragraph ------------------------------------------------

    // Fills rec.notes from a batch result. A word already shown on this page, or already marked as known,
    // is dropped here: up to IMM_MAX_CONCURRENCY batches run at once, each asked with the keys known at
    // its start. Then the label row is drawn.
    function applyImmNotes(rec, rawNotes) {
      const kept = [];
      for (const n of Array.isArray(rawNotes) ? rawNotes : []) {
        if (!n || !IMM_ANNOTATE_LANGS.includes(n.lang) || !n.key || !n.w || !n.gloss) continue;
        if (immAnnotatedKeys[n.lang].has(n.key) || immKnownKeys[n.lang].has(n.key)) continue;
        immAnnotatedKeys[n.lang].add(n.key);
        kept.push({ w: String(n.w), gloss: String(n.gloss), key: String(n.key), lang: n.lang, ord: kept.length });
      }
      rec.notes = kept;
      rec.shownKeys = kept.map((n) => ({ lang: n.lang, key: n.key }));
      drawImmNotes(rec, kept);
    }

    // Replaces the loading dots by one row of labels, "word · gloss". The gloss comes from a model, so
    // it is only ever set as text. With nothing to show the span is removed.
    function drawImmNotes(rec, notes) {
      if (!isCurrentImmRecord(rec)) return;
      if (immOpenNote && rec.span && rec.span.contains(immOpenNote.tag)) closeImmNoteAction();
      if (!notes || notes.length === 0) {
        cancelFrameJob(rec);
        if (rec.span) rec.span.remove();
        rec.span = null;
        return;
      }
      const span = ensureImmSpan(rec);
      span.removeAttribute("data-loading");
      span.removeAttribute("data-streaming");
      span.setAttribute("data-notes", "1");
      const tags = notes.map((note) => {
        const tag = document.createElement("button");
        tag.type = "button";
        tag.className = "bit-imm-note";
        tag.setAttribute("data-lang", note.lang);
        tag.setAttribute("data-key", note.key);
        tag.setAttribute("aria-expanded", "false");
        tag.setAttribute("aria-label", tr("imm.noteLabel", note.w, note.gloss));
        tag.textContent = note.w + " · " + note.gloss;
        tag.addEventListener("click", (e) => {
          e.preventDefault();
          if (!fromReader(e)) return;
          e.stopPropagation();
          if (immOpenNote && immOpenNote.tag === tag) closeImmNoteAction();
          else openImmNoteAction(tag, note);
        });
        return tag;
      });
      span.replaceChildren(...tags);
    }

    // The "known" button closes on Esc or on a click anywhere else. These listeners exist only while
    // it is open, so pages and frames where it never opens pay nothing for them.
    function onImmNoteOutsideClick(e) {
      if (!fromReader(e) || !immOpenNote) return;
      if (immOpenNote.tag.contains(e.target) || immOpenNote.known.contains(e.target)) return;
      closeImmNoteAction();
    }

    function onImmNoteKeydown(e) {
      if (!fromReader(e) || e.key !== "Escape" || !immOpenNote) return;
      const { tag, known } = immOpenNote;
      const hadFocus = document.activeElement === known;
      closeImmNoteAction();
      if (hadFocus) tag.focus();
    }

    function closeImmNoteAction() {
      document.removeEventListener("click", onImmNoteOutsideClick, true);
      document.removeEventListener("keydown", onImmNoteKeydown);
      if (!immOpenNote) return;
      const { tag, known } = immOpenNote;
      immOpenNote = null;
      known.remove();
      tag.setAttribute("aria-expanded", "false");
    }

    function openImmNoteAction(tag, note) {
      closeImmNoteAction();
      document.addEventListener("click", onImmNoteOutsideClick, true);
      document.addEventListener("keydown", onImmNoteKeydown);
      const known = document.createElement("button");
      known.type = "button";
      known.className = "bit-imm-known";
      known.textContent = tr("imm.known");
      known.setAttribute("aria-label", tr("imm.knownLabel", note.w));
      known.addEventListener("click", (e) => {
        e.preventDefault();
        if (!fromReader(e)) return;
        e.stopPropagation();
        markImmKnown(note);
      });
      tag.after(known);
      tag.setAttribute("aria-expanded", "true");
      immOpenNote = { tag, known };
    }

    // Takes every label of one word (same language and key) off the page and remembers where they were.
    function removeImmNotesFor(lang, key) {
      const stash = immStash.get(lang + "|" + key) || [];
      for (const rec of Array.from(immRecords.values())) {
        if (!rec.notes) continue;
        const hit = rec.notes.filter((n) => n.lang === lang && n.key === key);
        if (hit.length === 0) continue;
        rec.notes = rec.notes.filter((n) => !(n.lang === lang && n.key === key));
        for (const note of hit) stash.push({ rec, note });
        drawImmNotes(rec, rec.notes);
      }
      if (stash.length > 0) immStash.set(lang + "|" + key, stash);
    }

    // Puts back the labels that removeImmNotesFor took off, in their original order within a paragraph.
    function restoreImmNotesFor(lang, key) {
      const stash = immStash.get(lang + "|" + key) || [];
      immStash.delete(lang + "|" + key);
      for (const { rec, note } of stash) {
        if (!isCurrentImmRecord(rec) || !rec.notes || rec.notes.includes(note)) continue;
        rec.notes.push(note);
        rec.notes.sort((a, b) => a.ord - b.ord);
        drawImmNotes(rec, rec.notes);
      }
    }

    // When the undo offer goes away (timed out or replaced), its stashed labels can no longer come back,
    // so they are dropped, unless the undo request is still on its way.
    function clearImmNotice() {
      clearTimeout(immNoticeTimer);
      immNoticeTimer = null;
      const entry = immNoticeEntry;
      if (entry && !immPendingMarks.has(entry.lang + "|" + entry.key)) immStash.delete(entry.lang + "|" + entry.key);
      immNoticeEntry = null;
      if (immNoticeEl) immNoticeEl.replaceChildren();
    }

    // The bar shows one notice at a time; a new one replaces the old one (and its undo).
    function showImmNotice(text, entry, ms) {
      if (!immNoticeEl) return;
      clearImmNotice();
      const label = document.createElement("span");
      label.className = "bit-imm-notice-text";
      label.textContent = entry ? text + " ·" : text;
      const parts = [label];
      if (entry) {
        const undo = document.createElement("button");
        undo.type = "button";
        undo.className = "bit-imm-undo";
        undo.textContent = tr("imm.undo");
        undo.addEventListener("click", (e) => {
          e.stopPropagation();
          if (!fromReader(e)) return;
          undoImmKnown(entry);
        });
        parts.push(undo);
      }
      immNoticeEl.replaceChildren(...parts);
      immNoticeEntry = entry || null;
      const shown = immNoticeEl.firstChild;
      immNoticeTimer = setTimeout(() => {
        if (immNoticeEl && immNoticeEl.firstChild === shown) clearImmNotice();
      }, ms);
    }

    function showImmMarkError(res) {
      // The background answers { ok: false } without an error when the feature is switched off.
      const off = res && res.ok === false && !res.error && !res.lost;
      showImmNotice(tr(off ? "imm.annotateOff" : "imm.markFailed"), null, IMM_NOTICE_ERROR_MS);
    }

    // Resolves with the background's answer, or { ok: false, lost: true } when there was none (the
    // service worker was recycled and chrome.runtime.lastError is set).
    function sendAnnotateMark(lang, key, known) {
      return new Promise((resolve) => {
        try {
          chrome.runtime.sendMessage({ type: "BILI_ANNOTATE_MARK", lang: lang, key: key, known: known }, (res) => {
            const lastError = chrome.runtime && chrome.runtime.lastError;
            resolve(lastError || !res || typeof res !== "object" ? { ok: false, lost: true } : res);
          });
        } catch (_) {
          resolve({ ok: false, lost: true });
        }
      });
    }

    async function markImmKnown(note) {
      const id = note.lang + "|" + note.key;
      closeImmNoteAction();
      if (immPendingMarks.has(id)) return;
      immPendingMarks.add(id);
      const gen = immGen;
      const res = await sendAnnotateMark(note.lang, note.key, true);
      immPendingMarks.delete(id);
      if (gen !== immGen || !immActive) return;
      if (!res || res.ok !== true) {
        showImmMarkError(res);
        return;
      }
      immKnownKeys[note.lang].add(note.key);
      removeImmNotesFor(note.lang, note.key);
      showImmNotice(tr("imm.marked", note.w), { lang: note.lang, key: note.key }, IMM_NOTICE_UNDO_MS);
    }

    async function undoImmKnown(entry) {
      const id = entry.lang + "|" + entry.key;
      if (immPendingMarks.has(id)) return;
      immPendingMarks.add(id);
      const gen = immGen;
      const res = await sendAnnotateMark(entry.lang, entry.key, false);
      immPendingMarks.delete(id);
      if (gen !== immGen || !immActive) return;
      if (!res || res.ok !== true) {
        showImmMarkError(res);
        return;
      }
      immKnownKeys[entry.lang].delete(entry.key);
      restoreImmNotesFor(entry.lang, entry.key);
      if (immNoticeEntry === entry) clearImmNotice();
    }

    // Another tab marked words as known: their labels leave this page too. Words that tab took back are
    // not put back here.
    function onAnnotateKnownChanged(change) {
      if (!immActive || !immAnnotate || !change || !change.newValue || typeof change.newValue !== "object") return;
      const before = change.oldValue && typeof change.oldValue === "object" ? change.oldValue : {};
      for (const lang of IMM_ANNOTATE_LANGS) {
        const list = Array.isArray(change.newValue[lang]) ? change.newValue[lang] : [];
        const old = new Set(Array.isArray(before[lang]) ? before[lang] : []);
        for (const key of list) {
          if (typeof key !== "string" || old.has(key)) continue;
          immKnownKeys[lang].add(key);
          removeImmNotesFor(lang, key);
        }
      }
    }

    // Streaming text waits for the next frame and only the newest text of a paragraph is drawn;
    // the final text is drawn at once.
    function applyImmSegmentText(rec, text, isFinal) {
      if (!isCurrentImmRecord(rec)) return;
      if (isFinal) {
        cancelFrameJob(rec);
        drawImmSegment(rec, text, true);
        return;
      }
      if (rec.streamText === text) return;
      rec.streamText = text;
      drawOnNextFrame(rec, () => drawImmSegment(rec, rec.streamText, false));
    }

    function runImmBatch(batch) {
      immInFlight++;
      syncImmBar();

      const annotateMode = immAnnotate;
      const items = annotateMode
        ? batch.map((r) => ({
            text: r.source,
            lang: (r.el.closest("[lang]") && r.el.closest("[lang]").getAttribute("lang")) || document.documentElement.lang || ""
          }))
        : batch.map((r) => r.source);
      let finished = false;

      const finalizeBatch = (res) => {
        if (finished) return;
        finished = true;
        immInFlight = Math.max(0, immInFlight - 1);

        if (!immActive) return;
        const segs = (res && res.segments) || {};
        const notes = annotateMode && res && res.ok && res.notes && typeof res.notes === "object" ? res.notes : {};
        if (res && res.model) immResolvedModel = res.model;

        for (let i = 0; i < batch.length; i++) {
          const rec = batch[i];
          // Dropped by a restart: its paragraph is no longer counted.
          if (immRecords.get(rec.el) !== rec) continue;
          const txt = segs[i];
          if (Array.isArray(notes[i])) {
            cancelFrameJob(rec);
            applyImmNotes(rec, notes[i]);
            if (rec.state !== "done") {
              rec.state = "done";
              immDoneCount++;
            }
          } else if (res && res.ok && txt) {
            applyImmSegmentText(rec, txt, true);
            if (rec.state !== "done") {
              rec.state = "done";
              immDoneCount++;
            }
          } else if (rec.span) {
            cancelFrameJob(rec);
            rec.span.removeAttribute("data-loading");
            rec.span.removeAttribute("data-streaming");
            rec.span.textContent = res && res.status ? "[HTTP " + res.status + "]" : tr("imm.failed");
            rec.state = "done";
            immDoneCount++;
          }
        }
        syncImmBar();
        pumpImmQueue();
      };

      if (chrome && chrome.runtime && typeof chrome.runtime.connect === "function") {
        try {
          const port = chrome.runtime.connect({ name: annotateMode ? "bili-annotate-stream" : "bili-immersive-stream" });
          immActivePorts.add(port);
          port.onMessage.addListener((msg) => {
            if (!immActive || !msg) return;
            if (msg.type === "BATCH_DELTA" && msg.segments) {
              if (msg.model) immResolvedModel = msg.model;
              for (let i = 0; i < batch.length; i++) {
                if (msg.segments[i]) applyImmSegmentText(batch[i], msg.segments[i], false);
              }
            } else if (msg.type === "BATCH_DONE") {
              immActivePorts.delete(port);
              try { port.disconnect(); } catch (_) {}
              finalizeBatch(msg);
            }
          });
          port.onDisconnect.addListener(() => {
            immActivePorts.delete(port);
            if (!finished && immActive) {
              finalizeBatch({ ok: false, status: 0 });
            }
          });
          if (annotateMode) {
            port.postMessage({
              type: "START_ANNOTATE_BATCH",
              items: items,
              exclude: {
                zh: Array.from(immAnnotatedKeys.zh),
                en: Array.from(immAnnotatedKeys.en),
                es: Array.from(immAnnotatedKeys.es)
              }
            });
          } else {
            port.postMessage({
              type: "START_IMMERSIVE_BATCH",
              items: items,
              modelOverride: immModelOverride
            });
          }
          return;
        } catch (_) {}
      }

      finalizeBatch({ ok: false, status: 0 });
    }

    function clearImmersiveDomOnly() {
      for (const port of immActivePorts) {
        try { port.disconnect(); } catch (_) {}
      }
      immActivePorts.clear();
      if (immIntersectionObs) {
        try { immIntersectionObs.disconnect(); } catch (_) {}
        immIntersectionObs = null;
      }
      if (immMutationObs) {
        try { immMutationObs.disconnect(); } catch (_) {}
        immMutationObs = null;
      }
      clearTimeout(immMutationTimer);
      immMutationSince = 0;
      clearTimeout(immReobserveTimer);
      immReobserveTimer = null;
      immChanged.clear();
      immObserved = new Set();
      immObserveOverflow = false;
      document.removeEventListener("scroll", onImmViewportMoved, true);
      window.removeEventListener("resize", onImmViewportMoved);
      immQueue.length = 0;
      immInFlight = 0;
      immTotalCount = 0;
      immDoneCount = 0;
      immRecords.clear();
      immGen++;
      immAnnotatedKeys = newImmKeySets();
      immKnownKeys = newImmKeySets();
      closeImmNoteAction(); // also removes its document listeners
      immStash.clear();
      immPendingMarks.clear();
      clearImmNotice();

      document.querySelectorAll(".bit-imm-block[data-bit-imm]").forEach((el) => el.remove());
      document.querySelectorAll("[data-bit-imm-host]").forEach((el) => {
        el.removeAttribute("data-bit-imm-host");
        el.removeAttribute("data-bit-imm-ready");
      });
    }

    function startImmersiveObservers() {
      immIntersectionObs = new IntersectionObserver(
        (entries) => {
          if (!immActive) return;
          let added = false;
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const rec = immRecords.get(entry.target);
            if (rec && rec.state === "observed") {
              enqueueImmRecord(rec);
              added = true;
            }
          }
          if (added) pumpImmQueue();
        },
        { rootMargin: "320px 0px 560px 0px", threshold: 0.01 }
      );

      // Scroll events do not bubble; capturing also sees scrollable areas inside the page.
      document.addEventListener("scroll", onImmViewportMoved, { capture: true, passive: true });
      window.addEventListener("resize", onImmViewportMoved);

      scanAndObserveBlocks(document.body);

      immMutationObs = new MutationObserver((mutations) => {
        if (!immActive) return;
        const now = performance.now();
        const isOurs = (node) => node.nodeType === 1 && node.hasAttribute("data-bit-imm");
        let rescan = false;

        for (const m of mutations) {
          const base = m.target.nodeType === 1 ? m.target : m.target.parentElement;
          // Inside the bar or a translation: this script's own writing.
          if (!base || base.closest("[data-bit-imm]")) continue;

          if (m.type === "childList") {
            // Adding or removing a translation is this script's doing as well.
            let pageChange = false;
            for (let i = 0; i < m.addedNodes.length && !pageChange; i++) pageChange = !isOurs(m.addedNodes[i]);
            for (let i = 0; i < m.removedNodes.length && !pageChange; i++) pageChange = !isOurs(m.removedNodes[i]);
            if (!pageChange) continue;
            // Elements the page added may hold new paragraphs; elements it removed may have been recorded.
            for (let i = 0; i < m.addedNodes.length && !rescan; i++) rescan = m.addedNodes[i].nodeType === 1;
            for (let i = 0; i < m.removedNodes.length && !rescan; i++) rescan = m.removedNodes[i].nodeType === 1;
          }

          // The page changed the content of a paragraph that is already recorded.
          const host = base.closest("[data-bit-imm-host]");
          const rec = host && immRecords.get(host);
          if (rec) {
            rec.changedAt = now;
            immChanged.add(rec);
            rescan = true;
          }
        }
        if (rescan) scheduleImmRescan();
      });

      if (document.body) {
        immMutationObs.observe(document.body, { childList: true, characterData: true, subtree: true });
      }
    }

    function startImmersivePage() {
      if (immActive) return;
      immActive = true;
      immAnnotate = false;
      immAnnotateAvail = false;
      ensureImmBar();
      immBar.setAttribute("data-open", "");
      syncImmModeUi();

      const boot = () => {
        if (!immActive) return;
        startImmersiveObservers();
        syncImmBar();
      };

      if (chrome && chrome.runtime && typeof chrome.runtime.sendMessage === "function") {
        try {
          chrome.runtime.sendMessage({ type: "BILI_GET_IMMERSIVE_PREFS" }, (res) => {
            void (chrome.runtime && chrome.runtime.lastError);
            if (res && res.ok) {
              immModelSwitch = res.modelSwitch !== false;
              if (!immModelSwitch) immModelOverride = "";
              if (!immModelOverride && res.immersiveModel) immResolvedModel = res.immersiveModel;
              if (res.target) immTargetLang = res.target;
              immAnnotateAvail = res.annotate === true;
              immAnnotate = immAnnotateAvail;
              if (immAnnotate) immViewMode = "bilingual";
              syncImmModeUi();
              syncImmBar();
            }
            boot();
          });
          return;
        } catch (_) {}
      }
      boot();
    }

    function restartImmersiveWithNewModel() {
      clearImmersiveDomOnly();
      startImmersiveObservers();
      syncImmBar();
    }

    function stopImmersivePage() {
      immActive = false;
      clearImmersiveDomOnly();
      document.documentElement.removeAttribute("data-bit-imm-mode");
      if (immBar) {
        immBar.removeAttribute("data-open");
      }
    }

    function toggleImmersivePage() {
      if (immActive) stopImmersivePage();
      else startImmersivePage();
    }

    return {
      toggleImmersivePage,
      stopImmersivePage,
      ensureImmBar,
      onAnnotateKnownChanged,
      getImmBar: () => immBar,
      setImmBar: (el) => {
        immBar = el;
      },
      isImmActive: () => immActive
    };
  }

  (root.BiliContent = root.BiliContent || {}).immersive = { create };
})(typeof globalThis !== "undefined" ? globalThis : this);
