// bg/chat.js - image fetch, chat completion, streaming translate, vision and immersive batch.
// Part of the background service worker (split out of background.js). Loaded by importScripts in the
// worker and by require in Node (unit tests); the code is moved, not changed.
(function (root) {
"use strict";
const isNode = typeof module !== "undefined" && module.exports;
const { TIMEOUT_MS, tr, MAX_IMAGE_BYTES, arrayBufferToBase64, DEFAULTS, stripSlashes, MAX_ERROR_BODY, MAX_LEN, getSettings, lruGet, volatileTranslateCache, isIndexModelOrHost, lruSet, resolveVisionModel, sha256Hex, volatileVisionCache, sourceSetting } = isNode ? require("./core.js") : root.BiliBg.core;
const { attachIndexTemplateKwargs, stripThink, matchGlossaryHits, glossarySignature, buildTranslateMessages, buildVisionTranslateMessages, parseVisionDualOutput, parseGlossary, buildImmersiveBatchMessages, parseAnchoredSegments } = isNode ? require("./prompts.js") : root.BiliBg.prompts;
const { postChat, retryRequest, openChatStream, errorResult } = isNode ? require("./net.js") : root.BiliBg.net;
const { textEngine, engineTranslate, textOnlyUnsupported, engineImmersiveBatch } = isNode ? require("./engines.js") : root.BiliBg.engines;

// Adds the number of automatic retries to a failure result; nothing is added when there were none.
function withRetries(res, retries) {
  return retries > 0 ? { ...res, retries: retries } : res;
}

async function readBodyCapped(res, maxBytes) {
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function fetchImageAsDataUrl(srcUrl, timeoutMs = TIMEOUT_MS) {
  const url = String(srcUrl || "").trim();
  if (!url) throw new Error(tr("bg.image.emptyUrl"));
  if (url.startsWith("data:image/")) return url;

  const tooLarge = tr("bg.image.tooLarge");
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const res = await fetch(url, { credentials: "omit", signal: controller.signal });
    if (!res.ok) throw new Error(tr("bg.image.http", res.status));
    // Content-Length can be missing or wrong, so it only allows an early refusal; the capped read is the limit.
    if (Number(res.headers.get("content-length")) > MAX_IMAGE_BYTES) throw new Error(tooLarge);
    const bytes = await readBodyCapped(res, MAX_IMAGE_BYTES);
    if (!bytes) throw new Error(tooLarge);
    if (bytes.byteLength === 0) throw new Error(tr("bg.image.empty"));

    const rawType = (res.headers.get("content-type") || "image/png").split(";")[0].trim().toLowerCase();
    const mime = rawType.startsWith("image/") ? rawType : "image/png";
    return "data:" + mime + ";base64," + arrayBufferToBase64(bytes);
  } catch (err) {
    if (timedOut) throw new Error(tr("bg.image.timeout", timeoutMs / 1000));
    throw err;
  } finally {
    clearTimeout(timer);
    controller.abort(); // ends a download that was refused before its body was read
  }
}

// options.signal cancels the request; options.retry retries rate limits and temporary server errors
// (RETRY_POLICY), as the streaming paths do. The result carries finishReason ("" when the reply has none).
async function callChatCompletion(messages, s, temperature = 0.0, activeModel = "", maxTokens = undefined, options = undefined) {
  const model = String(activeModel || s.model || DEFAULTS.model).trim();
  const base = stripSlashes(s.base);
  const relay = stripSlashes(s.proxy);

  const body = attachIndexTemplateKwargs(
    {
      model: model,
      stream: false,
      temperature: temperature,
      messages: messages
    },
    model,
    base
  );
  if (maxTokens) body.max_tokens = maxTokens;

  const via = relay ? "relay" : "direct";
  const signal = options && options.signal;
  const send = () => postChat(relay || base, s.key, body, signal);
  let retries = 0;
  let r;
  try {
    r =
      options && options.retry
        ? await retryRequest(send, { retryAfter: (x) => x.retryAfter, signal: signal, onRetry: (n) => (retries = n) })
        : await send();
  } catch (err) {
    // A network failure or timeout, or any failure after a retry, is reported as a result so the retry count and
    // the kind reach the page; a cancel and other errors pass through as before.
    const res = errorResult(err, retries, via);
    if ((signal && signal.aborted) || (!res.kind && retries === 0)) throw err;
    return res;
  }

  if (!r.ok) {
    return withRetries({ ok: false, status: r.status, body: r.raw.slice(0, MAX_ERROR_BODY), via: via }, retries);
  }

  let data;
  try {
    data = JSON.parse(r.raw);
  } catch (_) {
    return withRetries({
      ok: false,
      status: r.status,
      body: tr("bg.notJson", r.raw.slice(0, MAX_ERROR_BODY)),
      via: via
    }, retries);
  }

  const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
  const content = choice && choice.message ? choice.message.content : null;
  if (typeof content !== "string") {
    return withRetries({
      ok: false,
      status: r.status,
      body: tr("bg.noContent", r.raw.slice(0, MAX_ERROR_BODY)),
      via: via
    }, retries);
  }

  const finishReason = choice && typeof choice.finish_reason === "string" ? choice.finish_reason : "";
  return { ok: true, content: stripThink(content), model: model, via: via, finishReason: finishReason };
}

async function readCompletionContent(res) {
  const j = JSON.parse(await res.text());
  return (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || "";
}

// An error object some OpenAI-compatible servers send inside the stream instead of an HTTP status.
function streamErrorText(error) {
  if (typeof error === "string") return error;
  const message = error && typeof error.message === "string" ? error.message : "";
  return (message || JSON.stringify(error) || "").slice(0, MAX_ERROR_BODY);
}

// Returns the raw completion text. For SSE responses onText receives the accumulated text after each
// delta; returning false from onText cancels the rest of the stream. onActivity is called for every
// chunk that arrives, so that the caller can tell a slow stream from a stalled one.
async function readChatContent(res, onText, onActivity) {
  const ctype = String(res.headers.get("content-type") || "").toLowerCase();
  if (!ctype.includes("event-stream") || !res.body) return readCompletionContent(res);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let sseBuf = "";
  let full = "";

  // false: stop reading (the terminator arrived, or onText asked to stop).
  const consume = (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return true;
    const payload = trimmed.slice(5).trim();
    if (!payload) return true;
    // Anything after the terminator is not part of this completion.
    if (payload === "[DONE]") return false;
    let chunkObj;
    try {
      chunkObj = JSON.parse(payload);
    } catch (_) {
      return true;
    }
    if (chunkObj && chunkObj.error) throw new Error(streamErrorText(chunkObj.error));
    const choice = chunkObj && Array.isArray(chunkObj.choices) ? chunkObj.choices[0] : null;
    const delta = choice && choice.delta && typeof choice.delta.content === "string" ? choice.delta.content : "";
    if (!delta) return true;
    full += delta;
    return typeof onText !== "function" || onText(full) !== false;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (typeof onActivity === "function") onActivity();
      if (done) {
        // A last line that was not ended by a line break is still part of the completion.
        sseBuf += decoder.decode();
        if (sseBuf) consume(sseBuf);
        return full;
      }
      sseBuf += decoder.decode(value, { stream: true });
      const lines = sseBuf.split(/\r?\n/);
      sseBuf = lines.pop() || "";

      for (const line of lines) {
        if (!consume(line)) {
          try { await reader.cancel(); } catch (_) {}
          return full;
        }
      }
    }
  } catch (err) {
    try { await reader.cancel(); } catch (_) {}
    throw err;
  }
}

// Shared lifecycle of the streaming paths: timeout, caller abort, route choice and HTTP errors.
// The timeout is an idle limit: it restarts whenever the stream delivers something (handleResponse
// passes `touch` to readChatContent), so a long reply that keeps flowing is not cut off.
async function runChatStream(s, base, body, externalSignal, handleResponse) {
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, TIMEOUT_MS);
  };
  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener("abort", onAbort, { once: true });
  }
  touch();

  let retries = 0;
  try {
    const relay = stripSlashes(s.proxy);
    const via = relay ? "relay" : "direct";
    const res = await retryRequest(() => openChatStream(relay || base, s.key, body, controller.signal), {
      retryAfter: (x) => (x.headers && x.headers.get ? x.headers.get("retry-after") : null),
      discard: async (x) => {
        try {
          await x.body.cancel();
        } catch (_) {}
      },
      signal: controller.signal,
      onWait: touch,
      onRetry: (n) => (retries = n)
    });

    if (!res.ok) {
      const errRaw = await res.text();
      return withRetries({ ok: false, status: res.status, body: errRaw.slice(0, MAX_ERROR_BODY), via: via }, retries);
    }

    return await handleResponse(res, via, touch);
  } catch (err) {
    if (externalSignal && externalSignal.aborted) {
      return { ok: false, cancelled: true, status: 0, body: "Cancelled" };
    }
    if (timedOut) return errorResult({ message: tr("bg.timeout", TIMEOUT_MS / 1000), kind: "timeout" }, retries);
    return errorResult(err, retries);
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener("abort", onAbort);
  }
}

