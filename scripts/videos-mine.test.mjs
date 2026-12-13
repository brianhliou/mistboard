// Unit tests for the video miner. Offline: what breaks silently here is the
// parsing and the judgement calls, not the fetching.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import * as miner from './videos-mine.mjs';
import {
  extractSearchResults,
  isXiangqi,
  parseAgeDays,
  parseLength,
  parseViews,
  score,
} from './videos-mine.mjs';

test('parseLength handles both YouTube shapes and never rounds to zero', () => {
  assert.equal(parseLength('5:36'), 6);
  assert.equal(parseLength('1:02:33'), 63);
  assert.equal(parseLength('0:41'), 1);
  assert.equal(parseLength(undefined), null);
});

test('parseViews reads a count, and refuses a live-viewer gauge', () => {
  assert.equal(parseViews('178,996 views'), 178996);
  assert.equal(parseViews('1 view'), 1);
  // "12 watching" is concurrent viewers, not a view count. Treating it as one
  // would rank a livestream on a number that means something else entirely.
  assert.equal(parseViews('12 watching'), null);
  assert.equal(parseViews('No views'), null);
});

test('parseAgeDays reads relative timestamps', () => {
  assert.equal(parseAgeDays('5 years ago'), 5 * 365);
  assert.equal(parseAgeDays('3 weeks ago'), 21);
  assert.equal(Math.round(parseAgeDays('6 months ago')), 182);
  assert.equal(parseAgeDays('just now'), null);
});

test('parseAgeDays reads the short forms YouTube switched to', () => {
  assert.equal(parseAgeDays('5y ago'), 5 * 365);
  assert.equal(Math.round(parseAgeDays('3mo ago')), 91);
  assert.equal(parseAgeDays('2w ago'), 14);
  assert.equal(parseAgeDays('4d ago'), 4);
  assert.equal(parseAgeDays('6h ago'), 0.25);
  assert.equal(Math.round(parseAgeDays('30m ago') * 1440), 30);
  assert.equal(parseAgeDays('Streamed 1y ago'), 365);
});

// 国际象棋 (Western chess) contains 象棋. Half the English query set contains the
// word "chess". Both make search hand back things this library is not about, and
// a chess channel's reach dwarfs the whole xiangqi niche, so ranking promotes
// them rather than burying them.
test('isXiangqi rejects chess and keeps xiangqi', () => {
  assert.equal(
    isXiangqi({ title: 'Basic Chess Openings Explained', author: 'GothamChess' }),
    false,
  );
  assert.equal(
    isXiangqi({ title: 'Understanding the Accelerated Dragon!!', author: 'Daniel Naroditsky' }),
    false,
  );
  assert.equal(isXiangqi({ title: '国际象棋入门第1集 | 如何走棋', author: 'VIPChess' }), false);
  assert.equal(
    isXiangqi({ title: '王者万象棋：S2开服8套必学阵容', author: '鹿东王者万象棋' }),
    false,
  );

  assert.equal(isXiangqi({ title: 'Chess Player Tries Xianqi', author: 'iwantcheckmate' }), true);
  assert.equal(isXiangqi({ title: 'How to play Chinese Chess', author: 'Triple S Games' }), true);
  assert.equal(isXiangqi({ title: '象棋残局教学', author: '四郎讲棋' }), true);
  // Stripping the compound must not take the whole title with it.
  assert.equal(
    isXiangqi({ title: '中國象棋VS國際象棋：誰才是棋盤王者？', author: 'MrYang' }),
    true,
  );
});

test('score damps a fresh upload instead of crowning it', () => {
  const fresh = { views: 1530, ageDays: 1, durationMinutes: 35 };
  const classic = { views: 246708, ageDays: 1460, durationMinutes: 14 };
  // Undamped this is 1530 vs 169, which is how the first sweep ranked them.
  assert.ok(score(fresh) < score(classic), 'a one-day-old upload must not outrank a classic');

  // Damping is not suppression: a genuinely hot video still leads.
  const hot = { views: 70386, ageDays: 25, durationMinutes: 28 };
  assert.ok(score(hot) > score(classic));
});

