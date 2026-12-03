"use strict";

// content/vocab-star.js 的行为 (用 tests/support/fake-dom.js 代替浏览器): 星标按钮的 aria-pressed 和可访问名称,
// 译文完整之前不可用, 状态来自 chrome.storage.local 并随 onChanged 更新, 点击经后台写入 (这里接上真正的 bg/vocab.js),
// 满了 / 只读 / 读不懂时提示, 拿不到 chrome.storage 时不显示星标也不报错, 第一个星标出现之前不读存储.
const test = require("node:test");
const assert = require("node:assert/strict");
const { storageArea } = require("../support/fake-storage");
const { FakeDocument } = require("../support/fake-dom");

const I18N = require("../../bili-index-translate/i18n.js");
const V = require("../../bili-index-translate/vocab.js");

const local = {};
const sync = { target: "中文" };
const changedListeners = [];
const reads = [];
const sent = [];

// 写入后像浏览器那样通知所有监听者 (包括别的标签页里的内容脚本).
const localArea = storageArea(local);
const rawSet = localArea.set;
const rawGet = localArea.get;
localArea.get = async (keys, cb) => {
  reads.push(keys);
  const out = await rawGet(keys);
  if (typeof cb === "function") {
    cb(out);
    return undefined;
  }
  return out;
};
localArea.set = async (items) => {
  const changes = {};
  for (const [k, v] of Object.entries(items)) changes[k] = { oldValue: local[k], newValue: v };
  await rawSet(items);
  for (const fn of changedListeners) fn(changes, "local");
};
const syncArea = storageArea(sync);
const rawSyncGet = syncArea.get;
syncArea.get = async (keys, cb) => {
  const out = await rawSyncGet(keys);
  if (typeof cb === "function") {
    cb(out);
    return undefined;
  }
  return out;
};

function installChrome(withStorage = true) {
  globalThis.chrome = withStorage
    ? {
        runtime: {
          id: "ext-id",
          getURL: (p) => "chrome-extension://ext-id/" + p,
          lastError: undefined,
          onMessage: { addListener() {} },
          sendMessage: (msg, cb) => {
            sent.push(msg);
            handle(msg).then(cb);
          }
        },
        storage: { local: localArea, sync: syncArea, onChanged: { addListener: (fn) => changedListeners.push(fn) } }
      }
    : { runtime: {} };
}
installChrome();
const bgVocab = require("../../bili-index-translate/bg/vocab.js");
const HANDLERS = {
  BILI_VOCAB_TOGGLE: "vocabToggle",
  BILI_VOCAB_ADD: "vocabAdd",
  BILI_VOCAB_ADD_SENSE: "vocabAddSense",
  BILI_VOCAB_ADD_CONTEXT: "vocabAddContext",
  BILI_VOCAB_REMOVE_SENSE: "vocabRemoveSense"
};
const handle = (msg) => (HANDLERS[msg.type] ? bgVocab[HANDLERS[msg.type]](msg) : Promise.reject(new Error("unexpected " + msg.type)));

require("../../bili-index-translate/content/vocab-star.js");

let doc;
function setup(lang = "zh-CN", withStorage = true) {
  for (const k of Object.keys(local)) delete local[k];
  changedListeners.length = 0;
  reads.length = 0;
  sent.length = 0;
  installChrome(withStorage);
  doc = new FakeDocument();
  globalThis.document = doc;
  const notices = [];
  const stars = globalThis.BiliContent.vocabStar.create({
    tr: (key, ...args) => I18N.translate(lang, key, ...args),
    VOCAB: V,
    makeIcon: () => doc.createElement("svg"),
    notify: (surface, text) => notices.push([surface, text])
  });
  const parent = doc.createElement("div");
  doc.body.appendChild(parent);
  return { stars, notices, parent };
}

const settle = () => new Promise((r) => setTimeout(r, 15));
const stored = () => (local.vocabulary ? local.vocabulary.entries : []);

test("没有 chrome.storage (比如沙盒页面) 时不显示星标, 也不报错", () => {
  const { stars, parent } = setup("zh-CN", false); // chrome 里只有 runtime 空对象
  assert.equal(stars.available(), false);
  assert.equal(stars.attachSentenceStar(parent, null, () => ({ text: "a", translation: "b" })), null);
  assert.equal(stars.attachCardStar(parent, () => null), null);
  assert.equal(parent.children.length, 0);
  stars.syncAll();

  const second = setup("zh-CN", true);
  delete globalThis.chrome; // 连 chrome 都没有
  assert.equal(second.stars.available(), false);
  assert.equal(second.stars.attachSentenceStar(second.parent, null, () => null), null);
  installChrome();
});

