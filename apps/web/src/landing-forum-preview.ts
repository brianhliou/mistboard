import type { FlairKey } from './flair.js';
import { appendForumLocale } from './forum-language.js';
import { t } from './i18n/catalog.js';
import type { PlayerTitle } from './player-titles.js';
import { appendWithNameNode, decorateNameEl, nameDecorationTarget } from './profile-link.js';
import { buildSiteBox } from './site-box.js';
import { fitRowsToBody } from './site-box-fit.js';
import { localizedStudyName } from './study-i18n.js';
import './hover-grammar.css';
import './landing-forum-preview.css';

type ForumAuthor = {
  handle: string;
  displayName: string;
  // Title and flair (#1238), sent only for an open, non-private account, as on
  // the forum's own pages; the badge goes before the name and the flair after.
  title?: PlayerTitle | null;
  flair?: FlairKey | null;
} | null;

export type ForumTopicSummary = {
  id: string;
  slug: string;
  title: string;
  category: {
    slug: string;
    name: string;
    /** Per-locale name (migration 135); resolved here the way /forum does it. */
    i18n?: unknown;
  };
  latestPost: {
    post: {
      id: string;
    };
    author: ForumAuthor;
    createdAt: string;
    /** Opening words of the post (server-side plain-text excerpt). */
    excerpt?: string;
  } | null;
  postCount: number;
  pinned: boolean;
  locked: boolean;
  lastPostAt: string;
  /** Cached machine translations into the locale the request asked for. */
  translated?: { title?: string; excerpt?: string };
};

const postPageSize = 25;
// More than the box can show. The box height is the daily puzzle board's
// (band-2 equal heights), so the row count is measured, not configured:
// fitRowsToBody() (site-box-fit.ts) drops trailing rows that would clip
// mid-item and adds fillClass when the rest should grow to the bottom edge.
const landingForumFetchLimit = 8;
const fillClass = 'landing-forum-body--fill';

export function buildLandingForumPreview(
  options: { hydrate?: boolean; schedule?: (box: HTMLElement, start: () => void) => void } = {},
): HTMLElement {
  const { box, body } = buildSiteBox({
    title: t('homeForum.heading'),
    href: '/forum',
    className: 'landing-forum',
  });
  body.append(plainRow(t('homeForum.loading')));
  if (options.hydrate !== false) {
    const start = () => void hydrateForumPreview(body);
    if (options.schedule) options.schedule(box, start);
    else start();
  }
  return box;
}

async function hydrateForumPreview(body: HTMLElement): Promise<void> {
  try {
    const topics = await fetchActiveTopics();
    body.replaceChildren();
    if (topics.length === 0) {
      body.append(plainRow(t('homeForum.empty')));
      return;
    }
    fitRowsToBody(body, topics.map(topicRow), fillClass);
  } catch {
    body.replaceChildren(plainRow(t('homeForum.unavailable')));
  }
}

function topicRow(topic: ForumTopicSummary): HTMLElement {
  const row = document.createElement('a');
  row.className = 'site-box-row landing-forum-topic hover-row';
  row.href = topicActivityHref(topic);
  if (topic.pinned) row.classList.add('is-pinned');
  if (topic.locked) row.classList.add('is-locked');

  const main = document.createElement('span');
  main.className = 'landing-forum-topic-main';
  const title = span(
    'landing-forum-topic-title hover-title',
    topic.translated?.title ?? topic.title,
  );
  if (topic.translated?.title) title.title = topic.title;
  main.append(title);
  const excerpt = (topic.translated?.excerpt ?? topic.latestPost?.excerpt)?.trim() ?? '';
  if (excerpt) main.append(span('landing-forum-topic-excerpt', excerpt));
  main.append(topicMeta(topic));

  const createdAt = topic.latestPost?.createdAt ?? topic.lastPostAt;
  const activity = document.createElement('span');
  activity.className = 'landing-forum-topic-activity';
  activity.textContent = formatTimeAgo(createdAt);
  activity.title = formatDateTime(createdAt);

  const replies = Math.max(0, topic.postCount - 1);
  const count = span('landing-forum-topic-count', String(replies));
  count.title =
    replies === 1 ? t('homeForum.repliesOne') : t('homeForum.replies', { count: replies });

  row.append(main, activity, count);
  return row;
}

function span(className: string, text: string): HTMLElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

function plainRow(text: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'site-box-row';
  const label = document.createElement('span');
  label.className = 'site-box-row-label';
  label.textContent = text;
  row.append(label);
  return row;
}

export function topicActivityHref(topic: ForumTopicSummary): string {
  const topicHref = `/forum/t/${encodeURIComponent(topic.id)}/${encodeURIComponent(topic.slug)}`;
  // A topic with no replies links to itself: its latest post is the opening post.
  if (!topic.latestPost || topic.postCount <= 1) return topicHref;
  const page = pageForPostCount(topic.postCount);
  const postId = topic.latestPost.post.id;
  const anchor = postId.startsWith('post_') ? postId : `post_${postId}`;
  return `${topicHref}${page > 1 ? `?page=${page}` : ''}#${anchor}`;
}

function pageForPostCount(postCount: number): number {
  return Math.max(1, Math.ceil(postCount / postPageSize));
}

// "Category · by Name", with the latest poster's title badge and flair on the
// name. A plain span, never a link: the whole row is already one.
// The category gives way first, so a long name keeps its badge and flair and
// is cut letter by letter, never dropped whole (an inline-flex name is one
// box to the line's own ellipsis).
function topicMeta(topic: ForumTopicSummary): HTMLElement {
  const meta = span('landing-forum-topic-meta', '');
  meta.append(
    span(
      'landing-forum-topic-category',
      `${localizedStudyName(topic.category.name, topic.category.i18n)} · `,
    ),
  );
  const author = topic.latestPost?.author ?? null;
  if (!author?.displayName) {
    meta.append(t('homeForum.latestActivity'));
    return meta;
  }
  const name = span('landing-forum-topic-author', author.displayName);
  decorateNameEl(name, author.displayName, nameDecorationTarget(author));
  appendWithNameNode(meta, (token) => t('homeForum.by', { name: token }), name);
  return meta;
}

export function formatTimeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return t('homeForum.timeNow');
  if (minutes < 60) return t('homeForum.timeMinutes', { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t('homeForum.timeHours', { count: hours });
  const days = Math.round(hours / 24);
  if (days < 30) return t('homeForum.timeDays', { count: days });
  return new Date(iso).toLocaleDateString();
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export async function fetchActiveTopics(): Promise<ForumTopicSummary[]> {
  const params = new URLSearchParams({ limit: String(landingForumFetchLimit) });
  appendForumLocale(params);
  const resp = await fetch(`/api/forum/topics?${params}`, {
    headers: { accept: 'application/json' },
  });
  if (!resp.ok) throw new Error(`forum_preview_failed_${resp.status}`);
  const data = (await resp.json()) as { topics: ForumTopicSummary[] };
  return data.topics;
}
