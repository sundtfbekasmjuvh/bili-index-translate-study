// speech.js — choosing a speech voice and guessing the language of a text for reading it aloud.
// Loaded as a content script before content.js (window.BiliSpeech) and by the Node tests (require).
// The rules are the desktop app's (VoiceMatcher and SpeechLanguage): a voice of another language is
// never used, because it would read the text as garbage; the caller tells the reader instead.
(function (root) {
  "use strict";

  const FALLBACK = "en-US";

  // A few very common function words, and letters only one language uses, per Latin-script language.
  const LATIN_PROFILES = [
    ["en-US", ["the", "and", "of", "to", "is", "in", "that", "it", "for", "with", "are", "this", "you", "was", "not"], ""],
    ["es-ES", ["el", "la", "los", "las", "de", "que", "y", "en", "un", "una", "es", "por", "con", "para", "se", "no"], "ñ¿¡"],
    ["fr-FR", ["le", "la", "les", "des", "du", "et", "est", "un", "une", "que", "pour", "dans", "pas", "je", "nous", "vous"], "çœèêàù"],
    ["de-DE", ["der", "die", "das", "und", "ist", "nicht", "ein", "eine", "zu", "mit", "den", "von", "ich", "auf", "sie"], "ßäöü"],
    ["it-IT", ["il", "lo", "gli", "di", "che", "e", "è", "un", "una", "per", "con", "non", "sono", "della", "questo"], ""],
    ["pt-PT", ["o", "os", "as", "de", "que", "e", "em", "um", "uma", "para", "com", "não", "do", "da", "no", "na"], "ãõ"]
  ];

  /** The primary subtag of a BCP-47 tag in lower case: "ja-JP" → "ja". */
  function primary(tag) {
    return String(tag || "").trim().split(/[-_]/)[0].toLowerCase();
  }

  /**
   * The voice to read `langTag` with: an exact language match, else one with the same primary subtag
   * (es-MX for es-ES), preferring the browser's default voice among the matches. Null when no voice
   * speaks the language, never a voice of another language.
   */
  function pickVoice(voices, langTag) {
    const wanted = String(langTag || "").trim().toLowerCase();
    if (!wanted || !voices || !voices.length) return null;
    const list = Array.from(voices).filter((v) => v && v.lang);
    const best = (match) => {
      const found = list.filter(match);
      return found.find((v) => v.default) || found[0] || null;
    };
    const norm = (v) => String(v.lang).replace(/_/g, "-").toLowerCase();
    const p = primary(wanted);
    return best((v) => norm(v) === wanted) || best((v) => primary(norm(v)) === p);
  }

  /**
   * The browser's voices, waiting for them when the list is still empty: Chrome loads them in the
   * background and fills the list later, announcing it with "voiceschanged". Resolves with whatever
   * the list holds after `timeoutMs` (possibly nothing: then no voice is installed).
   */
  function waitForVoices(synth, timeoutMs) {
    const read = () => {
      try {
        return synth && typeof synth.getVoices === "function" ? synth.getVoices() || [] : [];
      } catch (_) {
        return [];
      }
    };
    const now = read();
    if (now.length || !synth || typeof synth.addEventListener !== "function") return Promise.resolve(now);
    return new Promise((resolve) => {
      let done = false;
      let timer = null;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          synth.removeEventListener("voiceschanged", onChange);
        } catch (_) {}
        resolve(read());
      };
      const onChange = () => {
        if (read().length) finish();
      };
      synth.addEventListener("voiceschanged", onChange);
      timer = setTimeout(finish, Math.max(0, Number(timeoutMs) || 0));
    });
  }

  /**
   * The language the text itself shows, or null when it shows none clearly (no letters, or Latin text
   * whose common words tie or are missing). Kana always means Japanese; Han without kana means Chinese.
   */
  function detectLanguage(text) {
    const s = String(text || "");
    if (!s.trim()) return null;
    const n = { kana: 0, hangul: 0, han: 0, cyrillic: 0, greek: 0, arabic: 0, hebrew: 0, thai: 0, devanagari: 0, latin: 0 };
    for (const ch of s) {
      if (!/\p{L}/u.test(ch)) continue;
      const v = ch.codePointAt(0);
      if ((v >= 0x3040 && v <= 0x30ff) || (v >= 0x31f0 && v <= 0x31ff) || (v >= 0xff66 && v <= 0xff9f)) n.kana++;
      else if ((v >= 0x1100 && v <= 0x11ff) || (v >= 0x3130 && v <= 0x318f) || (v >= 0xac00 && v <= 0xd7af)) n.hangul++;
      else if (
        (v >= 0x2e80 && v <= 0x2fdf) || (v >= 0x3400 && v <= 0x4dbf) || (v >= 0x4e00 && v <= 0x9fff) ||
        (v >= 0xf900 && v <= 0xfaff) || (v >= 0x20000 && v <= 0x2fa1f) || (v >= 0x30000 && v <= 0x3134f)
      ) n.han++;
      else if (v >= 0x0400 && v <= 0x052f) n.cyrillic++;
      else if ((v >= 0x0370 && v <= 0x03ff) || (v >= 0x1f00 && v <= 0x1fff)) n.greek++;
      else if ((v >= 0x0600 && v <= 0x06ff) || (v >= 0x0750 && v <= 0x077f)) n.arabic++;
      else if (v >= 0x0590 && v <= 0x05ff) n.hebrew++;
      else if (v >= 0x0e00 && v <= 0x0e7f) n.thai++;
      else if (v >= 0x0900 && v <= 0x097f) n.devanagari++;
      else if (v <= 0x024f || (v >= 0x1e00 && v <= 0x1eff)) n.latin++;
    }
    if (n.kana > 0) return "ja-JP";
    const best = Math.max(n.hangul, n.han, n.cyrillic, n.greek, n.arabic, n.hebrew, n.thai, n.devanagari, n.latin);
    if (best === 0) return null;
    if (n.hangul === best) return "ko-KR";
    if (n.han === best) return "zh-CN";
    if (n.cyrillic === best) return "ru-RU";
    if (n.greek === best) return "el-GR";
    if (n.arabic === best) return "ar-SA";
    if (n.hebrew === best) return "he-IL";
    if (n.thai === best) return "th-TH";
    if (n.devanagari === best) return "hi-IN";
    return guessLatin(s);
  }

  function guessLatin(text) {
    const lower = text.toLowerCase();
    const words = new Map();
    for (const w of lower.split(/[^\p{L}]+/u)) if (w) words.set(w, (words.get(w) || 0) + 1);
    let bestTag = null;
    let bestScore = 0;
    let tie = false;
    for (const [tag, list, chars] of LATIN_PROFILES) {
      let score = 0;
      for (const w of list) score += words.get(w) || 0;
      for (const c of lower) if (chars.includes(c)) score += 2;
      if (score > bestScore) {
        bestScore = score;
        bestTag = tag;
        tie = false;
      } else if (score === bestScore && score > 0) {
        tie = true;
      }
    }
    return tie || bestScore === 0 ? null : bestTag;
  }

  // The "Source language" setting, as the desktop app's SourceLanguages: the two-letter code that is stored
  // (DeepL's source_lang only takes those), the English name prompts use and the Chinese name of the options page.
  const AUTO = "auto";
  const SOURCE_LANGUAGES = [
    { code: "en", en: "English", zh: "英语" },
    { code: "ja", en: "Japanese", zh: "日语" },
    { code: "ko", en: "Korean", zh: "韩语" },
    { code: "zh", en: "Chinese", zh: "中文" },
    { code: "es", en: "Spanish", zh: "西班牙语" },
    { code: "fr", en: "French", zh: "法语" },
    { code: "de", en: "German", zh: "德语" },
    { code: "it", en: "Italian", zh: "意大利语" },
    { code: "pt", en: "Portuguese", zh: "葡萄牙语" },
    { code: "ru", en: "Russian", zh: "俄语" }
  ];

  // Setting value → the BCP-47 tag a voice is looked up with (the desktop app's SpeechLanguage.Explicit).
  const EXPLICIT_TAGS = {
    en: "en-US", "en-us": "en-US", "en-gb": "en-GB",
    ja: "ja-JP", jp: "ja-JP", "ja-jp": "ja-JP",
    zh: "zh-CN", "zh-cn": "zh-CN", "zh-hans": "zh-CN",
    "zh-hant": "zh-TW", "zh-tw": "zh-TW", "zh-hk": "zh-HK",
    ko: "ko-KR", "ko-kr": "ko-KR",
    es: "es-ES", fr: "fr-FR", de: "de-DE", it: "it-IT",
    pt: "pt-PT", "pt-br": "pt-BR", ru: "ru-RU", el: "el-GR",
    ar: "ar-SA", he: "he-IL", th: "th-TH", hi: "hi-IN",
    nl: "nl-NL", pl: "pl-PL", tr: "tr-TR", sv: "sv-SE", uk: "uk-UA"
  };

  /** True for "auto", an empty value or anything that is not a string. */
  function isAutoSource(value) {
    const v = typeof value === "string" ? value.trim().toLowerCase() : "";
    return v === "" || v === AUTO;
  }

  /** The listed language with exactly this code (case-sensitive: "JA" is a value outside the list), or null. */
  function findSourceLanguage(code) {
    return SOURCE_LANGUAGES.find((l) => l.code === code) || null;
  }

  /** The label of a choice: Chinese and English names in the Chinese interface, the English name otherwise. */
  function sourceLabel(entry, uiLang) {
    return /^zh/i.test(String(uiLang || "")) ? entry.zh + " \u00b7 " + entry.en : entry.en;
  }

  /** How prompts name the source language: the English name of a listed code, otherwise the value as it is. */
  function promptName(value) {
    const v = String(value == null ? "" : value).trim();
    const hit = SOURCE_LANGUAGES.find((l) => l.code === v.toLowerCase());
    return hit ? hit.en : v;
  }

  /** How Chinese prompts name the source language: the Chinese name of a listed code, otherwise the value as it is. */
  function promptNameZh(value) {
    const v = String(value == null ? "" : value).trim();
    const hit = SOURCE_LANGUAGES.find((l) => l.code === v.toLowerCase());
    return hit ? hit.zh : v;
  }

  /** The tag to read with for an explicit setting, or null for "auto" and for a value with no known voice language. */
  function speechTag(value) {
    if (isAutoSource(value)) return null;
    const key = String(value).trim().replace(/_/g, "-").toLowerCase();
    return Object.prototype.hasOwnProperty.call(EXPLICIT_TAGS, key) ? EXPLICIT_TAGS[key] : null;
  }

  /** The language to read the text with: an explicit setting first, else what the text shows, else en-US. */
  function guessLanguage(text, setting) {
    return speechTag(setting) || detectLanguage(text) || FALLBACK;
  }

  /** The name of the language of `tag` in the interface language, e.g. "日语" or "Japanese"; the tag when unknown. */
  function languageName(tag, uiLang) {
    const code = primary(tag);
    if (!code) return String(tag || "");
    try {
      const name = new Intl.DisplayNames([uiLang || "en"], { type: "language" }).of(code);
      if (name && name.toLowerCase() !== code) return name;
    } catch (_) {}
    return String(tag);
  }

  const api = {
    FALLBACK, AUTO, SOURCE_LANGUAGES, primary, pickVoice, waitForVoices, detectLanguage, guessLanguage, languageName,
    isAutoSource, findSourceLanguage, sourceLabel, promptName, promptNameZh, speechTag
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BiliSpeech = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
