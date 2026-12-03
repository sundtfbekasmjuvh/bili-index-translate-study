// bg/cards.js - tolerant and streaming Study Card JSON parser.
// Part of the background service worker (split out of background.js). Loaded by importScripts in the
// worker and by require in Node (unit tests); the code is moved, not changed.
(function (root) {
"use strict";
const isNode = typeof module !== "undefined" && module.exports;
const { stripThink } = isNode ? require("./prompts.js") : root.BiliBg.prompts;
const SPEECH = isNode ? require("../speech.js") : root.BiliSpeech;

// ---- Tolerant & Streaming Study Card JSON Parser ----------------------------------------

// Used when the model gave no language: the setting when it is explicit, else what the text shows, else en-US.
function inferSourceLang(text, sourceSetting) {
  return SPEECH.guessLanguage(text, sourceSetting);
}

function isLikelyObjectBoundary(s, afterCommaIdx) {
  let k = afterCommaIdx;
  while (k < s.length && /\s/.test(s[k])) k++;
  if (k >= s.length || s[k] === "}") return true;
  const rest = s.slice(k, k + 48);
  return /^["\u201c'][A-Za-z0-9_]+["\u201d']\s*:/.test(rest);
}

function isLikelyArrayBoundary(s, afterCommaIdx) {
  let k = afterCommaIdx;
  while (k < s.length && /\s/.test(s[k])) k++;
  if (k >= s.length || s[k] === "]") return true;
  return s[k] === '"' || s[k] === "\u201c" || s[k] === "'" || s[k] === "{";
}

function repairStudyJson(raw) {
  let s = stripThink(raw);
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start >= 0 && end > start) {
    s = s.slice(start, end + 1);
  }

  s = s.replace(/(:\s*)\/([^/\r\n]+)\/(\s*[,}\]])/g, (_, pre, ipa, post) => {
    return pre + JSON.stringify("/" + ipa + "/") + post;
  });

  s = s.replace(/"([^"\r\n]+)"\s*([（(][^)）\r\n]+[）)])(\s*[,\]}])/g, '"$1 $2"$3');

  const stack = [];
  let out = "";
  let inString = false;
  let stringRole = "value";
  let expectingKey = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];

    if (!inString) {
      if (/\s/.test(ch)) {
        out += ch;
        continue;
      }
      if (ch === "{") {
        stack.push("{");
        expectingKey = true;
        out += ch;
        continue;
      }
      if (ch === "[") {
        stack.push("[");
        expectingKey = false;
        out += ch;
        continue;
      }
      if (ch === "}" || ch === "]") {
        stack.pop();
        expectingKey = false;
        out += ch;
        continue;
      }
      if (ch === ":") {
        expectingKey = false;
        out += ch;
        continue;
      }
      if (ch === ",") {
        const top = stack[stack.length - 1];
        expectingKey = top === "{";
        out += ch;
        continue;
      }
      if (ch === '"' || ch === "\u201c" || ch === "'") {
        inString = true;
        stringRole = expectingKey ? "key" : "value";
        expectingKey = false;
        out += '"';
        if (ch === "\u201c" && stringRole === "value") {
          out += "\u201c";
        }
        continue;
      }
      expectingKey = false;
      out += ch;
      continue;
    }

    if (ch === "\\") {
      if (i + 1 < s.length) {
        const next = s[++i];
        if ('"\\/bfnrtu'.includes(next)) {
          out += "\\" + next;
        } else {
          out += next;
        }
      } else {
        out += "\\\\";
      }
      continue;
    }

    if (ch === "\r") continue;
    if (ch === "\n") {
      out += "\\n";
      continue;
    }
    if (ch === "\t") {
      out += "\\t";
      continue;
    }

    if (ch === '"' || ch === "\u201d" || ch === "'") {
      let k = i + 1;
      while (k < s.length && /\s/.test(s[k])) k++;
      const next = k < s.length ? s[k] : "";

      let closes = false;
      if (stringRole === "key") {
        closes = next === ":";
      } else {
        const top = stack[stack.length - 1];
        if (next === "}" || next === "]" || next === "") {
          closes = true;
        } else if (next === ",") {
          closes = top === "[" ? isLikelyArrayBoundary(s, k + 1) : isLikelyObjectBoundary(s, k + 1);
        }
      }

      if (closes) {
        out += '"';
        inString = false;
      } else {
        out += ch === '"' ? '\\"' : ch;
      }
      continue;
    }

    out += ch;
  }

  if (inString) out += '"';
  out = out.replace(/,(\s*[}\]])/g, "$1");
  return out;
}

