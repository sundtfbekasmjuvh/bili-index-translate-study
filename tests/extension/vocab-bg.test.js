"use strict";

// 生词本的后台: 切换 / 删除所选 / 清空三种消息. 所有写入走同一个串行队列 (多个标签页同时点星标不丢更新),
// 5000 条上限, 只读 (更新版本的数据) 和读不懂的数据拒绝写入且不覆盖原数据, 只存词条字段, 来源校验, 日志不含内容,
// 星标写入不清翻译缓存, 右键菜单"打开生词本".
const test = require("node:test");
const assert = require("node:assert/strict");
const { storageArea } = require("../support/fake-storage");

const settings = {};
const local = {};
const hooks = {};
const created = [];
const tabsCreated = [];
const logs = [];
let setCalls = 0;
let jitter = true;
let failSets = 0;

// 读写之间让出几次事件循环, 并且每次的延迟不同: 没有串行队列时, 并发的读-改-写必然丢更新.
const delay = () => (jitter ? new Promise((r) => setTimeout(r, Math.floor(Math.random() * 4))) : Promise.resolve());
const localArea = storageArea(local);
const rawGet = localArea.get;
const rawSet = localArea.set;
localArea.get = async (keys) => {
  await delay();
  return rawGet(keys);
};
localArea.set = async (items) => {
  await delay();
  if (failSets > 0) {
    failSets--;
    throw new Error("quota exceeded");
  }
  setCalls++;
  await rawSet(items);
};

globalThis.chrome = {
  runtime: {
    id: "ext-id",
    getURL: (path) => "chrome-extension://ext-id/" + path,
    onMessage: { addListener: (fn) => (hooks.message = fn) },
    onConnect: { addListener() {} },
    onInstalled: { addListener: (fn) => (hooks.installed = fn) }
  },
  storage: {
    sync: storageArea(settings),
    local: localArea,
    onChanged: { addListener: (fn) => (hooks.changed = fn) }
  },
  tabs: {
    create: async (opts) => {
      tabsCreated.push(opts);
      return { id: 99 };
    }
  },
  action: { onClicked: { addListener() {} } },
  contextMenus: {
    removeAll: (cb) => cb && cb(),
    create: (opts, cb) => {
      created.push(opts);
      if (cb) cb();
    },
    onClicked: { addListener: (fn) => (hooks.menu = fn) }
  },
  commands: { onCommand: { addListener() {} } }
};
for (const level of ["log", "warn", "error", "info"]) {
  const orig = console[level];
  console[level] = (...args) => {
    logs.push(args.map(String).join(" "));
    if (level === "error") orig(...args);
  };
}

const bg = require("../../bili-index-translate/background.js");
const core = require("../../bili-index-translate/bg/core.js");
const V = require("../../bili-index-translate/vocab.js");
const vocabBg = require("../../bili-index-translate/bg/vocab.js");

const EXT_PAGE = { id: "ext-id", url: "chrome-extension://ext-id/vocabulary.html" };
const tab = (id) => ({ id: "ext-id", url: "https://www.bilibili.com/", tab: { id, windowId: 9 } });
const FORBIDDEN = { ok: false, status: 0, body: "Forbidden sender" };

function send(msg, sender) {
  return new Promise((resolve) => {
    const ret = hooks.message(msg, sender, resolve);
    if (ret === false) return; // 已同步回复
  });
}
const toggle = (entry, sender = tab(5)) => send({ type: "BILI_VOCAB_TOGGLE", entry }, sender);
const del = (ids, sender = EXT_PAGE) => send({ type: "BILI_VOCAB_DELETE", ids }, sender);
const clear = (sender = EXT_PAGE) => send({ type: "BILI_VOCAB_CLEAR" }, sender);

const sentence = (text, extra = {}) => ({ ...V.forSentence(text, "译：" + text, "en-US", "中文"), ...extra });
const stored = () => local.vocabulary;
const texts = () => stored().entries.map((e) => e.text);

function reset(value) {
  for (const k of Object.keys(local)) delete local[k];
  if (value !== undefined) local.vocabulary = value;
  setCalls = 0;
  failSets = 0;
  jitter = true;
  logs.length = 0;
}

test("星标: 加入一条, 再切换一次移除; 存的格式是 { schemaVersion: 2, entries }, 后台生成 id 和时间", async () => {
  reset();
  const before = Date.now();
  const r1 = await toggle(sentence("Hello world"));
  assert.deepEqual(r1, { ok: true, action: "added", count: 1 });
  assert.equal(stored().schemaVersion, 2);
  const [e] = stored().entries;
  assert.equal(e.kind, "sentence");
  assert.equal(e.text, "Hello world");
  assert.equal(e.translation, "译：Hello world");
  assert.equal(e.targetLanguage, "中文");
  assert.match(e.id, /^[0-9a-f]{32}$/);
  assert.ok(Date.parse(e.addedAt) >= before - 1000 && Date.parse(e.addedAt) <= Date.now() + 1000);
  assert.deepEqual(V.parseStore(stored()).entries, [e]); // 读得回来

  // 同一条 (忽略大小写和空白) 再点一次是移除
  const r2 = await toggle(sentence("  hello   WORLD "));
  assert.deepEqual(r2, { ok: true, action: "removed", count: 0 });
  assert.deepEqual(stored(), { schemaVersion: 2, entries: [] });
});

test("星标: 页面传来的 id, 时间, 网址, 页面标题都不会被存下", async () => {
  reset();
  await toggle({
    ...sentence("Keep only fields"),
    id: "forged",
    addedAt: "1999-01-01T00:00:00Z",
    url: "https://example.com/private?token=1",
    pageTitle: "Private page",
    tabId: 5
  });
  const [e] = stored().entries;
  assert.notEqual(e.id, "forged");
  assert.notEqual(e.addedAt, "1999-01-01T00:00:00.000Z");
  const json = JSON.stringify(stored());
  assert.ok(!json.includes("example.com") && !json.includes("Private page") && !json.includes("tabId"));
  assert.deepEqual(Object.keys(e).sort(), [
    "addedAt", "collocations", "exampleSource", "exampleTarget", "id", "kind", "meaning", "memoryAid", "nuance",
    "partOfSpeech", "reading", "register", "review", "sourceLanguage", "targetLanguage", "text", "translation", "contexts"
  ].sort());
});

test("星标: 学习卡片存完整词卡", async () => {
  reset();
  const card = {
    term: "run up", reading: "rʌn ʌp", pos: "phrasal verb", register: "informal", meaning: "to accumulate (a bill)",
    nuance: "stronger than 'add'", memoryAid: "stairs", collocations: ["run up a bill"], example: { source: "She ran up a bill.", target: "她欠了账单。" }
  };
  const r = await toggle(V.forStudyCard(card, { sourceLang: "en-US" }, "中文"));
  assert.equal(r.ok, true);
  const [e] = stored().entries;
  assert.deepEqual(
    { ...e, id: "x", addedAt: "t" },
    {
      id: "x", kind: "word", text: "run up", translation: "", reading: "rʌn ʌp", partOfSpeech: "phrasal verb", register: "informal",
      meaning: "to accumulate (a bill)", nuance: "stronger than 'add'", memoryAid: "stairs", exampleSource: "She ran up a bill.",
      exampleTarget: "她欠了账单。", sourceLanguage: "en-US", targetLanguage: "中文", collocations: ["run up a bill"], addedAt: "t",
      contexts: [], review: { right: 0, wrong: 0, lastAt: "" }
    }
  );
});

