// bg/engines.js - DeepLX, custom JSON template and text-only engine dispatch.
// Part of the background service worker (split out of background.js). Loaded by importScripts in the
// worker and by require in Node (unit tests); the code is moved, not changed.
(function (root) {
"use strict";
const isNode = typeof module !== "undefined" && module.exports;
const { API_TYPE_DEEPLX, DEFAULTS, stripSlashes, tr, MAX_ERROR_BODY, DEEPLX_LABEL, CUSTOM_LABEL, API_TYPE_CUSTOM, lruGet, volatileTranslateCache, lruSet, RETRY_POLICY, sourceSetting } = isNode ? require("./core.js") : root.BiliBg.core;
const { isSimplifiedChineseTarget } = isNode ? require("./prompts.js") : root.BiliBg.prompts;
const SPEECH = isNode ? require("../speech.js") : root.BiliSpeech;
const { retryRequest, deeplxStatus, errorResult, postJson, sendRequest } = isNode ? require("./net.js") : root.BiliBg.net;

// ---- DeepLX-compatible translate endpoints -------------------------------------------------
// Contract: POST { text, source_lang, target_lang } -> { code: 200, data: "translation" }.
// There is no prompt, so this format only translates plain text: the glossary is not applied and
// Study Cards and image translation are refused instead of being sent to an endpoint that cannot do them.

function isDeeplx(s) {
  return String((s && s.apiType) || "").trim().toLowerCase() === API_TYPE_DEEPLX;
}

// DeepL target codes and the names they are recognised by (English, Chinese, native), lower-cased.
const DEEPLX_LANGUAGE_NAMES = [
  ["AR", ["arabic", "阿拉伯语"]],
  ["BG", ["bulgarian", "保加利亚语"]],
  ["CS", ["czech", "捷克语", "čeština"]],
  ["DA", ["danish", "丹麦语", "dansk"]],
  ["DE", ["german", "德语", "德文", "deutsch"]],
  ["EL", ["greek", "希腊语"]],
  ["EN", ["english", "英语", "英文"]],
  ["ES", ["spanish", "西班牙语", "español"]],
  ["ET", ["estonian", "爱沙尼亚语"]],
  ["FI", ["finnish", "芬兰语", "suomi"]],
  ["FR", ["french", "法语", "法文", "français"]],
  ["HE", ["hebrew", "希伯来语"]],
  ["HU", ["hungarian", "匈牙利语", "magyar"]],
  ["ID", ["indonesian", "印尼语", "印度尼西亚语", "bahasa indonesia"]],
  ["IT", ["italian", "意大利语", "italiano"]],
  ["JA", ["japanese", "日语", "日文", "日本語"]],
  ["KO", ["korean", "韩语", "韩文", "한국어"]],
  ["LT", ["lithuanian", "立陶宛语"]],
  ["LV", ["latvian", "拉脱维亚语"]],
  ["NB", ["norwegian", "挪威语", "norsk"]],
  ["NL", ["dutch", "荷兰语", "nederlands"]],
  ["PL", ["polish", "波兰语", "polski"]],
  ["PT", ["portuguese", "葡萄牙语", "português"]],
  ["RO", ["romanian", "罗马尼亚语", "română"]],
  ["RU", ["russian", "俄语", "俄文", "русский"]],
  ["SK", ["slovak", "斯洛伐克语"]],
  ["SL", ["slovenian", "斯洛文尼亚语"]],
  ["SV", ["swedish", "瑞典语", "svenska"]],
  ["TH", ["thai", "泰语"]],
  ["TR", ["turkish", "土耳其语", "türkçe"]],
  ["UK", ["ukrainian", "乌克兰语", "українська"]],
  ["VI", ["vietnamese", "越南语", "tiếng việt"]]
];

// Maps the free-text target language to a DeepL code. A value that already looks like a code
// (PT-BR, it, en_us) is passed through upper-cased, so any language the server supports can be set.
function deeplxTargetLang(target) {
  const t = String(target || DEFAULTS.target).trim();
  if (isSimplifiedChineseTarget(t)) return "ZH";
  if (/traditional|繁體|繁体|^zh[-_]?(tw|hk|hant)/i.test(t)) return "ZH-HANT";
  if (/^[a-z]{2,3}([-_][a-z0-9]{2,4})?$/i.test(t)) return t.replace("_", "-").toUpperCase();
  const name = t.toLowerCase();
  for (const [code, names] of DEEPLX_LANGUAGE_NAMES) {
    if (names.some((n) => name.includes(n))) return code;
  }
  if (/chinese|中文|汉语/i.test(t)) return "ZH";
  return t;
}

// "auto" while the source language setting is automatic, else the DeepL code: the upper-case code ("ja" -> "JA").
function deeplxSourceLang(source) {
  const v = String(source == null ? "" : source).trim();
  return SPEECH.isAutoSource(v) ? "auto" : v.toUpperCase();
}

// The endpoint is used as entered. "{apiKey}" (or "{{apiKey}}") in it is replaced with the key, as in
// https://host/translate?token={apiKey}; without a placeholder the key is sent as a Bearer token.
function buildDeeplxRequest(endpoint, key, text, target, source) {
  const k = String(key || "").trim();
  const raw = stripSlashes(endpoint);
  const url = raw.replace(/\{\{apiKey\}\}|\{apiKey\}/gi, () => encodeURIComponent(k));
  const headers = { "Content-Type": "application/json" };
  if (k && url === raw) headers["Authorization"] = "Bearer " + k;
  return {
    url: url,
    headers: headers,
    body: { text: String(text || ""), source_lang: deeplxSourceLang(source), target_lang: deeplxTargetLang(target) }
  };
}

// DeepLX reports failures either as an HTTP error or as HTTP 200 with a non-200 "code".
function parseDeeplxResponse(raw, httpStatus) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch (_) {
    return { ok: false, status: httpStatus, body: tr("bg.notJson", String(raw).slice(0, MAX_ERROR_BODY)) };
  }
  const code = data && typeof data.code === "number" ? data.code : 200;
  if (code !== 200) {
    return { ok: false, status: code, body: String((data && data.message) || raw).slice(0, MAX_ERROR_BODY) };
  }
  const text = data && typeof data.data === "string" ? data.data.trim() : "";
  if (!text) {
    return { ok: false, status: httpStatus, body: tr("bg.deeplxNoData", String(raw).slice(0, MAX_ERROR_BODY)) };
  }
  return { ok: true, text: text };
}

// ---- Text-only engines: DeepLX and custom JSON APIs -----------------------------------------
// Both translate plain text with one request and one final result. Neither has a prompt, so the
// glossary is not applied and Study Cards and image translation are refused. They share the cache,
// the Alt+A batch handling and the error shape; an engine only says how to send text and read the reply.

// studyCard: false tells the page not to advertise the Study Card next to this translation.
function engineEntry(engine, text, via) {
  return { text: text, model: engine.label, via: via, glossaryHits: 0, studyCard: false };
}

function engineCacheKey(engine, s, text) {
  return engine.cachePrefix + "|" + s.target + "|" + sourceSetting(s) + "|" + stripSlashes(s.base) + "||" + text;
}

// One request, one final text: DeepLX does not stream. As with the chat paths, a relay replaces the
// Base URL only when it is configured, and nothing is retried on another route.
async function deeplxRequest(s, text, externalSignal) {
  const relay = stripSlashes(s.proxy);
  const via = relay ? "relay" : "direct";
  const req = buildDeeplxRequest(relay || s.base, s.key, text, s.target, s.source);

  let r;
  let retries = 0;
  const failed = (res) => (retries > 0 ? { ...res, retries: retries } : res);
  try {
    r = await retryRequest(() => postJson(req.url, req.headers, req.body, externalSignal), {
      retryAfter: (x) => x.retryAfter,
      signal: externalSignal,
      status: deeplxStatus,
      onRetry: (n) => (retries = n)
    });
  } catch (err) {
    if (externalSignal && externalSignal.aborted) {
      return { ok: false, cancelled: true, status: 0, body: "Cancelled" };
    }
    return errorResult(err, retries);
  }
  if (!r.ok) {
    return failed({ ok: false, status: r.status, body: r.raw.slice(0, MAX_ERROR_BODY), via: via });
  }
  const parsed = parseDeeplxResponse(r.raw, r.status);
  return { ...(parsed.ok ? parsed : failed(parsed)), via: via };
}

// lineBatch: a DeepLX service translates line by line, so paragraphs can share one request.
function deeplxEngine(s) {
  return {
    label: DEEPLX_LABEL,
    cachePrefix: DEEPLX_LABEL,
    lineBatch: true,
    request: (text, signal) => deeplxRequest(s, text, signal)
  };
}

// ---- Custom JSON API template ----------------------------------------------------------------
// The request is described in the options instead of in code: URL, method, headers and body are
// templates, and a path says where the translation is in the JSON reply. Placeholders:
//   {text}        the text to translate
//   {texts}       every text of the request as a JSON array (body only); one request per Alt+A batch
//   {apiKey}      the API Key field
//   {target}      the Target language field exactly as entered
//   {targetLang}  the target as a DeepL-style code (ZH, EN, PT-BR); {targetLangLower} in lower case
// Values are escaped for where they land: URL-encoded in the URL and in form bodies, JSON-escaped in
// JSON bodies (write "{text}" inside the quotes of a string), stripped of line breaks in headers.

const CUSTOM_PLACEHOLDER =
  /\{\{(texts|text|apiKey|targetLangLower|targetLang|target)\}\}|\{(texts|text|apiKey|targetLangLower|targetLang|target)\}/gi;

function fillCustomTemplate(template, values, encode) {
  return String(template).replace(CUSTOM_PLACEHOLDER, (_, a, b) => encode(values[(a || b).toLowerCase()]));
}

function encodeRaw(v) {
  return Array.isArray(v) ? JSON.stringify(v) : String(v);
}

function encodeForUrl(v) {
  return encodeURIComponent(encodeRaw(v));
}

function encodeForHeader(v) {
  return encodeRaw(v).replace(/[\r\n]+/g, " ");
}

// Inside a JSON string: the escaped characters without the surrounding quotes. {texts} is a whole array literal.
function encodeForJson(v) {
  return Array.isArray(v) ? JSON.stringify(v) : JSON.stringify(String(v)).slice(1, -1);
}

// Paths like data.translations[0].text. A key is a string token, [n] a number, and [*] (null) collects
// every element of an array. Returns null when the path is empty or malformed.
function parseJsonPath(path) {
  const src = String(path || "").trim().replace(/^\$\.?/, "");
  if (!/^(?:[^.\[\]\s]+|\[(?:\d+|\*)\])(?:\.[^.\[\]\s]+|\[(?:\d+|\*)\])*$/.test(src)) return null;
  const tokens = [];
  const re = /\[(\d+|\*)\]|[^.\[\]]+/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    tokens.push(m[1] === undefined ? m[0] : m[1] === "*" ? null : Number(m[1]));
  }
  return tokens;
}