function cleanStr(v) {
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
}

// The phrases a card quotes from the sentence it was opened for: at most 3 strings of at most 80 characters, trimmed,
// without empty or repeated ones. Longer ones are dropped, not cut, as a cut phrase is no longer a quote.
function cleanEvidence(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const phrase = item.trim();
    if (!phrase || phrase.length > 80 || out.includes(phrase)) continue;
    out.push(phrase);
    if (out.length >= 3) break;
  }
  return out;
}

function normalizeCardItem(c, sourceText) {
  if (!c || typeof c !== "object") return null;
  const term = cleanStr(c.term || c.word || c.headword);
  const meaning = cleanStr(c.meaning || c.definition || c.translation);
  if (!term && !meaning) return null;

  const collocations = Array.isArray(c.collocations)
    ? c.collocations.map(cleanStr).filter(Boolean).slice(0, 5)
    : cleanStr(c.collocations)
    ? [cleanStr(c.collocations)]
    : [];

  let example = null;
  if (c.example && typeof c.example === "object") {
    const exSrc = cleanStr(c.example.source || c.example.sentence || c.example.original);
    const exTgt = cleanStr(c.example.target || c.example.translation || c.example.meaning);
    if (exSrc || exTgt) example = { source: exSrc, target: exTgt };
  } else if (typeof c.example === "string" && c.example.trim()) {
    example = { source: c.example.trim(), target: "" };
  }

  const surface = cleanStr(c.surface);
  const evidence = cleanEvidence(c.evidence);
  const item = {
    term: term || cleanStr(sourceText).slice(0, 60),
    surface: surface && surface.toLowerCase() !== (term || "").toLowerCase() ? surface : "",
    reading: cleanStr(c.reading || c.phonetic || c.ipa || c.pronunciation),
    pos: cleanStr(c.pos || c.partOfSpeech),
    register: cleanStr(c.register || c.tone || c.style),
    meaning: meaning,
    nuance: cleanStr(c.nuance || c.synonyms || c.usage),
    memoryAid: cleanStr(c.memoryAid || c.etymology || c.mnemonic),
    collocations: collocations,
    example: example
  };
  // Only a card opened for a sentence has one; the others keep their shape.
  if (evidence.length > 0) item.evidence = evidence;
  return item;
}

function normalizeStudyDeck(obj, sourceText, sourceSetting) {
  const fallbackLang = inferSourceLang(sourceText, sourceSetting);
  const rawLang = cleanStr(obj && (obj.sourceLang || obj.lang || obj.language));
  const sourceLang = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/i.test(rawLang) ? rawLang : fallbackLang;
  const rawCards = obj && Array.isArray(obj.cards) ? obj.cards : obj && obj.term ? [obj] : [];

  const seen = new Set();
  const cards = [];
  for (const rawCard of rawCards) {
    const c = normalizeCardItem(rawCard, sourceText);
    if (!c) continue;
    const key = c.term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cards.push(c);
    if (cards.length >= 4) break;
  }
  if (cards.length === 0) return null;

  if (!cards[0].example && obj && obj.example && typeof obj.example === "object") {
    const exSrc = cleanStr(obj.example.source);
    const exTgt = cleanStr(obj.example.target);
    if (exSrc || exTgt) cards[0].example = { source: exSrc, target: exTgt };
  }

  const grammarNote = cleanStr(obj && (obj.grammarNote || obj.grammar || obj.structure));
  const mode =
    obj && obj.mode === "sentence"
      ? "sentence"
      : cards.length > 1 || grammarNote
      ? "sentence"
      : "word";

  return {
    mode: mode,
    sourceLang: sourceLang,
    grammarNote: grammarNote,
    cards: cards
  };
}

