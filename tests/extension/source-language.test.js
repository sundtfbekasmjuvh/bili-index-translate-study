"use strict";

// 原文语言设置: 目录和判断规则 (speech.js), 提示词, DeepLX source_lang, 学习卡片兜底, 缓存键, 默认设置.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { storageArea } = require("../support/fake-storage");

const EXT = path.resolve(__dirname, "../../bili-index-translate");
const speech = require(path.join(EXT, "speech.js"));

const sync = {};
const local = { glossary: "", key: "k" };
const calls = [];
globalThis.chrome = { storage: { sync: storageArea(sync), local: storageArea(local) } };
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push({ url: String(url), body });
  const payload = body.messages
    ? { choices: [{ message: { content: "译文" } }] }
    : { code: 200, data: "译文", source_lang: "EN", target_lang: "ZH" };
  return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
};
const bg = require(path.join(EXT, "background.js"));
const { volatileTranslateCache } = require(path.join(EXT, "bg/core.js"));

function reset(overrides) {
  calls.length = 0;
  for (const k of Object.keys(sync)) delete sync[k];
  Object.assign(sync, overrides);
  volatileTranslateCache.clear();
}

test("目录: 自动之外 10 种语言, 顺序和中英文名照桌面端", () => {
  assert.equal(speech.AUTO, "auto");
  assert.deepEqual(
    speech.SOURCE_LANGUAGES.map((l) => [l.code, l.en, l.zh]),
    [
      ["en", "English", "英语"],
      ["ja", "Japanese", "日语"],
      ["ko", "Korean", "韩语"],
      ["zh", "Chinese", "中文"],
      ["es", "Spanish", "西班牙语"],
      ["fr", "French", "法语"],
      ["de", "German", "德语"],
      ["it", "Italian", "意大利语"],
      ["pt", "Portuguese", "葡萄牙语"],
      ["ru", "Russian", "俄语"]
    ]
  );
  const ja = speech.findSourceLanguage("ja");
  assert.equal(speech.sourceLabel(ja, "zh-CN"), "日语 · Japanese");
  assert.equal(speech.sourceLabel(ja, "en"), "Japanese");
  assert.equal(speech.findSourceLanguage("JA"), null, "区分大小写: JA 是列表外的值");
});

test("promptName: 列表里的代码给英文名, 其余原样", () => {
  assert.equal(speech.promptName("ja"), "Japanese");
  assert.equal(speech.promptName(" JA "), "Japanese");
  assert.equal(speech.promptName("pt"), "Portuguese");
  assert.equal(speech.promptName("Klingon"), "Klingon");
  assert.equal(speech.promptName(""), "");
});

test("speechTag: 照桌面 Explicit 表; auto, 空和未知值没有标签", () => {
  const cases = {
    en: "en-US", ja: "ja-JP", ko: "ko-KR", zh: "zh-CN", es: "es-ES", fr: "fr-FR", de: "de-DE", it: "it-IT",
    pt: "pt-PT", ru: "ru-RU", JA: "ja-JP", "pt-BR": "pt-BR", pt_br: "pt-BR", "zh-Hant": "zh-TW", jp: "ja-JP", uk: "uk-UA"
  };
  for (const [value, tag] of Object.entries(cases)) assert.equal(speech.speechTag(value), tag, value);
  for (const value of ["auto", "AUTO", "", "  ", undefined, null, "xx", 5]) assert.equal(speech.speechTag(value), null, String(value));
});

test("guessLanguage(text, setting): 明确设置优先, 否则判断文字, 都没有则 en-US", () => {
  assert.equal(speech.guessLanguage("木漏れ日", "auto"), "ja-JP");
  assert.equal(speech.guessLanguage("日本語", "auto"), "zh-CN", "只有汉字的日文词, 自动时判成中文");
  assert.equal(speech.guessLanguage("日本語", "ja"), "ja-JP", "明确指定后按日语读");
  assert.equal(speech.guessLanguage("hello", "fr"), "fr-FR");
  assert.equal(speech.guessLanguage("こんにちは", "xx"), "ja-JP", "不认识的设置值退回文字判断");
  assert.equal(speech.guessLanguage("Hola, ¿cómo estás?"), "es-ES");
  assert.equal(speech.guessLanguage("", undefined), "en-US");
  assert.equal(speech.guessLanguage("12345", "auto"), "en-US");
});

test("默认设置有 source: auto, 后台和选项页一致, 安装时补上缺失的项", async () => {
  assert.equal(require(path.join(EXT, "bg/core.js")).DEFAULTS.source, "auto");
  const optionsJs = fs.readFileSync(path.join(EXT, "options.js"), "utf8");
  const block = /const DEFAULTS = \{[\s\S]*?\n\};/.exec(optionsJs)[0];
  assert.match(block, /source: "auto"/);

  reset({ base: "http://127.0.0.1:9/v1", target: "English" });
  const filled = await bg.fillMissingSyncDefaults();
  assert.equal(sync.source, "auto");
  assert.equal(filled.source, "auto");
  reset({ source: "ja" });
  await bg.fillMissingSyncDefaults();
  assert.equal(sync.source, "ja", "已存的值不被覆盖");
});