async function streamTranslation(text, onDelta, externalSignal) {
  text = String(text || "").trim();
  if (!text) return { ok: false, status: 0, body: tr("bg.nothingToTranslate") };
  if (text.length > MAX_LEN) return { ok: false, status: 0, body: tr("bg.tooLong", MAX_LEN) };

  const s = await getSettings();
  const textOnly = textEngine(s);
  if (textOnly) return engineTranslate(textOnly, s, text, externalSignal);
  const activeModel = String(s.model || DEFAULTS.model).trim();
  const base = stripSlashes(s.base);
  const hits = matchGlossaryHits(s.glossary, text);
  const gSig = glossarySignature(hits);
  const cacheKey = activeModel + "|" + s.target + "|" + sourceSetting(s) + "|" + base + "|" + gSig + "|" + text;
  const hit = lruGet(volatileTranslateCache, cacheKey);
  if (hit) {
    return { ok: true, text: hit.text, model: hit.model, via: hit.via, glossaryHits: hits.length, cached: true };
  }

  const isIndex = isIndexModelOrHost(activeModel, base);
  const body = attachIndexTemplateKwargs(
    {
      model: activeModel,
      stream: true,
      temperature: isIndex ? 0.0 : 0.2,
      messages: buildTranslateMessages(text, s.target, activeModel, base, hits, s.source)
    },
    activeModel,
    base
  );

  return runChatStream(s, base, body, externalSignal, async (res, via, touch) => {
    const raw = await readChatContent(res, (full) => {
      const visible = stripThink(full);
      if (visible && typeof onDelta === "function") {
        onDelta({ text: visible, model: activeModel, via: via, glossaryHits: hits.length });
      }
    }, touch);

    const clean = stripThink(raw);
    if (!clean) return { ok: false, status: 200, body: tr("bg.emptyTranslation"), via: via };
    const out = { text: clean, model: activeModel, via: via, glossaryHits: hits.length };
    lruSet(volatileTranslateCache, cacheKey, out);
    return { ok: true, ...out };
  });
}

