"use strict";

// 生词本页面 (vocabulary.html + vocabulary.js), 用 tests/support/fake-dom.js 代替浏览器: 最新的在前的列表, 搜索,
// 详情, 朗读 (Shift+点击慢速, 没有语音时提示), 按筛选导出 (按钮文字, 文件名, 内容), 删除所选, 清空 (先确认),
// 条数和 4500 / 5000 提示, 只读和读不懂时的提示与按钮状态, 界面语言; 另有静态检查 (文字键, 脚本顺序, 权限没变).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { storageArea } = require("../support/fake-storage");
const { documentFromHtml } = require("../support/fake-dom");

const EXT = path.resolve(__dirname, "../../bili-index-translate");
const HTML = fs.readFileSync(path.join(EXT, "vocabulary.html"), "utf8");
const SOURCE = fs.readFileSync(path.join(EXT, "vocabulary.js"), "utf8");
const I18N = require(path.join(EXT, "i18n.js"));
const V = require(path.join(EXT, "vocab.js"));
const SPEECH = require(path.join(EXT, "speech.js"));

const local = {};
const sync = {};
const changedListeners = [];
const sentMessages = [];

const localArea = storageArea(local);
const rawSet = localArea.set;
localArea.set = async (items) => {
  const changes = {};
  for (const [k, v] of Object.entries(items)) changes[k] = { oldValue: local[k], newValue: v };
  await rawSet(items);
  for (const fn of changedListeners) fn(changes, "local");
};

globalThis.chrome = {
  runtime: {
    id: "ext-id",
    getURL: (p) => "chrome-extension://ext-id/" + p,
    onMessage: { addListener() {} },
    sendMessage: async (msg) => {
      sentMessages.push(msg);
      if (msg.type === "BILI_VOCAB_DELETE") return bgVocab.vocabDelete(msg);
      if (msg.type === "BILI_VOCAB_CLEAR") return bgVocab.vocabClear();
      if (msg.type === "BILI_VOCAB_RESET") return bgVocab.vocabReset();
      throw new Error("unexpected " + msg.type);
    }
  },
  storage: { local: localArea, sync: storageArea(sync), onChanged: { addListener: (fn) => changedListeners.push(fn) } }
};
const bgVocab = require(path.join(EXT, "bg/vocab.js"));

const entry = (kind, text, over = {}) => ({
  ...V.makeEntry(kind === "word" ? V.forStudyCard({ term: text }, { sourceLang: "en-US" }, "中文") : V.forSentence(text, "译：" + text, "en-US", "中文"), "id-" + text.replace(/\W/g, ""), over.addedAt || "2026-01-01T00:00:00.000Z"),
  ...over
});

const SEED = [
  entry("sentence", "The expedition persevered.", { addedAt: "2026-03-01T00:00:00.000Z", translation: "探险队坚持不懈。" }),
  entry("word", "run up", {
    addedAt: "2026-02-01T00:00:00.000Z",
    reading: "rʌn ʌp",
    partOfSpeech: "phrasal verb",
    register: "informal",
    meaning: "to accumulate (a bill)",
    nuance: "stronger than add",
    memoryAid: "stairs",
    collocations: ["run up a bill", "run up against"],
    exampleSource: "She ran up a huge bill.",
    exampleTarget: "她欠下了一大笔账单。"
  }),
  entry("word", "ephemeral", { addedAt: "2026-01-01T00:00:00.000Z", meaning: "短暂的" })
];

