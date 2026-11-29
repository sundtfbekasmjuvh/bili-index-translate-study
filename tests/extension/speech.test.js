"use strict";

// 朗读: 选语音 (绝不用别的语言的语音), 等浏览器加载语音列表, 按文字判断语种 (和桌面端规则一致).
const test = require("node:test");
const assert = require("node:assert/strict");
const speech = require("../../bili-index-translate/speech.js");

const V = (lang, name = lang, isDefault = false) => ({ lang, name, default: isDefault });

test("pickVoice: exact language first, then the same primary language, never another language", () => {
  const voices = [V("en-US", "David"), V("es-MX", "Sabina"), V("ja-JP", "Haruka"), V("es-ES", "Helena")];
  assert.equal(speech.pickVoice(voices, "es-ES").name, "Helena");
  assert.equal(speech.pickVoice(voices, "es-AR").name, "Sabina"); // first es-* voice
  assert.equal(speech.pickVoice(voices, "JA-jp").name, "Haruka"); // case-insensitive
  assert.equal(speech.pickVoice(voices, "uk-UA"), null);
  assert.equal(speech.pickVoice(voices, "zh-CN"), null);
});

test("pickVoice: the default voice wins among matches; underscores and empty input are handled", () => {
  const voices = [V("en-GB", "Hazel"), V("en_US", "Zira"), V("en-US", "Mark", true)];
  assert.equal(speech.pickVoice(voices, "en-US").name, "Mark");
  assert.equal(speech.pickVoice([V("en_US", "Zira")], "en-US").name, "Zira");
  assert.equal(speech.pickVoice([V("en-GB", "Hazel"), V("en-AU", "Catherine", true)], "en-NZ").name, "Catherine");
  assert.equal(speech.pickVoice([], "en-US"), null);
  assert.equal(speech.pickVoice(null, "en-US"), null);
  assert.equal(speech.pickVoice(voices, ""), null);
  assert.equal(speech.pickVoice([{ name: "no language" }], "en-US"), null);
});

function fakeSynth(initial) {
  let voices = initial;
  const listeners = new Set();
  return {
    getVoices: () => voices,
    addEventListener: (type, fn) => type === "voiceschanged" && listeners.add(fn),
    removeEventListener: (type, fn) => listeners.delete(fn),
    load(next) {
      voices = next;
      for (const fn of [...listeners]) fn();
    },
    listenerCount: () => listeners.size
  };
}

test("waitForVoices: resolves at once when the list is filled", async () => {
  const synth = fakeSynth([V("en-US")]);
  const voices = await speech.waitForVoices(synth, 10000);
  assert.equal(voices.length, 1);
  assert.equal(synth.listenerCount(), 0);
});

test("waitForVoices: waits for voiceschanged, then removes its listener", async () => {
  const synth = fakeSynth([]);
  const pending = speech.waitForVoices(synth, 10000);
  assert.equal(synth.listenerCount(), 1);
  synth.load([]); // an event with a still empty list keeps waiting
  assert.equal(synth.listenerCount(), 1);
  synth.load([V("ja-JP")]);
  const voices = await pending;
  assert.deepEqual(voices.map((v) => v.lang), ["ja-JP"]);
  assert.equal(synth.listenerCount(), 0);
});

test("waitForVoices: gives up after the timeout with an empty list (no voice installed)", async () => {
  const synth = fakeSynth([]);
  const voices = await speech.waitForVoices(synth, 5);
  assert.deepEqual(voices, []);
  assert.equal(synth.listenerCount(), 0);
});

test("waitForVoices: a missing or broken speech object gives an empty list", async () => {
  assert.deepEqual(await speech.waitForVoices(null, 5), []);
  assert.deepEqual(await speech.waitForVoices({ getVoices() { throw new Error("blocked"); } }, 5), []);
});

test("detectLanguage: scripts", () => {
  assert.equal(speech.detectLanguage("日本語のテキスト"), "ja-JP");
  assert.equal(speech.detectLanguage("中文里夹了一个カタカナ"), "ja-JP"); // any kana means Japanese
  assert.equal(speech.detectLanguage("한국어 문장"), "ko-KR");
  assert.equal(speech.detectLanguage("这是中文"), "zh-CN");
  assert.equal(speech.detectLanguage("Привет, мир"), "ru-RU");
  assert.equal(speech.detectLanguage("Καλημέρα"), "el-GR");
  assert.equal(speech.detectLanguage("مرحبا بالعالم"), "ar-SA");
  assert.equal(speech.detectLanguage("שלום עולם"), "he-IL");
  assert.equal(speech.detectLanguage("สวัสดีครับ"), "th-TH");
  assert.equal(speech.detectLanguage("नमस्ते दुनिया"), "hi-IN");
});

test("detectLanguage: Latin script by common words and letters, null when unclear", () => {
  assert.equal(speech.detectLanguage("The cat is in the house and it is warm."), "en-US");
  assert.equal(speech.detectLanguage("El gato está en la casa y no quiere salir."), "es-ES");
  assert.equal(speech.detectLanguage("Le chat est dans la maison et nous sommes là."), "fr-FR");
  assert.equal(speech.detectLanguage("Die Katze ist nicht im Haus und ich bin müde."), "de-DE");
  assert.equal(speech.detectLanguage("Il gatto non è nella casa, questo è certo."), "it-IT");
  assert.equal(speech.detectLanguage("O gato não está em casa com uma amiga."), "pt-PT");
  assert.equal(speech.detectLanguage("¿Qué?"), "es-ES"); // ¿ is Spanish only
  assert.equal(speech.detectLanguage("Hello"), null);
  assert.equal(speech.detectLanguage("12345 !!!"), null);
  assert.equal(speech.detectLanguage(""), null);
  assert.equal(speech.detectLanguage(null), null);
});

test("guessLanguage: falls back to en-US when the text shows no language", () => {
  assert.equal(speech.guessLanguage("Hello"), "en-US");
  assert.equal(speech.guessLanguage("La casa es grande y la puerta es roja."), "es-ES");
  assert.equal(speech.FALLBACK, "en-US");
});

test("languageName: follows the interface language and keeps unknown tags", () => {
  assert.equal(speech.languageName("ja-JP", "en"), "Japanese");
  assert.equal(speech.languageName("ja-JP", "zh-CN"), "日语");
  assert.equal(speech.languageName("es_MX", "en"), "Spanish");
  assert.equal(speech.languageName("", "en"), "");
  assert.equal(speech.primary("pt-BR"), "pt");
});
