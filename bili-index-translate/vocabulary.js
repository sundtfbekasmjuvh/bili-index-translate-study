// vocabulary.js - the vocabulary book page: list, search, details, reading aloud, delete, clear and the Anki export.
// The page reads chrome.storage.local itself and follows storage.onChanged; every change (delete, clear) is a
// message to the background worker, the only writer. The rules (search, details, Anki text, stored format) are vocab.js.
"use strict";

const V = BiliVocab;
const SPEECH = BiliSpeech;
const I18N = BiliI18n;

const VOICE_WAIT_MS = 1500;
const STATUS_CLEAR_MS = 8000;

function $(id) {
  return document.getElementById(id);
}

let uiLang = I18N.resolveLang("auto");

function tr(key, ...args) {
  return I18N.translate(uiLang, key, ...args);
}

const state = {
  status: "ok", // ok, readOnly or unreadable (see VOCAB.parseStore)
  entries: [], // newest first
  loadFailed: false,
  query: "",
  selected: new Set(),
  currentId: null,
  busy: false
};

// ---- messages to the reader --------------------------------------------------------------------

let statusTimer = null;

function say(text, isError) {
  const el = $("status");
  el.textContent = text;
  el.className = isError ? "err" : "ok";
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    el.textContent = "";
    el.className = "";
  }, STATUS_CLEAR_MS);
}

function reasonText(res) {
  const reason = res && res.reason;
  if (reason === "readOnly") return tr("vocab.readOnly");
  if (reason === "unreadable") return tr("vocab.unreadable");
  if (reason === "noRoomForUpgrade") return tr("vocab.noRoomForUpgrade");
  if (reason === "full") return tr("vocab.full", res.count);
  return tr("vocab.saveFailed");
}

// ---- data ----------------------------------------------------------------------------------------

function applyRaw(raw) {
  const parsed = V.parseStore(raw);
  state.status = parsed.status;
  state.entries = parsed.entries;
  state.loadFailed = false;
  const ids = new Set(state.entries.map((e) => e.id));
  for (const id of Array.from(state.selected)) if (!ids.has(id)) state.selected.delete(id);
  render();
}

async function load() {
  try {
    const res = await chrome.storage.local.get(V.STORAGE_KEY);
    applyRaw(res[V.STORAGE_KEY]);
  } catch (_) {
    state.loadFailed = true;
    render();
  }
}

function visibleEntries() {
  return V.filter(state.entries, state.query);
}

function canWrite() {
  return state.status === "ok" && !state.loadFailed;
}

// ---- rendering -----------------------------------------------------------------------------------

function applyStaticText() {
  document.documentElement.lang = uiLang;
  document.title = tr("vocab.title") + " - Bili Index Translate";
  for (const el of document.querySelectorAll("[data-t]")) el.textContent = tr(el.dataset.t);
  for (const el of document.querySelectorAll("[data-t-placeholder]")) el.placeholder = tr(el.dataset.tPlaceholder);
}

function bannerState() {
  if (state.loadFailed) return { text: tr("vocab.loadFailed"), error: true };
  if (state.status === "unreadable") return { text: tr("vocab.bannerUnreadable"), error: true };
  if (state.status === "readOnly") return { text: tr("vocab.bannerReadOnly"), error: false };
  const level = V.capacity(state.entries.length);
  if (level === "full") return { text: tr("vocab.isFull", state.entries.length, V.MAX_ENTRIES), error: true };
  if (level === "near") return { text: tr("vocab.nearFull", state.entries.length, V.MAX_ENTRIES), error: false };
  return { text: "", error: false };
}

