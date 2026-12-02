// bg/net.js - direct-connection rule, 429/5xx retry, request and chat stream primitives.
// Part of the background service worker (split out of background.js). Loaded by importScripts in the
// worker and by require in Node (unit tests); the code is moved, not changed.
(function (root) {
"use strict";
const isNode = typeof module !== "undefined" && module.exports;
const { RETRY_POLICY, TIMEOUT_MS, tr, stripSlashes } = isNode ? require("./core.js") : root.BiliBg.core;

// ---- Direct connection to the official endpoint ---------------------------------------------
// The official endpoint answers HTTP 412 to a request that carries an extension's Origin header, so
// that header is removed, and the client name set, on the requests this extension sends there. The
// rule names the extension's own ID as the initiator, which is only known at run time; a rule in
// the manifest cannot do that and would also rewrite what web pages send to the same host.
const DIRECT_RULE_ID = 1;

function directHeaderRule(extensionId) {
  return {
    id: DIRECT_RULE_ID,
    priority: 1,
    action: {
      type: "modifyHeaders",
      requestHeaders: [
        { header: "origin", operation: "remove" },
        { header: "user-agent", operation: "set", value: "Index-Translate-Client/1.0" }
      ]
    },
    condition: {
      urlFilter: "||index-translate.bilibili.com/v1/",
      initiatorDomains: [extensionId]
    }
  };
}

// What a rule does, independent of how the browser writes it back (key order, header case).
function directRuleSignature(rule) {
  const action = (rule && rule.action) || {};
  const condition = (rule && rule.condition) || {};
  const headers = (action.requestHeaders || []).map((h) =>
    [String(h.header).toLowerCase(), h.operation, h.value || ""].join(":")
  );
  return JSON.stringify([rule && rule.priority, action.type, headers, condition.urlFilter, condition.initiatorDomains || []]);
}

// Dynamic rules are kept by the browser across restarts, so the rule is written only when it is
// missing or differs from the one this version wants. Returns whether it was written.
async function installDirectRule() {
  const dnr = typeof chrome !== "undefined" && chrome.declarativeNetRequest;
  if (!dnr || typeof dnr.updateDynamicRules !== "function") return false;
  const wanted = directHeaderRule(chrome.runtime.id);
  const current = (await dnr.getDynamicRules()).find((rule) => rule.id === DIRECT_RULE_ID);
  if (current && directRuleSignature(current) === directRuleSignature(wanted)) return false;
  await dnr.updateDynamicRules({ removeRuleIds: [DIRECT_RULE_ID], addRules: [wanted] });
  return true;
}

// Requests wait for this, so the first one after an install or update is not sent without the rule.
let directRuleReady = null;

function ensureDirectRule() {
  if (!directRuleReady) {
    directRuleReady = installDirectRule().catch((err) => {
      console.warn("[Bili Index Translate] direct-connection rule not installed:", err);
      return false;
    });
  }
  return directRuleReady;
}

// ---- Retry on 429 / temporary server errors ---------------------------------------------------

// Retry-After: seconds (decimals allowed), or an HTTP date (always contains a weekday or month name).
// Returns milliseconds, or null when absent or anything else.
function parseRetryAfter(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text) * 1000;
  if (!/[A-Za-z]/.test(text)) return null;
  const at = Date.parse(text);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - Date.now());
}

// Wait before retry number `retried` + 1; null means the server asks for more than maxDelayMs, so give up.
function retryDelayMs(retryAfter, retried) {
  const asked = parseRetryAfter(retryAfter);
  if (asked !== null) return asked > RETRY_POLICY.maxDelayMs ? null : asked;
  const jitter = 0.8 + Math.random() * 0.4;
  return RETRY_POLICY.baseDelayMs * Math.pow(2, retried) * jitter;
}

// A wait that ends at once, by rejecting, when the signal fires; timer and listener are always cleaned up.
function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error("Cancelled"));
      return;
    }
    let timer = null;
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Cancelled"));
    };
    timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

