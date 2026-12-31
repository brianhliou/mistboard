// The small pages an email's stop link opens. They work with no session and no
// script, and carry nothing about the account: only fixed copy and a signed
// token this server made.
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type EmailLang, escapeHtml } from './email-layout.js';
import { playerEmailLanguage } from './player-email.js';

export type LanguageHints = { locale: string | null; lastUsedLocale: string | null };

export type EmailPreferencePage = {
  title: string;
  body: string;
  // A POST back to this server. Nothing changes until it is pressed.
  action?: { label: string; path: string; token: string };
  secondary?: { label: string; href: string };
};

// The site's own tokens (apps/web/src/app-base.css), light and dark.
const STYLE = `
:root { --bg: #eeeae3; --panel: #ffffff; --text: #4f4d4a; --heading: #34322d; --border: #d8d7d4; --accent: #1f6f5b; --link: #228169; color-scheme: light dark; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #161512; --panel: #262521; --text: #bababa; --heading: #d1d1d1; --border: #42413d; --link: #55c3a8; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.55 "Noto Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "PingFang TC", "Microsoft YaHei", sans-serif; }
main { max-width: 520px; margin: 64px auto; padding: 28px 32px 32px; background: var(--panel); border: 1px solid var(--border); border-radius: 8px; }
.brand { display: inline-flex; align-items: center; gap: 10px; margin: 0 0 24px; color: var(--heading); font-size: 18px; font-weight: 700; line-height: 1; text-decoration: none; }
.brand img { display: block; border-radius: 6px; }
h1 { margin: 0 0 12px; font-size: 24px; line-height: 1.3; color: var(--heading); }
p { margin: 0; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 20px; margin: 24px 0 0; }
form { margin: 0; }
button { min-height: 44px; padding: 10px 22px; border: 0; border-radius: 6px; background: var(--accent); color: #ffffff; font: inherit; font-weight: 700; cursor: pointer; }
button:hover { filter: brightness(1.08); }
button:focus-visible, a:focus-visible { outline: 3px solid var(--link); outline-offset: 2px; }
.secondary { display: inline-flex; align-items: center; min-height: 44px; color: var(--link); }
@media (max-width: 600px) {
  main { margin: 16px; padding: 24px 20px 28px; }
  .actions { align-items: stretch; flex-direction: column; }
  button { width: 100%; }
  .secondary { justify-content: center; }
}
`;
const STYLE_HASH = createHash('sha256').update(STYLE).digest('base64');

/**
 * The account's language, as its emails use it. With none stored, or a link we
 * cannot tie to an account, the browser's own first language decides.
 */
export function emailPageLanguage(
  account: LanguageHints | null,
  request: Pick<IncomingMessage, 'headers'>,
): EmailLang {
  const stored = account ? playerEmailLanguage(account) : 'bilingual';
  if (stored !== 'bilingual') return stored;
  const header = request.headers['accept-language'];
  const first = (typeof header === 'string' ? header : '').split(',')[0]!.trim().toLowerCase();
  if (!/^zh\b/.test(first)) return 'en';
  return /^zh-(hant|tw|hk|mo)\b/.test(first) ? 'zh-Hant' : 'zh-Hans';
}

/** Never let a failed language read stand between a player and the stop button. */
export async function languageHintsOrNull(
  lookup: (userId: string) => Promise<LanguageHints | null>,
  userId: string,
): Promise<LanguageHints | null> {
  try {
    return await lookup(userId);
  } catch {
    return null;
  }
}

/** A page of ours in this language: '/' or '/zh-hans'. */
export function localizedHome(lang: EmailLang): string {
  return lang === 'en' ? '/' : `/${lang.toLowerCase()}`;
}

export function writeEmailPreferencePage(
  response: ServerResponse,
  status: number,
  lang: EmailLang,
  page: EmailPreferencePage,
): void {
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-robots-tag': 'noindex',
    'x-content-type-options': 'nosniff',
    'content-security-policy': `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  });
  const { action, secondary } = page;
  const button = action
    ? `<form method="post" action="${escapeHtml(action.path)}?t=${encodeURIComponent(action.token)}"><button type="submit">${escapeHtml(action.label)}</button></form>`
    : '';
  const link = secondary
    ? `<a class="secondary" href="${escapeHtml(secondary.href)}">${escapeHtml(secondary.label)}</a>`
    : '';
  response.end(`<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)} | Mistboard</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<a class="brand" href="${localizedHome(lang)}"><img src="/logo-192.png" width="28" height="28" alt="">Mistboard</a>
<h1>${escapeHtml(page.title)}</h1>
<p>${escapeHtml(page.body)}</p>
${button || link ? `<div class="actions">${button}${link}</div>` : ''}
</main>
</body>
</html>
`);
}
