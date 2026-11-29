// content.js — Editorial Minimalist Dual-Popup Companion (SSE Streaming + Zero Trace)
(function () {
  "use strict";

  if (window.__biliIndexTranslateLoaded) return;
  window.__biliIndexTranslateLoaded = true;

  const PANEL_ID = "bili-index-translate-panel";
  const STUDY_PANEL_ID = "bili-index-study-panel";
  const IMM_BAR_ID = "bili-index-imm-bar";
  const SNIP_MASK_ID = "bili-index-snip-mask";
  const MIN_LEN = 2;
  const MAX_LEN = 3000;
  const VIEWPORT_GAP = 12;
  const COMPANION_GAP = 10;
  const MAX_SNIP_EDGE_PX = 1440;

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

  // Voice choice and language guess for reading aloud (speech.js, the desktop app's rules).
  const SPEECH = globalThis.BiliSpeech;
  const VOICE_WAIT_MS = 1500;
  const NOTICE_MS = 5000;

  // Session-only UI preferences (volatile RAM only, never written to storage)
  let preferFlagshipStudyModel = false;
  let compactStudyMode = false;

  // Ephemeral active selection & study state — wiped on close
  let currentSourceText = "";
  let currentTranslatedText = "";
  let currentAnchor = null;
  let studyState = null;
  let footFlashTimer = null;
  // Speech notices ("no voice for this language"): one line under each panel's body, read out by screen readers.
  let mainNoticeEl = null;
  let studyNoticeEl = null;
  const noticeTimers = { main: null, study: null };
  let speechSeq = 0;
  let snipMask = null;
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
  // common words (en, es, fr, de, it, pt); en-US when nothing is clear.
  function inferQuickLang(text) {
    return SPEECH.guessLanguage(text);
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
      toggleStudyCard();
    });

    const closeBtn = document.createElement("button");
    closeBtn.className = "bit-close";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", tr("panel.close"));
    closeBtn.textContent = "\u00d7";
    closeBtn.addEventListener("click", hideAll);

    actions.appendChild(mainSpeakBtn);
    actions.appendChild(mainCopyBtn);
    actions.appendChild(studyTriggerBtn);
    actions.appendChild(closeBtn);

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
      toggleCompactMode();
    });

    studySpeedBtn = document.createElement("button");
    studySpeedBtn.className = "bit-pill-ctrl";
    studySpeedBtn.type = "button";
    syncSpeedBtn();
    studySpeedBtn.addEventListener("click", (e) => {
      e.stopPropagation();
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
      copyActiveStudyCard();
    });

    const closeBtn = document.createElement("button");
    closeBtn.className = "bit-close";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", tr("study.close"));
    closeBtn.textContent = "\u00d7";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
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
      openStudyCard(studyState.sourceText, studyState.anchor, studyDragged);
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
      if (e.button !== 0 || e.target.closest("button")) return;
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
  }

  function showLoading(anchor, isVision) {
    ensurePanel();
    cancelFrameJob(MAIN_FRAME_JOB);
    dragged = false;
    currentTranslatedText = "";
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

  function formatError(res) {
    if (!res) return tr("error.noResponse");
    const head = res.status ? "HTTP " + res.status : tr("error.requestFailed");
    let hint = "";
    if (res.status === 412) {
      hint = "\n" + tr(res.via === "relay" ? "error.hint412Relay" : "error.hint412Direct");
    }
    return head + (res.body ? "\n" + res.body : "") + hint;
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
    } else {
      currentTranslatedText = "";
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
    studyBodyEl.appendChild(buildSkeletonLoader());

    setStudyFoot(
      tr(preferFlagshipStudyModel ? "study.loadingFlagship" : "study.loadingBalanced"),
      tr("study.noTrace")
    );
    if (!isStudyOpen()) studyReturnFocusEl = rememberFocus(studyPanel);
    studyPanel.setAttribute("data-open", "");
    if (studyTriggerBtn) studyTriggerBtn.setAttribute("data-active", "");
    placeStudyPanel();
  }

  function showStudyError(res) {
    ensureStudyPanel();
    setBusy(studyBodyEl, false);
    studyBodyEl.textContent = "";

    const err = document.createElement("div");
    err.className = "bit-error";
    err.textContent = formatError(res);

    const retry = document.createElement("button");
    retry.className = "bit-retry-btn";
    retry.type = "button";
    retry.textContent = tr("study.retry");
    retry.addEventListener("click", () => {
      if (studyState && studyState.sourceText) {
        openStudyCard(studyState.sourceText, studyState.anchor, studyDragged);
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
      chip.addEventListener("click", () => selectCardIndex(i));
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
    prevBtn.addEventListener("click", () => stepCard(-1));

    const nextBtn = document.createElement("button");
    nextBtn.className = "bit-step-btn";
    nextBtn.type = "button";
    nextBtn.title = tr("study.next");
    nameFromTitle(nextBtn);
    nextBtn.textContent = "\u203a";
    nextBtn.addEventListener("click", () => stepCard(1));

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
      ? idx + ":" + activeCard.term + ":" + (activeCard.example ? activeCard.example.source : "")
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
      if (!studyDragged) placeStudyPanel();
      return;
    }

    const prevScroll = studyBodyEl.scrollTop;
    studyBodyEl.textContent = "";
    studyBodyEl.setAttribute("data-rendered-card", nextKey);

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
    ttsBtn.addEventListener("click", () => speakText(card.term, deck.sourceLang, false));

    const slowBtn = document.createElement("button");
    slowBtn.className = "bit-tts-slow";
    slowBtn.type = "button";
    slowBtn.title = tr("study.slowTitle");
    slowBtn.textContent = "0.7x";
    slowBtn.addEventListener("click", () => speakText(card.term, deck.sourceLang, true));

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
        meanBox.addEventListener("click", () => {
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
          pill.addEventListener("click", () => {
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
        exTts.addEventListener("click", () => speakText(card.example.source, deck.sourceLang, false));

        const exSlow = document.createElement("button");
        exSlow.className = "bit-tts-mini";
        exSlow.type = "button";
        exSlow.title = tr("study.exampleSlow");
        exSlow.textContent = "0.7x";
        exSlow.addEventListener("click", () => speakText(card.example.source, deck.sourceLang, true));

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
    studyBodyEl.scrollTop = prevScroll;
    if (!studyDragged) placeStudyPanel();
  }

  function applyStudyMessage(msg, text, anchor) {
    if (!msg) return;
    if (msg.type === "PARTIAL" && msg.deck) {
      const prevIdx = studyState ? studyState.cardIndex || 0 : 0;
      const prevQuiz = studyState ? !!studyState.quizMode : false;
      const prevRev = studyState ? studyState.revealedIndices || {} : {};
      studyState = {
        sourceText: text,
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

  function openStudyCard(text, anchor, keepDraggedPosition) {
    const seq = ++studyReqSeq;
    disconnectStudyStream();
    studyDragged = Boolean(keepDraggedPosition);
    studyState = {
      sourceText: text,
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
        port.postMessage({ type: "START_STUDY_STREAM", text: text, modelOverride: modelOverride });
        return;
      } catch (_) {
        disconnectStudyStream();
      }
    }

    // 2. Fallback single-shot message
    try {
      chrome.runtime.sendMessage(
        { type: "BILI_STUDY_CARD", text: text, modelOverride: modelOverride },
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
        return { text: text, anchor: anchor };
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
    return { text: text, anchor: { left: rect.left, top: rect.top, bottom: rect.bottom } };
  }

  function triggerTranslate(text, anchor, autoOpenStudy) {
    text = String(text || "").trim();
    if (!text) return;

    const seq = ++reqSeq;
    disconnectTranslateStream();
    if (isStudyOpen() && (!studyState || studyState.sourceText !== text)) {
      hideStudyCard();
    }

    currentSourceText = text;
    currentAnchor = anchor;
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
  // Zero-OCR Multimodal Vision Snip (Alt+S) & Right-Click Image Translation
  // ==========================================================================================

  function downscaleCanvasDims(w, h) {
    const maxEdge = Math.max(w, h);
    if (maxEdge <= MAX_SNIP_EDGE_PX) return { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) };
    const ratio = MAX_SNIP_EDGE_PX / maxEdge;
    return {
      width: Math.max(1, Math.round(w * ratio)),
      height: Math.max(1, Math.round(h * ratio))
    };
  }

  function cropDataUrlToRect(fullDataUrl, cssRect) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          const scaleX = img.naturalWidth / Math.max(1, window.innerWidth);
          const scaleY = img.naturalHeight / Math.max(1, window.innerHeight);
          const sx = Math.max(0, Math.round(cssRect.left * scaleX));
          const sy = Math.max(0, Math.round(cssRect.top * scaleY));
          const sw = Math.min(img.naturalWidth - sx, Math.max(1, Math.round(cssRect.width * scaleX)));
          const sh = Math.min(img.naturalHeight - sy, Math.max(1, Math.round(cssRect.height * scaleY)));
          const outDims = downscaleCanvasDims(sw, sh);

          const canvas = document.createElement("canvas");
          canvas.width = outDims.width;
          canvas.height = outDims.height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outDims.width, outDims.height);
          resolve(canvas.toDataURL("image/png"));
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => reject(new Error(tr("error.decodeCapture")));
      img.src = fullDataUrl;
    });
  }

  // Fallback for sandbox / environments without chrome.tabs.captureVisibleTab:
  // crops overlapping <canvas> or <img> elements directly in RAM.
  function cropDomVisualFallback(cssRect) {
    const candidates = document.querySelectorAll("canvas, img");
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      const r = el.getBoundingClientRect();
      if (r.width < 12 || r.height < 12) continue;
      const ix0 = Math.max(cssRect.left, r.left);
      const iy0 = Math.max(cssRect.top, r.top);
      const ix1 = Math.min(cssRect.left + cssRect.width, r.right);
      const iy1 = Math.min(cssRect.top + cssRect.height, r.bottom);
      if (ix1 - ix0 < 12 || iy1 - iy0 < 12) continue;

      try {
        const srcW = el.tagName === "CANVAS" ? el.width : el.naturalWidth;
        const srcH = el.tagName === "CANVAS" ? el.height : el.naturalHeight;
        if (!srcW || !srcH) continue;
        const scaleX = srcW / r.width;
        const scaleY = srcH / r.height;
        const sx = Math.max(0, Math.round((ix0 - r.left) * scaleX));
        const sy = Math.max(0, Math.round((iy0 - r.top) * scaleY));
        const sw = Math.max(1, Math.round((ix1 - ix0) * scaleX));
        const sh = Math.max(1, Math.round((iy1 - iy0) * scaleY));
        const outDims = downscaleCanvasDims(sw, sh);
        const canvas = document.createElement("canvas");
        canvas.width = outDims.width;
        canvas.height = outDims.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(el, sx, sy, sw, sh, 0, 0, outDims.width, outDims.height);
        return canvas.toDataURL("image/png");
      } catch (_) {}
    }
    return "";
  }

  function triggerImageTranslate(dataUrl, anchor) {
    if (!dataUrl || !dataUrl.startsWith("data:image/")) return;

    const seq = ++reqSeq;
    disconnectTranslateStream();
    if (isStudyOpen()) {
      hideStudyCard();
    }

    currentSourceText = "";
    currentAnchor = anchor;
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

  function cancelRegionSnip() {
    if (snipMask) {
      snipMask.remove();
      snipMask = null;
    }
  }

  function startRegionSnip() {
    if (window !== window.top) return;
    if (snipMask) {
      cancelRegionSnip();
      return;
    }
    hideAll();

    const mask = document.createElement("div");
    mask.id = SNIP_MASK_ID;

    const hint = document.createElement("div");
    hint.className = "bit-snip-hint";
    hint.textContent = tr("snip.hint");

    const box = document.createElement("div");
    box.className = "bit-snip-box";

    mask.appendChild(box);
    mask.appendChild(hint);
    document.documentElement.appendChild(mask);
    snipMask = mask;

    let startX = 0;
    let startY = 0;
    let dragging = false;

    const cleanupListeners = () => {
      window.removeEventListener("keydown", onEsc, true);
    };

    const onEsc = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        cleanupListeners();
        cancelRegionSnip();
      }
    };
    window.addEventListener("keydown", onEsc, true);

    mask.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      cleanupListeners();
      cancelRegionSnip();
    });

    mask.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) {
        cleanupListeners();
        cancelRegionSnip();
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      dragging = true;
      startX = ev.clientX;
      startY = ev.clientY;
      mask.setAttribute("data-dragging", "1");
      box.style.display = "block";
      box.style.left = startX + "px";
      box.style.top = startY + "px";
      box.style.width = "0px";
      box.style.height = "0px";
    });

    mask.addEventListener("mousemove", (ev) => {
      if (!dragging) return;
      const x0 = Math.min(startX, ev.clientX);
      const y0 = Math.min(startY, ev.clientY);
      const w = Math.abs(ev.clientX - startX);
      const h = Math.abs(ev.clientY - startY);
      box.style.left = x0 + "px";
      box.style.top = y0 + "px";
      box.style.width = w + "px";
      box.style.height = h + "px";
    });

    mask.addEventListener("mouseup", (ev) => {
      if (!dragging) return;
      dragging = false;
      cleanupListeners();

      const left = Math.min(startX, ev.clientX);
      const top = Math.min(startY, ev.clientY);
      const width = Math.abs(ev.clientX - startX);
      const height = Math.abs(ev.clientY - startY);

      cancelRegionSnip();
      if (width < 14 || height < 14) return;

      const cssRect = { left: left, top: top, width: width, height: height };
      const anchor = {
        left: left,
        top: top,
        bottom: top + height
      };

      // Wait two animation frames so the snip overlay disappears completely from compositor before capture
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          try {
            chrome.runtime.sendMessage({ type: "BILI_CAPTURE_TAB" }, (res) => {
              void (chrome.runtime && chrome.runtime.lastError);
              if (res && res.ok && res.dataUrl) {
                cropDataUrlToRect(res.dataUrl, cssRect)
                  .then((croppedUrl) => triggerImageTranslate(croppedUrl, anchor))
                  .catch((err) =>
                    showResult({ ok: false, status: 0, body: String((err && err.message) || err) }, anchor)
                  );
                return;
              }
              const fallbackUrl = cropDomVisualFallback(cssRect);
              if (fallbackUrl) {
                triggerImageTranslate(fallbackUrl, anchor);
              } else {
                showResult(
                  { ok: false, status: 0, body: (res && res.body) || tr("error.capture") },
                  anchor
                );
              }
            });
          } catch (err) {
            const fallbackUrl = cropDomVisualFallback(cssRect);
            if (fallbackUrl) {
              triggerImageTranslate(fallbackUrl, anchor);
            } else {
              showResult({ ok: false, status: 0, body: String((err && err.message) || err) }, anchor);
            }
          }
        });
      });
    });
  }

  // ==========================================================================================
  // Viewport-First Streaming Immersive Bilingual Webpage Engine (Alt+A)
  // ==========================================================================================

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
      immViewMode = immViewMode === "bilingual" ? "target-only" : "bilingual";
      syncImmModeUi();
    });

    immModelBtn = document.createElement("button");
    immModelBtn.className = "bit-imm-btn";
    immModelBtn.type = "button";
    immModelBtn.title = tr("imm.modelTitle");
    immModelBtn.addEventListener("click", (e) => {
      e.stopPropagation();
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
    if (!immOpenNote) return;
    if (immOpenNote.tag.contains(e.target) || immOpenNote.known.contains(e.target)) return;
    closeImmNoteAction();
  }

  function onImmNoteKeydown(e) {
    if (e.key !== "Escape" || !immOpenNote) return;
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
    if (immBar) {
      immBar.remove();
      immBar = null;
      if (immActive) {
        ensureImmBar();
        immBar.setAttribute("data-open", "");
      }
    }
  }

  if (chrome && chrome.storage && chrome.storage.sync) {
    try {
      chrome.storage.sync.get({ uiLang: "auto" }, (cfg) => {
        void (chrome.runtime && chrome.runtime.lastError);
        applyUiLang(cfg && cfg.uiLang);
        // Set once the saved language is in effect; the end-to-end tests wait for it.
        window.__biliIndexTranslateLang = uiLang;
      });
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "sync" || !changes.uiLang) return;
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
    if (e.button !== 0) return;
    if (
      (panel && panel.contains(e.target)) ||
      (studyPanel && studyPanel.contains(e.target)) ||
      (immBar && immBar.contains(e.target))
    ) {
      return;
    }

    setTimeout(() => {
      const picked = readSelection(e);
      if (!picked || picked.text.length < MIN_LEN || picked.text.length > MAX_LEN) return;
      if (isOpen() && picked.text === currentSourceText) return;
      triggerTranslate(picked.text, picked.anchor, false);
    }, 10);
  });

  document.addEventListener("mousedown", (e) => {
    const inMain = panel && panel.contains(e.target);
    const inStudy = studyPanel && studyPanel.contains(e.target);
    if (!inMain && !inStudy && (isOpen() || isStudyOpen())) {
      hideAll();
    }
  });

  document.addEventListener(
    "contextmenu",
    (e) => {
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
    if (immActive) stopImmersivePage();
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
      triggerTranslate(text, anchor, msg.type === "BILI_CONTEXT_STUDY");
    });
  }
})();
