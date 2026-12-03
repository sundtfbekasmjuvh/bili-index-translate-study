"use strict";

// vocab.js: 生词本的纯函数规则. 用例和输入、期望输出尽量照搬桌面端
// BiliIndexTranslate.Desktop/tests/BiliIndexTranslate.Core.Tests/VocabularyTests.cs (VocabularyEntryTests,
// VocabularyFilterAndDetailsTests, VocabularyStoreTests 里和存储格式有关的部分, AnkiExportTests),
// 保证两边对同样的词条导出同样的 Anki 文件.
const test = require("node:test");
const assert = require("node:assert/strict");
const V = require("../../bili-index-translate/vocab.js");

// 桌面端测试里的学习卡片 (扩展里的字段名: term / reading / pos / register / meaning / nuance / memoryAid / collocations / example).
const CARD = {
  term: "run up",
  surface: "ran up",
  reading: "rʌn ʌp",
  pos: "phrasal verb",
  register: "informal",
  meaning: "to accumulate (a bill)",
  nuance: "stronger than 'add'",
  memoryAid: "a bill that runs up the stairs",
  collocations: ["run up a bill", "run up against"],
  example: { source: "She ran up a huge bill.", target: "她欠下了一大笔账单。" }
};
const DECK = { mode: "word", sourceLang: "en-US", grammarNote: "", cards: [CARD] };

const AT = "2026-11-27T02:00:00.000Z";
const full = (draft, id, addedAt) => V.makeEntry(draft, id || V.makeId(), addedAt || AT);
const sentence = (text, target = "zh-Hans", at = AT) => full(V.forSentence(text, "译：" + text, "", target), undefined, at);
const word = (term) =>
  full(V.forStudyCard({ term, reading: "", pos: "noun", register: "", meaning: "meaning of " + term, nuance: "", memoryAid: "", collocations: ["a b"], example: { source: "ex", target: "例" } }, { sourceLang: "en-US" }, "zh-Hans"));

// 桌面端 AnkiExportTests.Fields: 每行五个带引号的字段, 去掉引号并还原成对的引号.
function fields(row) {
  const parts = row.split("\t");
  assert.equal(parts.length, 5);
  for (const f of parts) assert.ok(f.startsWith('"') && f.endsWith('"'), f);
  return parts.map((f) => f.slice(1, -1).split('""').join('"'));
}
const lines = (text) => text.split("\n");