test("提示词: 明确设置时非 Index 模型的翻译, 沉浸式, 识图, 学习卡片带英文名; 自动时与以前完全一样", () => {
  const args = ["Hi", "English", "gpt-4o", "https://api.openai.com/v1", []];
  const auto = bg.buildTranslateMessages(...args);
  assert.deepEqual(bg.buildTranslateMessages(...args, "auto"), auto);
  assert.deepEqual(bg.buildTranslateMessages(...args, ""), auto);
  assert.equal(auto[0].content.includes(" from "), false);
  assert.match(auto[0].content, /Translate the user text into English\./);
  const ja = bg.buildTranslateMessages(...args, "ja");
  assert.match(ja[0].content, /Translate the user text from Japanese into English\./);
  assert.match(bg.buildTranslateMessages(...args, "Klingon")[0].content, /from Klingon into/);

  const imm = ["a", "b"];
  const immArgs = [imm, "English", "gpt-4o", "https://api.openai.com/v1", []];
  assert.equal(bg.buildImmersiveBatchMessages(...immArgs)[0].content.includes(" from "), false);
  assert.match(bg.buildImmersiveBatchMessages(...immArgs, "fr")[0].content, /, \.\.\. from French into English\./);

  const vis = ["data:image/png;base64,AA==", "English", "gpt-4o", "https://api.openai.com/v1", ""];
  const visText = (source) => bg.buildVisionTranslateMessages(...vis, source)[0].content[0].text;
  assert.match(visText("auto"), /^Read the text in the image and translate/);
  assert.match(visText("ko"), /^Read the Korean text in the image and translate/);

  assert.equal(bg.studySystemPrompt("English"), bg.studySystemPrompt("English", "auto"));
  assert.match(bg.studySystemPrompt("English", "de"), /expert multilingual language tutor\. The user's text is in German\.\n/);
  assert.equal(bg.buildStudyMessages("x", "English", [], "de")[0].content, bg.studySystemPrompt("English", "de"));
});

test("提示词: Index 模型的中文模板和中文目标学习卡片, 明确时带中文名, 自动时与以前逐字一致", () => {
  const M = "Index-Translate-9B";
  const G = [{ source: "A", target: "B" }];
  const first = (msgs) => msgs[0].content;
  const vis = (src, gl) => bg.buildVisionTranslateMessages("data:x", "中文", M, "", gl || "", src)[0].content[0].text;

  // 简单翻译
  const simpleAuto = "请将以下文本翻译为中文，直接输出翻译结果，不要进行任何解释。\n\nHi";
  assert.equal(first(bg.buildTranslateMessages("Hi", "中文", M, "")), simpleAuto);
  assert.equal(first(bg.buildTranslateMessages("Hi", "中文", M, "", [], "auto")), simpleAuto);
  assert.equal(
    first(bg.buildTranslateMessages("Hi", "中文", M, "", [], "ja")),
    "请将以下日语文本翻译为中文，直接输出翻译结果，不要进行任何解释。\n\nHi"
  );
  // 带术语的翻译
  const gAuto = first(bg.buildTranslateMessages("Hi", "中文", M, "", G));
  assert.equal(
    gAuto,
    "请将以下文本翻译成中文，并且严格遵循所有约束要求。\n\n【源文】\nHi\n\n【约束要求】\n1. 【硬性要求】专名/术语对照: A\u2192B\n\n只输出译文，不要有任何额外说明。"
  );
  assert.equal(first(bg.buildTranslateMessages("Hi", "中文", M, "", G, "auto")), gAuto);
  assert.equal(first(bg.buildTranslateMessages("Hi", "中文", M, "", G, "ko")), gAuto.replace("以下文本", "以下韩语文本"));
  // 沉浸式批量
  const imAuto = first(bg.buildImmersiveBatchMessages(["a", "b"], "中文", M, "", []));
  assert.match(imAuto, /^请将以下带有\u3016P0\u3017段落标记的文本逐段翻译成中文，并且严格遵循所有约束要求。\n\n【源文】\n/);
  assert.equal(first(bg.buildImmersiveBatchMessages(["a", "b"], "中文", M, "", [], "auto")), imAuto);
  assert.equal(
    first(bg.buildImmersiveBatchMessages(["a", "b"], "中文", M, "", [], "fr")),
    imAuto.replace("段落标记的文本", "段落标记的法语文本")
  );
  // 识图
  const vAuto = vis("auto");
  assert.match(vAuto, /^请识别图片中的文本并将其翻译为中文。\n严格按以下两段标记依次输出/);
  assert.equal(vis("auto", "A=B"), vis(undefined, "A=B"));
  assert.equal(vis("es"), vAuto.replace("图片中的文本", "图片中的西班牙语文本"));
  // 列表外的值原样写
  assert.equal(
    first(bg.buildTranslateMessages("Hi", "中文", M, "", [], "Klingon")),
    simpleAuto.replace("以下文本", "以下Klingon文本")
  );

  // 中文目标学习卡片
  const stAuto = bg.studySystemPrompt("中文");
  assert.equal(bg.studySystemPrompt("中文", "auto"), stAuto);
  assert.equal(bg.studySystemPrompt("中文", ""), stAuto);
  assert.ok(stAuto.startsWith("你是一位精通多语种词汇学与语法的语言私教。\n严格语言规则"));
  assert.equal(
    bg.studySystemPrompt("中文", "ja"),
    stAuto.replace("语言私教。\n", "语言私教。输入的原文是日语。\n")
  );
  assert.ok(bg.studySystemPrompt("中文", "Klingon").includes("输入的原文是Klingon。\n"));
  assert.equal(bg.buildStudyMessages("手紙", "中文", [], "ja")[0].content, bg.studySystemPrompt("中文", "ja"));
  assert.equal(speech.promptNameZh("JA"), "日语");
  assert.equal(speech.promptNameZh("Klingon"), "Klingon");
});

test("DeepLX: source_lang 自动时 auto, 明确时大写代码", () => {
  const url = "https://h.test/translate";
  assert.equal(bg.buildDeeplxRequest(url, "k", "x", "中文").body.source_lang, "auto");
  assert.equal(bg.buildDeeplxRequest(url, "k", "x", "中文", "auto").body.source_lang, "auto");
  assert.equal(bg.buildDeeplxRequest(url, "k", "x", "中文", "").body.source_lang, "auto");
  assert.equal(bg.buildDeeplxRequest(url, "k", "x", "中文", "ja").body.source_lang, "JA");
  assert.equal(bg.buildDeeplxRequest(url, "k", "x", "中文", "pt").body.source_lang, "PT");
});

test("学习卡片兜底: 模型没给语言时, 西/法/德文不再是 en-US, 明确设置优先, 模型给的语言照用", () => {
  const lang = (raw, text, setting) => bg.parseStudyCardJson(raw, text, setting).sourceLang;
  const noLang = '{"mode":"word","cards":[{"term":"x","meaning":"y"}]}';
  assert.equal(lang(noLang, "El niño no sabe por qué la casa es de los abuelos"), "es-ES");
  assert.equal(lang(noLang, "Les enfants sont dans la maison et nous les voyons"), "fr-FR");
  assert.equal(lang(noLang, "Ich weiß nicht, ob der Mann ein Haus hat"), "de-DE");
  assert.equal(lang(noLang, "The cat is in the house"), "en-US");
  assert.equal(lang(noLang, "日本語", "ja"), "ja-JP");
  assert.equal(lang(noLang, "日本語", "auto"), "zh-CN");
  assert.equal(lang(noLang, "bonjour", "es"), "es-ES");
  assert.equal(lang('{"sourceLang":"ko-KR","cards":[{"term":"x","meaning":"y"}]}', "日本語", "ja"), "ko-KR");
  // 解析失败的两条兜底路径也用设置.
  assert.equal(lang("not json at all", "日本語", "ja"), "ja-JP");
  assert.equal(bg.extractPartialStudyDeck('{"mode":"word","cards":[{"term":"x","meaning":"y"},{"term":"z"', "日本語", "ja").sourceLang, "ja-JP");
  assert.equal(bg.inferSourceLang("Les enfants sont dans la maison et nous les voyons"), "fr-FR");
});

test("缓存键含原文语言: 改了设置不再读到旧结果 (DeepLX 和 OpenAI 兼容两条路径)", async () => {
  reset({ apiType: "deeplx", base: "https://deeplx.example.test/translate", target: "中文", source: "auto" });
  await bg.translate("Hello");
  await bg.translate("Hello");
  assert.equal(calls.length, 1, "同一设置命中缓存");
  assert.equal(calls[0].body.source_lang, "auto");

  sync.source = "ja";
  await bg.translate("Hello");
  assert.equal(calls.length, 2, "换了原文语言要重新请求");
  assert.equal(calls[1].body.source_lang, "JA");
  await bg.translate("Hello");
  assert.equal(calls.length, 2);

  reset({ apiType: "openai", base: "https://api.example.test/v1", model: "gpt-4o", target: "English", source: "auto" });
  await bg.translate("Bonjour");
  await bg.translate("Bonjour");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.messages[0].content.includes(" from "), false);
  sync.source = "fr";
  await bg.translate("Bonjour");
  assert.equal(calls.length, 2);
  assert.match(calls[1].body.messages[0].content, /from French into English/);
});