async function openPage({ lang = "zh-CN", stored = V.makeStore(SEED), voices = [], confirmAnswer = true } = {}) {
  for (const k of Object.keys(local)) delete local[k];
  for (const k of Object.keys(sync)) delete sync[k];
  changedListeners.length = 0;
  sentMessages.length = 0;
  if (stored) local.vocabulary = stored;
  sync.uiLang = lang;

  const doc = documentFromHtml(HTML);
  const downloads = [];
  const blobs = [];
  const spoken = [];
  const confirms = [];
  const baseCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = baseCreate(tag);
    if (String(tag).toLowerCase() === "a") el.click = () => downloads.push({ href: el.href, download: el.download, text: blobs[blobs.length - 1] });
    return el;
  };
  class FakeBlob {
    constructor(parts, opts) {
      this.text = parts.join("");
      this.type = opts && opts.type;
      blobs.push(this.text);
    }
  }
  const synth = {
    getVoices: () => voices,
    cancel() {},
    speak: (u) => spoken.push(u),
    addEventListener() {},
    removeEventListener() {}
  };
  const timers = (fn, ms) => {
    const t = setTimeout(fn, ms);
    if (t.unref) t.unref();
    return t;
  };
  const sandbox = {
    document: doc,
    window: { speechSynthesis: synth, confirm: (text) => (confirms.push(text), confirmAnswer) },
    chrome: globalThis.chrome,
    BiliVocab: V,
    BiliSpeech: SPEECH,
    BiliI18n: I18N,
    Blob: FakeBlob,
    URL: { createObjectURL: () => "blob:fake", revokeObjectURL() {} },
    CSS: { escape: (s) => s },
    SpeechSynthesisUtterance: class {
      constructor(text) {
        this.text = text;
      }
    },
    setTimeout: timers,
    clearTimeout,
    console
  };
  sandbox.window.speechSynthesis = synth;
  sandbox.window.window = sandbox.window;
  const context = vm.createContext(sandbox);
  vm.runInContext(SOURCE, context, { filename: "vocabulary.js" });
  doc.dispatch("DOMContentLoaded");
  await settle();

  const $ = (id) => doc.getElementById(id);
  const items = () => $("list").children;
  const itemText = (li) => li.children[1].textContent;
  return { doc, $, items, itemText, downloads, spoken, confirms, synth, blobs };
}

// 沙盒里创建的对象和这里不是同一个 realm, 比较前先转成普通 JSON.
const sent = () => JSON.parse(JSON.stringify(sentMessages));
const settle = () => new Promise((r) => setTimeout(r, 20));

test("列表: 最新的在前, 显示类型, 原文和释义 / 译文; 条数和上限; 默认显示最新一条的详情", async () => {
  const p = await openPage();
  assert.equal(p.items().length, 3);
  assert.deepEqual(p.items().map((li) => li.children[1].dataset.id), ["id-Theexpeditionpersevered", "id-runup", "id-ephemeral"]);
  assert.equal(p.itemText(p.items()[0]), "句子The expedition persevered.探险队坚持不懈。");
  assert.equal(p.itemText(p.items()[1]), "单词run upto accumulate (a bill)");
  assert.equal(p.$("count").textContent, "共 3 条（上限 5000 条）");
  assert.equal(p.$("banner").textContent, "");
  assert.equal(p.$("empty").textContent, "");
  assert.equal(p.items()[0].children[1].getAttribute("aria-current"), "true");
  assert.equal(p.$("detailText").textContent, "The expedition persevered.");
  assert.equal(p.$("list").getAttribute("aria-label"), "已存的条目");
  assert.equal(p.items()[0].children[0].getAttribute("aria-label"), "选择 The expedition persevered.");
  assert.equal(p.$("export").textContent, "导出到 Anki（3 条）");
  assert.equal(p.$("export").disabled, false);
  assert.equal(p.$("delete").disabled, true);
  assert.equal(p.$("clear").disabled, false);
  assert.equal(p.doc.title, "生词本 - Bili Index Translate");
  assert.equal(p.doc.documentElement.lang, "zh-CN");
});

test("空的书: 提示怎么加入, 导出和清空不可用", async () => {
  const p = await openPage({ stored: null });
  assert.equal(p.items().length, 0);
  assert.equal(p.$("empty").textContent, "还没有生词。在划词面板或学习卡片上点星标，就能加入这里。");
  assert.equal(p.$("export").disabled, true);
  assert.equal(p.$("clear").disabled, true);
  assert.equal(p.$("selectAll").disabled, true);
  assert.equal(p.$("count").textContent, "共 0 条（上限 5000 条）");
  assert.match(p.$("detailBody").textContent, /选一个条目/);
});

