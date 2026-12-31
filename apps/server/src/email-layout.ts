/**
 * The one layout every player email renders through (login codes, the club
 * sign-up confirmation, the message notice and the correspondence emails). A
 * caller supplies words and links; this module owns the look, so a new kind of
 * email is a new set of strings, never a new template.
 *
 * HTML rules, because email clients are not browsers:
 * - table layout and inline styles only; Gmail drops <style> in some clients,
 *   so the <style> block carries nothing but the dark-mode and narrow-screen
 *   refinements a client that ignores it can live without;
 * - one centred 560px column: `align="center"` plus `margin:0 auto` on the
 *   column table, and a fixed-width ghost table for Outlook on Windows, which
 *   ignores max-width;
 * - a white page around a bordered card, so a wide reading pane shows white,
 *   not a full-width tinted block;
 * - one remote image in every email, the site's own 192px app icon at 28px,
 *   beside the text wordmark; with images blocked the wordmark still names the
 *   sender, so the icon is decorative (empty alt) and the name is not read
 *   twice. Only the weekly email adds a picture, and its alt text says what it is;
 * - hex colours from the site's own tokens (apps/web/src/app-base.css; email
 *   clients handle hsl() unevenly), light by default, with a
 *   prefers-color-scheme block for Apple Mail and other clients that honour it.
 *   Clients that force their own dark mode (Gmail apps, Outlook) invert the
 *   light palette, which stays legible because nothing relies on a background
 *   image or a low-contrast tint;
 * - a link is never printed as a raw URL in the HTML part, and nothing sits
 *   under the button: the button is the link (Gmail turns a printed URL into a
 *   wrapped blue underlined block).
 *
 * The text part is the same message in plain text, with every URL written out
 * in full, so it reads the same in a client that never renders the HTML.
 */

export type EmailLang = 'en' | 'zh-Hans' | 'zh-Hant';

// `link`: where a click on the picture goes.
export type EmailImage = { url: string; alt: string; width: number; link?: string };

export type EmailSection = {
  // A picture that leads the section, above its headline (an article's own).
  hero?: EmailImage;
  headline: string;
  paragraphs: readonly string[];
  image?: EmailImage;
  button?: { label: string; url: string };
};

export type EmailLayoutInput = {
  lang?: EmailLang;
  // Inbox preview line, hidden in the body. Defaults to the first paragraph.
  preheader?: string;
  headline: string;
  paragraphs: readonly string[];
  // A one-time code, set large and monospaced (login, email change, closure).
  code?: string;
  // A short list of linked lines (the daily digest's games).
  items?: readonly { text: string; url: string }[];
  // A picture between the words and the button (the weekly email's board).
  image?: EmailImage;
  button?: { label: string; url: string };
  // More of the same under a rule each: the weekly email's other items.
  sections?: readonly EmailSection[];
  signoff?: string;
  footer: {
    // Why the recipient got this email, in one line.
    reason: string;
    // Where to turn it off. Null for mail nobody can opt out of (login codes).
    manage: { label: string; url: string } | null;
    // What turning it off does not touch, after the link.
    note?: string;
    // The sender's postal address, which bulk mail has to carry.
    address?: string;
  };
};

export type RenderedEmail = { text: string; html: string };

const WORDMARK = 'Mistboard';

// The site every link in a player email points at. One definition so a
// staging host set in MISTBOARD_HOST reaches every email at once.
export const emailPublicHost = process.env.MISTBOARD_HOST ?? 'https://mistboard.com';

// The app icon from apps/web/public (also the web manifest's 192px icon).
const LOGO_PATH = '/logo-192.png';
const LOGO_SIZE = 28;

