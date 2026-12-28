/**
 * The weekly email's issues, one record each, newest last.
 *
 * To add one: copy the last record, give it the next id, write the English,
 * translate it, and leave `approved` false. An issue goes out only when it is
 * approved, its `sendAt` has passed, and no more than 48 hours have gone by
 * since (weekly-email.ts), so an issue approved late is skipped, never sent
 * late. `id` is what stops a second copy reaching a player: never reuse or
 * change one that has gone out.
 *
 * `trials` are rehearsals: the same email through the same path at those times,
 * to one account (WEEKLY_EMAIL_TRIAL_HANDLE), marked as a test in the subject.
 *
 * Links are site paths. The renderer adds the host, the language prefix and the
 * campaign tags. Pictures live in apps/web/public/weekly-email/.
 */
import type { EmailLang } from './email-layout.js';

export type WeeklyEmailItemText = {
  headline: string;
  paragraphs: readonly string[];
  button: string;
};

export type WeeklyEmailIssueText = {
  subject: string;
  problem: WeeklyEmailItemText & { board: { path: string; alt: string } };
  play: WeeklyEmailItemText;
};

export type WeeklyEmailIssue = {
  id: string;
  sendAt: string;
  approved: boolean;
  /** Test sends of this issue, to Brian's own account only. No approval needed. */
  trials: readonly string[];
  /** The article's slug. Its picture, title and summary come from the article. */
  article: string;
  /** Its problem: the English name of a chapter in the Weekly problems study.
   *  The link is looked up at the send, and nothing goes out without it. */
  problem: string;
  links: { play: string };
  text: Record<EmailLang, WeeklyEmailIssueText>;
};

export const WEEKLY_EMAIL_ISSUES: readonly WeeklyEmailIssue[] = [
  {
    id: '001',
    // Provisional: after the trials, and only on its own approval.
    sendAt: '2027-01-15T16:00:00Z',
    approved: false,
    trials: ['2027-01-01T01:00:00Z', '2027-01-04T01:00:00Z', '2027-01-07T01:00:00Z'],
    article: 'taiwan-xiangqi-championship-2026',
    problem: 'Eyes on the Flooding Current',
    links: {
      play: '/correspondence?play=host',
    },
    text: {
      en: {
        subject: 'A mate in 3 from 1570',
        problem: {
          headline: 'A mate in 3 from 1570',
          paragraphs: [
            'Red to move. This one is called Eyes on the Flooding Current, and it comes from the Elegant Pastime Manual, a Chinese book of xiangqi problems printed in 1570. Only one first move works.',
          ],
          board: {
            path: '/weekly-email/001-board.png',
            alt: 'The problem on a xiangqi board, Red to move',
          },
          button: 'Solve it',
        },
        play: {
          headline: 'Play me',
          paragraphs: [
            "I'll play you at any of 14 games, with three days for each move. You go first whenever you like, and I answer when I'm next on.",
          ],
          button: 'Pick a game',
        },
      },
      'zh-Hans': {
        subject: '1570 年古谱中的三步杀',
        problem: {
          headline: '1570 年古谱中的三步杀',
          paragraphs: [
            '红方先走。这一局名为“目视横流”，出自 1570 年刊印的象棋排局集《适情雅趣》。首着只有一种走法能成杀。',
          ],
          board: { path: '/weekly-email/001-board-zh.png', alt: '本局棋图，红方先走' },
          button: '去解题',
        },
        play: {
          headline: '和我下一盘',
          paragraphs: [
            '14 种棋任你挑，每步三天，我都奉陪。想先走就由你先走，我下次上线时就会回应。',
          ],
          button: '选一种棋',
        },
      },
      'zh-Hant': {
        subject: '1570 年古譜中的三步殺',
        problem: {
          headline: '1570 年古譜中的三步殺',
          paragraphs: [
            '紅方先走。這一局名為「目視橫流」，出自 1570 年刊印的象棋排局集《適情雅趣》。首著只有一種走法能成殺。',
          ],
          board: { path: '/weekly-email/001-board-zh.png', alt: '本局棋圖，紅方先走' },
          button: '去解題',
        },
        play: {
          headline: '和我下一盤',
          paragraphs: [
            '14 種棋任你挑，每步三天，我都奉陪。想先走就由你先走，我下次上線時就會回應。',
          ],
          button: '選一種棋',
        },
      },
    },
  },
];