// Every value the path reaches: at most one without [*], any number with it.
function readJsonPath(data, tokens) {
  let nodes = [data];
  for (const t of tokens) {
    const next = [];
    for (const n of nodes) {
      if (t === null) {
        if (Array.isArray(n)) next.push(...n);
      } else if (typeof t === "number") {
        if (Array.isArray(n) && t < n.length) next.push(n[t]);
      } else if (n && typeof n === "object" && !Array.isArray(n) && Object.prototype.hasOwnProperty.call(n, t)) {
        next.push(n[t]);
      }
    }
    nodes = next;
  }
  return nodes;
}

function customConfigError(message) {
  return { ok: false, error: message };
}

function parseCustomTemplate(s) {
  const method = String(s.customMethod || "").trim().toUpperCase() === "GET" ? "GET" : "POST";
  const bodyTemplate = method === "GET" ? "" : String(s.customBody || "").trim();

  const headers = [];
  let contentType = "";
  for (const rawLine of String(s.customHeaders || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) return customConfigError(tr("bg.custom.headerLine", line.slice(0, 80)));
    headers.push([m[1], m[2]]);
    if (m[1].toLowerCase() === "content-type") contentType = m[2];
  }
  if (bodyTemplate && !contentType) {
    contentType = "application/json";
    headers.push(["Content-Type", contentType]);
  }

  const resultPathText = String(s.customResultPath || "").trim();
  const resultPath = parseJsonPath(resultPathText);
  if (!resultPath) {
    return customConfigError(
      resultPathText ? tr("bg.custom.resultPathInvalid", resultPathText) : tr("bg.custom.resultPathEmpty")
    );
  }
  const errorPathText = String(s.customErrorPath || "").trim();
  const errorPath = errorPathText ? parseJsonPath(errorPathText) : null;
  if (errorPathText && !errorPath) return customConfigError(tr("bg.custom.errorPathInvalid", errorPathText));

  const endpoint = stripSlashes(s.proxy) || stripSlashes(s.base);
  const batch = /\{\{?texts\}?\}/i.test(bodyTemplate);
  if (!batch && !/\{\{?text\}?\}/i.test(endpoint + "\n" + bodyTemplate)) {
    return customConfigError(tr("bg.custom.noText"));
  }

  return {
    ok: true,
    method: method,
    headers: headers,
    bodyTemplate: bodyTemplate,
    form: /x-www-form-urlencoded/i.test(contentType),
    json: /json/i.test(contentType),
    resultPath: resultPath,
    resultPathText: resultPathText,
    errorPath: errorPath,
    batch: batch
  };
}

