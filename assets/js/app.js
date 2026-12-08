/**
 * app.js — the page.
 *
 * Loads once, then hands each part of the document to its own module:
 *   globe.js    the hero point-cloud
 *   atlas.js    the screen
 *   diorama.js  one WebGL scene per site chapter
 *   charts.js   the three figures
 *
 * Everything reads the same JSON the Python pipeline writes, so a rebuild of
 * the data is a rebuild of the page. There is no bundler, no framework, and no
 * runtime dependency beyond the vendored three.js.
 */

import { createGlobe } from './globe.js?v=20261209a';
import { createAtlas } from './atlas.js?v=20261209a';
import { createDiorama } from './diorama.js?v=20261209a';
import { renderAll } from './charts.js?v=20261209a';

const SITE_IDS = ['mohenjodaro', 'chanchan', 'timbuktu', 'djenne'];

const fmt = {
  km2: v => (v >= 100 ? Math.round(v).toLocaleString('en-GB') : v.toFixed(1)),
  pct: v => v.toFixed(1),
  km: v => Math.round(v).toLocaleString('en-GB')
};

const state = { sites: [], atlas: null };

// Map labels carry the working name, not the full inscription string.
const SHORT = { mohenjodaro: 'Mohenjo-daro', chanchan: 'Chan Chan', timbuktu: 'Timbuktu', djenne: 'Djenné' };
const shortName = site => SHORT[site.id] || site.name;

/* ------------------------------------------------------------------ boot */
init().catch(err => {
  console.error(err);
  document.getElementById('build-stamp').textContent = 'data load failed — see console';
});

async function init() {
  const [sites, atlas] = await Promise.all([
    Promise.all(SITE_IDS.map(id =>
      fetch(`data/sites/${id}.json`).then(r => r.ok ? r.json() : null).catch(() => null)
    )),
    fetch('data/atlas.json').then(r => r.ok ? r.json() : null).catch(() => null)
  ]);

  state.sites = sites.filter(Boolean);
  state.atlas = atlas;

  const instrumented = state.sites.map(s => {
    // the atlas carries Wikidata ids, not our slugs, and the inscription names
    // differ ("Chan Chan Archaeological Zone" vs "Chan Chan"), so join on place:
    // within ~5 km of the recorded centroid is the same property
    const hit = atlas?.sites?.find(r =>
      Math.abs(r.lon - s.lon) < 0.05 && Math.abs(r.lat - s.lat) < 0.05);
    return {
      id: s.id,
      name: s.name,
      short: shortName(s),
      lon: s.lon,
      lat: s.lat,
      idx: hit ? hit.idx : null
    };
  });

  mountGlobe(instrumented);
  mountAtlas(instrumented);
  state.sites.forEach(mountSite);
  mountCharts(instrumented);
  mountChrome();
  stampBuild();

}

/* ------------------------------------------------------------------ globe */
function mountGlobe(instrumented) {
  const el = document.getElementById('globe');
  if (!el) return;
  try {
    createGlobe(el, { landUrl: 'data/land.json', sites: instrumented });
  } catch (err) {
    el.innerHTML = '<div class="globe-fallback">WebGL unavailable — the atlas below carries the same geography.</div>';
  }
}

/* ------------------------------------------------------------------ atlas */
async function mountAtlas(instrumented) {
  if (!state.atlas) {
    const stage = document.getElementById('atlas-stage');
    if (stage) stage.insertAdjacentHTML('beforeend',
      '<div class="atlas-error">Atlas not built yet — run pipeline/03_risk_screen.py.</div>');
    return;
  }
  try {
    await createAtlas({
      canvas: document.getElementById('atlas-canvas'),
      searchEl: document.getElementById('atlas-search'),
      facetsEl: document.getElementById('atlas-facets'),
      thresholdEl: document.getElementById('atlas-threshold'),
      thresholdValEl: document.getElementById('atlas-threshold-val'),
      countEl: document.getElementById('atlas-count'),
      detailEl: document.getElementById('atlas-detail'),
      tooltipEl: document.getElementById('tooltip'),
      scaleEl: document.getElementById('atlas-scale'),
      landUrl: 'data/land.json',
      sitesUrl: 'data/atlas.json',
      instrumentedUrl: null,
      instrumented
    });
  } catch (err) {
    console.error('atlas', err);
  }
}