test("串行写入: 多个标签页同时点星标, 每一次都保存下来 (读写之间有随机延迟)", async () => {
  reset();
  const n = 30;
  const results = await Promise.all(Array.from({ length: n }, (_, i) => toggle(sentence("concurrent " + i), tab(10 + (i % 4)))));
  assert.ok(results.every((r) => r.ok && r.action === "added"));
  assert.equal(stored().entries.length, n);
  assert.deepEqual([...texts()].sort(), Array.from({ length: n }, (_, i) => "concurrent " + i).sort());
  assert.deepEqual(results.map((r) => r.count).sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i + 1), "每次回复的条数依次递增: 读-改-写一个接一个");
  assert.equal(new Set(stored().entries.map((e) => e.id)).size, n);
});

test("串行写入: 加入, 删除和清空混在一起并发, 结果等于按到达顺序一个接一个执行", async () => {
  reset();
  const a = await toggle(sentence("a"));
  const b = await toggle(sentence("b"));
  const idA = stored().entries.find((e) => e.text === "a").id;
  assert.equal(a.ok && b.ok, true);
  const out = await Promise.all([toggle(sentence("c")), del([idA]), toggle(sentence("d"), tab(6)), toggle(sentence("b"), tab(7))]);
  assert.deepEqual(out.map((r) => r.ok), [true, true, true, true]);
  assert.deepEqual(texts(), ["d", "c"]); // a 被删, b 被再点一次移除, c d 依次加在前面
  const out2 = await Promise.all([toggle(sentence("e")), clear(), toggle(sentence("f"))]);
  assert.deepEqual(out2.map((r) => r.ok), [true, true, true]);
  assert.deepEqual(texts(), ["f"]);
});

test("一次写入失败 (存储报错) 不挡住后面的写入, 原数据不变", async () => {
  reset();
  await toggle(sentence("kept"));
  failSets = 1;
  const failed = await toggle(sentence("lost"));
  assert.deepEqual(failed, { ok: false, reason: "failed" });
  assert.deepEqual(texts(), ["kept"]);
  const next = await toggle(sentence("after"));
  assert.equal(next.ok, true);
  assert.deepEqual(texts(), ["after", "kept"]);
});

test("上限: 5000 条时加入被拒绝 (full) 且不写存储; 移除仍然可以", async () => {
  const entries = Array.from({ length: 5000 }, (_, i) => V.makeEntry(V.forSentence("s" + i, "t", "", "中文"), "id" + i, "2026-01-01T00:00:00.000Z"));
  reset(V.makeStore(entries));
  const refused = await toggle(sentence("one too many"));
  assert.deepEqual(refused, { ok: false, reason: "full", count: 5000 });
  assert.equal(setCalls, 0);
  assert.equal(stored().entries.length, 5000);

  const removed = await toggle(sentence("s7", { translation: "" }));
  assert.deepEqual(removed, { ok: true, action: "removed", count: 4999 });
  const added = await toggle(sentence("one more"));
  assert.deepEqual(added, { ok: true, action: "added", count: 5000 });
  assert.equal((await toggle(sentence("again"))).reason, "full");
});

test("更新版本的数据 (schemaVersion 更大) 只读: 切换, 删除, 清空都拒绝 (readOnly), 存储原封不动", async () => {
  const future = {
    schemaVersion: 3,
    futureField: { a: 1 },
    entries: [{ id: "aaa", kind: "word", text: "tree", meaning: "a plant", targetLanguage: "中文", addedAt: "2026-11-01T00:00:00+00:00", newThing: 5 }]
  };
  reset(future);
  const snapshot = JSON.stringify(future);
  assert.deepEqual(await toggle(sentence("new")), { ok: false, reason: "readOnly" });
  assert.deepEqual(await toggle({ kind: "word", text: "tree", targetLanguage: "中文" }), { ok: false, reason: "readOnly" });
  assert.deepEqual(await del(["aaa"]), { ok: false, reason: "readOnly" });
  assert.deepEqual(await clear(), { ok: false, reason: "readOnly" });
  assert.equal(setCalls, 0);
  assert.equal(local.vocabulary, future, "same object, never replaced");
  assert.equal(JSON.stringify(local.vocabulary), snapshot);
});

test("读不懂的数据: 一律拒绝 (unreadable), 绝不覆盖原数据", async () => {
  const bad = [
    [],
    42,
    "garbage",
    {},
    { entries: [] },
    { schemaVersion: "one", entries: [] },
    { schemaVersion: 1, entries: {} },
    { schemaVersion: 1, entries: [{ id: "1", kind: "nonsense", text: "x", addedAt: "2026-01-01T00:00:00Z" }] },
    { schemaVersion: 1, entries: [{ id: "1", kind: "word", text: 7, addedAt: "2026-01-01T00:00:00Z" }] },
    { schemaVersion: 1, entries: [null] }
  ];
  for (const value of bad) {
    reset(value);
    const snapshot = JSON.stringify(value);
    for (const out of [await toggle(sentence("new")), await del(["1"]), await clear()]) {
      assert.deepEqual(out, { ok: false, reason: "unreadable" }, snapshot);
    }
    assert.equal(setCalls, 0, snapshot);
    assert.equal(local.vocabulary, value, "same object, never replaced");
    assert.equal(JSON.stringify(local.vocabulary), snapshot);
  }
});

test("删除所选: 按 id 删, 不认识的 id 忽略; 什么都没删到时不写存储; 参数不对被拒绝 (invalid)", async () => {
  reset();
  for (const t of ["a", "b", "c"]) await toggle(sentence(t));
  const ids = Object.fromEntries(stored().entries.map((e) => [e.text, e.id]));
  setCalls = 0;
  assert.deepEqual(await del(["nope"]), { ok: true, removed: 0, count: 3 });
  assert.equal(setCalls, 0);
  assert.deepEqual(await del([ids.a, ids.c, "nope", 5]), { ok: true, removed: 2, count: 1 });
  assert.deepEqual(texts(), ["b"]);
  for (const bad of [undefined, null, "id", [], [5]]) assert.deepEqual(await del(bad), { ok: false, reason: "invalid" });
  assert.deepEqual(texts(), ["b"]);
});

test("清空: 空的书不写存储; 有内容时写成空的 { schemaVersion: 2, entries: [] }", async () => {
  reset();
  assert.deepEqual(await clear(), { ok: true, removed: 0, count: 0 });
  assert.equal(setCalls, 0);
  await toggle(sentence("x"));
  await toggle(sentence("y"));
  assert.deepEqual(await clear(), { ok: true, removed: 2, count: 0 });
  assert.deepEqual(stored(), { schemaVersion: 2, entries: [] });
});

test("星标参数不对: 没有原文, 没有类型, 不是对象都拒绝 (invalid), 不写存储", async () => {
  reset();
  for (const entry of [undefined, null, "text", {}, { kind: "word" }, { kind: "word", text: "  " }, { kind: "other", text: "x" }, { text: "x" }]) {
    assert.deepEqual(await toggle(entry), { ok: false, reason: "invalid" });
  }
  assert.equal(setCalls, 0);
});

