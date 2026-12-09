// Types for prerender-preload-budget.mjs, so its test can import it.
export const CONTENT_PAGE_PRELOAD_BUDGET: number;
export const WIDGET_PAGE_PRELOAD_BUDGET: number;
export function modulePreloadCount(html: string): number;
export function hasArticleWidget(html: string): boolean;
export function preloadBudgetMisses(
  pages: { file: string; html: string }[],
  budgets?: { budget?: number; widgetBudget?: number },
): string[];
export function isContentPage(relPath: string): boolean;
export function isZhPage(relPath: string): boolean;
export function preloadsArticleDictionaries(html: string): boolean;
export function prerenderedPreloadMisses(
  distDir: string,
  budgets?: { budget?: number; widgetBudget?: number },
): Promise<{ pages: number; lines: string[] }>;