function buildCustomRequest(tpl, endpoint, key, texts, target) {
  const t = String(target || DEFAULTS.target).trim();
  const lang = deeplxTargetLang(t);
  const values = {
    text: texts[0],
    texts: texts,
    apikey: String(key || "").trim(),
    target: t,
    targetlang: lang,
    targetlanglower: lang.toLowerCase()
  };

  const headers = {};
  for (const [name, value] of tpl.headers) headers[name] = fillCustomTemplate(value, values, encodeForHeader);
  const request = { url: fillCustomTemplate(stripSlashes(endpoint), values, encodeForUrl), headers: headers, body: undefined };

  if (tpl.bodyTemplate) {
    const encode = tpl.form ? encodeForUrl : tpl.json ? encodeForJson : encodeRaw;
    request.body = fillCustomTemplate(tpl.bodyTemplate, values, encode);
    if (tpl.json) {
      try {
        JSON.parse(request.body);
      } catch (_) {
        return { error: tr("bg.custom.bodyNotJson") };
      }
    }
  }
  return request;
}

// Reads the translations at the result path. A batch template ({texts}) must return one translation per
// text; otherwise everything the path reaches is one translation (some services split it into pieces).
function parseCustomResponse(raw, httpStatus, httpOk, tpl, expected) {
  let data;
  let isJson = true;
  try {
    data = JSON.parse(raw);
  } catch (_) {
    isJson = false;
  }

  let errorText = "";
  if (isJson && tpl.errorPath) {
    const found = readJsonPath(data, tpl.errorPath).find((v) => typeof v === "string" && v.trim());
    if (found) errorText = found.trim();
  }
  const snippet = String(raw).slice(0, MAX_ERROR_BODY);

  if (!httpOk) return { ok: false, status: httpStatus, body: errorText ? errorText.slice(0, MAX_ERROR_BODY) : snippet };
  if (!isJson) return { ok: false, status: httpStatus, body: tr("bg.notJson", snippet) };

  const texts = [];
  let valid = true;
  for (const v of readJsonPath(data, tpl.resultPath)) {
    if (typeof v === "string") texts.push(v);
    else if (Array.isArray(v) && v.every((x) => typeof x === "string")) texts.push(...v);
    else valid = false;
  }
  const missing = {
    ok: false,
    status: httpStatus,
    body: errorText || tr("bg.customNoResult", tpl.resultPathText, snippet)
  };
  if (!valid || texts.length === 0) return missing;

  if (tpl.batch) {
    const out = texts.map((x) => x.trim());
    if (out.length !== expected || !out.every(Boolean)) {
      return {
        ok: false,
        status: httpStatus,
        mismatch: true,
        body: tr("bg.customCount", expected, tpl.resultPathText, out.filter(Boolean).length)
      };
    }
    return { ok: true, texts: out };
  }

  const text = texts.join("").trim();
  return text ? { ok: true, texts: [text] } : missing;
}

