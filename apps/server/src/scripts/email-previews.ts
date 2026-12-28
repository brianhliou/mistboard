// Renders every player email (correspondence start, deadline warning, daily
// digest, challenge, joiner start, Play the host start and receipt, game over,
// the unread-message notice, every issue of the weekly email, the club sign-up
// confirmation, the title decision and the account codes) with sample data to
// HTML and text files, plus an index.html linking them, for looking at the
// templates in a browser.
//
//   npm run email:preview [-- <out-dir>]   (default: a folder in the OS temp dir)
//
// Sends nothing; only the builders run.

import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { accountCodeEmail } from '../account-session.js';
import { clubConfirmEmail, clubConfirmUrl } from '../club-signup.js';
import { escapeHtml } from '../email-layout.js';
import {
  correspondenceChallengeEmail,
  correspondenceDeadlineEmail,
  correspondenceDigestEmail,
  correspondenceGameOverEmail,
  correspondenceHostReceiptEmail,
  correspondenceHostStartEmail,
  correspondenceJoinedStartEmail,
  correspondenceStartEmail,
  inboxNoticeEmail,
  type PlayerEmail,
  type PlayerEmailLanguage,
} from '../player-email.js';
import { titleDecisionMessage } from '../title-request-email.js';
import { weeklyEmail } from '../weekly-email.js';
import { WEEKLY_EMAIL_ISSUES } from '../weekly-email-issues.js';

const outDir = resolve(process.argv[2] ?? resolve(tmpdir(), 'mistboard-email-preview'));
mkdirSync(outDir, { recursive: true });

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const now = new Date();

