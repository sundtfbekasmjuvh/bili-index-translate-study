"use strict";

// 生词本 (扩展里和桌面端同一套规则): 划词面板星标 (译文完整后才可用, 点一下加入, 再点移除), 学习卡片星标,
// 满了 / 只读时的提示, 生词本页面 (列表, 搜索, 详情, 按筛选导出, 删除所选, 清空要确认, 条数和上限提示),
// 右键菜单 "打开生词本" 和设置页的链接. 存储在 chrome.storage.local 的 "vocabulary", 只由后台写入.
const fs = require("fs");
const { test, expect, dragSelect, clickContextMenu } = require("./fixtures");

const SENTENCE = "The expedition persevered toward the summit despite the storm.";
const TRANSLATION = "译文：" + SENTENCE;

async function readVocabulary(serviceWorker) {
  return serviceWorker.evaluate(async () => (await chrome.storage.local.get("vocabulary")).vocabulary);
}

async function entriesOf(serviceWorker) {
  const book = await readVocabulary(serviceWorker);
  return book ? book.entries : [];
}

// Writes the book the way the background would (newest entry first in `entries`; the page sorts by addedAt anyway).
async function seed(serviceWorker, value) {
  await serviceWorker.evaluate((v) => chrome.storage.local.set({ vocabulary: v }), value);
}

function seedEntry(kind, text, over = {}) {
  return {
    id: "seed-" + text.replace(/\W/g, "").toLowerCase(),
    kind,
    text,
    translation: kind === "sentence" ? "译：" + text : "",
    reading: "",
    partOfSpeech: "",
    register: "",
    meaning: "",
    nuance: "",
    memoryAid: "",
    collocations: [],
    exampleSource: "",
    exampleTarget: "",
    sourceLanguage: "en-US",
    targetLanguage: "中文",
    addedAt: "2026-01-01T00:00:00.000Z",
    ...over
  };
}

