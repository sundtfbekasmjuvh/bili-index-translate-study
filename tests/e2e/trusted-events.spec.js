"use strict";

// 只认用户真实的操作: 网页脚本伪造的鼠标、按键和 click() 不会让扩展发请求或改存储.
// 真实操作照常可用, 其他 spec 覆盖; 这里每条测试最后也用真实操作确认没有误伤.
const { test, expect, dragSelect, requestsOf, readAnnotateKnown, clearAnnotateCache } = require("./fixtures");

const SENTENCE = "The expedition persevered toward the summit despite the storm.";
const MAIN = "#bili-index-translate-panel";
const STUDY = "#bili-index-study-panel";
const BAR = "#bili-index-imm-bar";
const TAG = "button.bit-imm-note";

test.describe("只认用户真实的操作", () => {
  test("伪造的鼠标松开不会触发划词翻译; 真实松开会", async ({ page, upstream }) => {
    const box = await page.evaluate(() => {
      const p = document.getElementById("p-sentence");
      const range = document.createRange();
      range.selectNodeContents(p);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      const r = p.getBoundingClientRect();
      p.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: r.left + 5, clientY: r.top + 5 }));
      return { x: r.left + 5, y: r.top + 5 };
    });
    await page.waitForTimeout(500);
    expect(requestsOf(upstream, "translate")).toHaveLength(0);
    await expect(page.locator(MAIN + "[data-open]")).toHaveCount(0);

    await page.mouse.move(box.x, box.y);
    await page.mouse.up();
    await expect(page.locator(MAIN + " .bit-body")).toHaveText("译文：" + SENTENCE);
  });

  test("伪造的 Alt+A 不会开启整页沉浸式翻译", async ({ page, upstream }) => {
    await page.evaluate(() =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", altKey: true, bubbles: true }))
    );
    await page.waitForTimeout(800);
    await expect(page.locator(BAR)).toHaveCount(0);
    expect(requestsOf(upstream, "immersive")).toHaveLength(0);
  });

  test("伪造点击学习卡片入口、朗读、9B/35B 切换都不起作用", async ({ page, upstream }) => {
    await dragSelect(page, "#p-sentence");
    await expect(page.locator(MAIN + " .bit-body")).toHaveText("译文：" + SENTENCE);

    await page.evaluate((sel) => document.querySelector(sel + " .bit-study-trigger").click(), MAIN);
    await page.waitForTimeout(500);
    expect(requestsOf(upstream, "study")).toHaveLength(0);
    await expect(page.locator(STUDY + "[data-open]")).toHaveCount(0);

    // On a browser without English voices a real click shows "no voice"; a page-script click must not even try.
    await page.evaluate((sel) => document.querySelector(sel + " .bit-header-actions .bit-icon-btn").click(), MAIN);
    await page.waitForTimeout(1800);
    await expect(page.locator(MAIN + " .bit-notice")).toBeHidden();

    // The real button still opens the study card; then a page-script click on 9B/35B sends nothing more.
    await page.locator(MAIN + " .bit-study-trigger").click();
    await expect(page.locator(STUDY)).toHaveAttribute("data-open", "");
    await expect.poll(() => requestsOf(upstream, "study").length).toBe(1);
    const switched = await page.evaluate((sel) => {
      const btn = [...document.querySelectorAll(sel + " button")].find((b) => /^(9B|35B)$/.test(b.textContent.trim()));
      if (!btn) return null;
      const before = btn.textContent.trim();
      btn.click();
      return { before, after: btn.textContent.trim() };
    }, STUDY);
    expect(switched).not.toBeNull();
    expect(switched.after).toBe(switched.before);
    await page.waitForTimeout(500);
    expect(requestsOf(upstream, "study")).toHaveLength(1);
  });

  test("伪造点击“会了”不会改已认识词库; 真实点击才会", async ({ page, settings, serviceWorker }) => {
    await settings({ local: { annotateEnabled: true } });
    await clearAnnotateCache(serviceWorker);
    await page.evaluate(() => {
      document.body.replaceChildren();
      const p = document.createElement("p");
      p.id = "t1";
      p.textContent = "The meticulous gardener pruned the wisteria.";
      document.body.appendChild(p);
    });
    await page.keyboard.press("Alt+KeyA");
    await expect(page.locator(BAR + " .bit-imm-status")).toContainText("就绪");
    const tag = page.locator(TAG + '[data-key="meticulous"]');
    await expect(tag).toHaveCount(1);

    // A page-script click on the label does not open "会了" either.
    await page.evaluate((sel) => document.querySelector(sel).click(), TAG + '[data-key="meticulous"]');
    await page.waitForTimeout(300);
    await expect(page.locator(".bit-imm-known")).toHaveCount(0);

    await tag.click();
    await expect(page.locator(".bit-imm-known")).toHaveText("会了");
    await page.evaluate(() => document.querySelector(".bit-imm-known").click());
    await page.waitForTimeout(500);
    const known = await readAnnotateKnown(serviceWorker);
    expect((known && known.en) || []).not.toContain("meticulous");
    await expect(tag).toHaveCount(1);

    await page.locator(".bit-imm-known").click();
    await expect(tag).toHaveCount(0);
    await expect.poll(async () => ((await readAnnotateKnown(serviceWorker)) || {}).en || []).toContain("meticulous");
  });
});