/* ------------------------------------------------------------- one chapter */
function mountSite(site) {
  const root = document.querySelector(`.site[data-site="${site.id}"]`);
  if (!root) return;

  const byEpoch = Object.fromEntries(site.epochs.map(e => [e.key, e]));
  const img = root.querySelector('[data-viewer]');
  const layers = Object.fromEntries(
    [...root.querySelectorAll('[data-layer]')].map(el => [el.dataset.layer, el])
  );
  const masks = Object.fromEntries(
    [...root.querySelectorAll('[data-mask]')].map(el => [el.dataset.mask, el])
  );
  // The analysis window is cut around the property centroid, so the site sits in
  // the middle of the frame. Name it there, and give the raster a north arrow:
  // the crop is north-up in EPSG:4326, so the arrow never needs to move.
  if (img) {
    const marker = document.createElement('div');
    marker.className = 'site-pin';
    marker.innerHTML = `<span class="ring"></span><span class="name">${shortName(site)}</span>`;
    img.appendChild(marker);

    const compass = document.createElement('div');
    compass.className = 'viewer-compass';
    compass.setAttribute('aria-hidden', 'true');
    compass.innerHTML = `<svg viewBox="0 0 52 52">
      <circle cx="26" cy="28" r="17" fill="rgba(24,21,17,.42)" stroke="rgba(255,252,244,.42)" stroke-width=".7"/>
      <path d="M26 12 L30 26 L26 23.4 L22 26 Z" fill="#fffcf4"/>
      <path d="M26 44 L22 30 L26 32.6 L30 30 Z" fill="#fffcf4" fill-opacity=".34"/>
      <text class="north" x="26" y="8">N</text>
    </svg>`;
    img.appendChild(compass);
  }

  const hud = root.querySelector('[data-hud]');
  const dateEl = root.querySelector('[data-date]');
  const tabs = [...root.querySelectorAll('[data-epoch]')];
  const tools = [...root.querySelectorAll('[data-overlay]')];

  let epoch = 'during';
  let overlay = 'none';

  function paint() {
    const e = byEpoch[epoch];
    if (!e) return;
    // the stack is opacity-driven: every layer stays in the DOM so the crossfade
    // between epochs is a transition, not a re-layout
    for (const [k, el] of Object.entries(layers)) {
      el.hidden = false;
      el.classList.toggle('on', k === epoch);
    }
    for (const [k, el] of Object.entries(masks)) {
      el.hidden = false;
      el.classList.toggle('on', overlay === k);
      if (k === 'water' && overlay === 'water') {
        // the mask PNG is the during-pass classification; keep that honest
        el.style.opacity = epoch === 'during' ? '0.9' : '0.55';
      }
    }
    if (hud) hud.textContent = `${fmt.pct(e.water_pct)}% water · ${fmt.km2(e.water_km2)} km²`;
    if (dateEl) dateEl.textContent = e.date;
    tabs.forEach(t => t.setAttribute('aria-selected', String(t.dataset.epoch === epoch)));
    tools.forEach(t => t.setAttribute('aria-pressed', String(t.dataset.overlay === overlay)));
  }

  tabs.forEach(t => t.addEventListener('click', () => { epoch = t.dataset.epoch; paint(); }));
  tools.forEach(t => t.addEventListener('click', () => { overlay = t.dataset.overlay; paint(); }));

  paint();

  // ---------------------------------------------------------------- figures
  const figs = root.querySelector('[data-figures]');
  if (figs) {
    const d = byEpoch.during, pre = byEpoch.pre, post = byEpoch.post;
    const c = site.change;
    const cards = [
      [`${fmt.pct(d.water_pct)}<small>%</small>`, 'window under water, during'],
      [`${c.water_gain_km2 >= 0 ? '+' : ''}${fmt.km2(c.water_gain_km2)}<small>km²</small>`, 'new water against the baseline'],
      [`${c.core_water_change_pct > 0 ? '+' : ''}${fmt.pct(c.core_water_change_pct)}<small>pp</small>`, 'change inside the 1.5 km core'],
      [`${Math.round((post.water_km2 / d.water_km2) * 100)}<small>%</small>`, 'of the peak still standing after']
    ];
    figs.innerHTML = cards.map(([v, k]) => `<div class="fig"><div class="v">${v}</div><div class="k">${k}</div></div>`).join('');
  }

  // ---------------------------------------------------------------- diorama
  const box = root.querySelector('[data-diorama]');
  const slider = root.querySelector('[data-timeline]');
  const waterVal = root.querySelector('[data-waterval]');

  if (box) {
    const tex = {};
    for (const k of ['pre', 'during', 'post']) tex[k] = `data/imagery/${site.id}_${k}.jpg`;

    createDiorama(box, {
      siteId: site.id,
      siteName: shortName(site),
      epochTextures: tex,
      onEpoch: (ep, level) => {
        if (waterVal) waterVal.textContent = `${level.toFixed(1)} m a.s.l.`;
      }
    }).then(api => {
      if (!api) {
        box.insertAdjacentHTML('beforeend',
          '<div class="diorama-missing">Terrain model not built for this site — run pipeline/04_build_scene.py.</div>');
        return;
      }
      const onScroll = () => {
        const v = +slider.value / 100;
        api.setTimeline(v);
      };
      slider.addEventListener('input', onScroll);
      api.setTimeline(+slider.value / 100);
    }).catch(err => console.error('diorama', site.id, err));
  }
}

/* ----------------------------------------------------------------- charts */
function mountCharts(instrumented) {
  try {
    renderAll({ sites: state.sites, atlas: state.atlas, instrumented });
  } catch (err) {
    console.error('charts', err);
  }
}

/* ----------------------------------------------------------------- chrome */
function mountChrome() {
  // reveal on scroll
  const io = new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) {
      e.target.classList.add('in');
      io.unobserve(e.target);
    }
  }, { threshold: 0.12 });
  document.querySelectorAll('.reveal').forEach(el => io.observe(el));

  // count-up on the hero stats
  const counters = document.querySelectorAll('[data-count]');
  const cio = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const el = e.target;
      const target = +el.dataset.count;
      const suffix = el.dataset.suffix || '';
      const t0 = performance.now();
      const tick = now => {
        const k = Math.min(1, (now - t0) / 1100);
        const v = Math.round(target * (1 - Math.pow(1 - k, 3)));
        el.textContent = v.toLocaleString('en-GB') + suffix;
        if (k < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      cio.unobserve(el);
    }
  }, { threshold: 0.6 });
  counters.forEach(el => cio.observe(el));

  // masthead condenses once the hero is gone
  const mast = document.getElementById('masthead');
  const onScroll = () => {
    if (!mast) return;
    mast.classList.toggle('compact', window.scrollY > 60);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
}

function stampBuild() {
  const el = document.getElementById('build-stamp');
  if (!el) return;
  const n = state.atlas?.meta?.n;
  el.textContent = `static build · ${n ? n.toLocaleString('en-GB') + ' properties screened · ' : ''}Sentinel-2 L2A + Copernicus DEM`;
}