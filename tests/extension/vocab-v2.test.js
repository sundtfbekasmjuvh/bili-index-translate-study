"use strict";

// 生词本第 2 版 (数据层): 读第 1、2 版, 更高版本只读; 同一个词的判定 (语言别名、词头相容); addWord / addSense /
// addContext / recordReview; 5000 上限; Anki GUID 不变. 两端共用的样例在 tests/shared 里.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const V = require("../../bili-index-translate/vocab.js");

const shared = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "shared", name), "utf8"));
const AT = "2026-12-01T00:00:00.000Z";
const word = (text, over = {}) => ({ ...V.forStudyCard({ term: text, meaning: "m-" + text }, { sourceLang: "en" }, "zh-Hans"), ...over });
const ctx = (text = "She unlocked the door with her key.", start = 29, end = 32, evidence = ["unlocked the door"]) => ({ text, start, end, evidence });
const rawV1 = (over = {}) => ({ id: "a1", kind: "word", text: "key", meaning: "钥匙", targetLanguage: "中文", addedAt: "2026-01-01T00:00:00Z", ...over });
const rawV2 = (over = {}) => ({ ...rawV1(), contexts: [], review: { right: 0, wrong: 0, lastAt: "" }, ...over });

// ---- 共用样例 ---------------------------------------------------------------------------------

test("语言别名: 共用样例 tests/shared/vocab-languages.json", () => {
  const { cases } = shared("vocab-languages.json");
  assert.ok(cases.length >= 50);
  for (const c of cases) assert.equal(V.languageKey(c.input), c.key, JSON.stringify(c.input));
  assert.equal(V.languageKey(undefined), "");
  assert.equal(V.languageKey(null), "");
});

test("词头相容和 addSense: 共用样例 tests/shared/vocab-identity-cases.json", () => {
  const cases = shared("vocab-identity-cases.json");
  const entry = (c, i) => V.makeEntry({ ...V.forStudyCard({ term: c.text }, { sourceLang: c.sourceLanguage }, c.targetLanguage), kind: c.kind, meaning: c.meaning || "" }, "e" + i, AT);
  for (const c of cases.compatible) {
    const found = V.findHeadword([entry(c.a, 1)], c.b.kind, c.b.text, c.b.sourceLanguage, c.b.targetLanguage);
    assert.equal(found.length === 1, c.compatible, c.name);
    // 相容判定对调两张卡结果一样 (这个样例里没有三方关系)
    const back = V.findHeadword([entry(c.b, 1)], c.a.kind, c.a.text, c.a.sourceLanguage, c.a.targetLanguage);
    assert.equal(back.length === 1, c.compatible, c.name + " (swapped)");
  }
  for (const c of cases.addSense) {
    const draft = { ...V.forStudyCard({ term: c.draft.text, meaning: c.draft.meaning }, { sourceLang: c.draft.sourceLanguage }, c.draft.targetLanguage) };
    const out = V.addSense(c.existing.map(entry), draft, null, "new", AT);
    assert.equal(out.result, c.result, c.name);
    assert.equal(out.entries.length, c.existing.length + (c.result === "added" ? 1 : 0), c.name);
  }
});

// ---- 读第 1、2 版, 更高版本只读 -----------------------------------------------------------------

test("读第 1 版: 内存里补上空的 contexts 和 review; 写回是第 2 版", () => {
  const p = V.parseStore({ schemaVersion: 1, entries: [rawV1()] });
  assert.equal(p.status, "ok");
  assert.equal(p.schemaVersion, 1);
  assert.deepEqual(p.entries[0].contexts, []);
  assert.deepEqual(p.entries[0].review, { right: 0, wrong: 0, lastAt: "" });
  const store = V.makeStore(p.entries);
  assert.equal(store.schemaVersion, 2);
  assert.deepEqual(V.parseStore(JSON.parse(JSON.stringify(store))).entries, p.entries);
});

