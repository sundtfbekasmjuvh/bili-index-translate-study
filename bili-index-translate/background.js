// background.js
"use strict";

// Interface text. The service worker loads it with importScripts; Node (unit tests, the sandbox) with require.
const I18N =
  typeof module !== "undefined" && module.exports ? require("./i18n.js") : (importScripts("i18n.js"), globalThis.BiliI18n);

// Source language catalogue and language guessing (promptName, speechTag, guessLanguage). Loaded like i18n.js;
// the files of bg/ reach it as globalThis.BiliSpeech.
const SPEECH =
  typeof module !== "undefined" && module.exports ? require("./speech.js") : (importScripts("speech.js"), globalThis.BiliSpeech);

// Pure functions of "annotate hard words only" mode (word picking, prompt, reply parsing). Loaded like i18n.js.
const ANNOTATE =
  typeof module !== "undefined" && module.exports ? require("./annotate.js") : (importScripts("annotate.js"), globalThis.BiliAnnotate);

// Pure rules of the vocabulary book (entries, limits, stored format, Anki text). Loaded like annotate.js.
const VOCAB =
  typeof module !== "undefined" && module.exports ? require("./vocab.js") : (importScripts("vocab.js"), globalThis.BiliVocab);

// Glossary parser and whole-word matcher (shared with the options page's preview). Loaded like annotate.js; bg/prompts.js
// reaches it as globalThis.BiliGlossary.
const GLOSSARY =
  typeof module !== "undefined" && module.exports ? require("./glossary.js") : (importScripts("glossary.js"), globalThis.BiliGlossary);

// The worker's code lives in bg/*.js, loaded here in dependency order (lowest layer first). importScripts may
// only run during the worker's first synchronous execution, so this stays at the top level.
const BG =
  typeof module !== "undefined" && module.exports
    ? {
        core: require("./bg/core.js"),
        prompts: require("./bg/prompts.js"),
        cards: require("./bg/cards.js"),
        net: require("./bg/net.js"),
        engines: require("./bg/engines.js"),
        chat: require("./bg/chat.js"),
        annotateMode: require("./bg/annotate-mode.js"),
        vocab: require("./bg/vocab.js"),
        ports: require("./bg/ports.js")
      }
    : (importScripts("bg/core.js", "bg/prompts.js", "bg/cards.js", "bg/net.js", "bg/engines.js", "bg/chat.js", "bg/annotate-mode.js", "bg/vocab.js", "bg/ports.js"), globalThis.BiliBg);

const { getSettings, DEFAULTS, migrateKeyToLocal, volatileTranslateCache, volatileStudyCache, volatileVisionCache, volatileAnnotateCache, MENUS, tr, menuTitles, fillMissingSyncDefaults, MENU_IMMERSIVE_ID, MENU_IMAGE_ID, MENU_ID, MENU_STUDY_ID, MENU_VOCAB_ID, isIndexModelOrHost, resolveStudyModel, resolveVisionModel, RETRY_POLICY, ANNOTATE_DEFAULTS, getUiLang, setUiLang } = BG.core;
const { stripThink, parseGlossary, matchGlossaryHits, hasInlineBacktickCode, buildTranslateMessages, buildVisionTranslateMessages, parseVisionDualOutput, buildImmersiveBatchMessages, parseAnchoredSegments, studySystemPrompt, buildStudyUserPrompt, buildStudyMessages, cleanStudyContext, studyContextKey, attachIndexTemplateKwargs, resetGlossaryCache } = BG.prompts;
const { repairStudyJson, parseStudyCardJson, extractPartialStudyDeck, inferSourceLang } = BG.cards;
const { contentScriptFiles } = BG.core;
const { ensureDirectRule, directHeaderRule, installDirectRule } = BG.net;
const { textEngine, checkApiConfig, noMergedBatch, deeplxTargetLang, buildDeeplxRequest, parseDeeplxResponse, parseJsonPath, readJsonPath, parseCustomTemplate, buildCustomRequest, parseCustomResponse } = BG.engines;
const { fetchImageAsDataUrl, callChatCompletion, readChatContent, streamTranslation, streamVisionTranslation, streamImmersiveBatch } = BG.chat;
const { getAnnotateConfig, annotateAvailable, annotateMark, annotateRemove, annotateClear, annotateList, streamAnnotateBatch, annotateModelFor, setAnnotateWordlists } = BG.annotateMode;
const { vocabToggle, vocabAdd, vocabAddSense, vocabAddContext, vocabRemoveSense, vocabReview, vocabUpgrade, vocabImport, vocabDelete, vocabClear, vocabReset } = BG.vocab;
const { fromExtensionPage, fromTabScript, translate, generateStudyCard, handleStreamPort, STREAM_FLUSH_MS, streamStudyCard } = BG.ports;