test("来源校验: 切换只接受标签页里的页面脚本, 删除和清空只接受扩展页面; 被拒绝时没有任何存储读写", async () => {
  reset();
  await toggle(sentence("seed"));
  const idSeed = stored().entries[0].id;
  setCalls = 0;
  let reads = 0;
  const get = localArea.get;
  localArea.get = (...a) => (reads++, get(...a));
  try {
    const foreignPage = { id: "other-id", url: "chrome-extension://ext-id/vocabulary.html" };
    const foreignTab = { id: "other-id", url: "https://www.bilibili.com/", tab: { id: 5, windowId: 9 } };
    const noId = { url: "chrome-extension://ext-id/vocabulary.html", tab: { id: 5, windowId: 9 } };
    const cases = [
      [{ type: "BILI_VOCAB_TOGGLE", entry: sentence("x") }, [EXT_PAGE, foreignPage, foreignTab, noId, undefined, { id: "ext-id", url: "https://x/", tab: {} }]],
      [{ type: "BILI_VOCAB_DELETE", ids: [idSeed] }, [tab(5), foreignPage, foreignTab, noId, undefined, { id: "ext-id", url: "https://evil.example/" }]],
      [{ type: "BILI_VOCAB_CLEAR" }, [tab(5), foreignPage, foreignTab, noId, undefined, { id: "ext-id", url: "https://evil.example/" }]],
      [{ type: "BILI_VOCAB_RESET" }, [tab(5), foreignPage, foreignTab, noId, undefined, { id: "ext-id", url: "https://evil.example/" }]]
    ];
    for (const [msg, senders] of cases) {
      for (const sender of senders) {
        let sync = false;
        const out = await new Promise((resolve) => {
          const ret = hooks.message(msg, sender, (r) => {
            sync = true;
            resolve(r);
          });
          assert.equal(ret, false, msg.type + " 被拒绝时同步回复");
        });
        assert.equal(sync, true);
        assert.deepEqual(out, FORBIDDEN, msg.type);
      }
    }
    assert.equal(reads, 0);
    assert.equal(setCalls, 0);
    assert.deepEqual(texts(), ["seed"]);
  } finally {
    localArea.get = get;
  }
  // 正确的来源照常处理
  assert.equal((await toggle(sentence("ok"), tab(1))).ok, true);
  assert.equal((await del([idSeed], EXT_PAGE)).ok, true);
  assert.equal((await clear(EXT_PAGE)).ok, true);
});

test("日志里没有词条内容, 只有结果", async () => {
  reset({ schemaVersion: 3, entries: [] });
  await toggle(sentence("SECRET-SENTENCE"));
  reset();
  await toggle(sentence("SECRET-SENTENCE"));
  failSets = 1;
  await toggle(sentence("SECRET-OTHER"));
  await del(["SECRET-ID"]);
  await clear();
  reset("SECRET-GARBAGE");
  await toggle(sentence("SECRET-AGAIN"));
  assert.ok(logs.length > 0, "拒绝和失败有日志");
  assert.ok(logs.every((l) => !l.includes("SECRET")), logs.join("\n"));
});

test("storage.onChanged: 只有生词本变了时不清翻译缓存 (星标不该让缓存失效), 别的键变了照旧清", () => {
  core.volatileTranslateCache.set("k", { ok: true });
  hooks.changed({ vocabulary: { newValue: {} } }, "local");
  assert.equal(core.volatileTranslateCache.size, 1);
  hooks.changed({ vocabulary: {}, annotateKnown: {} }, "local");
  assert.equal(core.volatileTranslateCache.size, 1);
  hooks.changed({ vocabulary: {}, glossary: {} }, "local");
  assert.equal(core.volatileTranslateCache.size, 0);
  core.volatileTranslateCache.set("k", { ok: true });
  hooks.changed({ vocabulary: {} }, "sync");
  assert.equal(core.volatileTranslateCache.size, 0);
});

test("右键菜单: 有 \"打开生词本\", 标题跟随界面语言, 点击打开生词本页面 (没有 tab 也行)", async () => {
  assert.deepEqual(core.MENUS.find(([id]) => id === "bili-open-vocabulary"), ["bili-open-vocabulary", "menu.vocabulary", ["page", "selection", "action"]]);
  for (const k of Object.keys(settings)) delete settings[k];
  settings.uiLang = "zh-CN";
  created.length = 0;
  hooks.installed();
  for (let i = 0; i < 50 && created.length < core.MENUS.length; i++) await new Promise((r) => setTimeout(r, 5));
  const item = created.find((c) => c.id === "bili-open-vocabulary");
  assert.deepEqual(item, { id: "bili-open-vocabulary", title: "打开 Bili 生词本", contexts: ["page", "selection", "action"] });
  assert.deepEqual(created.find((c) => c.id === "bili-translate-selection").contexts, ["selection"], "原有的菜单仍是单个上下文");
  assert.equal(bg.menuTitles()["bili-open-vocabulary"], "打开 Bili 生词本");

  tabsCreated.length = 0;
  hooks.menu({ menuItemId: "bili-open-vocabulary" }, undefined);
  hooks.menu({ menuItemId: "bili-open-vocabulary" }, { id: 3, url: "https://x/" });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(tabsCreated, [{ url: "chrome-extension://ext-id/vocabulary.html" }, { url: "chrome-extension://ext-id/vocabulary.html" }]);
  delete settings.uiLang;
});

test("bg/vocab.js 导出写入函数, 不直接碰 chrome.storage.sync", async () => {
  assert.deepEqual(Object.keys(vocabBg).sort(), [
    "vocabAdd", "vocabAddContext", "vocabAddSense", "vocabClear", "vocabDelete", "vocabIdle", "vocabImport", "vocabRemoveSense", "vocabReset", "vocabReview", "vocabToggle", "vocabUpgrade"
  ]);
  reset();
  await toggle(sentence("sync check"));
  await vocabBg.vocabIdle();
  assert.deepEqual(Object.keys(settings).filter((k) => k === "vocabulary"), []);
});

const resetBook = (sender = EXT_PAGE) => send({ type: "BILI_VOCAB_RESET" }, sender);
const backupKeys = () => Object.keys(local).filter((k) => k.startsWith(V.BACKUP_PREFIX)).sort();

test("读不懂的数据: 备份原数据并重新开始, 原值原样留在新的备份键里, 之后可以正常加词", async () => {
  for (const value of [[], "garbage", { entries: [] }, { schemaVersion: 1, entries: [null] }]) {
    reset(value);
    const snapshot = JSON.stringify(value);
    const out = await resetBook();
    assert.equal(out.ok, true, snapshot);
    assert.ok(out.backupKey.startsWith("vocabularyBackup-"), out.backupKey);
    assert.deepEqual(backupKeys(), [out.backupKey]);
    assert.equal(JSON.stringify(local[out.backupKey]), snapshot, "the unreadable value is kept as it was");
    assert.deepEqual(stored(), { schemaVersion: 2, entries: [] });
    assert.equal(setCalls, 1, "backup and empty book in one write");
    assert.equal((await toggle(sentence("after reset"))).ok, true);
    assert.deepEqual(texts(), ["after reset"]);
  }
});