test("读第 2 版: contexts 和 review 原样读回 (下标越界、超过 5 条的数据也原样保留)", () => {
  const contexts = [
    { text: "Press the Enter key.", start: 15, end: 18, evidence: ["Press"], addedAt: "2026-02-01T00:00:00+00:00" },
    { text: "short", start: 40, end: 99, evidence: [], addedAt: "2026-02-02T00:00:00Z" },
    ...Array.from({ length: 5 }, (_, i) => ({ text: "s" + i, start: 0, end: 1, evidence: [], addedAt: "2026-02-03T00:00:00Z" }))
  ];
  const p = V.parseStore({ schemaVersion: 2, entries: [rawV2({ contexts, review: { right: 3, wrong: 1, lastAt: "2026-03-01T00:00:00Z" } })] });
  assert.equal(p.status, "ok");
  assert.equal(p.entries[0].contexts.length, 7);
  assert.equal(p.entries[0].contexts[0].addedAt, "2026-02-01T00:00:00.000Z");
  assert.deepEqual(p.entries[0].contexts[1], { ...contexts[1], addedAt: "2026-02-02T00:00:00.000Z" });
  assert.deepEqual(p.entries[0].review, { right: 3, wrong: 1, lastAt: "2026-03-01T00:00:00.000Z" });
  // 缺 contexts / review 的第 2 版条目补空
  const q = V.parseStore({ schemaVersion: 2, entries: [rawV1()] });
  assert.equal(q.status, "ok");
  assert.deepEqual(q.entries[0].contexts, []);
});

test("第 2 版同版本里任何一条结构不对, 整体读不懂 (不是只读)", () => {
  const badContexts = [
    "x",
    {},
    [null],
    [{ text: 5, start: 0, end: 1, evidence: [], addedAt: "2026-01-01T00:00:00Z" }],
    [{ text: "a", start: "0", end: 1, evidence: [], addedAt: "2026-01-01T00:00:00Z" }],
    [{ text: "a", start: 0.5, end: 1, evidence: [], addedAt: "2026-01-01T00:00:00Z" }],
    [{ text: "a", start: 0, end: 1, evidence: "a", addedAt: "2026-01-01T00:00:00Z" }],
    [{ text: "a", start: 0, end: 1, evidence: [3], addedAt: "2026-01-01T00:00:00Z" }],
    [{ text: "a", start: 0, end: 1, evidence: [], addedAt: "never" }],
    [{ text: "a", start: 0, end: 1, evidence: [] }]
  ];
  for (const contexts of badContexts) {
    assert.equal(V.parseStore({ schemaVersion: 2, entries: [rawV2({ contexts })] }).status, "unreadable", JSON.stringify(contexts));
  }
  const badReviews = ["x", [], {}, { right: -1, wrong: 0, lastAt: "" }, { right: 1.5, wrong: 0, lastAt: "" }, { right: 0, wrong: "1", lastAt: "" }, { right: 0, wrong: 0, lastAt: "never" }, { right: 0, wrong: 0, lastAt: 5 }, { right: 3e9, wrong: 0, lastAt: "" }];
  for (const review of badReviews) {
    assert.equal(V.parseStore({ schemaVersion: 2, entries: [rawV2({ review })] }).status, "unreadable", JSON.stringify(review));
  }
  assert.equal(V.parseStore({ schemaVersion: 2, entries: [rawV2(), rawV2({ id: "b", contexts: "x" })] }).status, "unreadable");
});

test("更高版本 (3) 只读: 读得懂的照常显示, 读不懂的跳过", () => {
  const p = V.parseStore({ schemaVersion: 3, entries: [rawV2({ id: "ok" }), rawV2({ id: "bad", contexts: "future shape" }), { id: "x", kind: "newKind" }] });
  assert.equal(p.status, "readOnly");
  assert.equal(p.schemaVersion, 3);
  assert.deepEqual(p.entries.map((e) => e.id), ["ok"]);
});

test("读取时的去重: 第 2 版的单词只按 id (同一个词可以有多个义项), 句子仍按同一条; 第 1 版照旧按 id 和同一条", () => {
  const a = rawV2({ id: "a", meaning: "钥匙", addedAt: "2026-01-01T00:00:00Z" });
  const b = rawV2({ id: "b", meaning: "关键", addedAt: "2026-01-02T00:00:00Z" });
  const dupId = rawV2({ id: "a", meaning: "重复的 id", addedAt: "2026-01-03T00:00:00Z" });
  const s1 = rawV2({ id: "s1", kind: "sentence", text: "Hello", addedAt: "2026-01-01T00:00:00Z" });
  const s2 = rawV2({ id: "s2", kind: "sentence", text: " hello ", addedAt: "2026-01-02T00:00:00Z" });
  const v2 = V.parseStore({ schemaVersion: 2, entries: [a, b, dupId, s1, s2] });
  assert.deepEqual(v2.entries.map((e) => e.id).sort(), ["a", "b", "s2"]);
  assert.equal(v2.dropped, 2);
  const v1 = V.parseStore({ schemaVersion: 1, entries: [rawV1({ id: "a", addedAt: "2026-01-01T00:00:00Z" }), rawV1({ id: "b", addedAt: "2026-01-02T00:00:00Z" })] });
  assert.deepEqual(v1.entries.map((e) => e.id), ["b"]);
  assert.equal(v1.dropped, 1);
});

