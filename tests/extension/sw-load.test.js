"use strict";

// Service worker 加载检查: 在 vm 里按真实 service worker 的方式 (经典脚本, importScripts 读文件并在同一全局里执行)
// 执行 background.js, 确认 bg/*.js 全部被 importScripts 加载, 没有抛错 (比如顶层 const 重名),
// 并且所有监听器都在首次同步执行期间注册完毕. Node 里的 require 路径由其他单测覆盖.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { storageArea } = require("../support/fake-storage");

const EXT_DIR = path.resolve(__dirname, "../../bili-index-translate");

function loadServiceWorker() {
  const registered = [];
  const event = (name) => ({ addListener: (fn) => registered.push({ name, fn }) });
  const noop = async () => undefined;
  const chrome = {
    runtime: {
      id: "ext-id",
      getURL: (p) => "chrome-extension://ext-id/" + p,
      onMessage: event("runtime.onMessage"),
      onConnect: event("runtime.onConnect"),
      onStartup: event("runtime.onStartup"),
      onInstalled: event("runtime.onInstalled"),
      openOptionsPage: noop
    },
    commands: { onCommand: event("commands.onCommand") },
    contextMenus: { onClicked: event("contextMenus.onClicked"), create: () => {}, removeAll: noop, update: noop },
    action: { onClicked: event("action.onClicked") },
    storage: { sync: storageArea({}), local: storageArea({}), onChanged: event("storage.onChanged") },
    declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: noop },
    tabs: {}
  };

  const scripts = [];
  let running = true;
  const sandbox = {
    chrome,
    console: { log() {}, warn() {}, error() {} },
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: async () => {
      throw new Error("no network in this check");
    },
    btoa,
    importScripts: (...files) => {
      assert.ok(running, "importScripts called after the first synchronous run: " + files.join(", "));
      for (const file of files) {
        scripts.push(file);
        vm.runInContext(fs.readFileSync(path.join(EXT_DIR, file), "utf8"), context, { filename: file });
      }
    }
  };
  sandbox.self = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(EXT_DIR, "background.js"), "utf8"), context, { filename: "background.js" });
  running = false;
  return { scripts, registered: registered.map((r) => r.name), context };
}

test("background.js 作为 service worker 执行: 同步加载全部 bg/*.js 并注册所有监听器", () => {
  const sw = loadServiceWorker();

  const modules = fs.readdirSync(path.join(EXT_DIR, "bg")).filter((f) => f.endsWith(".js")).map((f) => "bg/" + f);
  assert.ok(modules.length >= 2);
  assert.deepEqual(
    [...sw.scripts.filter((f) => f.startsWith("bg/"))].sort(),
    [...modules].sort(),
    "every bg/*.js is loaded by importScripts, and nothing else"
  );
  assert.deepEqual(sw.scripts.slice(0, 5), ["i18n.js", "speech.js", "annotate.js", "vocab.js", "glossary.js"], "i18n.js, speech.js, annotate.js, vocab.js and glossary.js come before the bg modules");

  assert.deepEqual(
    [...sw.registered].sort(),
    [
      "action.onClicked",
      "commands.onCommand",
      "contextMenus.onClicked",
      "runtime.onConnect",
      "runtime.onInstalled",
      "runtime.onMessage",
      "runtime.onStartup",
      "storage.onChanged"
    ]
  );

  const ns = vm.runInContext("globalThis.BiliBg", sw.context);
  assert.deepEqual(Object.keys(ns).sort(), ["annotateMode", "chat", "cards", "core", "engines", "net", "ports", "prompts", "vocab"].sort());
});