test("备份键绝不覆盖已有的备份: 同一时刻的键已存在时换一个新键", async () => {
  reset("garbage");
  const realIso = Date.prototype.toISOString;
  Date.prototype.toISOString = () => "2026-01-01T00:00:00.000Z";
  try {
    local["vocabularyBackup-2026-01-01T00:00:00.000Z"] = "older backup";
    local["vocabularyBackup-2026-01-01T00:00:00.000Z-2"] = "another older backup";
    const out = await resetBook();
    assert.equal(out.backupKey, "vocabularyBackup-2026-01-01T00:00:00.000Z-3");
  } finally {
    Date.prototype.toISOString = realIso;
  }
  assert.equal(local["vocabularyBackup-2026-01-01T00:00:00.000Z"], "older backup");
  assert.equal(local["vocabularyBackup-2026-01-01T00:00:00.000Z-2"], "another older backup");
  assert.equal(local["vocabularyBackup-2026-01-01T00:00:00.000Z-3"], "garbage");
});

test("能读懂的数据和更新版本的数据不能重置 (notUnreadable), 不写存储", async () => {
  const readable = { schemaVersion: 1, entries: [] };
  const newer = { schemaVersion: 3, entries: [{ anything: true }] };
  for (const value of [undefined, readable, newer]) {
    reset(value);
    assert.deepEqual(await resetBook(), { ok: false, reason: "notUnreadable" });
    assert.equal(setCalls, 0);
    assert.equal(local.vocabulary, value);
    assert.deepEqual(backupKeys(), []);
  }
});

test("重置和其他写入共用同一个串行队列: 紧接着重置发出的星标落在空白的新书里", async () => {
  reset({ schemaVersion: 1, entries: [null] });
  const [r, t] = await Promise.all([resetBook(), toggle(sentence("queued after reset"))]);
  assert.equal(r.ok, true);
  assert.equal(t.ok, true, "the star waited for the reset instead of reading the unreadable data");
  assert.deepEqual(texts(), ["queued after reset"]);
});


// ---- 第 2 版: 迁移快照和新消息 -------------------------------------------------------------------

const v1Book = () => ({
  schemaVersion: 1,
  entries: [
    { id: "w1", kind: "word", text: "key", meaning: "钥匙", sourceLanguage: "en", targetLanguage: "中文", addedAt: "2026-01-01T00:00:00Z" },
    { id: "s1", kind: "sentence", text: "Hello", translation: "你好", targetLanguage: "中文", addedAt: "2026-01-02T00:00:00Z" }
  ]
});
const snapshotKeys = () => Object.keys(local).filter((k) => k.startsWith("vocabularyBackup-v1-")).sort();
const wordDraft = (text, over = {}) => ({ ...V.forStudyCard({ term: text, meaning: "m-" + text }, { sourceLang: "en" }, "中文"), ...over });
const CONTEXT = { text: "She unlocked the door with her key.", start: 29, end: 32, evidence: ["unlocked the door"] };
const add = (entry, context, sender = tab(5)) => send({ type: "BILI_VOCAB_ADD", entry, context }, sender);
const addSense = (entry, context, sender = tab(5)) => send({ type: "BILI_VOCAB_ADD_SENSE", entry, context }, sender);
const addContext = (id, context, sender = tab(5)) => send({ type: "BILI_VOCAB_ADD_CONTEXT", id, context }, sender);
const review = (id, correct, sender = EXT_PAGE) => send({ type: "BILI_VOCAB_REVIEW", id, correct }, sender);
const upgrade = (extra = {}, sender = EXT_PAGE) => send({ type: "BILI_VOCAB_UPGRADE", ...extra }, sender);

test("迁移: 第一次把第 1 版写成第 2 版时, 同一次 set 里留下 vocabularyBackup-v1-<时间>, 原值原样", async () => {
  const original = v1Book();
  const snapshot = JSON.stringify(original);
  reset(original);
  const out = await toggle(sentence("brand new"));
  assert.equal(out.ok, true);
  assert.equal(setCalls, 1, "新数据和副本在同一次 set 里");
  assert.equal(stored().schemaVersion, 2);
  assert.deepEqual(texts(), ["brand new", "Hello", "key"]);
  const keys = snapshotKeys();
  assert.equal(keys.length, 1);
  assert.match(keys[0], /^vocabularyBackup-v1-\d{4}-\d\d-\d\dT[\d:.]+Z$/);
  assert.equal(out.backupKey, keys[0]);
  assert.equal(JSON.stringify(local[keys[0]]), snapshot, "副本就是第 1 版原值");
  // 之后已经是第 2 版, 不再留副本
  await toggle(sentence("another"));
  assert.equal(snapshotKeys().length, 1);
  assert.equal(setCalls, 2);
});

test("迁移: 什么都没改的操作 (删不存在的 id、点句子也没写) 不升级, 不留副本; 空的第 1 版书直接写第 2 版不留副本", async () => {
  reset(v1Book());
  assert.deepEqual(await del(["nope"]), { ok: true, removed: 0, count: 2 });
  assert.equal(setCalls, 0);
  assert.equal(stored().schemaVersion, 1);
  assert.deepEqual(snapshotKeys(), []);

  reset({ schemaVersion: 1, entries: [] });
  assert.equal((await toggle(sentence("first"))).ok, true);
  assert.equal(stored().schemaVersion, 2);
  assert.deepEqual(snapshotKeys(), []);
});

test("迁移: 副本的键已存在就加 -2、-3, 绝不覆盖", async () => {
  reset(v1Book());
  const realIso = Date.prototype.toISOString;
  Date.prototype.toISOString = () => "2026-01-01T00:00:00.000Z";
  try {
    local["vocabularyBackup-v1-2026-01-01T00:00:00.000Z"] = "older";
    local["vocabularyBackup-v1-2026-01-01T00:00:00.000Z-2"] = "older 2";
    const out = await toggle(sentence("x"));
    assert.equal(out.backupKey, "vocabularyBackup-v1-2026-01-01T00:00:00.000Z-3");
  } finally {
    Date.prototype.toISOString = realIso;
  }
  assert.equal(local["vocabularyBackup-v1-2026-01-01T00:00:00.000Z"], "older");
  assert.equal(local["vocabularyBackup-v1-2026-01-01T00:00:00.000Z-2"], "older 2");
  assert.equal(local["vocabularyBackup-v1-2026-01-01T00:00:00.000Z-3"].entries.length, 2);
});

test("迁移: set 因配额失败 (模拟一次) 时什么都不写, 返回 noRoomForUpgrade; 书还是第 1 版, 下一次照常", async () => {
  const original = v1Book();
  reset(original);
  failSets = 1;
  const out = await toggle(sentence("lost"));
  assert.deepEqual(out, { ok: false, reason: "noRoomForUpgrade" });
  assert.equal(local.vocabulary, original, "同一个对象, 没被替换");
  assert.deepEqual(snapshotKeys(), []);
  assert.equal(setCalls, 0);
  // 配额恢复后, 同样的操作成功并留下副本
  const next = await toggle(sentence("kept"));
  assert.equal(next.ok, true);
  assert.equal(stored().schemaVersion, 2);
  assert.equal(snapshotKeys().length, 1);
  // 第 2 版的书失败只是普通的 failed
  failSets = 1;
  assert.deepEqual(await toggle(sentence("plain failure")), { ok: false, reason: "failed" });
});

