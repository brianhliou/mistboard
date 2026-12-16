import './menu-glyph.css';

/** Generated menu glyphs (public/icons/ui/, made 2026-12-03 with the image
 *  API, never hand-drawn). Each is one filled shape on transparency, painted
 *  over currentColor through a CSS mask, so it tints with the text in both
 *  themes like the fog badge art in ui-icon.css. */
export type MenuGlyphName =
  | 'study'
  | 'explorer'
  | 'clear'
  | 'arrows'
  | 'gear'
  | 'flip'
  | 'more'
  | 'editor'
  | 'analyse'
  | 'deal'
  | 'reveal'
  | 'info'
  | 'pin'
  | 'tablebase'
  | 'gauge'
  | 'target'
  | 'practice';

export function menuGlyphMarkup(name: MenuGlyphName, size = 20): string {
  return `<span class="menu-glyph menu-glyph--${name}" style="width:${size}px;height:${size}px" aria-hidden="true"></span>`;
}

export function menuGlyphElement(name: MenuGlyphName, size = 20): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = `menu-glyph menu-glyph--${name}`;
  span.style.width = `${size}px`;
  span.style.height = `${size}px`;
  span.setAttribute('aria-hidden', 'true');
  return span;
}