function parseStudyCardJson(rawContent, sourceText, sourceSetting) {
  const text = stripThink(rawContent);
  if (!text) return null;

  const stripped = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    const parsed = JSON.parse(stripped);
    const deck = normalizeStudyDeck(parsed, sourceText, sourceSetting);
    if (deck) return deck;
  } catch (_) {}

  try {
    const repaired = repairStudyJson(text);
    const parsed = JSON.parse(repaired);
    const deck = normalizeStudyDeck(parsed, sourceText, sourceSetting);
    if (deck) return deck;
  } catch (_) {}

  const recovered = extractPartialStudyDeck(text, sourceText, sourceSetting);
  if (recovered && recovered.cards.length > 0) {
    return {
      mode: recovered.mode,
      sourceLang: recovered.sourceLang,
      grammarNote: recovered.grammarNote,
      cards: recovered.cards
    };
  }

  const head = String(sourceText || "").trim();
  return {
    mode: head.split(/\s+/).length > 4 ? "sentence" : "word",
    sourceLang: inferSourceLang(head, sourceSetting),
    grammarNote: "",
    cards: [
      {
        term: head.length > 48 ? head.slice(0, 48) + "\u2026" : head,
        surface: "",
        reading: "",
        pos: "",
        register: "",
        meaning: text,
        nuance: "",
        memoryAid: "",
        collocations: [],
        example: null
      }
    ]
  };
}

function extractPartialStudyDeck(partialRaw, sourceText, sourceSetting) {
  const s = stripThink(partialRaw);
  if (!s) return null;

  const fallbackLang = inferSourceLang(sourceText, sourceSetting);
  const langMatch = /"sourceLang"\s*:\s*"([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)"/.exec(s);
  const sourceLang = langMatch ? langMatch[1] : fallbackLang;

  const modeMatch = /"mode"\s*:\s*"(word|sentence)"/.exec(s);
  const grammarMatch = /"grammarNote"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(s);
  const grammarNote = grammarMatch
    ? grammarMatch[1].replace(/\\n/g, "\n").replace(/\\"/g, '"').trim()
    : "";

  const cards = [];
  const seen = new Set();
  const cardsKeyIdx = s.indexOf('"cards"');
  if (cardsKeyIdx >= 0) {
    const arrStart = s.indexOf("[", cardsKeyIdx);
    if (arrStart >= 0) {
      let depth = 0;
      let inStr = false;
      let objStart = -1;
      for (let i = arrStart + 1; i < s.length; i++) {
        const ch = s[i];
        if (inStr) {
          if (ch === "\\") {
            i++;
          } else if (ch === '"') {
            inStr = false;
          }
          continue;
        }
        if (ch === '"') {
          inStr = true;
          continue;
        }
        if (ch === "{") {
          if (depth === 0) objStart = i;
          depth++;
        } else if (ch === "}") {
          depth--;
          if (depth === 0 && objStart >= 0) {
            const rawCard = s.slice(objStart, i + 1);
            objStart = -1;
            try {
              const parsedCard = JSON.parse(repairStudyJson(rawCard));
              const norm = normalizeCardItem(parsedCard, sourceText);
              if (norm) {
                const key = norm.term.toLowerCase();
                if (!seen.has(key)) {
                  seen.add(key);
                  cards.push(norm);
                  if (cards.length >= 4) break;
                }
              }
            } catch (_) {}
          }
        } else if (ch === "]" && depth === 0) {
          break;
        }
      }
    }
  }

  if (!grammarNote && cards.length === 0) return null;

  return {
    mode: modeMatch && modeMatch[1] === "sentence" ? "sentence" : cards.length > 1 || grammarNote ? "sentence" : "word",
    sourceLang: sourceLang,
    grammarNote: grammarNote,
    cards: cards,
    streaming: true
  };
}

const api = {
  extractPartialStudyDeck,
  parseStudyCardJson,
  repairStudyJson,
  inferSourceLang
};
if (isNode) module.exports = api;
else (root.BiliBg = root.BiliBg || {}).cards = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