function snippet(text, max) {
  const s = V.normalizeText(text);
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function kindLabel(entry) {
  return tr(entry.kind === "word" ? "vocab.kindWord" : "vocab.kindSentence");
}

function renderList(visible) {
  const list = $("list");
  const active = document.activeElement;
  const focusId = active && list.contains(active) ? active.dataset.id : null;
  const focusClass = active && list.contains(active) ? (active.classList.contains("pick") ? "pick" : "open") : null;

  list.textContent = "";
  list.setAttribute("aria-label", tr("vocab.listLabel"));
  for (const entry of visible) {
    const d = V.details(entry);
    const li = document.createElement("li");

    const pick = document.createElement("input");
    pick.type = "checkbox";
    pick.className = "pick";
    pick.dataset.id = entry.id;
    pick.checked = state.selected.has(entry.id);
    pick.disabled = !canWrite();
    pick.setAttribute("aria-label", tr("vocab.pick", snippet(d.text, 60)));

    const open = document.createElement("button");
    open.type = "button";
    open.className = "open";
    open.dataset.id = entry.id;
    open.setAttribute("aria-current", entry.id === state.currentId ? "true" : "false");
    const kind = document.createElement("span");
    kind.className = "kind";
    kind.textContent = kindLabel(entry);
    const t = document.createElement("span");
    t.className = "t";
    t.textContent = snippet(d.text, 140);
    open.appendChild(kind);
    open.appendChild(t);
    // The meaning tells apart the several senses saved for one word; the sentence count says what each one has.
    const nContexts = Array.isArray(entry.contexts) ? entry.contexts.length : 0;
    const meaningLine = [d.meaning ? snippet(d.meaning, 200) : "", nContexts > 0 ? tr("vocab.menuContexts", nContexts) : ""].filter(Boolean).join(" · ");
    if (meaningLine) {
      const m = document.createElement("span");
      m.className = "m";
      m.textContent = meaningLine;
      open.appendChild(m);
    }

    li.appendChild(pick);
    li.appendChild(open);
    list.appendChild(li);
  }
  if (focusId) {
    const again = list.querySelector("." + focusClass + '[data-id="' + CSS.escape(focusId) + '"]');
    if (again) again.focus();
  }
}

function speakerIcon() {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ["M2.5 6v4h2.8L9 13V3L5.3 6H2.5Z", "M11.3 5.5a3.5 3.5 0 0 1 0 5", "M13.2 3.6a6 6 0 0 1 0 8.8"]) {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

function speakButton(labelKey, text, lang) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "speak";
  btn.title = tr(labelKey);
  btn.setAttribute("aria-label", tr(labelKey));
  btn.appendChild(speakerIcon());
  btn.addEventListener("click", (e) => speak(text, lang, e.shiftKey));
  return btn;
}

function addRow(dl, label, value) {
  if (!value) return;
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  if (typeof value === "string") dd.textContent = value;
  else dd.appendChild(value);
  dl.appendChild(dt);
  dl.appendChild(dd);
}

// A saved sentence as pieces of text: the chosen word in bold (<b>) and the clue phrases highlighted (<mark>).
// A position outside the text, or a clue that is not found in it, simply marks nothing: the sentence is shown as it is.
function contextNode(context) {
  const text = String(context.text);
  const marks = [];
  const evidence = Array.isArray(context.evidence) ? context.evidence : [];
  for (const phrase of evidence) {
    if (typeof phrase !== "string" || phrase === "") continue;
    const at = text.indexOf(phrase);
    if (at >= 0) marks.push([at, at + phrase.length]);
  }
  const hasBold = Number.isInteger(context.start) && Number.isInteger(context.end) && context.start >= 0 && context.start < context.end && context.end <= text.length;
  const bold = hasBold ? [context.start, context.end] : null;
  const cuts = new Set([0, text.length]);
  for (const [a, b] of marks) {
    cuts.add(a);
    cuts.add(b);
  }
  if (bold) {
    cuts.add(bold[0]);
    cuts.add(bold[1]);
  }
  const points = Array.from(cuts).sort((x, y) => x - y);
  const line = document.createElement("div");
  line.className = "ctx";
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    const piece = text.slice(a, b);
    const isBold = !!bold && a >= bold[0] && b <= bold[1];
    const isMark = marks.some(([x, y]) => a >= x && b <= y);
    let node;
    if (isBold) {
      node = document.createElement("b");
      node.textContent = piece;
    } else {
      node = document.createElement("span");
      node.textContent = piece;
    }
    if (isMark) {
      const mark = document.createElement("mark");
      mark.appendChild(node);
      node = mark;
    }
    line.appendChild(node);
  }
  return line;
}