test("第一个星标出现之前不读存储, 之后读一次生词本和目标语言", async () => {
  const { stars, parent } = setup();
  stars.syncAll();
  assert.deepEqual(reads, []);
  assert.equal(changedListeners.length, 0);
  stars.attachSentenceStar(parent, null, () => null);
  stars.attachSentenceStar(parent, null, () => null);
  await settle();
  assert.deepEqual(reads, ["vocabulary"]);
  assert.equal(changedListeners.length, 1);
});

test("划词面板星标: 译文完整之前不可用; 有 aria-pressed 和可访问名称; 点一下加入, 再点移除", async () => {
  const { stars, parent } = setup();
  let sentence = null;
  const before = doc.createElement("button");
  parent.appendChild(before);
  const btn = stars.attachSentenceStar(parent, before, () => sentence);
  assert.equal(parent.children[0], btn, "插在指定按钮之前");
  assert.equal(btn.type, "button");
  assert.equal(btn.disabled, true);
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  assert.equal(btn.getAttribute("aria-label"), "加入生词本");
  assert.equal(btn.title, "加入生词本");

  sentence = { text: "Hello world", translation: "你好，世界", sourceLanguage: "en-US" };
  stars.syncAll();
  assert.equal(btn.disabled, false);

  btn.click();
  assert.equal(btn.disabled, true, "等待后台期间不可再点");
  await settle();
  assert.deepEqual(sent.map((m) => m.type), ["BILI_VOCAB_TOGGLE"]);
  assert.equal(sent[0].entry.targetLanguage, "中文");
  assert.equal(stored().length, 1);
  assert.equal(stored()[0].text, "Hello world");
  assert.equal(stored()[0].translation, "你好，世界");
  assert.equal(stored()[0].sourceLanguage, "en-US");
  assert.equal(btn.disabled, false);
  assert.equal(btn.getAttribute("aria-pressed"), "true");
  assert.equal(btn.getAttribute("aria-label"), "从生词本移除");
  assert.equal(btn.title, "从生词本移除");

  btn.click();
  await settle();
  assert.equal(stored().length, 0);
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  assert.equal(btn.getAttribute("aria-label"), "加入生词本");

  sentence = null; // 译文又在流式输出 / 出错了
  stars.syncAll();
  assert.equal(btn.disabled, true);
});

test("英文界面的名称", async () => {
  const { stars, parent } = setup("en");
  const btn = stars.attachSentenceStar(parent, null, () => ({ text: "a b", translation: "c" }));
  await settle();
  assert.equal(btn.getAttribute("aria-label"), "Add to vocabulary book");
  btn.click();
  await settle();
  assert.equal(btn.getAttribute("aria-label"), "Remove from vocabulary book");
});

test("状态来自存储并随 onChanged 更新: 已经在书里的显示为已加入, 别的标签页加入或清空后跟着变", async () => {
  const { stars, parent } = setup();
  local.vocabulary = V.makeStore([V.makeEntry(V.forSentence("Saved already", "已存", "", "中文"), "id1", "2026-01-01T00:00:00.000Z")]);
  const btn = stars.attachSentenceStar(parent, null, () => ({ text: "  saved ALREADY ", translation: "已存" }));
  await settle();
  assert.equal(btn.getAttribute("aria-pressed"), "true");

  await bgVocab.vocabClear(); // 另一个标签页 / 生词本页面清空
  await settle();
  assert.equal(btn.getAttribute("aria-pressed"), "false");

  await bgVocab.vocabToggle({ entry: V.forSentence("Saved already", "x", "", "中文") }); // 另一个标签页点了星标
  await settle();
  assert.equal(btn.getAttribute("aria-pressed"), "true");

  // 目标语言改了, 同一句就是另一条
  for (const fn of changedListeners) fn({ target: { newValue: "English" } }, "sync");
  assert.equal(btn.getAttribute("aria-pressed"), "false");
});