test("BILI_VOCAB_UPGRADE: 默认和别的写入一样留副本; skipSnapshot:true 不留副本; 已经是第 2 版不写; 配额失败同样 noRoomForUpgrade", async () => {
  reset(v1Book());
  failSets = 1;
  assert.deepEqual(await upgrade(), { ok: false, reason: "noRoomForUpgrade" });
  assert.equal(stored().schemaVersion, 1);
  failSets = 1;
  const skipped = await upgrade({ skipSnapshot: true });
  assert.deepEqual(skipped, { ok: false, reason: "failed" }, "不带副本时失败就是 failed");
  assert.equal(stored().schemaVersion, 1);

  const direct = await upgrade({ skipSnapshot: true });
  assert.deepEqual(direct, { ok: true, upgraded: true, count: 2 });
  assert.equal(stored().schemaVersion, 2);
  assert.deepEqual(snapshotKeys(), []);
  assert.deepEqual(await upgrade(), { ok: true, upgraded: false, count: 2 });

  reset(v1Book());
  const kept = await upgrade({ skipSnapshot: "yes" });
  assert.equal(kept.ok && kept.upgraded, true);
  assert.equal(snapshotKeys().length, 1, "只有 skipSnapshot === true 才不留副本");
  assert.equal(setCalls, 1);
});

test("BILI_VOCAB_UPGRADE: 更高版本和读不懂的数据拒绝, 不写", async () => {
  const newer = { schemaVersion: 3, entries: [] };
  reset(newer);
  assert.deepEqual(await upgrade(), { ok: false, reason: "readOnly" });
  reset("garbage");
  assert.deepEqual(await upgrade({ skipSnapshot: true }), { ok: false, reason: "unreadable" });
  assert.equal(setCalls, 0);
});

test("BILI_VOCAB_ADD: 没有相容条目才新增 (带原句); 已有就 exists 且不写; 句子和坏参数 invalid", async () => {
  reset();
  const first = await add(wordDraft("key"), CONTEXT);
  assert.equal(first.ok, true);
  assert.equal(first.action, "added");
  assert.match(first.id, /^[0-9a-f]{32}$/);
  assert.equal(first.count, 1);
  const [e] = stored().entries;
  assert.equal(e.id, first.id);
  assert.equal(e.contexts.length, 1);
  assert.deepEqual({ ...e.contexts[0], addedAt: "t" }, { ...CONTEXT, addedAt: "t" });
  assert.deepEqual(e.review, { right: 0, wrong: 0, lastAt: "" });

  setCalls = 0;
  const again = await add(wordDraft("KEY", { sourceLanguage: "" }));
  assert.deepEqual(again, { ok: true, action: "exists", ids: [first.id], count: 1 });
  assert.equal(setCalls, 0);
  // 德语的 key 是另一个词
  assert.equal((await add(wordDraft("key", { sourceLanguage: "de" }))).action, "added");

  for (const [entry, context] of [
    [V.forSentence("A sentence", "x", "en", "中文"), undefined],
    [undefined, undefined],
    [wordDraft("a"), { text: "abc", start: 2, end: 1, evidence: [] }],
    [wordDraft("a"), "context"],
    [wordDraft("a"), { text: "x".repeat(601), start: 0, end: 1 }],
    [wordDraft("a"), { text: "abc", start: 0, end: 1, evidence: ["1", "2", "3", "4"] }]
  ]) {
    assert.deepEqual(await add(entry, context), { ok: false, reason: "invalid" });
  }
  assert.equal(stored().entries.length, 2);
});

test("BILI_VOCAB_ADD_SENSE: 另存一个义项; 释义相同返回 exists; 之后两个义项都在, 分别可删", async () => {
  reset();
  const first = await add(wordDraft("key", { meaning: "钥匙" }));
  const second = await addSense(wordDraft("key", { meaning: "关键的" }), CONTEXT);
  assert.equal(second.action, "added");
  assert.notEqual(second.id, first.id);
  assert.deepEqual(await addSense(wordDraft("key", { meaning: " 钥匙 " })), { ok: true, action: "exists", ids: [first.id], count: 2 });
  assert.equal(stored().entries.length, 2);
  assert.deepEqual((await del([second.id])).removed, 1);
  assert.deepEqual(stored().entries.map((e) => e.id), [first.id]);
  assert.deepEqual(await addSense(V.forSentence("s", "t", "", "中文")), { ok: false, reason: "invalid" });
});

test("BILI_VOCAB_ADD_CONTEXT: added / exists / 满 5 条 / missing / invalid", async () => {
  reset();
  const { id } = await add(wordDraft("key"));
  assert.deepEqual(await addContext(id, CONTEXT), { ok: true, action: "added", count: 1 });
  assert.deepEqual(await addContext(id, { ...CONTEXT, text: "  she unlocked the door with her KEY. " , start: 30, end: 33 }), { ok: true, action: "exists", count: 1 });
  assert.deepEqual(await addContext("nope", CONTEXT), { ok: false, reason: "missing" });
  for (const bad of [undefined, null, { text: "a", start: 1, end: 1 }, { text: "abc", start: 0, end: 9 }]) {
    assert.deepEqual(await addContext(id, bad), { ok: false, reason: "invalid" });
  }
  for (const bad of [undefined, "", 5, {}]) assert.deepEqual(await addContext(bad, CONTEXT), { ok: false, reason: "invalid" });
  for (let i = 1; i < 5; i++) assert.equal((await addContext(id, { text: "Another key " + i, start: 8, end: 11 })).action, "added");
  setCalls = 0;
  assert.deepEqual(await addContext(id, { text: "The sixth key.", start: 10, end: 13 }), { ok: false, reason: "contextsFull", count: 1 });
  assert.equal(setCalls, 0);
  assert.equal(stored().entries[0].contexts.length, 5);
  assert.deepEqual(stored().entries[0].contexts.map((c) => c.evidence.length), [1, 0, 0, 0, 0]);
});

test("BILI_VOCAB_REVIEW: 记一次答对或答错和时间; 参数不对 invalid; 找不到 missing", async () => {
  reset();
  const { id } = await add(wordDraft("key"));
  const r1 = await review(id, true);
  assert.equal(r1.ok, true);
  assert.deepEqual({ ...r1.review, lastAt: "t" }, { right: 1, wrong: 0, lastAt: "t" });
  assert.ok(Math.abs(Date.parse(r1.review.lastAt) - Date.now()) < 5000);
  const r2 = await review(id, false);
  assert.deepEqual({ ...r2.review, lastAt: "t" }, { right: 1, wrong: 1, lastAt: "t" });
  assert.deepEqual(stored().entries[0].review, r2.review);
  assert.deepEqual(await review("nope", true), { ok: false, reason: "missing" });
  for (const [i, c] of [[id, "yes"], [id, undefined], [id, 1], ["", true], [5, true], [undefined, true]]) assert.deepEqual(await review(i, c), { ok: false, reason: "invalid" });
});