function renderDetail(entry) {
  const body = $("detailBody");
  body.textContent = "";
  if (!entry) {
    const p = document.createElement("p");
    p.id = "detailEmpty";
    p.textContent = tr("vocab.detailEmpty");
    body.appendChild(p);
    return;
  }
  const d = V.details(entry);
  const lang = d.sourceLanguage || SPEECH.guessLanguage(d.text);

  const head = document.createElement("div");
  head.className = "head";
  const big = document.createElement("div");
  big.className = "big";
  big.id = "detailText";
  big.textContent = d.text;
  head.appendChild(big);
  head.appendChild(speakButton("vocab.speak", d.text, lang));
  body.appendChild(head);

  const dl = document.createElement("dl");
  addRow(dl, tr("vocab.d.reading"), d.reading);
  addRow(dl, tr("vocab.d.grammar"), d.grammar);
  addRow(dl, tr(entry.kind === "word" ? "vocab.d.meaning" : "vocab.d.translation"), d.meaning);
  addRow(dl, tr("vocab.d.nuance"), d.nuance);
  addRow(dl, tr("vocab.d.memory"), d.memoryAid);
  addRow(dl, tr("vocab.d.colloc"), d.collocations);
  if (d.exampleSource || d.exampleTarget) {
    const wrap = document.createElement("div");
    if (d.exampleSource) {
      const line = document.createElement("div");
      line.className = "line";
      const span = document.createElement("span");
      span.textContent = d.exampleSource;
      line.appendChild(span);
      line.appendChild(speakButton("vocab.speakExample", d.exampleSource, lang));
      wrap.appendChild(line);
    }
    if (d.exampleTarget) {
      const tgt = document.createElement("div");
      tgt.textContent = d.exampleTarget;
      wrap.appendChild(tgt);
    }
    addRow(dl, tr("vocab.d.example"), wrap);
  }
  const contexts = Array.isArray(entry.contexts) ? entry.contexts.filter((c) => c && typeof c.text === "string" && c.text !== "") : [];
  if (contexts.length > 0) {
    const wrap = document.createElement("div");
    wrap.className = "contexts";
    for (const c of contexts) wrap.appendChild(contextNode(c));
    addRow(dl, tr("vocab.d.contexts"), wrap);
  }
  const review = entry.review;
  if (review && review.right + review.wrong > 0) addRow(dl, tr("vocab.d.review"), tr("vocab.reviewCount", review.right, review.wrong));
  addRow(dl, tr("vocab.d.source"), d.sourceLanguage);
  addRow(dl, tr("vocab.d.target"), d.targetLanguage);
  let added = entry.addedAt;
  try {
    added = new Date(entry.addedAt).toLocaleString(uiLang);
  } catch (_) {}
  addRow(dl, tr("vocab.d.added"), added);
  body.appendChild(dl);
}

function render() {
  applyStaticText();
  const visible = visibleEntries();
  const total = state.entries.length;
  const filtered = state.query.trim() !== "";

  if (!visible.some((e) => e.id === state.currentId)) state.currentId = visible.length ? visible[0].id : null;

  const banner = bannerState();
  $("banner").textContent = banner.text;
  $("banner").classList.toggle("err", banner.error);
  $("count").textContent = filtered
    ? tr("vocab.countFiltered", visible.length, total, V.MAX_ENTRIES)
    : tr("vocab.count", total, V.MAX_ENTRIES);

  renderList(visible);
  const empty = $("empty");
  empty.textContent = total === 0 ? (state.loadFailed || state.status === "unreadable" ? "" : tr("vocab.empty")) : visible.length === 0 ? tr("vocab.noMatch") : "";
  renderDetail(state.entries.find((e) => e.id === state.currentId) || null);
  updateActions(visible);
}

// The buttons that depend on the selection and the list, without rebuilding the list.
function updateActions(visible) {
  visible = visible || visibleEntries();
  const filtered = state.query.trim() !== "";
  const selectedVisible = visible.filter((e) => state.selected.has(e.id));

  $("export").textContent = tr(filtered ? "vocab.exportFiltered" : "vocab.exportAll", visible.length);
  $("export").disabled = state.busy || state.loadFailed || state.status === "unreadable" || visible.length === 0;
  $("delete").disabled = state.busy || !canWrite() || selectedVisible.length === 0;
  $("clear").disabled = state.busy || !canWrite() || state.entries.length === 0;
  // Only unreadable data can be backed up and replaced by an empty book; newer data waits for an update.
  $("reset").hidden = state.loadFailed || state.status !== "unreadable";
  $("reset").disabled = state.busy;
  const all = $("selectAll");
  all.disabled = !canWrite() || visible.length === 0;
  all.checked = visible.length > 0 && selectedVisible.length === visible.length;
}

// ---- reading aloud -------------------------------------------------------------------------------

let speechSeq = 0;

// Like the panels in the page: a voice of the text's language, or nothing and a notice (a voice of another
// language would read the text as garbage).
function speak(text, lang, slow) {
  if (!text) return;
  const seq = ++speechSeq;
  try {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  } catch (_) {}
  if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
    say(tr("study.noSpeech"), true);
    return;
  }
  SPEECH.waitForVoices(window.speechSynthesis, VOICE_WAIT_MS).then((voices) => {
    if (seq !== speechSeq) return;
    const voice = SPEECH.pickVoice(voices, lang);
    if (!voice) {
      say(tr("speech.noVoice", SPEECH.languageName(lang, uiLang)), true);
      return;
    }
    try {
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = lang;
      utter.voice = voice;
      utter.rate = slow ? 0.68 : 0.96;
      window.speechSynthesis.speak(utter);
    } catch (_) {
      say(tr("study.speechBlocked"), true);
    }
  });
}

