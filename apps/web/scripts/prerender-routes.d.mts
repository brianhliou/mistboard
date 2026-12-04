export type PrerenderRouteRow = {
  route: string;
  file: string;
  locale: string;
  locales: string[];
  variant: string | null;
  [key: string]: unknown;
};

export function expandPrerenderRoutes(
  table: readonly Record<string, unknown>[],
  catalogs: Record<string, readonly string[]>,
): PrerenderRouteRow[];
