"use strict";

// 面板里的报错: 状态码对应的排障建议, 以及重试之后的失败带"已自动重试 N 次。".
const { test, expect, dragSelect } = require("./fixtures");

const BODY = "#bili-index-translate-panel .bit-body";

test.describe("报错建议", () => {
  test("401: 提示检查 API Key, 没有重试, 也没有重试次数", async ({ page, upstream }) => {
    upstream.override("translate", { status: 401, body: "bad key" });
    await dragSelect(page, "#p-sentence");
    const error = page.locator(BODY + " .bit-error");
    await expect(error).toContainText("HTTP 401");
    await expect(error).toContainText("请检查扩展选项里的 API Key。");
    await expect(error).not.toContainText("已自动重试");
  });

  test("429 重试后仍失败: 提示限流, 并写明已自动重试 2 次", async ({ page, upstream }) => {
    upstream.override("translate", { status: 429, body: "slow down", times: 10 });
    await dragSelect(page, "#p-sentence");
    const error = page.locator(BODY + " .bit-error");
    await expect(error).toContainText("HTTP 429", { timeout: 15000 });
    await expect(error).toContainText("已自动重试 2 次。");
    await expect(error).toContainText("服务正在限流，请稍等片刻再重试。");
  });

  test("网络连接失败: 提示检查网络、接口地址或代理", async ({ page, settings }) => {
    await settings({ sync: { base: "http://127.0.0.1:1/v1" } });
    await dragSelect(page, "#p-sentence");
    const error = page.locator(BODY + " .bit-error");
    await expect(error).toContainText("请检查网络连接、接口地址或代理。");
    await expect(error).not.toContainText("已自动重试");
  });
});
