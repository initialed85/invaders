/* Headless harness: a stubbed DOM + canvas that loads the real web/game.js in a VM sandbox
 * and hands back its debug API (window.__INVADERS__). No browser, no dependencies.
 *
 * load(opts) builds a fresh sandbox each time, so tests can run isolated sessions without
 * sharing state (and without a real rAF loop - frame() never fires, tests drive tick()).
 */
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SRC = fs.readFileSync(path.join(here, '..', 'web', 'game.js'), 'utf8');

export function load(opts = {}) {
  // Every unknown canvas method is a no-op; anything that returns a value gets a sane stub.
  const ctxStub = new Proxy(
    {
      canvas: { width: 0, height: 0 },
      measureText: () => ({ width: 10 }),
      getImageData: () => {
        throw new Error('no pixels in the node harness (see api.ink() -> -1)');
      },
    },
    {
      get: (t, p) => (p in t ? t[p] : () => undefined),
      set: (t, p, v) => {
        t[p] = v;
        return true;
      },
    },
  );

  const mkEl = (id) => ({
    id,
    width: 0,
    height: 0,
    style: {},
    textContent: '',
    children: [],
    listeners: {},
    appendChild(c) {
      this.children.push(c);
      return c;
    },
    classList: {
      s: new Set(),
      add(c) {
        this.s.add(c);
      },
      remove(c) {
        this.s.delete(c);
      },
      contains(c) {
        return this.s.has(c);
      },
    },
    // Real listeners, recorded so a test can dispatch to a specific element (canvas drags,
    // button clicks) rather than only to window/document.
    addEventListener(type, fn) {
      (this.listeners[type] = this.listeners[type] || []).push(fn);
    },
    dispatch(type, ev) {
      (this.listeners[type] || []).forEach((f) => f(ev));
    },
    setPointerCapture() {},
    getBoundingClientRect: () => ({ width: 800, height: 600, left: 0, top: 0 }),
    focus() {},
    getContext: () => ctxStub,
  });

  const els = new Map();
  const documentStub = {
    hidden: false,
    activeElement: null,
    getElementById: (id) => {
      if (!els.has(id)) els.set(id, mkEl(id));
      return els.get(id);
    },
    createElement: () => mkEl('offscreen'),
    addEventListener() {},
    ...(opts.documentStub || {}),
  };

  const handlers = {};
  const windowStub = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type, fn) {
      (handlers[type] = handlers[type] || []).push(fn);
    },
    removeEventListener() {},
    matchMedia: opts.matchMedia,
    AudioContext: opts.AudioContext,
    webkitAudioContext: undefined,
    requestAnimationFrame: () => 0,
  };

  const store = { ...(opts.store || {}) };
  // The game gets its own console so a test can prove it did not log an error. Handing it the
  // real console would make that assertion vacuous - nothing could ever set the flag.
  const log = { errors: [], warns: [] };
  const sandboxConsole = {
    log: () => {},
    info: () => {},
    debug: () => {},
    warn: (...a) => log.warns.push(a.map(String).join(' ')),
    error: (...a) => log.errors.push(a.map(String).join(' ')),
  };
  const sandbox = {
    window: windowStub,
    document: documentStub,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => {
        store[k] = String(v);
      },
    },
    performance: { now: () => Date.now() },
    // rAF is a no-op on purpose: the test owns the clock via api.tick().
    requestAnimationFrame: () => 0,
    console: sandboxConsole,
    Math,
    Date,
    JSON,
    ...(opts.sandbox || {}),
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'game.js' });

  const api = windowStub.__INVADERS__;
  if (!api) throw new Error('game.js did not expose window.__INVADERS__');

  return {
    api,
    S: api.state,
    sandbox,
    windowStub,
    documentStub,
    handlers,
    els,
    store,
    log,
    fire: (type, ev) => (handlers[type] || []).forEach((f) => f(ev)),
    /** Dispatch an event to one element's own listeners (the canvas, a button). */
    fireEl: (id, type, ev) => els.get(id)?.dispatch(type, ev),
    P: (o) => ({ preventDefault() {}, pointerType: 'touch', clientX: 400, clientY: 300, pointerId: 1, ...o }),
    K: (key) => ({ preventDefault() {}, key }),
    panelShown: (name) => !!els.get(name)?.classList.contains('show'),
  };
}