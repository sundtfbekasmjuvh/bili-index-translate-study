"use strict";

// "Meaning in this sentence" in the background: the prompts (unchanged without a sentence), the checks on the
// sentence a page sends, the evidence a card carries, and the study cache that tells one sentence from another.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { storageArea } = require("../support/fake-storage");

const settings = { proxy: "" };
const local = { glossary: "" };
const calls = [];
let respond;

globalThis.chrome = { storage: { sync: storageArea(settings), local: storageArea(local) } };
globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), body: JSON.parse(init.body) });
  return respond(init);
};

const bg = require("../../bili-index-translate/background.js");

const SENTENCE_1 = "She unlocked the door with her key.";
const SENTENCE_2 = "Press the Enter key.";
const ctx1 = { text: SENTENCE_1, start: 31, end: 34 };
const ctx2 = { text: SENTENCE_2, start: 16, end: 19 };
const sha = (x) => crypto.createHash("sha256").update(JSON.stringify(x)).digest("hex");

test("提示词: 没有 context 时和这次改动之前逐字相同", () => {
  // The hashes are of buildStudyMessages' output before the sentence was added (computed from the previous code).
  assert.equal(sha(bg.buildStudyMessages("key", "中文", [{ source: "key", target: "键" }], "en")), "5c12016e5101de11730f1c101cae3f55d778a43fe71ab3735508e54b7a3ce369");
  assert.equal(sha(bg.buildStudyMessages("key", "English", [], "auto")), "c50c343d70be236a76b600c92354cccf5c94373f665077693062948a6f266fbe");
  assert.equal(sha(bg.buildStudyMessages("key", "日本語", [], "ja")), "4831297c58317259355475aa25cb9b39ec6072885da1b3e5f1c00f9c27b1854a");
  for (const none of [undefined, null]) {
    assert.deepEqual(bg.buildStudyMessages("key", "中文", [], "auto", none), bg.buildStudyMessages("key", "中文", [], "auto"));
    assert.equal(bg.studySystemPrompt("English", "auto", none), bg.studySystemPrompt("English"));
    assert.equal(bg.buildStudyUserPrompt("key", "English", [], none), bg.buildStudyUserPrompt("key", "English"));
  }
});

test("提示词: 有 context 时中文和非中文模板都加一段, 整句里选中的词用【】标出, 原有内容不变", () => {
  for (const target of ["中文", "English"]) {
    const plain = bg.buildStudyMessages("key", target, [], "auto");
    const withCtx = bg.buildStudyMessages("key", target, [], "auto", ctx1);
    assert.ok(withCtx[0].content.startsWith(plain[0].content), target + ": system prompt only grows at the end");
    assert.ok(withCtx[1].content.startsWith(plain[1].content), target + ": user prompt only grows at the end");
    assert.match(withCtx[0].content, /evidence/);
    assert.match(withCtx[1].content, /She unlocked the door with her 【key】\./);
    assert.ok(!withCtx[1].content.includes("Press the Enter key"));
    assert.ok(!plain[0].content.includes("evidence"));
  }
  assert.match(bg.buildStudyMessages("key", "中文", [], "auto", ctx1)[0].content, /meaning[^]*只写这个词在这一句里的意思/);
  assert.match(bg.buildStudyMessages("key", "English", [], "auto", ctx1)[0].content, /meaning[^]*only what the word means in this sentence/);
  assert.match(bg.buildStudyMessages("key", "English", [], "auto", ctx1)[0].content, /1-3 phrases copied verbatim/);
});

test("cleanStudyContext: 句子不超过 600, 下标合法, 标出的范围就是选中的文字, 否则当没有", () => {
  assert.deepEqual(bg.cleanStudyContext({ ...ctx1, extra: 1 }, "key"), ctx1);
  assert.equal(bg.cleanStudyContext(ctx1, "door"), null, "marked range is not the selected text");
  assert.deepEqual(bg.cleanStudyContext({ text: "a  b  c d", start: 0, end: 7 }, "a b c"), { text: "a  b  c d", start: 0, end: 7 }, "white space differences do not matter");
  assert.equal(bg.cleanStudyContext({ text: "x".repeat(601), start: 0, end: 1 }, "x"), null);
  assert.notEqual(bg.cleanStudyContext({ text: "x".repeat(600), start: 0, end: 1 }, "x"), null);
  for (const bad of [null, undefined, "s", 1, [], { text: 5, start: 0, end: 1 }, { text: "  ", start: 0, end: 1 }, { text: "abc", start: -1, end: 2 }, { text: "abc", start: 2, end: 2 }, { text: "abc", start: 0, end: 4 }, { text: "abc", start: 0.5, end: 2 }, { text: "abc", start: "0", end: 2 }]) {
    assert.equal(bg.cleanStudyContext(bad, "a"), null, JSON.stringify(bad));
  }
});

test("缓存键: 有 context 才不同, 句子和起止都进键", () => {
  assert.equal(bg.studyContextKey(null), "");
  assert.notEqual(bg.studyContextKey(ctx1), bg.studyContextKey(ctx2));
  assert.notEqual(bg.studyContextKey(ctx1), bg.studyContextKey({ ...ctx1, start: 30 }));
  assert.notEqual(bg.studyContextKey(ctx1), bg.studyContextKey({ ...ctx1, end: 35 }));
  assert.notEqual(bg.studyContextKey(ctx1), "");
});