// ---- Messaging, Streaming Ports, Commands & Context Menu ----------------------------------

const MESSAGE_SENDERS = {
  BILI_CHECK_API_CONFIG: [fromExtensionPage],
  BILI_MIGRATE_SETTINGS: [fromExtensionPage],
  BILI_STUDY_CARD: [fromTabScript],
  BILI_CAPTURE_TAB: [fromTabScript],
  BILI_GET_IMMERSIVE_PREFS: [fromTabScript],
  BILI_PURGE_VOLATILE: [fromTabScript],
  BILI_ANNOTATE_MARK: [fromTabScript],
  BILI_ANNOTATE_REMOVE: [fromExtensionPage],
  BILI_ANNOTATE_CLEAR: [fromExtensionPage],
  BILI_ANNOTATE_LIST: [fromExtensionPage],
  BILI_VOCAB_TOGGLE: [fromTabScript],
  BILI_VOCAB_ADD: [fromTabScript],
  BILI_VOCAB_ADD_SENSE: [fromTabScript],
  BILI_VOCAB_ADD_CONTEXT: [fromTabScript],
  BILI_VOCAB_REMOVE_SENSE: [fromTabScript],
  BILI_VOCAB_REVIEW: [fromExtensionPage],
  BILI_VOCAB_UPGRADE: [fromExtensionPage],
  BILI_VOCAB_IMPORT: [fromExtensionPage],
  BILI_VOCAB_DELETE: [fromExtensionPage],
  BILI_VOCAB_CLEAR: [fromExtensionPage],
  BILI_VOCAB_RESET: [fromExtensionPage],
  BILI_TRANSLATE: [fromExtensionPage, fromTabScript]
};