test('score halves a short clip, matching how the catalogue is ordered', () => {
  const clip = { views: 42136, ageDays: 1200, durationMinutes: 1 };
  const lesson = { views: 42136, ageDays: 1200, durationMinutes: 11 };
  assert.equal(score(clip) * 2, score(lesson));
});

test('score is zero when there is nothing to score on', () => {
  assert.equal(score({ views: null, ageDays: 100, durationMinutes: 10 }), 0);
  assert.equal(score({ views: 1000, ageDays: null, durationMinutes: 10 }), 0);
});

test('extractSearchResults reads a results page and drops incomplete rows', () => {
  const html =
    '{"videoRenderer":{"videoId":"aaaaaaaaaaa","title":{"runs":[{"text":"Xiangqi Endgames"}]},' +
    '"ownerText":{"runs":[{"text":"Some Channel"}]},"lengthText":{"simpleText":"12:30"},' +
    '"viewCountText":{"simpleText":"4,200 views"},"publishedTimeText":{"simpleText":"2 years ago"}}}' +
    // A promoted/placeholder row with no owner: real pages carry these.
    '{"videoRenderer":{"videoId":"bbbbbbbbbbb","title":{"runs":[{"text":"No owner"}]}}}';
  const rows = extractSearchResults(html);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    id: 'aaaaaaaaaaa',
    title: 'Xiangqi Endgames',
    author: 'Some Channel',
    durationMinutes: 13,
    views: 4200,
    ageDays: 730,
  });
});

test('extractSearchResults survives a page with no results at all', () => {
  assert.deepEqual(extractSearchResults('<html>consent wall</html>'), []);
});

const BVID = 'BV1xx411c7mD';
const NOW = Date.UTC(2026, 10, 5);
const searchRow = (bvid = BVID, extra = {}) => ({
  bvid,
  title: '<em class="keyword">揭棋</em>教学 &amp; 实战',
  author: '揭棋老师',
  play: 4200,
  duration: '12:30',
  pubdate: NOW / 1000 - 100 * 86400,
  pic: '//i0.hdslb.com/lesson.jpg',
  ...extra,
});
const viewRow = (bvid = BVID, extra = {}) => ({
  bvid,
  title: '揭棋教学 & 实战',
  owner: { name: '揭棋老师' },
  copyright: 1,
  stat: { view: 4200 },
  duration: 750,
  pubdate: NOW / 1000 - 100 * 86400,
  pic: 'https://i0.hdslb.com/lesson.jpg',
  ...extra,
});
const apiResponse = (data) => Response.json({ code: 0, data });

// Every fetch and every wait is recorded. A surprise request fails the test;
// no test has permission to fall through to the real network.
function bilibiliHarness(responses) {
  const events = [];
  return {
    events,
    options: {
      catalogueSource: 'const BILIBILI_VIDEOS: readonly BilibiliVideo[] = [];',
      declined: {},
      queries: ['揭棋教学', '象棋残局教学'],
      now: () => NOW,
      sleep: async (ms) => events.push({ wait: ms }),
      fetchImpl: async (url, options) => {
        events.push({ url: String(url), ...options });
        assert.ok(responses.length, `unexpected request: ${url}`);
        const response = responses.shift();
        if (response instanceof Error) throw response;
        return response;
      },
    },
  };
}

const homepage = () =>
  new Response('<html>homepage</html>', {
    headers: { 'set-cookie': 'buvid3=offline-fixture; Path=/; HttpOnly' },
  });

