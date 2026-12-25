import type { Locale } from '../i18n/locale.js';

// The words of one play page. Each game's file (copy/<slug>.ts) is written for
// that game: a page that only swaps the game's name into shared sentences is
// what search engines call a doorway, and tells a visitor nothing.

export type PlayCopySection = {
  heading: string;
  /** Paragraphs, in order. */
  body?: readonly string[];
  /** A list under the paragraphs. */
  list?: readonly string[];
};

export type PlayCopy = {
  /** The browser title: the game's plain name first, as people search it. */
  title: string;
  /** The search result's description. */
  description: string;
  h1: string;
  /** One line under the heading. */
  tagline: string;
  /** The first section explains how to play; the panel links to it. */
  sections: readonly PlayCopySection[];
  faq: readonly { q: string; a: string }[];
};

export type PlayPageCopy = Readonly<Record<Locale, PlayCopy>>;
