"use strict";

// 朗读保护: 没有这种语言的语音时不朗读 (不会用别的语言的语音硬读), 面板上整行提示缺哪种语音, 读屏会播报.
const { test, expect, dragSelect } = require("./fixtures");

const SENTENCE = "The expedition persevered toward the summit despite the storm.";
const MAIN = "#bili-index-translate-panel";

test.describe("朗读保护", () => {
  test("没有英语语音时: 点喇叭不朗读, 显示“没有可用的英语语音”, 角色是 status", async ({ page }) => {
    await dragSelect(page, "#p-sentence");
    await expect(page.locator(MAIN + " .bit-body")).toHaveText("译文：" + SENTENCE);

    // The page and the content script see the same voices. Skip on a machine that has an English one.
    const englishVoices = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const count = () => speechSynthesis.getVoices().filter((v) => /^en\b/i.test(v.lang)).length;
          if (speechSynthesis.getVoices().length) return resolve(count());
          speechSynthesis.addEventListener("voiceschanged", () => resolve(count()), { once: true });
          setTimeout(() => resolve(count()), 2000);
        })
    );
    test.skip(englishVoices > 0, `this browser has ${englishVoices} English voice(s)`);

    const notice = page.locator(MAIN + " .bit-notice");
    await expect(notice).toBeHidden();
    await page.locator(MAIN + " .bit-header-actions .bit-icon-btn").first().click();

    await expect(notice).toBeVisible();
    await expect(notice).toContainText("没有可用的英语语音");
    await expect(notice).toHaveAttribute("role", "status");
    await expect(notice).toHaveAttribute("aria-live", "polite");
    const speaking = await page.evaluate(() => speechSynthesis.speaking || speechSynthesis.pending);
    expect(speaking).toBe(false);
  });

  test("喇叭按钮的提示里写明 Shift+点击慢速", async ({ page }) => {
    await dragSelect(page, "#p-sentence");
    await expect(page.locator(MAIN + " .bit-body")).toHaveText("译文：" + SENTENCE);
    await expect(page.locator(MAIN + " .bit-header-actions .bit-icon-btn").first()).toHaveAttribute(
      "title",
      "朗读选中原文（Shift+点击慢速）"
    );
  });
});