// ---- 同一个词: 两个义项, 分别移除 --------------------------------------------------------------

test("addWord: 没有相容条目才新增, 否则 exists 并给出这些条目的 id; 新增带原句", () => {
  const first = V.addWord([], word("key"), ctx(), "id1", AT);
  assert.equal(first.result, "added");
  assert.equal(first.id, "id1");
  assert.deepEqual(first.entries[0].contexts, [{ ...ctx(), addedAt: AT }]);
  const again = V.addWord(first.entries, word("KEY", { sourceLanguage: "" }), null, "id2", AT);
  assert.equal(again.result, "exists");
  assert.deepEqual(again.ids, ["id1"]);
  assert.equal(again.entries.length, 1);
  assert.equal(V.addWord([], word("key"), { text: "x", start: 5, end: 9, evidence: [] }, "i", AT).result, "invalid");
  const plain = V.addWord([], word("key"), undefined, "id3", AT);
  assert.deepEqual(plain.entries[0].contexts, []);
});

test("英语 Gift 和德语 Gift 可以共存; 来源未知的旧卡和新卡相容", () => {
  const en = V.addWord([], word("Gift", { sourceLanguage: "en" }), null, "en1", AT).entries;
  const both = V.addWord(en, word("Gift", { sourceLanguage: "de" }), null, "de1", AT);
  assert.equal(both.result, "added");
  assert.equal(both.entries.length, 2);
  assert.equal(V.addWord(both.entries, word("Gift", { sourceLanguage: "de-AT" }), null, "x", AT).result, "exists");
  const old = [V.makeEntry({ ...word("Gift", { sourceLanguage: "" }), targetLanguage: "中文" }, "old", "2025-01-01T00:00:00.000Z")];
  const fresh = V.addWord(old, word("gift", { sourceLanguage: "en", targetLanguage: "zh-Hans" }), null, "new", AT);
  assert.equal(fresh.result, "exists");
  assert.deepEqual(fresh.ids, ["old"]);
});

test("findHeadword: 按新到旧排列, 不改输入", () => {
  const older = V.makeEntry(word("key"), "old", "2026-01-01T00:00:00.000Z");
  const newer = V.makeEntry(word("key"), "new", "2026-02-01T00:00:00.000Z");
  const other = V.makeEntry(word("lock"), "other", "2026-03-01T00:00:00.000Z");
  const input = [older, other, newer];
  assert.deepEqual(V.findHeadword(input, "word", "key", "en", "zh-Hans").map((e) => e.id), ["new", "old"]);
  assert.deepEqual(input.map((e) => e.id), ["old", "other", "new"]);
});

test("同一个词两个义项: 各自独立的 id, 分别移除; 释义相同的另存返回 exists", () => {
  const one = V.addWord([], word("key", { meaning: "钥匙" }), null, "k1", AT);
  const two = V.addSense(one.entries, word("key", { meaning: "关键的" }), ctx(), "k2", AT);
  assert.equal(two.result, "added");
  assert.equal(two.id, "k2");
  assert.deepEqual(two.entries.map((e) => e.id), ["k2", "k1"]);
  assert.equal(V.addSense(two.entries, word("key", { meaning: "  钥匙 " }), null, "k3", AT).result, "exists");
  assert.deepEqual(V.addSense(two.entries, word("key", { meaning: "钥匙" }), null, "k3", AT).ids, ["k1"]);
  // 存储往返后两条都还在 (第 2 版单词只按 id 去重)
  const back = V.parseStore(JSON.parse(JSON.stringify(V.makeStore(two.entries))));
  assert.equal(back.status, "ok");
  assert.deepEqual(back.entries.map((e) => e.id).sort(), ["k1", "k2"]);
  // 分别移除
  const left = V.removeIds(back.entries, ["k2"]);
  assert.deepEqual(left.entries.map((e) => e.id), ["k1"]);
  assert.equal(V.findHeadword(left.entries, "word", "key", "en", "zh-Hans").length, 1);
});

