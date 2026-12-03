// content.js — Editorial Minimalist Dual-Popup Companion (SSE Streaming + Zero Trace)
(function () {
  "use strict";

  if (window.__biliIndexTranslateLoaded) return;
  window.__biliIndexTranslateLoaded = true;

  const PANEL_ID = "bili-index-translate-panel";
  const STUDY_PANEL_ID = "bili-index-study-panel";
  const SNIP_MASK_ID = "bili-index-snip-mask";
  const MIN_LEN = 2;
  const MAX_LEN = 3000;
  const VIEWPORT_GAP = 12;
  const COMPANION_GAP = 10;

  let panel = null;
  let bodyEl = null;
  let footEl = null;
  let studyTriggerBtn = null;
  let mainCopyBtn = null;
  let mainSpeakBtn = null;

  let studyPanel = null;
  let studyBodyEl = null;
  let studyFootLeftEl = null;
  let studyFootRightEl = null;
  let studyLangBadge = null;
  let studyCompactBtn = null;
  let studySpeedBtn = null;
  let studyQuizBtn = null;
  let studyCopyBtn = null;

  let reqSeq = 0;
  let translatePort = null;
  let studyReqSeq = 0;
  let studyPort = null;
  let dragged = false;
  let studyDragged = false;
  let textScale = 1;

  // Interface language: the uiLang setting, or the browser's language while it is "auto".
  const I18N = globalThis.BiliI18n;
  let uiLang = I18N.resolveLang("auto");

  function tr(key, ...args) {
    return I18N.translate(uiLang, key, ...args);
  }

  // Our buttons, shortcuts and the selection trigger answer only the reader. The panels live in the page's DOM and
  // a page script can also dispatch mouse and key events, so it could otherwise press our buttons, switch to the
  // 35B model, mark words as known, or start translations and the whole-page immersive mode, each costing a
  // request. The study sandbox runs this file as a page script and drives it with synthetic events; it sets
  // window.__biliStudySandbox first. A page cannot set that for the extension: content scripts run in an isolated
  // world that does not see the page's globals.
  const ALLOW_SYNTHETIC_EVENTS = window.__biliStudySandbox === true;
  function fromReader(e) {
    return ALLOW_SYNTHETIC_EVENTS || !!(e && e.isTrusted);
  }

  // Voice choice and language guess for reading aloud (speech.js, the desktop app's rules).
  const SPEECH = globalThis.BiliSpeech;
  // The "Source language" setting: "auto" or a code such as "ja". An explicit one decides the voice.
  let sourceSetting = "auto";
  const VOICE_WAIT_MS = 1500;
  const NOTICE_MS = 5000;

  // Session-only UI preferences (volatile RAM only, never written to storage)
  let preferFlagshipStudyModel = false;
  let compactStudyMode = false;

  // Ephemeral active selection & study state — wiped on close
  let currentSourceText = "";
  let currentTranslatedText = "";
  let currentAnchor = null;
  // The sentence of the selection ({ text, start, end }) while the panel has one, and the button that opens a
  // Study Card for the word as it is used in it. The sentence is only sent when that button is pressed.
  let currentContext = null;
  let contextTriggerBtn = null;
  let contextAvailable = false;
  // True once the translation in the selection panel is complete: only then can it be starred.
  let mainResultDone = false;
  let studyState = null;
  let footFlashTimer = null;
  // Speech notices ("no voice for this language"): one line under each panel's body, read out by screen readers.
  let mainNoticeEl = null;
  let studyNoticeEl = null;
  const noticeTimers = { main: null, study: null };
  let speechSeq = 0;
  let lastContextTarget = null;
  let lastContextPoint = null;

  // Streamed text is drawn at most once per animation frame: deltas arrive faster than the screen
  // refreshes, and every write to a panel is followed by a layout to position it. A job is keyed by
  // what it draws, so a newer one replaces an older one that has not been drawn yet.
  const MAIN_FRAME_JOB = "main-panel";
  const frameJobs = new Map();
  let frameHandle = 0;

  function runFrameJobs() {
    frameHandle = 0;
    const jobs = Array.from(frameJobs.values());
    frameJobs.clear();
    for (const job of jobs) job();
  }

  function drawOnNextFrame(key, job) {
    frameJobs.set(key, job);
    if (!frameHandle) frameHandle = requestAnimationFrame(runFrameJobs);
  }

  function cancelFrameJob(key) {
    frameJobs.delete(key);
  }

  // Replaces the text of an element that holds nothing else. An existing text node is updated in
  // place, which leaves the element's child list alone (no node churn, no childList mutation).
  function setOnlyText(el, text) {
    const only = el.firstChild;
    if (only && only.nodeType === 3 && !only.nextSibling) {
      if (only.nodeValue !== text) only.nodeValue = text;
    } else {
      el.textContent = text;
    }
  }

  function setPx(el, prop, value) {
    const next = value + "px";
    if (el.style[prop] !== next) el.style[prop] = next;
  }

  function makeIcon(kind) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "bit-icon");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.5");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");

    const addPath = (d) => {
      const p = document.createElementNS(NS, "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    };

    if (kind === "book") {
      addPath("M2.2 3.2A2.2 2.2 0 0 1 4.4 1h8.4v11.5H4.4a2.2 2.2 0 0 0-2.2 2.2V3.2Z");
      addPath("M2.2 12.8A2.2 2.2 0 0 1 4.4 11h8.4");
      addPath("M5.5 4.5h4.5");
    } else if (kind === "speaker") {
      addPath("M2.5 6v4h2.8L9 13V3L5.3 6H2.5Z");
      addPath("M11.3 5.5a3.5 3.5 0 0 1 0 5");
      addPath("M13.2 3.6a6 6 0 0 1 0 8.8");
    } else if (kind === "copy") {
      addPath("M5.5 5.5h7a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z");
      addPath("M11 5.5V3.5a1 1 0 0 0-1-1H3.5a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1H4.5");
    } else if (kind === "check") {
      addPath("M3 8.5l3.2 3.2L13 4.5");
    } else if (kind === "star") {
      addPath("M8 1.7l1.95 4.05 4.45.6-3.25 3.1.8 4.4L8 11.65 4.05 13.85l.8-4.4L1.6 6.35l4.45-.6L8 1.7Z");
    } else if (kind === "eye") {
      addPath("M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8Z");
      const c = document.createElementNS(NS, "circle");
      c.setAttribute("cx", "8");
      c.setAttribute("cy", "8");
      c.setAttribute("r", "1.8");
      svg.appendChild(c);
    }
    return svg;
  }

  // The language to read a selection with: the script it is written in, and for Latin script a few very
  // common words (en, es, fr, de, it, pt); en-US when nothing is clear. An explicit Source language setting wins.
  function inferQuickLang(text) {
    return SPEECH.guessLanguage(text, sourceSetting);
  }

  function extractForeignPhrase(collocationText) {
    const s = String(collocationText || "").trim();
    if (!s) return "";
    const stripped = s.replace(/\s*[（(][^)）]*[）)]\s*$/g, "").trim();
    return stripped || s;
  }

  async function copyToClipboard(text, btnEl, feedbackMsg) {
    if (!text) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch (_) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        ta.remove();
      } catch (_2) {}
    }
    if (!ok) return;

    if (btnEl) {
      btnEl.setAttribute("data-copied", "");
      btnEl.textContent = "";
      btnEl.appendChild(makeIcon("check"));
      setTimeout(() => {
        if (!btnEl.isConnected) return;
        btnEl.removeAttribute("data-copied");
        btnEl.textContent = "";
        btnEl.appendChild(makeIcon("copy"));
      }, 1200);
    }
    if (feedbackMsg && isStudyOpen()) {
      flashStudyFoot(feedbackMsg);
    }
  }

  function formatStudyCardMarkdown(card, grammarNote) {
    if (!card) return "";
    const meta = [card.pos, card.register].filter(Boolean).join(" · ");
    const lines = [];
    lines.push(
      card.term +
        (card.reading ? " [" + card.reading + "]" : "") +
        (meta ? " (" + meta + ")" : "")
    );
    if (card.meaning) lines.push(tr("study.md.meaning", card.meaning));
    if (card.nuance) lines.push(tr("study.md.nuance", card.nuance));
    if (card.memoryAid) lines.push(tr("study.md.memory", card.memoryAid));
    if (card.collocations && card.collocations.length > 0) {
      lines.push(tr("study.md.colloc", card.collocations.join(" / ")));
    }
    if (card.example && card.example.source) {
      lines.push(
        tr("study.md.example", card.example.source + (card.example.target ? " — " + card.example.target : ""))
      );
    }
    if (grammarNote) lines.push(tr("study.md.grammar", grammarNote));
    return lines.join("\n");
  }

  // Safely highlights surface/term occurrences inside an example sentence using pure DOM nodes
  function appendHighlightedSentence(container, sentence, term, surface) {
    const src = String(sentence || "");
    if (!src) return;

    const candidates = [surface, term]
      .map((x) => String(x || "").trim())
      .filter((x) => x.length >= 2);

    // For English/European lemmas >= 5 chars, also allow stem prefix match (e.g. linger -> lingered)
    let regex = null;
    for (const cand of candidates) {
      const escaped = cand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (/^[A-Za-z]{4,}$/.test(cand)) {
        const stem = cand.length >= 6 ? cand.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : escaped;
        const r = new RegExp("(\\b" + escaped + "\\w*|\\b" + stem + "[A-Za-z]{1,4}\\b)", "gi");
        if (r.test(src)) {
          regex = new RegExp("(\\b" + escaped + "\\w*|\\b" + stem + "[A-Za-z]{1,4}\\b)", "gi");
          break;
        }
      } else {
        const r = new RegExp("(" + escaped + ")", "gi");
        if (r.test(src)) {
          regex = new RegExp("(" + escaped + ")", "gi");
          break;
        }
      }
    }

    if (!regex) {
      container.appendChild(document.createTextNode(src));
      return;
    }

    let lastIdx = 0;
    let m;
    while ((m = regex.exec(src)) !== null) {
      if (m.index > lastIdx) {
        container.appendChild(document.createTextNode(src.slice(lastIdx, m.index)));
      }
      const mark = document.createElement("mark");
      mark.className = "bit-hl";
      mark.textContent = m[0];
      container.appendChild(mark);
      lastIdx = m.index + m[0].length;
      if (m[0].length === 0) break;
    }
    if (lastIdx < src.length) {
      container.appendChild(document.createTextNode(src.slice(lastIdx)));
    }
  }

  function applyScale(nextScale) {
    textScale = Math.max(0.85, Math.min(1.35, Math.round(nextScale * 20) / 20));
    document.documentElement.style.setProperty("--bit-scale", String(textScale));
    if (isStudyOpen() && !studyDragged) placeStudyPanel();
  }

  function handleScaleWheel(e) {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    e.stopPropagation();
    applyScale(textScale + (e.deltaY < 0 ? 0.05 : -0.05));
  }

  // ---- Accessibility helpers ---------------------------------------------------------------

  // Icon-only buttons get the text of their tooltip as accessible name, unless they already have one.
  function nameFromTitle(btn) {
    if (btn && btn.title && !btn.hasAttribute("aria-label")) btn.setAttribute("aria-label", btn.title);
  }

  // Opening a panel never moves focus; the element that had focus is remembered so that closing the
  // panel can give focus back if it was inside the panel.
  let mainReturnFocusEl = null;
  let studyReturnFocusEl = null;

  function rememberFocus(owner) {
    const a = document.activeElement;
    if (!a || a === document.body || a === document.documentElement) return null;
    if (owner && owner.contains(a)) return null;
    return a;
  }

  function restoreFocus(owner, target) {
    const a = document.activeElement;
    if (!owner || !a || !owner.contains(a)) return;
    if (target && document.documentElement.contains(target) && typeof target.focus === "function") {
      try { target.focus({ preventScroll: true }); } catch (_) {}
    }
  }

  // aria-busy is set only where the panel changes state, never in per-frame drawing.
  function setBusy(el, busy) {
    if (el) el.setAttribute("aria-busy", busy ? "true" : "false");
  }

  // ---- Primary Translation Panel -----------------------------------------------------------

  function ensurePanel() {
    if (panel && document.documentElement.contains(panel)) return panel;

    panel = document.createElement("div");
    panel.id = PANEL_ID;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", tr("panel.aria"));
    panel.addEventListener("wheel", handleScaleWheel, { passive: false });

    const header = document.createElement("div");
    header.className = "bit-header";

    const title = document.createElement("span");
    title.className = "bit-title";
    const dot = document.createElement("span");
    dot.className = "bit-title-dot";
    const titleTxt = document.createElement("span");
    titleTxt.textContent = "Bili Translate";
    title.appendChild(dot);
    title.appendChild(titleTxt);

    const actions = document.createElement("div");
    actions.className = "bit-header-actions";

    mainSpeakBtn = document.createElement("button");
    mainSpeakBtn.className = "bit-icon-btn";
    mainSpeakBtn.type = "button";
    mainSpeakBtn.title = tr("panel.speak");
    nameFromTitle(mainSpeakBtn);
    mainSpeakBtn.appendChild(makeIcon("speaker"));
    mainSpeakBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!fromReader(e)) return;
      if (currentSourceText) speakText(currentSourceText, inferQuickLang(currentSourceText), e.shiftKey, "main");
    });

    mainCopyBtn = document.createElement("button");
    mainCopyBtn.className = "bit-icon-btn";
    mainCopyBtn.type = "button";
    mainCopyBtn.title = tr("panel.copy");
    nameFromTitle(mainCopyBtn);
    mainCopyBtn.appendChild(makeIcon("copy"));
    mainCopyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!fromReader(e)) return;
      if (currentTranslatedText) copyToClipboard(currentTranslatedText, mainCopyBtn, "");
    });

    studyTriggerBtn = document.createElement("button");
    studyTriggerBtn.className = "bit-study-trigger";
    studyTriggerBtn.type = "button";
    studyTriggerBtn.title = tr("panel.studyToggle");
    studyTriggerBtn.setAttribute("aria-label", tr("panel.studyOpen"));
    studyTriggerBtn.appendChild(makeIcon("book"));
    const studyLabel = document.createElement("span");
    studyLabel.textContent = tr("panel.studyLabel");
    studyTriggerBtn.appendChild(studyLabel);

    studyTriggerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!fromReader(e)) return;
      toggleStudyCard();
    });

    const closeBtn = document.createElement("button");
    closeBtn.className = "bit-close";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", tr("panel.close"));
    closeBtn.textContent = "\u00d7";
    closeBtn.addEventListener("click", (e) => {
      if (fromReader(e)) hideAll();
    });

    actions.appendChild(mainSpeakBtn);
    actions.appendChild(mainCopyBtn);
    contextTriggerBtn = document.createElement("button");
    contextTriggerBtn.className = "bit-context-trigger";
    contextTriggerBtn.type = "button";
    contextTriggerBtn.title = tr("panel.contextStudyTitle");
    contextTriggerBtn.style.display = "none";
    const contextLabel = document.createElement("span");
    contextLabel.textContent = tr("panel.contextStudy");
    contextTriggerBtn.appendChild(contextLabel);
    contextTriggerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!fromReader(e)) return;
      toggleContextStudy();
    });

    actions.appendChild(studyTriggerBtn);
    actions.appendChild(contextTriggerBtn);
    actions.appendChild(closeBtn);
    vocabStar.attachSentenceStar(actions, studyTriggerBtn, getMainSentence);

    header.appendChild(title);
    header.appendChild(actions);

    bodyEl = document.createElement("div");
    bodyEl.className = "bit-body";
    bodyEl.setAttribute("aria-live", "polite");
    bodyEl.setAttribute("aria-busy", "false");

    footEl = document.createElement("div");
    footEl.className = "bit-foot";

    mainNoticeEl = makeNoticeLine();

    panel.appendChild(header);
    panel.appendChild(bodyEl);
    panel.appendChild(mainNoticeEl);
    panel.appendChild(footEl);

    ["mousedown", "mouseup", "click", "dblclick"].forEach((ev) => {
      panel.addEventListener(ev, (e) => e.stopPropagation());
    });

    enableDrag(header, panel, () => {
      dragged = true;
      if (isStudyOpen() && !studyDragged) placeStudyPanel();
    });

    document.documentElement.appendChild(panel);
    return panel;
  }

  // ---- Companion Language Study Card Panel -------------------------------------------------

  function ensureStudyPanel() {
    if (studyPanel && document.documentElement.contains(studyPanel)) return studyPanel;

    studyPanel = document.createElement("div");
    studyPanel.id = STUDY_PANEL_ID;
    studyPanel.setAttribute("role", "dialog");
    studyPanel.setAttribute("aria-label", tr("study.aria"));
    if (compactStudyMode) studyPanel.setAttribute("data-compact", "");
    studyPanel.addEventListener("wheel", handleScaleWheel, { passive: false });

    const header = document.createElement("div");
    header.className = "bit-study-header";

    const titleWrap = document.createElement("div");
    titleWrap.className = "bit-study-title";
    titleWrap.appendChild(makeIcon("book"));
    const titleText = document.createElement("span");
    titleText.textContent = tr("study.title");
    studyLangBadge = document.createElement("span");
    studyLangBadge.className = "bit-lang-badge";
    studyLangBadge.style.display = "none";
    titleWrap.appendChild(titleText);
    titleWrap.appendChild(studyLangBadge);

    const actions = document.createElement("div");
    actions.className = "bit-study-actions";

    studyCompactBtn = document.createElement("button");
    studyCompactBtn.className = "bit-pill-ctrl";
    studyCompactBtn.type = "button";
    syncCompactBtn();
    studyCompactBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!fromReader(e)) return;
      toggleCompactMode();
    });

    studySpeedBtn = document.createElement("button");
    studySpeedBtn.className = "bit-pill-ctrl";
    studySpeedBtn.type = "button";
    syncSpeedBtn();
    studySpeedBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!fromReader(e)) return;
      toggleStudyModel();
    });

    studyQuizBtn = document.createElement("button");
    studyQuizBtn.className = "bit-pill-ctrl";
    studyQuizBtn.type = "button";
    studyQuizBtn.title = tr("study.quizTitle");
    studyQuizBtn.textContent = tr("study.quiz");
    studyQuizBtn.style.display = "none";
    studyQuizBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!fromReader(e)) return;
      toggleQuizMode();
    });

    studyCopyBtn = document.createElement("button");
    studyCopyBtn.className = "bit-icon-btn";
    studyCopyBtn.type = "button";
    studyCopyBtn.title = tr("study.copyTitle");
    nameFromTitle(studyCopyBtn);
    studyCopyBtn.appendChild(makeIcon("copy"));
    studyCopyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!fromReader(e)) return;
      copyActiveStudyCard();
    });

    const closeBtn = document.createElement("button");
    closeBtn.className = "bit-close";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", tr("study.close"));
    closeBtn.textContent = "\u00d7";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!fromReader(e)) return;
      hideStudyCard();
    });

    actions.appendChild(studyCompactBtn);
    actions.appendChild(studySpeedBtn);
    actions.appendChild(studyQuizBtn);
    actions.appendChild(studyCopyBtn);
    actions.appendChild(closeBtn);

    header.appendChild(titleWrap);
    header.appendChild(actions);

    studyBodyEl = document.createElement("div");
    studyBodyEl.className = "bit-study-body";
    studyBodyEl.setAttribute("aria-live", "polite");
    studyBodyEl.setAttribute("aria-busy", "false");

    const foot = document.createElement("div");
    foot.className = "bit-study-foot";
    studyFootLeftEl = document.createElement("span");
    studyFootRightEl = document.createElement("span");
    studyFootRightEl.className = "bit-kbd-hint";
    foot.appendChild(studyFootLeftEl);
    foot.appendChild(studyFootRightEl);

    studyNoticeEl = makeNoticeLine();

    studyPanel.appendChild(header);
    studyPanel.appendChild(studyBodyEl);
    studyPanel.appendChild(studyNoticeEl);
    studyPanel.appendChild(foot);

    ["mousedown", "mouseup", "click", "dblclick"].forEach((ev) => {
      studyPanel.addEventListener(ev, (e) => e.stopPropagation());
    });

    enableDrag(header, studyPanel, () => {
      studyDragged = true;
    });

    document.documentElement.appendChild(studyPanel);
    return studyPanel;
  }

  function syncCompactBtn() {
    if (!studyCompactBtn) return;
    if (compactStudyMode) {
      studyCompactBtn.setAttribute("data-active", "");
      studyCompactBtn.textContent = tr("study.compact");
      studyCompactBtn.title = tr("study.compactTitle");
    } else {
      studyCompactBtn.removeAttribute("data-active");
      studyCompactBtn.textContent = tr("study.detailed");
      studyCompactBtn.title = tr("study.detailedTitle");
    }
  }

  function toggleCompactMode() {
    compactStudyMode = !compactStudyMode;
    syncCompactBtn();
    if (studyPanel) {
      if (compactStudyMode) studyPanel.setAttribute("data-compact", "");
      else studyPanel.removeAttribute("data-compact");
      if (!studyDragged) placeStudyPanel();
    }
  }

  function syncSpeedBtn() {
    if (!studySpeedBtn) return;
    if (preferFlagshipStudyModel) {
      studySpeedBtn.setAttribute("data-active", "");
      studySpeedBtn.textContent = "35B";
      studySpeedBtn.title = tr("study.flagshipTitle");
    } else {
      studySpeedBtn.removeAttribute("data-active");
      studySpeedBtn.textContent = "9B";
      studySpeedBtn.title = tr("study.balancedTitle");
    }
  }

  function toggleStudyModel() {
    preferFlagshipStudyModel = !preferFlagshipStudyModel;
    syncSpeedBtn();
    if (studyState && studyState.sourceText) {
      openStudyCard(studyState.sourceText, studyState.anchor, studyDragged, studyState.context);
    }
  }

  function toggleQuizMode() {
    if (!studyState || !studyState.deck) return;
    studyState.quizMode = !studyState.quizMode;
    studyState.revealedIndices = {};
    if (studyState.quizMode) {
      studyQuizBtn.setAttribute("data-active", "");
      studyQuizBtn.textContent = tr("study.quizExit");
    } else {
      studyQuizBtn.removeAttribute("data-active");
      studyQuizBtn.textContent = tr("study.quiz");
    }
    renderStudyDeck(true);
  }

  function copyActiveStudyCard() {
    if (!studyState || !studyState.deck || !studyState.deck.cards.length) return;
    const idx = Math.max(0, Math.min(studyState.cardIndex || 0, studyState.deck.cards.length - 1));
    const md = formatStudyCardMarkdown(studyState.deck.cards[idx], studyState.deck.grammarNote);
    copyToClipboard(md, studyCopyBtn, tr("study.copied"));
  }

  function enableDrag(handle, targetEl, onStartDrag) {
    handle.addEventListener("mousedown", (e) => {
      if (!fromReader(e) || e.button !== 0 || e.target.closest("button")) return;
      e.preventDefault();
      if (onStartDrag) onStartDrag();
      const startRect = targetEl.getBoundingClientRect();
      const dx = e.clientX - startRect.left;
      const dy = e.clientY - startRect.top;

      function onMove(ev) {
        const w = targetEl.offsetWidth;
        const h = targetEl.offsetHeight;
        const left = clamp(ev.clientX - dx, VIEWPORT_GAP, window.innerWidth - w - VIEWPORT_GAP);
        const top = clamp(ev.clientY - dy, VIEWPORT_GAP, window.innerHeight - h - VIEWPORT_GAP);
        targetEl.style.left = left + "px";
        targetEl.style.top = top + "px";
      }
      function onUp() {
        document.removeEventListener("mousemove", onMove, true);
        document.removeEventListener("mouseup", onUp, true);
      }
      document.addEventListener("mousemove", onMove, true);
      document.addEventListener("mouseup", onUp, true);
    });
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(Math.max(lo, hi), v));
  }

  function isOpen() {
    return Boolean(panel && panel.hasAttribute("data-open"));
  }

  function isStudyOpen() {
    return Boolean(studyPanel && studyPanel.hasAttribute("data-open"));
  }

  function stopSpeech() {
    speechSeq++; // a request still waiting for the voices is dropped too
    try {
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    } catch (_) {}
  }

  // Reads text aloud with a voice of its language. Without one nothing is read: a voice of another
  // language would read the text as garbage, so the panel says which voice is missing instead.
  // `surface` is the panel the button is on ("main" or "study"), where the notice appears.
  function speakText(text, langTag, slow, surface = "study") {
    if (!text) return;
    stopSpeech();
    const seq = ++speechSeq;
    if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
      showSpeechNotice(surface, tr("study.noSpeech"));
      return;
    }
    SPEECH.waitForVoices(window.speechSynthesis, VOICE_WAIT_MS).then((voices) => {
      if (seq !== speechSeq) return; // a newer request or a stop came first
      let voice = null;
      if (langTag) {
        voice = SPEECH.pickVoice(voices, langTag);
        if (!voice) {
          showSpeechNotice(surface, tr("speech.noVoice", SPEECH.languageName(langTag, uiLang)));
          return;
        }
      }
      try {
        const utter = new SpeechSynthesisUtterance(text);
        if (langTag) utter.lang = langTag;
        if (voice) utter.voice = voice;
        utter.rate = slow ? 0.68 : 0.96;
        window.speechSynthesis.speak(utter);
        hideSpeechNotice(surface);
        if (slow && isStudyOpen()) flashStudyFoot(tr("study.slowReading"));
      } catch (_) {
        showSpeechNotice(surface, tr("study.speechBlocked"));
      }
    });
  }

  function makeNoticeLine() {
    const el = document.createElement("div");
    el.className = "bit-notice";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.hidden = true;
    return el;
  }

  // Shows a notice for a few seconds; showing it again restarts the time.
  function showSpeechNotice(surface, text) {
    const el = surface === "main" ? mainNoticeEl : studyNoticeEl;
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    clearTimeout(noticeTimers[surface]);
    noticeTimers[surface] = setTimeout(() => hideSpeechNotice(surface), NOTICE_MS);
  }

  function hideSpeechNotice(surface) {
    const el = surface === "main" ? mainNoticeEl : studyNoticeEl;
    clearTimeout(noticeTimers[surface]);
    noticeTimers[surface] = null;
    if (el) {
      el.hidden = true;
      el.textContent = "";
    }
  }

  function setStudyFoot(left, right) {
    if (!studyFootLeftEl || !studyFootRightEl) return;
    studyFootLeftEl.textContent = left || "";
    studyFootLeftEl.setAttribute("data-base-left", left || "");
    if (right !== undefined) studyFootRightEl.textContent = right;
  }

  function flashStudyFoot(tempMsg) {
    if (!studyFootLeftEl) return;
    const prev = studyFootLeftEl.getAttribute("data-base-left") || studyFootLeftEl.textContent;
    studyFootLeftEl.textContent = tempMsg;
    clearTimeout(footFlashTimer);
    footFlashTimer = setTimeout(() => {
      if (studyFootLeftEl) studyFootLeftEl.textContent = prev;
    }, 1500);
  }

  // The other end of a port closes it only when it goes away: the background worker was stopped or
  // the extension was reloaded. Without this the panel would wait for a final message forever.
  function onStreamLost(port, report) {
    if (!port.onDisconnect || typeof port.onDisconnect.addListener !== "function") return;
    port.onDisconnect.addListener(() => {
      void (chrome.runtime && chrome.runtime.lastError);
      report();
    });
  }

  function disconnectTranslateStream() {
    if (translatePort) {
      try { translatePort.disconnect(); } catch (_) {}
      translatePort = null;
    }
  }

  function disconnectStudyStream() {
    if (studyPort) {
      try { studyPort.disconnect(); } catch (_) {}
      studyPort = null;
    }
  }

  function hideStudyCard() {
    studyReqSeq++;
    disconnectStudyStream();
    stopSpeech();
    studyState = null;
    studyDragged = false;
    if (studyTriggerBtn) studyTriggerBtn.removeAttribute("data-active");
    if (contextTriggerBtn) contextTriggerBtn.removeAttribute("data-active");
    if (studyPanel) {
      restoreFocus(studyPanel, studyReturnFocusEl);
      studyReturnFocusEl = null;
      setBusy(studyBodyEl, false);
      studyPanel.removeAttribute("data-open");
      if (studyBodyEl) studyBodyEl.textContent = "";
      if (studyFootLeftEl) {
        studyFootLeftEl.textContent = "";
        studyFootLeftEl.removeAttribute("data-base-left");
      }
      if (studyFootRightEl) studyFootRightEl.textContent = "";
    }
  }

  function hideAll() {
    reqSeq++;
    cancelFrameJob(MAIN_FRAME_JOB);
    disconnectTranslateStream();
    hideStudyCard();
    currentSourceText = "";
    currentTranslatedText = "";
    currentAnchor = null;
    currentContext = null;
    contextAvailable = false;
    syncContextButton();
    mainResultDone = false;
    dragged = false;
    if (panel) {
      restoreFocus(panel, mainReturnFocusEl);
      mainReturnFocusEl = null;
      setBusy(bodyEl, false);
      panel.removeAttribute("data-open");
      if (bodyEl) bodyEl.textContent = "";
      if (footEl) footEl.textContent = "";
    }
  }

  function placePanel(anchor) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    setPx(panel, "maxWidth", Math.min(390, vw - VIEWPORT_GAP * 2));

    const w = panel.offsetWidth;
    const h = panel.offsetHeight;

    let top = anchor.bottom + 8;
    if (top + h > vh - VIEWPORT_GAP && anchor.top - h - 8 >= VIEWPORT_GAP) {
      top = anchor.top - h - 8;
    }
    top = clamp(top, VIEWPORT_GAP, vh - h - VIEWPORT_GAP);
    const left = clamp(anchor.left, VIEWPORT_GAP, vw - w - VIEWPORT_GAP);

    setPx(panel, "left", Math.round(left));
    setPx(panel, "top", Math.round(top));

    if (isStudyOpen() && !studyDragged) {
      placeStudyPanel();
    }
  }

  function placeStudyPanel() {
    if (!studyPanel || !isStudyOpen()) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    setPx(studyPanel, "maxWidth", Math.min(404, vw - VIEWPORT_GAP * 2));

    const sw = studyPanel.offsetWidth;
    const sh = studyPanel.offsetHeight;

    if (isOpen() && panel) {
      const mainRect = panel.getBoundingClientRect();
      let left;
      let top = mainRect.top;

      if (mainRect.right + COMPANION_GAP + sw <= vw - VIEWPORT_GAP) {
        left = mainRect.right + COMPANION_GAP;
      } else if (mainRect.left - COMPANION_GAP - sw >= VIEWPORT_GAP) {
        left = mainRect.left - COMPANION_GAP - sw;
      } else {
        left = clamp(mainRect.left, VIEWPORT_GAP, vw - sw - VIEWPORT_GAP);
        if (mainRect.bottom + COMPANION_GAP + sh <= vh - VIEWPORT_GAP) {
          top = mainRect.bottom + COMPANION_GAP;
        } else {
          top = mainRect.top - COMPANION_GAP - sh;
        }
      }

      left = clamp(left, VIEWPORT_GAP, vw - sw - VIEWPORT_GAP);
      top = clamp(top, VIEWPORT_GAP, vh - sh - VIEWPORT_GAP);
      setPx(studyPanel, "left", Math.round(left));
      setPx(studyPanel, "top", Math.round(top));
      return;
    }

    const anchor = (studyState && studyState.anchor) || {
      left: Math.round((vw - sw) / 2),
      top: 90,
      bottom: 90
    };
    const left = clamp(anchor.left, VIEWPORT_GAP, vw - sw - VIEWPORT_GAP);
    const top = clamp(anchor.bottom + 8, VIEWPORT_GAP, vh - sh - VIEWPORT_GAP);
    setPx(studyPanel, "left", Math.round(left));
    setPx(studyPanel, "top", Math.round(top));
  }

  function syncSourceButtons() {
    const hasSrc = Boolean(currentSourceText && currentSourceText.trim());
    if (mainSpeakBtn) {
      if (hasSrc) mainSpeakBtn.removeAttribute("data-disabled");
      else mainSpeakBtn.setAttribute("data-disabled", "");
    }
    if (studyTriggerBtn) {
      if (hasSrc) studyTriggerBtn.removeAttribute("data-disabled");
      else studyTriggerBtn.setAttribute("data-disabled", "");
    }
    vocabStar.syncAll();
  }

  // The "meaning in this sentence" button shows once the translation is done, when the selection has a sentence
  // and the interface can make Study Cards (DeepLX and the custom interface cannot).
  function syncContextButton() {
    if (!contextTriggerBtn) return;
    contextTriggerBtn.style.display = contextAvailable && currentContext && currentSourceText ? "inline-flex" : "none";
  }

  function showLoading(anchor, isVision) {
    ensurePanel();
    cancelFrameJob(MAIN_FRAME_JOB);
    dragged = false;
    currentTranslatedText = "";
    mainResultDone = false;
    contextAvailable = false;
    syncContextButton();
    syncSourceButtons();
    setBusy(bodyEl, true);
    bodyEl.innerHTML = "";
    const loading = document.createElement("div");
    loading.className = "bit-loading";
    loading.textContent = tr(isVision ? "panel.visionLoading" : "panel.translating");
    bodyEl.appendChild(loading);
    footEl.textContent = "";
    if (!isOpen()) mainReturnFocusEl = rememberFocus(panel);
    panel.setAttribute("data-open", "");
    placePanel(anchor);
  }

  // The advice under an error, by what failed; the same rules as the desktop app's ErrorText.Hint. null: nothing to add.
  function errorHintKey(res) {
    const status = res.status;
    if (status === 412) return res.via === "relay" ? "error.hint412Relay" : "error.hint412Direct";
    if (status === 401 || status === 403) return "error.hintAuth";
    if (status === 404) return "error.hintNotFound";
    if (status === 429) return "error.hintRateLimit";
    if (status >= 500 && status <= 599) return "error.hintServer";
    if (res.kind === "timeout") return "error.hintTimeout";
    if (res.kind === "network") return "error.hintNetwork";
    return null;
  }

  function formatError(res) {
    if (!res) return tr("error.noResponse");
    const head = res.status ? "HTTP " + res.status : tr("error.requestFailed");
    const retried = res.retries > 0 ? "\n" + tr("error.retried", res.retries) : "";
    const hintKey = errorHintKey(res);
    return head + (res.body ? "\n" + res.body : "") + retried + (hintKey ? "\n" + tr(hintKey) : "");
  }

  // seq is the request the delta belongs to; a delta of a request that was replaced or closed
  // before its frame came is not drawn.
  function renderMainStreamingDelta(deltaRes, anchor, seq) {
    currentTranslatedText = deltaRes.text || "";
    if (deltaRes.sourceText && !currentSourceText) {
      currentSourceText = deltaRes.sourceText;
      syncSourceButtons();
    }
    drawOnNextFrame(MAIN_FRAME_JOB, () => {
      if (seq !== reqSeq || !isOpen()) return;
      setOnlyText(bodyEl, currentTranslatedText);
      const streamLabel = " \u00b7 " + tr(deltaRes.vision ? "panel.visionStreaming" : "panel.streaming");
      setOnlyText(footEl, (deltaRes.model || "") + streamLabel);
      if (!dragged) placePanel(anchor);
    });
  }

  function showResult(res, anchor) {
    // Image fetch and capture errors can arrive while no panel is open, so make sure it is shown.
    ensurePanel();
    cancelFrameJob(MAIN_FRAME_JOB);
    if (!isOpen()) mainReturnFocusEl = rememberFocus(panel);
    panel.setAttribute("data-open", "");
    setBusy(bodyEl, false);
    if (res && res.ok) {
      currentTranslatedText = res.text || "";
      if (res.sourceText) {
        currentSourceText = res.sourceText;
      }
      mainResultDone = true;
      syncSourceButtons();

      bodyEl.innerHTML = "";
      const mainTxt = document.createElement("div");
      mainTxt.textContent = currentTranslatedText;
      bodyEl.appendChild(mainTxt);

      if (res.vision && currentSourceText) {
        const srcRow = document.createElement("div");
        srcRow.className = "bit-vision-src";
        const tag = document.createElement("span");
        tag.className = "bit-vision-src-tag";
        tag.textContent = tr("panel.sourceTag");
        const span = document.createElement("span");
        span.textContent = currentSourceText;
        srcRow.appendChild(tag);
        srcRow.appendChild(span);
        bodyEl.appendChild(srcRow);
      }

      const visionTag = res.vision ? " \u00b7 " + tr("panel.visionTag") : "";
      const glossaryTag =
        res.glossaryHits && res.glossaryHits > 0 ? " \u00b7 " + tr("panel.glossaryHits", res.glossaryHits) : "";
      const left =
        (res.model || "") +
        visionTag +
        glossaryTag +
        (res.cached ? " \u00b7 " + tr("panel.cached") : res.via ? " \u00b7 " + res.via : "");
      footEl.textContent = "";
      const lSpan = document.createElement("span");
      lSpan.textContent = left;
      const rSpan = document.createElement("span");
      rSpan.textContent = currentSourceText && res.studyCard !== false ? tr("panel.studyHint") : "";
      footEl.appendChild(lSpan);
      footEl.appendChild(rSpan);
      contextAvailable = !!(currentContext && currentSourceText && res.studyCard !== false);
      syncContextButton();
    } else {
      currentTranslatedText = "";
      mainResultDone = false;
      contextAvailable = false;
      syncContextButton();
      syncSourceButtons();
      bodyEl.innerHTML = "";
      const err = document.createElement("div");
      err.className = "bit-error";
      err.textContent = formatError(res);
      bodyEl.appendChild(err);
      footEl.textContent = res && res.via ? "via " + res.via : "";
    }
    if (!dragged) placePanel(anchor);
  }

  // ---- Study Card Rendering & Surgical Streaming Updates -----------------------------------

  function toggleStudyCard() {
    if (isStudyOpen()) {
      hideStudyCard();
      return;
    }
    if (!currentSourceText) return;
    openStudyCard(currentSourceText, currentAnchor, false);
  }

  function toggleContextStudy() {
    if (isStudyOpen() && studyState && studyState.context) {
      hideStudyCard();
      return;
    }
    if (!currentSourceText || !currentContext) return;
    openStudyCard(currentSourceText, currentAnchor, false, currentContext);
  }

  // The sentence a card was opened for, at the top of the Study Card: the selected word in bold and the phrases the
  // model gave as evidence marked. Built from text nodes only. `sent` says whether the request has gone out.
  function buildContextBox(context, evidence, sent) {
    const box = document.createElement("div");
    box.className = "bit-context-box";
    const line = document.createElement("div");
    line.className = "bit-context-text";
    const spans = SENTENCE.evidenceSpans(context.text, context.start, context.end, evidence);
    for (const part of SENTENCE.segmentsOf(context.text, context.start, context.end, spans)) {
      const piece = context.text.slice(part.start, part.end);
      if (!part.word && !part.mark) {
        line.appendChild(document.createTextNode(piece));
        continue;
      }
      let node = document.createTextNode(piece);
      if (part.mark) {
        const mark = document.createElement("mark");
        mark.className = "bit-context-evidence";
        mark.appendChild(node);
        node = mark;
      }
      if (part.word) {
        const strong = document.createElement("strong");
        strong.className = "bit-context-word";
        strong.appendChild(node);
        node = strong;
      }
      line.appendChild(node);
    }
    const note = document.createElement("div");
    note.className = "bit-context-note";
    note.textContent = tr(sent ? "study.contextSent" : "study.contextWillSend");
    box.appendChild(line);
    box.appendChild(note);
    return box;
  }

  // The evidence phrases of a card that are in its sentence, as they are written there.
  function foundEvidence(card, context) {
    const spans = SENTENCE.evidenceSpans(context.text, context.start, context.end, card && card.evidence);
    return spans.map((sp) => context.text.slice(sp.start, sp.end));
  }

  function buildSkeletonLoader() {
    const wrap = document.createElement("div");
    wrap.className = "bit-skeleton";
    ["title", "mid", "full"].forEach((w) => {
      const b = document.createElement("div");
      b.className = "bit-skel-bar";
      b.setAttribute("data-w", w);
      wrap.appendChild(b);
    });
    return wrap;
  }

  function showStudyLoading() {
    ensureStudyPanel();
    syncCompactBtn();
    syncSpeedBtn();
    studyLangBadge.style.display = "none";
    studyQuizBtn.style.display = "none";
    studyQuizBtn.removeAttribute("data-active");
    studyQuizBtn.textContent = tr("study.quiz");

    setBusy(studyBodyEl, true);
    studyBodyEl.textContent = "";
    if (studyState && studyState.context) studyBodyEl.appendChild(buildContextBox(studyState.context, [], false));
    studyBodyEl.appendChild(buildSkeletonLoader());

    setStudyFoot(
      tr(preferFlagshipStudyModel ? "study.loadingFlagship" : "study.loadingBalanced"),
      tr("study.noTrace")
    );
    if (!isStudyOpen()) studyReturnFocusEl = rememberFocus(studyPanel);
    studyPanel.setAttribute("data-open", "");
    const contextOpen = !!(studyState && studyState.context);
    if (studyTriggerBtn) {
      if (contextOpen) studyTriggerBtn.removeAttribute("data-active");
      else studyTriggerBtn.setAttribute("data-active", "");
    }
    if (contextTriggerBtn) {
      if (contextOpen) contextTriggerBtn.setAttribute("data-active", "");
      else contextTriggerBtn.removeAttribute("data-active");
    }
    placeStudyPanel();
  }

  function showStudyError(res) {
    ensureStudyPanel();
    setBusy(studyBodyEl, false);
    studyBodyEl.textContent = "";
    if (studyState && studyState.context) studyBodyEl.appendChild(buildContextBox(studyState.context, [], true));

    const err = document.createElement("div");
    err.className = "bit-error";
    err.textContent = formatError(res);

    const retry = document.createElement("button");
    retry.className = "bit-retry-btn";
    retry.type = "button";
    retry.textContent = tr("study.retry");
    retry.addEventListener("click", (e) => {
      if (!fromReader(e)) return;
      if (studyState && studyState.sourceText) {
        openStudyCard(studyState.sourceText, studyState.anchor, studyDragged, studyState.context);
      }
    });

    studyBodyEl.appendChild(err);
    studyBodyEl.appendChild(retry);
    setStudyFoot(res && res.via ? "via " + res.via : "", "");
    placeStudyPanel();
  }

  function stepCard(delta) {
    if (!studyState || !studyState.deck || !studyState.deck.cards) return;
    const n = studyState.deck.cards.length;
    if (n <= 1) return;
    stopSpeech();
    studyState.cardIndex = ((studyState.cardIndex || 0) + delta + n) % n;
    renderStudyDeck(true);
  }

  function selectCardIndex(idx) {
    if (!studyState || !studyState.deck || !studyState.deck.cards) return;
    if (idx < 0 || idx >= studyState.deck.cards.length || idx === studyState.cardIndex) return;
    stopSpeech();
    studyState.cardIndex = idx;
    renderStudyDeck(true);
  }

  function buildNavBar(cards, activeIdx) {
    const nav = document.createElement("div");
    nav.className = "bit-nav-bar";

    const chipList = document.createElement("div");
    chipList.className = "bit-chip-list";
    cards.forEach((c, i) => {
      const chip = document.createElement("button");
      chip.className = "bit-word-chip";
      chip.type = "button";
      if (i === activeIdx) chip.setAttribute("data-active", "");
      chip.textContent = i + 1 + ". " + c.term;
      chip.addEventListener("click", (e) => fromReader(e) && selectCardIndex(i));
      chipList.appendChild(chip);
    });

    const stepGroup = document.createElement("div");
    stepGroup.className = "bit-step-group";

    const prevBtn = document.createElement("button");
    prevBtn.className = "bit-step-btn";
    prevBtn.type = "button";
    prevBtn.title = tr("study.prev");
    nameFromTitle(prevBtn);
    prevBtn.textContent = "\u2039";
    prevBtn.addEventListener("click", (e) => fromReader(e) && stepCard(-1));

    const nextBtn = document.createElement("button");
    nextBtn.className = "bit-step-btn";
    nextBtn.type = "button";
    nextBtn.title = tr("study.next");
    nameFromTitle(nextBtn);
    nextBtn.textContent = "\u203a";
    nextBtn.addEventListener("click", (e) => fromReader(e) && stepCard(1));

    stepGroup.appendChild(prevBtn);
    stepGroup.appendChild(nextBtn);
    nav.appendChild(chipList);
    nav.appendChild(stepGroup);
    return nav;
  }

  function makeEditorialRow(kind, labelText, valueNodeOrString) {
    const row = document.createElement("div");
    row.className = "bit-row";
    const tag = document.createElement("span");
    tag.className = "bit-row-tag";
    tag.setAttribute("data-kind", kind);
    tag.textContent = labelText;

    const val = document.createElement("div");
    val.className = "bit-row-val";
    if (typeof valueNodeOrString === "string") {
      val.textContent = valueNodeOrString;
    } else if (valueNodeOrString) {
      val.appendChild(valueNodeOrString);
    }

    row.appendChild(tag);
    row.appendChild(val);
    return row;
  }

  function updateStudyFooterMeta() {
    if (!studyState || !studyState.deck) return;
    const deck = studyState.deck;
    const cards = deck.cards || [];
    const idx = Math.max(0, Math.min(studyState.cardIndex || 0, Math.max(0, cards.length - 1)));

    const leftParts = [];
    if (cards.length > 1) leftParts.push(idx + 1 + "/" + cards.length);
    if (studyState.model) {
      leftParts.push(studyState.model.replace("Index-Translate-", ""));
    }
    if (deck.streaming) leftParts.push(tr("study.loadingMore"));
    else if (studyState.cached) leftParts.push(tr("panel.cached"));
    else if (studyState.via) leftParts.push(studyState.via);

    setStudyFoot(leftParts.join(" \u00b7 "), tr("study.footKeys"));
  }

  // Surgical update when background SSE cards arrive while user is reading active card!
  function renderStudyDeck(forceFullRebuild) {
    if (!studyState || !studyState.deck) return;
    ensureStudyPanel();

    const deck = studyState.deck;
    const cards = deck.cards || [];
    const idx = Math.max(0, Math.min(studyState.cardIndex || 0, Math.max(0, cards.length - 1)));
    studyState.cardIndex = idx;

    studyLangBadge.textContent = (deck.sourceLang || "AUTO").toUpperCase();
    studyLangBadge.style.display = "inline-flex";
    studyQuizBtn.style.display = cards.length > 0 ? "inline-flex" : "none";

    // Surgical path: if active card (idx + term) is ALREADY rendered in DOM and only additional
    // sibling cards streamed in, patch ONLY the navigation bar & footer — zero DOM teardown!
    const activeCard = cards[idx];
    const renderedKey = studyBodyEl.getAttribute("data-rendered-card");
    const nextKey = activeCard
      ? idx + ":" + activeCard.term + ":" + (activeCard.example ? activeCard.example.source : "") + ":" + (activeCard.evidence || []).join("\u0001")
      : "";

    if (!forceFullRebuild && activeCard && renderedKey === nextKey) {
      const existingNav = studyBodyEl.querySelector(".bit-nav-bar");
      if (cards.length > 1) {
        const freshNav = buildNavBar(cards, idx);
        if (existingNav) existingNav.replaceWith(freshNav);
        else {
          const anchorEl = studyBodyEl.querySelector(".bit-head-row");
          if (anchorEl) studyBodyEl.insertBefore(freshNav, anchorEl);
        }
      }
      updateStudyFooterMeta();
      vocabStar.syncAll();
      if (!studyDragged) placeStudyPanel();
      return;
    }

    const prevScroll = studyBodyEl.scrollTop;
    studyBodyEl.textContent = "";
    studyBodyEl.setAttribute("data-rendered-card", nextKey);

    // 0. The sentence a "meaning in this sentence" card was opened for
    if (studyState.context) {
      studyBodyEl.appendChild(buildContextBox(studyState.context, activeCard ? activeCard.evidence : [], true));
    }

    // 1. Sentence Grammar Note
    if (deck.grammarNote) {
      const gBox = document.createElement("div");
      gBox.className = "bit-grammar-box";
      const gLabel = document.createElement("span");
      gLabel.className = "bit-grammar-label";
      gLabel.textContent = tr("study.grammar");
      const gText = document.createElement("span");
      gText.textContent = deck.grammarNote;
      gBox.appendChild(gLabel);
      gBox.appendChild(gText);
      studyBodyEl.appendChild(gBox);
    }

    if (cards.length === 0) {
      studyBodyEl.appendChild(buildSkeletonLoader());
      updateStudyFooterMeta();
      if (!studyDragged) placeStudyPanel();
      return;
    }

    const card = activeCard;
    const masked = !!(studyState.quizMode && !(studyState.revealedIndices && studyState.revealedIndices[idx]));

    // 2. Multi-card Flashcard Navigation
    if (cards.length > 1) {
      studyBodyEl.appendChild(buildNavBar(cards, idx));
    }

    // 3. Editorial Hero Row (Headword + Phonetic + Segmented Audio)
    const headRow = document.createElement("div");
    headRow.className = "bit-head-row";

    const headMain = document.createElement("div");
    headMain.className = "bit-head-main";

    const termLine = document.createElement("div");
    termLine.className = "bit-term-line";

    const termEl = document.createElement("span");
    termEl.className = "bit-term";
    termEl.textContent = card.term;
    termLine.appendChild(termEl);

    if (card.surface) {
      const surfEl = document.createElement("span");
      surfEl.className = "bit-surface-tag";
      surfEl.textContent = tr("study.inText", card.surface);
      termLine.appendChild(surfEl);
    }
    vocabStar.attachCardStar(termLine, () => liveStudyCard(idx, card.term), () => liveStudyContext(idx, card.term));
    headMain.appendChild(termLine);

    if (card.pos || card.register || card.reading) {
      const metaLine = document.createElement("div");
      metaLine.className = "bit-meta-line";
      if (card.pos) {
        const posEl = document.createElement("span");
        posEl.className = "bit-pos-tag";
        posEl.textContent = card.pos;
        metaLine.appendChild(posEl);
      }
      if (card.register) {
        const regEl = document.createElement("span");
        regEl.className = "bit-register-tag";
        regEl.textContent = card.register;
        metaLine.appendChild(regEl);
      }
      if (card.reading) {
        const readEl = document.createElement("span");
        readEl.className = "bit-reading";
        readEl.textContent = card.reading;
        metaLine.appendChild(readEl);
      }
      headMain.appendChild(metaLine);
    }

    const ttsSeg = document.createElement("div");
    ttsSeg.className = "bit-tts-seg";

    const ttsBtn = document.createElement("button");
    ttsBtn.className = "bit-tts-btn";
    ttsBtn.type = "button";
    ttsBtn.title = tr("study.speakTitle");
    ttsBtn.appendChild(makeIcon("speaker"));
    const ttsLabel = document.createElement("span");
    ttsLabel.textContent = tr("study.speak");
    ttsBtn.appendChild(ttsLabel);
    ttsBtn.addEventListener("click", (e) => fromReader(e) && speakText(card.term, deck.sourceLang, false));

    const slowBtn = document.createElement("button");
    slowBtn.className = "bit-tts-slow";
    slowBtn.type = "button";
    slowBtn.title = tr("study.slowTitle");
    slowBtn.textContent = "0.7x";
    slowBtn.addEventListener("click", (e) => fromReader(e) && speakText(card.term, deck.sourceLang, true));

    ttsSeg.appendChild(ttsBtn);
    ttsSeg.appendChild(slowBtn);

    headRow.appendChild(headMain);
    headRow.appendChild(ttsSeg);
    studyBodyEl.appendChild(headRow);

    // 4. Core Definition (or Self-Test Mask)
    if (card.meaning) {
      const meanBox = document.createElement("div");
      meanBox.className = "bit-meaning-box";
      if (masked) {
        meanBox.setAttribute("data-masked", "");
        meanBox.appendChild(makeIcon("eye"));
        const maskText = document.createElement("span");
        maskText.textContent = tr("study.reveal");
        meanBox.appendChild(maskText);
        meanBox.addEventListener("click", (e) => {
          if (!fromReader(e)) return;
          if (!studyState.revealedIndices) studyState.revealedIndices = {};
          studyState.revealedIndices[idx] = true;
          renderStudyDeck(true);
        });
      } else {
        meanBox.textContent = card.meaning;
      }
      studyBodyEl.appendChild(meanBox);
    }

    // 5. Editorial Hairline Insights (Nuance / Mnemonic / Click-to-Speak Collocations)
    if (!masked && (card.nuance || card.memoryAid || (card.collocations && card.collocations.length > 0))) {
      const insights = document.createElement("div");
      insights.className = "bit-insights";

      if (card.nuance) {
        insights.appendChild(makeEditorialRow("nuance", tr("study.nuance"), card.nuance));
      }
      if (card.memoryAid) {
        insights.appendChild(makeEditorialRow("memory", tr("study.memory"), card.memoryAid));
      }
      if (card.collocations && card.collocations.length > 0) {
        const colList = document.createElement("div");
        colList.className = "bit-colloc-list";
        card.collocations.forEach((item) => {
          const pill = document.createElement("button");
          pill.className = "bit-colloc-pill";
          pill.type = "button";
          pill.title = tr("study.collocSpeak");
          pill.textContent = item;
          pill.addEventListener("click", (e) => {
            if (!fromReader(e)) return;
            speakText(extractForeignPhrase(item), deck.sourceLang, false);
          });
          colList.appendChild(pill);
        });
        insights.appendChild(makeEditorialRow("colloc", tr("study.colloc"), colList));
      }
      studyBodyEl.appendChild(insights);
    }

    // 6. Context-Highlighted Bilingual Example
    if (card.example && (card.example.source || card.example.target)) {
      const exWrap = document.createElement("div");
      exWrap.className = "bit-example-wrap";

      const exBox = document.createElement("div");
      exBox.className = "bit-example-box";

      if (card.example.source) {
        const srcRow = document.createElement("div");
        srcRow.className = "bit-example-src";
        const srcSpan = document.createElement("span");
        appendHighlightedSentence(srcSpan, card.example.source, card.term, card.surface);

        const exAudio = document.createElement("div");
        exAudio.className = "bit-ex-audio";

        const exTts = document.createElement("button");
        exTts.className = "bit-tts-mini";
        exTts.type = "button";
        exTts.title = tr("study.exampleSpeak");
        nameFromTitle(exTts);
        exTts.appendChild(makeIcon("speaker"));
        exTts.addEventListener("click", (e) => fromReader(e) && speakText(card.example.source, deck.sourceLang, false));

        const exSlow = document.createElement("button");
        exSlow.className = "bit-tts-mini";
        exSlow.type = "button";
        exSlow.title = tr("study.exampleSlow");
        exSlow.textContent = "0.7x";
        exSlow.addEventListener("click", (e) => fromReader(e) && speakText(card.example.source, deck.sourceLang, true));

        exAudio.appendChild(exTts);
        exAudio.appendChild(exSlow);

        srcRow.appendChild(srcSpan);
        srcRow.appendChild(exAudio);
        exBox.appendChild(srcRow);
      }

      if (card.example.target && !masked) {
        const tgtDiv = document.createElement("div");
        tgtDiv.className = "bit-example-tgt";
        tgtDiv.textContent = card.example.target;
        exBox.appendChild(tgtDiv);
      }

      exWrap.appendChild(exBox);
      studyBodyEl.appendChild(exWrap);
    }

    updateStudyFooterMeta();
    vocabStar.syncAll();
    studyBodyEl.scrollTop = prevScroll;
    if (!studyDragged) placeStudyPanel();
  }

  // What the selection panel's star would save: the source and its finished translation.
  function getMainSentence() {
    if (!mainResultDone || !currentSourceText || !currentTranslatedText) return null;
    return {
      text: currentSourceText,
      translation: currentTranslatedText,
      sourceLanguage: SPEECH.speechTag(sourceSetting) || SPEECH.detectLanguage(currentSourceText) || ""
    };
  }

  // The study card at `idx` as it is now (the deck is replaced as cards stream in), or null while the deck is
  // still streaming or when the card shown is no longer the one with this term.
  function liveStudyCard(idx, term) {
    const deck = studyState && studyState.deck;
    if (!deck || deck.streaming || !Array.isArray(deck.cards)) return null;
    const card = deck.cards[idx];
    return card && card.term === term ? { card: card, deck: deck } : null;
  }

  // The sentence the card at `idx` was opened for, with the evidence phrases found in it, or null for an ordinary
  // card or one that is not complete (the star then offers no sentence).
  function liveStudyContext(idx, term) {
    const live = liveStudyCard(idx, term);
    const context = studyState && studyState.context;
    if (!live || !context) return null;
    return { text: context.text, start: context.start, end: context.end, evidence: foundEvidence(live.card, context) };
  }

  function applyStudyMessage(msg, text, anchor) {
    if (!msg) return;
    if (msg.type === "PARTIAL" && msg.deck) {
      const prevIdx = studyState ? studyState.cardIndex || 0 : 0;
      const prevQuiz = studyState ? !!studyState.quizMode : false;
      const prevRev = studyState ? studyState.revealedIndices || {} : {};
      studyState = {
        sourceText: text,
        context: studyState ? studyState.context : null,
        anchor: anchor,
        deck: msg.deck,
        model: msg.model,
        via: msg.via,
        cardIndex: prevIdx,
        quizMode: prevQuiz,
        revealedIndices: prevRev
      };
      renderStudyDeck(false);
    } else if (msg.type === "DONE") {
      disconnectStudyStream();
      if (msg.ok && msg.deck) {
        const prevIdx = studyState ? studyState.cardIndex || 0 : 0;
        const prevQuiz = studyState ? !!studyState.quizMode : false;
        const prevRev = studyState ? studyState.revealedIndices || {} : {};
        studyState = {
          sourceText: text,
          context: studyState ? studyState.context : null,
          anchor: anchor,
          deck: msg.deck,
          model: msg.model,
          via: msg.via,
          cached: !!msg.cached,
          cardIndex: prevIdx,
          quizMode: prevQuiz,
          revealedIndices: prevRev
        };
        setBusy(studyBodyEl, false);
        renderStudyDeck(false);
      } else {
        showStudyError(msg);
      }
    }
  }

  // context ({ text, start, end }) is only given by "meaning in this sentence": the request then carries the sentence.
  function openStudyCard(text, anchor, keepDraggedPosition, context) {
    const seq = ++studyReqSeq;
    disconnectStudyStream();
    studyDragged = Boolean(keepDraggedPosition);
    const ctx = context ? { text: context.text, start: context.start, end: context.end } : null;
    studyState = {
      sourceText: text,
      context: ctx,
      anchor: anchor,
      deck: null,
      cardIndex: 0,
      quizMode: false,
      revealedIndices: {}
    };
    showStudyLoading();

    const modelOverride = preferFlagshipStudyModel ? "Index-Translate-35B-A3B" : "";

    // 1. Progressive SSE port
    if (chrome && chrome.runtime && typeof chrome.runtime.connect === "function") {
      try {
        const port = chrome.runtime.connect({ name: "bili-study-stream" });
        studyPort = port;
        port.onMessage.addListener((msg) => {
          if (seq !== studyReqSeq) return;
          applyStudyMessage(msg, text, anchor);
        });
        onStreamLost(port, () => {
          if (seq !== studyReqSeq || studyPort !== port) return;
          studyPort = null;
          showStudyError({ status: 0, body: tr("error.streamLost") });
        });
        port.postMessage(
          ctx
            ? { type: "START_STUDY_STREAM", text: text, modelOverride: modelOverride, context: ctx }
            : { type: "START_STUDY_STREAM", text: text, modelOverride: modelOverride }
        );
        return;
      } catch (_) {
        disconnectStudyStream();
      }
    }

    // 2. Fallback single-shot message
    try {
      chrome.runtime.sendMessage(
        ctx
          ? { type: "BILI_STUDY_CARD", text: text, modelOverride: modelOverride, context: ctx }
          : { type: "BILI_STUDY_CARD", text: text, modelOverride: modelOverride },
        (res) => {
          if (seq !== studyReqSeq) return;
          if (chrome.runtime.lastError) {
            showStudyError({ status: 0, body: chrome.runtime.lastError.message });
            return;
          }
          applyStudyMessage({ type: "DONE", ...(res || {}) }, text, anchor);
        }
      );
    } catch (err) {
      if (seq !== studyReqSeq) return;
      showStudyError({ status: 0, body: String((err && err.message) || err) });
    }
  }

  // ---- Selection Reading & Primary Translation Trigger -------------------------------------

  function isTextControl(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName === "TEXTAREA") return true;
    if (el.tagName === "INPUT") {
      const t = (el.type || "text").toLowerCase();
      return t === "text" || t === "search" || t === "url" || t === "tel" || t === "email";
    }
    return false;
  }

  function isEditableFocus() {
    const a = document.activeElement;
    if (!a) return false;
    if (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT") return true;
    if (a.isContentEditable) return true;
    return false;
  }

  function readSelection(mouseEvent) {
    const active = document.activeElement;
    if (isTextControl(active)) {
      const start = active.selectionStart;
      const end = active.selectionEnd;
      if (typeof start === "number" && typeof end === "number" && end > start) {
        const text = active.value.slice(start, end).trim();
        const r = active.getBoundingClientRect();
        const anchor = mouseEvent
          ? { left: mouseEvent.clientX, top: mouseEvent.clientY - 16, bottom: mouseEvent.clientY + 12 }
          : { left: r.left, top: r.top, bottom: r.bottom };
        return { text: text, anchor: anchor, context: null };
      }
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;

    const range = sel.getRangeAt(0);
    // Strip injected immersive bilingual spans if the user triple-clicked a bilingual paragraph
    let text = "";
    try {
      const frag = range.cloneContents();
      frag.querySelectorAll("[data-bit-imm]").forEach((el) => el.remove());
      text = (frag.textContent || "").trim();
    } catch (_) {
      text = sel.toString().trim();
    }
    if (!text) return null;

    let rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      const list = range.getClientRects();
      if (list.length) rect = list[0];
    }
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      if (!mouseEvent) return null;
      rect = { left: mouseEvent.clientX, top: mouseEvent.clientY, bottom: mouseEvent.clientY };
    }
    return {
      text: text,
      anchor: { left: rect.left, top: rect.top, bottom: rect.bottom },
      context: SENTENCE.contextOfRange(range, text, document.documentElement.lang || navigator.language)
    };
  }

  function triggerTranslate(text, anchor, autoOpenStudy, context) {
    text = String(text || "").trim();
    if (!text) return;

    const seq = ++reqSeq;
    disconnectTranslateStream();
    if (isStudyOpen() && (!studyState || studyState.sourceText !== text)) {
      hideStudyCard();
    }

    currentSourceText = text;
    currentAnchor = anchor;
    currentContext = context || null;
    showLoading(anchor);

    if (autoOpenStudy) {
      openStudyCard(text, anchor, false);
    }

    if (chrome && chrome.runtime && typeof chrome.runtime.connect === "function") {
      try {
        const port = chrome.runtime.connect({ name: "bili-translate-stream" });
        translatePort = port;
        port.onMessage.addListener((msg) => {
          if (seq !== reqSeq || !msg) return;
          if (msg.type === "DELTA") {
            renderMainStreamingDelta(msg, anchor, seq);
          } else if (msg.type === "DONE") {
            disconnectTranslateStream();
            showResult(msg, anchor);
          }
        });
        onStreamLost(port, () => {
          if (seq !== reqSeq || translatePort !== port) return;
          translatePort = null;
          showResult({ ok: false, status: 0, body: tr("error.streamLost") }, anchor);
        });
        port.postMessage({ type: "START_TRANSLATE_STREAM", text: text });
        return;
      } catch (_) {
        disconnectTranslateStream();
      }
    }

    try {
      chrome.runtime.sendMessage({ type: "BILI_TRANSLATE", text: text }, (res) => {
        if (seq !== reqSeq) return;
        if (chrome.runtime.lastError) {
          showResult({ ok: false, status: 0, body: chrome.runtime.lastError.message }, anchor);
          return;
        }
        showResult(res, anchor);
      });
    } catch (err) {
      if (seq !== reqSeq) return;
      showResult({ ok: false, status: 0, body: String((err && err.message) || err) }, anchor);
    }
  }

  // ==========================================================================================
  // Zero-OCR Multimodal Vision Snip (Alt+S) & Right-Click Image Translation — the snip itself is content/snip.js
  // ==========================================================================================

  function triggerImageTranslate(dataUrl, anchor) {
    if (!dataUrl || !dataUrl.startsWith("data:image/")) return;

    const seq = ++reqSeq;
    disconnectTranslateStream();
    if (isStudyOpen()) {
      hideStudyCard();
    }

    currentSourceText = "";
    currentAnchor = anchor;
    currentContext = null;
    showLoading(anchor, true);

    if (chrome && chrome.runtime && typeof chrome.runtime.connect === "function") {
      try {
        const port = chrome.runtime.connect({ name: "bili-image-stream" });
        translatePort = port;
        port.onMessage.addListener((msg) => {
          if (seq !== reqSeq || !msg) return;
          if (msg.type === "DELTA") {
            renderMainStreamingDelta(msg, anchor, seq);
          } else if (msg.type === "DONE") {
            disconnectTranslateStream();
            showResult(msg, anchor);
          }
        });
        onStreamLost(port, () => {
          if (seq !== reqSeq || translatePort !== port) return;
          translatePort = null;
          showResult({ ok: false, status: 0, body: tr("error.streamLost") }, anchor);
        });
        port.postMessage({ type: "START_IMAGE_STREAM", dataUrl: dataUrl });
        return;
      } catch (_) {
        disconnectTranslateStream();
      }
    }

    showResult({ ok: false, status: 0, body: tr("error.visionPort") }, anchor);
  }

  // The star buttons of the vocabulary book. Without chrome.storage (the preview sandbox) they are not shown.
  const vocabStar = globalThis.BiliContent.vocabStar.create({
    tr,
    VOCAB: globalThis.BiliVocab,
    makeIcon,
    notify: showSpeechNotice,
    fromReader
  });

  // Finds the sentence of a selected word and lays it out (content/sentence.js).
  const SENTENCE = globalThis.BiliContent.sentence.create();

  function sameContext(a, b) {
    if (!a || !b) return !a && !b;
    return a.text === b.text && a.start === b.start && a.end === b.end;
  }

  const { startRegionSnip, cancelRegionSnip } = globalThis.BiliContent.snip.create({
    tr,
    fromReader,
    SNIP_MASK_ID,
    hideAll,
    showResult,
    triggerImageTranslate
  });

  // ==========================================================================================
  // Viewport-First Streaming Immersive Bilingual Webpage Engine (Alt+A) and annotate mode — in content/immersive.js
  // ==========================================================================================

  const {
    toggleImmersivePage,
    stopImmersivePage,
    ensureImmBar,
    onAnnotateKnownChanged,
    getImmBar,
    setImmBar,
    isImmActive
  } = globalThis.BiliContent.immersive.create({
    tr,
    fromReader,
    drawOnNextFrame,
    cancelFrameJob,
    setOnlyText,
    nameFromTitle,
    PANEL_ID,
    STUDY_PANEL_ID,
    SNIP_MASK_ID,
    MAX_LEN
  });

  // The panels and the bilingual bar are built once and reused, so a language change drops them;
  // they are built again, in the new language, the next time they are needed.
  function applyUiLang(setting) {
    const next = I18N.resolveLang(setting);
    if (next === uiLang) return;
    uiLang = next;
    cancelRegionSnip();
    hideAll();
    if (panel) panel.remove();
    if (studyPanel) studyPanel.remove();
    panel = null;
    studyPanel = null;
    if (getImmBar()) {
      getImmBar().remove();
      setImmBar(null);
      if (isImmActive()) {
        ensureImmBar();
        getImmBar().setAttribute("data-open", "");
      }
    }
  }

  if (chrome && chrome.storage && chrome.storage.sync) {
    try {
      chrome.storage.sync.get({ uiLang: "auto", source: "auto" }, (cfg) => {
        void (chrome.runtime && chrome.runtime.lastError);
        sourceSetting = cfg && typeof cfg.source === "string" ? cfg.source : "auto";
        applyUiLang(cfg && cfg.uiLang);
        // Set once the saved language is in effect; the end-to-end tests wait for it.
        window.__biliIndexTranslateLang = uiLang;
      });
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "sync") return;
        if (changes.source) sourceSetting = typeof changes.source.newValue === "string" ? changes.source.newValue : "auto";
        if (!changes.uiLang) return;
        applyUiLang(changes.uiLang.newValue);
        window.__biliIndexTranslateLang = uiLang;
      });
    } catch (_) {}
  }

  // The words marked as known live in chrome.storage.local and only the background writes them; this
  // page learns about changes (made in any tab) from the event.
  if (chrome && chrome.storage && chrome.storage.onChanged) {
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !changes || !changes.annotateKnown) return;
        onAnnotateKnownChanged(changes.annotateKnown);
      });
    } catch (_) {}
  }

  document.addEventListener("mouseup", (e) => {
    if (!fromReader(e) || e.button !== 0) return;
    if (
      (panel && panel.contains(e.target)) ||
      (studyPanel && studyPanel.contains(e.target)) ||
      (getImmBar() && getImmBar().contains(e.target))
    ) {
      return;
    }

    setTimeout(() => {
      const picked = readSelection(e);
      if (!picked || picked.text.length < MIN_LEN || picked.text.length > MAX_LEN) return;
      if (isOpen() && picked.text === currentSourceText && sameContext(picked.context, currentContext)) return;
      triggerTranslate(picked.text, picked.anchor, false, picked.context);
    }, 10);
  });

  document.addEventListener("mousedown", (e) => {
    if (!fromReader(e)) return;
    const inMain = panel && panel.contains(e.target);
    const inStudy = studyPanel && studyPanel.contains(e.target);
    if (!inMain && !inStudy && (isOpen() || isStudyOpen())) {
      hideAll();
    }
  });

  document.addEventListener(
    "contextmenu",
    (e) => {
      if (!fromReader(e)) return;
      lastContextTarget = e.target;
      lastContextPoint = { x: e.clientX, y: e.clientY };
    },
    true
  );

  // ---- Keyboard Shortcuts ------------------------------------------------------------------
  // Alt+A = toggle Immersive Bilingual Webpage | Alt+S = Zero-OCR Region Snip Image Translate
  // S = toggle Study Card | Space / Shift+Space = speak word (1x / 0.7x)
  // E / Shift+E = speak example (1x / 0.7x) | F = flip self-test | D = compact/detailed
  // M = 9B/35B model toggle | C = copy card/translation | 1-4 or ←/→ = switch cards | Esc = close
  document.addEventListener("keydown", (e) => {
    if (!fromReader(e)) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === "KeyA" || e.key === "a" || e.key === "A")) {
      e.preventDefault();
      toggleImmersivePage();
      return;
    }

    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === "KeyS" || e.key === "s" || e.key === "S")) {
      if (window === window.top) {
        e.preventDefault();
        startRegionSnip();
      }
      return;
    }

    if (!isOpen() && !isStudyOpen()) return;

    if (e.key === "Escape") {
      hideAll();
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey || isEditableFocus()) return;

    const k = e.key;
    if (k === "s" || k === "S") {
      if (currentSourceText) {
        e.preventDefault();
        toggleStudyCard();
      }
      return;
    }

    if (k === "c" || k === "C") {
      e.preventDefault();
      if (isStudyOpen() && studyState && studyState.deck) {
        copyActiveStudyCard();
      } else if (currentTranslatedText) {
        copyToClipboard(currentTranslatedText, mainCopyBtn, "");
      }
      return;
    }

    if (!isStudyOpen() || !studyState || !studyState.deck) return;
    const cards = studyState.deck.cards || [];
    if (cards.length === 0) return;
    const idx = Math.max(0, Math.min(studyState.cardIndex || 0, cards.length - 1));
    const card = cards[idx];

    if (k === " " || e.code === "Space") {
      e.preventDefault();
      speakText(card.term, studyState.deck.sourceLang, e.shiftKey);
    } else if (k === "e" || k === "E") {
      if (card.example && card.example.source) {
        e.preventDefault();
        speakText(card.example.source, studyState.deck.sourceLang, e.shiftKey);
      }
    } else if (k === "f" || k === "F") {
      e.preventDefault();
      if (studyState.quizMode && !(studyState.revealedIndices && studyState.revealedIndices[idx])) {
        if (!studyState.revealedIndices) studyState.revealedIndices = {};
        studyState.revealedIndices[idx] = true;
        renderStudyDeck(true);
      } else {
        toggleQuizMode();
      }
    } else if (k === "d" || k === "D") {
      e.preventDefault();
      toggleCompactMode();
    } else if (k === "m" || k === "M") {
      e.preventDefault();
      toggleStudyModel();
    } else if (k === "ArrowLeft") {
      if (cards.length > 1) {
        e.preventDefault();
        stepCard(-1);
      }
    } else if (k === "ArrowRight") {
      if (cards.length > 1) {
        e.preventDefault();
        stepCard(1);
      }
    } else if (k >= "1" && k <= "4") {
      const targetIdx = Number(k) - 1;
      if (targetIdx < cards.length) {
        e.preventDefault();
        selectCardIndex(targetIdx);
      }
    }
  });

  window.addEventListener("pagehide", () => {
    cancelRegionSnip();
    hideAll();
    if (isImmActive()) stopImmersivePage();
    // The cache is shared by every tab. Frames come and go while a page is being read (ads, embeds),
    // so only leaving the page itself empties it.
    if (window === window.top) {
      try { chrome.runtime.sendMessage({ type: "BILI_PURGE_VOLATILE" }); } catch (_) {}
    }
  });

  function resolveContextImageAnchor() {
    if (lastContextTarget && lastContextTarget.getBoundingClientRect) {
      const r = lastContextTarget.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        return {
          left: Math.max(VIEWPORT_GAP, Math.round(r.left)),
          top: Math.max(VIEWPORT_GAP, Math.round(r.top)),
          bottom: Math.min(window.innerHeight - VIEWPORT_GAP, Math.round(r.bottom))
        };
      }
    }
    if (lastContextPoint) {
      return { left: lastContextPoint.x, top: lastContextPoint.y, bottom: lastContextPoint.y + 8 };
    }
    return {
      left: Math.max(VIEWPORT_GAP, Math.round((window.innerWidth - 360) / 2)),
      top: 80,
      bottom: 80
    };
  }

  if (chrome && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg) return;
      if (msg.type === "BILI_TOGGLE_IMMERSIVE") {
        toggleImmersivePage();
        return;
      }
      if (msg.type === "BILI_START_SNIP") {
        startRegionSnip();
        return;
      }
      if (msg.type === "BILI_CONTEXT_IMAGE_DATA" && msg.dataUrl) {
        triggerImageTranslate(msg.dataUrl, resolveContextImageAnchor());
        return;
      }
      if (msg.type === "BILI_CONTEXT_IMAGE_ERROR") {
        showResult({ ok: false, status: 0, body: msg.body || tr("error.imageLoad") }, resolveContextImageAnchor());
        return;
      }
      if (msg.type !== "BILI_CONTEXT_TRANSLATE" && msg.type !== "BILI_CONTEXT_STUDY") return;

      const picked = readSelection(null);
      const text = (picked && picked.text) || String(msg.text || "").trim();
      if (!text) return;

      const anchor = (picked && picked.anchor) || {
        left: Math.max(VIEWPORT_GAP, Math.round((window.innerWidth - 360) / 2)),
        top: 80,
        bottom: 80
      };
      triggerTranslate(text, anchor, msg.type === "BILI_CONTEXT_STUDY", picked && picked.text === text ? picked.context : null);
    });
  }
})();
