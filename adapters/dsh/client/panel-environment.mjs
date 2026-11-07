/** A DOM and lifecycle boundary for one copy of the original panel. No host globals are changed. */
export function createPanelEnvironment(host, bridge) {
  const nativeDocument = host.ownerDocument, nativeWindow = nativeDocument.defaultView;
  const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
  const head = nativeDocument.createElement('div'), body = nativeDocument.createElement('div');
  const app = nativeDocument.createElement('div'); app.id = 'app';
  body.className = 'wiki-document'; body.append(app); shadow.replaceChildren(head, body);
  const lifetime = new AbortController(), events = new nativeWindow.EventTarget();
  const timers = new Set(), frames = new Set(), urls = new Set(), readers = new Set(), handlers = new Set();
  let closed = false, visible = true;
  const query = selector => shadow.querySelector(selector);
  const onDocument = (type, listener, options) => listen(shadow, type, listener, options);
  const document = {
    body, head, documentElement: body,
    defaultView: nativeWindow,
    outsideEvents: { addEventListener: (type, listener, options) => listen(nativeDocument, type, listener, options), removeEventListener },
    createElement: nativeDocument.createElement.bind(nativeDocument),
    createElementNS: nativeDocument.createElementNS.bind(nativeDocument),
    createTextNode: nativeDocument.createTextNode.bind(nativeDocument),
    createDocumentFragment: nativeDocument.createDocumentFragment.bind(nativeDocument),
    querySelector: query, querySelectorAll: selector => shadow.querySelectorAll(selector),
    get activeElement() { return shadow.activeElement; },
    hasFocus: () => visible && nativeDocument.hasFocus() && Boolean(shadow.activeElement),
    viewportOrigin: () => body.getBoundingClientRect(),
    addEventListener: onDocument,
    removeEventListener,
  };
  function listen(target, type, listener, options, windowEvent = false) {
    const callback = event => {
      if (closed || (!visible && !['pagehide', 'beforeunload', 'pointerup', 'pointercancel', 'blur'].includes(type))) return;
      if (typeof listener === 'function') listener.call(windowEvent ? window : document, event);
      else listener.handleEvent(event);
    };
    const normalized = typeof options === 'boolean' ? { capture: options } : options || {};
    const signal = normalized.signal ? AbortSignal.any([normalized.signal, lifetime.signal]) : lifetime.signal;
    target.addEventListener(type, callback, { ...normalized, signal });
    handlers.add({ type, listener, callback, target, capture: Boolean(normalized.capture) });
  }
  function addEventListener(type, listener, options) {
    const local = ['dragenter', 'dragover', 'dragleave', 'drop'].includes(type);
    const targets = type === 'focus' ? [nativeWindow, events] : type === 'pagehide' ? [events] : [local ? shadow : nativeWindow];
    for (const target of targets) listen(target, type, listener, options, true);
  }
  function removeEventListener(type, listener, options) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    for (const record of handlers) if (record.type === type && record.listener === listener && record.capture === capture) {
      record.target.removeEventListener(type, record.callback, capture); handlers.delete(record);
    }
  }
  const window = {
    pluginBridge: bridge, addEventListener, removeEventListener,
    get innerWidth() { return host.clientWidth; },
    get innerHeight() { return host.clientHeight; },
    confirm: nativeWindow.confirm.bind(nativeWindow),
  };
  const setTimeout = (callback, delay, ...args) => {
    if (closed) return 0;
    const id = nativeWindow.setTimeout(() => { timers.delete(id); if (!closed) callback(...args); }, delay);
    timers.add(id); return id;
  };
  const clearTimeout = id => { timers.delete(id); nativeWindow.clearTimeout(id); };
  const requestAnimationFrame = callback => {
    if (closed) return 0;
    const id = nativeWindow.requestAnimationFrame(time => { frames.delete(id); if (!closed) callback(time); });
    frames.add(id); return id;
  };
  const cancelAnimationFrame = id => { frames.delete(id); nativeWindow.cancelAnimationFrame(id); };
  class PanelURL extends nativeWindow.URL {
    static createObjectURL(value) { const url = nativeWindow.URL.createObjectURL(value); urls.add(url); return url; }
    static revokeObjectURL(url) { urls.delete(url); nativeWindow.URL.revokeObjectURL(url); }
  }
  class PanelFileReader extends nativeWindow.FileReader {
    constructor() {
      super(); readers.add(this);
      this.addEventListener('loadend', () => readers.delete(this), { once: true });
    }
  }
  return {
    document, window, setTimeout, clearTimeout, requestAnimationFrame, cancelAnimationFrame,
    URL: PanelURL, FileReader: PanelFileReader, matchMedia: nativeWindow.matchMedia.bind(nativeWindow),
    addStyle(text) { const style = nativeDocument.createElement('style'); style.textContent = text; head.append(style); },
    setVisible(value) { const changed = value && !visible; visible = value; if (changed) events.dispatchEvent(new nativeWindow.Event('focus')); },
    dispose() {
      if (closed) return;
      events.dispatchEvent(new nativeWindow.Event('pagehide')); closed = true; lifetime.abort();
      for (const record of handlers) record.target.removeEventListener(record.type, record.callback, record.capture);
      handlers.clear();
      for (const id of timers) nativeWindow.clearTimeout(id);
      for (const id of frames) nativeWindow.cancelAnimationFrame(id);
      for (const url of urls) nativeWindow.URL.revokeObjectURL(url);
      for (const reader of readers) if (reader.readyState === 1) reader.abort();
      timers.clear(); frames.clear(); urls.clear(); readers.clear();
      shadow.replaceChildren();
    },
  };
}