test("evidence: 字符串数组, 去空白, 最多 3 条, 每条不超过 80 (太长的丢掉), 非字符串和重复的丢掉", () => {
  const card = (evidence) => bg.parseStudyCardJson(JSON.stringify({ mode: "word", cards: [{ term: "key", meaning: "钥匙", evidence }] }), "key", "auto").cards[0];
  assert.deepEqual(card([" with her key ", "unlocked the door"]).evidence, ["with her key", "unlocked the door"]);
  assert.deepEqual(card(["a", "b", "c", "d", "e"]).evidence, ["a", "b", "c"]);
  assert.deepEqual(card(["x".repeat(81), "ok", "x".repeat(80)]).evidence, ["ok", "x".repeat(80)]);
  assert.deepEqual(card(["", "  ", 5, null, "same", "same"]).evidence, ["same"]);
  assert.equal(card("not an array").evidence, undefined);
  assert.equal(card(undefined).evidence, undefined);
  assert.equal("evidence" in card([]), false, "a card without evidence keeps its old shape");
});

test("evidence: 流式的部分结果里完整的卡片也带 evidence", () => {
  const raw = '{"mode":"word","sourceLang":"en-US","grammarNote":"","cards":[{"term":"key","meaning":"钥匙","evidence":["unlocked the door"]}';
  const deck = bg.extractPartialStudyDeck(raw, "key", "auto");
  assert.deepEqual(deck.cards[0].evidence, ["unlocked the door"]);
});

const reply = (evidence) => JSON.stringify({ mode: "word", sourceLang: "en-US", grammarNote: "", cards: [{ term: "key", meaning: "钥匙", evidence }] });
const sse = (content) =>
  new Response("data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\ndata: [DONE]\n\n", {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" }
  });
const json = (content) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "content-type": "application/json" } });

test("streamStudyCard: 同一个 key 在两句里是两次请求, 同一句再来一次命中缓存, 请求里只有这一句", async () => {
  calls.length = 0;
  respond = () => sse(reply(["unlocked the door"]));
  const a = await bg.streamStudyCard("key", "", () => {}, undefined, ctx1);
  assert.equal(a.ok, true);
  assert.deepEqual(a.deck.cards[0].evidence, ["unlocked the door"]);
  respond = () => sse(reply(["Enter"]));
  const b = await bg.streamStudyCard("key", "", () => {}, undefined, ctx2);
  assert.equal(b.cached, undefined, "the second sentence is not served from the first one's card");
  assert.deepEqual(b.deck.cards[0].evidence, ["Enter"]);
  assert.equal(calls.length, 2);
  const sent = (call) => JSON.stringify(call.body.messages);
  assert.ok(sent(calls[0]).includes("her 【key】"));
  assert.ok(!sent(calls[0]).includes("Enter key"));
  assert.ok(sent(calls[1]).includes("the Enter 【key】"));
  assert.ok(!sent(calls[1]).includes("unlocked"));

  const again = await bg.streamStudyCard("key", "", () => {}, undefined, ctx1);
  assert.equal(again.cached, true);
  assert.deepEqual(again.deck.cards[0].evidence, ["unlocked the door"]);
  assert.equal(calls.length, 2);
});

test("streamStudyCard: 普通卡片和带句子的卡片不共用缓存, 不合法的 context 当普通卡片 (请求里没有句子)", async () => {
  calls.length = 0;
  respond = () => sse(reply(undefined));
  const word = "lock" + Math.random().toString(36).slice(2);
  const plain = await bg.streamStudyCard(word, "", () => {});
  assert.equal(plain.ok, true);
  assert.equal(calls.length, 1);
  assert.ok(!JSON.stringify(calls[0].body.messages).includes("【"));

  const sentence = "I " + word + " it.";
  const withCtx = await bg.streamStudyCard(word, "", () => {}, undefined, { text: sentence, start: 2, end: 2 + word.length });
  assert.equal(withCtx.cached, undefined, "a card with a sentence is a different request");
  assert.equal(calls.length, 2);

  const bad = await bg.streamStudyCard(word, "", () => {}, undefined, { text: sentence, start: 3, end: 5 });
  assert.equal(bad.cached, true, "a context that does not fit the selection is dropped: the plain card");
  assert.equal(calls.length, 2);
  const tooLong = await bg.streamStudyCard(word, "", () => {}, undefined, { text: "x".repeat(601), start: 0, end: word.length });
  assert.equal(tooLong.cached, true);
  assert.equal(calls.length, 2);
});

test("generateStudyCard (非流式): 带 context 的请求带句子, 缓存区分两句, 不合法的 context 忽略", async () => {
  calls.length = 0;
  respond = () => json(reply(["unlocked the door"]));
  const word = "key";
  const a = await bg.generateStudyCard(word, "", { text: "She unlocked the door with her key, twice.", start: 31, end: 34 });
  assert.equal(a.ok, true);
  assert.deepEqual(a.deck.cards[0].evidence, ["unlocked the door"]);
  assert.ok(JSON.stringify(calls[0].body.messages).includes("her 【key】, twice"));
  respond = () => json(reply(["Enter"]));
  const b = await bg.generateStudyCard(word, "", { text: "Press the Enter key twice.", start: 16, end: 19 });
  assert.equal(b.cached, undefined);
  assert.equal(calls.length, 2);
  const again = await bg.generateStudyCard(word, "", { text: "She unlocked the door with her key, twice.", start: 31, end: 34 });
  assert.equal(again.cached, true);
  assert.equal(calls.length, 2);
  const ignored = await bg.generateStudyCard(word + "x", "", { text: "nope", start: 0, end: 99 });
  assert.equal(ignored.ok, true);
  assert.ok(!JSON.stringify(calls[2].body.messages).includes("【"));
});
