"use strict";

// 划词翻译: 流式上屏, 缓存, 取消, 术语表注入, 412 不自动改走中继, 显式中继.
const { test, expect, dragSelect, requestsOf } = require("./fixtures");

const SENTENCE = "The expedition persevered toward the summit despite the storm.";

test.describe("划词翻译", () => {
  test("拖选后流式显示译文, 页脚标出模型和线路, 再次划同一句命中内存缓存", async ({ page, upstream }) => {
    const panel = page.locator("#bili-index-translate-panel");
    await dragSelect(page, "#p-sentence");

    await expect(panel).toHaveAttribute("data-open", "");
    await expect(panel.locator(".bit-body")).toHaveText("译文：" + SENTENCE);
    await expect(panel.locator(".bit-foot")).toHaveText("Index-Translate-9B · directS 词卡");

    const [req] = requestsOf(upstream, "translate");
    expect(req.path).toBe("/v1/chat/completions");
    expect(req.authorization).toBe("Bearer e2e-key");
    expect(req.body).toMatchObject({ model: "Index-Translate-9B", stream: true, chat_template_kwargs: { enable_thinking: false } });
    expect(req.source).toBe(SENTENCE);

    await page.keyboard.press("Escape");
    await expect(panel).not.toHaveAttribute("data-open", "");

    await dragSelect(page, "#p-sentence");
    await expect(panel.locator(".bit-foot")).toContainText("⚡瞬时");
    await expect(panel.locator(".bit-body")).toHaveText("译文：" + SENTENCE);
    expect(upstream.requests).toHaveLength(1);
  });

  test("上游流未结束时先显示已到达的部分, 结束后替换为完整译文", async ({ page, upstream }) => {
    const release = upstream.hold("translate");
    const panel = page.locator("#bili-index-translate-panel");
    await dragSelect(page, "#p-sentence");

    await expect(panel.locator(".bit-foot")).toHaveText("Index-Translate-9B · 流式输出中…");
    const partial = await panel.locator(".bit-body").textContent();
    expect(partial.length).toBeGreaterThan(0);
    expect(("译文：" + SENTENCE).startsWith(partial)).toBe(true);
    expect(partial).not.toBe("译文：" + SENTENCE);

    release();
    await expect(panel.locator(".bit-body")).toHaveText("译文：" + SENTENCE);
    await expect(panel.locator(".bit-foot")).toContainText("direct");
  });

  test("跨换行和段落拖选，送出的原文保留可见边界且不带隐藏文字", async ({ page, upstream }) => {
    const drag = await page.evaluate(() => {
      const host = document.createElement("section");
      host.style.cssText = "position:fixed;left:48px;top:180px;width:550px;background:white";
      const first = document.createElement("p");
      const last = document.createElement("p");
      const hidden = document.createElement("span");
      hidden.hidden = true;
      hidden.textContent = "HIDDEN MARKER";
      first.append("The first watch begins.", hidden, document.createElement("br"), "The second keeps time.");
      last.textContent = "The third returns.";
      host.append(first, last);
      document.body.append(host);

      // Real mouse drag; capture the browser's text before the extension opens its popup.
      document.addEventListener("mouseup", () => { window.__testSelectedText = getSelection().toString().trim(); }, { capture: true, once: true });
      const start = document.createRange();
      start.selectNodeContents(first.firstChild);
      const end = document.createRange();
      end.selectNodeContents(last.firstChild);
      const a = start.getBoundingClientRect();
      const b = end.getBoundingClientRect();
      return { left: a.left + 0.5, top: a.top + a.height / 2, right: b.right + 4, bottom: b.top + b.height / 2 };
    });
    await page.mouse.move(drag.left, drag.top);
    await page.mouse.down();
    await page.mouse.move(drag.right, drag.bottom, { steps: 12 });
    await page.mouse.up();
    const native = await page.evaluate(() => window.__testSelectedText);
    expect(native.split(/\n+/)).toEqual(["The first watch begins.", "The second keeps time.", "The third returns."]);
    const panel = page.locator("#bili-index-translate-panel");
    await expect(panel.locator(".bit-foot")).toContainText("direct");
    expect(requestsOf(upstream, "translate").map((r) => r.source)).toEqual([native]);
    expect(await panel.locator(".bit-body").textContent()).toBe("译文：" + native);
  });

  test("流式过程中改划另一段会取消上一条上游请求", async ({ page, upstream }) => {
    const release = upstream.hold("translate", (r) => r.source === SENTENCE);
    const panel = page.locator("#bili-index-translate-panel");
    await dragSelect(page, "#p-sentence");
    await expect(panel.locator(".bit-foot")).toContainText("流式输出中");

    // #p-word sits above the panel, so the press lands on the page rather than on the panel.
    await dragSelect(page, "#p-word");
    await expect(panel.locator(".bit-body")).toHaveText("译文：ephemeral");

    const first = upstream.requests.find((r) => r.source === SENTENCE);
    await expect.poll(() => first.aborted).toBe(true);
    expect(first.completed).toBe(false);
    release();
  });

  test("术语表只注入本句命中的条目, 页脚显示命中数", async ({ page, upstream, settings }) => {
    await settings({ local: { glossary: "expedition => 远征队\nsunrise => 日出\nFlash-Attention" } });
    const panel = page.locator("#bili-index-translate-panel");
    await dragSelect(page, "#p-sentence");

    await expect(panel.locator(".bit-foot")).toHaveText("Index-Translate-9B · 术语×1 · directS 词卡");
    const [req] = requestsOf(upstream, "translate");
    const content = req.body.messages[0].content;
    expect(content).toContain("【约束要求】");
    expect(content).toContain("expedition→远征队");
    expect(content).not.toContain("日出");
    expect(content).not.toContain("Flash-Attention");
  });

  test("上游第一次返回 429 时自动重试, 最终显示译文", async ({ page, upstream }) => {
    upstream.override("translate", { status: 429, body: "slow down" });
    const panel = page.locator("#bili-index-translate-panel");
    await dragSelect(page, "#p-sentence");

    await expect(panel.locator(".bit-body")).toHaveText("译文：" + SENTENCE);
    await expect(panel.locator(".bit-foot")).toContainText("direct");
    expect(requestsOf(upstream, "translate")).toHaveLength(2);
  });

  test("直连返回 412 时只请求一次, 显示错误和手动设置中继的提示", async ({ page, upstream }) => {
    upstream.override("translate", { status: 412, body: "<html>precondition failed</html>" });
    const panel = page.locator("#bili-index-translate-panel");
    await dragSelect(page, "#p-sentence");

    const error = panel.locator(".bit-error");
    await expect(error).toContainText("HTTP 412");
    await expect(error).toContainText("precondition failed");
    await expect(error).toContainText("扩展不会自动切换线路");
    await expect(panel.locator(".bit-foot")).toHaveText("via direct");

    await page.waitForTimeout(300);
    expect(upstream.requests.map((r) => r.path)).toEqual(["/v1/chat/completions"]);
  });

  test("填写中继前缀后请求只发往中继, 中继 412 时提示检查中继设置", async ({ page, upstream, settings }) => {
    await settings({ sync: { proxy: upstream.origin + "/relay/v1" } });
    const panel = page.locator("#bili-index-translate-panel");
    await dragSelect(page, "#p-sentence");

    await expect(panel.locator(".bit-foot")).toHaveText("Index-Translate-9B · relayS 词卡");
    expect(upstream.requests.map((r) => r.path)).toEqual(["/relay/v1/chat/completions"]);

    upstream.override("translate", { status: 412, body: "relay says no" });
    await page.keyboard.press("Escape");
    await dragSelect(page, "#p-second");
    await expect(panel.locator(".bit-error")).toContainText("中继也被拒绝");
    await expect(panel.locator(".bit-foot")).toHaveText("via relay");
    expect(upstream.requests.map((r) => r.path)).toEqual(["/relay/v1/chat/completions", "/relay/v1/chat/completions"]);
  });

  test("流式过程中后台一端断开时, 面板显示错误而不是一直停在加载状态", async ({ page, upstream, serviceWorker }) => {
    // 后台被浏览器停掉或扩展被重新加载时, 页面这一端的端口会收到断开事件. 这里让后台主动断开来模拟.
    await serviceWorker.evaluate(() => {
      self.__dropStream = (port) => {
        if (port.name === "bili-translate-stream") setTimeout(() => port.disconnect(), 150);
      };
      chrome.runtime.onConnect.addListener(self.__dropStream);
    });
    try {
      const release = upstream.hold("translate");
      const panel = page.locator("#bili-index-translate-panel");
      await dragSelect(page, "#p-sentence");
      await expect(panel.locator(".bit-error")).toContainText("扩展后台在回复完成前中断了");
      release();

      // 关掉错误面板 (它盖住了下一段) 后再划一次, 可以正常翻译.
      await serviceWorker.evaluate(() => chrome.runtime.onConnect.removeListener(self.__dropStream));
      await page.keyboard.press("Escape");
      await expect(panel).not.toHaveAttribute("data-open", "");
      await dragSelect(page, "#p-second");
      await expect(panel.locator(".bit-body")).toHaveText("译文：Every checkpoint was logged before sunrise.");
    } finally {
      await serviceWorker.evaluate(() => chrome.runtime.onConnect.removeListener(self.__dropStream));
    }
  });

  test("在面板外按下鼠标会关闭面板, 少于 2 个字符的选区不触发翻译", async ({ page, upstream }) => {
    const panel = page.locator("#bili-index-translate-panel");
    await dragSelect(page, "#p-sentence");
    await expect(panel.locator(".bit-foot")).toContainText("direct");

    await page.mouse.click(900, 700);
    await expect(panel).not.toHaveAttribute("data-open", "");

    await page.evaluate(() => {
      const node = document.querySelector("#p-word").firstChild;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, 1);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    const box = await page.locator("#p-word").boundingBox();
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 6, box.y + box.height / 2);
    await page.mouse.up();
    await page.waitForTimeout(200);
    await expect(panel).not.toHaveAttribute("data-open", "");
    expect(upstream.requests).toHaveLength(1);
  });
});