test("过渡期的星标 toggle: 单词有相容条目就把它们都移除, 否则新增; 句子照旧", () => {
  let entries = V.addWord([], word("key", { meaning: "钥匙" }), null, "k1", AT).entries;
  entries = V.addSense(entries, word("key", { meaning: "关键的" }), null, "k2", AT).entries;
  const removed = V.toggle(entries, word("key", { sourceLanguage: "" }), "x", AT);
  assert.equal(removed.action, "removed");
  assert.deepEqual(removed.entries, []);
  const added = V.toggle([], word("key"), "x1", AT);
  assert.equal(added.action, "added");
  assert.equal(added.entries[0].id, "x1");
  const s = V.toggle([], V.forSentence("Hello", "你好", "en", "zh-Hans"), "s1", AT);
  assert.equal(V.toggle(s.entries, V.forSentence(" hello ", "", "", "zh-Hans"), "s2", AT).action, "removed");
});

// ---- addContext / recordReview --------------------------------------------------------------

test("addContext: added / exists / full / missing", () => {
  const base = V.addWord([], word("key"), null, "k1", AT).entries;
  const first = V.addContext(base, "k1", ctx(), AT);
  assert.equal(first.result, "added");
  assert.deepEqual(first.entries[0].contexts, [{ ...ctx(), addedAt: AT }]);
  assert.deepEqual(base[0].contexts, [], "input untouched");
  assert.equal(V.addContext(first.entries, "k1", ctx("  she unlocked   the door with her KEY.", 29, 32), AT).result, "exists");
  assert.equal(V.addContext(first.entries, "nope", ctx(), AT).result, "missing");
  assert.equal(V.addContext(first.entries, "k1", { text: "x", start: 2, end: 1, evidence: [] }, AT).result, "invalid");
  let entries = first.entries;
  for (let i = 1; i < 5; i++) {
    const out = V.addContext(entries, "k1", ctx("Sentence number " + i + " with key.", 23, 26, []), AT);
    assert.equal(out.result, "added");
    entries = out.entries;
  }
  assert.equal(entries[0].contexts.length, V.MAX_CONTEXTS);
  assert.equal(V.addContext(entries, "k1", ctx("A sixth key sentence.", 8, 11, []), AT).result, "full");
  assert.equal(V.addContext(entries, "k1", ctx(), AT).result, "exists", "同一句已存时说 exists, 不说 full");
  const sentenceEntry = V.toggle([], V.forSentence("Hello", "你好", "", "zh-Hans"), "s1", AT).entries;
  assert.equal(V.addContext(sentenceEntry, "s1", ctx(), AT).result, "missing", "句子没有原句列表");
});

test("recordReview: 答对答错各记一次, 时间记下来, 只改这一条", () => {
  const entries = V.addSense(V.addWord([], word("key"), null, "k1", AT).entries, word("key", { meaning: "x" }), null, "k2", AT).entries;
  const right = V.recordReview(entries, "k1", true, "2026-12-02T10:00:00Z");
  assert.equal(right.result, "recorded");
  assert.deepEqual(right.entries.find((e) => e.id === "k1").review, { right: 1, wrong: 0, lastAt: "2026-12-02T10:00:00.000Z" });
  const wrong = V.recordReview(right.entries, "k1", false, "2026-12-03T10:00:00.000Z");
  assert.deepEqual(wrong.entries.find((e) => e.id === "k1").review, { right: 1, wrong: 1, lastAt: "2026-12-03T10:00:00.000Z" });
  assert.deepEqual(wrong.entries.find((e) => e.id === "k2").review, { right: 0, wrong: 0, lastAt: "" });
  assert.deepEqual(entries.find((e) => e.id === "k1").review, { right: 0, wrong: 0, lastAt: "" }, "input untouched");
  assert.equal(V.recordReview(entries, "nope", true, AT).result, "missing");
});