const samples: Array<{ name: string; email: PlayerEmail }> = [];
// 'bilingual' is what a player gets when no language is known for them.
for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'bilingual'] as PlayerEmailLanguage[]) {
  const tag = locale.toLowerCase();
  for (const issue of WEEKLY_EMAIL_ISSUES) {
    samples.push({
      name: `${tag}-weekly-${issue.id}`,
      email: weeklyEmail(
        issue,
        {
          unsubscribeUrl: 'https://mistboard.com/api/weekly-email/unsubscribe?t=sample',
          postalAddress: '[postal address]',
          problemPath: '/study/sample/problem',
        },
        locale,
      ),
    });
  }
  samples.push(
    {
      name: `${tag}-start-your-move`,
      email: correspondenceStartEmail(
        {
          roomId: 'bq_8f3k2m',
          gameSpecId: 'banqi',
          opponentName: 'rebirthfox333',
          creatorOnMove: true,
          daysPerMove: 1,
        },
        locale,
      ),
    },
    {
      name: `${tag}-start-their-move`,
      email: correspondenceStartEmail(
        {
          roomId: 'jq_4n7p1x',
          gameSpecId: 'jieqi',
          opponentName: 'countallloss',
          creatorOnMove: false,
          daysPerMove: 3,
        },
        locale,
      ),
    },
    {
      name: `${tag}-deadline`,
      email: correspondenceDeadlineEmail(
        {
          roomId: 'dxq_2c9v6b',
          gameSpecId: 'dark-xiangqi',
          opponentName: 'mistwalker',
          allowanceMs: DAY_MS,
          remainingMs: 8 * HOUR_MS,
        },
        locale,
      ),
    },
    {
      name: `${tag}-digest-one`,
      email: correspondenceDigestEmail(
        [
          {
            roomId: 'xq_7h1d3s',
            gameSpecId: 'xiangqi',
            opponentName: 'redcannon',
            dueAt: new Date(now.getTime() + 2 * DAY_MS),
          },
        ],
        now,
        locale,
      ),
    },
    {
      name: `${tag}-digest-three`,
      email: correspondenceDigestEmail(
        [
          {
            roomId: 'jq_4n7p1x',
            gameSpecId: 'jieqi',
            opponentName: 'countallloss',
            dueAt: new Date(now.getTime() + 20 * HOUR_MS),
          },
          {
            roomId: 'dk_5r8t2q',
            gameSpecId: 'duck-xiangqi',
            opponentName: 'quackmate',
            dueAt: new Date(now.getTime() + 2 * DAY_MS),
          },
          {
            roomId: 'jf_9w3e4r',
            gameSpecId: 'jungle-flip',
            opponentName: null,
            dueAt: new Date(now.getTime() + 6 * DAY_MS),
          },
        ],
        now,
        locale,
      ),
    },
    {
      name: `${tag}-challenge`,
      email: correspondenceChallengeEmail(
        {
          seekId: 'cs_6k2m9p',
          gameSpecId: 'xiangqi',
          challengerName: 'alice',
          challengerHandle: 'alice',
          daysPerMove: 3,
          rated: true,
          openDays: 7,
        },
        locale,
      ),
    },
    {
      name: `${tag}-joined-start`,
      email: correspondenceJoinedStartEmail(
        {
          roomId: 'xq_7h1d3s',
          gameSpecId: 'xiangqi',
          opponentName: 'alice',
          recipientOnMove: true,
          daysPerMove: 3,
        },
        locale,
      ),
    },
    {
      name: `${tag}-host-start`,
      email: correspondenceHostStartEmail(
        {
          roomId: 'xq_7h1d3s',
          gameSpecId: 'xiangqi',
          playerName: 'bob',
          playerHandle: 'bob',
          hostOnMove: false,
          daysPerMove: 3,
        },
        locale,
      ),
    },
    {
      name: `${tag}-host-receipt`,
      email: correspondenceHostReceiptEmail(
        {
          roomId: 'xq_7h1d3s',
          gameSpecId: 'xiangqi',
          hostName: 'alice',
          playerOnMove: true,
          daysPerMove: 3,
          turnDigest: true,
        },
        locale,
      ),
    },
    {
      name: `${tag}-game-over-won`,
      email: correspondenceGameOverEmail(
        {
          roomId: 'xq_7h1d3s',
          gameSpecId: 'xiangqi',
          opponentName: 'alice',
          outcome: 'won',
          termination: 'checkmate',
          reviewPath: '/xiangqi/game/xq_7h1d3s',
        },
        locale,
      ),
    },
    {
      name: `${tag}-game-over-cancelled`,
      email: correspondenceGameOverEmail(
        {
          roomId: 'xq_7h1d3s',
          gameSpecId: 'xiangqi',
          opponentName: 'alice',
          outcome: 'cancelled',
          termination: null,
          reviewPath: null,
        },
        locale,
      ),
    },
    {
      name: `${tag}-inbox-notice`,
      email: inboxNoticeEmail(
        {
          senderHandle: 'alice',
          senderName: 'Alice',
          unsubscribeUrl: 'https://mistboard.com/api/inbox/email/unsubscribe?t=preview-token',
        },
        locale,
      ),
    },
    ...(['approved', 'rejected'] as const).map((decision) => ({
      name: `${tag}-title-${decision}`,
      email: titleDecisionPreview(decision, locale),
    })),
    ...(['email-change', 'account-closure'] as const).map((purpose) => ({
      name: `${tag}-code-${purpose}`,
      email: accountCodeEmail('48203915', purpose, locale),
    })),
  );
  // These two always follow the page that asked, so they have no shared version.
  if (locale === 'bilingual') continue;
  samples.push(
    {
      name: `${tag}-club-confirm`,
      email: clubConfirmEmail(
        locale,
        clubConfirmUrl('https://mistboard.com', 'preview.token-signature', locale),
      ),
    },
    { name: `${tag}-code-login`, email: accountCodeEmail('48203915', 'login', locale) },
  );
}

function titleDecisionPreview(
  decision: 'approved' | 'rejected',
  language: PlayerEmailLanguage,
): PlayerEmail {
  const { subject, text, html } = titleDecisionMessage(
    { requestId: 'preview', userId: 'preview', title: 'xgm', decision },
    {
      email: 'alice@example.com',
      handle: 'alice',
      locale: language === 'bilingual' ? null : language,
      lastUsedLocale: null,
    },
    { from: 'preview@example.com' },
  );
  return { subject, text, html: html ?? '' };
}

const rows: string[] = [];
for (const { name, email } of samples) {
  writeFileSync(resolve(outDir, `${name}.html`), email.html);
  writeFileSync(resolve(outDir, `${name}.txt`), `Subject: ${email.subject}\n\n${email.text}\n`);
  rows.push(
    `<tr><td><a href="${name}.html">${name}</a> · <a href="${name}.txt">text</a></td><td>${escapeHtml(email.subject)}</td></tr>`,
  );
}
writeFileSync(
  resolve(outDir, 'index.html'),
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Email previews</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:24px;color:#34322d}td{padding:6px 14px 6px 0;vertical-align:top}a{color:#228169}</style>
</head><body><h1>Mistboard player emails</h1><table>${rows.join('\n')}</table></body></html>\n`,
);
console.log(`wrote ${samples.length} previews: ${resolve(outDir, 'index.html')}`);
