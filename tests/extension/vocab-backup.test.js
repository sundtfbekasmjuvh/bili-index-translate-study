"use strict";

// 生词本备份的纯函数 (vocab.js): makeBackup, readBackup (格式名, 版本, 坏条目), planImport (same / kept / duplicate /
// new / overCapacity / invalid, 原句并集, 5000 条上限, 幂等). 共用样例 tests/shared/vocab-backup-sample.json 在桌面端
// (VocabularyBackupTests.cs) 跑同样的检查.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const V = require("../../bili-index-translate/vocab.js");

const SAMPLE_TEXT = fs.readFileSync(path.resolve(__dirname, "../shared/vocab-backup-sample.json"), "utf8");
const sample = () => JSON.parse(SAMPLE_TEXT);

const AT = "2026-12-01T00:00:00.000Z";
const word = (id, text, over = {}) => ({
  ...V.makeEntry({ ...V.forStudyCard({ term: text, meaning: "m-" + text }, { sourceLang: "en" }, "中文") }, id, over.addedAt || AT),
  ...over
});
const sentence = (id, text, over = {}) => ({ ...V.makeEntry(V.forSentence(text, "译:" + text, "en", "中文"), id, over.addedAt || AT), ...over });
const ctx = (text, word = "key", extra = {}) => {
  const start = text.indexOf(word);
  return { text, start, end: start + word.length, evidence: [], addedAt: AT, ...extra };
};
const backupOf = (entries, over = {}) => ({ ...V.makeBackup(entries, "extension 1.0", AT), ...over });

test("makeBackup: 格式名, 两个版本号, 时间, 来源, 条目是存储形状; 不改输入, 不带别的字段", () => {
  const entries = [word("w1", "key", { contexts: [ctx("Press the key.")], review: { right: 1, wrong: 2, lastAt: AT } }), sentence("s1", "Hello")];
  const before = JSON.stringify(entries);
  const b = V.makeBackup(entries, "extension 1.11.0", "2026-12-03T00:00:00.000Z");
  assert.deepEqual(Object.keys(b), ["format", "formatVersion", "schemaVersion", "exportedAt", "exportedBy", "entries"]);
  assert.equal(b.format, "bili-index-translate/vocabulary-backup");
  assert.equal(b.formatVersion, 1);
  assert.equal(b.schemaVersion, 2);
  assert.equal(b.exportedAt, "2026-12-03T00:00:00.000Z");
  assert.equal(b.exportedBy, "extension 1.11.0");
  assert.deepEqual(b.entries, V.makeStore(entries).entries);
  assert.equal(JSON.stringify(entries), before);
  assert.notEqual(b.entries[0], entries[0], "副本, 不是同一个对象");
  // 设置, 密钥, 术语表没有地方放进去
  const text = JSON.stringify(b);
  for (const word of ["apiKey", "glossary", "settings", "token"]) assert.ok(!text.includes(word), word);
});

test("readBackup: 格式名不对 / 不是 JSON / 缺版本号或条目列表 都拒绝, 并说明原因", () => {
  assert.deepEqual(V.readBackup("not json"), { ok: false, reason: "notJson" });
  assert.deepEqual(V.readBackup(""), { ok: false, reason: "notJson" });
  for (const raw of [null, 5, "[]" && [], { format: "other", formatVersion: 1, schemaVersion: 2, entries: [] }, { formatVersion: 1, schemaVersion: 2, entries: [] }, V.makeStore([])]) {
    assert.deepEqual(V.readBackup(raw), { ok: false, reason: "notBackup" }, JSON.stringify(raw));
  }
  const good = backupOf([word("w1", "key")]);
  for (const patch of [{ formatVersion: "1" }, { formatVersion: 0 }, { schemaVersion: 1.5 }, { schemaVersion: null }, { entries: {} }, { entries: undefined }]) {
    assert.equal(V.readBackup({ ...good, ...patch }).reason, "notBackup", JSON.stringify(patch));
  }
});