test("sanitizeContext: 文本最长 600, 线索最多 3 条每条最长 80, 下标必须是整数且 0 <= start < end <= 文本长度", () => {
  const ok = V.sanitizeContext({ text: "a".repeat(600), start: 0, end: 600, evidence: ["b".repeat(80), "c", " d "], pageUrl: "https://x" });
  assert.deepEqual(Object.keys(ok).sort(), ["end", "evidence", "start", "text"]);
  assert.deepEqual(ok.evidence, ["b".repeat(80), "c", "d"]);
  assert.deepEqual(V.sanitizeContext({ text: "abc", start: 1, end: 2 }), { text: "abc", start: 1, end: 2, evidence: [] });
  const bad = [
    null, "x", {}, { text: "", start: 0, end: 0 }, { text: "   ", start: 0, end: 1 },
    { text: "a".repeat(601), start: 0, end: 1 },
    { text: "abc", start: -1, end: 2 }, { text: "abc", start: 2, end: 2 }, { text: "abc", start: 2, end: 1 }, { text: "abc", start: 0, end: 4 },
    { text: "abc", start: 0.5, end: 2 }, { text: "abc", start: "0", end: 2 }, { text: "abc", start: 0, end: NaN }, { text: "abc", start: 0 },
    { text: "abc", start: 0, end: 1, evidence: ["a", "b", "c", "d"] }, { text: "abc", start: 0, end: 1, evidence: ["b".repeat(81)] },
    { text: "abc", start: 0, end: 1, evidence: [1] }, { text: "abc", start: 0, end: 1, evidence: "a" }
  ];
  for (const raw of bad) assert.equal(V.sanitizeContext(raw), null, JSON.stringify(raw));
});

test("5000 上限: addWord、addSense 满了返回 full; addContext 和 recordReview 不受影响", () => {
  const entries = Array.from({ length: 5000 }, (_, i) => V.makeEntry(word("w" + i), "id" + i, AT));
  assert.equal(V.addWord(entries, word("brand new"), null, "x", AT).result, "full");
  assert.equal(V.addSense(entries, word("w1", { meaning: "another" }), null, "x", AT).result, "full");
  assert.equal(V.addWord(entries, word("w1"), null, "x", AT).result, "exists");
  assert.equal(V.toggle(entries, word("brand new"), "x", AT).action, "full");
  assert.equal(V.addContext(entries, "id1", ctx(), AT).result, "added");
  assert.equal(V.recordReview(entries, "id1", true, AT).result, "recorded");
  assert.equal(V.addWord(entries.slice(1), word("brand new"), null, "x", AT).result, "added");
});

test("Anki GUID 对旧条目不变: 第 1 版读入再写成第 2 版, 导出的 GUID 仍是 bit- 加 id", () => {
  const before = V.parseStore({ schemaVersion: 1, entries: [rawV1({ id: "abc123" })] }).entries;
  const text1 = V.ankiText(before);
  const after = V.parseStore(JSON.parse(JSON.stringify(V.makeStore(before)))).entries;
  assert.equal(V.ankiText(after), text1);
  assert.ok(text1.includes('"bit-abc123"'));
  const two = V.addSense(after, { ...word("key"), meaning: "关键的" }, ctx(), "n1", AT).entries;
  assert.ok(V.ankiText(two).includes('"bit-n1"') && V.ankiText(two).includes('"bit-abc123"'));
});

test("addWord / addSense / addContext 只保存清理过的原句: 没带线索的原句存成空线索, 不会报错", () => {
  const raw = { text: "Press the Enter key.", start: 16, end: 19 };
  const a = V.addWord([], { ...word("key"), meaning: "按键" }, raw, "w1", AT);
  assert.equal(a.result, "added");
  assert.deepEqual(a.entries[0].contexts.map((c) => c.evidence), [[]]);
  const b = V.addSense(a.entries, { ...word("key"), meaning: "钥匙" }, { ...raw, evidence: ["  Enter  "] }, "w2", AT);
  assert.equal(b.result, "added");
  assert.deepEqual(b.entries[0].contexts[0].evidence, ["Enter"]);
  const c = V.addContext(b.entries, "w2", { text: "She unlocked the door with her key.", start: 31, end: 34 }, AT);
  assert.equal(c.result, "added");
  assert.deepEqual(c.entries.find((e) => e.id === "w2").contexts[1].evidence, []);
});
