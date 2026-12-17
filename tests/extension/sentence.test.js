"use strict";

// content/sentence.js: the sentence around a selected word (sentenceAround), where the evidence phrases are in it,
// how it is cut into runs for display, and the sentence of a selection on a page (contextOfRange, here on a small
// stand-in for the DOM: text nodes, elements and a range with comparePoint).
const test = require("node:test");
const assert = require("node:assert/strict");

require("../../bili-index-translate/content/sentence.js");
const S = globalThis.BiliContent.sentence.create();

const around = (text, word, locale = "en", from = 0) => {
  const start = text.indexOf(word, from);
  return S.sentenceAround(text, start, start + word.length, locale);
};

test("sentenceAround: 英文, 返回修剪后的句子和相对句子的下标", () => {
  const text = "She unlocked the door with her key. Press the Enter key. Then she left.";
  const first = around(text, "key");
  assert.deepEqual(first, { text: "She unlocked the door with her key.", start: 31, end: 34 });
  const second = around(text, "key", "en", text.indexOf("Enter"));
  assert.deepEqual(second, { text: "Press the Enter key.", start: 16, end: 19 });
  assert.equal(second.text.slice(second.start, second.end), "key");
  assert.equal(first.text.slice(first.start, first.end), "key");
});

test("sentenceAround: 句子前后的空白去掉, 下标跟着调整", () => {
  const text = "First one.   \n  Second sentence has a key here.  \n Third.";
  const got = around(text, "key");
  assert.equal(got.text, "Second sentence has a key here.");
  assert.equal(got.text.slice(got.start, got.end), "key");
});

test("sentenceAround: 中文和日文的句号", () => {
  const zh = "他很高兴。她用钥匙开了门。然后离开了。";
  const a = around(zh, "钥匙", "zh-CN");
  assert.deepEqual(a, { text: "她用钥匙开了门。", start: 2, end: 4 });
  const ja = "今日は晴れです。彼は鍵を開けた。次の文です。";
  const b = around(ja, "鍵", "ja");
  assert.equal(b.text, "彼は鍵を開けた。");
  assert.equal(b.text.slice(b.start, b.end), "鍵");
});

test("sentenceAround: Mr. 这类缩写不当作句子的结尾", () => {
  const text = "I gave the key to Mr. Smith yesterday. He left.";
  const got = around(text, "key");
  assert.equal(got.text, "I gave the key to Mr. Smith yesterday.");
  const dr = "Dr. Jones kept the key safe. Next.";
  assert.equal(around(dr, "key").text, "Dr. Jones kept the key safe.");
  const abbr = "Use e.g. a key or a card. Done.";
  assert.equal(around(abbr, "key").text, "Use e.g. a key or a card.");
  const mr = "Then Mr. Smith found the key. Done.";
  assert.equal(around(mr, "key").text, "Then Mr. Smith found the key.");
});

test("sentenceAround: 选区跨句, 选区空白, 选区超过 40 字符, 下标不合法时没有", () => {
  const text = "She unlocked the door. Press the Enter key. Then she left.";
  const start = text.indexOf("door");
  assert.equal(S.sentenceAround(text, start, text.indexOf("Enter") + 5, "en"), null, "across two sentences");
  assert.equal(S.sentenceAround("A b   c d e f.", 3, 5, "en"), null, "blank selection");
  const long = "This sentence is here. Another words " + "w".repeat(45) + " end of this one. Last.";
  const ls = long.indexOf("words");
  assert.equal(S.sentenceAround(long, ls, ls + 45, "en"), null, "selection over 40 characters");
  assert.equal(S.sentenceAround(text, -1, 3, "en"), null);
  assert.equal(S.sentenceAround(text, 5, 5, "en"), null);
  assert.equal(S.sentenceAround(text, 5, 999, "en"), null);
  assert.equal(S.sentenceAround(null, 0, 1, "en"), null);
  assert.equal(S.sentenceAround(text, 1.5, 4, "en"), null);
});

test("sentenceAround: 句子超过 400 字符没有, 正好 400 字符可以", () => {
  // "key " + filler + "." gives a sentence of exactly `total` characters.
  const make = (total) => "key " + "a".repeat(total - 5) + ".";
  assert.equal(make(400).length, 400);
  assert.equal(S.sentenceAround(make(400) + " Next one.", 0, 3, "en").end, 3);
  assert.equal(S.sentenceAround(make(401) + " Next one.", 0, 3, "en"), null);
});