test("详情: 点一条显示它的字段 (只显示有内容的), 单词和句子的标签不同", async () => {
  const p = await openPage();
  p.items()[1].children[1].click();
  assert.equal(p.items()[1].children[1].getAttribute("aria-current"), "true");
  assert.equal(p.items()[0].children[1].getAttribute("aria-current"), "false");
  const detail = p.$("detailBody").textContent;
  assert.equal(p.$("detailText").textContent, "run up");
  for (const part of ["读音", "rʌn ʌp", "词性与语体", "phrasal verb · informal", "释义", "to accumulate (a bill)", "语感", "stronger than add", "记忆提示", "stairs", "常见搭配", "run up a bill; run up against", "例句", "She ran up a huge bill.", "她欠下了一大笔账单。", "原文语言", "en-US", "目标语言", "中文", "加入时间"]) {
    assert.ok(detail.includes(part), part);
  }
  p.items()[2].children[1].click();
  const sparse = p.$("detailBody").textContent;
  assert.ok(sparse.includes("短暂的"));
  assert.ok(!sparse.includes("读音") && !sparse.includes("语感") && !sparse.includes("例句"), "没有内容的字段不显示");
  p.items()[0].children[1].click();
  const s = p.$("detailBody").textContent;
  assert.ok(s.includes("译文") && s.includes("探险队坚持不懈。") && !s.includes("释义"));
});

test("搜索: 按原文 / 译文 / 释义筛选, 忽略大小写; 导出按钮文字随之变化; 没有结果时有提示", async () => {
  const p = await openPage();
  const search = p.$("search");
  search.value = "RUN";
  search.dispatch("input");
  assert.equal(p.items().length, 1);
  assert.equal(p.items()[0].children[1].dataset.id, "id-runup");
  assert.equal(p.$("count").textContent, "显示 1 / 3 条（上限 5000 条）");
  assert.equal(p.$("export").textContent, "导出筛选结果（1 条）");
  assert.equal(p.$("detailText").textContent, "run up", "筛选后详情跟着第一条");

  search.value = "探险";
  search.dispatch("input");
  assert.equal(p.items().length, 1);
  search.value = "短暂";
  search.dispatch("input");
  assert.equal(p.items().length, 1);
  search.value = "zzz";
  search.dispatch("input");
  assert.equal(p.items().length, 0);
  assert.equal(p.$("empty").textContent, "没有匹配的条目。");
  assert.equal(p.$("export").disabled, true);
  search.value = "   ";
  search.dispatch("input");
  assert.equal(p.items().length, 3);
  assert.equal(p.$("export").textContent, "导出到 Anki（3 条）");
});

test("导出: 搜索框有内容时只导出筛选结果; 文件名带日期; 内容和桌面端相同的格式", async () => {
  const p = await openPage();
  p.$("export").click();
  assert.equal(p.downloads.length, 1);
  assert.match(p.downloads[0].download, /^BiliIndexTranslate-anki-\d{8}\.txt$/);
  assert.equal(p.downloads[0].href, "blob:fake");
  assert.equal(p.downloads[0].text, V.ankiText(V.parseStore(local.vocabulary).entries), "全部, 最新的在前");
  assert.match(p.$("status").textContent, /^已导出 3 条：BiliIndexTranslate-anki-\d{8}\.txt$/);
  assert.equal(p.$("status").getAttribute("role") || "status", "status");

  p.$("search").value = "ephemeral";
  p.$("search").dispatch("input");
  p.$("export").click();
  const text = p.downloads[1].text;
  assert.equal(text, V.ankiText(V.filter(V.parseStore(local.vocabulary).entries, "ephemeral")));
  assert.ok(text.includes("ephemeral") && !text.includes("run up") && !text.includes("expedition"));
  assert.ok(text.startsWith("#separator:Tab\n#html:true\n"));
  assert.equal(text.charCodeAt(0) === 0xfeff, false);
  assert.match(p.$("status").textContent, /^已导出 1 条/);
});