test('Bilibili discovery warms cookies, paces every API call, dedupes and proposes metadata', async () => {
  const h = bilibiliHarness([
    homepage(),
    apiResponse({ result: [searchRow()] }),
    apiResponse(viewRow()),
    apiResponse({ result: [searchRow()] }),
  ]);
  const result = await miner.mineBilibili(h.options);
  assert.equal(result.candidates.length, 1);
  const candidate = result.candidates[0];
  assert.equal(candidate.source, 'bilibili');
  assert.equal(candidate.bvid, BVID);
  assert.equal(candidate.title, '揭棋教学 & 实战');
  assert.equal(candidate.author, '揭棋老师');
  assert.equal(candidate.durationMinutes, 13);
  assert.equal(candidate.views, 4200);
  assert.equal(candidate.ageDays, 100);
  assert.equal(candidate.score, 42);
  assert.equal(candidate.thumbnailUrl, 'https://i0.hdslb.com/lesson.jpg');
  assert.equal(candidate.url, `https://www.bilibili.com/video/${BVID}`);
  assert.deepEqual(candidate.queries, h.options.queries);

  assert.equal(h.events[0].url, 'https://www.bilibili.com/');
  assert.equal(h.events.length, 7);
  for (const index of [1, 3, 5]) assert.ok(h.events[index].wait >= 1800);
  const requests = h.events.filter((event) => event.url);
  for (const request of requests) {
    assert.equal(request.method, 'GET');
    assert.match(request.headers['user-agent'], /Mozilla\/5\.0.*Chrome/);
    assert.notEqual(request.headers.cookie?.includes('SOCS'), true);
  }
  for (const request of requests.slice(1)) {
    assert.equal(request.headers.cookie, 'buvid3=offline-fixture');
    assert.equal(request.headers.referer, 'https://search.bilibili.com/');
  }
  const searchUrl = new URL(requests[1].url);
  assert.equal(
    searchUrl.origin + searchUrl.pathname,
    'https://api.bilibili.com/x/web-interface/search/type',
  );
  assert.equal(searchUrl.searchParams.get('search_type'), 'video');
  assert.equal(searchUrl.searchParams.get('keyword'), '揭棋教学');
  assert.equal(new URL(requests[2].url).pathname, '/x/web-interface/view');
  assert.equal(new URL(requests[2].url).searchParams.get('bvid'), BVID);
});

test('Bilibili queries give jieqi more coverage than xiangqi teaching', () => {
  assert.ok(
    miner.BILIBILI_QUERIES.filter((q) => /揭棋|揭象棋/.test(q)).length >
      miner.BILIBILI_QUERIES.filter((q) => !/揭棋|揭象棋/.test(q)).length,
  );
  assert.ok(miner.BILIBILI_QUERIES.some((q) => /象棋.*教学/.test(q)));
});

test('Bilibili discovery rejects planted search filters before fetching views', async (t) => {
  const cases = [
    [
      'catalogued BVID',
      searchRow(),
      {
        catalogueSource: `const BILIBILI_VIDEOS: readonly BilibiliVideo[] = [{source: 'bilibili', bvid: '${BVID}'}];`,
      },
    ],
    ['declined BVID', searchRow(), { declined: { [BVID]: 'already reviewed' } }],
    ['namespaced declined BVID', searchRow(), { declined: { [`bb:${BVID}`]: 'declined' } }],
    ['banned title', searchRow(BVID, { title: '揭棋 王天一实战' }), {}],
    ['banned uploader', searchRow(BVID, { author: '郑惟桐教你揭棋' }), {}],
    ['banned traditional name', searchRow(BVID, { title: '揭棋 鄭惟桐實戰' }), {}],
    ['banned highlighted name', searchRow(BVID, { title: '揭棋 王<em>天</em>一' }), {}],
    ['banned encoded name', searchRow(BVID, { title: '揭棋 王&#x5929;一' }), {}],
    ['banned English name', searchRow(BVID, { author: 'Wang Tianyi' }), {}],
    ['engine download', searchRow(BVID, { title: '揭棋引擎下载教程' }), {}],
    ['engine install', searchRow(BVID, { title: 'Pikafish installation guide 揭棋' }), {}],
    ['off topic', searchRow(BVID, { title: '国际象棋教学', author: 'Chess' }), {}],
    ['too few views', searchRow(BVID, { play: 3 }), {}],
    ['invalid BVID', searchRow('not-a-bvid'), {}],
  ];
  for (const [name, row, options] of cases) {
    await t.test(name, async () => {
      const h = bilibiliHarness([homepage(), apiResponse({ result: [row] })]);
      const result = await miner.mineBilibili({ ...h.options, queries: ['揭棋教学'], ...options });
      assert.deepEqual(result.candidates, []);
      assert.equal(h.events.filter((event) => event.url).length, 2);
    });
  }
});