// Same rules as the other paths: a relay replaces the URL only when it is configured, one request,
// no retry on another route. A template that cannot work is reported without sending anything.
async function customRequest(s, tpl, texts, externalSignal) {
  if (!tpl.ok) return { ok: false, status: 0, body: tpl.error };
  const relay = stripSlashes(s.proxy);
  const via = relay ? "relay" : "direct";
  const req = buildCustomRequest(tpl, relay || s.base, s.key, texts, s.target);
  if (req.error) return { ok: false, status: 0, body: req.error };

  let r;
  let retries = 0;
  try {
    r = await retryRequest(() => sendRequest(req.url, tpl.method, req.headers, req.body, externalSignal), {
      retryAfter: (x) => x.retryAfter,
      signal: externalSignal,
      onRetry: (n) => (retries = n)
    });
  } catch (err) {
    if (externalSignal && externalSignal.aborted) {
      return { ok: false, cancelled: true, status: 0, body: "Cancelled" };
    }
    return errorResult(err, retries);
  }
  const parsed = parseCustomResponse(r.raw, r.status, r.ok, tpl, texts.length);
  return { ...(!parsed.ok && retries > 0 ? { ...parsed, retries: retries } : parsed), via: via };
}

function customEngine(s) {
  const label = String(s.customName || "").trim() || CUSTOM_LABEL;
  const tpl = parseCustomTemplate(s);
  const send = (texts, signal) => customRequest(s, tpl, texts, signal);
  const engine = {
    label: label,
    cachePrefix: "custom:" + label,
    lineBatch: false,
    request: async (text, signal) => {
      const r = await send([text], signal);
      if (r.ok) return { ok: true, text: r.texts[0], via: r.via };
      const { mismatch, ...error } = r;
      return error;
    }
  };
  if (tpl.ok && tpl.batch) engine.requestMany = send;
  return engine;
}