async function streamVisionTranslation(imageDataUrl, modelOverride, onDelta, externalSignal) {
  const dataUrl = String(imageDataUrl || "").trim();
  if (!dataUrl.startsWith("data:image/")) {
    return { ok: false, status: 0, body: tr("bg.invalidImage") };
  }

  const s = await getSettings();
  const textOnly = textEngine(s);
  if (textOnly) return textOnlyUnsupported("bg.feature.image", textOnly);
  const activeModel = resolveVisionModel(s.visionModel, modelOverride);
  const base = stripSlashes(s.base);
  const cacheKey = activeModel + "|" + s.target + "|" + sourceSetting(s) + "|" + base + "|" + (await sha256Hex(s.glossary)) + "|" + (await sha256Hex(dataUrl));
  const hit = lruGet(volatileVisionCache, cacheKey);
  if (hit) {
    return { ok: true, ...hit, cached: true };
  }

  const body = attachIndexTemplateKwargs(
    {
      model: activeModel,
      stream: true,
      temperature: 0.0,
      max_tokens: 1024,
      messages: buildVisionTranslateMessages(dataUrl, s.target, activeModel, base, s.glossary, s.source)
    },
    activeModel,
    base
  );

  return runChatStream(s, base, body, externalSignal, async (res, via, touch) => {
    let lastShown = "";
    const raw = await readChatContent(res, (full) => {
      const parsed = parseVisionDualOutput(full);
      if (parsed.translation && parsed.translation !== lastShown && typeof onDelta === "function") {
        lastShown = parsed.translation;
        onDelta({
          text: parsed.translation,
          sourceText: parsed.sourceText,
          model: activeModel,
          via: via,
          vision: true
        });
      }
    }, touch);

    const finalParsed = parseVisionDualOutput(raw);
    if (!finalParsed.translation) {
      return { ok: false, status: 200, body: tr("bg.noTextInImage"), via: via };
    }
    const hits = finalParsed.sourceText ? matchGlossaryHits(s.glossary, finalParsed.sourceText).length : 0;
    const out = {
      text: finalParsed.translation,
      sourceText: finalParsed.sourceText,
      model: activeModel,
      via: via,
      vision: true,
      glossaryHits: hits
    };
    lruSet(volatileVisionCache, cacheKey, out);
    return { ok: true, ...out };
  });
}