test("满了: 点星标失败, 提示先导出清理, 按钮仍是未加入", async () => {
  const { stars, parent, notices } = setup();
  local.vocabulary = V.makeStore(Array.from({ length: 5000 }, (_, i) => V.makeEntry(V.forSentence("s" + i, "t", "", "中文"), "id" + i, "2026-01-01T00:00:00.000Z")));
  const btn = stars.attachSentenceStar(parent, null, () => ({ text: "one too many", translation: "x" }));
  await settle();
  btn.click();
  await settle();
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  assert.equal(btn.disabled, false);
  assert.equal(notices.length, 1);
  assert.equal(notices[0][0], "main");
  assert.equal(notices[0][1], "生词本已满（5000 条）。请先导出并清理一些条目，再加星标。");
  assert.equal(local.vocabulary.entries.length, 5000);
});

test("只读和读不懂: 提示原因, 不改存储", async () => {
  for (const [value, expected] of [
    [{ schemaVersion: 3, entries: [] }, "vocab.readOnly"],
    [{ schemaVersion: "x" }, "vocab.unreadable"]
  ]) {
    const { stars, parent, notices } = setup();
    local.vocabulary = value;
    const btn = stars.attachSentenceStar(parent, null, () => ({ text: "x y", translation: "z" }));
    await settle();
    btn.click();
    await settle();
    assert.deepEqual(notices, [["main", I18N.translate("zh-CN", expected)]]);
    assert.equal(local.vocabulary, value);
    assert.equal(btn.getAttribute("aria-pressed"), "false");
  }
});

test("后台没有回复 (扩展重新加载了) 时提示保存失败, 按钮恢复可用", async () => {
  const { stars, parent, notices } = setup();
  globalThis.chrome.runtime.sendMessage = () => {
    throw new Error("Extension context invalidated.");
  };
  const btn = stars.attachSentenceStar(parent, null, () => ({ text: "x y", translation: "z" }));
  btn.click();
  assert.deepEqual(notices, [["main", "没能保存到生词本。"]]);
  assert.equal(btn.disabled, false);
});

test("学习卡片星标: 每张卡一个, 流式输出中不可用, 存完整词卡, 各自独立", async () => {
  const { stars, parent } = setup();
  const deck = {
    sourceLang: "en-US",
    streaming: true,
    cards: [
      { term: "run up", reading: "rʌn ʌp", pos: "phrasal verb", register: "informal", meaning: "to accumulate", nuance: "n", memoryAid: "m", collocations: ["run up a bill"], example: { source: "She ran up a bill.", target: "她欠了账单。" } },
      { term: "cut back", meaning: "to reduce" }
    ]
  };
  const live = (idx) => () => (deck.streaming ? null : { card: deck.cards[idx], deck });
  const a = stars.attachCardStar(parent, live(0));
  const b = stars.attachCardStar(parent, live(1));
  assert.deepEqual([a.disabled, b.disabled], [true, true]);
  assert.equal(a.getAttribute("aria-pressed"), "false");

  deck.streaming = false;
  stars.syncAll();
  assert.deepEqual([a.disabled, b.disabled], [false, false]);

  a.click();
  await settle();
  assert.equal(a.getAttribute("aria-pressed"), "true");
  assert.equal(b.getAttribute("aria-pressed"), "false");
  const [e] = stored();
  assert.equal(e.kind, "word");
  assert.equal(e.text, "run up");
  assert.equal(e.reading, "rʌn ʌp");
  assert.equal(e.partOfSpeech, "phrasal verb");
  assert.equal(e.register, "informal");
  assert.equal(e.meaning, "to accumulate");
  assert.equal(e.nuance, "n");
  assert.equal(e.memoryAid, "m");
  assert.deepEqual(e.collocations, ["run up a bill"]);
  assert.equal(e.exampleSource, "She ran up a bill.");
  assert.equal(e.exampleTarget, "她欠了账单。");
  assert.equal(e.sourceLanguage, "en-US");
  assert.equal(e.targetLanguage, "中文");

  assert.deepEqual(sent.map((m) => m.type), ["BILI_VOCAB_ADD"], "a word is saved with BILI_VOCAB_ADD, not a toggle");
  a.click(); // already saved: the menu opens, nothing is removed by the click itself
  await settle();
  assert.equal(stored().length, 1);
  assert.ok(doc.querySelector(".bit-vocab-menu"));
});

test("面板重建后 (界面语言改变) 旧的星标按钮被丢弃, 不再更新", async () => {
  const { stars, parent } = setup();
  const old = stars.attachSentenceStar(parent, null, () => ({ text: "a b", translation: "c" }));
  await settle();
  old.remove();
  const fresh = stars.attachSentenceStar(parent, null, () => null);
  stars.syncAll();
  assert.equal(fresh.disabled, true);
  assert.equal(old.disabled, false, "旧按钮没有再被同步");
});