test("sentenceAround: 句子就是选区本身时没有", () => {
  assert.equal(S.sentenceAround("Key.", 0, 4, "en"), null);
  assert.equal(S.sentenceAround("  Hello world  ", 2, 13, "en"), null);
  assert.equal(S.sentenceAround("One. Two words here.", 5, 20, "en"), null);
  assert.notEqual(S.sentenceAround("One. Two words here.", 5, 8, "en"), null);
});

test("sentenceAround: 没有 Intl.Segmenter 时没有; 不认识的语言标签退回默认语言", () => {
  const text = "She unlocked the door with her key. Next.";
  const real = Intl.Segmenter;
  try {
    Intl.Segmenter = undefined;
    assert.equal(S.sentenceAround(text, 31, 34, "en"), null);
  } finally {
    Intl.Segmenter = real;
  }
  assert.equal(S.sentenceAround(text, 31, 34, "not_a_locale").text, "She unlocked the door with her key.");
  assert.equal(S.sentenceAround(text, 31, 34, "").text, "She unlocked the door with her key.");
  assert.equal(S.sentenceAround(text, 31, 34, undefined).text, "She unlocked the door with her key.");
});

test("evidenceSpans: 不分大小写, 找不到的丢掉, 最多 3 条, 每条不超过 80, 按位置排序", () => {
  const sentence = "She unlocked the door with her Key and walked in.";
  const spans = S.evidenceSpans(sentence, 31, 34, ["Unlocked the door", "walked IN", "not here", "", "  ", 5, "x".repeat(81)]);
  assert.deepEqual(
    spans.map((sp) => sentence.slice(sp.start, sp.end)),
    ["unlocked the door", "walked in"]
  );
  const many = S.evidenceSpans("a b c d e", 0, 1, ["b", "c", "d", "e"]);
  assert.equal(many.length, 3);
  assert.deepEqual(S.evidenceSpans(sentence, 0, 1, "unlocked"), []);
  assert.deepEqual(S.evidenceSpans(null, 0, 1, ["a"]), []);
});

test("evidenceSpans: 不与选中词重叠的位置优先, 只在选中词上的线索也保留, 重复的线索只算一条", () => {
  const sentence = "key to the key box";
  assert.deepEqual(S.evidenceSpans(sentence, 0, 3, ["key"]), [{ start: 11, end: 14 }]);
  assert.deepEqual(S.evidenceSpans("the key", 4, 7, ["key"]), [{ start: 4, end: 7 }]);
  assert.deepEqual(S.evidenceSpans("a door b", 0, 1, ["door", "DOOR", " door "]).length, 1);
});

test("segmentsOf: 选中词和线索切成片段, 两者重叠时片段带两个标记", () => {
  const sentence = "She used her key to open the door.";
  const start = 13;
  const end = 16;
  const spans = S.evidenceSpans(sentence, start, end, ["open the door", "her key"]);
  const runs = S.segmentsOf(sentence, start, end, spans);
  assert.equal(runs.map((r) => sentence.slice(r.start, r.end)).join(""), sentence);
  assert.deepEqual(
    runs.filter((r) => r.word).map((r) => sentence.slice(r.start, r.end)),
    ["key"]
  );
  assert.equal(runs.filter((r) => r.mark).map((r) => sentence.slice(r.start, r.end)).join("|"), "her |key|open the door");
  const keyRun = runs.find((r) => r.word);
  assert.equal(keyRun.mark, true, "the word is inside the phrase 'her key'");
  const plain = S.segmentsOf("abc", 0, 1, []);
  assert.deepEqual(plain, [{ start: 0, end: 1, word: true, mark: false }, { start: 1, end: 3, word: false, mark: false }]);
});

// ---- a small stand-in for the DOM -----------------------------------------------------------------------------

class N {
  constructor(type) {
    this.nodeType = type;
    this.childNodes = [];
    this.parentNode = null;
  }
  append(...kids) {
    for (const k of kids) {
      k.parentNode = this;
      this.childNodes.push(k);
    }
    return this;
  }
}
const text = (data) => Object.assign(new N(3), { data });
const el = (tag, attrs, ...kids) => {
  const e = new N(1);
  e.tagName = tag.toUpperCase();
  e.attrs = attrs || {};
  // Editing is inherited by everything inside an editing host.
  Object.defineProperty(e, "isContentEditable", {
    get: () => !!(e.attrs.contenteditable !== undefined || (e.parentNode && e.parentNode.isContentEditable))
  });
  e.hasAttribute = (name) => name in e.attrs;
  e.closest = (sel) => {
    const name = /\[([\w-]+)\]/.exec(sel)[1];
    for (let cur = e; cur && cur.nodeType === 1; cur = cur.parentNode) if (cur.hasAttribute(name)) return cur;
    return null;
  };
  e.contains = (node) => {
    for (let cur = node; cur; cur = cur.parentNode) if (cur === e) return true;
    return false;
  };
  e.ownerDocument = { documentElement: null, body: null, defaultView: null };
  return e.append(...kids);
};

