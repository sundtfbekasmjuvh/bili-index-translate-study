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

test("星标: 加入一条, 再切换一次移除; 存的格式是 { schemaVersion: 1, entries }, 后台生成 id 和时间", async () => {
  reset();
  const before = Date.now();
  const r1 = await toggle(sentence("Hello world"));
  assert.deepEqual(r1, { ok: true, action: "added", count: 1 });
  assert.equal(stored().schemaVersion, 1);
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
  assert.deepEqual(stored(), { schemaVersion: 1, entries: [] });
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
    "partOfSpeech", "reading", "register", "sourceLanguage", "targetLanguage", "text", "translation"
  ]);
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
      exampleTarget: "她欠了账单。", sourceLanguage: "en-US", targetLanguage: "中文", collocations: ["run up a bill"], addedAt: "t"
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
    schemaVersion: 2,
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

test("清空: 空的书不写存储; 有内容时写成空的 { schemaVersion: 1, entries: [] }", async () => {
  reset();
  assert.deepEqual(await clear(), { ok: true, removed: 0, count: 0 });
  assert.equal(setCalls, 0);
  await toggle(sentence("x"));
  await toggle(sentence("y"));
  assert.deepEqual(await clear(), { ok: true, removed: 2, count: 0 });
  assert.deepEqual(stored(), { schemaVersion: 1, entries: [] });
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
  reset({ schemaVersion: 2, entries: [] });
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
  assert.deepEqual(Object.keys(vocabBg).sort(), ["vocabClear", "vocabDelete", "vocabIdle", "vocabReset", "vocabToggle"]);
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
    assert.deepEqual(stored(), { schemaVersion: 1, entries: [] });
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
  const newer = { schemaVersion: 2, entries: [{ anything: true }] };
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