const reviewAttempt = (attemptId, id = "w1", correct = true) =>
  send({ type: "BILI_VOCAB_REVIEW", id, correct, attemptId }, EXT_PAGE);
const v2Book = () => V.makeStore(V.parseStore(v1Book()).entries);

test("复习回执: 写失败不算成功; 队列里的同次重试只记一次, 另一次照常计分", async () => {
  reset(v2Book());
  failSets = 1;
  const [failed, retried, replay, other] = await Promise.all([
    reviewAttempt("retry"),
    reviewAttempt("retry"),
    reviewAttempt("retry"),
    reviewAttempt("other", "w1", false)
  ]);
  assert.deepEqual(failed, { ok: false, reason: "failed" });
  assert.equal(retried.ok, true);
  assert.equal(retried.deduplicated, undefined);
  assert.equal(retried.review.right, 1);
  assert.deepEqual(replay, { ...retried, deduplicated: true });
  assert.equal(other.review.wrong, 1);
  assert.equal(stored().entries.find((e) => e.id === "w1").review.right, 1);
  assert.equal(setCalls, 2);
});

test("复习回执: 迁移副本配额失败后用原标识重试, 副本与计分同时写入", async () => {
  const old = v1Book();
  reset(old);
  failSets = 1;
  assert.deepEqual(await reviewAttempt("upgrade"), { ok: false, reason: "noRoomForUpgrade" });
  assert.deepEqual(local, { vocabulary: v1Book() });
  const retry = await reviewAttempt("upgrade");
  assert.equal(retry.ok, true);
  assert.equal(retry.review.right, 1);
  assert.deepEqual(local[retry.backupKey], old);
  assert.equal((await reviewAttempt("upgrade")).deduplicated, true);
  assert.equal(setCalls, 1);
});

test("复习回执: 其他写入或后台重启后重送不重复计分; 不给已删除的词条报成功", async (t) => {
  reset(v2Book());
  const msg = { id: "w1", correct: true, attemptId: "survive" };
  const first = await vocabBg.vocabReview(msg);
  await addContext("w1", CONTEXT);
  // A new MV3 service worker has the same local storage but none of the old module's in-memory state.
  const bgPath = require.resolve("../../bili-index-translate/bg/vocab.js");
  const previous = require.cache[bgPath];
  t.after(() => { require.cache[bgPath] = previous; });
  delete require.cache[bgPath];
  const nextWorker = require(bgPath);
  assert.deepEqual(await nextWorker.vocabReview(msg), { ...first, deduplicated: true });
  assert.equal(setCalls, 2);
  await nextWorker.vocabDelete({ ids: ["w1"] });
  assert.deepEqual(await nextWorker.vocabReview(msg), { ok: false, reason: "missing" });
  assert.equal(stored().reviewReceipts, undefined);
  assert.equal(setCalls, 3);
});

test("复习回执: 不同题或不同答案不能冒用同次成功; 非法标识不写入", async () => {
  reset(v2Book());
  const invalid = { ok: false, reason: "invalid" };
  assert.equal((await reviewAttempt("bound")).ok, true);
  assert.deepEqual(await reviewAttempt("bound", "s1"), invalid);
  assert.deepEqual(await reviewAttempt("bound", "w1", false), invalid);
  for (const token of [null, true, 42, "", "  ", "x".repeat(129)]) assert.deepEqual(await reviewAttempt(token), invalid);
  assert.equal(setCalls, 1);
});

test("复习回执: 可选元数据损坏不阻塞生词本; 后续写入失败不污染旧回执", async () => {
  reset({ ...v2Book(), reviewReceipts: [null, { id: "w1", correct: "yes", attemptId: "first" }] });
  assert.equal((await reviewAttempt("first")).review.right, 1);
  const snapshot = JSON.stringify(stored());
  failSets = 1;
  assert.deepEqual(await reviewAttempt("second"), { ok: false, reason: "failed" });
  assert.equal(JSON.stringify(stored()), snapshot);
  assert.equal((await reviewAttempt("first")).deduplicated, true);
  assert.equal((await reviewAttempt("second")).review.right, 2);
  assert.equal(setCalls, 2);
});

test("复习回执: 本地只保留最近 128 条; 不写进备份, 清空后不留回执", async () => {
  reset(v2Book());
  jitter = false;
  for (let i = 0; i < 130; i++) assert.equal((await reviewAttempt("try-" + i)).ok, true);
  assert.equal(stored().reviewReceipts.length, 128);
  assert.deepEqual(stored().reviewReceipts[0], { id: "w1", correct: true, attemptId: "try-2" });
  assert.equal((await reviewAttempt("try-2")).deduplicated, true);
  assert.equal((await reviewAttempt("try-129")).review.right, 130);
  assert.equal(setCalls, 130);
  assert.doesNotMatch(JSON.stringify(V.makeBackup(stored().entries, "extension")), /reviewReceipts|try-129/);
  await clear();
  assert.deepEqual(stored(), V.makeStore([]));
});

test("新消息走同一个串行队列: 并发的加词、加原句、复习都不丢更新", async () => {
  reset();
  const { id } = await add(wordDraft("key"));
  const out = await Promise.all([
    addContext(id, { text: "One key.", start: 4, end: 7 }),
    review(id, true),
    add(wordDraft("lock")),
    addContext(id, { text: "Two key.", start: 4, end: 7 }),
    review(id, false),
    addSense(wordDraft("key", { meaning: "关键的" }))
  ]);
  assert.ok(out.every((r) => r.ok), JSON.stringify(out));
  const key = stored().entries.find((e) => e.id === id);
  assert.equal(key.contexts.length, 2);
  assert.deepEqual({ ...key.review, lastAt: "" }, { right: 1, wrong: 1, lastAt: "" });
  assert.equal(stored().entries.length, 3);
});

test("新消息遇到更高版本 (3) 和读不懂的数据: 拒绝, 不写", async () => {
  for (const [value, reason] of [[{ schemaVersion: 3, entries: [] }, "readOnly"], [{ schemaVersion: 2, entries: [{ id: "x" }] }, "unreadable"]]) {
    reset(value);
    for (const out of [await add(wordDraft("a")), await addSense(wordDraft("a")), await addContext("x", CONTEXT), await review("x", true), await upgrade()]) {
      assert.deepEqual(out, { ok: false, reason }, JSON.stringify(value));
    }
    assert.equal(setCalls, 0);
    assert.equal(local.vocabulary, value);
  }
});

test("5000 条上限: ADD 和 ADD_SENSE 返回 full 不写; 加原句和复习不受影响", async () => {
  const entries = Array.from({ length: 5000 }, (_, i) => V.makeEntry(wordDraft("w" + i), "id" + i, "2026-01-01T00:00:00.000Z"));
  reset(V.makeStore(entries));
  assert.deepEqual(await add(wordDraft("brand new")), { ok: false, reason: "full", count: 5000 });
  assert.deepEqual(await addSense(wordDraft("w1", { meaning: "another" })), { ok: false, reason: "full", count: 5000 });
  assert.equal(setCalls, 0);
  assert.equal((await addContext("id1", CONTEXT)).action, "added");
  assert.equal((await review("id1", true)).ok, true);
});