if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return false;

    const allowed = Object.prototype.hasOwnProperty.call(MESSAGE_SENDERS, msg.type) ? MESSAGE_SENDERS[msg.type] : null;
    if (allowed && !allowed.some((check) => check(sender))) {
      sendResponse({ ok: false, status: 0, body: "Forbidden sender" });
      return false;
    }

    if (msg.type === "BILI_TRANSLATE") {
      translate(msg.text)
        .then(sendResponse)
        .catch((err) => {
          sendResponse({ ok: false, status: 0, body: String((err && err.message) || err) });
        });
      return true;
    }

    if (msg.type === "BILI_STUDY_CARD") {
      generateStudyCard(msg.text, msg.modelOverride, msg.context)
        .then(sendResponse)
        .catch((err) => {
          sendResponse({ ok: false, status: 0, body: String((err && err.message) || err) });
        });
      return true;
    }

    if (msg.type === "BILI_CAPTURE_TAB") {
      chrome.tabs
        .captureVisibleTab(sender.tab.windowId, { format: "png" })
        .then((dataUrl) => sendResponse({ ok: true, dataUrl: dataUrl }))
        .catch((err) => sendResponse({ ok: false, body: String((err && err.message) || err) }));
      return true;
    }

    if (msg.type === "BILI_GET_IMMERSIVE_PREFS") {
      Promise.all([getSettings(), getAnnotateConfig(false).catch(() => null)])
        .then(([s, annotateCfg]) => {
          const textOnly = textEngine(s);
          sendResponse({
            ok: true,
            immersiveModel: textOnly ? textOnly.label : s.immersiveModel || DEFAULTS.immersiveModel,
            modelSwitch: !textOnly,
            target: s.target || DEFAULTS.target,
            annotate: annotateAvailable(s, annotateCfg)
          });
        })
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    const annotateOps = {
      BILI_ANNOTATE_MARK: () => annotateMark(msg),
      BILI_ANNOTATE_REMOVE: () => annotateRemove(msg),
      BILI_ANNOTATE_CLEAR: () => annotateClear(),
      BILI_ANNOTATE_LIST: () => annotateList()
    };
    if (Object.prototype.hasOwnProperty.call(annotateOps, msg.type)) {
      const run = annotateOps[msg.type]();
      run.then(sendResponse, () => sendResponse({ ok: false }));
      return true;
    }

    const vocabOps = {
      BILI_VOCAB_TOGGLE: () => vocabToggle(msg),
      BILI_VOCAB_ADD: () => vocabAdd(msg),
      BILI_VOCAB_ADD_SENSE: () => vocabAddSense(msg),
      BILI_VOCAB_ADD_CONTEXT: () => vocabAddContext(msg),
      BILI_VOCAB_REMOVE_SENSE: () => vocabRemoveSense(msg),
      BILI_VOCAB_REVIEW: () => vocabReview(msg),
      BILI_VOCAB_UPGRADE: () => vocabUpgrade(msg),
      BILI_VOCAB_IMPORT: () => vocabImport(msg),
      BILI_VOCAB_DELETE: () => vocabDelete(msg),
      BILI_VOCAB_CLEAR: () => vocabClear(),
      BILI_VOCAB_RESET: () => vocabReset()
    };
    if (Object.prototype.hasOwnProperty.call(vocabOps, msg.type)) {
      vocabOps[msg.type]().then(sendResponse, () => sendResponse({ ok: false, reason: "failed" }));
      return true;
    }

    if (msg.type === "BILI_CHECK_API_CONFIG") {
      // The options page asks before it saves, so answer in the language the page is showing.
      const settings = msg.settings || {};
      const savedLang = getUiLang();
      setUiLang(I18N.resolveLang(settings.uiLang));
      try {
        sendResponse(checkApiConfig(settings));
      } finally {
        setUiLang(savedLang);
      }
      return false;
    }

    // The options page reads storage itself; it asks for this first so that it never shows a stale key.
    if (msg.type === "BILI_MIGRATE_SETTINGS") {
      migrateKeyToLocal().then(
        () => sendResponse({ ok: true }),
        (err) => sendResponse({ ok: false, error: String((err && err.message) || err) })
      );
      return true;
    }

    if (msg.type === "BILI_PURGE_VOLATILE") {
      volatileTranslateCache.clear();
      volatileStudyCache.clear();
      volatileVisionCache.clear();
      volatileAnnotateCache.clear();
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  if (chrome.runtime.onConnect) chrome.runtime.onConnect.addListener(handleStreamPort);

  function createMenus() {
    chrome.contextMenus.removeAll(() => {
      for (const [id, titleKey, context] of MENUS) {
        chrome.contextMenus.create({ id: id, title: tr(titleKey), contexts: [].concat(context) }, () => void chrome.runtime.lastError);
      }
    });
  }

  function refreshMenuTitles() {
    for (const [id, title] of Object.entries(menuTitles())) {
      chrome.contextMenus.update(id, { title: title }, () => void chrome.runtime.lastError);
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    // Marking a word as known or starring an entry changes nothing a translation depends on, and happens
    // often: keep every cache. Both are read from storage when needed, so there is nothing to refresh.
    if (area === "local" && changes) {
      const keys = Object.keys(changes);
      if (keys.length > 0 && keys.every((k) => k === "annotateKnown" || k === VOCAB.STORAGE_KEY)) return;
    }
    noMergedBatch.clear();
    volatileAnnotateCache.clear();
    resetGlossaryCache();
    volatileTranslateCache.clear();
    volatileStudyCache.clear();
    volatileVisionCache.clear();
    if (area === "sync" && changes && changes.uiLang) {
      setUiLang(I18N.resolveLang(changes.uiLang.newValue));
      refreshMenuTitles();
    }
  });

  // The menus outlive a browser restart, but the browser's language may have changed since.
  if (chrome.runtime.onStartup) {
    chrome.runtime.onStartup.addListener(() => {
      getSettings().then(refreshMenuTitles, () => {});
    });
  }

  chrome.runtime.onInstalled.addListener(() => {
    // The titles follow the interface language, so the settings are read first.
    getSettings().then(createMenus, createMenus);
    fillMissingSyncDefaults().catch(() => {});
    migrateKeyToLocal().catch((err) => console.warn("[Bili Index Translate] API key migration failed:", err));
  });

  async function sendToFrame(tabId, frameId, msg) {
    const target = { tabId: tabId, frameIds: [frameId] };
    try {
      await chrome.tabs.sendMessage(tabId, msg, { frameId: frameId });
    } catch (_) {
      const files = contentScriptFiles(chrome.runtime.getManifest());
      await chrome.scripting.insertCSS({ target: target, files: files.css });
      await chrome.scripting.executeScript({ target: target, files: files.js });
      await chrome.tabs.sendMessage(tabId, msg, { frameId: frameId });
    }
  }

  if (chrome.commands && chrome.commands.onCommand) {
    chrome.commands.onCommand.addListener(async (command) => {
      try {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const tab = tabs && tabs[0];
        if (!tab || typeof tab.id !== "number" || tab.id < 0) return;
        if (command === "toggle-immersive") {
          await sendToFrame(tab.id, 0, { type: "BILI_TOGGLE_IMMERSIVE" });
        } else if (command === "snip-image-translate") {
          await sendToFrame(tab.id, 0, { type: "BILI_START_SNIP" });
        }
      } catch (e) {
        console.warn("[Bili Index Translate] command error:", e && e.message);
      }
    });
  }

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    // The vocabulary book is an extension page: it needs no tab to talk to (the toolbar menu has none).
    if (info.menuItemId === MENU_VOCAB_ID) {
      Promise.resolve(chrome.tabs.create({ url: chrome.runtime.getURL("vocabulary.html") })).catch(() => {});
      return;
    }
    if (!tab || typeof tab.id !== "number" || tab.id < 0) return;
    const frameId = info.frameId || 0;

    if (info.menuItemId === MENU_IMMERSIVE_ID) {
      sendToFrame(tab.id, frameId, { type: "BILI_TOGGLE_IMMERSIVE" }).catch(() => {});
      return;
    }

    if (info.menuItemId === MENU_IMAGE_ID && info.srcUrl) {
      // Reading the settings first puts a download error in the current interface language.
      getSettings()
        .catch(() => null)
        .then(() => fetchImageAsDataUrl(info.srcUrl))
        .then((dataUrl) =>
          sendToFrame(tab.id, frameId, {
            type: "BILI_CONTEXT_IMAGE_DATA",
            srcUrl: info.srcUrl,
            dataUrl: dataUrl
          })
        )
        .catch((err) =>
          sendToFrame(tab.id, frameId, {
            type: "BILI_CONTEXT_IMAGE_ERROR",
            srcUrl: info.srcUrl,
            body: String((err && err.message) || err)
          }).catch(() => {})
        );
      return;
    }

    if (info.menuItemId !== MENU_ID && info.menuItemId !== MENU_STUDY_ID) return;

    const msg = {
      type: info.menuItemId === MENU_STUDY_ID ? "BILI_CONTEXT_STUDY" : "BILI_CONTEXT_TRANSLATE",
      text: info.selectionText || ""
    };
    sendToFrame(tab.id, frameId, msg).catch((e) => {
      console.warn("[Bili Index Translate] context menu: cannot reach page:", e && e.message);
    });
  });

  chrome.action.onClicked.addListener(() => {
    chrome.runtime.openOptionsPage();
  });

  ensureDirectRule();

  console.log("[Bili Index Translate] service worker started");
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    isIndexModelOrHost,
    resolveStudyModel,
    resolveVisionModel,
    stripThink,
    parseGlossary,
    matchGlossaryHits,
    hasInlineBacktickCode,
    buildTranslateMessages,
    buildVisionTranslateMessages,
    parseVisionDualOutput,
    buildImmersiveBatchMessages,
    parseAnchoredSegments,
    studySystemPrompt,
    buildStudyUserPrompt,
    buildStudyMessages,
    cleanStudyContext,
    studyContextKey,
    attachIndexTemplateKwargs,
    repairStudyJson,
    parseStudyCardJson,
    extractPartialStudyDeck,
    inferSourceLang,
    deeplxTargetLang,
    buildDeeplxRequest,
    parseDeeplxResponse,
    parseJsonPath,
    readJsonPath,
    parseCustomTemplate,
    buildCustomRequest,
    parseCustomResponse,
    checkApiConfig,
    menuTitles,
    migrateKeyToLocal,
    fillMissingSyncDefaults,
    getSettings,
    fetchImageAsDataUrl,
    callChatCompletion,
    RETRY_POLICY,
    readChatContent,
    handleStreamPort,
    STREAM_FLUSH_MS,
    directHeaderRule,
    installDirectRule,
    streamTranslation,
    streamVisionTranslation,
    streamImmersiveBatch,
    streamAnnotateBatch,
    ANNOTATE_DEFAULTS,
    getAnnotateConfig,
    annotateAvailable,
    annotateModelFor,
    setAnnotateWordlists,
    volatileAnnotateCache,
    streamStudyCard,
    translate,
    generateStudyCard,
    vocabToggle,
    vocabDelete,
    vocabClear
  };
}