// Used by the options page before saving, so a template that cannot work is reported there.
function checkApiConfig(s) {
  if (String((s && s.apiType) || "").trim().toLowerCase() !== API_TYPE_CUSTOM) return { ok: true };
  const tpl = parseCustomTemplate(s);
  if (!tpl.ok) return { ok: false, error: tpl.error };
  const req = buildCustomRequest(tpl, stripSlashes(s.proxy) || s.base, s.key, ["sample"], s.target);
  return req.error ? { ok: false, error: req.error } : { ok: true };
}

// null for the OpenAI-compatible format, which goes through the chat paths.
function textEngine(s) {
  if (isDeeplx(s)) return deeplxEngine(s);
  if (String((s && s.apiType) || "").trim().toLowerCase() === API_TYPE_CUSTOM) return customEngine(s);
  return null;
}

async function engineTranslate(engine, s, text, externalSignal) {
  const cacheKey = engineCacheKey(engine, s, text);
  const hit = lruGet(volatileTranslateCache, cacheKey);
  if (hit) return { ok: true, ...hit, cached: true };

  const r = await engine.request(text, externalSignal);
  if (!r.ok) return r;
  const out = engineEntry(engine, r.text, r.via);
  lruSet(volatileTranslateCache, cacheKey, out);
  return { ok: true, ...out };
}

// Endpoints whose reply to a merged request did not give one translation per paragraph; Alt+A no
// longer merges paragraphs for them.
const noMergedBatch = new Set();