test("新消息的来源: 加词, 加义项, 加原句只接受标签页脚本; 复习和升级只接受扩展页面", async () => {
  reset();
  const { id } = await add(wordDraft("key"));
  setCalls = 0;
  const foreignPage = { id: "other-id", url: "chrome-extension://ext-id/vocabulary.html" };
  const foreignTab = { id: "other-id", url: "https://www.bilibili.com/", tab: { id: 5, windowId: 9 } };
  const cases = [
    [{ type: "BILI_VOCAB_ADD", entry: wordDraft("x") }, [EXT_PAGE, foreignPage, foreignTab, undefined]],
    [{ type: "BILI_VOCAB_ADD_SENSE", entry: wordDraft("x") }, [EXT_PAGE, foreignPage, foreignTab, undefined]],
    [{ type: "BILI_VOCAB_ADD_CONTEXT", id, context: CONTEXT }, [EXT_PAGE, foreignPage, foreignTab, undefined]],
    [{ type: "BILI_VOCAB_REMOVE_SENSE", id, entry: wordDraft("key") }, [EXT_PAGE, foreignPage, foreignTab, undefined]],
    [{ type: "BILI_VOCAB_REVIEW", id, correct: true }, [tab(5), foreignPage, foreignTab, undefined]],
    [{ type: "BILI_VOCAB_UPGRADE", skipSnapshot: true }, [tab(5), foreignPage, foreignTab, undefined]]
  ];
  for (const [msg, senders] of cases) {
    for (const sender of senders) {
      const out = await new Promise((resolve) => {
        const ret = hooks.message(msg, sender, resolve);
        assert.equal(ret, false, msg.type + " 被拒绝时同步回复");
      });
      assert.deepEqual(out, FORBIDDEN, msg.type);
    }
  }
  assert.equal(setCalls, 0);
  assert.equal(stored().entries.length, 1);
  assert.equal(stored().entries[0].contexts.length, 0);
});

const removeSense = (id, entry, sender = tab(5)) => send({ type: "BILI_VOCAB_REMOVE_SENSE", id, entry }, sender);

test("BILI_VOCAB_REMOVE_SENSE: 只删和卡片词头相容的那一条; 别的词、句子、不相容的来源语言 invalid; id 不存在 missing", async () => {
  reset();
  const a = await add(wordDraft("key", { meaning: "钥匙" }));
  const b = await addSense(wordDraft("key", { meaning: "关键的" }));
  const other = await add(wordDraft("door"));
  const german = await add(wordDraft("key", { sourceLanguage: "de" }));
  const sent1 = await toggle(sentence("key"));
  assert.equal(stored().entries.length, 5);
  const idOfSentence = stored().entries.find((e) => e.kind === "sentence").id;
  setCalls = 0;

  // 别的词、别语言的同形词、句子: 一概不删
  for (const id of [other.id, german.id, idOfSentence]) {
    assert.deepEqual(await removeSense(id, wordDraft("key")), { ok: false, reason: "invalid" });
  }
  assert.deepEqual(await removeSense("no-such-id", wordDraft("key")), { ok: false, reason: "missing" });
  assert.deepEqual(await removeSense(a.id, V.forSentence("key", "x", "en", "中文")), { ok: false, reason: "invalid" });
  assert.deepEqual(await removeSense("", wordDraft("key")), { ok: false, reason: "invalid" });
  assert.deepEqual(await removeSense(a.id, undefined), { ok: false, reason: "invalid" });
  assert.equal(setCalls, 0, "refusals write nothing");
  assert.equal(stored().entries.length, 5);

  // 相容的: 只删点的这一条, 另一个义项还在
  assert.deepEqual(await removeSense(a.id, wordDraft("KEY", { sourceLanguage: "" })), { ok: true, action: "removed", count: 4 });
  assert.equal(stored().entries.some((e) => e.id === a.id), false);
  assert.equal(stored().entries.some((e) => e.id === b.id), true);
  assert.equal(stored().entries.length, 4);
  assert.equal(sent1.ok, true);
});

test("BILI_VOCAB_REMOVE_SENSE 走同一个串行队列, 拒绝更高版本和读不懂的数据", async () => {
  reset();
  const a = await add(wordDraft("key", { meaning: "钥匙" }));
  const b = await addSense(wordDraft("key", { meaning: "关键的" }));
  const [r1, r2, r3] = await Promise.all([
    removeSense(a.id, wordDraft("key")),
    addSense(wordDraft("key", { meaning: "第三个" })),
    removeSense(b.id, wordDraft("key"))
  ]);
  assert.deepEqual([r1.ok, r2.ok, r3.ok], [true, true, true]);
  assert.deepEqual(stored().entries.map((e) => e.meaning), ["第三个"], "并发的写入没有互相覆盖");

  const newer = { schemaVersion: 3, entries: [] };
  reset(newer);
  assert.deepEqual(await removeSense("x", wordDraft("key")), { ok: false, reason: "readOnly" });
  reset("garbage");
  assert.deepEqual(await removeSense("x", wordDraft("key")), { ok: false, reason: "unreadable" });
  assert.equal(setCalls, 0);
});

// ---- BILI_VOCAB_IMPORT: 导入备份 (规划在队列里、对着当时存的数据重做, 只增不删) ----

const importBackup = (backup, sender = EXT_PAGE) => send({ type: "BILI_VOCAB_IMPORT", backup }, sender);
const backupFile = (entries, over = {}) => ({ ...V.makeBackup(entries, "extension 1.0", "2026-12-03T00:00:00.000Z"), ...over });
const bookOf = (entries) => V.makeStore(entries);

test("BILI_VOCAB_IMPORT: 只接受扩展页面, 被拒绝时没有任何存储读写", async () => {
  reset(bookOf([]));
  setCalls = 0;
  let reads = 0;
  const get = localArea.get;
  localArea.get = (...a) => (reads++, get(...a));
  try {
    const foreignPage = { id: "other-id", url: "chrome-extension://ext-id/vocabulary.html" };
    const noId = { url: "chrome-extension://ext-id/vocabulary.html", tab: { id: 5, windowId: 9 } };
    for (const sender of [tab(5), foreignPage, noId, undefined, { id: "ext-id", url: "https://evil.example/" }]) {
      const out = await new Promise((resolve) => {
        const ret = hooks.message({ type: "BILI_VOCAB_IMPORT", backup: backupFile([wordDraft("x")]) }, sender, resolve);
        assert.equal(ret, false);
      });
      assert.deepEqual(out, FORBIDDEN);
    }
    assert.equal(reads, 0);
    assert.equal(setCalls, 0);
  } finally {
    localArea.get = get;
  }
});