test("朗读: 按钮有名称, 用词条的语言选语音, Shift+点击慢速; 没有对应语音时不读并提示", async () => {
  const voices = [{ lang: "en-US", name: "English", default: true }];
  const p = await openPage({ voices });
  p.items()[1].children[1].click();
  const buttons = p.$("detailBody").querySelectorAll("button.speak");
  assert.equal(buttons.length, 2, "原文和例句各一个");
  assert.equal(buttons[0].getAttribute("aria-label"), "朗读原文（Shift+点击：慢速）");
  assert.equal(buttons[1].getAttribute("aria-label"), "朗读例句（Shift+点击：慢速）");

  buttons[0].click({ shiftKey: false });
  await settle();
  assert.equal(p.spoken.length, 1);
  assert.equal(p.spoken[0].text, "run up");
  assert.equal(p.spoken[0].lang, "en-US");
  assert.equal(p.spoken[0].voice, voices[0]);
  assert.equal(p.spoken[0].rate, 0.96);

  buttons[1].click({ shiftKey: true });
  await settle();
  assert.equal(p.spoken[1].text, "She ran up a huge bill.");
  assert.equal(p.spoken[1].rate, 0.68);

  // 日语的句子, 没有日语语音: 不读, 提示缺哪种语音
  const jp = V.makeEntry(V.forSentence("今日は良い天気ですね", "天气真好", "ja-JP", "中文"), "id-jp", "2026-04-01T00:00:00.000Z");
  const q = await openPage({ stored: V.makeStore([jp]), voices });
  q.$("detailBody").querySelectorAll("button.speak")[0].click();
  await settle();
  assert.equal(q.spoken.length, 0);
  assert.equal(q.$("status").textContent, "没有可用的日语语音，所以没有朗读。可以在系统的语音设置里添加。");
});

test("删除所选: 勾选后才可用, 只删勾选的, 经后台的消息; 全选只选当前列表", async () => {
  const p = await openPage();
  assert.equal(p.$("delete").disabled, true);
  p.items()[0].children[0].click();
  p.items()[2].children[0].click();
  assert.equal(p.$("delete").disabled, false);
  p.$("delete").click();
  await settle();
  assert.deepEqual(sent(), [{ type: "BILI_VOCAB_DELETE", ids: ["id-Theexpeditionpersevered", "id-ephemeral"] }]);
  assert.equal(p.items().length, 1);
  assert.equal(p.items()[0].children[1].dataset.id, "id-runup");
  assert.deepEqual(local.vocabulary.entries.map((e) => e.id), ["id-runup"]);
  assert.equal(p.$("status").textContent, "已删除 2 条。");
  assert.equal(p.$("delete").disabled, true);
  assert.equal(p.$("count").textContent, "共 1 条（上限 5000 条）");

  // 全选只选筛选后可见的
  const q = await openPage();
  q.$("search").value = "run";
  q.$("search").dispatch("input");
  q.$("selectAll").click();
  assert.equal(q.$("selectAll").checked, true);
  q.$("delete").click();
  await settle();
  assert.deepEqual(sent()[0].ids, ["id-runup"]);
  assert.equal(local.vocabulary.entries.length, 2);
});

test("清空: 先确认; 取消不发消息, 确认才清", async () => {
  const no = await openPage({ confirmAnswer: false });
  no.$("clear").click();
  await settle();
  assert.deepEqual(no.confirms, ["确定删除全部 3 条吗？删除后无法恢复。"]);
  assert.deepEqual(sentMessages, []);
  assert.equal(no.items().length, 3);

  const yes = await openPage({ confirmAnswer: true });
  yes.$("clear").click();
  await settle();
  assert.deepEqual(sent(), [{ type: "BILI_VOCAB_CLEAR" }]);
  assert.deepEqual(local.vocabulary, { schemaVersion: 2, entries: [] });
  assert.equal(yes.items().length, 0);
  assert.equal(yes.$("status").textContent, "生词本已清空。");
  assert.equal(yes.$("export").disabled, true);
});

test("别处的修改 (划词面板加了星标) 通过 storage.onChanged 更新列表", async () => {
  const p = await openPage();
  await bgVocab.vocabToggle({ entry: V.forSentence("A brand new one", "全新的", "en-US", "中文") });
  await settle();
  assert.equal(p.items().length, 4);
  assert.equal(p.items()[0].children[1].dataset.id.length, 32, "最新的在最前");
  assert.equal(p.$("count").textContent, "共 4 条（上限 5000 条）");
});

