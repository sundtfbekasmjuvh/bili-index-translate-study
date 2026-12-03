// vocab.js - the vocabulary book's rules as pure functions: entries, "the same item", search, add / toggle /
// remove / clear (they return new objects and never change their input), the 5000-entry limit, the stored
// format check and the Anki text export. Loaded by the background worker (importScripts), the content script
// (before content.js), the vocabulary page and the Node tests (require).
//
// Schema version 2 adds `contexts` (sentences a word was met in) and `review` (offline review counters) to an entry,
// and lets one word have several senses (separate entries). Version 1 is still read and is written back as version 2.
//
// These are the desktop app's rules (BiliIndexTranslate.Core/Vocabulary: VocabularyEntry, VocabularyStore,
// VocabularyDetails, AnkiExport), ported so that both sides produce the same Anki file for the same entries.
(function (root) {
  "use strict";

  const SCHEMA_VERSION = 2;
  const MAX_ENTRIES = 5000;
  const WARN_AT = 4500;
  const STORAGE_KEY = "vocabulary";
  // Unreadable data kept by "Back up and start over" lives under this prefix plus the time; it is never read back.
  const BACKUP_PREFIX = "vocabularyBackup-";
// The copy of a version 1 book kept when it is first written as version 2: this prefix plus the time.
const UPGRADE_BACKUP_PREFIX = "vocabularyBackup-v1-";

  const DECK_NAME = "Bili Index Translate";
  const GUID_PREFIX = "bit-";
  const KINDS = ["sentence", "word"];

  // Limits for what a page may ask the background to store (a selection is at most 3000 characters).
  const MAX_TEXT = 3000;
  const MAX_FIELD = 4000;
  const MAX_COLLOCATIONS = 20;
  const MAX_COLLOCATION = 200;
  // Limits for a context (the sentence a word was met in) that a page may ask the background to store.
  const MAX_CONTEXT_TEXT = 600;
  const MAX_EVIDENCE = 3;
  const MAX_EVIDENCE_TEXT = 80;
  const MAX_CONTEXTS = 5; // per entry (per sense)
  const MAX_INT32 = 2147483647; // the desktop app stores these as 32-bit integers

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

  // ---- languages and "the same word" -----------------------------------------------------------

  // Names and codes that mean the same language, compared lowercase. The desktop app has the same table
  // (VocabularyLanguages.cs); tests/shared/vocab-languages.json is run against both.
  const LANGUAGE_ALIASES = {
    "zh-hans": ["中文", "简体中文", "汉语", "chinese", "simplified chinese", "zh", "zh-cn", "zh-sg", "zh-hans"],
    "zh-hant": ["繁体中文", "繁體中文", "traditional chinese", "zh-tw", "zh-hk", "zh-mo", "zh-hant"],
    en: ["英语", "英文", "english"],
    ja: ["日语", "日文", "日本語", "japanese"],
    ko: ["韩语", "한국어", "korean"],
    fr: ["法语", "français", "french"],
    de: ["德语", "deutsch", "german"],
    es: ["西班牙语", "español", "spanish"],
    ru: ["俄语", "русский", "russian"],
    pt: ["葡萄牙语", "português", "portuguese"],
    it: ["意大利语", "italiano", "italian"],
    vi: ["越南语", "tiếng việt", "vietnamese"],
    th: ["泰语", "ไทย", "thai"]
  };
  const LANGUAGE_BY_NAME = new Map();
  for (const code of Object.keys(LANGUAGE_ALIASES)) for (const name of LANGUAGE_ALIASES[code]) LANGUAGE_BY_NAME.set(name, code);
  const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/;

  /**
   * What a language value stands for, for comparing only (the stored value is never changed): "" for none, a known
   * name or code as its code (zh-hans / zh-hant for Chinese), another BCP-47 tag as its primary subtag, anything
   * else lowercased with its whitespace collapsed.
   */
  function languageKey(value) {
    const s = normalizeText(value).toLowerCase();
    if (!s) return "";
    const known = LANGUAGE_BY_NAME.get(s) || LANGUAGE_BY_NAME.get(s.replace(/_/g, "-"));
    if (known) return known;
    const tag = s.replace(/_/g, "-");
    if (!LANGUAGE_TAG.test(tag)) return s;
    const parts = tag.split("-");
    if (parts[0] !== "zh") return parts[0];
    const rest = parts.slice(1);
    if (rest.includes("hant")) return "zh-hant";
    if (rest.includes("hans")) return "zh-hans";
    return rest.some((p) => p === "tw" || p === "hk" || p === "mo") ? "zh-hant" : "zh-hans";
  }

  /** The headword key: kind, folded normalized text and the target language's key. */
  function headwordKey(kind, text, targetLanguage) {
    return (kind === "word" ? "W" : "S") + "\u0001" + normalizeText(text).toUpperCase() + "\u0001" + languageKey(targetLanguage);
  }

  /**
   * Whether two source languages can belong to the same word: when either is unknown they can, when both are
   * known they must be the same language. Not transitive, so it is only used to find what a new card matches.
   */
  function sourcesCompatible(a, b) {
    const ka = languageKey(a);
    const kb = languageKey(b);
    return ka === "" || kb === "" || ka === kb;
  }

  /** The saved entries that are the same headword as this card (see sourcesCompatible), newest first. */
  function findHeadword(entries, kind, text, sourceLanguage, targetLanguage) {
    const key = headwordKey(kind, text, targetLanguage);
    const found = entries.filter((e) => headwordKey(e.kind, e.text, e.targetLanguage) === key && sourcesCompatible(e.sourceLanguage, sourceLanguage));
    // Array.prototype.sort is stable, so entries with the same time keep their order.
    return found.sort((a, b) => Date.parse(b.addedAt) - Date.parse(a.addedAt));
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

  const emptyReview = () => ({ right: 0, wrong: 0, lastAt: "" });

  /**
   * Checks a context (the sentence a word was met in) that came in a message: { text, start, end, evidence }. Null
   * when it cannot be stored: a text that is blank or over 600 characters, start and end that are not integers with
   * 0 <= start < end <= text.length, more than 3 evidence phrases or a phrase over 80 characters.
   */
  function sanitizeContext(raw) {
    if (!isObject(raw) || typeof raw.text !== "string" || raw.text.trim() === "" || raw.text.length > MAX_CONTEXT_TEXT) return null;
    const { start, end } = raw;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > raw.text.length) return null;
    let evidence = [];
    if (raw.evidence !== undefined && raw.evidence !== null) {
      if (!Array.isArray(raw.evidence) || raw.evidence.length > MAX_EVIDENCE) return null;
      if (!raw.evidence.every((s) => typeof s === "string" && s.length <= MAX_EVIDENCE_TEXT)) return null;
      evidence = raw.evidence.map((s) => s.trim()).filter(Boolean);
    }
    return { text: raw.text, start: start, end: end, evidence: evidence };
  }

  /** A stored context: a checked one plus the time it was added (an ISO string). */
  function makeContext(context, addedAt) {
    return { text: context.text, start: context.start, end: context.end, evidence: context.evidence.slice(), addedAt: addedAt || new Date().toISOString() };
  }

  /** A stored entry: a draft plus its id and the time it was added (an ISO string). */
  function makeEntry(draft, id, addedAt) {
    const e = { id: id || makeId(), kind: draft.kind, text: draft.text };
    for (const f of STRING_FIELDS) e[f] = str(draft[f]);
    e.collocations = Array.isArray(draft.collocations) ? draft.collocations.slice() : [];
    e.addedAt = addedAt || new Date().toISOString();
    e.contexts = [];
    e.review = emptyReview();
    return e;
  }

  // ---- the stored format ---------------------------------------------------------------------

  // A stored context, or null when its shape is wrong. Only the types are checked: text that is too long or an
  // index outside the text is data we keep (the page just does not highlight it).
  function readContext(raw) {
    if (!isObject(raw) || typeof raw.text !== "string") return null;
    if (!Number.isInteger(raw.start) || !Number.isInteger(raw.end) || Math.abs(raw.start) > MAX_INT32 || Math.abs(raw.end) > MAX_INT32) return null;
    if (typeof raw.addedAt !== "string" || !Number.isFinite(Date.parse(raw.addedAt))) return null;
    const ev = raw.evidence;
    let evidence = [];
    if (ev !== undefined && ev !== null) {
      if (!Array.isArray(ev) || !ev.every((s) => s === null || typeof s === "string")) return null;
      evidence = ev.filter((s) => s !== null);
    }
    return { text: raw.text, start: raw.start, end: raw.end, evidence: evidence, addedAt: new Date(Date.parse(raw.addedAt)).toISOString() };
  }

  const isCount = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_INT32;

  // A stored review, or null when its shape is wrong: counts are integers from 0 on, lastAt is a time or "".
  function readReview(raw) {
    if (!isObject(raw) || !isCount(raw.right) || !isCount(raw.wrong)) return null;
    const at = raw.lastAt;
    if (at === undefined || at === null || at === "") return { right: raw.right, wrong: raw.wrong, lastAt: "" };
    if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) return null;
    return { right: raw.right, wrong: raw.wrong, lastAt: new Date(Date.parse(at)).toISOString() };
  }

  // A stored entry, or null when its shape is wrong (wrong kind, a field of the wrong type, no id or time).
  // withV2: the entry comes from a version 2 (or newer) book, so contexts and review are read; a version 1 entry
  // gets them empty.
  function readEntry(raw, withV2) {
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
    e.contexts = [];
    e.review = emptyReview();
    if (withV2) {
      if (raw.contexts !== undefined && raw.contexts !== null) {
        if (!Array.isArray(raw.contexts)) return null;
        for (const c of raw.contexts) {
          const ctx = readContext(c);
          if (!ctx) return null;
          e.contexts.push(ctx);
        }
      }
      if (raw.review !== undefined && raw.review !== null) {
        const review = readReview(raw.review);
        if (!review) return null;
        e.review = review;
      }
    }
    return e;
  }

  /**
   * Reads what was stored under the "vocabulary" key: { status, schemaVersion, entries (newest first), dropped }.
   *   ok          the expected structure of this version (or nothing stored yet);
   *   readOnly    written by a newer version: read as far as it can be, never written back;
   *   unreadable  not the expected structure: the caller must not write, whatever the user does.
   * For the current version every entry must be readable, or the whole value is "unreadable" (writing it back
   * would silently lose entries). Blank entries and duplicates are left out, as the desktop does: in a version 1
   * book a duplicate is the same id or the same item; from version 2 on a word is only a duplicate by id (one word
   * can have several senses), a sentence is also a duplicate when it is the same item.
   */
  function parseStore(raw) {
    const unreadable = { status: "unreadable", schemaVersion: 0, entries: [], dropped: 0 };
    if (raw === undefined || raw === null) return { status: "ok", schemaVersion: SCHEMA_VERSION, entries: [], dropped: 0 };
    if (!isObject(raw)) return unreadable;
    const version = raw.schemaVersion;
    if (!Number.isInteger(version) || version < 1) return unreadable;
    if (!Array.isArray(raw.entries)) return unreadable;
    const newer = version > SCHEMA_VERSION;

    const withV2 = version >= 2;
    const read = [];
    for (const item of raw.entries) {
      const e = readEntry(item, withV2);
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
      const byKey = !withV2 || e.kind === "sentence";
      if (isBlank(e.text) || ids.has(e.id) || (byKey && keys.has(key))) {
        dropped++;
        continue;
      }
      ids.add(e.id);
      if (byKey) keys.add(key);
      entries.push(e);
    }
    return { status: newer ? "readOnly" : "ok", schemaVersion: version, entries: entries, dropped: dropped };
  }

  /** The value to store for these entries. */
  function makeStore(entries) {
    return {
      schemaVersion: SCHEMA_VERSION,
      entries: entries.map((e) => ({
        ...e,
        collocations: (e.collocations || []).slice(),
        contexts: (e.contexts || []).map((c) => ({ ...c, evidence: (c.evidence || []).slice() })),
        review: { ...(e.review || emptyReview()) }
      }))
    };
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
    if (draft.kind === "word") {
      // Until the star has its menu: a saved word (any of its senses) is removed, otherwise the word is added.
      const same = new Set(findHeadword(entries, draft.kind, draft.text, draft.sourceLanguage, draft.targetLanguage));
      if (same.size > 0) return { entries: entries.filter((e) => !same.has(e)), action: "removed" };
      if (entries.length >= MAX_ENTRIES) return { entries: entries.slice(), action: "full" };
      return { entries: [makeEntry(draft, id, addedAt), ...entries], action: "added" };
    }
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

  const sameSentence = (a, b) => normalizeText(a).toUpperCase() === normalizeText(b).toUpperCase();
  const sameMeaning = (a, b) => normalizeText(a).toUpperCase() === normalizeText(b).toUpperCase();

  function withContext(draft, context, id, addedAt) {
    const entry = makeEntry(draft, id, addedAt);
    if (context) entry.contexts = [makeContext(context, entry.addedAt)];
    return entry;
  }

  /**
   * Saves a word the first time: nothing is added when a compatible entry (findHeadword) is already there.
   * `context` is a checked context (sanitizeContext) or null. result: "added" (with id), "exists" (with the ids of
   * the entries that are there), "full", or "invalid" (a context that does not pass sanitizeContext).
   */
  function addWord(entries, draft, context, id, addedAt) {
    const checked = context ? sanitizeContext(context) : null;
    if (context && !checked) return { entries: entries.slice(), result: "invalid" };
    const same = findHeadword(entries, draft.kind, draft.text, draft.sourceLanguage, draft.targetLanguage);
    if (same.length > 0) return { entries: entries.slice(), result: "exists", ids: same.map((e) => e.id) };
    if (entries.length >= MAX_ENTRIES) return { entries: entries.slice(), result: "full" };
    const entry = withContext(draft, checked, id, addedAt);
    return { entries: [entry, ...entries], result: "added", id: entry.id };
  }

  /**
   * Saves another sense of a word the reader chose to save separately. A sense whose meaning is the same (after
   * normalizing) as one already saved for the word is "exists" (with its id). Otherwise as addWord.
   */
  function addSense(entries, draft, context, id, addedAt) {
    const checked = context ? sanitizeContext(context) : null;
    if (context && !checked) return { entries: entries.slice(), result: "invalid" };
    const same = findHeadword(entries, draft.kind, draft.text, draft.sourceLanguage, draft.targetLanguage).filter((e) => sameMeaning(e.meaning, draft.meaning));
    if (same.length > 0) return { entries: entries.slice(), result: "exists", ids: same.map((e) => e.id) };
    if (entries.length >= MAX_ENTRIES) return { entries: entries.slice(), result: "full" };
    const entry = withContext(draft, checked, id, addedAt);
    return { entries: [entry, ...entries], result: "added", id: entry.id };
  }

  /**
   * Adds a sentence to a saved word's sense. result: "added", "exists" (that sentence is already saved there),
   * "full" (5 sentences already) or "missing" (no word with this id).
   */
  function addContext(entries, id, context, addedAt) {
    const index = entries.findIndex((e) => e.id === id && e.kind === "word");
    if (index < 0) return { entries: entries.slice(), result: "missing" };
    const checked = sanitizeContext(context);
    if (!checked) return { entries: entries.slice(), result: "invalid" };
    const entry = entries[index];
    const have = entry.contexts || [];
    if (have.some((c) => sameSentence(c.text, checked.text))) return { entries: entries.slice(), result: "exists" };
    if (have.length >= MAX_CONTEXTS) return { entries: entries.slice(), result: "full" };
    const next = entries.slice();
    next[index] = { ...entry, contexts: [...have, makeContext(checked, addedAt)] };
    return { entries: next, result: "added" };
  }

  /** Counts one review answer on an entry and remembers when. result: "recorded" or "missing". */
  function recordReview(entries, id, correct, at) {
    const index = entries.findIndex((e) => e.id === id);
    if (index < 0) return { entries: entries.slice(), result: "missing" };
    const entry = entries[index];
    const review = entry.review || emptyReview();
    const time = Number.isFinite(Date.parse(at)) ? new Date(Date.parse(at)).toISOString() : new Date().toISOString();
    const next = entries.slice();
    next[index] = {
      ...entry,
      review: {
        right: Math.min(MAX_INT32, review.right + (correct ? 1 : 0)),
        wrong: Math.min(MAX_INT32, review.wrong + (correct ? 0 : 1)),
        lastAt: time
      }
    };
    return { entries: next, result: "recorded" };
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
    UPGRADE_BACKUP_PREFIX,
    MAX_CONTEXTS,
    DECK_NAME,
    GUID_PREFIX,
    KINDS,
    normalizeText,
    identityKey,
    foldedKey,
    keyOf,
    sameItem,
    languageKey,
    headwordKey,
    sourcesCompatible,
    findHeadword,
    matches,
    filter,
    makeId,
    forSentence,
    forStudyCard,
    sanitizeDraft,
    sanitizeContext,
    makeContext,
    makeEntry,
    parseStore,
    makeStore,
    capacity,
    toggle,
    add,
    addWord,
    addSense,
    addContext,
    recordReview,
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