test("BILI_VOCAB_IMPORT: 导入空书得到全部新增, 保留原 id; 再导入一次 changed=false 且不写", async () => {
  reset();
  const sample = JSON.parse(require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../shared/vocab-backup-sample.json"), "utf8"));
  const out = await importBackup(sample);
  assert.deepEqual(out, { ok: true, counts: { same: 0, kept: 0, duplicate: 0, new: 10, overCapacity: 0, invalid: 0 }, changed: true, count: 10 });
  assert.equal(stored().schemaVersion, 2);
  assert.deepEqual(stored().entries.map((e) => e.id), sample.entries.map((e) => e.id));
  assert.deepEqual(V.parseStore(stored()).entries.length, 10);
  assert.equal(setCalls, 1);

  const again = await importBackup(sample);
  assert.deepEqual(again, { ok: true, counts: { same: 10, kept: 0, duplicate: 0, new: 0, overCapacity: 0, invalid: 0 }, changed: false, count: 10 });
  assert.equal(setCalls, 1, "没有变化就不写");
});

test("BILI_VOCAB_IMPORT: 在队列里对着当时存的数据重新规划 (页面预览之后别的写入已经发生)", async () => {
  reset(bookOf([]));
  const file = backupFile([wordDraft("alpha"), wordDraft("beta")].map((d, i) => V.makeEntry(d, "id-" + i, "2026-12-01T00:00:0" + i + ".000Z")));
  // 预览时书是空的 (两条都是 new); 导入进队列前, 另一个标签页先加了 alpha (同词头同释义, 不同 id)
  const [added, imported] = await Promise.all([add(wordDraft("alpha")), importBackup(file)]);
  assert.equal(added.ok, true);
  assert.deepEqual(imported.counts, { same: 0, kept: 0, duplicate: 1, new: 1, overCapacity: 0, invalid: 0 });
  assert.equal(imported.count, 2);
  assert.deepEqual(stored().entries.map((e) => e.text).sort(), ["alpha", "beta"]);
  assert.ok(!stored().entries.some((e) => e.id === "id-0"), "重复的那条没有再加一份");
  // 队列里读的是存储里的值, 不是页面给的: 同一个 id 内容不同 -> kept, 现有内容不变
  const existing = stored().entries.find((e) => e.text === "beta");
  const changedFile = backupFile([{ ...existing, meaning: "文件里改过的释义", contexts: [{ text: "Beta sentence.", start: 0, end: 4, evidence: [], addedAt: "2026-12-01T00:00:00.000Z" }] }]);
  const kept = await importBackup(changedFile);
  assert.equal(kept.counts.kept, 1);
  assert.equal(kept.changed, true, "原句补上了");
  const after = stored().entries.find((e) => e.id === existing.id);
  assert.equal(after.meaning, existing.meaning);
  assert.deepEqual(after.contexts.map((c) => c.text), ["Beta sentence."]);
});

test("BILI_VOCAB_IMPORT: 更新版本的备份 (tooNew) 和不是备份的东西拒绝, 不读存储不写", async () => {
  reset(bookOf([]));
  setCalls = 0;
  const good = backupFile([wordDraft("x")]);
  assert.deepEqual(await importBackup({ ...good, formatVersion: 2 }), { ok: false, reason: "tooNew" });
  assert.deepEqual(await importBackup({ ...good, schemaVersion: 3 }), { ok: false, reason: "tooNew" });
  for (const bad of [undefined, null, "text", 5, [], {}, { ...good, format: "other" }, { ...good, entries: "x" }]) {
    assert.deepEqual(await importBackup(bad), { ok: false, reason: "invalid" }, JSON.stringify(bad));
  }
  assert.deepEqual(await send({ type: "BILI_VOCAB_IMPORT" }, EXT_PAGE), { ok: false, reason: "invalid" });
  assert.equal(setCalls, 0);
  assert.deepEqual(stored().entries, []);
});

test("BILI_VOCAB_IMPORT: 坏条目跳过并计入 invalid, 其余导入; 5000 条上限; 现有条目不被删除", async () => {
  const have = Array.from({ length: 4999 }, (_, i) => V.makeEntry(wordDraft("w" + i), "have-" + i, "2026-01-01T00:00:00.000Z"));
  reset(bookOf(have));
  const file = backupFile([V.makeEntry(wordDraft("n1"), "n1", AT_NEW), V.makeEntry(wordDraft("n2"), "n2", AT_NEW)]);
  file.entries.push({ id: "bad", kind: "nope" }, null);
  const out = await importBackup(file);
  assert.deepEqual(out.counts, { same: 0, kept: 0, duplicate: 0, new: 1, overCapacity: 1, invalid: 2 });
  assert.equal(out.count, 5000);
  assert.equal(stored().entries.length, 5000);
  assert.ok(have.every((h) => stored().entries.some((e) => e.id === h.id)), "现有的一条不少");
  assert.ok(stored().entries.some((e) => e.id === "n1") && !stored().entries.some((e) => e.id === "n2"));
});
const AT_NEW = "2026-12-02T00:00:00.000Z";

test("BILI_VOCAB_IMPORT: 更高版本和读不懂的存储拒绝 (readOnly / unreadable), 不写", async () => {
  const file = backupFile([wordDraft("x")]);
  const newer = { schemaVersion: 3, entries: [] };
  reset(newer);
  assert.deepEqual(await importBackup(file), { ok: false, reason: "readOnly" });
  assert.equal(local.vocabulary, newer);
  reset("garbage");
  assert.deepEqual(await importBackup(file), { ok: false, reason: "unreadable" });
  assert.equal(local.vocabulary, "garbage");
  assert.equal(setCalls, 0);
});

test("BILI_VOCAB_IMPORT: 第 1 版的书有变化时和别的写入一样留副本; 配额不够返回 noRoomForUpgrade 且什么都不写; 没变化不升级", async () => {
  const original = v1Book();
  reset(original);
  const file = backupFile([V.makeEntry(wordDraft("fresh"), "fresh-1", AT_NEW)]);
  failSets = 1;
  assert.deepEqual(await importBackup(file), { ok: false, reason: "noRoomForUpgrade" });
  assert.equal(local.vocabulary, original);
  assert.deepEqual(snapshotKeys(), []);

  const out = await importBackup(file);
  assert.equal(out.ok, true);
  assert.equal(out.counts.new, 1);
  assert.equal(stored().schemaVersion, 2);
  assert.equal(snapshotKeys().length, 1);
  assert.equal(local[snapshotKeys()[0]].schemaVersion, 1);

  // 文件里没有新内容: 第 1 版的书原样留着 (不写, 也不留副本)
  reset(v1Book());
  const same = backupFile(V.parseStore(v1Book()).entries);
  const unchanged = await importBackup(same);
  assert.equal(unchanged.ok, true);
  assert.equal(unchanged.changed, false);
  assert.equal(stored().schemaVersion, 1);
  assert.deepEqual(snapshotKeys(), []);
  assert.equal(setCalls, 0);
});

test("BILI_VOCAB_IMPORT: 导入只增不删 -- 备份文件是空的或只有别的词, 现有的条目一条不少, 内容不变", async () => {
  reset();
  const first = await toggle(sentence("Keep me"));
  assert.equal(first.ok, true);
  const before = JSON.stringify(stored());
  assert.equal((await importBackup(backupFile([]))).changed, false);
  assert.equal(JSON.stringify(stored()), before);
  const other = await importBackup(backupFile([V.makeEntry(wordDraft("other"), "o1", AT_NEW)]));
  assert.equal(other.counts.new, 1);
  assert.ok(stored().entries.some((e) => e.text === "Keep me"));
  assert.equal(stored().entries.length, 2);
});
