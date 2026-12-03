// glossary.js - the glossary's parser and whole-word matcher as pure functions. Loaded by the background worker
// (importScripts), the options page (<script>) and the Node tests (require).
//
// The desktop app has the same rules (BiliIndexTranslate.Core/Translation/GlossaryEngine.cs); both sides run the
// cases of tests/shared/glossary-cases.json, so they hit the same terms for the same text. Change one, change both.
//
// Rules in short:
//  - One rule per line: "source => target" (also ->, →, a tab, =); a lone term is locked unchanged; # and // start comments.
//  - A "*" at the start / end of the source means: no word boundary check on that side. The "*" is removed before
//    matching, de-duplication, display and the prompt.
//  - A "word character" is a Unicode letter, digit or combining mark, or "_", except characters of scripts that are
//    not written with spaces (Han, kana, Hangul, Thai, Lao, Khmer, Myanmar): those match as fragments.
//  - A side is checked only when the source's end character on that side is a word character and has no "*": the
//    neighbouring character in the text must not be a word character (the text's start / end counts as a boundary).
//  - A source ending in a letter, with its right side checked, also accepts 's, ’s, es or s before the boundary.
//  - Longer sources are handled first (equal length: file order); a source is a hit if at least one occurrence does
//    not overlap an occurrence already taken by a longer source.
(function (root) {
  "use strict";

  const MAX_HITS = 24;

  // Code point ranges [first, last], sorted, of scripts that are not split by spaces. Same table as GlossaryEngine.cs.
  const SPACELESS_RANGES = [
    [0x0e00, 0x0e7f], // Thai
    [0x0e80, 0x0eff], // Lao
    [0x1000, 0x109f], // Myanmar
    [0x1100, 0x11ff], // Hangul Jamo
    [0x1780, 0x17ff], // Khmer
    [0x19e0, 0x19ff], // Khmer Symbols
    [0x3005, 0x3007], // 々 〆 〇
    [0x3021, 0x3029], // Hangzhou numerals
    [0x3038, 0x303c], // 〸 〹 〺 〻 〼
    [0x3041, 0x309f], // Hiragana
    [0x30a0, 0x30ff], // Katakana
    [0x3130, 0x318f], // Hangul Compatibility Jamo
    [0x31f0, 0x31ff], // Katakana Phonetic Extensions
    [0x3400, 0x4dbf], // CJK Extension A
    [0x4e00, 0x9fff], // CJK Unified Ideographs
    [0xa960, 0xa97f], // Hangul Jamo Extended-A
    [0xa9e0, 0xa9ff], // Myanmar Extended-B
    [0xaa60, 0xaa7f], // Myanmar Extended-A
    [0xac00, 0xd7af], // Hangul Syllables
    [0xd7b0, 0xd7ff], // Hangul Jamo Extended-B
    [0xf900, 0xfaff], // CJK Compatibility Ideographs
    [0xff66, 0xff9f], // Halfwidth Katakana
    [0xffa0, 0xffdc], // Halfwidth Hangul
    [0x1b000, 0x1b16f], // Kana Supplement, Kana Extended-A, Small Kana Extension
    [0x20000, 0x2ee5f], // CJK Extensions B to F, I
    [0x2f800, 0x2fa1f], // CJK Compatibility Ideographs Supplement
    [0x30000, 0x323af] // CJK Extensions G, H
  ];

  const WORD_CHAR = /^[\p{L}\p{N}\p{M}_]$/u;
  const LETTER = /^\p{L}$/u;
  // Tried in this order, before the plain end of the source.
  const SUFFIXES = ["'s", "’s", "es", "s"];

  function isSpaceless(cp) {
    let lo = 0;
    let hi = SPACELESS_RANGES.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const r = SPACELESS_RANGES[mid];
      if (cp < r[0]) hi = mid - 1;
      else if (cp > r[1]) lo = mid + 1;
      else return true;
    }
    return false;
  }

  function isWordCodePoint(cp) {
    if (cp < 0 || isSpaceless(cp)) return false;
    return WORD_CHAR.test(String.fromCodePoint(cp));
  }

  function isLetterCodePoint(cp) {
    return isWordCodePoint(cp) && LETTER.test(String.fromCodePoint(cp));
  }

  // The code point that starts at index i (a lone surrogate counts as itself).
  function codePointAtIndex(text, i) {
    return text.codePointAt(i);
  }

  // The code point that ends just before index i, or -1 at the start of the text.
  function codePointBeforeIndex(text, i) {
    if (i <= 0) return -1;
    const lo = text.charCodeAt(i - 1);
    if (lo >= 0xdc00 && lo <= 0xdfff && i >= 2) {
      const hi = text.charCodeAt(i - 2);
      if (hi >= 0xd800 && hi <= 0xdbff) return text.codePointAt(i - 2);
    }
    return lo;
  }

  function wordBefore(text, i) {
    return isWordCodePoint(codePointBeforeIndex(text, i));
  }

  function wordAt(text, i) {
    return i < text.length && isWordCodePoint(codePointAtIndex(text, i));
  }

  function firstCodePoint(s) {
    return s.codePointAt(0);
  }

  function lastCodePoint(s) {
    return codePointBeforeIndex(s, s.length);
  }

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // Parsed glossary cache in RAM (rebuilt only when the text changes).
  let cachedRaw = null;
  let cachedEntries = [];

  function resetGlossaryCache() {
    cachedRaw = null;
    cachedEntries = [];
  }

  // Entries: { source, target, lower, wildLeft, wildRight }; source and lower have no "*" at the ends.
  function parseGlossary(rawText) {
    const raw = String(rawText || "");
    if (raw === cachedRaw) return cachedEntries;

    const entries = [];
    const seen = new Set();

    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || line.startsWith("//")) continue;

      let src = "";
      let tgt = "";
      const arrowMatch = /^(.*?)\s*(?:=>|->|→|\t|=)\s*(.+)$/.exec(line);
      if (arrowMatch) {
        src = arrowMatch[1].trim();
        tgt = arrowMatch[2].trim();
      } else {
        src = line;
        tgt = line;
      }

      const wildLeft = src.startsWith("*");
      const wildRight = src.endsWith("*");
      src = src.replace(/^\*+/, "").replace(/\*+$/, "").trim();
      if (!arrowMatch) tgt = src;

      if (!src || !tgt) continue;
      const key = src.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ source: src, target: tgt, lower: key, wildLeft, wildRight });
    }

    // Longest source first; Array.prototype.sort is stable, so equal lengths keep the file order.
    entries.sort((a, b) => b.source.length - a.source.length);

    cachedRaw = raw;
    cachedEntries = entries;
    return entries;
  }

  // The matching regex of an entry is built once and kept on it.
  function finderOf(entry) {
    if (!entry.finder) {
      Object.defineProperty(entry, "finder", { value: new RegExp(escapeRegExp(entry.source), "giu"), enumerable: false });
    }
    return entry.finder;
  }

  // All places [start, end) where the entry matches in text, boundary rules and suffixes applied.
  function occurrences(entry, text) {
    const source = entry.source;
    const checkLeft = !entry.wildLeft && isWordCodePoint(firstCodePoint(source));
    const checkRight = !entry.wildRight && isWordCodePoint(lastCodePoint(source));
    const pluralOk = checkRight && isLetterCodePoint(lastCodePoint(source));
    const re = finderOf(entry);
    const found = [];
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const start = m.index;
      let end = start + m[0].length;
      // Next try starts one code point after this start, so overlapping places are seen too.
      re.lastIndex = start + (text.codePointAt(start) > 0xffff ? 2 : 1);
      if (checkLeft && wordBefore(text, start)) continue;
      if (checkRight) {
        let ok = false;
        if (pluralOk) {
          for (const suffix of SUFFIXES) {
            const tail = text.slice(end, end + suffix.length);
            if (tail.length === suffix.length && tail.toLowerCase() === suffix && !wordAt(text, end + suffix.length)) {
              end += suffix.length;
              ok = true;
              break;
            }
          }
        }
        if (!ok) {
          if (wordAt(text, end)) continue;
        }
      }
      found.push([start, end]);
    }
    re.lastIndex = 0;
    return found;
  }

  function overlaps(taken, start, end) {
    for (const t of taken) {
      if (start < t[1] && t[0] < end) return true;
    }
    return false;
  }

  function matchGlossaryHits(glossaryTextOrEntries, sourceText, maxHits = MAX_HITS) {
    const entries = Array.isArray(glossaryTextOrEntries)
      ? glossaryTextOrEntries
      : parseGlossary(glossaryTextOrEntries);
    if (!entries || entries.length === 0) return [];

    const text = String(sourceText || "");
    if (!text) return [];

    const hits = [];
    const taken = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const free = occurrences(e, text).filter((o) => !overlaps(taken, o[0], o[1]));
      if (free.length === 0) continue;
      for (const o of free) taken.push(o);
      hits.push({ source: e.source, target: e.target });
      if (hits.length >= maxHits) break;
    }
    return hits;
  }

  function glossarySignature(hits) {
    if (!hits || hits.length === 0) return "";
    return hits.map((h) => h.source + "->" + h.target).join(";");
  }

  const api = { parseGlossary, matchGlossaryHits, glossarySignature, resetGlossaryCache, isWordCodePoint, MAX_HITS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BiliGlossary = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
