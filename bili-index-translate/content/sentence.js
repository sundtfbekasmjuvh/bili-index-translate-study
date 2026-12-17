// content/sentence.js — "meaning in this sentence": finds the sentence a selected word is in, and lays out the
// sentence with the word and the model's evidence phrases marked. Loaded as a content script before content.js.
// It only defines a factory on globalThis.BiliContent.sentence: nothing here touches the page, registers a
// listener or calls a chrome API until content.js calls create(ctx) and uses what it returns. sentenceAround,
// evidenceSpans and segmentsOf are pure functions; contextOfRange reads only the nodes of the range it is given.
(function (root) {
  "use strict";

  const MAX_SELECTION_CHARS = 40;
  const MAX_SENTENCE_CHARS = 400;
  const MAX_BLOCK_CHARS = 20000;
  const MAX_EVIDENCE = 3;
  const MAX_EVIDENCE_CHARS = 80;

  // Abbreviations whose full stop does not end a sentence (the segmenter splits after them).
  const ABBREVIATION_END = /(?:^|[\s("'“‘])(?:mr|mrs|ms|dr|prof|sr|jr|st|mt|vs|cf|e\.g|i\.e)\.\s*$/i;
  // The blocks a sentence is looked for in. A selection in <pre> or <code> is code, not prose: no sentence.
  const BLOCK_TAGS = new Set(["P", "LI", "TD", "TH", "DD", "DT", "BLOCKQUOTE", "FIGCAPTION", "H1", "H2", "H3", "H4", "H5", "H6"]);
  const CODE_TAGS = new Set(["PRE", "CODE", "TEXTAREA", "INPUT", "SELECT"]);
  const SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
  const IMM_ATTR = "data-bit-imm";

  function makeSegmenter(locale) {
    if (typeof Intl === "undefined" || typeof Intl.Segmenter !== "function") return null;
    for (const loc of [locale || undefined, undefined]) {
      try {
        return new Intl.Segmenter(loc, { granularity: "sentence" });
      } catch (_) {}
    }
    return null;
  }

  function sentenceSegments(blockText, locale) {
    const segmenter = makeSegmenter(locale);
    if (!segmenter) return null;
    const out = [];
    for (const part of segmenter.segment(blockText)) {
      const last = out[out.length - 1];
      if (last && ABBREVIATION_END.test(last.text)) last.text += part.segment;
      else out.push({ index: part.index, text: part.segment });
    }
    return out;
  }

  /**
   * The sentence of blockText that holds the selection [start, end): { text, start, end } with the sentence trimmed
   * and start/end relative to it, or null when there is none to offer: no Intl.Segmenter, a blank selection, a
   * selection of more than 40 characters or across two sentences, a sentence of more than 400 characters, or a
   * sentence that is the selection itself.
   */
  function sentenceAround(blockText, start, end, locale) {
    if (typeof blockText !== "string" || !Number.isInteger(start) || !Number.isInteger(end)) return null;
    if (start < 0 || end <= start || end > blockText.length) return null;
    if (blockText.slice(start, end).trim() === "") return null;
    const segments = sentenceSegments(blockText, locale);
    if (!segments) return null;
    const seg = segments.find((s) => s.index <= start && start < s.index + s.text.length);
    if (!seg || end > seg.index + seg.text.length) return null;
    const lead = seg.text.length - seg.text.trimStart().length;
    const text = seg.text.trim();
    const s = Math.max(0, start - seg.index - lead);
    const e = Math.min(text.length, end - seg.index - lead);
    if (e <= s || text.length > MAX_SENTENCE_CHARS || e - s > MAX_SELECTION_CHARS) return null;
    if (s === 0 && e === text.length) return null;
    return { text: text, start: s, end: e };
  }

  function fold(s) {
    const lower = s.toLowerCase();
    return lower.length === s.length ? lower : s;
  }

  function occurrences(sentence, phrase) {
    const hay = fold(sentence);
    const needle = fold(phrase);
    const useFolded = hay.length === sentence.length && needle.length === phrase.length;
    const a = useFolded ? hay : sentence;
    const b = useFolded ? needle : phrase;
    const out = [];
    for (let i = a.indexOf(b); i >= 0; i = a.indexOf(b, i + 1)) out.push(i);
    return out;
  }

  /**
   * Where the evidence phrases are in the sentence (case does not matter): up to 3 { start, end } sorted by start.
   * A phrase that is not there, is empty or longer than 80 characters is dropped. A place that does not overlap the
   * selected word [start, end) is preferred; a phrase found only on the word itself is kept there.
   */
  function evidenceSpans(sentence, start, end, evidence) {
    if (typeof sentence !== "string" || !Array.isArray(evidence)) return [];
    const spans = [];
    for (const raw of evidence) {
      if (spans.length >= MAX_EVIDENCE) break;
      if (typeof raw !== "string") continue;
      const phrase = raw.trim();
      if (!phrase || phrase.length > MAX_EVIDENCE_CHARS) continue;
      const found = occurrences(sentence, phrase);
      if (found.length === 0) continue;
      const apart = found.find((i) => i + phrase.length <= start || i >= end);
      const at = apart !== undefined ? apart : found[0];
      if (spans.some((sp) => sp.start === at && sp.end === at + phrase.length)) continue;
      spans.push({ start: at, end: at + phrase.length });
    }
    return spans.sort((x, y) => x.start - y.start || x.end - y.end);
  }

  /** The sentence cut into runs, each flagged for the selected word and for evidence: [{ start, end, word, mark }]. */
  function segmentsOf(sentence, start, end, spans) {
    const cuts = new Set([0, sentence.length, start, end]);
    for (const sp of spans) {
      cuts.add(sp.start);
      cuts.add(sp.end);
    }
    const points = [...cuts].filter((n) => n >= 0 && n <= sentence.length).sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i];
      const b = points[i + 1];
      out.push({ start: a, end: b, word: a >= start && b <= end, mark: spans.some((sp) => a >= sp.start && b <= sp.end) });
    }
    return out;
  }

  function elementOf(node) {
    return node && node.nodeType === 1 ? node : node && node.parentNode && node.parentNode.nodeType === 1 ? node.parentNode : null;
  }

  function isImm(el) {
    return !!(el && typeof el.closest === "function" && el.closest("[" + IMM_ATTR + "]"));
  }

  // The nearest ancestor that is a block of prose; failing that the nearest one the page lays out as a block; failing
  // that the element itself. null for code or an editable area.
  function blockOf(el) {
    let blockLike = null;
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentNode) {
      if (cur.isContentEditable) return null;
      if (CODE_TAGS.has(cur.tagName)) return null;
      if (BLOCK_TAGS.has(cur.tagName)) return cur;
      if (!blockLike && cur !== el.ownerDocument.documentElement && cur !== el.ownerDocument.body) {
        const view = el.ownerDocument.defaultView;
        let display = "";
        try {
          display = view && view.getComputedStyle ? view.getComputedStyle(cur).display : "";
        } catch (_) {}
        if (display && display !== "inline" && display !== "contents") blockLike = cur;
      }
    }
    return blockLike || el;
  }

  // The text nodes of the block in document order, without the injected bilingual nodes and scripts.
  function textNodesOf(block) {
    const out = [];
    (function walk(node) {
      for (const child of Array.from(node.childNodes || [])) {
        if (child.nodeType === 3) out.push(child);
        else if (child.nodeType === 1 && !SKIPPED_TAGS.has(child.tagName) && !(child.hasAttribute && child.hasAttribute(IMM_ATTR))) walk(child);
      }
    })(block);
    return out;
  }

  // Runs of white space become one space, as the page shows them; map[i] is where original offset i lands.
  function collapse(text) {
    let out = "";
    const map = new Array(text.length + 1);
    let inSpace = false;
    for (let i = 0; i < text.length; i++) {
      map[i] = out.length;
      if (/\s/.test(text[i])) {
        if (!inSpace) out += " ";
        inSpace = true;
      } else {
        out += text[i];
        inSpace = false;
      }
    }
    map[text.length] = out.length;
    return { text: out, map: map };
  }

  // Use the browser's selected, rendered text rather than a detached fragment's textContent:
  // the latter joins paragraphs and <br> lines and may include text from hidden elements.
  // For a mixed source/bilingual selection, keep the existing source-only extraction on a clone.
  function selectionText(selection, range) {
    const visible = selection.toString().trim();
    if (!visible) return "";
    try {
      const fragment = range.cloneContents();
      const injected = fragment.querySelectorAll("[" + IMM_ATTR + "]");
      if (injected.length > 0) {
        injected.forEach((node) => node.remove());
        return (fragment.textContent || "").trim();
      }
    } catch (_) {}
    return visible;
  }

  /**
   * The sentence of an ordinary page's selection: { text, start, end } as sentenceAround, or null. `selected` is the
   * selection's text as the panel reads it (without the injected nodes, trimmed); the offsets found here must spell
   * it, or nothing is offered. Inputs, text areas, editable areas and code are not read.
   */
  function contextOfRange(range, selected, locale) {
    try {
      if (!range || !selected) return null;
      const startEl = elementOf(range.startContainer);
      if (!startEl || isImm(startEl)) return null;
      const block = blockOf(startEl);
      if (!block || !block.contains(range.endContainer)) return null;
      const nodes = textNodesOf(block);
      let blockText = "";
      let start = -1;
      let end = -1;
      for (const node of nodes) {
        const len = node.data.length;
        if (start < 0) {
          if (node === range.startContainer) start = blockText.length + range.startOffset;
          else if (range.comparePoint(node, 0) >= 0) start = blockText.length;
        }
        if (start >= 0 && end < 0) {
          if (node === range.endContainer) end = blockText.length + range.endOffset;
          else if (range.comparePoint(node, 0) > 0) end = blockText.length;
        }
        blockText += node.data;
        if (blockText.length > MAX_BLOCK_CHARS) return null;
      }
      if (start < 0 || end < 0) {
        if (start < 0) return null;
        end = blockText.length;
      }
      const raw = blockText.slice(start, end);
      const trimmed = raw.trim();
      // CSS can collapse runs of spaces within the selected phrase. Compare only after
      // that normalization, but use the original DOM offsets when mapping into the sentence.
      if (collapse(trimmed).text !== collapse(selected).text) return null;
      start += raw.length - raw.trimStart().length;
      end = start + trimmed.length;
      const flat = collapse(blockText);
      return sentenceAround(flat.text, flat.map[start], flat.map[end], locale);
    } catch (_) {
      return null;
    }
  }

  function create() {
    return { sentenceAround, evidenceSpans, segmentsOf, selectionText, contextOfRange };
  }

  (root.BiliContent = root.BiliContent || {}).sentence = { create };
})(typeof globalThis !== "undefined" ? globalThis : this);