function textsIn(root) {
  const out = [];
  (function walk(n) {
    for (const c of n.childNodes) (c.nodeType === 3 ? out.push(c) : walk(c));
  })(root);
  return out;
}

// A range over text nodes: startContainer/endContainer are text nodes (or elements, with a child index), and
// comparePoint(node, 0) says where a text node lies relative to the range.
function rangeOf(root, startNode, startOffset, endNode, endOffset) {
  const order = textsIn(root);
  const rank = (container, offset) => {
    if (container.nodeType === 3) return order.indexOf(container) + offset / 1e6;
    const child = container.childNodes[offset];
    const first = child ? (child.nodeType === 3 ? child : textsIn(child)[0]) : null;
    return first ? order.indexOf(first) - 0.5 : order.length;
  };
  const s = rank(startNode, startOffset);
  const e = rank(endNode, endOffset);
  return {
    startContainer: startNode,
    startOffset,
    endContainer: endNode,
    endOffset,
    comparePoint(node) {
      const r = order.indexOf(node);
      if (r < s) return -1;
      if (r > e) return 1;
      return 0;
    }
  };
}

function select(root, node, word, nth = 0) {
  let from = -1;
  for (let i = 0; i <= nth; i++) from = node.data.indexOf(word, from + 1);
  return rangeOf(root, node, from, node, from + word.length);
}

test("contextOfRange: 段落里的选区得到它所在的那一句", () => {
  const t = text("She unlocked the door with her key. Press the Enter key. Then she left.");
  const p = el("p", {}, t);
  const root = el("div", {}, p);
  const first = S.contextOfRange(select(root, t, "key", 0), "key", "en");
  assert.deepEqual(first, { text: "She unlocked the door with her key.", start: 31, end: 34 });
  const second = S.contextOfRange(select(root, t, "key", 1), "key", "en");
  assert.deepEqual(second, { text: "Press the Enter key.", start: 16, end: 19 });
});

test("contextOfRange: 块里有加粗等行内元素时下标按整块的文本算", () => {
  const a = text("Intro. She used ");
  const b = text("key");
  const c = text(" to open it. Next.");
  const p = el("p", {}, a, el("b", {}, b), c);
  const got = S.contextOfRange(rangeOf(p, b, 0, b, 3), "key", "en");
  assert.deepEqual(got, { text: "She used key to open it.", start: 9, end: 12 });
});

test("contextOfRange: 注入的双语节点不算进块文本, 选区起点在注入节点里时没有", () => {
  const a = text("She unlocked the door with her key. Then she left.");
  const imm = el("span", { "data-bit-imm": "" }, text("译文：她用钥匙开了门。 Another key here."));
  const p = el("p", {}, a, imm);
  const got = S.contextOfRange(select(p, a, "key"), "key", "en");
  assert.equal(got.text, "She unlocked the door with her key.");
  const inside = imm.childNodes[0];
  assert.equal(S.contextOfRange(rangeOf(p, inside, 0, inside, 2), "译文", "en"), null);
});

test("contextOfRange: 空白会合并成一个空格, 下标跟着变", () => {
  const t = text("Intro one.\n      She   unlocked\n   the key now. Next.");
  const p = el("p", {}, t);
  const got = S.contextOfRange(select(p, t, "key"), "key", "en");
  assert.equal(got.text, "She unlocked the key now.");
  assert.equal(got.text.slice(got.start, got.end), "key");
});

test("selectionText: 普通选区采用渲染后的文本，保留段落换行并排除隐藏节点", () => {
  const visible = "The first watch begins.\nThe second keeps time.\n\nThe third returns.";
  const selection = { toString: () => "  " + visible + "  " };
  const fragment = {
    querySelectorAll: () => [],
    textContent: "The first watch begins.HIDDENThe second keeps time.The third returns."
  };
  assert.equal(S.selectionText(selection, { cloneContents: () => fragment }), visible);
});

test("selectionText: 混合原文和附加双语译文时仍只读原文，不修改页面", () => {
  let removed = false;
  const fragment = {
    querySelectorAll: (selector) => {
      assert.equal(selector, "[data-bit-imm]");
      return [{ remove: () => { removed = true; } }];
    },
    get textContent() { return removed ? "The first watch begins." : "The first watch begins. GENERATED TRANSLATION"; }
  };
  const selection = { toString: () => "The first watch begins.\nGENERATED TRANSLATION" };
  assert.equal(S.selectionText(selection, { cloneContents: () => fragment }), "The first watch begins.");
  assert.equal(removed, true);
});

