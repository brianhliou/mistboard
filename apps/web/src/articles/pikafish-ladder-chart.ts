// Horizontal Elo ladder charts for /blog/pikafish, drawn directly from the
// /api/bots measured ratings so the bars, uncertainty whiskers and tables
// share one source of truth. Uses currentColor + Mistboard's teal/amber accents
// so the SVG adapts automatically to light and dark themes.

export type LadderBar = {
  label: string;
  rating: number;
  uncertainty: number;
  emphasis?: 'pikafish' | 'external';
};

const WIDTH = 520;
const LABEL_X = 148;
const PLOT_LEFT = 156;
const PLOT_RIGHT = 468;
const ROW_H = 26;
const BAR_H = 14;
const TOP = 26;
const BOTTOM = 28;
const FONT = 'font-family="system-ui, sans-serif"';

const BAR_FILL = 'rgba(21, 120, 91, 0.75)';
const PIKAFISH_FILL = 'rgba(202, 106, 20, 0.88)';
const EXTERNAL_FILL = 'rgba(100, 116, 139, 0.55)';

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function eloLadderChartSvg(opts: {
  bars: readonly LadderBar[];
  minElo: number;
  maxElo: number;
  ticks: readonly number[];
  ariaLabel: string;
}): string {
  const { bars, minElo, maxElo, ticks, ariaLabel } = opts;
  const plotW = PLOT_RIGHT - PLOT_LEFT;
  const height = TOP + bars.length * ROW_H + BOTTOM;
  const xOf = (elo: number): number =>
    PLOT_LEFT + Math.max(0, Math.min(1, (elo - minElo) / (maxElo - minElo))) * plotW;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${height}" style="display:block;width:100%;max-width:580px;margin:0 auto" role="img" aria-label="${esc(ariaLabel)}">`,
  ];

  const axisBottom = TOP + bars.length * ROW_H;
  for (const tick of ticks) {
    const x = xOf(tick).toFixed(1);
    const isAnchor = tick === 1500;
    parts.push(
      `<line x1="${x}" x2="${x}" y1="${TOP - 6}" y2="${axisBottom}" stroke="currentColor" opacity="${isAnchor ? '0.35' : '0.12'}"${isAnchor ? ' stroke-dasharray="3 3"' : ''}/>`,
      `<text x="${x}" y="${axisBottom + 16}" text-anchor="middle" ${FONT} font-size="11" fill="currentColor" opacity="0.65">${tick}</text>`,
    );
  }
  parts.push(
    `<text x="${PLOT_LEFT}" y="14" ${FONT} font-size="11" fill="currentColor" opacity="0.6">Anchor: random legal = 1500</text>`,
  );

  bars.forEach((bar, i) => {
    const yMid = TOP + i * ROW_H + ROW_H / 2;
    const yBar = yMid - BAR_H / 2;
    const xEnd = xOf(bar.rating);
    const barW = Math.max(2, xEnd - PLOT_LEFT);
    const fill =
      bar.emphasis === 'pikafish'
        ? PIKAFISH_FILL
        : bar.emphasis === 'external'
          ? EXTERNAL_FILL
          : BAR_FILL;
    const weight = bar.emphasis === 'pikafish' ? '700' : '500';
    const xLo = xOf(bar.rating - bar.uncertainty);
    const xHi = xOf(bar.rating + bar.uncertainty);

    parts.push(
      `<text x="${LABEL_X}" y="${(yMid + 4).toFixed(1)}" text-anchor="end" ${FONT} font-size="12" font-weight="${weight}" fill="currentColor">${esc(bar.label)}</text>`,
      `<rect x="${PLOT_LEFT}" y="${yBar.toFixed(1)}" width="${barW.toFixed(1)}" height="${BAR_H}" rx="3" fill="${fill}"/>`,
      `<line x1="${xLo.toFixed(1)}" x2="${xHi.toFixed(1)}" y1="${yMid.toFixed(1)}" y2="${yMid.toFixed(1)}" stroke="currentColor" stroke-width="1.2" opacity="0.55"/>`,
      `<line x1="${xLo.toFixed(1)}" x2="${xLo.toFixed(1)}" y1="${(yMid - 3).toFixed(1)}" y2="${(yMid + 3).toFixed(1)}" stroke="currentColor" stroke-width="1.2" opacity="0.55"/>`,
      `<line x1="${xHi.toFixed(1)}" x2="${xHi.toFixed(1)}" y1="${(yMid - 3).toFixed(1)}" y2="${(yMid + 3).toFixed(1)}" stroke="currentColor" stroke-width="1.2" opacity="0.55"/>`,
      `<text x="${(Math.max(xEnd, xHi) + 6).toFixed(1)}" y="${(yMid + 4).toFixed(1)}" ${FONT} font-size="11.5" font-weight="${weight}" fill="currentColor">${bar.rating}</text>`,
    );
  });

  parts.push('</svg>');
  return parts.join('');
}
