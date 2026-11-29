// bg/annotate-mode.js - annotate-only mode: config, word lists, batches, known words.
// Part of the background service worker (split out of background.js). Loaded by importScripts in the
// worker and by require in Node (unit tests); the code is moved, not changed.
(function (root) {
"use strict";
const isNode = typeof module !== "undefined" && module.exports;
const ANNOTATE = isNode ? require("../annotate.js") : root.BiliAnnotate;
const { ANNOTATE_MAX_KEY, ANNOTATE_LANGS, ANNOTATE_MAX_KNOWN, ANNOTATE_DEFAULTS, stripSlashes, ANNOTATE_OFFICIAL_HOST, ANNOTATE_OFFICIAL_MODEL, DEFAULTS, ANNOTATE_WORDLIST_FILES, getSettings, lruGet, volatileAnnotateCache, lruSet, ANNOTATE_MERGE_MAX_WORDS } = isNode ? require("./core.js") : root.BiliBg.core;
const { textEngine } = isNode ? require("./engines.js") : root.BiliBg.engines;
const { streamImmersiveBatch, callChatCompletion } = isNode ? require("./chat.js") : root.BiliBg.chat;

// ---- Annotate-only mode ---------------------------------------------------------------------
// Instead of translating a paragraph, the model glosses only the words the reader may not know.
// Word picking, the prompt and reply parsing live in annotate.js; this part does settings, word
// lists, requests, fallbacks, the cache and the stored "known" words.

const emptyAnnotateKnown = () => ({ v: 1, zh: [], en: [], es: [] });

// A key is a word, never a phrase or an address: Han characters only for zh; for en/es a lower-case
// word of letters and combining marks with apostrophes inside (don't), as annotate.js produces them.
function validAnnotateKey(lang, key) {
  if (typeof key !== "string" || key.length === 0 || key.length > ANNOTATE_MAX_KEY) return false;
  if (lang === "zh") return /^\p{Script=Han}+$/u.test(key);
  if (lang === "en" || lang === "es") return /^\p{L}[\p{L}\p{M}']*$/u.test(key) && key === key.toLowerCase();
  return false;
}

// Storage is user-writable and older builds may have stored other shapes: keep what is usable, drop the rest.
function normalizeAnnotateKnown(raw) {
  const out = emptyAnnotateKnown();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const lang of ANNOTATE_LANGS) {
    if (!Array.isArray(raw[lang])) continue;
    const seen = new Set();
    for (const key of raw[lang]) {
      if (out[lang].length >= ANNOTATE_MAX_KNOWN) break;
      if (!validAnnotateKey(lang, key) || seen.has(key)) continue;
      seen.add(key);
      out[lang].push(key);
    }
  }
  return out;
}

function normalizeAnnotateLevels(raw) {
  const def = ANNOTATE_DEFAULTS.annotateLevels;
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const pick = (value, fallback, min, max) => {
    const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
  };
  return {
    zh: pick(src.zh, def.zh, 1, 7),
    en: pick(src.en, def.en, 1, 50000),
    es: pick(src.es, def.es, 1, 50000)
  };
}

// withKnown false leaves the stored words unread (the switch is off, or only the switch is needed).
async function getAnnotateConfig(withKnown = true) {
  const defaults = { annotateEnabled: ANNOTATE_DEFAULTS.annotateEnabled, annotateLevels: ANNOTATE_DEFAULTS.annotateLevels };
  if (withKnown) defaults.annotateKnown = ANNOTATE_DEFAULTS.annotateKnown;
  const raw = await chrome.storage.local.get(defaults);
  return {
    annotateEnabled: raw.annotateEnabled === true,
    annotateLevels: normalizeAnnotateLevels(raw.annotateLevels),
    annotateKnown: withKnown ? normalizeAnnotateKnown(raw.annotateKnown) : null
  };
}

function annotateAvailable(s, annotateCfg) {
  if (!annotateCfg || annotateCfg.annotateEnabled !== true) return false;
  if (textEngine(s)) return false;
  return ANNOTATE.glossLangForTarget(s && s.target) !== null;
}

// The official address always uses 9B (2B follows the format too unreliably); any other address uses the model the user set.
function annotateModelFor(s) {
  let host = "";
  try {
    host = new URL(stripSlashes(s.base)).hostname.toLowerCase();
  } catch (_) {}
  return host === ANNOTATE_OFFICIAL_HOST ? ANNOTATE_OFFICIAL_MODEL : String(s.model || DEFAULTS.model).trim();
}

// Word lists load on first use, one language at a time, and stay in RAM as Maps.
let annotateTables = {};
let annotateTableLoads = {};

// For tests: tables is { zh, en, es } of Maps (or list text), null clears them.
function setAnnotateWordlists(tables) {
  annotateTables = {};
  annotateTableLoads = {};
  if (!tables) return;
  for (const lang of ANNOTATE_LANGS) {
    if (tables[lang] === undefined) continue;
    annotateTables[lang] = tables[lang] instanceof Map ? tables[lang] : ANNOTATE.parseWordlist(lang, tables[lang]);
  }
}

function loadAnnotateTable(lang) {
  if (annotateTables[lang]) return Promise.resolve(annotateTables[lang]);
  if (!annotateTableLoads[lang]) {
    annotateTableLoads[lang] = (async () => {
      const res = await fetch(chrome.runtime.getURL(ANNOTATE_WORDLIST_FILES[lang]));
      if (!res.ok) throw new Error("word list " + lang + ": HTTP " + res.status);
      const map = ANNOTATE.parseWordlist(lang, await res.text());
      if (map.size === 0) throw new Error("word list " + lang + " is empty");
      annotateTables[lang] = map;
      return map;
    })().finally(() => {
      delete annotateTableLoads[lang];
    });
  }
  return annotateTableLoads[lang];
}

async function loadAnnotateTables(langs) {
  const out = {};
  await Promise.all(langs.map(async (lang) => (out[lang] = await loadAnnotateTable(lang))));
  return out;
}

const annotateKnownSets = (known) => ({ zh: new Set(known.zh), en: new Set(known.en), es: new Set(known.es) });

// items: [{ text, lang }] (lang is the page's lang attribute, may be empty). exclude: { zh, en, es } keys
// already annotated on this page. Result: { ok, segments, notes, model }; a paragraph appears in one of
// segments and notes. An HTTP error or a timeout fails the whole batch instead of falling back step by step.
async function streamAnnotateBatch(rawItems, exclude, onProgress, signal) {
  const items = Array.isArray(rawItems)
    ? rawItems.map((x) => ({ text: String((x && x.text) || "").trim(), lang: String((x && x.lang) || "") }))
    : [];
  const texts = items.map((x) => x.text);
  const s = await getSettings();
  const cfg = await getAnnotateConfig(false).catch(() => null);
  if (items.length === 0 || !annotateAvailable(s, cfg)) return streamImmersiveBatch(texts, "", onProgress, signal);

  const cancelled = () => ({ ok: false, cancelled: true, status: 0, body: "Cancelled" });
  const isCancelled = () => !!(signal && signal.aborted);
  const glossLang = ANNOTATE.glossLangForTarget(s.target);
  const model = annotateModelFor(s);
  const base = stripSlashes(s.base);
  const cacheKey = (text) => model + "|" + s.target + "|" + base + "|" + glossLang + "|" + text;

  const langs = items.map((x) => ANNOTATE.detectLang(x.text, x.lang));
  const fallback = new Set(); // paragraphs that get a whole-paragraph translation
  langs.forEach((lang, i) => {
    if (!ANNOTATE_LANGS.includes(lang)) fallback.add(i);
  });

  let tables = null;
  let known = null;
  const wanted = ANNOTATE_LANGS.filter((lang) => langs.includes(lang));
  if (wanted.length > 0) {
    try {
      tables = await loadAnnotateTables(wanted);
      known = annotateKnownSets((await getAnnotateConfig(true)).annotateKnown);
    } catch (_) {
      tables = null; // no word list or no stored words: this batch is translated instead
    }
    if (!tables) langs.forEach((_, i) => fallback.add(i));
  }

  try {
    // Pick words. Keys picked for earlier paragraphs are excluded from later ones (one gloss per word per page).
    const skip = { zh: new Set(), en: new Set(), es: new Set() };
    if (exclude && typeof exclude === "object") {
      for (const lang of ANNOTATE_LANGS) if (Array.isArray(exclude[lang])) for (const k of exclude[lang]) skip[lang].add(String(k));
    }
    const picks = {};
    const levels = cfg.annotateLevels;
    for (let i = 0; i < items.length; i++) {
      if (fallback.has(i)) continue;
      const lang = langs[i];
      const picked = ANNOTATE.pickCandidates({
        text: items[i].text,
        lang,
        tables,
        level: levels[lang],
        known: known[lang],
        exclude: skip[lang]
      });
      for (const c of picked) skip[lang].add(c.key);
      picks[i] = picked;
    }

    const rawNotes = {};
    const noteOf = (i, p, gloss) => ({ w: p.w, gloss: gloss, key: p.key, lang: langs[i] });
    const todo = [];
    for (const i of Object.keys(picks).map(Number)) {
      if (picks[i].length === 0) {
        rawNotes[i] = [];
        continue;
      }
      const cached = lruGet(volatileAnnotateCache, cacheKey(items[i].text));
      // A word whose gloss was dropped is cached with gloss "" so that the paragraph still counts as answered.
      if (cached && picks[i].every((p) => cached[p.key])) {
        rawNotes[i] = picks[i].map((p) => noteOf(i, p, cached[p.key].gloss)).filter((n) => n.gloss);
      } else {
        todo.push(i);
      }
    }

    // Asks for one group of paragraphs. Returns { fail } for an HTTP error, { bad: true } for an unusable
    // reply, otherwise { glosses } (one list per paragraph).
    const ask = async (group) => {
      if (isCancelled()) return { fail: cancelled() };
      const words = group.flatMap((i) => picks[i].map((p) => p.w));
      const { messages } = ANNOTATE.buildAnnotatePrompt(
        group.map((i) => ({ text: items[i].text, words: picks[i].map((p) => p.w) })),
        glossLang
      );
      const res = await callChatCompletion(messages, s, 0, model, group.length > 1 ? 1500 : 600, { signal, retry: true });
      if (isCancelled()) return { fail: cancelled() };
      // A 2xx reply that is not usable (not JSON, no content) is a format failure, not an HTTP error.
      if (!res.ok) return res.status >= 200 && res.status < 300 ? { bad: true } : { fail: res };
      const parsed = ANNOTATE.parseAnnotateReply(res.content, words, { finishReason: res.finishReason, glossLang });
      if (!parsed.ok) return { bad: true };
      let at = 0;
      return { glosses: group.map((i) => parsed.glosses.slice(at, (at += picks[i].length))) };
    };

    const accept = (i, glosses) => {
      const all = picks[i].map((p, n) => noteOf(i, p, glosses[n] || ""));
      rawNotes[i] = all.filter((n) => n.gloss);
      const entry = { ...(lruGet(volatileAnnotateCache, cacheKey(items[i].text)) || {}) };
      for (const n of all) entry[n.key] = { w: n.w, gloss: n.gloss };
      if (Object.keys(entry).length > 0) lruSet(volatileAnnotateCache, cacheKey(items[i].text), entry);
    };

    const askSingle = async (i) => {
      const r = await ask([i]);
      if (r.fail) return r.fail;
      if (r.bad) fallback.add(i);
      else accept(i, r.glosses[0]);
      return null;
    };

    // Groups in page order, each with at most ANNOTATE_MERGE_MAX_WORDS words.
    const groups = [];
    let current = [];
    let count = 0;
    for (const i of todo) {
      if (current.length > 0 && count + picks[i].length > ANNOTATE_MERGE_MAX_WORDS) {
        groups.push(current);
        current = [];
        count = 0;
      }
      current.push(i);
      count += picks[i].length;
    }
    if (current.length > 0) groups.push(current);

    for (const group of groups) {
      if (group.length === 1) {
        const failed = await askSingle(group[0]);
        if (failed) return failed;
        continue;
      }
      const r = await ask(group);
      if (r.fail) return r.fail;
      if (r.bad) {
        for (const i of group) {
          const failed = await askSingle(i);
          if (failed) return failed;
        }
      } else {
        group.forEach((i, n) => accept(i, r.glosses[n]));
      }
    }

    // Paragraphs that could not be annotated are translated whole.
    const segments = {};
    let translatedModel = "";
    const order = [...fallback].sort((a, b) => a - b);
    if (order.length > 0) {
      if (isCancelled()) return cancelled();
      const r = await streamImmersiveBatch(
        order.map((i) => texts[i]),
        "",
        typeof onProgress === "function"
          ? (p) => {
              const mapped = {};
              for (const [j, text] of Object.entries((p && p.segments) || {})) mapped[order[j]] = text;
              onProgress({ ...p, segments: mapped });
            }
          : undefined,
        signal
      );
      if (!r.ok) return r;
      order.forEach((i, j) => {
        segments[i] = (r.segments && r.segments[j]) || "";
      });
      translatedModel = r.model || "";
    }

    // The reader may have marked words as known while the requests were running.
    // If the switch was turned off meanwhile, the stored words are not read again.
    let latest = known;
    try {
      if ((await getAnnotateConfig(false)).annotateEnabled) {
        latest = annotateKnownSets((await getAnnotateConfig(true)).annotateKnown);
      }
    } catch (_) {}
    const notes = {};
    for (const [i, list] of Object.entries(rawNotes)) {
      if (fallback.has(Number(i))) continue;
      notes[i] = list.filter(
        (n) => n.gloss && validAnnotateKey(n.lang, n.key) && !(latest && latest[n.lang] && latest[n.lang].has(n.key))
      );
    }
    const annotated = Object.keys(notes).length > 0;
    return { ok: true, segments, notes, model: annotated || !translatedModel ? model : translatedModel };
  } catch (err) {
    if (isCancelled()) return cancelled();
    return { ok: false, status: 0, body: String((err && err.message) || err) };
  }
}

// Every change of annotateKnown (mark, undo, clear) is a read-modify-write run one after the other on
// this chain, so two tabs marking at once cannot overwrite each other. A failed step does not block the next.
let annotateWriteChain = Promise.resolve();

// fn(cfg) returns { known, result }: known (if any) is written, result is the answer. With requireEnabled
// the switch is checked first and, when it is off, the stored words are not read at all.
function updateAnnotateKnown(fn, { requireEnabled = false } = {}) {
  const run = annotateWriteChain.then(async () => {
    if (requireEnabled && !(await getAnnotateConfig(false)).annotateEnabled) return { ok: false };
    const cfg = await getAnnotateConfig(true);
    const out = fn(cfg);
    if (out.known) await chrome.storage.local.set({ annotateKnown: out.known });
    return out.result;
  });
  annotateWriteChain = run.catch(() => {});
  return run;
}

// From a page (content.js): mark or undo, only while the switch is on.
async function annotateMark(msg) {
  const lang = msg && msg.lang;
  const key = msg && msg.key;
  if (!ANNOTATE_LANGS.includes(lang) || !validAnnotateKey(lang, key)) return { ok: false, error: "invalid" };
  if (msg.known !== undefined && typeof msg.known !== "boolean") return { ok: false, error: "invalid" };
  const mark = msg.known !== false;
  return updateAnnotateKnown((cfg) => {
    const list = cfg.annotateKnown[lang];
    const at = list.indexOf(key);
    let changed = false;
    if (mark && at < 0) {
      if (list.length >= ANNOTATE_MAX_KNOWN) return { result: { ok: false, error: "limit" } };
      list.push(key);
      changed = true;
    } else if (!mark && at >= 0) {
      list.splice(at, 1);
      changed = true;
    }
    return { known: changed ? cfg.annotateKnown : null, result: { ok: true, count: list.length } };
  }, { requireEnabled: true });
}

// From the options page: remove one stored word. Works with the switch off too, like clearing, so the
// reader can still manage what was kept. Any stored string can be removed, valid or not.
async function annotateRemove(msg) {
  const lang = msg && msg.lang;
  const key = msg && msg.key;
  if (!ANNOTATE_LANGS.includes(lang) || typeof key !== "string" || key.length === 0) return { ok: false, error: "invalid" };
  return updateAnnotateKnown((cfg) => {
    const list = cfg.annotateKnown[lang];
    const at = list.indexOf(key);
    if (at >= 0) list.splice(at, 1);
    return { known: at >= 0 ? cfg.annotateKnown : null, result: { ok: true, count: list.length } };
  });
}

function annotateClear() {
  return updateAnnotateKnown(() => ({ known: emptyAnnotateKnown(), result: { ok: true } }));
}

// Waits for the writes queued so far, so the list shows them.
async function annotateList() {
  await annotateWriteChain;
  const { annotateKnown } = await getAnnotateConfig(true);
  const counts = {};
  for (const lang of ANNOTATE_LANGS) counts[lang] = annotateKnown[lang].length;
  return { ok: true, words: { zh: annotateKnown.zh, en: annotateKnown.en, es: annotateKnown.es }, counts };
}

const api = {
  streamAnnotateBatch,
  getAnnotateConfig,
  annotateAvailable,
  annotateMark,
  annotateRemove,
  annotateClear,
  annotateList,
  annotateModelFor,
  setAnnotateWordlists
};
if (isNode) module.exports = api;
else (root.BiliBg = root.BiliBg || {}).annotateMode = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