test("contextOfRange: 原生选区压缩连续空白后仍按正确的原始区间取句子", () => {
  const t = text("Before. She charged   the battery, then left. After.");
  const p = el("p", {}, t);
  const got = S.contextOfRange(select(p, t, "charged   the battery"), "charged the battery", "en");
  assert.deepEqual(got, { text: "She charged the battery, then left.", start: 4, end: 23 });
  assert.equal(got.text.slice(got.start, got.end), "charged the battery");
});

test("contextOfRange: 选区文字和块文本对不上、跨块、可编辑区域和代码里都没有", () => {
  const t = text("She unlocked the door with her key. Next.");
  const p = el("p", {}, t);
  assert.equal(S.contextOfRange(select(p, t, "key"), "lock", "en"), null, "text differs");
  assert.equal(S.contextOfRange(select(p, t, "key"), "", "en"), null);
  assert.equal(S.contextOfRange(null, "key", "en"), null);

  const other = text("elsewhere");
  const root = el("div", {}, p, el("p", {}, other));
  const across = rangeOf(root, t, 4, other, 3);
  assert.equal(S.contextOfRange(across, "x", "en"), null, "the range ends in another block");

  const editable = el("div", { contenteditable: "" }, el("p", {}, text("She unlocked the door with her key. Next.")));
  const et = editable.childNodes[0].childNodes[0];
  assert.equal(S.contextOfRange(select(editable, et, "key"), "key", "en"), null, "editable area");

  const code = el("pre", {}, text("She unlocked the door with her key. Next."));
  assert.equal(S.contextOfRange(select(code, code.childNodes[0], "key"), "key", "en"), null, "code");
  const inline = el("p", {}, text("Use "), el("code", {}, text("key. Next")));
  const ct = inline.childNodes[1].childNodes[0];
  assert.equal(S.contextOfRange(select(inline, ct, "key"), "key", "en"), null, "inline code");
});

test("contextOfRange: 选区是整句或整块时没有; 块太大时没有", () => {
  const t = text("Just a key.");
  const p = el("p", {}, t);
  assert.equal(S.contextOfRange(rangeOf(p, t, 0, t, 11), "Just a key.", "en"), null);
  const big = text("a ".repeat(11000) + "the key. Next.");
  const bp = el("p", {}, big);
  assert.equal(S.contextOfRange(select(bp, big, "key"), "key", "en"), null);
});

test("contextOfRange: 起点在元素上 (offset 是子节点序号) 也能算", () => {
  const a = text("Intro. Take ");
  const b = text("key");
  const c = text(" now. Next.");
  const p = el("p", {}, a, el("b", {}, b), c);
  const range = rangeOf(p, p, 1, p, 2);
  assert.deepEqual(S.contextOfRange(range, "key", "en"), { text: "Take key now.", start: 5, end: 8 });
});

test("接线: 模块不写 innerHTML; content.js 只在本句模式的请求里带 context, 句子用文本节点拼", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const ext = path.join(__dirname, "..", "..", "bili-index-translate");
  assert.equal(fs.readFileSync(path.join(ext, "content", "sentence.js"), "utf8").includes("innerHTML"), false);
  const content = fs.readFileSync(path.join(ext, "content.js"), "utf8");
  const box = content.slice(content.indexOf("function buildContextBox"), content.indexOf("// The evidence phrases of a card"));
  assert.ok(box.length > 200 && !box.includes("innerHTML") && box.includes("createTextNode"));
  // The sentence is sent only with a context; the ordinary message has no context key.
  assert.match(content, /ctx\s*\?\s*\{ type: "START_STUDY_STREAM", text: text, modelOverride: modelOverride, context: ctx \}\s*:\s*\{ type: "START_STUDY_STREAM", text: text, modelOverride: modelOverride \}/);
  assert.match(content, /ctx\s*\?\s*\{ type: "BILI_STUDY_CARD", text: text, modelOverride: modelOverride, context: ctx \}\s*:\s*\{ type: "BILI_STUDY_CARD", text: text, modelOverride: modelOverride \}/);
  // Only the button's own handler and a retry or model switch of a sentence card pass a context to openStudyCard.
  const calls = [...content.matchAll(/openStudyCard\(([^)]*)\)/g)].map((m) => m[1].trim()).filter((a) => a.split(",").length >= 4 && !a.includes("keepDraggedPosition"));
  assert.deepEqual(calls.sort(), ["currentSourceText, currentAnchor, false, currentContext", "studyState.sourceText, studyState.anchor, studyDragged, studyState.context", "studyState.sourceText, studyState.anchor, studyDragged, studyState.context"].sort());
});
