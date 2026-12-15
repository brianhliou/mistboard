export type PuzzleHistoryEntry = {
  puzzleId: string;
  variant: string;
  solved: boolean;
  rated: boolean;
  ratingBefore: number | null;
  ratingAfter: number | null;
  ratingDelta: number | null;
  createdAt: string;
};

export type PublicPuzzleRatingPoint = {
  variant: string;
  createdAt: string;
  ratingBefore: number;
  ratingAfter: number;
  startsSegment: boolean;
};

// Both owner and visitor charts use the same public read. Failed reads can be
// retried; selecting a row again reuses this mount's successful read.
export function createPublicProfilePuzzleHistory(
  handle: string,
): () => Promise<PublicPuzzleRatingPoint[]> {
  let pending: Promise<PublicPuzzleRatingPoint[]> | null = null;
  return () => {
    pending ??= fetch(`/api/users/${encodeURIComponent(handle)}/puzzle-rating-history`)
      .then(async (response) => {
        if (!response.ok) throw new Error(`puzzle rating history failed: ${response.status}`);
        const data: { points: PublicPuzzleRatingPoint[] } = await response.json();
        if (!Array.isArray(data.points)) throw new Error('invalid puzzle rating history');
        return data.points;
      })
      .catch((error: unknown) => {
        pending = null;
        throw error;
      });
    return pending;
  };
}
const localDay = (createdAt: string) => new Date(createdAt).toDateString();

// The one puzzle pool with a public rating history, so the only one the profile
// chart can draw.
export const PROFILE_PUZZLE_HISTORY_VARIANT = 'xiangqi';

// One closing rating per local calendar day, preserving every server-marked
// gap. These points contain no attempt identifiers or outcomes.
export function profilePuzzleRatingPoints(
  points: PublicPuzzleRatingPoint[],
): PublicPuzzleRatingPoint[] {
  const days: PublicPuzzleRatingPoint[] = [];
  for (const point of points) {
    const day = days.at(-1);
    if (
      day &&
      !point.startsSegment &&
      day.variant === point.variant &&
      localDay(day.createdAt) === localDay(point.createdAt)
    ) {
      day.ratingAfter = point.ratingAfter;
      day.createdAt = point.createdAt;
    } else {
      days.push({ ...point });
    }
  }
  return days;
}
