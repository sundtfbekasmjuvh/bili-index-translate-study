"use strict";

// 术语表整词匹配: 逐条跑共享样例 tests/shared/glossary-cases.json (桌面端 GlossaryEngineTests 跑同一份文件), 再测几个只属于扩展的细节.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const glossary = require("../../bili-index-translate/glossary.js");
const prompts = require("../../bili-index-translate/bg/prompts.js");

const cases = JSON.parse(fs.readFileSync(path.join(__dirname, "../shared/glossary-cases.json"), "utf8"));

test("the shared case file is a list of well-formed cases with unique names", () => {
  assert.ok(Array.isArray(cases) && cases.length >= 30);
  assert.equal(new Set(cases.map((c) => c.name)).size, cases.length);
  for (const c of cases) {
    assert.equal(typeof c.glossary, "string", c.name);
    assert.equal(typeof c.text, "string", c.name);
    assert.ok(Array.isArray(c.hits) && c.hits.every((h) => typeof h === "string"), c.name);
  }
});

for (const c of cases) {
  test("shared case: " + c.name, () => {
    glossary.resetGlossaryCache();
    assert.deepEqual(glossary.matchGlossaryHits(c.glossary, c.text).map((h) => h.source), c.hits);
  });
}

test("bg/prompts.js still exports the glossary functions, and they are the glossary.js ones", () => {
  for (const name of ["parseGlossary", "matchGlossaryHits", "glossarySignature", "resetGlossaryCache"]) {
    assert.equal(prompts[name], glossary[name], name);
  }
});

test("parseGlossary removes the stars from source and locked target, keeps the target of a pair, ignores empty sources", () => {
  const entries = glossary.parseGlossary("*ware => 件*\nconfig*\n* => x\n*fig*");
  assert.deepEqual(
    entries.map((e) => [e.source, e.target, e.wildLeft, e.wildRight]),
    [
      ["config", "config", false, true],
      ["ware", "件*", true, false],
      ["fig", "fig", true, true]
    ]
  );
});

test("matchGlossaryHits accepts parsed entries, honours maxHits and returns only source and target", () => {
  const entries = glossary.parseGlossary("aa\nbb\ncc");
  assert.deepEqual(glossary.matchGlossaryHits(entries, "aa bb cc", 2), [
    { source: "aa", target: "aa" },
    { source: "bb", target: "bb" }
  ]);
});

test("glossarySignature uses the source without stars", () => {
  assert.equal(glossary.glossarySignature(glossary.matchGlossaryHits("config* => 配置", "configuration")), "config->配置");
  assert.equal(glossary.glossarySignature([]), "");
});

test("a text of many near misses finishes at once (no runaway matching)", () => {
  const started = Date.now();
  glossary.matchGlossaryHits("key => 钥匙\n*a*", "key".repeat(5000) + " " + "a".repeat(2000));
  assert.ok(Date.now() - started < 2000);
});

test("options.html loads glossary.js before options.js, and has the preview input and result line", () => {
  const html = fs.readFileSync(path.join(__dirname, "../../bili-index-translate/options.html"), "utf8");
  assert.ok(html.indexOf('src="glossary.js"') > 0 && html.indexOf('src="glossary.js"') < html.indexOf('src="options.js"'));
  assert.ok(html.includes('id="glossaryTry"') && html.includes('id="glossaryPreview"'));
});