test('Bilibili rejections preserve the YouTube-only ledger consumed by catalogue tests', () => {
  const ledger = { declined: { aaaaaaaaaaa: 'old YouTube rejection' } };
  miner.declineVideos(ledger, [BVID, `bb:${BVID}`, 'bbbbbbbbbbb'], 'new rejection');
  assert.deepEqual(ledger.declined, {
    aaaaaaaaaaa: 'old YouTube rejection',
    bbbbbbbbbbb: 'new rejection',
  });
  assert.deepEqual(ledger.bilibiliDeclined, { [BVID]: 'new rejection' });
});

test('Bilibili discovery checks canonical view metadata for reposts and hidden bad names', async (t) => {
  for (const [name, view] of [
    ['copyright=2 repost', viewRow(BVID, { copyright: 2 })],
    ['banned view title', viewRow(BVID, { title: '揭棋 赵鑫鑫实战' })],
    ['banned view uploader', viewRow(BVID, { owner: { name: '王天一' } })],
    ['engine guide view title', viewRow(BVID, { title: '揭棋软件安装教程' })],
  ]) {
    await t.test(name, async () => {
      const h = bilibiliHarness([
        homepage(),
        apiResponse({ result: [searchRow()] }),
        apiResponse(view),
      ]);
      const result = await miner.mineBilibili({ ...h.options, queries: ['揭棋教学'] });
      assert.deepEqual(result.candidates, []);
    });
  }
});

test('Bilibili discovery keeps jieqi and engine game teaching, with or without a pre-part-1 shelf', async () => {
  const h = bilibiliHarness([
    homepage(),
    apiResponse({ result: [searchRow()] }),
    apiResponse(viewRow(BVID, { title: '皮卡鱼象棋残局讲解' })),
  ]);
  const result = await miner.mineBilibili({
    ...h.options,
    catalogueSource: '',
    queries: ['揭棋教学'],
  });
  assert.equal(result.candidates.length, 1);
});

test('Bilibili discovery stops on non-JSON, rate limits, API errors and invalid shapes', async (t) => {
  const failures = [
    ['HTML bot wall', () => new Response('<html>blocked</html>'), /non-JSON/],
    [
      'invalid JSON',
      () => new Response('{', { headers: { 'content-type': 'application/json' } }),
      /non-JSON/,
    ],
    ['HTTP limit', () => new Response('', { status: 429 }), /HTTP 429/],
    [
      'API limit',
      () => Response.json({ code: -412, message: 'risk control' }),
      /-412.*risk control/,
    ],
    ['API error', () => Response.json({ code: -400, message: 'bad request' }), /-400.*bad request/],
    ['no code', () => Response.json({ data: {} }), /API/],
    ['missing data', () => Response.json({ code: 0 }), /data/],
    ['fetch failure', () => new Error('offline'), /offline/],
  ];
  for (const [name, response, pattern] of failures) {
    for (const stage of ['search', 'view']) {
      await t.test(`${stage}: ${name}`, async () => {
        const h = bilibiliHarness([
          homepage(),
          ...(stage === 'view' ? [apiResponse({ result: [searchRow()] })] : []),
          response(),
        ]);
        await assert.rejects(miner.mineBilibili(h.options), pattern);
        assert.equal(h.events.filter((event) => event.url).length, stage === 'view' ? 3 : 2);
      });
    }
  }
  await t.test('search: malformed success', async () => {
    const h = bilibiliHarness([homepage(), apiResponse({})]);
    await assert.rejects(miner.mineBilibili(h.options), /malformed/);
  });
});

