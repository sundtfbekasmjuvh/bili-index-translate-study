"use strict";

// 看本句词义: 在多句的段落里划一个词, 译文面板出现 "看本句词义"; 点开后学习卡片先显示整句 (选中词加粗) 和
// "会把这一整句发给模型", 然后才发请求, 请求里只有这一句; 卡片带 evidence 时线索被高亮; 星标选 "连同原句保存"
// 把这一句和线索存进生词本; 同一个词在另一句里是新请求, 不串缓存. 输入框里的选区不取句子.
const { test, expect, openWithExtension, requestsOf } = require("./fixtures");

const S1 = "She unlocked the door with her key.";
const S2 = "Press the Enter key.";
const OTHERS = ["The cat sat still.", "Then the room went quiet."];

const deck = (evidence) =>
  JSON.stringify({
    mode: "word",
    sourceLang: "en-US",
    grammarNote: "",
    cards: [
      {
        term: "key",
        surface: "",
        reading: "/kiː/",
        pos: "n.",
        register: "日常高频",
        meaning: "钥匙",
        nuance: "",
        memoryAid: "",
        collocations: [],
        example: { source: "She turned the key.", target: "她转动了钥匙。" },
        evidence
      }
    ]
  });

// Double-clicks the nth "key" of the paragraph, the way a reader selects a word.
async function selectKey(page, nth) {
  await page.evaluate(() => getSelection().removeAllRanges());
  const spot = await page.locator("#p-context").evaluate((p, n) => {
    const node = p.firstChild;
    let at = -1;
    for (let i = 0; i <= n; i++) at = node.data.indexOf("key", at + 1);
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + 3);
    const r = range.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, nth);
  await page.mouse.dblclick(spot.x, spot.y);
}

async function readVocabulary(serviceWorker) {
  return serviceWorker.evaluate(async () => (await chrome.storage.local.get("vocabulary")).vocabulary);
}

const sentOf = (request) => JSON.stringify(request.body.messages);

