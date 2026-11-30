// vocab.js - the vocabulary book's rules as pure functions: entries, "the same item", search, add / toggle /
// remove / clear (they return new objects and never change their input), the 5000-entry limit, the stored
// format check and the Anki text export. Loaded by the background worker (importScripts), the content script
// (before content.js), the vocabulary page and the Node tests (require).
//
// These are the desktop app's rules (BiliIndexTranslate.Core/Vocabulary: VocabularyEntry, VocabularyStore,
// VocabularyDetails, AnkiExport), ported so that both sides produce the same Anki file for the same entries.
(function (root) {
  "use strict";

  const SCHEMA_VERSION = 1;
  const MAX_ENTRIES = 5000;
  const WARN_AT = 4500;
  const STORAGE_KEY = "vocabulary";
  // Unreadable data kept by "Back up and start over" lives under this prefix plus the time; it is never read back.
  const BACKUP_PREFIX = "vocabularyBackup-";

  const DECK_NAME = "Bili Index Translate";
  const GUID_PREFIX = "bit-";
  const KINDS = ["sentence", "word"];

  // Limits for what a page may ask the background to store (a selection is at most 3000 characters).
  const MAX_TEXT = 3000;
  const MAX_FIELD = 4000;
  const MAX_COLLOCATIONS = 20;
  const MAX_COLLOCATION = 200;

  const STRING_FIELDS = [
    "translation", "reading", "partOfSpeech", "register", "meaning", "nuance", "memoryAid",
    "exampleSource", "exampleTarget", "sourceLanguage", "targetLanguage"
  ];

  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const str = (v) => (typeof v === "string" ? v : "");
  const clip = (s, n) => (s.length > n ? s.slice(0, n) : s);
  const isBlank = (s) => s === null || s === undefined || String(s).trim() === "";

  // ---- identity, search ----------------------------------------------------------------------

  /** Trims and collapses every run of whitespace to one space. */
  function normalizeText(text) {
    return String(text === null || text === undefined ? "" : text).replace(/[\s\u0085]+/g, " ").trim();
  }

  /** What makes two entries "the same item": kind, normalized text and target language. Compare with sameKey. */
  function identityKey(kind, text, targetLanguage) {
    return (kind === "word" ? "W" : "S") + "\u0001" + normalizeText(text) + "\u0001" + String(targetLanguage || "").trim();
  }

  /** The identity key folded for case-insensitive comparison (the desktop compares with OrdinalIgnoreCase). */
  function foldedKey(kind, text, targetLanguage) {
    return identityKey(kind, text, targetLanguage).toUpperCase();
  }

  function keyOf(entry) {
    return foldedKey(entry.kind, entry.text, entry.targetLanguage);
  }

  function sameItem(a, b) {
    return keyOf(a) === keyOf(b);
  }

  /** Case-insensitive search in the text, the translation and the meaning. An empty query matches everything. */
  function matches(entry, query) {
    const q = String(query === null || query === undefined ? "" : query).trim().toLowerCase();
    if (!q) return true;
    return [entry.text, entry.translation, entry.meaning].some((s) => str(s).toLowerCase().includes(q));
  }

  /** The entries that match the query, in their order. An empty query keeps all. */
  function filter(entries, query) {
    return entries.filter((e) => matches(e, query));
  }

  // ---- making entries ------------------------------------------------------------------------

  function makeId() {
    const bytes = new Uint8Array(16);
    const c = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
    if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function blankDraft(kind) {
    const d = { kind: kind, text: "" };
    for (const f of STRING_FIELDS) d[f] = "";
    d.collocations = [];
    return d;
  }

  /**
   * A sentence saved from the selection panel: the original and its translation. `sourceLanguage` is what the
   * text clearly shows ("" when it shows none); the extension has no source-language setting.
   */
  function forSentence(text, translation, sourceLanguage, targetLanguage) {
    const d = blankDraft("sentence");
    d.text = str(text).trim();
    d.translation = str(translation).trim();
    d.sourceLanguage = str(sourceLanguage);
    d.targetLanguage = str(targetLanguage);
    return d;
  }

  /** A word saved from a study card (card.term, reading, pos, ... as the extension's cards have them). */
  function forStudyCard(card, deck, targetLanguage) {
    const c = isObject(card) ? card : {};
    const d = blankDraft("word");
    d.text = str(c.term).trim();
    d.reading = str(c.reading);
    d.partOfSpeech = str(c.pos);
    d.register = str(c.register);
    d.meaning = str(c.meaning);
    d.nuance = str(c.nuance);
    d.memoryAid = str(c.memoryAid);
    d.collocations = Array.isArray(c.collocations) ? c.collocations.filter((s) => typeof s === "string") : [];
    const ex = isObject(c.example) ? c.example : {};
    d.exampleSource = str(ex.source);
    d.exampleTarget = str(ex.target);
    d.sourceLanguage = str(isObject(deck) ? deck.sourceLang : "");
    d.targetLanguage = str(targetLanguage);
    return d;
  }

  /**
   * Checks and trims a draft that came in a message. Null when it cannot be stored (no kind, no text). Only the
   * entry's own fields are kept: an address or a page title sent along is dropped.
   */
  function sanitizeDraft(raw) {
    if (!isObject(raw) || !KINDS.includes(raw.kind) || typeof raw.text !== "string") return null;
    const text = clip(raw.text.trim(), MAX_TEXT);
    if (!text) return null;
    const d = blankDraft(raw.kind);
    d.text = text;
    for (const f of STRING_FIELDS) d[f] = clip(str(raw[f]), MAX_FIELD);
    if (Array.isArray(raw.collocations)) {
      d.collocations = raw.collocations
        .filter((s) => typeof s === "string")
        .slice(0, MAX_COLLOCATIONS)
        .map((s) => clip(s, MAX_COLLOCATION));
    }
    return d;
  }

  /** A stored entry: a draft plus its id and the time it was added (an ISO string). */
  function makeEntry(draft, id, addedAt) {
    const e = { id: id || makeId(), kind: draft.kind, text: draft.text };
    for (const f of STRING_FIELDS) e[f] = str(draft[f]);
    e.collocations = Array.isArray(draft.collocations) ? draft.collocations.slice() : [];
    e.addedAt = addedAt || new Date().toISOString();
    return e;
  }

  // ---- the stored format ---------------------------------------------------------------------

  // A stored entry, or null when its shape is wrong (wrong kind, a field of the wrong type, no id or time).
  function readEntry(raw) {
    if (!isObject(raw)) return null;
    if (typeof raw.id !== "string" || raw.id.trim() === "") return null;
    if (!KINDS.includes(raw.kind) || typeof raw.text !== "string") return null;
    if (typeof raw.addedAt !== "string" || !Number.isFinite(Date.parse(raw.addedAt))) return null;
    const e = { id: raw.id, kind: raw.kind, text: raw.text };
    for (const f of STRING_FIELDS) {
      const v = raw[f];
      if (v !== undefined && v !== null && typeof v !== "string") return null;
      e[f] = v || "";
    }
    const col = raw.collocations;
    if (col === undefined || col === null) e.collocations = [];
    else if (Array.isArray(col) && col.every((s) => s === null || typeof s === "string")) e.collocations = col.filter((s) => s !== null);
    else return null;
    e.addedAt = new Date(Date.parse(raw.addedAt)).toISOString();
    return e;
  }

  /**
   * Reads what was stored under the "vocabulary" key: { status, schemaVersion, entries (newest first), dropped }.
   *   ok          the expected structure of this version (or nothing stored yet);
   *   readOnly    written by a newer version: read as far as it can be, never written back;
   *   unreadable  not the expected structure: the caller must not write, whatever the user does.
   * For the current version every entry must be readable, or the whole value is "unreadable" (writing it back
   * would silently lose entries). Blank entries and duplicates (same id or same item) are left out, as the desktop does.
   */
  function parseStore(raw) {
    const unreadable = { status: "unreadable", schemaVersion: 0, entries: [], dropped: 0 };
    if (raw === undefined || raw === null) return { status: "ok", schemaVersion: SCHEMA_VERSION, entries: [], dropped: 0 };
    if (!isObject(raw)) return unreadable;
    const version = raw.schemaVersion;
    if (!Number.isInteger(version) || version < 1) return unreadable;
    if (!Array.isArray(raw.entries)) return unreadable;
    const newer = version > SCHEMA_VERSION;

    const read = [];
    for (const item of raw.entries) {
      const e = readEntry(item);
      if (e) read.push(e);
      else if (!newer) return unreadable;
    }
    read.sort((a, b) => Date.parse(b.addedAt) - Date.parse(a.addedAt)); // stable: equal times keep their order

    const ids = new Set();
    const keys = new Set();
    const entries = [];
    let dropped = raw.entries.length - read.length;
    for (const e of read) {
      const key = keyOf(e);
      if (isBlank(e.text) || ids.has(e.id) || keys.has(key)) {
        dropped++;
        continue;
      }
      ids.add(e.id);
      keys.add(key);
      entries.push(e);
    }
    return { status: newer ? "readOnly" : "ok", schemaVersion: version, entries: entries, dropped: dropped };
  }

  /** The value to store for these entries. */
  function makeStore(entries) {
    return { schemaVersion: SCHEMA_VERSION, entries: entries.map((e) => ({ ...e, collocations: (e.collocations || []).slice() })) };
  }

  // ---- changes (new arrays, the input is never changed) ---------------------------------------

  /** "ok" below the warning line, "near" from 4500 entries, "full" at 5000. */
  function capacity(count) {
    return count >= MAX_ENTRIES ? "full" : count >= WARN_AT ? "near" : "ok";
  }

  /**
   * The star: removes the saved entries that are the same item as `draft`, or adds it (newest first).
   * action: "removed", "added", or "full" (adding at the limit; nothing changes).
   */
  function toggle(entries, draft, id, addedAt) {
    const key = foldedKey(draft.kind, draft.text, draft.targetLanguage);
    const rest = entries.filter((e) => keyOf(e) !== key);
    if (rest.length !== entries.length) return { entries: rest, action: "removed" };
    if (entries.length >= MAX_ENTRIES) return { entries: entries.slice(), action: "full" };
    return { entries: [makeEntry(draft, id, addedAt), ...entries], action: "added" };
  }

  /** Adds an entry; the same item already there is kept as it is ("exists"). result: "added", "exists", "full". */
  function add(entries, draft, id, addedAt) {
    const key = foldedKey(draft.kind, draft.text, draft.targetLanguage);
    if (entries.some((e) => keyOf(e) === key)) return { entries: entries.slice(), result: "exists" };
    if (entries.length >= MAX_ENTRIES) return { entries: entries.slice(), result: "full" };
    return { entries: [makeEntry(draft, id, addedAt), ...entries], result: "added" };
  }

  /** Removes the entries with these ids. removed is how many went. */
  function removeIds(entries, ids) {
    const set = new Set(Array.isArray(ids) ? ids.filter((i) => typeof i === "string") : []);
    const rest = entries.filter((e) => !set.has(e.id));
    return { entries: rest, removed: entries.length - rest.length };
  }

  function clear() {
    return [];
  }

  // ---- details -------------------------------------------------------------------------------

  const clean = (s) => str(s).trim();
  const firstNonEmpty = (a, b) => (clean(a) ? clean(a) : clean(b));

  /** What the details area shows for one entry: only the fields that have text, trimmed. */
  function details(entry) {
    const isWord = entry.kind === "word";
    return {
      text: normalizeText(entry.text),
      reading: clean(entry.reading),
      grammar: [clean(entry.partOfSpeech), clean(entry.register)].filter(Boolean).join(" · "),
      meaning: isWord ? firstNonEmpty(entry.meaning, entry.translation) : firstNonEmpty(entry.translation, entry.meaning),
      nuance: clean(entry.nuance),
      memoryAid: clean(entry.memoryAid),
      collocations: (Array.isArray(entry.collocations) ? entry.collocations : []).map(clean).filter(Boolean).join("; "),
      exampleSource: clean(entry.exampleSource),
      exampleTarget: clean(entry.exampleTarget),
      sourceLanguage: clean(entry.sourceLanguage),
      targetLanguage: clean(entry.targetLanguage)
    };
  }

  // ---- Anki export ---------------------------------------------------------------------------
  // Anki 2.1.54 and later text file: header lines, then one tab-separated row per entry with five double-quoted
  // fields (Front, Back, Tags, Deck, GUID). UTF-8 without a byte order mark, "\n" line ends.

  const ANKI_HEADER = [
    "#separator:Tab",
    "#html:true",
    "#columns:Front\tBack\tTags\tDeck\tGUID",
    "#tags column:3",
    "#deck column:4",
    "#guid column:5"
  ];

  /** HTML text of a field: & < > escaped, CR removed, LF as <br>, TAB as a space. */
  function ankiHtml(text) {
    if (text === null || text === undefined || text === "") return "";
    let out = "";
    for (const ch of String(text)) {
      if (ch === "&") out += "&amp;";
      else if (ch === "<") out += "&lt;";
      else if (ch === ">") out += "&gt;";
      else if (ch === "\r") continue;
      else if (ch === "\n") out += "<br>";
      else if (ch === "\t") out += " ";
      else out += ch;
    }
    return out;
  }

  function ankiQuote(field) {
    return '"' + field.split('"').join('""') + '"';
  }

  /** Lowercase, spaces to hyphens, only [a-z0-9_-] kept. */
  function tagPart(value) {
    let out = "";
    for (const ch of str(value).trim().toLowerCase()) {
      const c = ch === " " ? "-" : ch;
      if (/^[a-z0-9_-]$/.test(c)) out += c;
    }
    return out;
  }

  const BCP47 = /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{1,8})*$/;

  /** The language part of the tag: a BCP-47 tag keeps only its primary subtag (ja-JP -> ja, zh-Hant -> zh). */
  function languageTag(value) {
    const v = str(value).trim();
    if (BCP47.test(v)) return v.split(/[-_]/)[0].toLowerCase();
    return tagPart(v);
  }

  function ankiTags(e) {
    const tags = ["bili-index-translate", e.kind === "word" ? "word" : "sentence"];
    const lang = languageTag(e.sourceLanguage);
    if (lang.length > 0) tags.push("lang-" + lang);
    return tags.join(" ");
  }

  function ankiSentenceFields(e) {
    return [ankiHtml(e.text), ankiHtml(e.translation)];
  }

  function ankiWordFields(e) {
    const lines = [];
    const addIfAny = (html) => {
      if (html.length > 0) lines.push(html);
    };
    const joined = (list) => list.filter((s) => !isBlank(s)).map(ankiHtml).join(" · ");
    addIfAny(ankiHtml(e.reading));
    addIfAny(joined([e.partOfSpeech, e.register]));
    addIfAny(ankiHtml(e.meaning));
    addIfAny(ankiHtml(e.nuance));
    const example = [e.exampleSource, e.exampleTarget].filter((s) => !isBlank(s)).map(ankiHtml);
    if (example.length > 0) lines.push("<i>" + example.join("<br>") + "</i>");
    addIfAny(ankiHtml(e.memoryAid));
    addIfAny(joined(Array.isArray(e.collocations) ? e.collocations : []));
    return [ankiHtml(e.text), lines.join("<br>")];
  }

  /** The Anki text file for these entries, in the order given. */
  function ankiText(entries) {
    let out = "";
    for (const line of ANKI_HEADER) out += line + "\n";
    for (const e of entries) {
      const [front, back] = e.kind === "word" ? ankiWordFields(e) : ankiSentenceFields(e);
      out +=
        [ankiQuote(front), ankiQuote(back), ankiQuote(ankiTags(e)), ankiQuote(DECK_NAME), ankiQuote(GUID_PREFIX + e.id)].join("\t") + "\n";
    }
    return out;
  }

  const api = {
    SCHEMA_VERSION,
    MAX_ENTRIES,
    WARN_AT,
    STORAGE_KEY,
    BACKUP_PREFIX,
    DECK_NAME,
    GUID_PREFIX,
    KINDS,
    normalizeText,
    identityKey,
    foldedKey,
    keyOf,
    sameItem,
    matches,
    filter,
    makeId,
    forSentence,
    forStudyCard,
    sanitizeDraft,
    makeEntry,
    parseStore,
    makeStore,
    capacity,
    toggle,
    add,
    removeIds,
    clear,
    details,
    ankiText,
    ankiHtml,
    languageTag,
    tagPart
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BiliVocab = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