test("网页脚本调用 click() 产生的点击 (isTrusted 为 false) 被忽略: 不发消息, 不改存储; 用户真实点击照常生效", async () => {
  const { stars, parent } = setup();
  const sentence = { text: "Untrusted click", translation: "不可信的点击", sourceLanguage: "en-US" };
  const btn = stars.attachSentenceStar(parent, null, () => sentence);
  stars.syncAll();
  const sentBefore = sent.length;

  btn.click({ isTrusted: false });
  await settle();
  assert.equal(sent.length, sentBefore, "no message for a click made by page script");
  assert.equal(stored().filter((e) => e.text === "Untrusted click").length, 0);
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  assert.equal(btn.disabled, false, "still usable by the reader");

  btn.click();
  await settle();
  assert.equal(sent.length, sentBefore + 1);
  assert.equal(stored().filter((e) => e.text === "Untrusted click").length, 1);
  assert.equal(btn.getAttribute("aria-pressed"), "true");
});


test("第 1 版的书写成第 2 版时配额不够: 提示 noRoomForUpgrade 的文案, 存储不变, 按钮仍是未加入", async () => {
  const { stars, parent, notices } = setup();
  const v1 = { schemaVersion: 1, entries: [{ id: "a", kind: "sentence", text: "old one", targetLanguage: "中文", addedAt: "2026-01-01T00:00:00Z" }] };
  local.vocabulary = v1;
  const realSet = localArea.set;
  localArea.set = async () => {
    throw new Error("QUOTA_BYTES quota exceeded");
  };
  try {
    const btn = stars.attachSentenceStar(parent, null, () => ({ text: "new one", translation: "x" }));
    await settle();
    btn.click();
    await settle();
  } finally {
    localArea.set = realSet;
  }
  assert.deepEqual(notices, [["main", I18N.translate("zh-CN", "vocab.noRoomForUpgrade")]]);
  assert.match(I18N.translate("zh-CN", "vocab.noRoomForUpgrade"), /导出备份/);
  assert.match(I18N.translate("en", "vocab.noRoomForUpgrade"), /Export a backup/);
  assert.equal(local.vocabulary, v1);
});

test("单词星标按词头相容判断亮不亮: 来源语言相同或未知亮, 不同的语言不亮; 已亮的点开菜单, 在菜单里移除一个义项", async () => {
  const { stars, parent } = setup();
  local.vocabulary = V.makeStore([
    V.makeEntry({ ...V.forStudyCard({ term: "Gift", meaning: "毒" }, { sourceLang: "de" }, "中文") }, "de1", "2026-01-01T00:00:00.000Z"),
    V.makeEntry({ ...V.forStudyCard({ term: "key", meaning: "钥匙" }, { sourceLang: "" }, "中文") }, "k1", "2026-01-02T00:00:00.000Z"),
    V.makeEntry({ ...V.forStudyCard({ term: "key", meaning: "关键的" }, { sourceLang: "en" }, "中文") }, "k2", "2026-01-03T00:00:00.000Z")
  ]);
  const card = (term, sourceLang) => () => ({ card: { term, meaning: "m" }, deck: { sourceLang } });
  const english = stars.attachCardStar(parent, card("Gift", "en"));
  const german = stars.attachCardStar(parent, card("Gift", "de"));
  const key = stars.attachCardStar(parent, card("KEY", "en"));
  await settle();
  assert.equal(english.getAttribute("aria-pressed"), "false", "英语 Gift 不是德语 Gift");
  assert.equal(german.getAttribute("aria-pressed"), "true");
  assert.equal(key.getAttribute("aria-pressed"), "true");
  key.click();
  await settle();
  assert.equal(stored().length, 3, "点星标只是打开菜单, 不删任何东西");
  const rows = doc.querySelectorAll(".bit-vocab-menu-item").filter((b) => b.textContent === "移除");
  assert.equal(rows.length, 2);
  rows[0].click();
  await settle();
  assert.deepEqual(sent.map((m) => m.type), ["BILI_VOCAB_REMOVE_SENSE"]);
  assert.equal(stored().length, 2, "只删点的那一条");
  assert.ok(stored().some((e) => e.id === "de1"));
  english.click();
  await settle();
  assert.equal(english.getAttribute("aria-pressed"), "true");
  assert.equal(german.getAttribute("aria-pressed"), "true");
  assert.equal(stored().length, 3);
});