// Alt+A batch. Where the engine allows it, the uncached paragraphs go out as one request: a batch
// template ({texts}) sends them as an array, and a line-based service (DeepLX) gets one single-line
// paragraph per line and the reply is split back by line. When the reply does not have exactly one
// translation per paragraph, the endpoint is remembered and its paragraphs are sent one by one, as
// are paragraphs an engine cannot merge. A failed paragraph is left out of the result; the batch
// itself fails only when it produced no translation at all.
async function engineImmersiveBatch(engine, s, items, onProgress, externalSignal) {
  const segments = {};
  let pending = [];
  let translated = 0;

  for (let i = 0; i < items.length; i++) {
    const txt = items[i];
    if (!txt) {
      segments[i] = "";
      continue;
    }
    const hit = lruGet(volatileTranslateCache, engineCacheKey(engine, s, txt));
    if (hit) {
      segments[i] = hit.text;
      translated++;
    } else {
      pending.push(i);
    }
  }

  if (pending.length === 0) {
    return { ok: true, segments: segments, model: engine.label, via: "direct", cached: true };
  }

  const report = (via) => {
    if (typeof onProgress === "function") {
      onProgress({ segments: { ...segments }, model: engine.label, via: via });
    }
  };
  if (translated > 0) report("cache");

  const commit = (i, text, via) => {
    segments[i] = text;
    translated++;
    lruSet(volatileTranslateCache, engineCacheKey(engine, s, items[i]), engineEntry(engine, text, via));
  };

  let firstError = null;
  const endpoint = engine.cachePrefix + "|" + (stripSlashes(s.proxy) || stripSlashes(s.base));
  if (pending.length > 1 && !noMergedBatch.has(endpoint)) {
    let merged = null;
    if (engine.requestMany) {
      merged = await engine.requestMany(pending.map((i) => items[i]), externalSignal);
    } else if (engine.lineBatch && pending.every((i) => !/[\r\n]/.test(items[i]))) {
      const r = await engine.request(pending.map((i) => items[i]).join("\n"), externalSignal);
      if (r.ok) {
        const lines = r.text.split(/\r?\n/).map((line) => line.trim());
        merged =
          lines.length === pending.length && lines.every(Boolean)
            ? { ok: true, texts: lines, via: r.via }
            : { ok: false, mismatch: true };
      } else {
        merged = r;
      }
    }

    if (merged) {
      if (merged.cancelled) return merged;
      if (merged.ok) {
        pending.forEach((i, k) => commit(i, merged.texts[k], merged.via));
        report(merged.via);
        pending = [];
      } else if (merged.mismatch) {
        noMergedBatch.add(endpoint);
      } else {
        // Sending the same paragraphs one by one would fail the same way; do not multiply the failure.
        firstError = merged;
        pending = [];
      }
    }
  }

  for (const i of pending) {
    const r = await engine.request(items[i], externalSignal);
    if (r.cancelled) return r;
    if (!r.ok) {
      if (!firstError) firstError = r;
      // Retries are already used up: the service is limiting or down, so stop sending. A 500 may come
      // from this paragraph alone, so it does not stop the others.
      if (r.status !== 500 && RETRY_POLICY.statuses.includes(r.status)) break;
      continue;
    }
    commit(i, r.text, r.via);
    report(r.via);
  }

  if (translated === 0) return firstError;
  return {
    ok: true,
    segments: segments,
    model: engine.label,
    via: stripSlashes(s.proxy) ? "relay" : "direct",
    glossaryHits: 0
  };
}

// featureKey names the feature (bg.feature.image or bg.feature.study) that the text-only format cannot do.
function textOnlyUnsupported(featureKey, engine) {
  return {
    ok: false,
    status: 0,
    body: tr("bg.unsupported", tr(featureKey), tr(engine.label === DEEPLX_LABEL ? "bg.format.deeplx" : "bg.format.custom"))
  };
}

// Reads a response body but stops as soon as it grows past maxBytes, so an oversized download is
// dropped instead of being buffered in full. Returns null when the limit is exceeded.

const api = {
  textEngine,
  engineTranslate,
  textOnlyUnsupported,
  engineImmersiveBatch,
  checkApiConfig,
  noMergedBatch,
  deeplxTargetLang,
  buildDeeplxRequest,
  deeplxSourceLang,
  parseDeeplxResponse,
  parseJsonPath,
  readJsonPath,
  parseCustomTemplate,
  buildCustomRequest,
  parseCustomResponse
};
if (isNode) module.exports = api;
else (root.BiliBg = root.BiliBg || {}).engines = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
