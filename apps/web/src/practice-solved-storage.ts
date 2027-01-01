// Which practice exercises this browser has solved, by chapter id.
//
// The server keeps progress for signed-in readers only (practice_progress), so
// a guest's tick lived until the next reload. This keeps it in the browser. It
// is written for everyone and read as a union with the server's answer, so a
// guest who signs in later does not watch their ticks disappear.

const STORAGE_KEY = 'mistboard:practice:solved';

export function loadSolvedExercises(): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === 'string'));
  } catch {
    return new Set();
  }
}

export function saveSolvedExercise(chapterId: string): void {
  const solved = new Set(loadSolvedExercises());
  if (solved.has(chapterId)) return;
  solved.add(chapterId);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...solved]));
  } catch {
    // Storage unavailable (private mode): the tick lasts for this page only.
  }
}