const SEED = {
  schemaVersion: 1,
  entries: [
    seedEntry("sentence", "The expedition persevered.", { addedAt: "2026-03-01T00:00:00.000Z", translation: "探险队坚持不懈。" }),
    seedEntry("word", "run up", {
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
    seedEntry("word", "ephemeral", { addedAt: "2026-01-01T00:00:00.000Z", meaning: "短暂的" })
  ]
};

async function openVocabulary(context, extensionId) {
  const page = await context.newPage();
  await page.goto("chrome-extension://" + extensionId + "/vocabulary.html");
  await expect(page.locator("#count")).not.toBeEmpty();
  return page;
}

async function translateSentence(page) {
  const panel = page.locator("#bili-index-translate-panel");
  await dragSelect(page, "#p-sentence");
  await expect(panel.locator(".bit-body")).toHaveText(TRANSLATION);
  await expect(panel.locator(".bit-foot")).toContainText("S 词卡");
  return panel;
}

test.describe("生词本: 划词面板星标", () => {
  test("译文完整之前星标不可用; 点一下加入 (storage 里有一条原文 + 译文), 再点移除", async ({ page, upstream, serviceWorker }) => {
    const panel = page.locator("#bili-index-translate-panel");
    const release = upstream.hold("translate");
    await dragSelect(page, "#p-sentence");
    const star = panel.getByRole("button", { name: "加入生词本" });
    await expect(star).toBeVisible();
    await expect(star).toBeDisabled();
    await expect(star).toHaveAttribute("aria-pressed", "false");
    await expect(panel.locator(".bit-foot")).toContainText("流式输出中");

    release();
    await expect(panel.locator(".bit-body")).toHaveText(TRANSLATION);
    await expect(star).toBeEnabled();

    await star.click();
    const saved = panel.getByRole("button", { name: "从生词本移除" });
    await expect(saved).toHaveAttribute("aria-pressed", "true");
    const book = await readVocabulary(serviceWorker);
    expect(book.schemaVersion).toBe(2);
    expect(book.entries).toHaveLength(1);
    expect(book.entries[0]).toMatchObject({ kind: "sentence", text: SENTENCE, translation: TRANSLATION, targetLanguage: "中文", sourceLanguage: "en-US" });
    expect(book.entries[0].id).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(book)).not.toContain("127.0.0.1"); // 不存网址和页面标题
    expect(JSON.stringify(book)).not.toContain("article");

    await saved.click();
    await expect(panel.getByRole("button", { name: "加入生词本" })).toHaveAttribute("aria-pressed", "false");
    expect(await entriesOf(serviceWorker)).toEqual([]);
  });

  test("网页脚本用 click() 点星标不起作用, 只有用户真实的点击才加入", async ({ page, serviceWorker }) => {
    const panel = page.locator("#bili-index-translate-panel");
    await dragSelect(page, "#p-sentence");
    await expect(panel.locator(".bit-body")).toHaveText(TRANSLATION);
    const star = panel.getByRole("button", { name: "加入生词本" });
    await expect(star).toBeEnabled();

    // Runs in the page's own world, like a hostile page script would.
    await page.evaluate(() => document.querySelector("#bili-index-translate-panel .bit-star-btn").click());
    await page.waitForTimeout(300);
    await expect(star).toHaveAttribute("aria-pressed", "false");
    expect(await entriesOf(serviceWorker)).toEqual([]);

    await star.click();
    await expect(panel.getByRole("button", { name: "从生词本移除" })).toHaveAttribute("aria-pressed", "true");
    expect(await entriesOf(serviceWorker)).toHaveLength(1);
  });

  test("关掉再划同一句, 星标显示为已加入 (状态来自 storage)", async ({ page, serviceWorker }) => {
    const panel = await translateSentence(page);
    await panel.getByRole("button", { name: "加入生词本" }).click();
    await expect(panel.getByRole("button", { name: "从生词本移除" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).not.toHaveAttribute("data-open", "");

    await dragSelect(page, "#p-sentence");
    await expect(panel.locator(".bit-body")).toHaveText(TRANSLATION);
    await expect(panel.getByRole("button", { name: "从生词本移除" })).toHaveAttribute("aria-pressed", "true");

    // 别处 (生词本页面, 另一个标签页) 的改动也会反映过来
    await serviceWorker.evaluate(async () => {
      const { vocabulary } = await chrome.storage.local.get("vocabulary");
      await chrome.storage.local.set({ vocabulary: { ...vocabulary, entries: [] } });
    });
    await expect(panel.getByRole("button", { name: "加入生词本" })).toHaveAttribute("aria-pressed", "false");
  });

  test("满了 (5000 条): 加星标失败, 提示先导出、清理, 存储不变", async ({ page, serviceWorker }) => {
    await seed(serviceWorker, {
      schemaVersion: 1,
      entries: Array.from({ length: 5000 }, (_, i) => seedEntry("sentence", "filler " + i, { id: "f" + i }))
    });
    const panel = await translateSentence(page);
    await panel.getByRole("button", { name: "加入生词本" }).click();
    await expect(panel.locator(".bit-notice")).toHaveText("生词本已满（5000 条）。请先导出并清理一些条目，再加星标。");
    await expect(panel.getByRole("button", { name: "加入生词本" })).toHaveAttribute("aria-pressed", "false");
    expect(await entriesOf(serviceWorker)).toHaveLength(5000);
    // 满了以后移除仍然可以: 从生词本页面删一条后, 再加就成功
    await serviceWorker.evaluate(async () => {
      const { vocabulary } = await chrome.storage.local.get("vocabulary");
      await chrome.storage.local.set({ vocabulary: { ...vocabulary, entries: vocabulary.entries.slice(1) } });
    });
    await panel.getByRole("button", { name: "加入生词本" }).click();
    await expect(panel.getByRole("button", { name: "从生词本移除" })).toBeVisible();
    expect(await entriesOf(serviceWorker)).toHaveLength(5000);
  });

  test("只读 (更新版本的数据): 提示, 数据原样不动", async ({ page, serviceWorker }) => {
    const future = { schemaVersion: 3, entries: [seedEntry("word", "tree")], futureField: { a: 1 } };
    await seed(serviceWorker, future);
    const panel = await translateSentence(page);
    await panel.getByRole("button", { name: "加入生词本" }).click();
    await expect(panel.locator(".bit-notice")).toHaveText("生词本由更新版本的扩展保存，这里只能查看，不能修改。");
    expect(await readVocabulary(serviceWorker)).toEqual(future);
  });

  test("读不懂的数据: 提示, 绝不覆盖", async ({ page, serviceWorker }) => {
    const bad = { schemaVersion: 1, entries: "oops" };
    await seed(serviceWorker, bad);
    const panel = await translateSentence(page);
    await panel.getByRole("button", { name: "加入生词本" }).click();
    await expect(panel.locator(".bit-notice")).toHaveText("生词本的数据读不懂，所以没有做任何修改，已存的数据保持原样。");
    expect(await readVocabulary(serviceWorker)).toEqual(bad);
  });
});

test.describe("生词本: 学习卡片星标", () => {
  test("每张卡一个星标, 点一下存完整词卡, 再点移除; 切换卡片时各自独立", async ({ page, serviceWorker }) => {
    await translateSentence(page);
    const study = page.locator("#bili-index-study-panel");
    await page.keyboard.press("s");
    await expect(study.locator(".bit-study-foot")).toContainText("9B · direct");
    await expect(study.locator(".bit-term")).toHaveText("expedition");

    const star = study.locator(".bit-star-btn");
    await expect(star).toHaveCount(1);
    await expect(star).toBeEnabled();
    await expect(star).toHaveAttribute("aria-pressed", "false");
    await expect(star).toHaveAccessibleName("加入生词本");
    await star.click();
    await expect(star).toHaveAttribute("aria-pressed", "true");
    await expect(star).toHaveAccessibleName("生词本选项");

    const [word] = await entriesOf(serviceWorker);
    expect(word).toMatchObject({
      kind: "word",
      text: "expedition",
      reading: "/expedition/",
      partOfSpeech: "n.",
      register: "日常高频",
      meaning: "expedition 的释义",
      collocations: ["expedition together（一起）"],
      exampleSource: "An example with expedition.",
      exampleTarget: "含有 expedition 的例句。",
      sourceLanguage: "en-US",
      targetLanguage: "中文"
    });

    await page.keyboard.press("2");
    await expect(study.locator(".bit-term")).toHaveText("persevered");
    await expect(study.locator(".bit-star-btn")).toHaveAttribute("aria-pressed", "false");
    await study.locator(".bit-star-btn").click();
    await expect(study.locator(".bit-star-btn")).toHaveAttribute("aria-pressed", "true");
    expect((await entriesOf(serviceWorker)).map((e) => e.text)).toEqual(["persevered", "expedition"]);

    await page.keyboard.press("1");
    await expect(study.locator(".bit-term")).toHaveText("expedition");
    await expect(study.locator(".bit-star-btn")).toHaveAttribute("aria-pressed", "true");
    // A saved word's star opens a menu; removing is one of its rows.
    await study.locator(".bit-star-btn").click();
    await study.getByRole("menuitem", { name: /^移除/ }).click();
    await expect(study.locator(".bit-star-btn")).toHaveAttribute("aria-pressed", "false");
    expect((await entriesOf(serviceWorker)).map((e) => e.text)).toEqual(["persevered"]);
  });

  test("同一个词两个释义: 已存“钥匙”时星标亮着, 在菜单里另存为新意思, 生词本里有两条, 再在菜单里移除一条", async ({ page, context, extensionId, upstream, serviceWorker }) => {
    // The book already has key = 钥匙 (version 2); the card explains another meaning of the same word.
    await seed(serviceWorker, {
      schemaVersion: 2,
      entries: [seedEntry("word", "key", { meaning: "钥匙", sourceLanguage: "en-US", targetLanguage: "中文", contexts: [], review: { right: 0, wrong: 0, lastAt: "" } })]
    });
    const deck = JSON.stringify({
      mode: "word",
      sourceLang: "en-US",
      grammarNote: "",
      cards: [{ term: "key", surface: "", reading: "/kiː/", pos: "adj.", register: "", meaning: "关键的", nuance: "", memoryAid: "", collocations: [], example: { source: "A key step.", target: "关键的一步。" } }]
    });
    upstream.override("study", { reply: deck });

    const panel = page.locator("#bili-index-translate-panel");
    const study = page.locator("#bili-index-study-panel");
    const star = study.locator(".bit-star-btn");
    await dragSelect(page, "#p-word");
    await expect(panel.locator(".bit-foot")).toContainText("S 词卡");
    await page.keyboard.press("s");
    await expect(study.locator(".bit-meaning-box")).toHaveText("关键的");
    await expect(star).toBeEnabled();
    await expect(star).toHaveAttribute("aria-pressed", "true");
    await expect(star).toHaveAccessibleName("生词本选项");

    await star.click();
    await expect(study.getByRole("menu")).toBeVisible();
    await expect(study.getByRole("menuitem", { name: /^移除/ })).toHaveCount(1);
    await study.getByRole("menuitem", { name: "另存为新意思", exact: true }).click();
    await expect(study.getByRole("menu")).toHaveCount(0);
    await expect.poll(async () => (await entriesOf(serviceWorker)).length).toBe(2);
    expect((await entriesOf(serviceWorker)).map((e) => e.meaning).sort()).toEqual(["关键的", "钥匙"]);

    const vocab = await openVocabulary(context, extensionId);
    await expect(vocab.locator("#list li")).toHaveCount(2);
    await expect(vocab.locator("#list")).toContainText("钥匙");
    await expect(vocab.locator("#list")).toContainText("关键的");
    await vocab.close();

    // Remove one sense from the menu; the other one stays and the star stays lit.
    await page.bringToFront();
    await star.click();
    await expect(study.getByRole("menuitem", { name: /^移除/ })).toHaveCount(2);
    await study.getByRole("menuitem", { name: /^移除.*关键的/ }).click();
    await expect.poll(async () => (await entriesOf(serviceWorker)).length).toBe(1);
    expect((await entriesOf(serviceWorker)).map((e) => e.meaning)).toEqual(["钥匙"]);
    await expect(star).toHaveAttribute("aria-pressed", "true");
  });

  test("划词面板和学习卡片的星标互不影响 (一个存句子, 一个存单词)", async ({ page, serviceWorker }) => {
    const panel = await translateSentence(page);
    await page.keyboard.press("s");
    const study = page.locator("#bili-index-study-panel");
    await expect(study.locator(".bit-study-foot")).toContainText("9B · direct");
    await panel.getByRole("button", { name: "加入生词本" }).click();
    await expect(panel.getByRole("button", { name: "从生词本移除" })).toBeVisible();
    await expect(study.locator(".bit-star-btn")).toHaveAttribute("aria-pressed", "false");
    await study.locator(".bit-star-btn").click();
    await expect(study.locator(".bit-star-btn")).toHaveAttribute("aria-pressed", "true");
    expect((await entriesOf(serviceWorker)).map((e) => e.kind).sort()).toEqual(["sentence", "word"]);
  });
});

test.describe("生词本页面", () => {
  test("两个标签页答相同的第一题, 同一次重试与分开的两次回答不会混淆", async ({ context, extensionId, serviceWorker }) => {
    const { entries, expected } = require("../shared/review-round-sample.json");
    await seed(serviceWorker, { schemaVersion: 2, entries });
    const tabs = [await openVocabulary(context, extensionId), await openVocabulary(context, extensionId)];
    try {
      for (const tab of tabs) {
        await tab.locator("#reviewStart").click();
        await tab.locator("#reviewReveal").click();
        await expect(tab.locator("#reviewPrompt b")).toHaveText("put off");
      }
      await Promise.all(tabs.map((tab) => tab.locator("#reviewRemember").click()));
      for (const tab of tabs) await expect(tab.locator("#reviewPrompt")).toHaveText(expected.q2PromptText);
      const book = await readVocabulary(serviceWorker);
      const score = book.entries.find((e) => e.id === expected.selectedIds[0]).review;
      expect(score.right).toBe(2);
      expect(new Set(book.reviewReceipts.map((r) => r.attemptId)).size).toBe(2);
      const retry = await tabs[0].evaluate((r) => chrome.runtime.sendMessage({ type: "BILI_VOCAB_REVIEW", ...r }), book.reviewReceipts[0]);
      expect(retry).toMatchObject({ ok: true, deduplicated: true, review: score });
      expect((await entriesOf(serviceWorker)).find((e) => e.id === expected.selectedIds[0]).review).toEqual(score);
    } finally {
      await Promise.all(tabs.map((tab) => tab.close()));
    }
  });

  test("复习填空答案保留原句中的大小写、变形和连续空格", async ({ context, extensionId, serviceWorker }) => {
    const { entries, expected } = structuredClone(require("../shared/review-round-sample.json"));
    const target = entries.find((e) => e.id === expected.selectedIds[1]);
    const surface = "CHARGED   extra";
    Object.assign(target.contexts[0], { text: "They " + surface + " a fee for late returns.", start: 5, end: 5 + surface.length });
    await seed(serviceWorker, { schemaVersion: 2, entries });
    const vocab = await openVocabulary(context, extensionId);
    try {
      await vocab.locator("#reviewStart").click();
      await vocab.locator("#reviewSkip").click();
      await expect(vocab.locator("#reviewPrompt")).toHaveText(expected.q2PromptText);
      await vocab.locator("#reviewReveal").click();
      // toHaveText normalizes spaces. innerText tests what the browser actually lays out.
      expect(await vocab.locator("#reviewMeaning").innerText()).toBe(surface + " (charge) — " + target.meaning);
    } finally {
      await vocab.close();
    }
  });

  test("列表最新的在前, 显示条数和上限, 默认显示最新一条的详情, 点别的条目看详情", async ({ context, extensionId, serviceWorker }) => {
    await seed(serviceWorker, SEED);
    const vocab = await openVocabulary(context, extensionId);
    await expect(vocab.locator("#list li")).toHaveCount(3);
    await expect(vocab.locator("#list .open").nth(0)).toContainText("The expedition persevered.");
    await expect(vocab.locator("#list .open").nth(1)).toContainText("run up");
    await expect(vocab.locator("#list .open").nth(2)).toContainText("ephemeral");
    await expect(vocab.locator("#count")).toHaveText("共 3 条（上限 5000 条）");
    await expect(vocab.locator("#banner")).toBeHidden();
    await expect(vocab.locator("#detailText")).toHaveText("The expedition persevered.");
    await expect(vocab.locator("#detail")).toContainText("探险队坚持不懈。");

    await vocab.locator("#list .open").nth(1).click();
    await expect(vocab.locator("#list .open").nth(1)).toHaveAttribute("aria-current", "true");
    await expect(vocab.locator("#detailText")).toHaveText("run up");
    for (const text of ["rʌn ʌp", "phrasal verb · informal", "to accumulate (a bill)", "stronger than add", "stairs", "run up a bill; run up against", "She ran up a huge bill.", "她欠下了一大笔账单。"]) {
      await expect(vocab.locator("#detail")).toContainText(text);
    }
    await expect(vocab.getByRole("button", { name: "朗读原文（Shift+点击：慢速）" })).toBeVisible();
    await expect(vocab.getByRole("button", { name: "朗读例句（Shift+点击：慢速）" })).toBeVisible();
    await vocab.close();
  });

  test("搜索只筛选原文, 译文和释义; 导出按钮文字随之变化; 空书有提示", async ({ context, extensionId, serviceWorker }) => {
    const empty = await openVocabulary(context, extensionId);
    await expect(empty.locator("#empty")).toHaveText("还没有生词。在划词面板或学习卡片上点星标，就能加入这里。");
    await expect(empty.locator("#export")).toBeDisabled();
    await expect(empty.locator("#clear")).toBeDisabled();
    await empty.close();

    await seed(serviceWorker, SEED);
    const vocab = await openVocabulary(context, extensionId);
    await expect(vocab.locator("#export")).toHaveText("导出到 Anki（3 条）");
    await vocab.getByLabel("搜索").fill("RUN");
    await expect(vocab.locator("#list li")).toHaveCount(1);
    await expect(vocab.locator("#export")).toHaveText("导出筛选结果（1 条）");
    await expect(vocab.locator("#count")).toHaveText("显示 1 / 3 条（上限 5000 条）");
    await vocab.getByLabel("搜索").fill("短暂");
    await expect(vocab.locator("#list li")).toHaveCount(1);
    await vocab.getByLabel("搜索").fill("探险");
    await expect(vocab.locator("#list li")).toHaveCount(1);
    await vocab.getByLabel("搜索").fill("zzz");
    await expect(vocab.locator("#list li")).toHaveCount(0);
    await expect(vocab.locator("#empty")).toHaveText("没有匹配的条目。");
    await expect(vocab.locator("#export")).toBeDisabled();
    await vocab.getByLabel("搜索").fill("");
    await expect(vocab.locator("#list li")).toHaveCount(3);
    await vocab.close();
  });

  test("导出到 Anki: 搜索框有内容时只导出筛选结果; 文件名带日期; 格式和桌面端一致, 没有字节序标记", async ({ context, extensionId, serviceWorker }) => {
    await seed(serviceWorker, SEED);
    const vocab = await openVocabulary(context, extensionId);

    const [all] = await Promise.all([vocab.waitForEvent("download"), vocab.locator("#export").click()]);
    expect(all.suggestedFilename()).toMatch(/^BiliIndexTranslate-anki-\d{8}\.txt$/);
    const allBytes = fs.readFileSync(await all.path());
    expect([...allBytes.subarray(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf]);
    const allText = allBytes.toString("utf8");
    expect(allText.startsWith("#separator:Tab\n#html:true\n#columns:Front\tBack\tTags\tDeck\tGUID\n#tags column:3\n#deck column:4\n#guid column:5\n")).toBe(true);
    expect(allText).not.toContain("\r");
    expect(allText.split("\n").filter((l) => l && !l.startsWith("#"))).toHaveLength(3);
    await expect(vocab.locator("#status")).toContainText("已导出 3 条");

    await vocab.getByLabel("搜索").fill("run");
    const [filtered] = await Promise.all([vocab.waitForEvent("download"), vocab.getByRole("button", { name: "导出筛选结果（1 条）" }).click()]);
    const text = fs.readFileSync(await filtered.path(), "utf8");
    const rows = text.split("\n").filter((l) => l && !l.startsWith("#"));
    expect(rows).toHaveLength(1);
    const fields = rows[0].split("\t").map((f) => f.slice(1, -1));
    expect(fields[0]).toBe("run up");
    expect(fields[1]).toBe(
      "rʌn ʌp<br>phrasal verb · informal<br>to accumulate (a bill)<br>stronger than add<br><i>She ran up a huge bill.<br>她欠下了一大笔账单。</i><br>stairs<br>run up a bill · run up against"
    );
    expect(fields[2]).toBe("bili-index-translate word lang-en");
    expect(fields[3]).toBe("Bili Index Translate");
    expect(fields[4]).toBe("bit-seed-runup");
    expect(text).not.toContain("ephemeral");
    expect(text).not.toContain("expedition");
    await vocab.close();
  });

  test("删除所选: 只删勾选的; 清空要先确认, 取消不删, 确认才清", async ({ context, extensionId, serviceWorker }) => {
    await seed(serviceWorker, SEED);
    const vocab = await openVocabulary(context, extensionId);
    await expect(vocab.locator("#delete")).toBeDisabled();
    await vocab.getByRole("checkbox", { name: "选择 The expedition persevered." }).check();
    await vocab.getByRole("checkbox", { name: "选择 ephemeral" }).check();
    await vocab.locator("#delete").click();
    await expect(vocab.locator("#list li")).toHaveCount(1);
    await expect(vocab.locator("#status")).toHaveText("已删除 2 条。");
    expect((await entriesOf(serviceWorker)).map((e) => e.text)).toEqual(["run up"]);
    // The first write of a version 1 book also kept the old value under vocabularyBackup-v1-<time>, in the same write.
    expect((await readVocabulary(serviceWorker)).schemaVersion).toBe(2);
    const snapshots = await serviceWorker.evaluate(async () =>
      Object.entries(await chrome.storage.local.get(null)).filter(([k]) => k.startsWith("vocabularyBackup-v1-"))
    );
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0][1]).toEqual(SEED);

    // 取消确认框: 不删
    let message = "";
    vocab.once("dialog", (dialog) => {
      message = dialog.message();
      dialog.dismiss();
    });
    await vocab.locator("#clear").click();
    await expect.poll(() => message).toBe("确定删除全部 1 条吗？删除后无法恢复。");
    expect(await entriesOf(serviceWorker)).toHaveLength(1);
    await expect(vocab.locator("#list li")).toHaveCount(1);

    // 接受: 清空
    vocab.once("dialog", (dialog) => dialog.accept());
    await vocab.locator("#clear").click();
    await expect(vocab.locator("#list li")).toHaveCount(0);
    await expect(vocab.locator("#status")).toHaveText("生词本已清空。");
    expect(await readVocabulary(serviceWorker)).toEqual({ schemaVersion: 2, entries: [] });
    await vocab.close();
  });

  test("在划词面板加星标后, 已打开的生词本页面自动出现这一条", async ({ page, context, extensionId }) => {
    const vocab = await openVocabulary(context, extensionId);
    await expect(vocab.locator("#list li")).toHaveCount(0);
    await page.bringToFront();
    const panel = await translateSentence(page);
    await panel.getByRole("button", { name: "加入生词本" }).click();
    await expect(vocab.locator("#list li")).toHaveCount(1);
    await expect(vocab.locator("#detailText")).toHaveText(SENTENCE);
    await vocab.close();
  });

  test("4500 条起提示 \"快满了，建议先导出\"; 5000 条提示满了", async ({ context, extensionId, serviceWorker }) => {
    const many = (n) => ({ schemaVersion: 1, entries: Array.from({ length: n }, (_, i) => seedEntry("sentence", "filler " + i, { id: "f" + i, addedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i % 60, 0)).toISOString() })) });
    await seed(serviceWorker, many(4499));
    let vocab = await openVocabulary(context, extensionId);
    await expect(vocab.locator("#banner")).toBeHidden();
    await vocab.close();

    await seed(serviceWorker, many(4500));
    vocab = await openVocabulary(context, extensionId);
    await expect(vocab.locator("#banner")).toContainText("快满了，建议先导出");
    await seed(serviceWorker, many(5000));
    await expect(vocab.locator("#banner")).toContainText("已满（5000/5000）");
    await expect(vocab.locator("#count")).toHaveText("共 5000 条（上限 5000 条）");
    await vocab.close();
  });

  test("只读: 提示, 能看能导出, 不能删除和清空; 读不懂: 提示, 全部不可用", async ({ context, extensionId, serviceWorker }) => {
    const future = { schemaVersion: 3, entries: SEED.entries };
    await seed(serviceWorker, future);
    let vocab = await openVocabulary(context, extensionId);
    await expect(vocab.locator("#banner")).toContainText("这份生词本由更新版本的扩展保存");
    await expect(vocab.locator("#list li")).toHaveCount(3);
    await expect(vocab.locator("#export")).toBeEnabled();
    await expect(vocab.locator("#clear")).toBeDisabled();
    await expect(vocab.locator("#delete")).toBeDisabled();
    expect(await readVocabulary(serviceWorker)).toEqual(future);
    await vocab.close();

    const bad = { schemaVersion: 1, entries: "oops" };
    await seed(serviceWorker, bad);
    vocab = await openVocabulary(context, extensionId);
    await expect(vocab.locator("#banner")).toContainText("已存的生词本数据读不懂");
    await expect(vocab.locator("#list li")).toHaveCount(0);
    for (const id of ["#export", "#delete", "#clear"]) await expect(vocab.locator(id)).toBeDisabled();
    expect(await readVocabulary(serviceWorker)).toEqual(bad);

    // The way out: the unreadable value is kept under a backup key and the book starts empty.
    await expect(vocab.locator("#reset")).toBeVisible();
    vocab.once("dialog", (d) => d.accept());
    await vocab.locator("#reset").click();
    await expect(vocab.locator("#status")).toContainText("生词本从空白开始");
    await expect(vocab.locator("#reset")).toBeHidden();
    expect(await readVocabulary(serviceWorker)).toEqual({ schemaVersion: 2, entries: [] });
    const backups = await serviceWorker.evaluate(async () =>
      Object.entries(await chrome.storage.local.get(null)).filter(([k]) => k.startsWith("vocabularyBackup-"))
    );
    expect(backups.map(([, v]) => v)).toEqual([bad]);
    await vocab.close();
  });

  test("备份: 导出备份 -> 清空 -> 导入 -> 条目恢复且 id 不变 -> 再导入一次条目数不变; 预览先于写入, 旧数据副本可列出", async ({ context, extensionId, serviceWorker }) => {
    await seed(serviceWorker, SEED);
    const vocab = await openVocabulary(context, extensionId);
    const seedIds = SEED.entries.map((e) => e.id).sort();

    const [download] = await Promise.all([vocab.waitForEvent("download"), vocab.locator("#backupExport").click()]);
    expect(download.suggestedFilename()).toMatch(/^bili-index-translate-vocabulary-\d{8}\.json$/);
    const bytes = fs.readFileSync(await download.path());
    expect([...bytes.subarray(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf]);
    const backup = JSON.parse(bytes.toString("utf8"));
    expect(backup.format).toBe("bili-index-translate/vocabulary-backup");
    expect(backup.formatVersion).toBe(1);
    expect(backup.schemaVersion).toBe(2);
    expect(backup.entries.map((e) => e.id).sort()).toEqual(seedIds);
    await expect(vocab.locator("#status")).toContainText("已导出 3 条的备份");
    expect(await readVocabulary(serviceWorker)).toEqual(SEED); // 导出不写任何东西 (书还是第 1 版)

    // 清空 (确认后) -> 书是空的; 第一次写第 1 版书时留下了旧数据副本, 页面把它列出来
    vocab.once("dialog", (d) => d.accept());
    await vocab.locator("#clear").click();
    await expect(vocab.locator("#list li")).toHaveCount(0);
    expect(await entriesOf(serviceWorker)).toEqual([]);
    await expect(vocab.locator("#copies")).toBeVisible();
    await expect(vocab.locator("#copyList li")).toHaveCount(1);
    await expect(vocab.locator("#copyList li")).toContainText("3 条");
    await expect(vocab.locator("#copyList li button")).toHaveText("导出为备份文件");

    // 导入: 选文件先预览 (这时什么都没写), 点 "导入" 才写
    await vocab.locator("#importFile").setInputFiles({ name: "backup.json", mimeType: "application/json", buffer: bytes });
    await expect(vocab.locator("#importPreview")).toBeVisible();
    await expect(vocab.locator("#importCounts")).toHaveText("新增 3 · 已存在 0 · 保留现有 0 · 超出上限 0 · 无法读取 0");
    expect(await entriesOf(serviceWorker)).toEqual([]);
    await vocab.locator("#importConfirm").click();
    await expect(vocab.locator("#list li")).toHaveCount(3);
    await expect(vocab.locator("#status")).toContainText("导入完成。新增 3");
    await expect(vocab.locator("#importPreview")).toBeHidden();
    const restored = await entriesOf(serviceWorker);
    expect(restored.map((e) => e.id).sort()).toEqual(seedIds); // id 不变 (Anki GUID 也不变)
    expect(restored.find((e) => e.id === "seed-runup")).toMatchObject({ meaning: "to accumulate (a bill)", collocations: ["run up a bill", "run up against"] });

    // 再导入一次: 预览说没有新内容, "导入" 不可用, 条目数不变, 什么都不写
    await vocab.locator("#importFile").setInputFiles({ name: "backup.json", mimeType: "application/json", buffer: bytes });
    await expect(vocab.locator("#importCounts")).toContainText("新增 0 · 已存在 3");
    await expect(vocab.locator("#importConfirm")).toBeDisabled();
    expect(await readVocabulary(serviceWorker)).toEqual({ schemaVersion: 2, entries: restored });
    await vocab.locator("#importCancel").click();
    await expect(vocab.locator("#importPreview")).toBeHidden();
    expect(await entriesOf(serviceWorker)).toHaveLength(3);

    // 不是备份的文件: 提示, 不预览
    await vocab.locator("#importFile").setInputFiles({ name: "x.json", mimeType: "application/json", buffer: Buffer.from('{"hello":1}') });
    await expect(vocab.locator("#status")).toContainText("不是 Bili Index Translate 的生词本备份");
    await expect(vocab.locator("#importPreview")).toBeHidden();

    // 旧数据副本导出为备份文件, 里面是清空前的三条
    const [copy] = await Promise.all([vocab.waitForEvent("download"), vocab.locator("#copyList li button").click()]);
    expect(copy.suggestedFilename()).toMatch(/^bili-index-translate-vocabulary-copy-\d{8}\.json$/);
    expect(JSON.parse(fs.readFileSync(await copy.path(), "utf8")).entries.map((e) => e.id).sort()).toEqual(seedIds);
    await vocab.close();
  });

  test("控件有标签, 状态提示是 role=status, 键盘可以操作列表", async ({ context, extensionId, serviceWorker }) => {
    await seed(serviceWorker, SEED);
    const vocab = await openVocabulary(context, extensionId);
    await expect(vocab.getByRole("searchbox", { name: "搜索" })).toBeVisible();
    for (const name of ["导出到 Anki（3 条）", "删除所选", "清空"]) await expect(vocab.getByRole("button", { name })).toBeVisible();
    await expect(vocab.getByRole("checkbox", { name: "全选当前列表" })).toBeVisible();
    await expect(vocab.getByRole("list", { name: "已存的条目" })).toBeVisible();
    expect(await vocab.locator("[role=status]").count()).toBeGreaterThanOrEqual(3);

    await vocab.locator("#list .open").nth(2).focus();
    await vocab.keyboard.press("Enter");
    await expect(vocab.locator("#detailText")).toHaveText("ephemeral");
    await vocab.getByRole("checkbox", { name: "选择 ephemeral" }).focus();
    await vocab.keyboard.press("Space");
    await expect(vocab.locator("#delete")).toBeEnabled();
    await vocab.close();
  });
});

test.describe("生词本入口", () => {
  test("右键菜单 \"打开生词本\" 在新标签页打开 vocabulary.html", async ({ page, context, extensionId, serviceWorker }) => {
    const opened = context.waitForEvent("page");
    await clickContextMenu(serviceWorker, page, { menuItemId: "bili-open-vocabulary" });
    const vocab = await opened;
    await vocab.waitForLoadState();
    expect(vocab.url()).toBe("chrome-extension://" + extensionId + "/vocabulary.html");
    await expect(vocab.locator("#count")).toHaveText("共 0 条（上限 5000 条）");
    await vocab.close();
  });

  test("设置页的 \"打开生词本\" 链接", async ({ context, extensionId }) => {
    const options = await context.newPage();
    await options.goto("chrome-extension://" + extensionId + "/options.html");
    const link = options.getByRole("link", { name: "打开生词本" });
    await expect(link).toHaveAttribute("href", "vocabulary.html");
    const opened = context.waitForEvent("page");
    await link.click();
    const vocab = await opened;
    await vocab.waitForLoadState();
    expect(vocab.url()).toBe("chrome-extension://" + extensionId + "/vocabulary.html");
    await vocab.close();
    await options.close();
  });
});

test.describe("生词本: 英文界面", () => {
  test.use({ uiLang: "en" });

  test("星标和生词本页面的文字跟随界面语言", async ({ page, context, extensionId, serviceWorker }) => {
    const panel = page.locator("#bili-index-translate-panel");
    await dragSelect(page, "#p-sentence");
    await expect(panel.locator(".bit-body")).toHaveText(TRANSLATION);
    const star = panel.getByRole("button", { name: "Add to vocabulary book" });
    await expect(star).toBeEnabled();
    await star.click();
    await expect(panel.getByRole("button", { name: "Remove from vocabulary book" })).toHaveAttribute("aria-pressed", "true");

    const vocab = await openVocabulary(context, extensionId);
    await expect(vocab.locator("#count")).toHaveText("1 entries (limit 5000)");
    await expect(vocab.locator("#export")).toHaveText("Export to Anki (1)");
    await expect(vocab.getByRole("heading", { level: 1 })).toHaveText("Vocabulary book");
    await vocab.getByLabel("Search").fill("nothing like this");
    await expect(vocab.locator("#empty")).toHaveText("No entries match your search.");
    await vocab.close();
    expect(await entriesOf(serviceWorker)).toHaveLength(1);
  });
});
