import { html, svg } from 'lit';
import type { RenderView } from '@project/contracts';
import { tempStroke } from './icons.js';

export function renderTemperatureChart(chart: RenderView['chart']) {
  if (!chart.available || chart.points.length < 4) {
    return html`<div class="action-detail">Gráfica 24h disponible al recibir previsión</div>`;
  }

  const width = 640;
  const height = 148;
  const plotX = 40;
  const plotY = 12;
  const plotW = width - 54;
  const plotH = height - 38;

  const pts = chart.points;
  const n = pts.length;
  const minT = chart.minTempC;
  const maxT = chart.maxTempC;
  const range = Math.max(0.5, maxT - minT);

  const xOf = (idx: number) => plotX + (idx * plotW) / (n - 1);
  const yOf = (tempC: number) => plotY + plotH - ((tempC - minT) * plotH) / range;

  const bands: { x: number; w: number; shade: 'past' | 'cold' | 'hot' | 'vent' }[] = [];
  let firstActiveIdx = -1;
  for (let i = 0; i < n; i++) {
    const shade = pts[i]!.shade;
    if (shade !== 'past' && firstActiveIdx < 0) firstActiveIdx = i;
    if (shade === 'none') continue;
    const x0 = plotX + (i * plotW) / n;
    const x1 = plotX + ((i + 1) * plotW) / n;
    const last = bands[bands.length - 1];
    if (last && last.shade === shade && Math.abs(last.x + last.w - x0) < 1.5) {
      last.w = x1 - last.x;
    } else {
      bands.push({ x: x0, w: Math.max(1.5, x1 - x0), shade });
    }
  }

  const nowLineX = firstActiveIdx > 0 ? plotX + (firstActiveIdx * plotW) / n : null;

  const labels: { x: number; text: string }[] = [];
  if (n === 96) {
    for (const h of [0, 4, 8, 12, 16, 20, 24]) {
      labels.push({
        x: plotX + (h * plotW) / 24,
        text: `${String(h).padStart(2, '0')}h`,
      });
    }
  } else {
    let lastX = -100;
    for (let i = 0; i < n; i += 12) {
      const x = xOf(i);
      if (x - lastX < 54 || x > plotX + plotW - 18) continue;
      labels.push({ x, text: `${pts[i]!.hm.slice(0, 2)}h` });
      lastX = x;
    }
  }

  return svg`<svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Evolución de temperatura 24 horas">
    <defs>
      <pattern id="hc-past-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="8" stroke="#334155" stroke-width="2" />
      </pattern>
    </defs>
    ${bands.map((b) => {
      if (b.shade === 'past') {
        return svg`
          <rect x=${b.x.toFixed(1)} y=${plotY} width=${b.w.toFixed(1)} height=${plotH} fill="rgba(15, 23, 42, 0.55)" />
          <rect x=${b.x.toFixed(1)} y=${plotY} width=${b.w.toFixed(1)} height=${plotH} fill="url(#hc-past-hatch)" />
        `;
      }
      const fill =
        b.shade === 'vent'
          ? 'rgba(34, 197, 94, 0.25)'
          : b.shade === 'hot'
            ? 'rgba(245, 158, 11, 0.22)'
            : 'rgba(96, 165, 250, 0.18)';
      return svg`
        <rect x=${b.x.toFixed(1)} y=${plotY} width=${b.w.toFixed(1)} height=${plotH} fill=${fill} />
        ${
          b.shade === 'vent'
            ? svg`<rect x=${b.x.toFixed(1)} y=${plotY} width=${b.w.toFixed(1)} height="3" fill="#22c55e" />`
            : ''
        }
      `;
    })}
    ${
      nowLineX !== null
        ? svg`<line x1=${nowLineX.toFixed(1)} y1=${plotY} x2=${nowLineX.toFixed(1)} y2=${plotY + plotH} stroke="#64748b" stroke-width="1.2" stroke-dasharray="3 3" />`
        : ''
    }
    <line x1=${plotX} y1=${plotY} x2=${plotX + plotW} y2=${plotY} stroke="#253b59" stroke-width="1" />
    <line x1=${plotX} y1=${plotY + plotH} x2=${plotX + plotW} y2=${plotY + plotH} stroke="#253b59" stroke-width="1" />
    <text x=${plotX - 6} y=${plotY + 9} text-anchor="end" fill="#94a3b8" font-size="11">${Math.round(maxT)}°</text>
    <text x=${plotX - 6} y=${plotY + plotH} text-anchor="end" fill="#94a3b8" font-size="11">${Math.round(minT)}°</text>
    ${pts.slice(1).map((b, idx) => {
      const a = pts[idx]!;
      if (a.shade === 'past' || b.shade === 'past') return '';
      const col = tempStroke((a.tempC + b.tempC) * 0.5);
      return svg`<line
        x1=${xOf(idx).toFixed(1)}
        y1=${yOf(a.tempC).toFixed(1)}
        x2=${xOf(idx + 1).toFixed(1)}
        y2=${yOf(b.tempC).toFixed(1)}
        stroke=${col}
        stroke-width="2.5"
        stroke-linecap="round"
      />`;
    })}
    ${labels.map(
      (l) =>
        svg`<text x=${l.x.toFixed(1)} y=${plotY + plotH + 17} text-anchor="middle" fill="#94a3b8" font-size="11">${l.text}</text>`,
    )}
  </svg>`;
}
