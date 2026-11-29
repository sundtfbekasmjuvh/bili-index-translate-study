// The preview sandbox serves the extension's content scripts to a plain browser page. Which files it serves, and the
// order of the <script> tags, come from the manifest alone, so the sandbox cannot drift from the extension.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { buildExtFiles, renderIndex, CONTENT_SCRIPTS_PLACEHOLDER } = require("../../bili-study-sandbox/server.js");

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "bili-index-translate", "manifest.json"), "utf8"));
const entry = manifest.content_scripts[0];
const indexHtml = fs.readFileSync(path.join(__dirname, "..", "..", "bili-study-sandbox", "index.html"), "utf8");

test("the sandbox serves every manifest content script and stylesheet, the icon, and no other script", () => {
  const files = buildExtFiles(manifest);
  for (const name of [...entry.js, ...entry.css]) assert.ok(files.has("/ext/" + name), name);
  const scripts = [...files.keys()].filter((p) => p.endsWith(".js")).sort();
  assert.deepEqual(scripts, entry.js.map((n) => "/ext/" + n).sort());
  assert.deepEqual([...files.keys()].filter((p) => !p.endsWith(".js")).sort(), ["/ext/content.css", "/ext/icons/icon32.png"]);
  for (const f of files.values()) assert.ok(fs.existsSync(path.join(__dirname, "..", "..", "bili-index-translate", f.name)), f.name + " exists");
});

test("a path that is not in the manifest is not served, whatever it looks like", () => {
  const files = buildExtFiles(manifest);
  for (const p of ["/ext/background.js", "/ext/../server.js", "/ext/manifest.json", "/ext/content/../background.js", "/ext/__proto__", "/ext/constructor"]) {
    assert.equal(files.get(p), undefined, p);
  }
});

test("the home page gets one script tag per manifest content script, in manifest order", () => {
  assert.ok(indexHtml.includes(CONTENT_SCRIPTS_PLACEHOLDER), "index.html has the placeholder");
  assert.ok(!/<script src="ext\//.test(indexHtml), "index.html lists no extension script by hand");
  const html = renderIndex(indexHtml, manifest);
  assert.ok(!html.includes(CONTENT_SCRIPTS_PLACEHOLDER));
  const srcs = [...html.matchAll(/<script src="(ext\/[^"]+)"><\/script>/g)].map((m) => m[1]);
  assert.deepEqual(srcs, entry.js.map((n) => "ext/" + n));
});