// ---- actions -------------------------------------------------------------------------------------

function pad(n) {
  return String(n).padStart(2, "0");
}

function exportAnki() {
  const entries = visibleEntries();
  if (entries.length === 0) return;
  const now = new Date();
  const name = "BiliIndexTranslate-anki-" + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + ".txt";
  // A string becomes UTF-8 without a byte order mark: a mark in front of #separator can break Anki's header.
  const blob = new Blob([V.ankiText(entries)], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.hidden = true;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  say(tr("vocab.exported", entries.length, name), false);
}

async function send(message) {
  state.busy = true;
  updateActions();
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (_) {
    return null;
  } finally {
    state.busy = false;
  }
}

async function deleteSelected() {
  const ids = visibleEntries().filter((e) => state.selected.has(e.id)).map((e) => e.id);
  if (ids.length === 0) return;
  const res = await send({ type: "BILI_VOCAB_DELETE", ids: ids });
  if (res && res.ok) {
    for (const id of ids) state.selected.delete(id);
    say(tr("vocab.deleted", res.removed), false);
  } else {
    say(reasonText(res), true);
  }
  await load();
}

async function clearAll() {
  if (state.entries.length === 0) return;
  if (!window.confirm(tr("vocab.clearConfirm", state.entries.length))) return;
  const res = await send({ type: "BILI_VOCAB_CLEAR" });
  if (res && res.ok) {
    state.selected.clear();
    say(tr("vocab.cleared"), false);
  } else {
    say(reasonText(res), true);
  }
  await load();
}

// Unreadable data: the background keeps it under a backup key exactly as it is and starts an empty book.
async function resetBook() {
  if (state.status !== "unreadable") return;
  if (!window.confirm(tr("vocab.resetConfirm"))) return;
  const res = await send({ type: "BILI_VOCAB_RESET" });
  if (res && res.ok) {
    state.selected.clear();
    say(tr("vocab.resetDone", res.backupKey), false);
  } else {
    say(reasonText(res), true);
  }
  await load();
}

// ---- start ---------------------------------------------------------------------------------------

function applyLanguage(setting) {
  uiLang = I18N.resolveLang(setting);
  render();
}

document.addEventListener("DOMContentLoaded", async () => {
  try {
    const cfg = await chrome.storage.sync.get({ uiLang: "auto" });
    uiLang = I18N.resolveLang(cfg.uiLang);
  } catch (_) {}
  applyStaticText();

  $("search").addEventListener("input", () => {
    state.query = $("search").value;
    const visible = new Set(visibleEntries().map((e) => e.id));
    for (const id of Array.from(state.selected)) if (!visible.has(id)) state.selected.delete(id);
    render();
  });
  $("list").addEventListener("click", (e) => {
    const open = e.target.closest && e.target.closest("button.open");
    if (!open) return;
    state.currentId = open.dataset.id;
    for (const b of $("list").querySelectorAll("button.open")) b.setAttribute("aria-current", b === open ? "true" : "false");
    renderDetail(state.entries.find((x) => x.id === state.currentId) || null);
  });
  $("list").addEventListener("change", (e) => {
    const pick = e.target;
    if (!pick || !pick.classList || !pick.classList.contains("pick")) return;
    if (pick.checked) state.selected.add(pick.dataset.id);
    else state.selected.delete(pick.dataset.id);
    updateActions();
  });
  $("selectAll").addEventListener("change", () => {
    const visible = visibleEntries();
    if ($("selectAll").checked) for (const e of visible) state.selected.add(e.id);
    else for (const e of visible) state.selected.delete(e.id);
    for (const box of $("list").querySelectorAll("input.pick")) box.checked = state.selected.has(box.dataset.id);
    updateActions(visible);
  });
  $("export").addEventListener("click", exportAnki);
  $("delete").addEventListener("click", deleteSelected);
  $("clear").addEventListener("click", clearAll);
  $("reset").addEventListener("click", resetBook);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[V.STORAGE_KEY]) applyRaw(changes[V.STORAGE_KEY].newValue);
    if (area === "sync" && changes.uiLang) applyLanguage(changes.uiLang.newValue);
  });

  await load();
});