// ---- 单词星标的菜单 --------------------------------------------------------------------------------------------

const CTX = { text: "She unlocked the door with her key.", start: 29, end: 32, evidence: ["unlocked the door"] };
const wordCard = (term, meaning, sourceLang = "en") => () => ({ card: { term, meaning }, deck: { sourceLang } });
const savedSense = (id, term, meaning, contexts = 0) => {
  const e = V.makeEntry(V.forStudyCard({ term, meaning }, { sourceLang: "en" }, "中文"), id, "2026-01-01T00:00:00.000Z");
  for (let i = 0; i < contexts; i++) e.contexts.push(V.makeContext({ text: "sentence " + i, start: 0, end: 3, evidence: [] }));
  return e;
};
const menuEl = () => doc.querySelector(".bit-vocab-menu");
const rowsOf = () => doc.querySelectorAll(".bit-vocab-menu-item");
const rowTexts = () => rowsOf().map((b) => b.textContent);
const rowByText = (text, n = 0) => rowsOf().filter((b) => b.textContent === text)[n];
const key = (el, k, init = {}) => el.dispatch("keydown", { key: k, ...init });

test("单词星标未亮、卡片不带原句: 一点就存, 发 BILI_VOCAB_ADD, 不弹菜单", async () => {
  const { stars, parent } = setup();
  const btn = stars.attachCardStar(parent, wordCard("key", "钥匙"));
  await settle();
  btn.click();
  await settle();
  assert.deepEqual(sent.map((m) => m.type), ["BILI_VOCAB_ADD"]);
  assert.equal("context" in sent[0], false);
  assert.equal(stored().length, 1);
  assert.equal(menuEl(), null);
  assert.equal(btn.getAttribute("aria-pressed"), "true");
});

test("getContext 返回 null 或坏数据时按没有原句处理", async () => {
  const { stars, parent } = setup();
  const a = stars.attachCardStar(parent, wordCard("key", "钥匙"), () => null);
  const b = stars.attachCardStar(parent, wordCard("door", "门"), () => ({ text: "x", start: 5, end: 9 }));
  await settle();
  a.click();
  b.click();
  await settle();
  assert.deepEqual(sent.map((m) => m.type), ["BILI_VOCAB_ADD", "BILI_VOCAB_ADD"]);
  assert.equal(menuEl(), null);
  assert.equal(stored().length, 2);
});

test("单词星标未亮、卡片带原句: 弹二选一; 只存这个意思不带原句", async () => {
  const { stars, parent } = setup();
  const btn = stars.attachCardStar(parent, wordCard("key", "钥匙"), () => CTX);
  await settle();
  btn.click();
  await settle();
  assert.equal(sent.length, 0, "还没选就不发消息");
  assert.equal(stored().length, 0);
  assert.equal(menuEl().getAttribute("role"), "menu");
  assert.deepEqual(rowTexts(), ["只存这个意思", "连同原句保存"]);
  assert.ok(rowsOf().every((b) => b.getAttribute("role") === "menuitem"));
  assert.equal(btn.getAttribute("aria-expanded"), "true");
  rowByText("只存这个意思").click();
  await settle();
  assert.deepEqual(sent.map((m) => m.type), ["BILI_VOCAB_ADD"]);
  assert.equal("context" in sent[0], false);
  assert.equal(stored().length, 1);
  assert.equal(stored()[0].contexts.length, 0);
  assert.equal(menuEl(), null, "选完菜单关闭");
  assert.equal(doc.activeElement, btn, "焦点回到星标");
});

test("单词星标未亮、卡片带原句: 连同原句保存带 context", async () => {
  const { stars, parent } = setup();
  const btn = stars.attachCardStar(parent, wordCard("key", "钥匙"), () => CTX);
  await settle();
  btn.click();
  rowByText("连同原句保存").click();
  await settle();
  assert.deepEqual(sent.map((m) => m.type), ["BILI_VOCAB_ADD"]);
  assert.deepEqual(sent[0].context, { ...CTX });
  assert.equal(stored().length, 1);
  assert.equal(stored()[0].contexts.length, 1);
  assert.equal(stored()[0].contexts[0].text, CTX.text);
});

