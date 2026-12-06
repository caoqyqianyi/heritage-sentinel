/**
 * charts.js — three views of the same evidence, drawn by hand.
 *
 * No chart library: each figure is ~120 lines of canvas so the repository stays
 * dependency-free and the numbers can be traced back to the JSON that produced
 * them. All three read web/data/sites/*.json and web/data/atlas.json directly.
 */

const INK = '#eae5db';
const MUTED = 'rgba(234,229,219,.55)';
const FAINT = 'rgba(234,229,219,.12)';
const SAND = '#d8b98a';
const WATER = '#4f9fcb';
const ALERT = '#e2955f';

// Chart labels use the site's short name, not the first word of its inscribed
// title: "Old Towns of Djenné" would otherwise be labelled "Old".
const SHORT = {
  mohenjodaro: 'Mohenjo-daro',
  chanchan: 'Chan Chan',
  timbuktu: 'Timbuktu',
  djenne: 'Djenné'
};
const shortName = s => s.short || SHORT[s.id] || s.name;

const MONO = "500 11px Inter, -apple-system, sans-serif";

// The three figures are mounted into a container div, not a canvas that already
// exists in the markup: create the canvas here, and size it from the container.
function prep(host, height) {
  let canvas = host instanceof HTMLCanvasElement ? host : host.querySelector('canvas');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    host.appendChild(canvas);
  }
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.max(240, host.clientWidth || canvas.parentElement.clientWidth || 640);
  const h = height;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = w + 'px';
  canvas.style.height = h + 'px';
  canvas.style.display = 'block';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function label(ctx, text, x, y, color = MUTED, align = 'left') {
  ctx.font = MONO;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.fillText(text, x, y);
}

/* ------------------------------------------------------------------ figure 1
 * Water extent: three bars per site, on a shared percentage axis.
 */
export function waterChart(canvas, sites) {
  const { ctx, w, h } = prep(canvas, 232);
  const pad = { l: 34, r: 8, t: 16, b: 44 };
  const plotW = w - pad.l - pad.r;
  const plotH = h - pad.t - pad.b;
  const max = 60;

  // grid
  for (let v = 0; v <= max; v += 20) {
    const y = pad.t + plotH * (1 - v / max);
    ctx.strokeStyle = FAINT;
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    label(ctx, v + '%', pad.l - 8, y + 3, MUTED, 'right');
  }

  const groupW = plotW / sites.length;
  const barW = Math.min(22, (groupW - 26) / 3);

  sites.forEach((s, gi) => {
    const gx = pad.l + groupW * gi + groupW / 2;
    s.epochs.forEach((e, ei) => {
      const x = gx + (ei - 1) * (barW + 4) - barW / 2;
      const bh = plotH * Math.min(1, e.water_pct / max);
      const y = pad.t + plotH - bh;
      const col = ei === 0 ? 'rgba(216,185,138,.55)' : ei === 1 ? WATER : 'rgba(79,159,203,.4)';
      ctx.fillStyle = col;
      ctx.fillRect(x, y, barW, bh);
      if (ei === 1) {
        ctx.fillStyle = WATER;
        ctx.fillRect(x, y, barW, 2);
      }
      label(ctx, e.water_pct.toFixed(0), x + barW / 2, y - 5, ei === 1 ? INK : MUTED, 'center');
    });
    label(ctx, shortName(s), gx, h - pad.b + 16, MUTED, 'center');
    label(ctx, s.country.slice(0, 12), gx, h - pad.b + 29, 'rgba(234,229,219,.32)', 'center');
  });

  // legend
  const lx = pad.l;
  [['before', 'rgba(216,185,138,.55)'], ['during', WATER], ['after', 'rgba(79,159,203,.4)']]
    .forEach(([t, c], i) => {
      ctx.fillStyle = c;
      ctx.fillRect(lx + i * 62, 4, 8, 8);
      label(ctx, t, lx + i * 62 + 13, 11, MUTED);
    });
}

/* ------------------------------------------------------------------ figure 2
 * Change composition: gained / still inundated / lost, stacked per site.
 */