test("readBackup: formatVersion 或 schemaVersion 比自己新就拒绝 (tooNew); 第 1 版 schemaVersion 可以", () => {
  const good = backupOf([word("w1", "key")]);
  assert.deepEqual(V.readBackup({ ...good, formatVersion: 2 }), { ok: false, reason: "tooNew" });
  assert.deepEqual(V.readBackup({ ...good, schemaVersion: 3 }), { ok: false, reason: "tooNew" });
  assert.deepEqual(V.readBackup({ ...good, formatVersion: 9, schemaVersion: 9, entries: "未来的结构" }), { ok: false, reason: "tooNew" }, "更新版本的结构不去读");
  const v1 = {
    format: V.BACKUP_FORMAT,
    formatVersion: 1,
    schemaVersion: 1,
    exportedAt: AT,
    exportedBy: "extension 1.0",
    entries: [
      { id: "old-1", kind: "word", text: "key", meaning: "钥匙", sourceLanguage: "en", targetLanguage: "中文", addedAt: AT, contexts: "第 1 版不读这个", review: 7 },
      { id: "old-2", kind: "sentence", text: "Hi", translation: "嗨", targetLanguage: "中文", addedAt: AT }
    ]
  };
  const read = V.readBackup(v1);
  assert.equal(read.ok, true);
  assert.equal(read.schemaVersion, 1);
  assert.equal(read.invalid, 0);
  assert.deepEqual(read.entries[0].contexts, []);
  assert.deepEqual(read.entries[0].review, { right: 0, wrong: 0, lastAt: "" });
  assert.equal(read.entries[0].meaning, "钥匙");
});

test("readBackup: 读不懂的条目计入 invalid 并跳过, 其余照读; 文本带字节序标记也行; 把时间规范成 ISO", () => {
  const good = word("w1", "key");
  const bad = [null, 5, "x", [], { id: "", kind: "word", text: "a", addedAt: AT }, { id: "x", kind: "phrase", text: "a", addedAt: AT }, { id: "y", kind: "word", text: 1, addedAt: AT }, { id: "z", kind: "word", text: "a", addedAt: "nope" }, { id: "t", kind: "word", text: "   ", addedAt: AT }, { ...V.makeStore([word("q", "q")]).entries[0], contexts: [{ text: "x" }] }, { ...V.makeStore([word("r", "r")]).entries[0], review: { right: -1, wrong: 0, lastAt: "" } }, { ...V.makeStore([word("p", "p")]).entries[0], meaning: 5 }];
  const file = backupOf([good]);
  file.entries.push(...bad, { ...V.makeStore([sentence("s1", "Hello")]).entries[0], addedAt: "2026-12-01T09:00:00+09:00" });
  const read = V.readBackup("﻿" + JSON.stringify(file));
  assert.equal(read.ok, true);
  assert.deepEqual(read.entries.map((e) => e.id), ["w1", "s1"]);
  assert.equal(read.invalid, bad.length);
  assert.equal(read.entries[1].addedAt, "2026-12-01T00:00:00.000Z");
  assert.equal(read.exportedBy, "extension 1.0");
});

