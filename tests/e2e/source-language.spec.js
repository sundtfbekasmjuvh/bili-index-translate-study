"use strict";

// 选项页: 原文语言设置, "恢复默认"的确认, "恢复默认接口"只填表单. 界面语言由夹具固定为简体中文.
const { test, expect } = require("./fixtures");

async function openOptions(context, extensionId) {
  const page = await context.newPage();
  await page.goto("chrome-extension://" + extensionId + "/options.html");
  await expect(page.locator("#glossaryCount")).not.toBeEmpty();
  return page;
}

const readStored = (serviceWorker) =>
  serviceWorker.evaluate(async () => ({
    sync: await chrome.storage.sync.get(null),
    local: await chrome.storage.local.get(["glossary", "key"])
  }));

const DEFAULT_BASE = "https://index-translate.bilibili.com/v1";
const GLOSSARY = "expedition => 远征队\nFlash-Attention";

test.describe("选项页: 原文语言", () => {
  test("默认是自动检测, 下拉框列出 10 种语言, 中文界面显示“日语 · Japanese”", async ({ context, extensionId }) => {
    const options = await openOptions(context, extensionId);
    await expect(options.locator("#source")).toHaveValue("auto");
    await expect(options.locator("#source option")).toHaveCount(11);
    await expect(options.locator('#source option[value="auto"]')).toHaveText("自动检测");
    await expect(options.locator('#source option[value="ja"]')).toHaveText("日语 · Japanese");
    await expect(options.locator('#source option[value="pt"]')).toHaveText("葡萄牙语 · Portuguese");
    await options.close();
  });

  test("选日语并保存后, chrome.storage.sync 里 source 是 ja, 重新打开仍选中日语", async ({ context, extensionId, serviceWorker }) => {
    const options = await openOptions(context, extensionId);
    await options.locator("#source").selectOption("ja");
    await options.locator("#save").click();
    await expect(options.locator("#status")).toHaveText("已保存。");
    expect((await readStored(serviceWorker)).sync.source).toBe("ja");
    await options.close();

    const again = await openOptions(context, extensionId);
    await expect(again.locator("#source")).toHaveValue("ja");
    await again.close();
  });

  test("不在列表里的已存值原样显示并选中, 保存时不改", async ({ context, extensionId, serviceWorker, settings }) => {
    await settings({ sync: { source: "JA" } });
    const options = await openOptions(context, extensionId);
    await expect(options.locator("#source")).toHaveValue("JA");
    await expect(options.locator("#source option:checked")).toHaveText("JA");
    await options.locator("#save").click();
    await expect(options.locator("#status")).toHaveText("已保存。");
    expect((await readStored(serviceWorker)).sync.source).toBe("JA");
    await options.close();
  });
});

test.describe("选项页: 恢复默认要先确认", () => {
  const seed = { sync: { target: "English", source: "ja" }, local: { glossary: GLOSSARY, key: "my-secret-key" } };

  test("确认框写明清空术语表(条数)和 API Key; 取消时存储和表单都不变", async ({ context, extensionId, serviceWorker, settings }) => {
    await settings(seed);
    const options = await openOptions(context, extensionId);
    const before = await readStored(serviceWorker);

    let message = "";
    options.once("dialog", (d) => {
      message = d.message();
      return d.dismiss();
    });
    await options.locator("#reset").click();
    await expect.poll(() => message).not.toBe("");
    expect(message).toContain("全部设置");
    expect(message).toContain("术语表（2 条规则）");
    expect(message).toContain("API Key");

    await expect(options.locator("#target")).toHaveValue("English");
    await expect(options.locator("#source")).toHaveValue("ja");
    await expect(options.locator("#glossary")).toHaveValue(GLOSSARY);
    await expect(options.locator("#key")).toHaveValue("my-secret-key");
    await expect(options.locator("#status")).toHaveText("");
    expect(await readStored(serviceWorker)).toEqual(before);
    await options.close();
  });

  test("确认后恢复全部设置, 术语表和 API Key 被清空, 原文语言回到自动", async ({ context, extensionId, serviceWorker, settings }) => {
    await settings(seed);
    const options = await openOptions(context, extensionId);
    options.once("dialog", (d) => d.accept());
    await options.locator("#reset").click();
    await expect(options.locator("#glossary")).toHaveValue("");
    await expect(options.locator("#key")).toHaveValue("bili");
    await expect(options.locator("#source")).toHaveValue("auto");
    await expect(options.locator("#base")).toHaveValue(DEFAULT_BASE);
    const stored = await readStored(serviceWorker);
    expect(stored.local).toEqual({ glossary: "", key: "bili" });
    expect(stored.sync.source).toBe("auto");
    expect(stored.sync.target).toBe("中文");
    expect(stored.sync.base).toBe(DEFAULT_BASE);
    await options.close();
  });
});

test.describe("选项页: 恢复默认接口", () => {
  test("只填表单, 不保存; 术语表和其他设置不动; 点保存后才生效", async ({ context, extensionId, serviceWorker, settings }) => {
    await settings({
      sync: {
        apiType: "deeplx",
        base: "https://deeplx.example.test/translate?token={apiKey}",
        proxy: "https://relay.example.test/v1",
        model: "Index-Translate-35B-A3B",
        immersiveModel: "Index-Translate-9B",
        visionModel: "Index-Translate-2B",
        target: "English",
        source: "ja"
      },
      local: { glossary: GLOSSARY, key: "other-service-key" }
    });
    const options = await openOptions(context, extensionId);
    // 默认接口不在已授权的主机里; 让授权请求直接通过, 免得测试等待浏览器弹窗.
    await options.evaluate(() => {
      chrome.permissions.request = async () => true;
    });
    const before = await readStored(serviceWorker);
    await expect(options.locator("#apiType")).toHaveValue("deeplx");

    await options.locator("#restoreEndpoint").click();
    await expect(options.locator("#status")).toHaveText("已填入默认接口，点保存后生效。");
    await expect(options.locator("#apiType")).toHaveValue("openai");
    await expect(options.locator("#base")).toHaveValue(DEFAULT_BASE);
    await expect(options.locator("#proxy")).toHaveValue("");
    await expect(options.locator("#model")).toHaveValue("Index-Translate-9B");
    await expect(options.locator("#immersiveModel")).toHaveValue("Index-Translate-2B");
    await expect(options.locator("#visionModel")).toHaveValue("Index-Translate-35B-A3B");
    await expect(options.locator("#key")).toHaveValue("bili");
    // 其他设置和术语表留在表单里.
    await expect(options.locator("#glossary")).toHaveValue(GLOSSARY);
    await expect(options.locator("#target")).toHaveValue("English");
    await expect(options.locator("#source")).toHaveValue("ja");
    // 此时什么都没有保存.
    expect(await readStored(serviceWorker)).toEqual(before);

    await options.locator("#save").click();
    await expect(options.locator("#status")).toContainText("已保存");
    const after = await readStored(serviceWorker);
    expect(after.sync).toMatchObject({
      apiType: "openai",
      base: DEFAULT_BASE,
      proxy: "",
      model: "Index-Translate-9B",
      immersiveModel: "Index-Translate-2B",
      visionModel: "Index-Translate-35B-A3B",
      target: "English",
      source: "ja"
    });
    expect(after.local).toEqual({ glossary: GLOSSARY, key: "bili" });
    await options.close();
  });
});
