import {
  BANQI_CANNON_AS_TARGET,
  BANQI_CANNON_FRIENDLY_SCREEN,
  BANQI_CANNON_NO_SCREEN,
  BANQI_CANNON_SCREEN,
  BANQI_CANNON_SCREEN_AFTER,
  BANQI_FIRST_FLIP,
  BANQI_GENERAL_CANNOT_TAKE_SOLDIER,
  BANQI_RANK_CAPTURE,
  BANQI_RANK_LADDER,
  BANQI_SETUP,
  BANQI_SOLDIER_CANNOT_TAKE_CANNON,
  BANQI_SOLDIER_TAKES_GENERAL,
  BANQI_STEP,
} from '../../banqi-rules-diagrams.js';
import { BANQI_CHASE_RULE_STEPS } from '../banqi-chase-diagrams.js';
import { BANQI_RULES_THUMBNAIL, playClosing } from '../diagrams.js';
import type { Article, ArticleBlock } from '../types.js';

// Re-cut 2026-09-21 on Brian's read of the page: the custom diagrams go, and
// every rule is shown on the real board renderer with the board's own move
// hints (banqi-rules-diagrams.ts, each one checked against the kernel); the
// ladder is the jungle page's row; the prose is shorter; the FAQ keeps only the
// questions people actually search. The sample game moves to the companion
// study once the engine games are in.
//
// Question-led pass, 2026-10-29: the zh-Hant page takes ~30% of the site's
// Google impressions (Taiwan searches: 暗棋規則, 暗棋怎麼玩, 暗棋規則吃法,
// 暗棋規則連吃, 暗棋大小, 象棋規則半盤, 暗棋馬可以斜吃嗎), so each section was
// headed by the question a player types. When the zh-Hant page is redone from
// this English, its headings should still read as those searches do:
// 暗棋怎麼玩？, 半盤象棋怎麼擺？, 輪到你可以做什麼？, 暗棋大小順序：誰吃誰？,
// 暗棋的炮可以吃什麼？, 暗棋可以連吃嗎？, 暗棋怎樣算贏？什麼時候和棋？. The
// zh-Hant body uses the generic piece names Taiwan players search with
// (將 士 象 車 馬 炮 兵), not one colour's set.
//
// Organizational pass, 2026-10-30: each fact stated once, in the section whose
// question it answers.
//
// Reference pass, 2026-11-28 (the xiangqi and jieqi pages' shape): each section
// is its diagrams first, then the rules as bold-led full sentences, a list only
// for three or more parallel rules. English headings are short labels; captions
// only name the position or say what a mark means. The cannon capture is a
// before-and-after pair played by the kernel (banqiAfterMoveDiagram).
export const banqiArticle: Article = {
  slug: 'banqi',
  gameSpecId: 'banqi',
  boardFamily: 'xiangqi',
  kind: 'rules',
  playableOnMistboard: true,
  title: 'Banqi Rules (Chinese Dark Chess)',
  tagline: 'Face-down xiangqi on half the board; capture by rank.',
  summary:
    'Banqi, also called Chinese dark chess or blind chess, is played face-down on half a xiangqi board. Pieces capture by rank, except that the soldier takes the general and the cannon jumps a screen to take anything.',
  showSummaryOnPage: false,
  status: 'published',
  publishedAt: '2026-06-15',
  updatedAt: '2026-11-28',
  updateNote:
    'The rules are shorter, set out as lists beside the diagrams, with a new pair of boards showing a cannon capture before and after.',
  audience:
    'Experienced banqi players and newcomers who want the rank ladder, screen-jumping cannon, and Mistboard rules explained on one page.',
  thumbnail: { kind: 'svg', svg: BANQI_RULES_THUMBNAIL },
  tldr: [
    'All thirty-two xiangqi pieces start face-down on half a xiangqi board. On your turn you flip one tile or move one revealed piece one square.',
    'A piece captures an enemy of equal or lower rank, general down to soldier, except that the soldier takes the general and the general cannot take a soldier.',
    'The cannon captures by jumping exactly one piece, and then rank does not matter.',
    'One capture per turn, no chain captures. You win when your opponent cannot move.',
  ],
  intro: [
    {
      kind: 'paragraph',
      text: 'Banqi, also called Chinese dark chess or blind chess, is played with the thirty-two [xiangqi](/rules/xiangqi) pieces face-down on half a xiangqi board. It is a separate game from xiangqi, with its own rules, given here exactly as Mistboard plays them.',
    },
  ],
  sections: [
    {
      heading: 'The board and setup',
      blocks: [
        {
          kind: 'svg-row',
          items: [
            { svg: BANQI_SETUP, caption: 'Before the first flip.' },
            {
              svg: BANQI_FIRST_FLIP,
              caption: 'After the first flip. The tint marks the tile just turned over.',
            },
          ],
        },
        {
          kind: 'list',
          items: [
            '**The board is half a xiangqi board**, 4 squares by 8, and the thirty-two pieces fill every square.',
            '**Every piece starts face-down and shuffled**, so neither player knows which piece is where.',
            '**The first flip decides the colors.** The player who makes it plays the color it turns up, and the opponent plays the other.',
          ],
        },
      ],
    },
    {
      heading: 'Your turn',
      blocks: [
        {
          kind: 'raw-svg',
          svg: BANQI_STEP,
          caption: 'Dots mark the squares the selected horse can move to.',
        },
        {
          kind: 'list',
          items: [
            '**You flip one face-down tile, or move one of your face-up pieces.** A flip shows the piece to both players, whatever its color, and ends your turn.',
            '**Every piece moves one square up, down, left or right.** The horse and the chariot move this way too, and no piece moves diagonally.',
            '**A piece captures by moving onto an enemy piece** of equal or lower rank. The cannon is the one piece that captures differently, by jumping.',
            '**A face-down tile blocks the way.** No piece can move onto it or capture it, so this horse cannot step up.',
          ],
        },
      ],
    },
    {
      heading: 'Who captures whom',
      blocks: [
        {
          kind: 'raw-svg',
          svg: BANQI_RANK_LADDER,
          caption: 'Strongest on the left.',
        },
        {
          kind: 'paragraph',
          text: '**A piece captures an enemy of equal or lower rank.** From strongest to weakest the order is general, advisor, elephant, chariot, horse, cannon, soldier.',
        },
        {
          kind: 'raw-svg',
          svg: BANQI_RANK_CAPTURE,
          caption: 'Rings mark the pieces the selected horse can capture.',
        },
        {
          kind: 'paragraph',
          text: '**Equal ranks capture each other.** This horse can take the black horse or the soldier, but not the chariot above it.',
        },
        { kind: 'sub-heading', text: 'The soldier and the general' },
        {
          kind: 'svg-row',
          items: [
            { svg: BANQI_SOLDIER_TAKES_GENERAL, caption: 'The red soldier is selected.' },
            { svg: BANQI_GENERAL_CANNOT_TAKE_SOLDIER, caption: 'The black general is selected.' },
          ],
        },
        {
          kind: 'paragraph',
          text: '**The soldier, the weakest piece, captures the general**, and the general cannot capture a soldier. The general can still take the advisor on its other side.',
        },
        { kind: 'sub-heading', text: 'The cannon as a target' },
        {
          kind: 'svg-row',
          items: [
            { svg: BANQI_CANNON_AS_TARGET, caption: 'The black horse is selected.' },
            { svg: BANQI_SOLDIER_CANNOT_TAKE_CANNON, caption: 'The black soldier is selected.' },
          ],
        },
        {
          kind: 'paragraph',
          text: '**A cannon is captured by rank like any other piece.** The horse and every piece above it can take a cannon, and a soldier cannot.',
        },
      ],
    },
    {
      heading: 'The cannon',
      blocks: [
        {
          kind: 'svg-row',
          items: [
            { svg: BANQI_CANNON_SCREEN, caption: 'Before. The arrow is the capture.' },
            { svg: BANQI_CANNON_SCREEN_AFTER, caption: 'After.' },
          ],
        },
        {
          kind: 'list',
          items: [
            '**The cannon captures by jumping exactly one piece** along a row or column and taking the first piece beyond it. The piece it jumps is called the screen.',
            '**Rank does not matter to the cannon.** It can capture any face-up enemy piece, the general included.',
            '**Any piece can be the screen:** your own, your opponent’s, or a face-down tile.',
            '**The cannon cannot capture a face-down tile.** A tile or your own piece beyond the screen blocks the shot.',
            '**When it does not capture, the cannon moves one square** like every other piece.',
          ],
        },
        {
          kind: 'svg-row',
          items: [
            { svg: BANQI_CANNON_FRIENDLY_SCREEN, caption: 'A red soldier is the screen.' },
            { svg: BANQI_CANNON_NO_SCREEN, caption: 'Nothing to jump.' },
          ],
        },
        {
          kind: 'paragraph',
          text: '**With nothing to jump, the cannon cannot capture.** The chariot beside this cannon is safe from it, and so is the horse two squares up with nothing between them.',
        },
      ],
    },
    {
      heading: 'One capture per turn',
      blocks: [
        {
          kind: 'paragraph',
          text: '**A turn is one flip or one move, so a piece captures at most once per turn.** Mistboard plays standard banqi, the game used in computer competition, which has no chain captures.',
        },
        {
          kind: 'note',
          label: 'The Taiwan house rule',
          text: 'Chain capture is a well-known house rule in Taiwan, offered as a separate table mode by many banqi apps and game sites. A piece that captures may keep capturing in the same turn, and some versions also let a piece attack a face-down tile, turning it over in the process. Mistboard plays only the standard game.',
        },
      ],
    },
    {
      heading: 'Winning and draws',
      blocks: [
        {
          kind: 'table',
          wrap: true,
          headers: ['When', 'Result'],
          rows: [
            [
              'Your opponent has no legal move on their turn',
              'You win. Usually every enemy piece has been captured; sometimes the last ones are boxed in.',
            ],
            ['60 plies (30 moves each) pass with no flip and no capture', 'Draw.'],
            [
              'The same position comes a third time, with the same player to move',
              'Draw, unless a chase made the repetition (see below).',
            ],
          ],
        },
        {
          kind: 'list',
          items: [
            '**The general is not royal.** Capturing it is a gain like any other, and play goes on until one side is wiped out or cannot move.',
            '**A flip or a capture starts both counts again**, because neither can be undone.',
          ],
        },
        { kind: 'sub-heading', text: 'Repetition and chases' },
        {
          kind: 'raw-svg-stepper',
          gameSpecId: 'banqi',
          steps: BANQI_CHASE_RULE_STEPS,
          caption: 'From a game on Mistboard, 16 September 2026.',
        },
        {
          kind: 'list',
          items: [
            '**A chase is a quiet move that threatens to capture the enemy piece that just moved.** A quiet move has no flip and no capture, and it counts whether the target is protected or not.',
            '**A chase may not repeat a position for the third time**, unless the chasing player has no other legal move. So a chase never ends in a draw by repetition.',
            '**A chase that drives the piece onto new squares is not limited.**',
          ],
        },
        {
          kind: 'paragraph',
          text: 'In the game above, a red advisor chases a black chariot that has one free square, so the two shuttle back and forth. [Why the rule works this way](/blog/banqi-perpetual-chase), with games.',
        },
        {
          kind: 'note',
          label: 'Changed October 2026',
          text: 'The draw rules come from the competition rules of Chen, Shen and Hsu (ICGA Journal, 2010), which set the no-progress limit at 40 plies. Mistboard moved it to 60 in October 2026, because some won endings need more than 40 plies to force the next capture. A game started before 17 October 2026 keeps the 40-ply limit it began under.',
        },
      ],
    },
    {
      heading: 'Regional rules',
      blocks: [
        {
          kind: 'table',
          keyColumn: true,
          wrap: true,
          headers: ['Region', 'How it plays'],
          rows: [
            ['Taiwan', 'The ladder on this page, and a cannon that captures by jumping one screen'],
            [
              'Hong Kong',
              'Pieces rank general, chariot, horse, cannon, advisor, elephant, soldier, with the cannon inside the ladder',
            ],
            [
              'Mainland China',
              'The cannon usually does not jump and captures adjacent pieces by rank like everything else',
            ],
          ],
          highlightRows: [0],
          caption: 'The highlighted row is the game played on Mistboard.',
        },
        {
          kind: 'paragraph',
          text: '**Banqi is a folk game, and the rules differ by region.** Mistboard plays the standard Taiwanese game, the one used in computer competition and on the main banqi sites in Taiwan, and every game on the site follows the order on this page.',
        },
        {
          kind: 'paragraph',
          text: '**Mistboard plays none of the common house rules.** It has no chain captures, no cannon shot at a face-down tile, and no diagonal horse. [Fanfanqi](/rules/fanfanqi) is the variant whose cannon shoots face-down pieces.',
        },
      ],
    },
    {
      heading: 'An engine game',
      blocks: [
        {
          kind: 'paragraph',
          text: '[MistyBanqi](/blog/mistybanqi), Level 7 against Level 8. Level 7 plays black and Level 8 plays red; Level 8 wins when Level 7 has no legal move left. Step through the notes with the arrows. The two lines are each level’s own estimate of Level 7’s winning chances; move grades judge the choice before a flip, and the die shows the luck of the draw.',
        },
        {
          kind: 'embed',
          // Built by scripts/variant-lab/rules-page-games (plans/banqi.plan.json).
          path: '/embed/study/49WEgbqa/WDgABhew',
          title: 'Banqi: Level 7 versus Level 8, annotated',
          // Width-bound at the article column: a 2:1 board beside the 226px
          // sheet, plus the seat rows, controls and credit line.
          aspect: [702, 446],
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: 'The [companion study](/study/FsA5sowX) has twenty games of MistyBanqi against itself at ten million nodes a move, one chapter each, with a note on how it went. Two hundred games from that run are reduced to numbers in [Banqi by the Numbers](/blog/banqi-statistics): how big a lead is safe, and when a game is decided.',
        },
      ],
    },
    {
      heading: 'Common questions',
      blocks: [
        {
          kind: 'faq',
          items: [
            {
              question: 'Can a soldier capture a cannon?',
              answer:
                'No. A soldier captures only soldiers and the general. The cannon ranks just above the soldier, so the horse and every piece above it can take a cannon, and a soldier cannot.',
            },
            {
              question: 'Can a horse capture a chariot?',
              answer: 'No. The chariot outranks the horse. A horse captures horses, cannons, and soldiers.',
            },
            {
              question: 'Can the horse move or capture diagonally in banqi?',
              answer:
                'No. In standard banqi every piece, the horse included, moves one square up, down, left or right. A diagonal horse is a house rule some apps offer as a table option; Mistboard does not use it.',
            },
            {
              question: 'Can the general capture a soldier in banqi?',
              answer:
                'No. The general can capture every enemy piece except a soldier, and a soldier can capture the general.',
            },
            {
              question: 'Can the cannon capture the general in banqi?',
              answer:
                'Yes. The cannon ignores rank: with exactly one piece between them in a straight line, it can capture the general or any other revealed enemy piece.',
            },
          ],
        },
      ],
    },
    playClosing({
      heading: 'Play on Mistboard',
      lead: 'Play the computer or send a friend a link. No account needed.',
      playLabel: 'Play vs computer',
      playHref: '/?play=computer&gameSpecId=banqi',
      secondary: [
        { label: 'Challenge a friend', href: '/?play=friend&gameSpecId=banqi', emphasis: 'secondary' },
      ],
    }),
  ],
};