// Runs attempt() until it returns a response that is not retryable. attempt() resolves to something with
// `status`; retryAfter(r) gives its Retry-After header value; discard(r) frees the previous body. Thrown
// errors (network, timeout, cancel) pass straight through. onWait() is called when a wait starts and when
// the next attempt starts, so an idle timer cannot fire in between. Cancelling during the wait rejects.
// status(r) is the status that decides whether to retry (default r.status); DeepLX passes deeplxStatus, because
// a rate limited node often answers HTTP 200 with {"code":429}. onRetry(n) is called as retry number n begins,
// so a caller whose later attempt throws still knows how many retries came before.
async function retryRequest(attempt, { retryAfter, discard, signal, onWait, status, onRetry }) {
  for (let retried = 0; ; retried++) {
    const r = await attempt();
    const effective = status ? status(r) : r.status;
    if (!RETRY_POLICY.statuses.includes(effective) || retried >= RETRY_POLICY.maxRetries) return r;
    const wait = retryDelayMs(retryAfter(r), retried);
    if (wait === null) return r;
    if (discard) await discard(r);
    if (onRetry) onRetry(retried + 1);
    if (onWait) onWait();
    await abortableDelay(wait, signal);
    if (onWait) onWait();
  }
}

// The status that counts for a retry of a DeepLX answer: HTTP 200 with a non-200 numeric "code" in the body
// stands for that code; anything else is the HTTP status.
function deeplxStatus(r) {
  if (r.status !== 200) return r.status;
  try {
    const data = JSON.parse(r.raw);
    if (data && typeof data.code === "number" && data.code !== 200) return data.code;
  } catch (_) {}
  return r.status;
}

// A failure result for an error thrown by a request, for the panel: kind says "timeout" or "network" (a failed
// fetch is a TypeError) so it can show the matching advice; retries is how many automatic retries came before.
function errorResult(err, retries, via) {
  const res = { ok: false, status: 0, body: String((err && err.message) || err) };
  if (via) res.via = via;
  const kind = err && err.kind === "timeout" ? "timeout" : err instanceof TypeError ? "network" : "";
  if (kind) res.kind = kind;
  if (retries > 0) res.retries = retries;
  return res;
}

// ---- API & Streaming --------------------------------------------------------------------

// One HTTP request with the shared timeout and caller-abort handling. bodyText is sent as is.
async function sendRequest(url, method, headers, bodyText, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    await ensureDirectRule();
    const res = await fetch(url, {
      method: method,
      headers: headers,
      body: bodyText,
      signal: controller.signal
    });
    const raw = await res.text();
    const retryAfter = res.headers && res.headers.get ? res.headers.get("retry-after") : null;
    return { ok: res.ok, status: res.status, raw: raw, retryAfter: retryAfter };
  } catch (err) {
    if (err && err.name === "AbortError") {
      const stop = new Error(externalSignal && externalSignal.aborted ? "Cancelled" : tr("bg.timeout", TIMEOUT_MS / 1000));
      if (!(externalSignal && externalSignal.aborted)) stop.kind = "timeout";
      throw stop;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener("abort", onAbort);
  }
}

async function postJson(url, headers, body, externalSignal) {
  return sendRequest(url, "POST", headers, JSON.stringify(body), externalSignal);
}

async function postChat(prefix, key, body, externalSignal) {
  return postJson(
    stripSlashes(prefix) + "/chat/completions",
    {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + key
    },
    body,
    externalSignal
  );
}

async function openChatStream(prefix, key, body, signal) {
  await ensureDirectRule();
  return fetch(stripSlashes(prefix) + "/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "text/event-stream, application/json",
      "Authorization": "Bearer " + key
    },
    body: JSON.stringify(body),
    signal: signal
  });
}

const api = {
  retryRequest,
  deeplxStatus,
  errorResult,
  postJson,
  sendRequest,
  postChat,
  openChatStream,
  ensureDirectRule,
  directHeaderRule,
  installDirectRule
};
if (isNode) module.exports = api;
else (root.BiliBg = root.BiliBg || {}).net = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
