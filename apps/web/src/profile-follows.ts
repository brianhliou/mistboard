// Follow rows for the owner's profile Activity tab (#1318). Follow edges are
// private to the people in them (migration 069: no public followers list), so
// only the profile owner's own view requests them, from the two session-keyed
// lists the Friends page already reads. Neither request names an account.

export type ProfileFollowDirection = 'following' | 'follower';

export type ProfileFollowEntry = {
  direction: ProfileFollowDirection;
  name: string;
  createdAt: string;
};

export type ProfileFollowDay = {
  day: string;
  direction: ProfileFollowDirection;
  // Latest follow that day, for ordering against the game rows.
  time: number;
  // Newest first.
  names: string[];
};

// The newest page of each list. The Activity tab is a recent feed, not the
// Friends page; an older follow simply does not appear.
export const PROFILE_FOLLOWS_PAGE = 50;

type RelationEntry = { handle?: unknown; displayName?: unknown; createdAt?: unknown };
type RelationPage = { entries?: unknown; total?: unknown };

const ENDPOINTS: Record<ProfileFollowDirection, string> = {
  following: '/api/relations/following',
  follower: '/api/relations/followers',
};

// Each list fails on its own to an empty list: a follow row is never worth an
// error state on the Activity tab.
export async function fetchProfileFollows(): Promise<ProfileFollowEntry[]> {
  const lists = await Promise.all(
    (Object.keys(ENDPOINTS) as ProfileFollowDirection[]).map(readFollowList),
  );
  return lists.flat();
}

async function readFollowList(direction: ProfileFollowDirection): Promise<ProfileFollowEntry[]> {
  try {
    const query = new URLSearchParams({ offset: '0', limit: String(PROFILE_FOLLOWS_PAGE) });
    const response = await fetch(`${ENDPOINTS[direction]}?${query}`);
    if (!response.ok) return [];
    const page: RelationPage = await response.json();
    if (!Array.isArray(page.entries)) return [];
    const entries = (page.entries as RelationEntry[]).flatMap((entry): ProfileFollowEntry[] => {
      const name =
        typeof entry.displayName === 'string' && entry.displayName
          ? entry.displayName
          : typeof entry.handle === 'string'
            ? entry.handle
            : '';
      if (!name || typeof entry.createdAt !== 'string') return [];
      if (!Number.isFinite(Date.parse(entry.createdAt))) return [];
      return [{ direction, name, createdAt: entry.createdAt }];
    });
    // A full page may cut its oldest day short; drop that day rather than show
    // a count that is too low.
    const total = typeof page.total === 'number' ? page.total : entries.length;
    if (total > entries.length && entries.length > 0) {
      const oldest = new Date(entries.at(-1)!.createdAt).toDateString();
      return entries.filter((entry) => new Date(entry.createdAt).toDateString() !== oldest);
    }
    return entries;
  } catch {
    return [];
  }
}

// One row per calendar day and direction (the same day labels the game rows
// use), newest first.
export function profileFollowDays(
  entries: ProfileFollowEntry[],
  dayLabel: (createdAt: string) => string,
): ProfileFollowDay[] {
  const sorted = [...entries].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const days = new Map<string, ProfileFollowDay>();
  for (const entry of sorted) {
    const time = Date.parse(entry.createdAt);
    const day = dayLabel(entry.createdAt);
    const key = `${day}\0${entry.direction}`;
    let summary = days.get(key);
    if (!summary) {
      summary = { day, direction: entry.direction, time, names: [] };
      days.set(key, summary);
    }
    summary.names.push(entry.name);
  }
  return [...days.values()].sort((a, b) => b.time - a.time);
}