async function streamImmersiveBatch(rawItems, modelOverride, onProgress, externalSignal) {
  const items = Array.isArray(rawItems) ? rawItems.map((x) => String(x || "").trim()) : [];
  if (items.length === 0) return { ok: false, status: 0, body: tr("bg.emptyBatch") };

  const s = await getSettings();
  const textOnly = textEngine(s);
  if (textOnly) return engineImmersiveBatch(textOnly, s, items, onProgress, externalSignal);
  const activeModel = String(modelOverride || s.immersiveModel || DEFAULTS.immersiveModel || s.model).trim();
  const base = stripSlashes(s.base);
  const parsedEntries = parseGlossary(s.glossary);

  const finalSegments = {};
  const uncachedIndices = [];
  const uncachedTexts = [];

  for (let i = 0; i < items.length; i++) {
    const txt = items[i];
    if (!txt) {
      finalSegments[i] = "";
      continue;
    }
    const itemHits = matchGlossaryHits(parsedEntries, txt);
    const key = activeModel + "|" + s.target + "|" + sourceSetting(s) + "|" + base + "|" + glossarySignature(itemHits) + "|" + txt;
    const hit = lruGet(volatileTranslateCache, key);
    if (hit) {
      finalSegments[i] = hit.text;
    } else {
      uncachedIndices.push(i);
      uncachedTexts.push(txt);
    }
  }

  if (uncachedTexts.length === 0) {
    return { ok: true, segments: finalSegments, model: activeModel, via: "direct", cached: true };
  }

  if (Object.keys(finalSegments).length > 0 && typeof onProgress === "function") {
    onProgress({ segments: { ...finalSegments }, model: activeModel, via: "cache" });
  }

  const combinedText = uncachedTexts.join("\n");
  const batchHits = matchGlossaryHits(parsedEntries, combinedText);
  const isIndex = isIndexModelOrHost(activeModel, base);

  const messages =
    uncachedTexts.length === 1
      ? buildTranslateMessages(uncachedTexts[0], s.target, activeModel, base, batchHits, s.source)
      : buildImmersiveBatchMessages(uncachedTexts, s.target, activeModel, base, batchHits, s.source);

  const body = attachIndexTemplateKwargs(
    {
      model: activeModel,
      stream: true,
      temperature: isIndex ? 0.0 : 0.2,
      messages: messages
    },
    activeModel,
    base
  );

  const parseBatch = (visible) =>
    uncachedTexts.length === 1
      ? { 0: visible.replace(/^\u3016P0\u3017\s*/, "").trim() }
      : parseAnchoredSegments(visible, uncachedTexts.length);

  return runChatStream(s, base, body, externalSignal, async (res, via, touch) => {
    const applyParsedMap = (parsedSubMap, commitCache) => {
      let changed = false;
      for (let subIdx = 0; subIdx < uncachedIndices.length; subIdx++) {
        const val = parsedSubMap[subIdx];
        if (typeof val === "string" && val.length > 0) {
          const origIdx = uncachedIndices[subIdx];
          if (finalSegments[origIdx] !== val) {
            finalSegments[origIdx] = val;
            changed = true;
          }
          if (commitCache) {
            const origText = uncachedTexts[subIdx];
            const itemHits = matchGlossaryHits(parsedEntries, origText);
            const cKey = activeModel + "|" + s.target + "|" + sourceSetting(s) + "|" + base + "|" + glossarySignature(itemHits) + "|" + origText;
            lruSet(volatileTranslateCache, cKey, {
              text: val,
              model: activeModel,
              via: via,
              glossaryHits: itemHits.length
            });
          }
        }
      }
      return changed;
    };

    const raw = await readChatContent(res, (full) => {
      const visible = stripThink(full);
      if (!visible) return;
      if (applyParsedMap(parseBatch(visible), false) && typeof onProgress === "function") {
        onProgress({
          segments: { ...finalSegments },
          model: activeModel,
          via: via,
          glossaryHits: batchHits.length
        });
      }
    }, touch);

    applyParsedMap(parseBatch(stripThink(raw)), true);
    return { ok: true, segments: finalSegments, model: activeModel, via: via, glossaryHits: batchHits.length };
  });
}

const api = {
  streamImmersiveBatch,
  callChatCompletion,
  runChatStream,
  readChatContent,
  streamTranslation,
  streamVisionTranslation,
  fetchImageAsDataUrl
};
if (isNode) module.exports = api;
else (root.BiliBg = root.BiliBg || {}).chat = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