test("已亮: 菜单每个义项一行 (释义前 40 字, 原句数), 各有移除, 只删点的那一条; 没有原句时没有加原句和连同原句项", async () => {
  const { stars, parent } = setup();
  local.vocabulary = V.makeStore([savedSense("a", "key", "钥匙", 2), savedSense("b", "key", "关".repeat(50)), savedSense("c", "door", "门")]);
  const btn = stars.attachCardStar(parent, wordCard("key", "新释义"));
  await settle();
  assert.equal(btn.getAttribute("aria-pressed"), "true");
  btn.click();
  await settle();
  assert.equal(sent.length, 0, "点亮着的星标只开菜单");
  assert.equal(stored().length, 3);
  const labels = doc.querySelectorAll(".bit-vocab-menu-label").map((l) => l.textContent);
  assert.deepEqual(labels, ["关".repeat(40) + "…", "钥匙 · 原句 2 句"].sort((x, y) => (labels.indexOf(x) < labels.indexOf(y) ? -1 : 1)));
  assert.equal(labels.length, 2, "只有这个词的义项, door 不在");
  assert.deepEqual(rowTexts(), ["移除", "移除", "另存为新意思"]);
  const groups = doc.querySelectorAll(".bit-vocab-menu-sense");
  assert.ok(groups.every((g) => g.getAttribute("role") === "group" && g.getAttribute("aria-label")));

  // 第二个点 "钥匙" 那组的移除
  const keyGroup = groups.find((g) => g.getAttribute("aria-label").startsWith("钥匙"));
  keyGroup.querySelectorAll(".bit-vocab-menu-item")[0].click();
  await settle();
  assert.deepEqual(sent.map((m) => [m.type, m.id]), [["BILI_VOCAB_REMOVE_SENSE", "a"]]);
  assert.deepEqual(stored().map((e) => e.id).sort(), ["b", "c"]);
  assert.equal(btn.getAttribute("aria-pressed"), "true", "还有一个义项, 星标仍亮");

  btn.click();
  rowByText("移除").click();
  await settle();
  assert.deepEqual(stored().map((e) => e.id), ["c"]);
  assert.equal(btn.getAttribute("aria-pressed"), "false");
});

test("已亮、卡片带原句: 每个义项多一行 '把本句加到这个意思'; 加原句和 exists / 满 5 句的提示", async () => {
  const { stars, parent, notices } = setup();
  local.vocabulary = V.makeStore([savedSense("a", "key", "钥匙"), savedSense("b", "key", "关键的", 5)]);
  const btn = stars.attachCardStar(parent, wordCard("key", "新释义"), () => CTX);
  await settle();
  btn.click();
  assert.deepEqual(rowTexts(), ["移除", "把本句加到这个意思", "移除", "把本句加到这个意思", "另存为新意思", "另存为新意思（连同原句）"]);
  const groups = doc.querySelectorAll(".bit-vocab-menu-sense");
  const first = groups.find((g) => g.getAttribute("aria-label").startsWith("钥匙"));
  const full = groups.find((g) => g.getAttribute("aria-label").startsWith("关键的"));
  first.querySelectorAll(".bit-vocab-menu-item")[1].click();
  await settle();
  assert.deepEqual(sent.map((m) => [m.type, m.id]), [["BILI_VOCAB_ADD_CONTEXT", "a"]]);
  assert.equal(stored().find((e) => e.id === "a").contexts.length, 1);
  assert.deepEqual(notices, []);

  btn.click();
  doc.querySelectorAll(".bit-vocab-menu-sense").find((g) => g.getAttribute("aria-label").startsWith("钥匙 ")).querySelectorAll(".bit-vocab-menu-item")[1].click();
  await settle();
  assert.deepEqual(notices.pop(), ["study", I18N.translate("zh-CN", "vocab.contextExists")], "同一句再加一次");

  btn.click();
  doc.querySelectorAll(".bit-vocab-menu-sense").find((g) => g.getAttribute("aria-label").startsWith("关键的")).querySelectorAll(".bit-vocab-menu-item")[1].click();
  await settle();
  assert.deepEqual(notices, [["study", "这个意思已经存满 5 句原句了。"]]);
  assert.equal(stored().find((e) => e.id === "b").contexts.length, 5);
  assert.ok(full);
});