test("条数提示: 4500 条起 \"快满了，建议先导出\", 5000 条提示满了", async () => {
  const many = (n) => V.makeStore(Array.from({ length: n }, (_, i) => V.makeEntry(V.forSentence("s" + i, "t", "", "中文"), "id" + i, new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString())));
  const ok = await openPage({ stored: many(4499) });
  assert.equal(ok.$("banner").textContent, "");
  const near = await openPage({ stored: many(4500) });
  assert.equal(near.$("banner").textContent, "快满了，建议先导出（4500/5000）。");
  assert.ok(near.$("banner").textContent.includes("快满了，建议先导出"));
  const full = await openPage({ stored: many(5000) });
  assert.equal(full.$("banner").textContent, "已满（5000/5000）。请先导出并清理一些条目，否则无法再加星标。");
  assert.equal(full.$("banner").classList.contains("err"), true);
  assert.equal(full.$("count").textContent, "共 5000 条（上限 5000 条）");
  assert.equal(full.$("export").disabled, false);
  assert.equal(full.$("clear").disabled, false);
});

test("只读 (更新版本的数据): 提示, 能看能导出, 不能删除和清空, 也不发消息", async () => {
  const future = { schemaVersion: 3, entries: SEED.map((e) => ({ ...e })) };
  const p = await openPage({ stored: future });
  assert.equal(p.$("banner").textContent, "这份生词本由更新版本的扩展保存。可以查看和导出，但不能修改；请更新扩展后再编辑。");
  assert.equal(p.items().length, 3);
  assert.equal(p.$("export").disabled, false);
  assert.equal(p.$("clear").disabled, true);
  assert.equal(p.$("delete").disabled, true);
  assert.equal(p.$("selectAll").disabled, true);
  assert.equal(p.items()[0].children[0].disabled, true);
  p.$("export").click();
  assert.equal(p.downloads.length, 1);
  p.$("clear").click();
  await settle();
  assert.deepEqual(sentMessages, []);
  assert.equal(local.vocabulary, future);
});

test("读不懂的数据: 提示, 不列出, 不能导出和修改", async () => {
  const bad = { schemaVersion: 1, entries: "oops" };
  const p = await openPage({ stored: bad });
  assert.equal(p.$("banner").textContent, "已存的生词本数据读不懂，为了不覆盖原数据，不会写入任何内容。点“备份原数据并重新开始”会先保留一份原数据，再从空白开始。");
  assert.equal(p.$("reset").hidden, false, "the way out is offered");
  assert.equal(p.$("reset").disabled, false);
  assert.equal(p.items().length, 0);
  assert.equal(p.$("empty").textContent, "", "不说 \"还没有生词\", 因为数据其实还在");
  for (const id of ["export", "delete", "clear", "selectAll"]) assert.equal(p.$(id).disabled, true, id);
  assert.equal(local.vocabulary, bad);
});

test("界面语言跟随 uiLang 设置: 英文, 以及改设置后跟着变", async () => {
  const p = await openPage({ lang: "en" });
  assert.equal(p.$("count").textContent, "3 entries (limit 5000)");
  assert.equal(p.$("export").textContent, "Export to Anki (3)");
  assert.equal(p.items()[0].children[1].children[0].textContent, "Sentence");
  assert.equal(p.doc.title, "Vocabulary book - Bili Index Translate");
  assert.equal(p.$("search").placeholder, "Text, translation or meaning");
  for (const fn of changedListeners) fn({ uiLang: { newValue: "zh-CN" } }, "sync");
  assert.equal(p.$("export").textContent, "导出到 Anki（3 条）");
  assert.equal(p.doc.title, "生词本 - Bili Index Translate");
});

// ---- 静态检查 -----------------------------------------------------------------------------------