export function changeChart(canvas, sites) {
  const { ctx, w, h } = prep(canvas, 232);
  const pad = { l: 8, r: 8, t: 22, b: 52 };
  const plotW = w - pad.l - pad.r;
  const plotH = h - pad.t - pad.b;
  const totals = sites.map(s => s.change.water_gain_km2 + s.change.water_loss_km2 + s.change.residual_water_km2);
  const max = Math.max(...totals) * 1.08 || 1;

  sites.forEach((s, i) => {
    const gx = pad.l + (plotW / sites.length) * i + 10;
    const gw = plotW / sites.length - 20;
    const c = s.change;
    const parts = [
      [c.water_gain_km2, WATER, 'gained'],
      [c.residual_water_km2, 'rgba(79,159,203,.42)', 'still under'],
      [c.water_loss_km2, SAND, 'drained']
    ];
    let y = pad.t + plotH;
    for (const [v, col] of parts) {
      // a 2 km² sliver against a 320 km² bar is a hairline: keep it visible
      const bh = Math.max(1.5, (v / max) * plotH);
      ctx.fillStyle = col;
      ctx.fillRect(gx, y - bh, gw, bh);
      y -= bh;
    }
    label(ctx, shortName(s), gx, h - pad.b + 18, MUTED);
    label(ctx, `+${Math.round(c.water_gain_km2)} km²`, gx, h - pad.b + 32, INK);
    label(ctx, `core ${c.core_water_change_pct > 0 ? '+' : ''}${c.core_water_change_pct} pp`,
      gx, h - pad.b + 44, c.core_water_change_pct > 8 ? ALERT : 'rgba(234,229,219,.3)');
  });

  const legend = [[WATER, 'gained water'], ['rgba(79,159,203,.42)', 'still inundated'], [SAND, 'drained by post-pass']];
  legend.forEach(([c, t], i) => {
    ctx.fillStyle = c;
    ctx.fillRect(pad.l + i * 108, 6, 8, 8);
    label(ctx, t, pad.l + i * 108 + 13, 13, MUTED);
  });
}

/* ------------------------------------------------------------------ figure 3
 * Exposure distribution across the whole inventory, split by archetype, with
 * the four instrumented sites marked.
 */
export function exposureChart(canvas, atlas, instrumented) {
  const { ctx, w, h } = prep(canvas, 250);
  const pad = { l: 34, r: 12, t: 18, b: 40 };
  const plotW = w - pad.l - pad.r;
  const plotH = h - pad.t - pad.b;
  const bins = 18;
  const maxIdx = 100;

  const hist = new Array(bins).fill(0);
  for (const r of atlas.sites) {
    const b = Math.min(bins - 1, Math.max(0, Math.floor((r.idx / maxIdx) * bins)));
    hist[b]++;
  }
  const yMax = Math.max(...hist) * 1.1;

  hist.forEach((n, i) => {
    const x = pad.l + (plotW / bins) * i;
    const bw = plotW / bins - 2;
    const bh = (n / yMax) * plotH;
    ctx.fillStyle = 'rgba(216,185,138,.5)';
    ctx.fillRect(x, pad.t + plotH - bh, bw, bh);
  });

  for (let v = 0; v <= maxIdx; v += 20) {
    const x = pad.l + (plotW * v) / maxIdx;
    ctx.strokeStyle = FAINT;
    ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, pad.t + plotH); ctx.stroke();
    label(ctx, v, x, h - pad.b + 14, MUTED, 'center');
  }
  label(ctx, 'composite exposure index', w - pad.r, h - pad.b + 28, 'rgba(234,229,219,.4)', 'right');

  // instrumented sites as ticks along the axis
  instrumented.forEach((s, i) => {
    const x = pad.l + (plotW * Math.min(100, s.idx ?? 0)) / maxIdx;
    ctx.strokeStyle = ALERT;
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(x, pad.t + plotH); ctx.lineTo(x, pad.t + plotH + 8); ctx.stroke();
    label(ctx, shortName(s), x + 3, pad.t + plotH + 20 - (i % 2) * 10, ALERT);
  });
}

export function renderAll({ sites, atlas, instrumented }) {
  const w1 = document.getElementById('chart-water');
  const w2 = document.getElementById('chart-change');
  const w3 = document.getElementById('chart-hist');
  if (w1) waterChart(w1, sites);
  if (w2) changeChart(w2, sites);
  if (w3 && atlas) exposureChart(w3, atlas, instrumented);

  const redraw = () => {
    if (w1) waterChart(w1, sites);
    if (w2) changeChart(w2, sites);
    if (w3 && atlas) exposureChart(w3, atlas, instrumented);
  };
  window.addEventListener('resize', redraw);
}