test("planImport: 六类归类 (same / kept / duplicate / new / overCapacity / invalid), 现有内容不变, 输入不被改动", () => {
  const existing = [
    word("w-same", "same", { addedAt: "2026-12-01T00:00:00.000Z" }),
    word("w-kept", "kept", { addedAt: "2026-11-30T00:00:00.000Z", meaning: "本地的释义" }),
    word("w-dup", "dup", { addedAt: "2026-11-29T00:00:00.000Z", meaning: "same meaning" }),
    sentence("s-dup", "A sentence.", { addedAt: "2026-11-28T00:00:00.000Z" })
  ];
  const incoming = [
    { ...existing[0] },
    { ...existing[1], meaning: "文件里的释义", nuance: "文件里的语感" }, // 同 id, 内容不同
    word("w-other-id", "DUP", { meaning: " Same   MEANING " }), // 不同 id, 词头相同, 释义规范化后相同
    sentence("s-other-id", "  a   sentence. ", { targetLanguage: "zh-Hans" }), // 句子同一条 (目标语言写法不同)
    word("w-new", "brand new"),
    word("w-sense", "dup", { meaning: "another meaning" }) // 同词头, 释义不同: 新义项
  ];
  const before = JSON.stringify(existing);
  const incomingBefore = JSON.stringify(incoming);
  const plan = V.planImport(existing, incoming, 3);
  assert.deepEqual(plan.counts, { same: 1, kept: 1, duplicate: 2, new: 2, overCapacity: 0, invalid: 3 });
  assert.equal(plan.changed, true);
  assert.equal(plan.entries.length, 6);
  assert.deepEqual(plan.entries.map((e) => e.id).sort(), ["s-dup", "w-dup", "w-kept", "w-new", "w-same", "w-sense"]);
  assert.equal(plan.entries.find((e) => e.id === "w-kept").meaning, "本地的释义", "同 id 内容不同: 保留现有");
  assert.equal(plan.entries.find((e) => e.id === "w-kept").nuance, "");
  assert.equal(JSON.stringify(existing), before);
  assert.equal(JSON.stringify(incoming), incomingBefore);
  // 新条目保留原 id (Anki GUID 不变)
  assert.ok(plan.entries.some((e) => e.id === "w-new" && V.ankiText([e]).includes('"bit-w-new"')));
});

test("planImport: 缺 id / 种类 / 文本的输入条目计入 invalid, 不加入", () => {
  const plan = V.planImport([], [null, { kind: "word", text: "a" }, { id: "x", kind: "word", text: " " }, { id: "y", kind: "other", text: "a" }, word("ok", "ok")], 0);
  assert.deepEqual(plan.counts, { same: 0, kept: 0, duplicate: 0, new: 1, overCapacity: 0, invalid: 4 });
  assert.deepEqual(plan.entries.map((e) => e.id), ["ok"]);
});

test("planImport: 词头相容才算 duplicate: 来源未知相容, 英语 Gift 和德语 Gift 是两个词; 目标语言写法不同算同一个", () => {
  const existing = [word("g-en", "Gift", { sourceLanguage: "en", meaning: "礼物" })];
  const plan = V.planImport(existing, [
    word("g-de", "Gift", { sourceLanguage: "de", meaning: "礼物" }), // 来源不同: 另一个词, 新增
    word("g-unknown", "gift", { sourceLanguage: "", meaning: "礼物" }), // 来源未知: 相容, 重复
    word("g-zh", "gift", { sourceLanguage: "en-US", meaning: "礼物", targetLanguage: "zh-Hans" }), // 目标语言 中文 = zh-Hans
    word("g-ja", "gift", { sourceLanguage: "en", meaning: "礼物", targetLanguage: "ja" }) // 目标语言不同: 新增
  ]);
  assert.deepEqual(plan.counts, { same: 0, kept: 0, duplicate: 2, new: 2, overCapacity: 0, invalid: 0 });
  assert.deepEqual(plan.entries.map((e) => e.id).sort(), ["g-de", "g-en", "g-ja"]);
});