test.describe("看本句词义", () => {
  test.beforeEach(async ({ page, serviceWorker, upstream }) => {
    await openWithExtension(page, serviceWorker, upstream.origin + "/context.html");
  });

  test("先显示整句再发请求, 请求只含这一句, 线索高亮, 星标可连同原句保存, 另一句是新请求", async ({ page, upstream, serviceWorker }) => {
    const panel = page.locator("#bili-index-translate-panel");
    const study = page.locator("#bili-index-study-panel");

    await selectKey(page, 0);
    await expect(panel.locator(".bit-body")).toHaveText("译文：key");
    const button = panel.getByRole("button", { name: "看本句词义" });
    await expect(button).toBeVisible();
    // The ordinary translation sent the selected word only.
    expect(requestsOf(upstream, "translate").map((r) => r.source)).toEqual(["key"]);
    expect(requestsOf(upstream, "study")).toHaveLength(0);

    // The reply is held after its first chunk, so the card can be looked at before the answer.
    let release;
    const held = new Promise((resolve) => (release = resolve));
    upstream.override("study", { reply: deck(["unlocked the door", "not in the sentence"]), hold: held });
    await button.click();

    // The sentence is on the card before any answer, with the selected word in bold.
    await expect(study).toHaveAttribute("data-open", "");
    await expect(study.locator(".bit-context-text")).toHaveText(S1);
    await expect(study.locator(".bit-context-word")).toHaveText("key");
    await expect(study.locator(".bit-context-note")).toHaveText("会把这一整句发给模型。");
    await expect(study.locator(".bit-meaning-box")).toHaveCount(0);

    // The request holds this sentence and none of the others.
    await expect.poll(() => requestsOf(upstream, "study").length).toBe(1);
    const [req] = requestsOf(upstream, "study");
    expect(sentOf(req)).toContain("She unlocked the door with her 【key】.");
    for (const other of [S2, ...OTHERS]) expect(sentOf(req)).not.toContain(other);
    expect(req.body.stream).toBe(true);

    release();
    await expect(study.locator(".bit-meaning-box")).toHaveText("钥匙");
    await expect(study.locator(".bit-context-note")).toHaveText("已把这一整句发给模型。");
    // Only the phrase that is in the sentence is marked.
    await expect(study.locator(".bit-context-evidence")).toHaveText(["unlocked the door"]);
    await expect(study.locator(".bit-context-text")).toHaveText(S1);

    // Star: a card opened from a sentence asks whether to keep the sentence.
    const star = study.locator(".bit-star-btn");
    await expect(star).toBeEnabled();
    await star.click();
    await expect(study.getByRole("menuitem", { name: "只存这个意思", exact: true })).toBeVisible();
    await study.getByRole("menuitem", { name: "连同原句保存", exact: true }).click();
    await expect(star).toHaveAttribute("aria-pressed", "true");
    const book = await readVocabulary(serviceWorker);
    expect(book.entries).toHaveLength(1);
    expect(book.entries[0]).toMatchObject({ kind: "word", text: "key", meaning: "钥匙" });
    expect(book.entries[0].contexts).toHaveLength(1);
    expect(book.entries[0].contexts[0]).toMatchObject({ text: S1, start: 31, end: 34, evidence: ["unlocked the door"] });
    expect(JSON.stringify(book)).not.toContain("127.0.0.1");

    // The same word in another sentence is a new request, not the first card.
    await page.mouse.click(5, 5);
    await expect(panel).not.toHaveAttribute("data-open", "");
    await selectKey(page, 1);
    await expect(panel.locator(".bit-body")).toHaveText("译文：key");
    upstream.override("study", { reply: deck(["Enter"]) });
    await panel.getByRole("button", { name: "看本句词义" }).click();
    await expect(study.locator(".bit-context-text")).toHaveText(S2);
    await expect(study.locator(".bit-context-evidence")).toHaveText(["Enter"]);
    const studies = requestsOf(upstream, "study");
    expect(studies).toHaveLength(2);
    expect(sentOf(studies[1])).toContain("Press the Enter 【key】.");
    for (const other of [S1, ...OTHERS]) expect(sentOf(studies[1])).not.toContain(other);
    await expect(study.locator(".bit-study-foot")).not.toContainText("瞬时");
  });

  test("普通的学习卡片 (S 键) 不带句子; 星标直接保存, 不弹二选一", async ({ page, upstream, serviceWorker }) => {
    const panel = page.locator("#bili-index-translate-panel");
    const study = page.locator("#bili-index-study-panel");
    await selectKey(page, 0);
    await expect(panel.locator(".bit-body")).toHaveText("译文：key");
    await expect(panel.getByRole("button", { name: "看本句词义" })).toBeVisible();

    upstream.override("study", { reply: deck(["unlocked the door"]) });
    await page.keyboard.press("s");
    await expect(study.locator(".bit-meaning-box")).toHaveText("钥匙");
    await expect(study.locator(".bit-context-box")).toHaveCount(0);
    const [req] = requestsOf(upstream, "study");
    expect(sentOf(req)).not.toContain("【");
    for (const sentence of [S1, S2, ...OTHERS]) expect(sentOf(req)).not.toContain(sentence);

    await study.locator(".bit-star-btn").click();
    await expect(study.locator(".bit-star-btn")).toHaveAttribute("aria-pressed", "true");
    const book = await readVocabulary(serviceWorker);
    expect(book.entries).toHaveLength(1);
    expect(book.entries[0].contexts).toEqual([]);
  });

  test("输入框里的选区不取句子, 面板里没有 看本句词义", async ({ page }) => {
    const panel = page.locator("#bili-index-translate-panel");
    const box = await page.locator("#edit-box").boundingBox();
    // Double-click the first word of the field's text ("She").
    await page.mouse.dblclick(box.x + 12, box.y + box.height / 2);
    await expect(panel.locator(".bit-body")).toHaveText("译文：She");
    await expect(panel.locator(".bit-foot")).toContainText("S 词卡");
    await expect(panel.getByRole("button", { name: "看本句词义" })).toHaveCount(0);
  });
});
