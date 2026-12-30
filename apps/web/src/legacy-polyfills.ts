// Runtime gaps on Safari before 15.4 (iPhones held on iOS 15.0-15.3), which
// the build cannot close: Vite lowers syntax, never missing built-ins. Each
// install is a no-op where the browser has the feature. main.ts and the
// workers that need them import this module first, so it runs before any
// other module body.
//
// - Array, String and TypedArray `.at()` (Safari 15.4).
// - `crypto.randomUUID()` (Safari 15.4), built on `getRandomValues`.
// - `replaceChildren()` (Chrome 86, Safari 14), used all over the client.
// - `AbortSignal.timeout()` (Safari 16), used by the /watch poll.
// - `<dialog>` (Safari 15.4): before it, a dialog is an unknown element with
//   no `showModal`, `close` or `open`. The fallback toggles the `open`
//   attribute and fires `close`, so every dialog on the site degrades to a
//   plain fixed panel instead of throwing.

function define(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, { value, writable: true, configurable: true });
}

/** The index `.at(index)` reads in a sequence of `length`, or -1 past either end. */
function relativeIndex(length: number, index: unknown): number {
  const n = Math.trunc(Number(index)) || 0;
  const k = n >= 0 ? n : length + n;
  return k < 0 || k >= length ? -1 : k;
}

function installAt(): void {
  function arrayLikeAt(this: ArrayLike<unknown>, index: number): unknown {
    const list = Object(this) as ArrayLike<unknown>;
    const k = relativeIndex(list.length >>> 0, index);
    return k < 0 ? undefined : list[k];
  }
  if (typeof Array.prototype.at !== 'function') define(Array.prototype, 'at', arrayLikeAt);
  if (typeof Int8Array !== 'undefined') {
    const typedArrayPrototype = Object.getPrototypeOf(Int8Array.prototype) as { at?: unknown };
    if (typeof typedArrayPrototype.at !== 'function') {
      define(typedArrayPrototype, 'at', arrayLikeAt);
    }
  }
  if (typeof String.prototype.at !== 'function') {
    define(String.prototype, 'at', function at(this: string, index: number): string | undefined {
      const text = String(this);
      const k = relativeIndex(text.length, index);
      return k < 0 ? undefined : text.charAt(k);
    });
  }
}

function installRandomUUID(): void {
  const cryptoObject = globalThis.crypto as Partial<Crypto> | undefined;
  if (!cryptoObject || typeof cryptoObject.getRandomValues !== 'function') return;
  if (typeof cryptoObject.randomUUID === 'function') return;
  const getRandomValues = cryptoObject.getRandomValues.bind(cryptoObject);
  define(cryptoObject, 'randomUUID', function randomUUID(): string {
    const bytes = getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  });
}

function installReplaceChildren(): void {
  if (typeof Element === 'undefined') return;
  function replaceChildren(this: ParentNode & Node, ...nodes: (Node | string)[]): void {
    while (this.lastChild) this.removeChild(this.lastChild);
    this.append(...nodes);
  }
  for (const { prototype } of [Element, Document, DocumentFragment]) {
    if (typeof (prototype as { replaceChildren?: unknown }).replaceChildren !== 'function') {
      define(prototype, 'replaceChildren', replaceChildren);
    }
  }
}

function installAbortSignalTimeout(): void {
  if (typeof AbortSignal === 'undefined' || typeof AbortController === 'undefined') return;
  if (typeof (AbortSignal as { timeout?: unknown }).timeout === 'function') return;
  define(AbortSignal, 'timeout', function timeout(ms: number): AbortSignal {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('signal timed out', 'TimeoutError')), ms);
    return controller.signal;
  });
}

const dialogReturnValues = new WeakMap<Element, string>();

/** Give `<dialog>` its methods where the browser predates the element. */
export function installDialogFallback(): void {
  if (typeof document === 'undefined') return;
  const probe = document.createElement('dialog') as Partial<HTMLDialogElement>;
  if (typeof probe.showModal === 'function' && typeof probe.close === 'function') return;
  const prototype = Object.getPrototypeOf(probe) as object;
  const isDialog = (el: Element) => el.localName === 'dialog';
  function show(this: Element): void {
    if (isDialog(this)) this.setAttribute('open', '');
  }
  define(prototype, 'show', show);
  define(prototype, 'showModal', show);
  define(prototype, 'close', function close(this: Element, returnValue?: string): void {
    if (!isDialog(this) || !this.hasAttribute('open')) return;
    this.removeAttribute('open');
    if (returnValue !== undefined) dialogReturnValues.set(this, String(returnValue));
    this.dispatchEvent(new Event('close'));
  });
  if (!('open' in probe)) {
    Object.defineProperty(prototype, 'open', {
      configurable: true,
      get(this: Element) {
        return this.hasAttribute('open');
      },
      set(this: Element, value: boolean) {
        if (value) this.setAttribute('open', '');
        else this.removeAttribute('open');
      },
    });
  }
  if (!('returnValue' in probe)) {
    Object.defineProperty(prototype, 'returnValue', {
      configurable: true,
      get(this: Element) {
        return dialogReturnValues.get(this) ?? '';
      },
      set(this: Element, value: string) {
        dialogReturnValues.set(this, String(value));
      },
    });
  }
  // The UA stylesheet that hides a closed dialog arrived with the element.
  const style = document.createElement('style');
  style.textContent =
    'dialog:not([open]){display:none}' +
    'dialog[open]{position:fixed;top:1rem;left:1rem;right:1rem;max-height:calc(100vh - 2rem);overflow:auto;z-index:2147483647}';
  (document.head ?? document.documentElement).append(style);
}

export function installLegacyPolyfills(): void {
  installAt();
  installRandomUUID();
  installReplaceChildren();
  installAbortSignalTimeout();
  installDialogFallback();
}

installLegacyPolyfills();
