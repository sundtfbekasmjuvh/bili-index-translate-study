// content/vocab-star.js — the star buttons of the vocabulary book: one in the selection panel's header and one on
// every study card. Loaded as a content script before content.js. It only defines a factory on
// globalThis.BiliContent.vocabStar: nothing here touches the page, registers a listener or calls a chrome API
// until content.js calls create(ctx) and a star is attached.
//
// The saved book lives in chrome.storage.local ("vocabulary") and only the background writes it. A star reads it
// from storage (once, when the first star appears, so a page that never shows a star never reads it), follows
// storage.onChanged, and asks the background to add or remove with BILI_VOCAB_TOGGLE.
(function (root) {
  "use strict";

  const DEFAULT_TARGET = "中文";
  const NOTICE_BY_REASON = {
    full: "vocab.full",
    readOnly: "vocab.readOnly",
    unreadable: "vocab.unreadable",
    noRoomForUpgrade: "vocab.noRoomForUpgrade"
  };

  /**
   * ctx (everything the stars need from content.js):
   *   tr(key, ...args)         the UI string for the current language
   *   VOCAB                    the vocab.js module (globalThis.BiliVocab)
   *   makeIcon(kind)           builds an icon element; "star" is the one used here
   *   notify(surface, text)    shows a short notice in a panel ("main" or "study")
   * Returns { available, attachSentenceStar, attachCardStar, syncAll }.
   */
  function create(ctx) {
    const { tr, VOCAB, makeIcon, notify } = ctx;

    let target = DEFAULT_TARGET;
    let book = { status: "ok", keys: new Set(), entries: [] };
    let started = false;
    const stars = new Set();

    // Without chrome.storage (the preview sandbox, a page whose extension context is gone) there are no stars.
    function available() {
      try {
        return (
          typeof chrome !== "undefined" &&
          !!chrome.storage &&
          !!chrome.storage.local &&
          typeof chrome.storage.local.get === "function" &&
          !!chrome.runtime &&
          typeof chrome.runtime.sendMessage === "function"
        );
      } catch (_) {
        return false;
      }
    }

    function applyBook(raw) {
      const parsed = VOCAB.parseStore(raw);
      const keys = new Set();
      for (const e of parsed.entries) keys.add(VOCAB.keyOf(e));
      book = { status: parsed.status, keys: keys, entries: parsed.entries.slice() };
    }

    // Whether the book has what this draft would save. A word is saved when a compatible entry is there (one word
    // can have several senses, and an entry of unknown source language matches any), a sentence by its key.
    function isSaved(draft, targetLang) {
      if (draft.kind === "word") return VOCAB.findHeadword(book.entries, draft.kind, draft.text, draft.sourceLanguage, targetLang).length > 0;
      return book.keys.has(VOCAB.foldedKey(draft.kind, draft.text, targetLang));
    }

    // The first star reads the saved book and the target language, then keeps both up to date.
    function start() {
      if (started) return;
      started = true;
      try {
        chrome.storage.local.get(VOCAB.STORAGE_KEY, (res) => {
          void (chrome.runtime && chrome.runtime.lastError);
          applyBook(res && res[VOCAB.STORAGE_KEY]);
          syncAll();
        });
        if (chrome.storage.sync) {
          chrome.storage.sync.get({ target: DEFAULT_TARGET }, (cfg) => {
            void (chrome.runtime && chrome.runtime.lastError);
            target = String((cfg && cfg.target) || DEFAULT_TARGET);
            syncAll();
          });
        }
        chrome.storage.onChanged.addListener((changes, area) => {
          if (!changes) return;
          if (area === "local" && changes[VOCAB.STORAGE_KEY]) {
            applyBook(changes[VOCAB.STORAGE_KEY].newValue);
            syncAll();
          } else if (area === "sync" && changes.target) {
            target = String(changes.target.newValue || DEFAULT_TARGET);
            syncAll();
          }
        });
      } catch (_) {
        started = false;
      }
    }

    function targetLanguage() {
      return target;
    }

    function noticeFor(res) {
      const key = res && NOTICE_BY_REASON[res.reason];
      return key ? tr(key, res && res.count) : tr("vocab.saveFailed");
    }

    // One star. getDraft() returns what a click would save (a draft from VOCAB.forSentence / forStudyCard), or
    // null while there is nothing complete to save: the star is then disabled.
    function makeStar(surface, getDraft) {
      const btn = document.createElement("button");
      btn.className = "bit-icon-btn bit-star-btn";
      btn.type = "button";
      btn.appendChild(makeIcon("star"));
      const star = { btn, getDraft, surface, pending: false };

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        // Only the reader's own click or key press counts. The panel lives in the page's DOM, so a page script
        // could otherwise call click() on the star and add or remove what the panel shows.
        if (!e.isTrusted) return;
        toggle(star);
      });
      stars.add(star);
      sync(star);
      start();
      return btn;
    }

    function sync(star) {
      const draft = star.getDraft();
      const on = !!draft && isSaved(draft, targetLanguage());
      const label = tr(on ? "vocab.remove" : "vocab.add");
      star.btn.setAttribute("aria-pressed", on ? "true" : "false");
      star.btn.setAttribute("aria-label", label);
      star.btn.title = label;
      star.btn.disabled = !draft || star.pending;
    }

    // Brings every star in line with the saved book and with what its panel shows now. Stars whose panel was
    // rebuilt (a language change) are no longer in the page and are forgotten.
    function syncAll() {
      for (const star of Array.from(stars)) {
        if (!star.btn.isConnected) {
          stars.delete(star);
          continue;
        }
        sync(star);
      }
    }

    function toggle(star) {
      const draft = star.getDraft();
      if (!draft || star.pending) return;
      draft.targetLanguage = targetLanguage();
      const key = VOCAB.foldedKey(draft.kind, draft.text, draft.targetLanguage);
      star.pending = true;
      sync(star);
      const done = (res) => {
        star.pending = false;
        if (res && res.ok) {
          if (draft.kind === "word") {
            // The message's answer is the truth; storage.onChanged then brings the whole book.
            if (res.action === "added") book.entries = [VOCAB.makeEntry(draft), ...book.entries];
            else if (res.action === "removed") {
              const gone = new Set(VOCAB.findHeadword(book.entries, draft.kind, draft.text, draft.sourceLanguage, draft.targetLanguage));
              book.entries = book.entries.filter((e) => !gone.has(e));
            }
          } else if (res.action === "added") book.keys.add(key);
          else if (res.action === "removed") book.keys.delete(key);
        } else {
          notify(star.surface, noticeFor(res));
        }
        syncAll();
      };
      try {
        chrome.runtime.sendMessage({ type: "BILI_VOCAB_TOGGLE", entry: draft }, (res) => {
          void (chrome.runtime && chrome.runtime.lastError);
          done(res);
        });
      } catch (_) {
        done(null);
      }
    }

    /**
     * The star in the selection panel's header. getSentence() returns { text, translation } once the translation is
     * complete, null before (while streaming, after an error, with no source text).
     */
    function attachSentenceStar(parent, before, getSentence) {
      if (!available()) return null;
      const btn = makeStar("main", () => {
        const s = getSentence();
        if (!s || !s.text || !s.translation) return null;
        return VOCAB.forSentence(s.text, s.translation, s.sourceLanguage || "", targetLanguage());
      });
      parent.insertBefore(btn, before || null);
      return btn;
    }

    /**
     * The star of one study card. getCard() returns { card, deck } for the card shown now, or null while it is
     * still streaming in (a card that is not complete must not be saved) or no longer there.
     */
    function attachCardStar(parent, getCard) {
      if (!available()) return null;
      const btn = makeStar("study", () => {
        const c = getCard();
        if (!c || !c.card || !c.card.term) return null;
        const draft = VOCAB.forStudyCard(c.card, c.deck, targetLanguage());
        return draft.text ? draft : null;
      });
      parent.appendChild(btn);
      return btn;
    }

    return { available, attachSentenceStar, attachCardStar, syncAll };
  }

  (root.BiliContent = root.BiliContent || {}).vocabStar = { create };
})(typeof globalThis !== "undefined" ? globalThis : this);