// apps/web/src/app-base.css :root (light) and [data-effective-theme="dark"].
const LIGHT = {
  page: '#ffffff', // white, so a wide reading pane is not a tinted block
  panel: '#ffffff', // --site-panel
  text: '#4f4d4a', // --site-text
  heading: '#34322d', // --site-heading
  muted: '#7a7975', // --site-muted
  border: '#e3e2df', // a step lighter than --site-border on a white page
  soft: '#f7f6f5', // --site-panel-soft
  accent: '#1f6f5b', // --site-brand-accent
  onAccent: '#ffffff', // --site-brand-on-accent
  link: '#228169', // --site-link
};
// The button keeps the light accent in dark mode: white on the lifted dark
// accent (#40a58c) is under 3:1, white on #1f6f5b is over 6:1 on either field.
const DARK = {
  page: '#161512',
  panel: '#262521',
  text: '#bababa',
  heading: '#d1d1d1',
  muted: '#949494',
  border: '#42413d',
  soft: '#33312e',
  link: '#55c3a8',
};

// System fonts only: no web font is loaded.
const FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

// Invisible characters after the preheader, so an inbox preview stops at the
// preheader instead of running on into the wordmark and the headline.
const PREHEADER_FILL = '&#8199;&#847;'.repeat(60);

/**
 * `second` is the same message in another language, for a player whose language
 * is unknown: one email, one logo, the first message, a rule, then the second
 * with its own button, and both footers.
 */
export function renderEmail(input: EmailLayoutInput, second?: EmailLayoutInput): RenderedEmail {
  if (!second) return { text: renderText([input]), html: renderHtml([input]) };
  // A code, a picture and an address read the same in both languages, so each
  // is shown once.
  const other: EmailLayoutInput = {
    ...second,
    code: second.code === input.code ? undefined : second.code,
    image: second.image?.url === input.image?.url ? undefined : second.image,
    footer: {
      ...second.footer,
      address: second.footer.address === input.footer.address ? undefined : second.footer.address,
    },
  };
  return { text: renderText([input, other]), html: renderHtml([input, other]) };
}

function renderText(sections: readonly EmailLayoutInput[]): string {
  const footers = sections.map(({ footer }) =>
    [
      footer.reason,
      ...(footer.manage ? [`${footer.manage.label}: ${footer.manage.url}`] : []),
      ...(footer.note ? [footer.note] : []),
      ...(footer.address ? [footer.address] : []),
    ].join('\n'),
  );
  return [WORDMARK, ...sections.flatMap(textBlocks), `--\n${footers.join('\n\n')}`].join('\n\n');
}

function textBlocks(input: EmailLayoutInput): string[] {
  const blocks: string[] = [input.headline];
  if (input.code) blocks.push(input.code);
  blocks.push(...input.paragraphs);
  if (input.items?.length) {
    blocks.push(input.items.map((item) => `- ${item.text}: ${item.url}`).join('\n'));
  }
  if (input.image) blocks.push(`${input.image.alt}: ${input.image.url}`);
  if (input.button) blocks.push(`${input.button.label}: ${input.button.url}`);
  for (const section of input.sections ?? []) {
    blocks.push(section.headline, ...section.paragraphs);
    if (section.image) blocks.push(`${section.image.alt}: ${section.image.url}`);
    if (section.button) blocks.push(`${section.button.label}: ${section.button.url}`);
  }
  if (input.signoff) blocks.push(input.signoff);
  return blocks;
}

function preheaderText(input: EmailLayoutInput): string {
  return input.preheader ?? input.paragraphs[0] ?? input.headline;
}