function deepFreeze(o) {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

// ---- 词条 -------------------------------------------------------------------------------------

test("forStudyCard 复制每个字段 (term 去空白, 例句取 example.source / target, 语言取 deck.sourceLang)", () => {
  const e = full(V.forStudyCard(CARD, DECK, "zh-Hans"), undefined, AT);
  assert.equal(e.kind, "word");
  assert.equal(e.text, "run up");
  assert.equal(e.translation, "");
  assert.equal(e.reading, "rʌn ʌp");
  assert.equal(e.partOfSpeech, "phrasal verb");
  assert.equal(e.register, "informal");
  assert.equal(e.meaning, "to accumulate (a bill)");
  assert.equal(e.nuance, "stronger than 'add'");
  assert.equal(e.memoryAid, "a bill that runs up the stairs");
  assert.deepEqual(e.collocations, ["run up a bill", "run up against"]);
  assert.equal(e.exampleSource, "She ran up a huge bill.");
  assert.equal(e.exampleTarget, "她欠下了一大笔账单。");
  assert.equal(e.sourceLanguage, "en-US");
  assert.equal(e.targetLanguage, "zh-Hans");
  assert.equal(e.addedAt, AT);
  assert.equal(e.id.length, 32);
  assert.ok(!e.id.includes("-"));
  assert.match(e.id, /^[0-9a-f]{32}$/);
  assert.notEqual(V.makeId(), V.makeId());
});

test("forStudyCard: 没有例句时例句为空; 缺字段按空处理; 不改入参", () => {
  const noExample = { ...CARD, example: undefined };
  const e = V.forStudyCard(noExample, { sourceLang: "ja-JP" }, "en");
  assert.equal(e.exampleSource, "");
  assert.equal(e.exampleTarget, "");
  const bare = V.forStudyCard({ term: "  x  " }, undefined, "en");
  assert.equal(bare.text, "x");
  assert.deepEqual([bare.reading, bare.partOfSpeech, bare.meaning, bare.sourceLanguage], ["", "", "", ""]);
  assert.deepEqual(bare.collocations, []);
  const frozen = deepFreeze(JSON.parse(JSON.stringify(CARD)));
  V.forStudyCard(frozen, DECK, "zh-Hans"); // 不抛 (没有写冻结对象)
});

test("forSentence: 原文和译文去掉首尾空白, 带上原文语言和目标语言", () => {
  const e = V.forSentence("  Hello\n", " 你好 ", "ja", "zh-Hans");
  assert.equal(e.kind, "sentence");
  assert.equal(e.text, "Hello");
  assert.equal(e.translation, "你好");
  assert.equal(e.sourceLanguage, "ja");
  assert.equal(e.targetLanguage, "zh-Hans");
  assert.equal(V.forSentence("x", "y", undefined, "zh-Hans").sourceLanguage, "");
});

test("同一条: 忽略大小写和空白, 区分类型和目标语言", () => {
  const a = V.forSentence("Hello   World", "x", "", "zh-Hans");
  const b = V.forSentence("  hello\tworld\n", "y", "en", "zh-Hans");
  const otherTarget = V.forSentence("Hello World", "x", "", "ja");
  const asWord = { ...a, kind: "word" };
  assert.equal(V.foldedKey(a.kind, a.text, a.targetLanguage), V.foldedKey(b.kind, b.text, b.targetLanguage));
  assert.ok(V.sameItem(a, b));
  assert.ok(!V.sameItem(a, otherTarget));
  assert.ok(!V.sameItem(a, asWord));
  assert.equal(V.identityKey("word", "  a \n b ", " en "), "W\u0001a b\u0001en");
  assert.equal(V.normalizeText("  a \t\n b  "), "a b");
  assert.equal(V.normalizeText(null), "");
});

test("搜索: 原文, 译文, 释义, 忽略大小写; 记忆提示不参与; 空查询匹配所有", () => {
  const s = V.forSentence("The Quick Fox", "快狐", "", "zh-Hans");
  const w = V.forStudyCard(CARD, DECK, "zh-Hans");
  assert.ok(V.matches(s, "quick"));
  assert.ok(V.matches(s, "快"));
  assert.ok(V.matches(w, "ACCUMULATE"));
  assert.ok(V.matches(w, "  "));
  assert.ok(V.matches(w, null));
  assert.ok(!V.matches(w, "quick"));
  assert.ok(!V.matches(w, "bill that runs")); // memory aid is not searched
});

const WORD_ENTRY = (term, meaning) => ({ ...V.forStudyCard({ term, meaning }, { sourceLang: "" }, "zh-Hans") });

test("筛选: 只留匹配的, 保持原顺序; 空查询留下全部", () => {
  const a = WORD_ENTRY("run up", "to accumulate");
  const b = WORD_ENTRY("cut back", "to reduce");
  const c = V.forSentence("They run every day.", "他们每天跑步。", "", "zh-Hans");
  assert.deepEqual(V.filter([a, b, c], "RUN"), [a, c]);
  assert.deepEqual(V.filter([a, b, c], "reduce"), [b]);
  assert.deepEqual(V.filter([a, b, c], "跑步"), [c]);
  assert.deepEqual(V.filter([a, b, c], "zzz"), []);
  const all = [WORD_ENTRY("a", "x"), WORD_ENTRY("b", "y")];
  assert.deepEqual(V.filter(all, null), all);
  assert.deepEqual(V.filter(all, "   "), all);
});

// ---- 详情 -------------------------------------------------------------------------------------

test("词的详情只保留有内容的字段, 并去掉首尾空白", () => {
  const d = V.details({
    kind: "word",
    text: "  run   up ",
    reading: " rʌn ʌp ",
    partOfSpeech: "phrasal verb",
    register: "",
    meaning: "to accumulate",
    collocations: ["run up a bill", "  ", "run up against"],
    exampleSource: "She ran up a bill.",
    sourceLanguage: "en-US",
    targetLanguage: "zh-Hans"
  });
  assert.equal(d.text, "run up");
  assert.equal(d.reading, "rʌn ʌp");
  assert.equal(d.grammar, "phrasal verb");
  assert.equal(d.meaning, "to accumulate");
  assert.equal(d.nuance, "");
  assert.equal(d.memoryAid, "");
  assert.equal(d.collocations, "run up a bill; run up against");
  assert.equal(d.exampleSource, "She ran up a bill.");
  assert.equal(d.exampleTarget, "");
  assert.equal(d.sourceLanguage, "en-US");
});

test("详情: 词性和语体用 · 连接; 词没有释义时退回译文; 句子的释义是译文", () => {
  const both = V.details({ kind: "word", text: "x", partOfSpeech: "noun", register: "formal", translation: "fallback" });
  assert.equal(both.grammar, "noun · formal");
  assert.equal(both.meaning, "fallback");
  assert.equal(V.details({ kind: "word", text: "x", register: "slang" }).grammar, "slang");
  const s = V.details(V.forSentence("Good morning.", "早上好。", "en-US", "zh-Hans"));
  assert.equal(s.text, "Good morning.");
  assert.equal(s.meaning, "早上好。");
  assert.equal(s.reading, "");
  assert.equal(s.grammar, "");
  assert.equal(s.sourceLanguage, "en-US");
  assert.equal(s.targetLanguage, "zh-Hans");
});

// ---- Anki 导出 --------------------------------------------------------------------------------

const EXPECTED_HEADER = ["#separator:Tab", "#html:true", "#columns:Front\tBack\tTags\tDeck\tGUID", "#tags column:3", "#deck column:4", "#guid column:5"];

test("Anki: 文件头六行一字不差, 空导出只有文件头, 没有 \\r", () => {
  const text = V.ankiText([]);
  assert.equal(text, EXPECTED_HEADER.join("\n") + "\n");
  assert.ok(!text.includes("\r"));
});

test("Anki: 句子行有原文, 译文, 标签, 牌组和 GUID", () => {
  const e = full(V.forSentence("Hello, world.", "你好，世界。", "en", "zh-Hans"));
  const ls = lines(V.ankiText([e]));
  assert.deepEqual(ls.slice(0, 6), EXPECTED_HEADER);
  assert.equal(ls.length, 8); // header, one row, trailing newline
  assert.equal(ls[7], "");
  const f = fields(ls[6]);
  assert.equal(f[0], "Hello, world.");
  assert.equal(f[1], "你好，世界。");
  assert.equal(f[2], "bili-index-translate sentence lang-en");
  assert.equal(f[3], "Bili Index Translate");
  assert.equal(f[4], "bit-" + e.id);
});

test("Anki: 制表符, 换行, 回车, 引号和标记都被转义", () => {
  const e = full(V.forSentence("a\tb\r\nc\nd \"q\" <b>&amp;</b>", "x\ry", "", "zh-Hans"));
  // forSentence 去掉首尾空白, 中间的内容原样保留.
  const row = lines(V.ankiText([e]))[6];
  assert.equal(row.split("\t").length - 1, 4); // only the field separators
  assert.ok(!row.includes("\r"));
  const f = fields(row);
  assert.equal(f[0], 'a b<br>c<br>d "q" &lt;b&gt;&amp;amp;&lt;/b&gt;');
  assert.equal(f[1], "xy");
  assert.ok(row.includes('"a b<br>c<br>d ""q"" &lt;b&gt;')); // quotes doubled in the file
});

test("Anki: GUID 是 bit- 加 id, 多次导出完全相同", () => {
  const e = full(V.forSentence("one", "1", "", "en"));
  assert.equal(V.ankiText([e]), V.ankiText([e]));
  assert.ok(V.ankiText([e]).includes('"bit-' + e.id + '"'));
});

test("Anki: 语言标签只取 BCP-47 的主代码", () => {
  const cases = [
    ["ja-JP", "ja"],
    ["ja", "ja"],
    ["zh-Hant", "zh"],
    ["zh_CN", "zh"],
    ["es-419", "es"],
    ["EN-us", "en"],
    ["Japanese", "japanese"],
    ["", ""]
  ];
  for (const [input, expected] of cases) assert.equal(V.languageTag(input), expected, input);
});

test("Anki: 标签会被清理, 语言不明时不加语言标签", () => {
  const base = full(V.forSentence("x", "y", "", "en"));
  const w = { ...base, kind: "word", sourceLanguage: "Zh Hans/CN!_x" };
  const none = base;
  const odd = { ...base, sourceLanguage: "日本語" };
  const rows = lines(V.ankiText([w, none, odd])).slice(6).filter((l) => l.length > 0).map(fields);
  assert.equal(rows[0][2], "bili-index-translate word lang-zh-hanscn_x");
  assert.equal(rows[1][2], "bili-index-translate sentence");
  assert.equal(rows[2][2], "bili-index-translate sentence"); // nothing usable is left of the name
});

test("Anki: 词的背面按顺序列出各部分, 跳过空的", () => {
  const e = {
    ...full(V.forSentence("run up", "", "", "zh-Hans")),
    kind: "word",
    reading: "rʌn ʌp",
    partOfSpeech: "phrasal verb",
    register: "informal",
    meaning: "to <accumulate> a bill",
    nuance: "stronger\nthan add",
    memoryAid: "stairs & bills",
    collocations: ["run up a bill", "run up against"],
    exampleSource: "She ran up a bill.",
    exampleTarget: "她欠了账单。",
    sourceLanguage: "en-US"
  };
  const f = fields(lines(V.ankiText([e]))[6]);
  assert.equal(f[0], "run up");
  assert.equal(
    f[1],
    "rʌn ʌp<br>phrasal verb · informal<br>to &lt;accumulate&gt; a bill<br>stronger<br>than add<br><i>She ran up a bill.<br>她欠了账单。</i><br>stairs &amp; bills<br>run up a bill · run up against"
  );
  assert.equal(f[2], "bili-index-translate word lang-en");

  const sparse = { ...e, text: "tree", reading: "", register: "", partOfSpeech: "noun", meaning: "a plant", nuance: "", memoryAid: "", collocations: [], exampleSource: "", exampleTarget: "树" };
  assert.equal(fields(lines(V.ankiText([sparse]))[6])[1], "noun<br>a plant<br><i>树</i>");
  const bare = { ...sparse, text: "x", partOfSpeech: "", meaning: "", exampleTarget: "" };
  assert.equal(fields(lines(V.ankiText([bare]))[6])[1], "");
});

test("Anki: 只导出传入的条目, 按传入的顺序 (筛选结果就是导出内容)", () => {
  const a = WORD_ENTRY("run up", "to accumulate");
  const b = WORD_ENTRY("cut back", "to reduce");
  const rows = lines(V.ankiText(V.filter([a, b], "cut"))).filter((l) => l.length > 0 && !l.startsWith("#"));
  assert.equal(rows.length, 1);
  assert.ok(rows[0].includes("cut back"));
  assert.ok(!V.ankiText(V.filter([a, b], "cut")).includes("run up"));
  const order = lines(V.ankiText([b, a])).slice(6).filter(Boolean).map((r) => fields(r)[0]);
  assert.deepEqual(order, ["cut back", "run up"]);
});

test("Anki: 文本不含字节序标记 (字符串转 UTF-8 时也不会加)", () => {
  const text = V.ankiText([full(V.forSentence("你好", "hello", "", "en"))]);
  assert.ok(text.startsWith("#separator:Tab\n"));
  assert.notEqual(text.charCodeAt(0), 0xfeff);
  const bytes = Buffer.from(text, "utf8");
  assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
});

// ---- 存储格式 ---------------------------------------------------------------------------------

const rawEntry = (over = {}) => ({ id: "1", kind: "sentence", text: "Hello", targetLanguage: "en", addedAt: "2026-01-01T00:00:00+00:00", ...over });

test("读存储: 没存过 = 空且可写; 缺的可选字段按空补上", () => {
  assert.deepEqual(V.parseStore(undefined), { status: "ok", schemaVersion: 2, entries: [], dropped: 0 });
  assert.deepEqual(V.parseStore(null).entries, []);
  const p = V.parseStore({ schemaVersion: 1, entries: [rawEntry({ meaning: null })] });
  assert.equal(p.status, "ok");
  assert.equal(p.entries[0].meaning, "");
  assert.deepEqual(p.entries[0].collocations, []);
  assert.equal(p.entries[0].addedAt, "2026-01-01T00:00:00.000Z");
});

test("读存储: 重复的和空白的条目被略去, 最新的在前 (和桌面一样)", () => {
  const p = V.parseStore({
    schemaVersion: 1,
    entries: [
      rawEntry({ id: "1", text: "Hello", addedAt: "2026-01-01T00:00:00+00:00" }),
      rawEntry({ id: "2", text: "  hello ", addedAt: "2026-01-02T00:00:00+00:00" }),
      rawEntry({ id: "3", text: "   " }),
      rawEntry({ id: "4", kind: "word", text: "Hello", meaning: null, addedAt: "2026-01-03T00:00:00+00:00" })
    ]
  });
  assert.equal(p.status, "ok");
  assert.deepEqual(p.entries.map((e) => e.id), ["4", "2"]); // newest first; the older duplicate and the blank one are gone
  assert.equal(p.entries[0].meaning, "");
  assert.equal(p.dropped, 2);
});

test("读存储: 更新版本的数据是只读, 读得懂的条目照常显示, 读不懂的跳过", () => {
  const raw = {
    schemaVersion: 3,
    futureField: { a: 1 },
    entries: [
      { id: "aaa", kind: "word", text: "tree", meaning: "a plant", targetLanguage: "zh-Hans", addedAt: "2026-11-01T00:00:00+00:00", newThing: 5 },
      { id: "bbb", kind: "somethingNew", text: "skipped" },
      { id: "ccc", kind: "sentence", text: "Hello", translation: "你好", targetLanguage: "zh-Hans", addedAt: "2026-11-02T00:00:00+00:00" }
    ]
  };
  const p = V.parseStore(raw);
  assert.equal(p.status, "readOnly");
  assert.equal(p.schemaVersion, 3);
  assert.deepEqual(p.entries.map((e) => e.id), ["ccc", "aaa"]);
});

test("读存储: 不是预期结构的一律是读不懂 (不是只读, 也不会被当成空)", () => {
  const bad = [
    [],
    42,
    "",
    "text",
    true,
    {},
    { entries: [] },
    { schemaVersion: "one", entries: [] },
    { schemaVersion: 0, entries: [] },
    { schemaVersion: 1.5, entries: [] },
    { schemaVersion: 1, entries: {} },
    { schemaVersion: 1 },
    { schemaVersion: 1, entries: [{ kind: "nonsense", text: "x" }] },
    { schemaVersion: 1, entries: [rawEntry(), "oops"] },
    { schemaVersion: 1, entries: [rawEntry({ id: "" })] },
    { schemaVersion: 1, entries: [rawEntry({ text: 5 })] },
    { schemaVersion: 1, entries: [rawEntry({ addedAt: "not a date" })] },
    { schemaVersion: 1, entries: [rawEntry({ meaning: 7 })] },
    { schemaVersion: 1, entries: [rawEntry({ collocations: "a" })] },
    { schemaVersion: 1, entries: [rawEntry({ collocations: [1] })] }
  ];
  for (const raw of bad) {
    const p = V.parseStore(raw);
    assert.equal(p.status, "unreadable", JSON.stringify(raw));
    assert.deepEqual(p.entries, []);
  }
});

test("makeStore: 格式是 { schemaVersion: 2, entries }, 只含词条字段, 和读回来的一致", () => {
  const e = sentence("hello");
  const store = V.makeStore([e]);
  assert.equal(store.schemaVersion, 2);
  assert.deepEqual(Object.keys(store.entries[0]).sort(), [
    "addedAt", "collocations", "exampleSource", "exampleTarget", "id", "kind", "meaning", "memoryAid", "nuance",
    "partOfSpeech", "reading", "register", "sourceLanguage", "targetLanguage", "text", "translation", "contexts", "review"
  ].sort());
  assert.deepEqual(V.parseStore(JSON.parse(JSON.stringify(store))).entries, [e]);
  store.entries[0].collocations.push("x");
  assert.deepEqual(e.collocations, []); // a copy
});

// ---- 加入 / 切换 / 删除 / 清空 -------------------------------------------------------------------

test("切换: 加入放在最前面, 再切换一次移除 (同一条按忽略大小写和空白判断)", () => {
  deepFreeze([]);
  const none = deepFreeze([]);
  const draft = deepFreeze(V.forSentence("Hello", "你好", "en", "zh-Hans"));
  const added = V.toggle(none, draft, "id1", AT);
  assert.equal(added.action, "added");
  assert.equal(added.entries.length, 1);
  assert.equal(added.entries[0].id, "id1");
  assert.equal(added.entries[0].addedAt, AT);
  assert.equal(none.length, 0); // input untouched

  const second = V.toggle(deepFreeze(added.entries), V.forSentence("other", "x", "", "zh-Hans"), "id2", AT);
  assert.deepEqual(second.entries.map((e) => e.id), ["id2", "id1"]);

  const frozen = deepFreeze(second.entries);
  const removed = V.toggle(frozen, V.forSentence("  HELLO ", "", "", "zh-Hans"), "id3", AT);
  assert.equal(removed.action, "removed");
  assert.deepEqual(removed.entries.map((e) => e.id), ["id2"]);
  assert.equal(frozen.length, 2);

  // 目标语言或类型不同就是另一条
  const other = V.toggle(frozen, V.forSentence("Hello", "你好", "", "ja"), "id4", AT);
  assert.equal(other.action, "added");
  assert.equal(other.entries.length, 3);
});

test("加入: 同一条已存在时原样保留 (exists), 不同目标语言可以再加", () => {
  const a = V.add([], V.forSentence("Hello   World", "x", "", "zh-Hans"), "a", AT);
  assert.equal(a.result, "added");
  const again = V.add(a.entries, V.forSentence("  hello world ", "x", "", "zh-Hans"), "b", AT);
  assert.equal(again.result, "exists");
  assert.deepEqual(again.entries.map((e) => e.id), ["a"]);
  const other = V.add(a.entries, V.forSentence("hello world", "x", "", "ja"), "c", AT);
  assert.equal(other.result, "added");
  assert.equal(other.entries.length, 2);
});

test("删除所选和清空: 返回新数组, 不改入参, 不认识的 id 忽略", () => {
  const list = deepFreeze(["a", "b", "c", "d"].map((t, i) => full(V.forSentence(t, "", "", "zh-Hans"), "id" + i)));
  assert.deepEqual(V.removeIds(list, ["nope"]), { entries: list, removed: 0 });
  const out = V.removeIds(list, ["id0", "id2", "nope", 5, null]);
  assert.equal(out.removed, 2);
  assert.deepEqual(out.entries.map((e) => e.id), ["id1", "id3"]);
  assert.equal(list.length, 4);
  assert.deepEqual(V.removeIds(list, "id0"), { entries: list, removed: 0 });
  assert.deepEqual(V.clear(list), []);
  assert.equal(list.length, 4);
});

test("5000 条上限: 满了加入失败 (full), 移除仍然可以; 4500 条起提示快满", () => {
  assert.equal(V.MAX_ENTRIES, 5000);
  assert.equal(V.WARN_AT, 4500);
  assert.deepEqual([0, 4499, 4500, 4999, 5000, 5001].map(V.capacity), ["ok", "ok", "near", "near", "full", "full"]);

  const entries = Array.from({ length: 5000 }, (_, i) => full(V.forSentence("s" + i, "", "", "zh-Hans"), "id" + i));
  const fullList = deepFreeze(entries);
  const refused = V.toggle(fullList, V.forSentence("new one", "", "", "zh-Hans"), "x", AT);
  assert.equal(refused.action, "full");
  assert.equal(refused.entries.length, 5000);
  assert.equal(V.add(fullList, V.forSentence("new one", "", "", "zh-Hans"), "x", AT).result, "full");
  const removed = V.toggle(fullList, V.forSentence("s7", "", "", "zh-Hans"), "x", AT);
  assert.equal(removed.action, "removed");
  assert.equal(removed.entries.length, 4999);
  assert.equal(V.toggle(removed.entries, V.forSentence("new one", "", "", "zh-Hans"), "x", AT).action, "added");
});

test("sanitizeDraft: 只保留词条自己的字段; 没有类型或原文的不收; 过长的被截断", () => {
  assert.equal(V.sanitizeDraft(null), null);
  assert.equal(V.sanitizeDraft("x"), null);
  assert.equal(V.sanitizeDraft({ kind: "other", text: "x" }), null);
  assert.equal(V.sanitizeDraft({ kind: "word", text: "   " }), null);
  assert.equal(V.sanitizeDraft({ kind: "word", text: 5 }), null);

  const d = V.sanitizeDraft({
    kind: "sentence",
    text: "  Hello ",
    translation: "你好",
    url: "https://example.com/secret",
    pageTitle: "Secret page",
    id: "forged",
    addedAt: "1999-01-01",
    meaning: 7,
    collocations: ["a", 5, "b"]
  });
  assert.deepEqual(Object.keys(d).sort(), [
    "collocations", "exampleSource", "exampleTarget", "kind", "meaning", "memoryAid", "nuance", "partOfSpeech", "reading",
    "register", "sourceLanguage", "targetLanguage", "text", "translation"
  ]);
  assert.equal(d.text, "Hello");
  assert.equal(d.meaning, "");
  assert.deepEqual(d.collocations, ["a", "b"]);
  assert.ok(!JSON.stringify(d).includes("example.com") && !JSON.stringify(d).includes("Secret"));

  const long = V.sanitizeDraft({ kind: "word", text: "x".repeat(5000), meaning: "m".repeat(9000), collocations: Array.from({ length: 50 }, () => "c".repeat(500)) });
  assert.equal(long.text.length, 3000);
  assert.equal(long.meaning.length, 4000);
  assert.equal(long.collocations.length, 20);
  assert.equal(long.collocations[0].length, 200);
});
