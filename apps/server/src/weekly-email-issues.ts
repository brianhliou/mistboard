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
  read: WeeklyEmailItemText;
  play: WeeklyEmailItemText;
};

export type WeeklyEmailIssue = {
  id: string;
  sendAt: string;
  approved: boolean;
  links: { problem: string; read: string; play: string };
  text: Record<EmailLang, WeeklyEmailIssueText>;
};

export const WEEKLY_EMAIL_ISSUES: readonly WeeklyEmailIssue[] = [
  {
    id: '001',
    // Provisional. After 2026-12-29 16:00Z, when the article below goes live.
    sendAt: '2027-01-08T16:00:00Z',
    approved: false,
    links: {
      // PLACEHOLDER: this study chapter shows its solution. Replace it with the
      // guess-the-move version before approving the issue.
      problem: '/study/dMzqT71w/JZyeS641',
      read: '/blog/taiwan-xiangqi-championship-2026',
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
        read: {
          headline: 'How the Taiwan Championship was won',
          paragraphs: [
            'The final had five draws in a row, then a sixth game decided the title. The article goes through the moves that settled it, and you can play through all six games.',
          ],
          button: 'Read the article',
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
        read: {
          headline: '台湾象棋棋王赛冠军是怎样决出的',
          paragraphs: [
            '决赛先是连下五盘和棋，第六盘才决出冠军。文章讲解了决定胜负的着法，全部六盘棋都可以逐着回放。',
          ],
          button: '阅读文章',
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
        read: {
          headline: '台灣象棋棋王賽冠軍是怎樣決出的',
          paragraphs: [
            '決賽先是連下五盤和棋，第六盤才決出冠軍。文章講解了決定勝負的著法，全部六盤棋都可以逐著回放。',
          ],
          button: '閱讀文章',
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
