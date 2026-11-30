// bg/vocab.js - the vocabulary book's writes: star toggle, delete selected, clear.
// Part of the background service worker. Loaded by importScripts in the worker and by require in Node.
//
// The book is one value in chrome.storage.local ("vocabulary": { schemaVersion, entries }). Only this module
// writes it; pages read it from storage and learn about changes from storage.onChanged. It is never put in
// chrome.storage.sync (that would upload it to the browser account). Entries hold the entry's own fields
// only: no address, no page title. Logs say what happened, never what the entries say.
(function (root) {
"use strict";
const isNode = typeof module !== "undefined" && module.exports;
const V = isNode ? require("../vocab.js") : root.BiliVocab;

const KEY = V.STORAGE_KEY;

// Every change is a read-modify-write run one after the other on this chain, so several tabs starring at the
// same moment cannot overwrite each other. A failed step does not block the next.
let writeChain = Promise.resolve();

// Runs task() after every write queued before it. A storage failure (quota, a stopped browser profile) is an
// answer too ("failed"), not an exception for the caller, and it does not block the next write.
function enqueue(task) {
  const run = writeChain.then(task);
  writeChain = run.catch(() => {});
  return run.catch(() => {
    console.warn("[Bili Index Translate] vocabulary: could not be saved");
    return { ok: false, reason: "failed" };
  });
}

// fn(entries) returns { entries, result }: entries (if any) are stored, result is the answer.
// Newer or unreadable data is refused before fn runs, and nothing is written then.
function updateVocabulary(fn) {
  return enqueue(async () => {
    const stored = await chrome.storage.local.get(KEY);
    const state = V.parseStore(stored[KEY]);
    if (state.status !== "ok") {
      console.warn("[Bili Index Translate] vocabulary: write refused (" + state.status + ")");
      return { ok: false, reason: state.status };
    }
    const out = fn(state.entries);
    if (out.entries) await chrome.storage.local.set({ [KEY]: V.makeStore(out.entries) });
    return out.result;
  });
}

// From a page's star: removes the entry when the same item is saved, otherwise adds it.
function vocabToggle(msg) {
  const draft = V.sanitizeDraft(msg && msg.entry);
  if (!draft) return Promise.resolve({ ok: false, reason: "invalid" });
  return updateVocabulary((entries) => {
    const out = V.toggle(entries, draft, V.makeId(), new Date().toISOString());
    if (out.action === "full") return { result: { ok: false, reason: "full", count: entries.length } };
    return { entries: out.entries, result: { ok: true, action: out.action, count: out.entries.length } };
  });
}

// From the vocabulary page: delete the entries with these ids.
function vocabDelete(msg) {
  const ids = msg && Array.isArray(msg.ids) ? msg.ids.filter((i) => typeof i === "string") : null;
  if (!ids || ids.length === 0) return Promise.resolve({ ok: false, reason: "invalid" });
  return updateVocabulary((entries) => {
    const out = V.removeIds(entries, ids);
    return { entries: out.removed > 0 ? out.entries : null, result: { ok: true, removed: out.removed, count: out.entries.length } };
  });
}

// From the vocabulary page: delete everything (the page asks the reader first).
function vocabClear() {
  return updateVocabulary((entries) => ({
    entries: entries.length > 0 ? V.clear() : null,
    result: { ok: true, removed: entries.length, count: 0 }
  }));
}

// From the vocabulary page, and only while the stored data cannot be read: keeps the stored value exactly as it
// is under a new key ("vocabularyBackup-<time>", never one that already exists) and starts an empty book, in
// one write. Readable data and data from a newer version are refused ("notUnreadable"): those are never reset.
function vocabReset() {
  return enqueue(async () => {
    const stored = await chrome.storage.local.get(KEY);
    if (V.parseStore(stored[KEY]).status !== "unreadable") return { ok: false, reason: "notUnreadable" };
    const base = V.BACKUP_PREFIX + new Date().toISOString();
    let backupKey = base;
    for (let n = 2; ; n++) {
      const taken = await chrome.storage.local.get(backupKey);
      if (!Object.prototype.hasOwnProperty.call(taken, backupKey)) break;
      backupKey = base + "-" + n;
    }
    await chrome.storage.local.set({ [backupKey]: stored[KEY], [KEY]: V.makeStore([]) });
    console.warn("[Bili Index Translate] vocabulary: unreadable data kept as " + backupKey + ", started an empty book");
    return { ok: true, backupKey: backupKey, count: 0 };
  });
}

// Waits for the writes queued so far (the page reads storage itself; tests use this to know the writes are done).
function vocabIdle() {
  return writeChain;
}

const api = { vocabToggle, vocabDelete, vocabClear, vocabReset, vocabIdle };
if (isNode) module.exports = api;
else (root.BiliBg = root.BiliBg || {}).vocab = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