test("另存为新意思: 不带原句 / 连同原句; 释义相同时提示这个意思已经存过了", async () => {
  const { stars, parent, notices } = setup();
  local.vocabulary = V.makeStore([savedSense("a", "key", "钥匙")]);
  const btn = stars.attachCardStar(parent, wordCard("key", "关键的"), () => CTX);
  await settle();
  btn.click();
  rowByText("另存为新意思").click();
  await settle();
  assert.deepEqual(sent.map((m) => m.type), ["BILI_VOCAB_ADD_SENSE"]);
  assert.equal("context" in sent[0], false);
  assert.deepEqual(stored().map((e) => e.meaning).sort(), ["关键的", "钥匙"]);
  assert.equal(stored().find((e) => e.meaning === "关键的").contexts.length, 0);

  // 释义相同: exists
  btn.click();
  rowByText("另存为新意思（连同原句）").click();
  await settle();
  assert.equal(sent[1].type, "BILI_VOCAB_ADD_SENSE");
  assert.deepEqual(sent[1].context, { ...CTX });
  assert.equal(stored().length, 2);
  assert.deepEqual(notices, [["study", "这个意思已经存过了。"]]);

  // 第三个意思带原句
  const other = stars.attachCardStar(parent, wordCard("key", "开关", "en"), () => CTX);
  await settle();
  other.click();
  rowByText("另存为新意思（连同原句）").click();
  await settle();
  assert.equal(stored().length, 3);
  assert.equal(stored().find((e) => e.meaning === "开关").contexts.length, 1);
  assert.equal(I18N.translate("en", "vocab.exists"), "This meaning is already saved.");
  assert.match(I18N.translate("en", "vocab.contextsFull", 5), /5/);
});

test("菜单键盘: 方向键移动焦点 (循环), Enter 或空格执行, Esc 关闭并把焦点还给星标", async () => {
  const { stars, parent } = setup();
  local.vocabulary = V.makeStore([savedSense("a", "key", "钥匙"), savedSense("b", "key", "关键的")]);
  const btn = stars.attachCardStar(parent, wordCard("key", "x"), () => CTX);
  await settle();
  btn.click();
  const rows = rowsOf();
  assert.equal(rows.length, 6);
  assert.equal(doc.activeElement, rows[0], "打开后焦点在第一项");
  assert.ok(rows.every((r) => r.getAttribute("tabindex") === "-1"));

  key(rows[0], "ArrowDown");
  assert.equal(doc.activeElement, rows[1]);
  key(rows[1], "ArrowUp");
  key(rows[0], "ArrowUp");
  assert.equal(doc.activeElement, rows[5], "从第一项再往上回到最后一项");
  key(rows[5], "ArrowDown");
  assert.equal(doc.activeElement, rows[0]);
  key(rows[0], "End");
  assert.equal(doc.activeElement, rows[5]);
  key(rows[5], "Home");
  assert.equal(doc.activeElement, rows[0]);

  // Esc: 关闭, 不发消息, 焦点回星标
  key(rows[0], "Escape");
  assert.equal(menuEl(), null);
  assert.equal(doc.activeElement, btn);
  assert.equal(sent.length, 0);
  assert.equal(btn.getAttribute("aria-expanded"), "false");

  // Enter 在 "移除" 上执行 (第 1 个义项)
  btn.click();
  const target = rowsOf()[0];
  const first = doc.querySelectorAll(".bit-vocab-menu-sense")[0].getAttribute("aria-label");
  key(target, "Enter");
  await settle();
  assert.deepEqual(sent.map((m) => m.type), ["BILI_VOCAB_REMOVE_SENSE"]);
  assert.equal(stored().length, 1);
  assert.equal(stored().some((e) => first.startsWith(e.meaning)), false);
  assert.equal(menuEl(), null);

  // 空格执行 (剩一个义项: 移除, 把本句加到这个意思, 另存为新意思, 另存为新意思（连同原句）)
  btn.click();
  const last = rowsOf();
  assert.equal(last.length, 4);
  key(last[0], "End");
  assert.equal(doc.activeElement, last[3]);
  key(last[3], "ArrowUp");
  key(last[2], "ArrowUp");
  assert.equal(doc.activeElement, last[1]);
  key(last[1], " ");
  await settle();
  assert.equal(sent[1].type, "BILI_VOCAB_ADD_CONTEXT");
  assert.equal(stored()[0].contexts.length, 1);
});

