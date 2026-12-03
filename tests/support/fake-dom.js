"use strict";

// A very small stand-in for the DOM, enough to run the extension's page code (the star buttons, the vocabulary
// page) in Node: elements with children, attributes, classes, dataset, events and the simple selectors the code
// uses (tag, #id, .class, [attr], [attr="value"], and compounds of those). It is not a browser: layout, focus
// rules and default actions are not modelled, only what the tests ask of them.

function parseSimple(selector) {
  const out = { tag: null, id: null, classes: [], attrs: [] };
  const re = /^([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="((?:[^"\\]|\\.)*)")?\]/;
  let rest = selector.trim();
  while (rest) {
    const m = re.exec(rest);
    if (!m) throw new Error("fake-dom: unsupported selector " + selector);
    if (m[1]) out.tag = m[1].toLowerCase();
    else if (m[2]) out.id = m[2];
    else if (m[3]) out.classes.push(m[3]);
    else out.attrs.push([m[4], m[5] === undefined ? undefined : m[5].replace(/\\(.)/g, "$1")]);
    rest = rest.slice(m[0].length);
  }
  return out;
}

class FakeElement {
  constructor(tagName, doc) {
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.style = {};
    this._text = "";
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = "";
    this.placeholder = "";
    this.title = "";
    this.className = "";
    const el = this;
    this.classList = {
      add: (...c) => (el.className = [...new Set([...el._classes(), ...c])].join(" ")),
      remove: (...c) => (el.className = el._classes().filter((x) => !c.includes(x)).join(" ")),
      contains: (c) => el._classes().includes(c),
      toggle: (c, force) => {
        const on = force === undefined ? !el._classes().includes(c) : !!force;
        if (on) el.classList.add(c);
        else el.classList.remove(c);
        return on;
      }
    };
  }

  _classes() {
    return String(this.className || "").split(/\s+/).filter(Boolean);
  }

  get id() {
    return this.attributes.get("id") || "";
  }

  set id(v) {
    this.attributes.set("id", String(v));
  }

  get isConnected() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    return n === this.ownerDocument.documentElement || n === this.ownerDocument.body;
  }

  get textContent() {
    return this.children.length ? this.children.map((c) => c.textContent).join("") : this._text;
  }

  set textContent(v) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._text = String(v);
  }

  get firstChild() {
    return this.children[0] || null;
  }

  setAttribute(name, value) {
    if (name === "class") this.className = String(value);
    else this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    if (name === "class") return this.className;
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  appendChild(child) {
    if (child.parentNode) child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
    child.parentNode = this;
    this.children.push(child);
    this._text = "";
    return child;
  }

  insertBefore(child, ref) {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
    child.parentNode = this;
    this.children.splice(this.children.indexOf(ref), 0, child);
    return child;
  }

  remove() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }

  contains(other) {
    for (let n = other; n; n = n.parentNode) if (n === this) return true;
    return false;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  removeEventListener(type, fn) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter((f) => f !== fn));
  }

  // Runs the listeners on this element, then on its ancestors (bubbling), unless one stops propagation.
  dispatch(type, init = {}) {
    // isTrusted: true stands for the reader's own click; pass { isTrusted: false } for one made by page script.
    const event = { type, target: this, shiftKey: false, isTrusted: true, ...init, propagationStopped: false };
    event.stopPropagation = () => (event.propagationStopped = true);
    event.preventDefault = () => {};
    for (let n = this; n && !event.propagationStopped; n = n.parentNode) {
      event.currentTarget = n;
      for (const fn of n.listeners.get(type) || []) fn(event);
    }
    return event;
  }

  click(init) {
    if (this.disabled) return;
    if (this.tagName === "INPUT" && this.type === "checkbox") {
      this.checked = !this.checked;
      this.dispatch("click", init);
      this.dispatch("change", init);
      return;
    }
    this.dispatch("click", init);
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  _matches(sel) {
    if (sel.tag && this.tagName.toLowerCase() !== sel.tag) return false;
    if (sel.id && this.id !== sel.id) return false;
    for (const c of sel.classes) if (!this._classes().includes(c)) return false;
    for (const [name, value] of sel.attrs) {
      const got = name.startsWith("data-") ? this.dataset[name.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] : this.getAttribute(name);
      if (got === undefined || got === null) return false;
      if (value !== undefined && String(got) !== value) return false;
    }
    return true;
  }

  matches(selector) {
    return this._matches(parseSimple(selector));
  }

  closest(selector) {
    const sel = parseSimple(selector);
    for (let n = this; n; n = n.parentNode) if (n._matches && n._matches(sel)) return n;
    return null;
  }

  querySelectorAll(selector) {
    const sel = parseSimple(selector);
    const out = [];
    const walk = (el) => {
      for (const c of el.children) {
        if (c._matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

class FakeDocument {
  constructor() {
    this.documentElement = new FakeElement("html", this);
    this.body = new FakeElement("body", this);
    this.documentElement.appendChild(this.body);
    this.activeElement = null;
    this.title = "";
    this.listeners = new Map();
    this.byId = new Map();
  }

  createElement(tag) {
    const el = new FakeElement(tag, this);
    if (String(tag).toLowerCase() === "input") el.type = "text";
    return el;
  }

  createElementNS(ns, tag) {
    return this.createElement(tag);
  }

  getElementById(id) {
    return this.byId.get(id) || this.documentElement.querySelector("#" + id);
  }

  querySelectorAll(selector) {
    return this.documentElement.querySelectorAll(selector);
  }

  querySelector(selector) {
    return this.documentElement.querySelector(selector);
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  removeEventListener(type, fn) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter((f) => f !== fn));
  }

  dispatch(type, init) {
    for (const fn of this.listeners.get(type) || []) fn({ type, ...init });
  }
}

// Builds a document that holds one flat element for every tag of `html` that has an id, a data-t or a
// data-t-placeholder attribute, with those attributes and its initial text (what the page code looks up).
function documentFromHtml(html) {
  const doc = new FakeDocument();
  const body = html.slice(html.indexOf("<body"));
  for (const m of body.matchAll(/<(\w+)([^>]*?)>(?:([^<]*)<\/\1>)?/g)) {
    const attrs = {};
    for (const a of m[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] === undefined ? "" : a[2];
    if (!("id" in attrs) && !("data-t" in attrs) && !("data-t-placeholder" in attrs)) continue;
    const el = doc.createElement(m[1]);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") el.className = v;
      else if (k === "type") el.type = v;
      else if (k === "disabled") el.disabled = true;
      else if (k === "hidden") el.hidden = true;
      else if (k.startsWith("data-")) el.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
      else el.setAttribute(k, v);
    }
    if (m[3] && !(m[1] === "label")) el._text = m[3];
    doc.body.appendChild(el);
    if (attrs.id) doc.byId.set(attrs.id, el);
  }
  return doc;
}

module.exports = { FakeElement, FakeDocument, documentFromHtml };