test('Bilibili discovery skips one malformed view record and keeps the sweep going', async () => {
  const second = 'BV1yy411c7mD';
  const h = bilibiliHarness([
    homepage(),
    apiResponse({ result: [searchRow(), searchRow(second)] }),
    apiResponse({ bvid: BVID }),
    apiResponse(viewRow(second)),
  ]);
  const result = await miner.mineBilibili({ ...h.options, queries: ['揭棋教学'] });
  assert.deepEqual(result.skipped, [BVID]);
  assert.deepEqual(
    result.candidates.map((row) => row.bvid),
    [second],
  );
});

test('Bilibili discovery flags an undocumented copyright code instead of dropping the video', async () => {
  const h = bilibiliHarness([
    homepage(),
    apiResponse({ result: [searchRow()] }),
    apiResponse(viewRow(BVID, { copyright: 3 })),
  ]);
  const result = await miner.mineBilibili({ ...h.options, queries: ['揭棋教学'] });
  assert.deepEqual(result.skipped, []);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].copyrightCode, 3);
});

test('Bilibili discovery stops on a run of malformed view records', async () => {
  const ids = [BVID, 'BV1yy411c7mD', 'BV1zz411c7mD'];
  const h = bilibiliHarness([
    homepage(),
    apiResponse({ result: ids.map((id) => searchRow(id)) }),
    ...ids.map((id) => apiResponse({ bvid: id })),
  ]);
  await assert.rejects(
    miner.mineBilibili({ ...h.options, queries: ['揭棋教学'] }),
    /malformed view metadata for 3 videos/,
  );
});

test('Bilibili discovery stops before searches when the homepage fails or sets no cookies', async () => {
  for (const response of [new Response('', { status: 429 }), new Response('<html/>')]) {
    const h = bilibiliHarness([response]);
    await assert.rejects(miner.mineBilibili(h.options), /HTTP 429|cookie/i);
    assert.equal(h.events.length, 1);
  }
});

test('Bilibili discovery abandons a partial proposal and remaining rows on a view error', async () => {
  const second = 'BV1yy411c7mD';
  const h = bilibiliHarness([
    homepage(),
    apiResponse({ result: [searchRow(), searchRow(second), searchRow('BV1zz411c7mD')] }),
    apiResponse(viewRow()),
    Response.json({ code: -412, message: 'risk control' }),
  ]);
  await assert.rejects(miner.mineBilibili(h.options), /-412.*risk control/);
  assert.equal(h.events.filter((event) => event.url).length, 4);
});

test('Bilibili discovery allows a reprimanded teacher and real empty search results', async () => {
  const h = bilibiliHarness([
    homepage(),
    apiResponse({ result: [] }),
    apiResponse({ result: [searchRow(BVID, { author: '曹岩磊' })] }),
    apiResponse(viewRow(BVID, { owner: { name: '曹岩磊' } })),
  ]);
  const result = await miner.mineBilibili(h.options);
  assert.equal(result.candidates.length, 1);
});