test("planImport: 原句取并集 (按规范化句子去重, 上限 5, 现有的在前), review 和其他内容保留现有", () => {
  const at = (n) => "2026-12-0" + n + "T00:00:00.000Z";
  const have = word("w1", "key", {
    contexts: [ctx("Sentence one key.", "key", { addedAt: at(1) }), ctx("Sentence two key.", "key", { addedAt: at(2) })],
    review: { right: 5, wrong: 1, lastAt: at(3) }
  });
  const file = word("w1", "key", {
    contexts: [
      ctx("  SENTENCE   ONE key. ", "key", { addedAt: at(5) }), // 同一句 (规范化), 跳过
      ctx("Sentence three key.", "key", { addedAt: at(5) }),
      ctx("Sentence four key.", "key", { addedAt: at(5) }),
      ctx("Sentence five key.", "key", { addedAt: at(5) }),
      ctx("Sentence six key.", "key", { addedAt: at(5) }) // 满 5 条后放不下
    ],
    review: { right: 0, wrong: 9, lastAt: at(9) },
    meaning: "文件里的释义不同"
  });
  const plan = V.planImport([have], [file]);
  assert.deepEqual(plan.counts, { same: 0, kept: 1, duplicate: 0, new: 0, overCapacity: 0, invalid: 0 });
  assert.equal(plan.changed, true);
  const [e] = plan.entries;
  assert.deepEqual(e.contexts.map((c) => c.text), ["Sentence one key.", "Sentence two key.", "Sentence three key.", "Sentence four key.", "Sentence five key."]);
  assert.deepEqual(e.contexts.slice(0, 2), have.contexts, "现有的在前, 原样");
  assert.equal(e.contexts[2].addedAt, at(5), "补进来的保留文件里的时间");
  assert.deepEqual(e.review, have.review);
  assert.equal(e.meaning, have.meaning);
  assert.equal(have.contexts.length, 2, "输入没被改");

  // 不同 id 的重复条目 (同词头同释义) 也把原句补到现有那一条
  const dup = word("w-other", "KEY", { meaning: have.meaning, contexts: [ctx("Another key sentence.", "key")] });
  const plan2 = V.planImport([have], [dup]);
  assert.deepEqual(plan2.counts, { same: 0, kept: 0, duplicate: 1, new: 0, overCapacity: 0, invalid: 0 });
  assert.equal(plan2.entries.length, 1);
  assert.equal(plan2.entries[0].id, "w1");
  assert.equal(plan2.entries[0].contexts.length, 3);
});

test("planImport: 新条目的原句也去重并最多 5 条; 句子条目不并原句", () => {
  const many = Array.from({ length: 7 }, (_, i) => ctx("Key sentence number " + (i % 6) + ".", "Key"));
  const plan = V.planImport([], [word("w1", "key", { contexts: many })]);
  assert.equal(plan.entries[0].contexts.length, 5);
  assert.deepEqual(plan.entries[0].contexts.map((c) => c.text), [0, 1, 2, 3, 4].map((i) => "Key sentence number " + i + "."));
  const s = sentence("s1", "Hello", { contexts: [ctx("Hello", "Hello")] });
  const plan2 = V.planImport([{ ...s, contexts: [] }], [s]);
  assert.equal(plan2.counts.same, 1);
  assert.equal(plan2.changed, false);
});

test("planImport: 5000 条上限, 放不下的计入 overCapacity, 已有的不动", () => {
  const existing = Array.from({ length: 4998 }, (_, i) => word("e" + i, "w" + i));
  const plan = V.planImport(existing, [word("n1", "x1"), word("n2", "x2"), word("n3", "x3"), { ...existing[0] }]);
  assert.deepEqual(plan.counts, { same: 1, kept: 0, duplicate: 0, new: 2, overCapacity: 1, invalid: 0 });
  assert.equal(plan.entries.length, 5000);
  assert.ok(plan.entries.some((e) => e.id === "n2") && !plan.entries.some((e) => e.id === "n3"));
  const full = V.planImport(plan.entries, [word("n4", "x4")]);
  assert.deepEqual(full.counts.overCapacity, 1);
  assert.equal(full.changed, false);
  assert.equal(full.entries.length, 5000);
});

test("planImport: 幂等 -- 同一个文件导入第二次, changed=false, 全是 same 或 duplicate, 条目不变", () => {
  const file = V.readBackup(sample());
  const first = V.planImport([], file.entries, file.invalid);
  assert.equal(first.changed, true);
  const second = V.planImport(first.entries, file.entries, file.invalid);
  assert.equal(second.changed, false);
  assert.equal(second.counts.new, 0);
  assert.equal(second.counts.same + second.counts.duplicate, file.entries.length);
  assert.deepEqual(second.entries, first.entries);
  // 现有书比文件多出原句和复习次数: 仍然 changed=false, 且不会被文件里较少的内容冲掉
  const richer = first.entries.map((e) => (e.id === "b3-word-key-1" ? { ...e, contexts: [...e.contexts, ctx("A third key sentence.", "key")], review: { right: 9, wrong: 0, lastAt: AT } } : e));
  const third = V.planImport(richer, file.entries, 0);
  assert.equal(third.changed, false);
  assert.deepEqual(third.entries, richer);
});

