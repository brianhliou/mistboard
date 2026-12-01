// Shared public stats types, number formatting, and shared /stats chart styles
// (imported by metrics.ts and weekly-chart.ts).

import './stats-charts.css';
import { currentLocale, LOCALE_META, type Locale } from './i18n/locale.js';

export type PublicStatsMode = 'pvp' | 'pve' | 'eve';

export type PublicStatsDay = {
  date: string;
  completedGames: number;
  cumulativeGames: number;
};

export type PublicStatsWeek = {
  weekStart: string;
  completedGames: number;
};

export type PublicSiteStats = {
  generatedAt: string;
  totalCompletedGames: number;
  last30dCompletedGames: number;
  publicGames: number;
  // Optional so an older cached payload still parses.
  accounts?: number;
  weeklyCompletedGames?: PublicStatsWeek[];
  // Per-variant series on the same week axis; optional like the above.
  weeklyByVariant?: Array<{ variant: string; total: number; weeks: PublicStatsWeek[] }>;
  weeklyByPlay?: Array<{
    weekStart: string;
    vsBot: number;
    casualLive: number;
    ratedLive: number;
    casualCorrespondence: number;
    ratedCorrespondence: number;
  }>;
  modeTotals: Record<PublicStatsMode, number>;
  variantTotals: Array<{ variant: string; count: number }>;
  dailyCompletedGames: PublicStatsDay[];
};

export function formatStatNumber(value: number, locale: Locale = currentLocale()): string {
  return new Intl.NumberFormat(LOCALE_META[locale].dateLocale).format(value);
}
