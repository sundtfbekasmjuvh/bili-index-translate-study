// bg/core.js - settings, constants, volatile caches, small helpers, UI language, model resolution.
// Part of the background service worker (split out of background.js). Loaded by importScripts in the
// worker and by require in Node (unit tests); the code is moved, not changed.
(function (root) {
"use strict";
const isNode = typeof module !== "undefined" && module.exports;
const I18N = isNode ? require("../i18n.js") : root.BiliI18n;
const SPEECH = isNode ? require("../speech.js") : root.BiliSpeech;

const DEFAULTS = {
  base: "https://index-translate.bilibili.com/v1",
  proxy: "",
  apiType: "openai",
  customName: "",
  customMethod: "POST",
  customHeaders: "",
  customBody: "",
  customResultPath: "",
  customErrorPath: "",
  model: "Index-Translate-9B",
  immersiveModel: "Index-Translate-2B",
  visionModel: "Index-Translate-35B-A3B",
  target: "中文",
  source: "auto",
  uiLang: "auto"
};

// Kept in chrome.storage.local: the glossary because of its size, the API key so that it stays on
// this device instead of being uploaded to the browser account by chrome.storage.sync.
const LOCAL_DEFAULTS = {
  glossary: "",
  key: "bili"
};

// "Annotate hard words only" settings, kept in chrome.storage.local and read separately from
// LOCAL_DEFAULTS. annotateLevels: zh is an HSK level (1-7), en/es a frequency-rank cut-off. annotateKnown
// holds base-form keys only: words the reader marked as known, never sentences or addresses.
const ANNOTATE_DEFAULTS = {
  annotateEnabled: false,
  annotateLevels: { zh: 4, en: 5000, es: 5000 },
  annotateKnown: { v: 1, zh: [], en: [], es: [] }
};
const ANNOTATE_LANGS = ["zh", "en", "es"];
const ANNOTATE_WORDLIST_FILES = { zh: "data/hsk30.txt", en: "data/freq-en.txt", es: "data/freq-es.txt" };
const ANNOTATE_OFFICIAL_HOST = "index-translate.bilibili.com";
const ANNOTATE_OFFICIAL_MODEL = "Index-Translate-9B";
const ANNOTATE_MERGE_MAX_WORDS = 24;
const ANNOTATE_MAX_KNOWN = 50000;
const ANNOTATE_MAX_KEY = 32;

const MENU_ID = "bili-translate-selection";
const MENU_STUDY_ID = "bili-study-selection";
const MENU_IMAGE_ID = "bili-translate-image";
const MENU_IMMERSIVE_ID = "bili-immersive-page";
const MENU_VOCAB_ID = "bili-open-vocabulary";
// Context menu entries: id, title key, context (one, or a list of them).
const MENUS = [
  [MENU_ID, "menu.translate", "selection"],
  [MENU_STUDY_ID, "menu.study", "selection"],
  [MENU_IMAGE_ID, "menu.image", "image"],
  [MENU_IMMERSIVE_ID, "menu.immersive", "page"],
  // Opens an extension page, so it is offered wherever the reader may click: bare page, selection, toolbar icon.
  [MENU_VOCAB_ID, "menu.vocabulary", ["page", "selection", "action"]]
];
const MAX_LEN = 3000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 35000;
const MAX_ERROR_BODY = 4000;

// Automatic retry for rate limits and temporary server errors (see retryRequest). Only a response whose
// status is listed is retried; network errors, timeouts and cancellation never are. Tests may change fields.
const RETRY_POLICY = {
  maxRetries: 2,
  baseDelayMs: 500,
  maxDelayMs: 8000,
  statuses: [429, 500, 502, 503, 504]
};

// apiType "deeplx": Base URL is a DeepLX-style translate endpoint instead of an OpenAI-compatible root.
const API_TYPE_DEEPLX = "deeplx";
const DEEPLX_LABEL = "DeepLX";

// apiType "custom": the request and the place of the translation in the reply come from a template.
const API_TYPE_CUSTOM = "custom";
const CUSTOM_LABEL = "Custom API";

// Strictly volatile in-RAM session LRU micro-cache (never persisted to chrome.storage or disk).
const MEM_CACHE_LIMIT = 64;
const volatileTranslateCache = new Map();
const volatileStudyCache = new Map();
const volatileVisionCache = new Map();
// Annotate mode: "model|target|base|glossLang|paragraph" -> { key: { w, gloss } }.
const volatileAnnotateCache = new Map();


function lruGet(map, key) {
  if (!map.has(key)) return null;
  const val = map.get(key);
  map.delete(key);
  map.set(key, val);
  return val;
}

function lruSet(map, key, val) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  if (map.size > MEM_CACHE_LIMIT) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

// Cache keys must cover the whole input: a sampled hash lets two different images of equal length
// share a key and return the wrong translation. Matches the desktop client's SHA-256 keys.
async function sha256Hex(str) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(str || "")));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function stripSlashes(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

// Versions up to 1.4.1 stored the API key in chrome.storage.sync. Move it to chrome.storage.local and
// delete the synced copy. A key already saved on this device wins over the synced one. Runs before
// every settings read, so a key synced in later by an older install is moved as well.
async function migrateKeyToLocal() {
  const synced = await chrome.storage.sync.get("key");
  if (!Object.prototype.hasOwnProperty.call(synced, "key")) return false;
  const local = await chrome.storage.local.get("key");
  if (!Object.prototype.hasOwnProperty.call(local, "key")) {
    await chrome.storage.local.set({ key: String(synced.key ?? "") });
  }
  await chrome.storage.sync.remove("key");
  return true;
}

// Language of the messages and menu titles this worker produces: the uiLang setting, or the browser's
// language while it is "auto". Every request reads the settings first, which refreshes it; only a check
// made before that read (an empty selection, say) can still use the language the worker started with.
let uiLang = I18N.resolveLang("auto");

function tr(key, ...args) {
  return I18N.translate(uiLang, key, ...args);
}

function getUiLang() {
  return uiLang;
}

function setUiLang(lang) {
  uiLang = lang;
}

function menuTitles() {
  const titles = {};
  for (const [id, titleKey] of MENUS) titles[id] = tr(titleKey);
  return titles;
}

// On install or update, writes the defaults of settings that are not stored yet. A setting already
// stored is never written back: reading everything and writing it all back would overwrite a value
// saved in between (by the options page, or by a test setting a local endpoint) with the old one.
async function fillMissingSyncDefaults() {
  const stored = await chrome.storage.sync.get(null);
  const missing = {};
  for (const [key, value] of Object.entries(DEFAULTS)) {
    if (!Object.prototype.hasOwnProperty.call(stored || {}, key)) missing[key] = value;
  }
  if (Object.keys(missing).length > 0) await chrome.storage.sync.set(missing);
  return missing;
}

async function getSettings() {
  await migrateKeyToLocal();
  const syncCfg = await chrome.storage.sync.get(DEFAULTS);
  uiLang = I18N.resolveLang(syncCfg.uiLang);
  const localCfg = await chrome.storage.local.get(LOCAL_DEFAULTS);
  return { ...syncCfg, glossary: String(localCfg.glossary || ""), key: String(localCfg.key ?? "") };
}

// The source language as cache keys and prompts see it: "auto", or the saved value as it is.
function sourceSetting(s) {
  const v = s && typeof s.source === "string" ? s.source.trim() : "";
  return SPEECH.isAutoSource(v) ? "auto" : v;
}

function isIndexModelOrHost(model, baseUrl) {
  const m = String(model || "").trim();
  const b = String(baseUrl || "").trim();
  return /^index-/i.test(m) || /index-translate\.bilibili\.com/i.test(b);
}

// 2B translation checkpoints echo JSON schema placeholders on structured lexical cards;
// automatically upgrade any *-2B model to Index-Translate-9B for Study Cards, and support 35B flagship override.
function resolveStudyModel(configuredModel, modelOverride) {
  const ov = String(modelOverride || "").trim();
  if (ov) return ov;
  const baseModel = String(configuredModel || DEFAULTS.model).trim();
  if (/^index-.*-2b$/i.test(baseModel)) {
    return "Index-Translate-9B";
  }
  return baseModel || "Index-Translate-9B";
}

// Index-Translate-35B-A3B (MoE, 3B active) gives the most complete dual output for vision on the public API (slower than 2B/9B);
// Nailong/Homura/Echo text-only checkpoints cannot take image_url, so auto-upgrade them to 35B-A3B.
function resolveVisionModel(configuredVisionModel, modelOverride) {
  const ov = String(modelOverride || "").trim();
  if (ov) return ov;
  const m = String(configuredVisionModel || DEFAULTS.visionModel).trim();
  if (!m || /^index-(nailong|homura|echo)/i.test(m)) {
    return "Index-Translate-35B-A3B";
  }
  return m;
}

// The content scripts the manifest declares, in order, for a frame that needs them injected by hand (a tab
// opened before the extension was installed or updated), so it gets exactly the files an automatic
// injection would. The fallback only matters if the manifest could not be read.
function contentScriptFiles(manifest) {
  const entry = ((manifest && manifest.content_scripts) || [])[0] || {};
  return {
    js: Array.isArray(entry.js) && entry.js.length ? entry.js.slice() : ["i18n.js", "speech.js", "vocab.js", "content/snip.js", "content/immersive.js", "content/vocab-star.js", "content/sentence.js", "content.js"],
    css: Array.isArray(entry.css) && entry.css.length ? entry.css.slice() : ["content.css"]
  };
}

const api = {
  isIndexModelOrHost,
  sourceSetting,
  RETRY_POLICY,
  TIMEOUT_MS,
  tr,
  stripSlashes,
  API_TYPE_DEEPLX,
  DEFAULTS,
  MAX_ERROR_BODY,
  DEEPLX_LABEL,
  CUSTOM_LABEL,
  API_TYPE_CUSTOM,
  lruGet,
  volatileTranslateCache,
  lruSet,
  MAX_IMAGE_BYTES,
  arrayBufferToBase64,
  MAX_LEN,
  getSettings,
  resolveVisionModel,
  sha256Hex,
  volatileVisionCache,
  ANNOTATE_MAX_KEY,
  ANNOTATE_LANGS,
  ANNOTATE_MAX_KNOWN,
  ANNOTATE_DEFAULTS,
  ANNOTATE_OFFICIAL_HOST,
  ANNOTATE_OFFICIAL_MODEL,
  ANNOTATE_WORDLIST_FILES,
  volatileAnnotateCache,
  ANNOTATE_MERGE_MAX_WORDS,
  resolveStudyModel,
  volatileStudyCache,
  migrateKeyToLocal,
  MENUS,
  menuTitles,
  fillMissingSyncDefaults,
  MENU_IMMERSIVE_ID,
  MENU_IMAGE_ID,
  MENU_ID,
  MENU_STUDY_ID,
  MENU_VOCAB_ID,
  getUiLang,
  setUiLang,
  contentScriptFiles
};
if (isNode) module.exports = api;
else (root.BiliBg = root.BiliBg || {}).core = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
