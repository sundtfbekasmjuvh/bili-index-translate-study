// bg/ports.js - study card and translate entry points, streaming ports.
// Part of the background service worker (split out of background.js). Loaded by importScripts in the
// worker and by require in Node (unit tests); the code is moved, not changed.
(function (root) {
"use strict";
const isNode = typeof module !== "undefined" && module.exports;
const { tr, MAX_LEN, getSettings, stripSlashes, resolveStudyModel, lruGet, volatileStudyCache, lruSet, DEFAULTS, volatileTranslateCache, isIndexModelOrHost, sourceSetting } = isNode ? require("./core.js") : root.BiliBg.core;
const { matchGlossaryHits, glossarySignature, attachIndexTemplateKwargs, buildStudyMessages, buildTranslateMessages, cleanStudyContext, studyContextKey } = isNode ? require("./prompts.js") : root.BiliBg.prompts;
const { extractPartialStudyDeck, parseStudyCardJson } = isNode ? require("./cards.js") : root.BiliBg.cards;
const { textEngine, textOnlyUnsupported, engineTranslate } = isNode ? require("./engines.js") : root.BiliBg.engines;
const { runChatStream, readChatContent, callChatCompletion, streamTranslation, streamVisionTranslation, streamImmersiveBatch } = isNode ? require("./chat.js") : root.BiliBg.chat;
const { streamAnnotateBatch } = isNode ? require("./annotate-mode.js") : root.BiliBg.annotateMode;

async function streamStudyCard(text, modelOverride, onPartial, externalSignal, rawContext) {
  text = String(text || "").trim();
  if (!text) return { ok: false, status: 0, body: tr("bg.nothingToAnalyze") };
  if (text.length > MAX_LEN) return { ok: false, status: 0, body: tr("bg.tooLong", MAX_LEN) };

  const s = await getSettings();
  const textOnly = textEngine(s);
  if (textOnly) return textOnlyUnsupported("bg.feature.study", textOnly);
  const base = stripSlashes(s.base);
  const activeModel = resolveStudyModel(s.model, modelOverride);
  const hits = matchGlossaryHits(s.glossary, text);
  const context = cleanStudyContext(rawContext, text);
  const cacheKey = activeModel + "|" + s.target + "|" + sourceSetting(s) + "|" + base + "|" + glossarySignature(hits) + "|" + text + studyContextKey(context);
  const hit = lruGet(volatileStudyCache, cacheKey);
  if (hit) {
    return { ok: true, deck: hit.deck, model: hit.model, via: hit.via, cached: true };
  }

  const body = attachIndexTemplateKwargs(
    {
      model: activeModel,
      stream: true,
      temperature: 0.2,
      max_tokens: 1100,
      messages: buildStudyMessages(text, s.target, hits, s.source, context)
    },
    activeModel,
    base
  );

  return runChatStream(s, base, body, externalSignal, async (res, via, touch) => {
    let lastEmitSignature = "";
    let cappedDeck = null;
    const raw = await readChatContent(res, (full) => {
      if (typeof onPartial !== "function") return;
      const partial = extractPartialStudyDeck(full, text, s.source);
      if (!partial) return;
      const sig = partial.grammarNote.length + ":" + partial.cards.length;
      if (sig !== lastEmitSignature) {
        lastEmitSignature = sig;
        onPartial({ partial: true, deck: partial, model: activeModel, via: via });
      }
      if (partial.cards.length >= 4) {
        cappedDeck = {
          mode: partial.mode,
          sourceLang: partial.sourceLang,
          grammarNote: partial.grammarNote,
          cards: partial.cards
        };
        return false;
      }
    }, touch);

    const deck = cappedDeck || parseStudyCardJson(raw, text, s.source);
    if (!deck) return { ok: false, status: 200, body: tr("bg.emptyStudy"), via: via };
    lruSet(volatileStudyCache, cacheKey, { deck: deck, model: activeModel, via: via });
    return { ok: true, deck: deck, model: activeModel, via: via };
  });
}

async function translate(text) {
  text = String(text || "").trim();
  if (!text) return { ok: false, status: 0, body: tr("bg.nothingToTranslate") };
  if (text.length > MAX_LEN) return { ok: false, status: 0, body: tr("bg.tooLong", MAX_LEN) };

  const s = await getSettings();
  const textOnly = textEngine(s);
  if (textOnly) return engineTranslate(textOnly, s, text);
  const activeModel = String(s.model || DEFAULTS.model).trim();
  const base = stripSlashes(s.base);
  const hits = matchGlossaryHits(s.glossary, text);
  const cacheKey = activeModel + "|" + s.target + "|" + sourceSetting(s) + "|" + base + "|" + glossarySignature(hits) + "|" + text;
  const hit = lruGet(volatileTranslateCache, cacheKey);
  if (hit) return { ok: true, ...hit, cached: true };

  const isIndex = isIndexModelOrHost(activeModel, base);
  const res = await callChatCompletion(
    buildTranslateMessages(text, s.target, activeModel, base, hits, s.source),
    s,
    isIndex ? 0.0 : 0.2,
    activeModel,
    undefined,
    { retry: true }
  );
  if (!res.ok) return res;
  const out = { text: res.content, model: res.model, via: res.via, glossaryHits: hits.length };
  lruSet(volatileTranslateCache, cacheKey, out);
  return { ok: true, ...out };
}

async function generateStudyCard(text, modelOverride, rawContext) {
  text = String(text || "").trim();
  if (!text) return { ok: false, status: 0, body: tr("bg.nothingToAnalyze") };
  if (text.length > MAX_LEN) return { ok: false, status: 0, body: tr("bg.tooLong", MAX_LEN) };

  const s = await getSettings();
  const textOnly = textEngine(s);
  if (textOnly) return textOnlyUnsupported("bg.feature.study", textOnly);
  const base = stripSlashes(s.base);
  const activeModel = resolveStudyModel(s.model, modelOverride);
  const hits = matchGlossaryHits(s.glossary, text);
  const context = cleanStudyContext(rawContext, text);
  const cacheKey = activeModel + "|" + s.target + "|" + sourceSetting(s) + "|" + base + "|" + glossarySignature(hits) + "|" + text + studyContextKey(context);
  const hit = lruGet(volatileStudyCache, cacheKey);
  if (hit) return { ok: true, ...hit, cached: true };

  const res = await callChatCompletion(buildStudyMessages(text, s.target, hits, s.source, context), s, 0.2, activeModel, 1100, { retry: true });
  if (!res.ok) return res;

  const deck = parseStudyCardJson(res.content, text, s.source);
  if (!deck) return { ok: false, status: 200, body: tr("bg.emptyStudy"), via: res.via };
  const out = { deck: deck, model: res.model, via: res.via };
  lruSet(volatileStudyCache, cacheKey, out);
  return { ok: true, ...out };
}

// ---- Streaming ports ------------------------------------------------------------------------
// A page asks for a stream by opening a port with one of these names and posting the start message.
// Progress goes back as `progress` messages and the outcome as a single `done` message.
const STREAM_PORTS = {
  "bili-translate-stream": {
    start: "START_TRANSLATE_STREAM",
    progress: "DELTA",
    done: "DONE",
    run: (msg, onProgress, signal) => streamTranslation(msg.text, onProgress, signal)
  },
  "bili-image-stream": {
    start: "START_IMAGE_STREAM",
    progress: "DELTA",
    done: "DONE",
    run: (msg, onProgress, signal) => streamVisionTranslation(msg.dataUrl, msg.modelOverride, onProgress, signal)
  },
  "bili-immersive-stream": {
    start: "START_IMMERSIVE_BATCH",
    progress: "BATCH_DELTA",
    done: "BATCH_DONE",
    // Progress carries every paragraph of the batch; only the ones that changed are sent on.
    segments: true,
    run: (msg, onProgress, signal) => streamImmersiveBatch(msg.items, msg.modelOverride, onProgress, signal)
  },
  "bili-annotate-stream": {
    start: "START_ANNOTATE_BATCH",
    progress: "BATCH_DELTA",
    done: "BATCH_DONE",
    // Only translated paragraphs travel as progress; `notes` is only in the final message.
    segments: true,
    run: (msg, onProgress, signal) => streamAnnotateBatch(msg.items, msg.exclude, onProgress, signal)
  },
  "bili-study-stream": {
    start: "START_STUDY_STREAM",
    progress: "PARTIAL",
    done: "DONE",
    run: (msg, onProgress, signal) => streamStudyCard(msg.text, msg.modelOverride, onProgress, signal, msg.context)
  }
};

// A model emits far more deltas than a page can show, and each progress message is copied to the
// page and laid out there. The first one is sent at once and later ones at most every
// STREAM_FLUSH_MS; each carries the newest state, so skipping the states in between loses nothing.
const STREAM_FLUSH_MS = 33;

function coalesce(send, intervalMs) {
  let pending = null;
  let timer = null;
  let lastSent = -Infinity;
  const flush = () => {
    timer = null;
    if (pending === null) return;
    const payload = pending;
    pending = null;
    lastSent = Date.now();
    send(payload);
  };
  return {
    push(payload) {
      pending = payload;
      if (timer !== null) return;
      const wait = lastSent + intervalMs - Date.now();
      if (wait <= 0) flush();
      else timer = setTimeout(flush, wait);
    },
    // Drops what has not been sent yet: the final message replaces it, or nobody is listening.
    cancel() {
      clearTimeout(timer);
      timer = null;
      pending = null;
    }
  };
}

function handleStreamPort(port) {
  const spec = port && STREAM_PORTS[port.name];
  if (!spec) return;
  if (!fromTabScript(port.sender)) {
    try { port.disconnect(); } catch (_) {}
    return;
  }

  const abortCtrl = new AbortController();
  let open = true;
  let started = false;
  const post = (type, payload) => {
    if (!open) return;
    try { port.postMessage({ type: type, ...payload }); } catch (_) {}
  };

  const sentSegments = {};
  const progress = coalesce((payload) => {
    if (spec.segments) {
      const changed = {};
      let any = false;
      for (const [index, text] of Object.entries(payload.segments || {})) {
        if (sentSegments[index] === text) continue;
        sentSegments[index] = changed[index] = text;
        any = true;
      }
      if (!any) return;
      payload = { ...payload, segments: changed };
    }
    post(spec.progress, payload);
  }, STREAM_FLUSH_MS);

  port.onDisconnect.addListener(() => {
    open = false;
    progress.cancel();
    abortCtrl.abort();
  });

  port.onMessage.addListener((msg) => {
    if (started || !msg || msg.type !== spec.start) return;
    started = true;
    // The page waits for the final message, so a failure before the request is reported as one too.
    Promise.resolve()
      .then(() => spec.run(msg, progress.push, abortCtrl.signal))
      .catch((err) => ({ ok: false, status: 0, body: String((err && err.message) || err) }))
      .then((finalRes) => {
        progress.cancel();
        if (!(finalRes && finalRes.cancelled)) post(spec.done, finalRes);
      });
  });
}


// Who may send what: extension pages (options) and page scripts (content.js) are told apart by sender.
function isOwnId(sender) {
  return !!(sender && typeof chrome.runtime.id === "string" && sender.id === chrome.runtime.id);
}
function fromExtensionPage(sender) {
  return isOwnId(sender) && typeof sender.url === "string" && sender.url.startsWith(chrome.runtime.getURL(""));
}
function fromTabScript(sender) {
  return isOwnId(sender) && !!sender.tab && typeof sender.tab.id === "number";
}

const api = {
  translate,
  fromExtensionPage,
  fromTabScript,
  generateStudyCard,
  handleStreamPort,
  STREAM_FLUSH_MS,
  streamStudyCard
};
if (isNode) module.exports = api;
else (root.BiliBg = root.BiliBg || {}).ports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