test("planImport: 新条目按加入时间排在合适的位置 (新到旧), 同时间的现有条目在前", () => {
  const existing = [word("a", "a", { addedAt: "2026-12-03T00:00:00.000Z" }), word("c", "c", { addedAt: "2026-12-01T00:00:00.000Z" })];
  const plan = V.planImport(existing, [word("b", "b", { addedAt: "2026-12-02T00:00:00.000Z" }), word("c2", "c2", { addedAt: "2026-12-01T00:00:00.000Z" }), word("z", "z", { addedAt: "2026-11-01T00:00:00.000Z" })]);
  assert.deepEqual(plan.entries.map((e) => e.id), ["a", "b", "c", "c2", "z"]);
});

test("共用样例: 读入, 导入空书得到全部 new, 再导入一次 changed=false", () => {
  const file = V.readBackup(sample());
  assert.equal(file.ok, true);
  assert.equal(file.entries.length, 10);
  assert.equal(file.invalid, 0);
  assert.equal(file.exportedBy, "extension 1.11.0");
  assert.ok(file.entries.length >= 8);
  const first = V.planImport([], file.entries, file.invalid);
  assert.deepEqual(first.counts, { same: 0, kept: 0, duplicate: 0, new: 10, overCapacity: 0, invalid: 0 });
  assert.equal(first.entries.length, 10);
  assert.deepEqual(first.entries.map((e) => e.id), sample().entries.map((e) => e.id), "样例本来就是新到旧的顺序");
  const second = V.planImport(first.entries, file.entries, 0);
  assert.equal(second.changed, false);
  assert.deepEqual(second.counts, { same: 10, kept: 0, duplicate: 0, new: 0, overCapacity: 0, invalid: 0 });
  // 样例里有: 句子, 同一个词的多个义项, 带原句和线索, 来源未知, 目标语言写法不同
  const ids = new Set(file.entries.map((e) => e.id));
  assert.ok(ids.has("b3-word-key-1") && ids.has("b3-word-key-2") && ids.has("b3-word-key-3"));
  assert.ok(file.entries.some((e) => e.contexts.some((c) => c.evidence.length > 0)));
  assert.ok(file.entries.some((e) => e.kind === "word" && e.sourceLanguage === ""));
  assert.deepEqual(new Set(file.entries.map((e) => e.targetLanguage)).size > 3, true);
  // 存下来的整本能被正常读回 (parseStore 不丢条目)
  const stored = V.parseStore(V.makeStore(first.entries));
  assert.equal(stored.status, "ok");
  assert.equal(stored.entries.length, 10);
});

test("共用样例: makeBackup 再 readBackup, 内容相同", () => {
  const file = V.readBackup(sample());
  const again = V.readBackup(JSON.parse(JSON.stringify(V.makeBackup(file.entries, "extension 1.11.0", "2026-12-03T00:00:00.000Z"))));
  assert.equal(again.ok, true);
  assert.deepEqual(again.entries, file.entries);
  assert.equal(again.invalid, 0);
});

test("共用样例: 跨端写法 -- 扩展的 中文 和桌面的 zh-Hans 判为同一目标语言", () => {
  const file = V.readBackup(sample());
  const key1 = file.entries.find((e) => e.id === "b3-word-key-1");
  const key2 = file.entries.find((e) => e.id === "b3-word-key-2");
  assert.equal(key1.targetLanguage, "中文");
  assert.equal(key2.targetLanguage, "zh-Hans");
  assert.equal(V.languageKey(key1.targetLanguage), V.languageKey(key2.targetLanguage));
  // 桌面端写的 zh-Hans 的同一个词 (同释义) 导入扩展里已有的 中文 词条: duplicate
  const desktopStyle = { ...key1, id: "desktop-key", targetLanguage: "zh-Hans", contexts: [] };
  const plan = V.planImport(file.entries, [desktopStyle]);
  assert.equal(plan.counts.duplicate, 1);
  assert.equal(plan.changed, false);
});