test("vocabulary.html: 脚本顺序, 没有内联脚本, 每个文字键两种语言都有, JS 用到的元素 id 都在", () => {
  const scripts = [...HTML.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]);
  assert.deepEqual(scripts.map((a) => /src="([^"]+)"/.exec(a)[1]), ["i18n.js", "speech.js", "vocab.js", "vocabulary.js"]);
  assert.ok(scripts.every((a) => /src=/.test(a)), "MV3 页面不允许内联脚本");
  assert.ok(!/\son\w+=/.test(HTML), "没有内联事件处理");

  const keys = [...HTML.matchAll(/data-t(?:-placeholder)?="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(keys.length >= 8);
  for (const lang of I18N.LANGS) for (const k of keys) assert.ok(I18N.MESSAGES[lang][k], lang + " " + k);

  const ids = new Set([...HTML.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const m of SOURCE.matchAll(/\$\("([^"]+)"\)/g)) assert.ok(ids.has(m[1]), "vocabulary.js uses #" + m[1]);
  for (const id of ["search", "export", "delete", "clear", "list", "count", "status", "banner"]) assert.ok(ids.has(id), id);

  // 控件有标签, 状态区域是 role=status
  assert.match(HTML, /<label for="search"/);
  assert.match(HTML, /id="status" role="status"/);
  assert.match(HTML, /id="banner" class="banner" role="status"/);
  assert.match(HTML, /id="count" role="status"/);
});

test("vocabulary.js 里用到的 vocab.* 文字键两种语言都有", () => {
  const used = new Set([...SOURCE.matchAll(/\btr\(\s*(?:[^"'()]*\?\s*)?"([\w.]+)"/g)].map((m) => m[1]));
  for (const m of SOURCE.matchAll(/"((?:vocab|speech|study)\.[\w.]+)"/g)) used.add(m[1]);
  assert.ok(used.size >= 20);
  for (const lang of I18N.LANGS) for (const k of used) assert.ok(I18N.MESSAGES[lang][k], lang + " " + k);
});

test("没有新权限, 生词本不用 storage.sync, 内容脚本列表里有 vocab.js 和 vocab-star.js", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.permissions, ["storage", "contextMenus", "activeTab", "scripting", "declarativeNetRequest"]);
  const js = manifest.content_scripts[0].js;
  assert.ok(js.indexOf("vocab.js") > js.indexOf("speech.js") && js.indexOf("vocab.js") < js.indexOf("content.js"));
  assert.ok(js.indexOf("content/vocab-star.js") < js.indexOf("content.js"));
  for (const file of ["vocab.js", "bg/vocab.js", "vocabulary.js", "content/vocab-star.js"]) {
    const text = fs.readFileSync(path.join(EXT, file), "utf8");
    assert.ok(!/storage\.sync\.(set|remove)/.test(text), file + " writes nothing to storage.sync");
    assert.ok(!/downloads/.test(text), file + " does not use the downloads API");
  }
  const bgCode = fs.readFileSync(path.join(EXT, "bg/vocab.js"), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.ok(!/storage\.sync/.test(bgCode), "bg/vocab.js code never touches storage.sync");
});

test("设置页有\"打开生词本\"链接, 指向 vocabulary.html", () => {
  const html = fs.readFileSync(path.join(EXT, "options.html"), "utf8");
  assert.match(html, /<a id="openVocabulary" href="vocabulary\.html" target="_blank" rel="noopener" data-i18n="vocab\.link">Open the vocabulary book<\/a>/);
  assert.equal(I18N.PAGE_TEXT["zh-CN"]["vocab.link"], "打开生词本");
});

test("备份原数据并重新开始: 只在读不懂时出现; 先确认, 取消不发消息; 确认后原值进备份键, 书从空白开始", async () => {
  const ok = await openPage();
  assert.equal(ok.$("reset").hidden, true, "readable data: no reset button");
  const newer = await openPage({ stored: { schemaVersion: 3, entries: [] } });
  assert.equal(newer.$("reset").hidden, true, "newer data waits for an update, it is never reset");

  const bad = { schemaVersion: 1, entries: "oops" };
  const no = await openPage({ stored: bad, confirmAnswer: false });
  no.$("reset").click();
  await settle();
  assert.equal(no.confirms.length, 1);
  assert.deepEqual(sentMessages, []);
  assert.equal(local.vocabulary, bad);

  const yes = await openPage({ stored: bad, confirmAnswer: true });
  yes.$("reset").click();
  await settle();
  assert.deepEqual(sent(), [{ type: "BILI_VOCAB_RESET" }]);
  const backups = Object.keys(local).filter((k) => k.startsWith("vocabularyBackup-"));
  assert.equal(backups.length, 1);
  assert.deepEqual(local[backups[0]], bad);
  assert.deepEqual(local.vocabulary, { schemaVersion: 2, entries: [] });
  assert.equal(yes.$("reset").hidden, true, "readable again");
  assert.equal(yes.$("status").textContent, "读不懂的数据已备份为 " + backups[0] + "，生词本从空白开始。");
});


// ---- 原句和复习次数 -------------------------------------------------------------------------------------------

const ctxOf = (text, word, evidence = []) => {
  const start = text.indexOf(word);
  return { text, start, end: start + word.length, evidence, addedAt: "2026-04-01T00:00:00.000Z" };
};
const withSenses = () => [
  entry("word", "key", {
    id: "key-1",
    addedAt: "2026-05-02T00:00:00.000Z",
    meaning: "钥匙",
    contexts: [ctxOf("She unlocked the door with her key.", "key", ["unlocked the door"]), ctxOf("Keys on the table.", "Keys")],
    review: { right: 3, wrong: 1, lastAt: "2026-05-03T00:00:00.000Z" }
  }),
  entry("word", "key", { id: "key-2", addedAt: "2026-05-01T00:00:00.000Z", meaning: "关键的", contexts: [] })
];

test("详情: 原句列表 (选中的词加粗, 线索短语高亮) 和复习次数; 没有原句和复习就不显示这两项", async () => {
  const p = await openPage({ stored: V.makeStore(withSenses()) });
  const detail = p.$("detailBody");
  assert.ok(detail.textContent.includes("原句"));
  assert.ok(detail.textContent.includes("She unlocked the door with her key."));
  assert.ok(detail.textContent.includes("Keys on the table."));
  assert.deepEqual(detail.querySelectorAll("b").map((b) => b.textContent), ["key", "Keys"]);
  assert.deepEqual(detail.querySelectorAll("mark").map((m) => m.textContent), ["unlocked the door"]);
  assert.ok(detail.textContent.includes("复习"));
  assert.ok(detail.textContent.includes("对 3 次，错 1 次"));

  p.items()[1].children[1].click(); // 另一个义项: 没有原句, 没有复习
  const bare = p.$("detailBody");
  assert.ok(bare.textContent.includes("关键的"));
  assert.equal(bare.querySelectorAll("b").length, 0);
  assert.ok(!bare.textContent.includes("原句") && !bare.textContent.includes("复习"));
});

test("详情: 线索和选中词重叠时两种样式都有; 下标越界或线索找不到就不加粗 / 不高亮, 原文照样显示", async () => {
  const text = "She unlocked the door with her key.";
  const entries = [
    entry("word", "key", {
      id: "k1",
      addedAt: "2026-05-01T00:00:00.000Z",
      meaning: "钥匙",
      contexts: [
        { text, start: 4, end: 20, evidence: ["unlocked the door"], addedAt: "2026-04-01T00:00:00.000Z" }, // 重叠
        { text, start: 99, end: 120, evidence: ["no such phrase"], addedAt: "2026-04-01T00:00:00.000Z" }, // 越界, 线索找不到
        { text: "<b>x</b> & y", start: 3, end: 4, evidence: [], addedAt: "2026-04-01T00:00:00.000Z" }
      ]
    })
  ];
  const p = await openPage({ stored: V.makeStore(entries) });
  const lines = p.$("detailBody").querySelectorAll(".ctx");
  assert.equal(lines.length, 3);
  assert.equal(lines[0].textContent, text, "分段后拼起来还是原文");
  assert.equal(lines[0].querySelectorAll("b").map((b) => b.textContent).join(""), text.slice(4, 20));
  assert.equal(lines[0].querySelectorAll("mark").map((m) => m.textContent).join(""), "unlocked the door");
  assert.equal(lines[1].textContent, text);
  assert.equal(lines[1].querySelectorAll("b").length, 0);
  assert.equal(lines[1].querySelectorAll("mark").length, 0);
  assert.equal(lines[2].textContent, "<b>x</b> & y", "原句里的标记当普通文字");
  assert.equal(lines[2].querySelectorAll("b").map((b) => b.textContent).join(""), "x", "下标 3..4 是 x");
});

test("列表: 同一个词的几个义项各占一行, 用释义和原句数区分", async () => {
  const p = await openPage({ stored: V.makeStore(withSenses()) });
  assert.equal(p.items().length, 2);
  const [first, second] = [p.itemText(p.items()[0]), p.itemText(p.items()[1])];
  assert.ok(first.includes("key") && first.includes("钥匙") && first.includes("原句 2 句"));
  assert.ok(second.includes("key") && second.includes("关键的") && !second.includes("原句"));
});
