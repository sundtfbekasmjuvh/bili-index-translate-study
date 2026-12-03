// content/vocab-star.js — the star buttons of the vocabulary book: one in the selection panel's header and one on
// every study card. Loaded as a content script before content.js. It only defines a factory on
// globalThis.BiliContent.vocabStar: nothing here touches the page, registers a listener or calls a chrome API
// until content.js calls create(ctx) and a star is attached.
//
// The saved book lives in chrome.storage.local ("vocabulary") and only the background writes it. A star reads it
// from storage (once, when the first star appears, so a page that never shows a star never reads it), follows
// storage.onChanged, and asks the background to add or remove. A sentence star toggles (BILI_VOCAB_TOGGLE). A word
// star saves a word once (BILI_VOCAB_ADD); a word that is saved already opens a menu with one row per saved sense
// (remove it, or add the card's sentence to it) and the choice of saving another sense.
(function (root) {
  "use strict";

  const DEFAULT_TARGET = "中文";
  const NOTICE_BY_REASON = {
    exists: "vocab.exists",
    contextsFull: "vocab.contextsFull",
    missing: "vocab.missing",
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
   *   fromReader(e)            optional: whether an event is the reader's own (default: e.isTrusted)
   * Returns { available, attachSentenceStar, attachCardStar, syncAll }.
   */
  function create(ctx) {
    const { tr, VOCAB, makeIcon, notify } = ctx;
    // Only the reader's own click or key press counts. The panel lives in the page's DOM, so a page script could
    // otherwise call click() on the star or a menu row and add or remove what the panel shows.
    const reader = typeof ctx.fromReader === "function" ? ctx.fromReader : (e) => !!(e && e.isTrusted);
    const MENU_MEANING_CHARS = 40;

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
      return key ? tr(key, res && res.reason === "contextsFull" ? VOCAB.MAX_CONTEXTS : res && res.count) : tr("vocab.saveFailed");
    }

    // One star. getDraft() returns what a click would save (a draft from VOCAB.forSentence / forStudyCard), or
    // null while there is nothing complete to save: the star is then disabled.
    function makeStar(surface, getDraft, getContext) {
      const btn = document.createElement("button");
      btn.className = "bit-icon-btn bit-star-btn";
      btn.type = "button";
      btn.appendChild(makeIcon("star"));
      const star = { btn, getDraft, getContext, surface, pending: false };

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!reader(e)) return;
        activate(star);
      });
      stars.add(star);
      sync(star);
      start();
      return btn;
    }

    function sync(star) {
      const draft = star.getDraft();
      const on = !!draft && isSaved(draft, targetLanguage());
      // A saved word's star opens the menu, so it is named for that; a saved sentence's star removes it.
      const isWord = !!draft && draft.kind === "word";
      const label = tr(on ? (isWord ? "vocab.menuLabel" : "vocab.remove") : "vocab.add");
      star.btn.setAttribute("aria-pressed", on ? "true" : "false");
      star.btn.setAttribute("aria-label", label);
      star.btn.title = label;
      star.btn.disabled = !draft || star.pending;
      if (draft && draft.kind === "word") {
        star.btn.setAttribute("aria-haspopup", "menu");
        star.btn.setAttribute("aria-expanded", openMenuState && openMenuState.star === star ? "true" : "false");
      }
    }

    // Brings every star in line with the saved book and with what its panel shows now. Stars whose panel was
    // rebuilt (a language change) are no longer in the page and are forgotten.
    function syncAll() {
      for (const star of Array.from(stars)) {
        if (!star.btn.isConnected) {
          stars.delete(star);
          if (openMenuState && openMenuState.star === star) closeMenu(false);
          continue;
        }
        sync(star);
      }
    }

    // A sentence star: removes the sentence when it is saved, otherwise saves it.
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
          if (res.action === "added") book.keys.add(key);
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

    // ---- the word star: one click saves, a saved word opens the menu ---------------------------

    let openMenuState = null;

    // The card's sentence (a checked context) or null: getContext is optional and may return nothing.
    function contextOf(star) {
      if (typeof star.getContext !== "function") return null;
      let raw = null;
      try {
        raw = star.getContext();
      } catch (_) {
        raw = null;
      }
      return raw ? VOCAB.sanitizeContext(raw) : null;
    }

    function activate(star) {
      const draft = star.getDraft();
      if (!draft || star.pending) return;
      if (draft.kind !== "word") {
        toggle(star);
        return;
      }
      if (openMenuState && openMenuState.star === star) {
        closeMenu(true);
        return;
      }
      draft.targetLanguage = targetLanguage();
      const context = contextOf(star);
      const senses = VOCAB.findHeadword(book.entries, draft.kind, draft.text, draft.sourceLanguage, draft.targetLanguage);
      if (senses.length === 0 && !context) {
        request(star, { type: "BILI_VOCAB_ADD", entry: draft }, draft);
        return;
      }
      openMenu(star, draft, context, senses);
    }

    // Sends one word message and brings the star and the local copy of the book in line with the answer. The
    // answer is the truth; storage.onChanged then brings the whole book.
    function request(star, msg, draft) {
      star.pending = true;
      sync(star);
      const done = (res) => {
        star.pending = false;
        if (res && res.ok) {
          if (res.action === "exists") notify(star.surface, tr(msg.type === "BILI_VOCAB_ADD_CONTEXT" ? "vocab.contextExists" : "vocab.exists"));
          // The storage change usually arrives before this reply and has the new entry already: add it only once.
          else if (res.action === "added" && res.id && draft && !book.entries.some((e) => e.id === res.id)) book.entries = [VOCAB.makeEntry(draft, res.id), ...book.entries];
          else if (res.action === "removed" && msg.type === "BILI_VOCAB_REMOVE_SENSE") book.entries = book.entries.filter((e) => e.id !== msg.id);
        } else {
          notify(star.surface, noticeFor(res));
        }
        syncAll();
      };
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          void (chrome.runtime && chrome.runtime.lastError);
          done(res);
        });
      } catch (_) {
        done(null);
      }
    }

    function clip40(text) {
      const chars = Array.from(String(text || ""));
      return chars.length > MENU_MEANING_CHARS ? chars.slice(0, MENU_MEANING_CHARS).join("") + "\u2026" : chars.join("");
    }

    function senseLabel(sense) {
      const n = Array.isArray(sense.contexts) ? sense.contexts.length : 0;
      const head = clip40(sense.meaning || sense.text);
      return n > 0 ? head + " \u00b7 " + tr("vocab.menuContexts", n) : head;
    }

    function closeMenu(returnFocus) {
      const m = openMenuState;
      if (!m) return;
      openMenuState = null;
      document.removeEventListener("mousedown", m.onOutside);
      m.menu.remove();
      sync(m.star);
      if (returnFocus && m.star.btn.isConnected) m.star.btn.focus();
    }

    // The menu is a block in the panel's own flow, right after the row that holds the star (the panel clips and
    // contains anything positioned outside it).
    function openMenu(star, draft, context, senses) {
      closeMenu(false);
      const menu = document.createElement("div");
      menu.className = "bit-vocab-menu";
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", tr("vocab.menuLabel"));
      const items = [];

      const addItem = (parent, text, aria, run) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "bit-vocab-menu-item";
        b.setAttribute("role", "menuitem");
        b.setAttribute("tabindex", "-1");
        b.textContent = text;
        if (aria) b.setAttribute("aria-label", aria);
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          if (!reader(e)) return;
          choose(run);
        });
        parent.appendChild(b);
        items.push(b);
        return b;
      };
      const runs = new Map();
      const add = (parent, text, aria, run) => runs.set(addItem(parent, text, aria, run), run);
      const choose = (run) => {
        if (!openMenuState || openMenuState.menu !== menu) return;
        closeMenu(true);
        run();
      };

      if (senses.length === 0) {
        // Not saved yet, and the card has a sentence: save the meaning alone or with the sentence.
        add(menu, tr("vocab.menuOnlyMeaning"), "", () => request(star, { type: "BILI_VOCAB_ADD", entry: draft }, draft));
        add(menu, tr("vocab.menuWithContext"), "", () => request(star, { type: "BILI_VOCAB_ADD", entry: draft, context: context }, draft));
      } else {
        for (const sense of senses) {
          const label = senseLabel(sense);
          const group = document.createElement("div");
          group.className = "bit-vocab-menu-sense";
          group.setAttribute("role", "group");
          group.setAttribute("aria-label", label);
          const text = document.createElement("div");
          text.className = "bit-vocab-menu-label";
          text.setAttribute("aria-hidden", "true");
          text.textContent = label;
          group.appendChild(text);
          menu.appendChild(group);
          add(group, tr("vocab.menuRemove"), tr("vocab.menuRemove") + ": " + label, () => request(star, { type: "BILI_VOCAB_REMOVE_SENSE", id: sense.id, entry: draft }, null));
          if (context) {
            add(group, tr("vocab.menuAddContext"), tr("vocab.menuAddContext") + ": " + label, () => request(star, { type: "BILI_VOCAB_ADD_CONTEXT", id: sense.id, context: context }, null));
          }
        }
        add(menu, tr("vocab.menuNewSense"), "", () => request(star, { type: "BILI_VOCAB_ADD_SENSE", entry: draft }, draft));
        if (context) {
          add(menu, tr("vocab.menuNewSenseContext"), "", () => request(star, { type: "BILI_VOCAB_ADD_SENSE", entry: draft, context: context }, draft));
        }
      }

      let index = 0;
      const focusAt = (i) => {
        index = (i + items.length) % items.length;
        items[index].focus();
      };
      menu.addEventListener("keydown", (e) => {
        // Nothing typed in the menu reaches the page's own shortcuts (Esc, the number keys, Space).
        e.stopPropagation();
        if (!reader(e)) return;
        const at = items.indexOf(e.target);
        if (at >= 0) index = at;
        if (e.key === "Escape") {
          e.preventDefault();
          closeMenu(true);
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          focusAt(index + 1);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          focusAt(index - 1);
        } else if (e.key === "Home") {
          e.preventDefault();
          focusAt(0);
        } else if (e.key === "End") {
          e.preventDefault();
          focusAt(items.length - 1);
        } else if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
          e.preventDefault();
          choose(runs.get(items[index]));
        } else if (e.key === "Tab") {
          closeMenu(false);
        }
      });
      menu.addEventListener("keyup", (e) => {
        e.stopPropagation();
        if (e.key === " " || e.key === "Spacebar") e.preventDefault(); // the key press already did its job
      });

      const onOutside = (e) => {
        if (!reader(e)) return;
        const t = e && e.target;
        if (t && (menu.contains(t) || star.btn.contains(t))) return;
        closeMenu(false);
      };
      document.addEventListener("mousedown", onOutside);
      openMenuState = { star, menu, onOutside };

      const host = star.btn.parentNode;
      const container = (host && host.parentNode) || host;
      if (container) container.insertBefore(menu, (host && host.nextSibling) || null);
      sync(star);
      focusAt(0);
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
     * still streaming in (a card that is not complete must not be saved) or no longer there. getContext() is
     * optional: the sentence the card was opened from, { text, start, end, evidence }, or null (a card opened
     * without one). With a sentence the star offers saving it too.
     */
    function attachCardStar(parent, getCard, getContext) {
      if (!available()) return null;
      const btn = makeStar("study", () => {
        const c = getCard();
        if (!c || !c.card || !c.card.term) return null;
        const draft = VOCAB.forStudyCard(c.card, c.deck, targetLanguage());
        return draft.text ? draft : null;
      }, getContext);
      parent.appendChild(btn);
      return btn;
    }

    return { available, attachSentenceStar, attachCardStar, syncAll };
  }

  (root.BiliContent = root.BiliContent || {}).vocabStar = { create };
})(typeof globalThis !== "undefined" ? globalThis : this);