function sectionRows(input: EmailLayoutInput, headingTag: 'h1' | 'h2'): string[] {
  const rows: string[] = [];
  rows.push(
    row(
      `<${headingTag} class="mb-heading" style="margin:0;font-family:${FONT};font-size:22px;line-height:1.3;font-weight:700;color:${LIGHT.heading}">${escapeHtml(input.headline)}</${headingTag}>`,
      '0 0 16px',
    ),
  );
  if (input.code) {
    rows.push(
      row(
        `<div class="mb-code" style="display:inline-block;padding:12px 18px;border:1px solid ${LIGHT.border};border-radius:7px;background-color:${LIGHT.soft};font-family:${MONO};font-size:28px;line-height:1.2;font-weight:700;letter-spacing:0.14em;color:${LIGHT.heading}">${escapeHtml(input.code)}</div>`,
        '4px 0 20px',
      ),
    );
  }
  for (const paragraph of input.paragraphs) rows.push(paragraphRow(paragraph));
  if (input.items?.length) {
    const items = input.items
      .map(
        (item, index) =>
          `<tr><td class="mb-item" style="padding:11px 0;${index > 0 ? `border-top:1px solid ${LIGHT.border};` : ''}font-family:${FONT};font-size:16px;line-height:1.45"><a class="mb-link" href="${escapeHtml(item.url)}" style="color:${LIGHT.link};text-decoration:none;font-weight:600">${escapeHtml(item.text)}</a></td></tr>`,
      )
      .join('');
    rows.push(
      row(
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">${items}</table>`,
        '0 0 14px',
      ),
    );
  }
  if (input.image) rows.push(imageRow(input.image));
  if (input.button) {
    rows.push(row(buttonHtml(input.button), '12px 0 0'));
  }
  for (const section of input.sections ?? []) {
    rows.push(
      `<tr><td style="padding:28px 0 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="mb-item" style="padding:0 0 26px;border-top:1px solid ${LIGHT.border};font-size:0;line-height:0">&nbsp;</td></tr></table></td></tr>`,
      ...(section.hero ? [imageRow(section.hero, '0 0 16px')] : []),
      row(
        `<h2 class="mb-heading" style="margin:0;font-family:${FONT};font-size:20px;line-height:1.3;font-weight:700;color:${LIGHT.heading}">${escapeHtml(section.headline)}</h2>`,
        '0 0 10px',
      ),
      ...section.paragraphs.map(paragraphRow),
      ...(section.image ? [imageRow(section.image)] : []),
      ...(section.button ? [row(buttonHtml(section.button), '4px 0 0')] : []),
    );
  }
  if (input.signoff) {
    rows.push(row(textHtml(input.signoff), '28px 0 0'));
  }
  return rows;
}

function textHtml(text: string): string {
  return `<p class="mb-text" style="margin:0;font-family:${FONT};font-size:16px;line-height:1.55;color:${LIGHT.text}">${escapeHtml(text)}</p>`;
}

function paragraphRow(text: string): string {
  return row(textHtml(text), '0 0 14px');
}

// width is the attribute Outlook reads; every other client fits the column.
// The alt text is styled because some clients block pictures until asked.
function imageRow(image: EmailImage, padding = '4px 0 10px'): string {
  const img = `<img src="${escapeHtml(image.url)}" width="${image.width}" alt="${escapeHtml(image.alt)}" style="display:block;width:100%;max-width:${image.width}px;height:auto;border:0;outline:none;border-radius:6px;font-family:${FONT};font-size:14px;line-height:1.5;color:${LIGHT.muted}">`;
  return row(image.link ? `<a href="${escapeHtml(image.link)}">${img}</a>` : img, padding);
}

function footerHtml(input: EmailLayoutInput): string {
  const manage = input.footer.manage
    ? `<br><a class="mb-link" href="${escapeHtml(input.footer.manage.url)}" style="color:${LIGHT.link};text-decoration:underline">${escapeHtml(input.footer.manage.label)}</a>`
    : '';
  const note = input.footer.note ? `<br>${escapeHtml(input.footer.note)}` : '';
  const address = input.footer.address
    ? `<div style="padding:10px 0 0">${escapeHtml(input.footer.address)}</div>`
    : '';
  return `${escapeHtml(input.footer.reason)}${manage}${note}${address}`;
}

