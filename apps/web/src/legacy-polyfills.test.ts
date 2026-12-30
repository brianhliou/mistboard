import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDialogFallback, installLegacyPolyfills } from './legacy-polyfills.js';

// Safari before 15.4 lacks each of these; delete the native one, install, and
// check the fallback behaves like the built-in.
const typedArrayPrototype = Object.getPrototypeOf(Int8Array.prototype) as object;
const removed: Array<[object, string, PropertyDescriptor]> = [];

/** Delete `name` wherever `target` inherits it from, so `target[name]` is gone. */
function remove(target: object, name: string): void {
  let owner: object | null = target;
  while (owner && !Object.hasOwn(owner, name)) owner = Object.getPrototypeOf(owner);
  const descriptor = owner && Object.getOwnPropertyDescriptor(owner, name);
  if (!owner || !descriptor) throw new Error(`no native ${name} to remove`);
  removed.push([owner, name, descriptor]);
  delete (owner as Record<string, unknown>)[name];
}

afterEach(() => {
  for (const [target, name, descriptor] of removed.splice(0).reverse()) {
    Object.defineProperty(target, name, descriptor);
  }
  vi.unstubAllGlobals();
});

describe('legacy polyfills', () => {
  it('adds .at() to arrays, strings and typed arrays', () => {
    remove(Array.prototype, 'at');
    remove(String.prototype, 'at');
    remove(typedArrayPrototype, 'at');
    expect((Array.prototype as { at?: unknown }).at).toBeUndefined();
    installLegacyPolyfills();

    const list = ['a', 'b', 'c'];
    expect([list.at(0), list.at(-1), list.at(-3), list.at(3), list.at(-4)]).toEqual([
      'a',
      'c',
      'a',
      undefined,
      undefined,
    ]);
    expect(list.at(1.7)).toBe('b');
    expect(list.at(Number.NaN)).toBe('a');
    expect(Object.keys(list)).toEqual(['0', '1', '2']);
    for (const key in list) expect(key).not.toBe('at');
    expect('xiangqi'.at(-1)).toBe('i');
    expect(''.at(0)).toBeUndefined();
    expect(new Uint8Array([5, 6, 7]).at(-2)).toBe(6);
  });

  it('builds crypto.randomUUID on getRandomValues', () => {
    const native = globalThis.crypto;
    const getRandomValues = vi.fn((array: Uint8Array<ArrayBuffer>) =>
      native.getRandomValues(array),
    );
    vi.stubGlobal('crypto', { getRandomValues });
    expect((globalThis.crypto as Partial<Crypto>).randomUUID).toBeUndefined();
    installLegacyPolyfills();

    const ids = new Set(Array.from({ length: 50 }, () => globalThis.crypto.randomUUID()));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    expect(getRandomValues).toHaveBeenCalled();
  });

  it('adds replaceChildren to elements and fragments', () => {
    const host = document.createElement('div');
    remove(host, 'replaceChildren');
    remove(DocumentFragment.prototype, 'replaceChildren');
    expect((host as { replaceChildren?: unknown }).replaceChildren).toBeUndefined();
    installLegacyPolyfills();

    host.innerHTML = '<p>old</p><i>kept</i>';
    const kept = host.lastElementChild as Element;
    host.replaceChildren('text', kept);
    expect(host.innerHTML).toBe('text<i>kept</i>');
    host.replaceChildren();
    expect(host.childNodes.length).toBe(0);
    const fragment = document.createDocumentFragment();
    fragment.replaceChildren(kept);
    expect(fragment.firstChild).toBe(kept);
  });

  it('adds AbortSignal.timeout', async () => {
    remove(AbortSignal, 'timeout');
    installLegacyPolyfills();
    const signal = AbortSignal.timeout(5);
    expect(signal.aborted).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(signal.aborted).toBe(true);
  });

  it('lets a dialog open and close where the element has no methods', () => {
    for (const name of ['show', 'showModal', 'close', 'open', 'returnValue']) {
      remove(HTMLDialogElement.prototype, name);
    }
    const dialog = document.createElement('dialog');
    expect(() => dialog.close()).toThrow(TypeError);
    installDialogFallback();

    const closes = vi.fn();
    dialog.addEventListener('close', closes);
    expect(dialog.open).toBe(false);
    dialog.close();
    expect(closes).not.toHaveBeenCalled();
    dialog.showModal();
    expect(dialog.open).toBe(true);
    expect(dialog.hasAttribute('open')).toBe(true);
    dialog.close('confirm');
    expect(dialog.open).toBe(false);
    expect(dialog.returnValue).toBe('confirm');
    expect(closes).toHaveBeenCalledTimes(1);
    dialog.close();
    expect(closes).toHaveBeenCalledTimes(1);
  });
});