// Independent spellings: omissions in the miner must not also omit test cases.
const BANNED_PLAYER_FIXTURE = `王天一 王天一 Wang Tianyi
赵鑫鑫 趙鑫鑫 Zhao Xinxin
郑惟桐 鄭惟桐 Zheng Weitong
洪智 洪智 Hong Zhi
谢靖 謝靖 Xie Jing
徐超 徐超 Xu Chao
汪洋 汪洋 Wang Yang
王跃飞 王躍飛 Wang Yuefei
申鹏 申鵬 Shen Peng
王廓 王廓 Wang Kuo
孙逸阳 孫逸陽 Sun Yiyang
赵金成 趙金成 Zhao Jincheng
蒋川 蔣川 Jiang Chuan
张申宏 張申宏 Zhang Shenhong
孙勇征 孫勇征 Sun Yongzheng
郝继超 郝繼超 Hao Jichao
刘俊达 劉俊達 Liu Junda
俞易肖 俞易肖 Yu Yixiao
程鸣 程鳴 Cheng Ming
郑一泓 鄭一泓 Zheng Yihong
党斐 黨斐 Dang Fei
李少庚 李少庚 Li Shaogeng
赵殿宇 趙殿宇 Zhao Dianyu
聂铁文 聶鐵文 Nie Tiewen
武俊强 武俊強 Wu Junqiang
苗利明 苗利明 Miao Liming
黄竹风 黃竹風 Huang Zhufeng
孙昕昊 孫昕昊 Sun Xinhao
杨铭 楊銘 Yang Ming
徐崇峰 徐崇峰 Xu Chongfeng
赵玮 趙瑋 Zhao Wei
陆伟韬 陸偉韜 Lu Weitao
杨辉 楊輝 Yang Hui
李小龙 李小龍 Li Xiaolong
郑宇航 鄭宇航 Zheng Yuhang
马天越 馬天越 Ma Tianyue
李艾东 李艾東 Li Aidong
王宇航 王宇航 Wang Yuhang
赵旸鹤 趙暘鶴 Zhao Yanghe
崔革 崔革 Cui Ge
孟辰 孟辰 Meng Chen
谢岿 謝巋 Xie Kui
赵子雨 趙子雨 Zhao Ziyu`
  .split('\n')
  .map((line) => {
    const [simplified, traditional, ...english] = line.split(' ');
    return { simplified, traditional, romanized: english.join(' ') };
  });

test('banned-player fixture covers every ban and excludes reprimands', () => {
  const sanctions = readFileSync(
    new URL('../apps/web/src/players/sanctions.ts', import.meta.url),
    'utf8',
  );
  const names = [...sanctions.matchAll(/^\s*([\p{Script=Han}]+): \{ penalty: '([^']+)' \}/gmu)]
    .filter((row) => row[2] !== 'Reprimand')
    .map((row) => row[1]);
  assert.equal(names.length, 43);
  assert.deepEqual(
    BANNED_PLAYER_FIXTURE.map((player) => player.simplified),
    names,
  );
});

for (const spelling of ['traditional', 'romanized']) {
  test(`Bilibili rejects every banned player in ${spelling} form`, async (t) => {
    for (const player of BANNED_PLAYER_FIXTURE) {
      for (const stage of ['search', 'view']) {
        for (const field of ['title', 'author']) {
          await t.test(`${player[spelling]} in ${stage} ${field}`, async () => {
            const name = player[spelling];
            const search = searchRow(BVID, stage === 'search' ? { [field]: `揭棋 ${name}` } : {});
            const view = viewRow(
              BVID,
              stage === 'view'
                ? field === 'title'
                  ? { title: `揭棋 ${name}` }
                  : { owner: { name } }
                : {},
            );
            const h = bilibiliHarness([
              homepage(),
              apiResponse({ result: [search] }),
              apiResponse(view),
            ]);
            const result = await miner.mineBilibili({ ...h.options, queries: ['揭棋教学'] });
            assert.deepEqual(result.candidates, [], `${name} must be rejected`);
            assert.equal(h.events.filter((event) => event.url).length, stage === 'search' ? 2 : 3);
          });
        }
      }
    }
  });
}

test('the sanctioned-player filter catches the YouTube titles the sweep once proposed', () => {
  const namesBanned = miner.bannedPlayerFilter();
  for (const title of [
    '老时代的“象棋巅峰”是啥样？王天一VS赵鑫鑫 超级名局',
    'Hu Ronghua Vs Wang Tianyi - Champion Vs Champion',
    '【象棋合集】特级大师对决！汪洋VS洪智',
    '象棋大師謝岿成名作',
  ]) {
    assert.equal(namesBanned({ title, author: '板牙象棋' }), true, title);
  }
  assert.equal(namesBanned({ title: '象棋名局 许银川VS赵国荣', author: '板牙象棋' }), false);
  assert.equal(namesBanned({ title: 'How to Play Chinese Chess', author: 'AncientChess' }), false);
});