test("菜单关闭: 点菜单外面关闭 (只认真实事件); 再点星标也关闭; 点菜单里面不关", async () => {
  const { stars, parent } = setup();
  local.vocabulary = V.makeStore([savedSense("a", "key", "钥匙")]);
  const btn = stars.attachCardStar(parent, wordCard("key", "x"));
  const outside = doc.createElement("div");
  doc.body.appendChild(outside);
  await settle();
  btn.click();
  assert.ok(menuEl());
  doc.dispatch("mousedown", { target: menuEl(), isTrusted: true });
  doc.dispatch("mousedown", { target: btn, isTrusted: true });
  doc.dispatch("mousedown", { target: outside, isTrusted: false });
  assert.ok(menuEl(), "里面、星标、合成事件都不关");
  doc.dispatch("mousedown", { target: outside, isTrusted: true });
  assert.equal(menuEl(), null);
  assert.equal(doc.listeners.get("mousedown").length, 0, "关闭后不再监听");

  btn.click();
  assert.ok(menuEl());
  btn.click();
  assert.equal(menuEl(), null);
  assert.equal(sent.length, 0);
  assert.equal(stored().length, 1);
});

test("合成事件 (isTrusted 为 false) 不起作用: 星标不开菜单不发消息, 菜单项点击和按键都不执行", async () => {
  const { stars, parent } = setup();
  local.vocabulary = V.makeStore([savedSense("a", "key", "钥匙")]);
  const btn = stars.attachCardStar(parent, wordCard("key", "x"), () => CTX);
  const fresh = stars.attachCardStar(parent, wordCard("door", "门"));
  await settle();
  btn.click({ isTrusted: false });
  fresh.click({ isTrusted: false });
  assert.equal(menuEl(), null);
  assert.equal(sent.length, 0);

  btn.click();
  const rows = rowsOf();
  rows[0].click({ isTrusted: false });
  key(rows[0], "Enter", { isTrusted: false });
  key(rows[0], "Escape", { isTrusted: false });
  key(rows[0], "ArrowDown", { isTrusted: false });
  await settle();
  assert.ok(menuEl(), "菜单还开着");
  assert.equal(doc.activeElement, rows[0], "焦点没动");
  assert.equal(sent.length, 0);
  assert.equal(stored().length, 1);
  assert.equal(stored()[0].id, "a");
});

test("菜单文字用 textContent: 释义里的标记当普通文字显示, 源码不用 innerHTML", async () => {
  const { stars, parent } = setup();
  local.vocabulary = V.makeStore([savedSense("a", "key", "<img src=x onerror=alert(1)>")]);
  const btn = stars.attachCardStar(parent, wordCard("key", "x"));
  await settle();
  btn.click();
  assert.equal(doc.querySelector(".bit-vocab-menu-label").textContent, "<img src=x onerror=alert(1)>");
  assert.equal(doc.querySelectorAll("img").length, 0);
  assert.equal(require("node:fs").readFileSync(require.resolve("../../bili-index-translate/content/vocab-star.js"), "utf8").includes("innerHTML"), false);
});

test("菜单所在的星标不在页面里了 (面板重建): 菜单跟着关闭", async () => {
  const { stars, parent } = setup();
  local.vocabulary = V.makeStore([savedSense("a", "key", "钥匙")]);
  const btn = stars.attachCardStar(parent, wordCard("key", "x"));
  await settle();
  btn.click();
  assert.ok(menuEl());
  parent.remove();
  stars.syncAll();
  assert.equal(menuEl(), null);
});

test("单词星标已亮时叫“生词本选项”(点它打开菜单), 句子星标已亮时仍叫“从生词本移除”", async () => {
  const { stars, parent } = setup();
  const card = stars.attachCardStar(parent, () => ({ card: { term: "lantern", meaning: "灯笼" }, deck: { sourceLang: "en-US" } }));
  await settle();
  assert.equal(card.getAttribute("aria-label"), "加入生词本");
  card.click();
  await settle();
  assert.equal(card.getAttribute("aria-pressed"), "true");
  assert.equal(card.getAttribute("aria-label"), "生词本选项");
  assert.equal(card.getAttribute("aria-haspopup"), "menu");
});

test("另存为新意思后再开菜单: 存储通知先到、回复后到时, 新义项只列一次 (不重复)", async () => {
  const { stars, parent } = setup();
  local.vocabulary = V.makeStore([savedSense("a", "key", "钥匙")]);
  const btn = stars.attachCardStar(parent, wordCard("key", "关键的"));
  await settle();
  btn.click();
  rowByText("另存为新意思").click();
  await settle();
  assert.equal(stored().length, 2);
  btn.click();
  await settle();
  assert.deepEqual(rowTexts(), ["移除", "移除", "另存为新意思"]);
  assert.equal(doc.querySelectorAll(".bit-vocab-menu-label").length, 2);
});
