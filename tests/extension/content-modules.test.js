// The files under content/ are loaded as content scripts before content.js. They only define a factory on
// globalThis.BiliContent: touching the page, registering a listener or calling a chrome API is content.js's
// job, and happens only after its "already loaded" check. This pins that down.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXT = path.join(__dirname, "..", "..", "bili-index-translate");
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
const MODULE_FILES = manifest.content_scripts[0].js.filter((f) => f.startsWith("content/"));
// File -> the name of its factory on BiliContent.
const FACTORY = { "content/snip.js": "snip", "content/immersive.js": "immersive", "content/vocab-star.js": "vocabStar", "content/sentence.js": "sentence" };

// Page and extension globals a module must not touch at load time. Any access, even `typeof`, is recorded and fails.
const FORBIDDEN = [
  "document", "window", "chrome", "navigator", "location", "localStorage", "sessionStorage",
  "addEventListener", "removeEventListener", "setTimeout", "setInterval", "requestAnimationFrame",
  "MutationObserver", "IntersectionObserver", "ResizeObserver", "fetch", "Image"
];

function trapContext(touched) {
  const sandbox = {};
  for (const name of FORBIDDEN) {
    Object.defineProperty(sandbox, name, {
      configurable: true,
      get() {
        touched.push(name);
        throw new Error("content module touched " + name + " while loading");
      }
    });
  }
  return vm.createContext(sandbox);
}

function load(file, context) {
  vm.runInContext(fs.readFileSync(path.join(EXT, file), "utf8"), context, { filename: file });
}

test("every file under content/ is a manifest content script, and the other way round", () => {
  const onDisk = fs.readdirSync(path.join(EXT, "content")).filter((f) => f.endsWith(".js")).map((f) => "content/" + f).sort();
  assert.deepEqual([...MODULE_FILES].sort(), onDisk);
  assert.deepEqual(Object.keys(FACTORY).sort(), onDisk, "FACTORY in this test lists every module");
  assert.equal(manifest.content_scripts[0].js.at(-1), "content.js", "content.js loads last, after the modules it wires");
});

test("content modules load in an empty context and only add their factory to globalThis.BiliContent", () => {
  const context = vm.createContext({});
  const before = Object.keys(context);
  assert.equal(before.length, 0);
  for (const file of MODULE_FILES) load(file, context);
  assert.deepEqual([...Object.keys(context)], ["BiliContent"], "nothing on the global but BiliContent");
  const content = vm.runInContext("globalThis.BiliContent", context);
  assert.deepEqual([...Object.keys(content)].sort(), Object.values(FACTORY).sort());
  for (const file of MODULE_FILES) {
    assert.equal(typeof content[FACTORY[file]].create, "function", file + " exposes create(ctx)");
  }
});

test("content modules do not touch the page, a listener, a timer or chrome while loading", () => {
  const touched = [];
  const context = trapContext(touched);
  for (const file of MODULE_FILES) load(file, context);
  assert.deepEqual(touched, []);
  assert.deepEqual([...vm.runInContext("Object.keys(globalThis.BiliContent).sort()", context)], Object.values(FACTORY).sort());
});

test("loading a module again keeps the existing BiliContent namespace", () => {
  const context = vm.createContext({});
  vm.runInContext("globalThis.BiliContent = { other: 1 };", context);
  for (const file of MODULE_FILES) load(file, context);
  assert.equal(vm.runInContext("globalThis.BiliContent.other", context), 1);
});