function renderHtml(sections: readonly EmailLayoutInput[]): string {
  const [first, second] = sections as [EmailLayoutInput, EmailLayoutInput?];
  const lang = first.lang ?? 'en';
  const rows = [row(brandHtml(), '0 0 24px'), ...sectionRows(first, 'h1')];
  let title = first.headline;
  let footer = footerHtml(first);
  // With two languages the subject opens in the first, so the inbox preview
  // line under it carries the second.
  const preheader = preheaderText(second ?? first);
  const preheaderLang = second ? ` lang="${second.lang ?? 'en'}"` : '';
  if (second) {
    const secondLang = second.lang ?? 'en';
    title = `${first.headline} / ${second.headline}`;
    rows.push(
      row(
        `<table role="presentation" lang="${secondLang}" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="mb-item" style="padding:0 0 28px;border-top:1px solid ${LIGHT.border};font-size:0;line-height:0">&nbsp;</td></tr>
${sectionRows(second, 'h2').join('\n')}
</table>`,
        '28px 0 0',
      ),
    );
    footer += `<div lang="${secondLang}" style="padding:12px 0 0">${footerHtml(second)}</div>`;
  }

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(title)}</title>
<style>
:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (max-width: 600px) {
  .mb-card { padding: 24px 20px !important; }
  .mb-outer { padding: 16px 12px !important; }
  .mb-footer { padding: 16px 20px 0 !important; }
}
@media (prefers-color-scheme: dark) {
  .mb-page { background-color: ${DARK.page} !important; }
  .mb-card { background-color: ${DARK.panel} !important; border-color: ${DARK.border} !important; }
  .mb-heading, .mb-wordmark { color: ${DARK.heading} !important; }
  .mb-text { color: ${DARK.text} !important; }
  .mb-footer { color: ${DARK.muted} !important; }
  .mb-link { color: ${DARK.link} !important; }
  .mb-item { border-color: ${DARK.border} !important; }
  .mb-code { background-color: ${DARK.soft} !important; border-color: ${DARK.border} !important; color: ${DARK.heading} !important; }
}
</style>
</head>
<body class="mb-page" style="margin:0;padding:0;background-color:${LIGHT.page};-webkit-text-size-adjust:100%;text-size-adjust:100%">
<div${preheaderLang} style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(preheader)}${PREHEADER_FILL}</div>
<table role="presentation" class="mb-page" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${LIGHT.page}">
<tr><td class="mb-outer" align="center" style="padding:32px 16px">
<!--[if mso]><table role="presentation" align="center" width="560" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;margin:0 auto">
<tr><td class="mb-card" style="padding:32px 32px 30px;background-color:${LIGHT.panel};border:1px solid ${LIGHT.border};border-radius:8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${rows.join('\n')}
</table>
</td></tr>
<tr><td class="mb-footer" style="padding:18px 33px 0;font-family:${FONT};font-size:13px;line-height:1.55;color:${LIGHT.muted}">${footer}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>
`;
}

function row(content: string, padding: string): string {
  return `<tr><td style="padding:${padding}">${content}</td></tr>`;
}

// The icon and the wordmark, one link to the site.
function brandHtml(): string {
  const href = `${emailPublicHost}/`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:0 10px 0 0;vertical-align:middle"><a href="${href}" style="text-decoration:none"><img src="${emailPublicHost}${LOGO_PATH}" width="${LOGO_SIZE}" height="${LOGO_SIZE}" alt="" style="display:block;width:${LOGO_SIZE}px;height:${LOGO_SIZE}px;border:0;outline:none;border-radius:6px"></a></td><td style="vertical-align:middle;font-family:${FONT};font-size:18px;line-height:1;font-weight:700;letter-spacing:0.01em"><a class="mb-wordmark" href="${href}" style="color:${LIGHT.heading};text-decoration:none">${WORDMARK}</a></td></tr></table>`;
}

// A table-cell button: the cell carries the colour and, for Outlook (which
// ignores padding on <a>), the padding too, so it still shows a filled block;
// the link fills the cell so the whole button is the tap target everywhere else.
function buttonHtml(button: { label: string; url: string }): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td class="mb-button" align="center" bgcolor="${LIGHT.accent}" style="border-radius:6px;background-color:${LIGHT.accent};mso-padding-alt:14px 28px"><a href="${escapeHtml(button.url)}" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;line-height:1.2;font-weight:700;color:${LIGHT.onAccent};text-decoration:none;border-radius:6px">${escapeHtml(button.label)}</a></td></tr></table>`;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
