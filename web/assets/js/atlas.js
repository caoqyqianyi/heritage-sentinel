/**
 * atlas.js — the screen, drawn as a map.
 *
 * 1,114 properties projected with the Equal Earth projection (the same one the
 * graticule label promises), sized by composite exposure and coloured by the
 * Gaussian-mixture archetype they fell into. Everything is drawn on a 2D
 * canvas: no tile server, no third-party map library, ~60 KB of coastline.
 *
 * This is a triage layer. The index behind the dot size is built from three
 * static proxies and says "look here first", not "this will flood".
 */

const A1 = 1.340264, A2 = -0.081106, A3 = 0.000893, A4 = 0.003796;
const M = Math.sqrt(3) / 2;
const D2R = Math.PI / 180;

function project(lon, lat) {
  const l = lon * D2R;
  const phi = Math.max(-89.9, Math.min(89.9, lat)) * D2R;
  const t = Math.asin(M * Math.sin(phi));
  const t2 = t * t, t6 = t2 * t2 * t2;
  const denom = M * (A1 + 3 * A2 * t2 + 7 * A3 * t6 + 9 * A4 * t6 * t2);
  return [
    (l * Math.cos(t)) / denom,
    t * (A1 + A2 * t2 + A3 * t6 + A4 * t6 * t2)
  ];
}

// Five hues, not five browns: the archetypes have to be separable at 8 px, so
// they are spread around the wheel (amber, blue, green, violet, graphite)
// instead of being tinted versions of the same earth tone.
const ARCH = [
  ['Coastal lowland', '#c8861c'],
  ['Riverine floodplain', '#2d6fb5'],
  ['Coastal hinterland', '#2b8a63'],
  ['Low inland basin', '#8a4f9e'],
  ['Upland interior', '#5a6672']
];
const ARCH_COLOR = Object.fromEntries(ARCH);

export async function createAtlas(opts) {
  const {
    canvas, searchEl, facetsEl, thresholdEl, thresholdValEl, countEl, detailEl,
    tooltipEl, scaleEl, landUrl, sitesUrl, instrumentedUrl
  } = opts;

  const ctx = canvas.getContext('2d');
  const stage = canvas.parentElement;

  // A reading card that floats on the map itself. Above 1100 px the side panel
  // carries this detail; below it that panel is hidden, and without the card a
  // click on a property produced no visible answer at all.
  const pop = document.createElement('div');
  pop.className = 'atlas-pop';
  pop.innerHTML = '<button class="x" type="button" aria-label="Close">×</button>'
    + '<div class="body detail"></div>';
  stage.appendChild(pop);
  pop.querySelector('.x').addEventListener('click', () => {
    selected = null;
    renderDetail(null);
    draw();
  });

  // Zooming had no visible way back; a labelled control beats a hidden gesture.
  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'atlas-reset';
  resetBtn.textContent = 'Reset view';
  resetBtn.hidden = true;
  resetBtn.addEventListener('click', () => {
    scale = 1; tx = 0; ty = 0;
    draw();
  });
  stage.appendChild(resetBtn);

  const [land, atlas, instrumented] = await Promise.all([
    fetch(landUrl).then(r => r.json()),
    fetch(sitesUrl).then(r => r.json()),
    instrumentedUrl ? fetch(instrumentedUrl).then(r => r.json()) : Promise.resolve([])
  ]);

  const rows = atlas.sites.map(s => ({ ...s, p: null }));
  const pinned = instrumented.map(s => ({ ...s, pinned: true, p: null, arch: 'Instrumented' }));

  let W = 1, H = 1, dpr = 1;
  let scale = 1, tx = 0, ty = 0;         // pan / zoom on top of the base fit
  let hover = null, selected = null;
  let query = '', minIdx = 0;
  const activeArch = new Set(ARCH.map(a => a[0]));

  const visible = () => rows.filter(r =>
    r.idx >= minIdx &&
    activeArch.has(r.arch) &&
    (!query || (r.name + ' ' + r.country).toLowerCase().includes(query))
  );

  // ------------------------------------------------------------ projection fit
  let baseScale = 1, ox = 0, oy = 0;
  const toScreen = (lon, lat) => {
    const [x, y] = project(lon, lat);
    return [ox + x * baseScale * scale + tx, oy - y * baseScale * scale + ty];
  };

  function fit() {
    // Equal Earth spans roughly ±2.7 in x and ±1.32 in y
    baseScale = Math.min(W / 5.65, H / 2.85) * 0.94;
    // tx / ty are applied once, inside toScreen(). Folding them into the origin
    // as well doubled every pan and made the map slide away under the cursor
    // while zooming.
    ox = W / 2;
    oy = H / 2;
  }

  // Keep the projected world over the panel: when it is wider than the canvas
  // the pan may run to its edge, otherwise it stays centred. Without this a few
  // wheel gestures at a corner could push the map out of the frame entirely.
  const EXT_X = 2.82, EXT_Y = 1.42;
  function clampPan() {
    const halfW = EXT_X * baseScale * scale;
    const halfH = EXT_Y * baseScale * scale;
    const mx = Math.max(0, halfW - W / 2);
    const my = Math.max(0, halfH - H / 2);
    tx = Math.max(-mx, Math.min(mx, tx));
    ty = Math.max(-my, Math.min(my, ty));
  }

  // ------------------------------------------------------------------- drawing
  function drawLand() {
    ctx.beginPath();
    for (const ring of land.rings) {
      for (let i = 0; i < ring.length; i += 2) {
        const [x, y] = toScreen(ring[i], ring[i + 1]);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.closePath();
    }
    ctx.fillStyle = '#e8e5de';
    ctx.fill();
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = 'rgba(16,32,38,.20)';
    ctx.stroke();
  }

  function drawGraticule() {
    ctx.save();
    ctx.lineWidth = 0.5;
    ctx.strokeStyle = 'rgba(16,32,38,.065)';
    for (let lon = -180; lon <= 180; lon += 30) {
      ctx.beginPath();
      for (let lat = -80; lat <= 80; lat += 4) {
        const [x, y] = toScreen(lon, lat);
        lat === -80 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      ctx.beginPath();
      for (let lon = -180; lon <= 180; lon += 4) {
        const [x, y] = toScreen(lon, lat);
        lon === -180 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // dots grow with the exposure index, but the whole scale is trimmed on a
  // narrow canvas: 1,114 marks on a phone-width map would otherwise fuse into mud
  const dotScale = () => Math.max(0.55, Math.min(1, W / 900));

  function dotRadius(r) {
    return (1.0 + Math.min(4.2, r.idx / 18)) * dotScale();
  }

  function drawPoints(list) {
    for (const r of list) {
      const [x, y] = toScreen(r.lon, r.lat);
      r.p = [x, y];
      if (x < -20 || x > W + 20 || y < -20 || y > H + 20) continue;
      const isSel = selected && selected.id === r.id;
      const isHov = hover && hover.id === r.id;
      const rad = dotRadius(r) + (isSel ? 1.6 : isHov ? 0.9 : 0);
      const col = ARCH_COLOR[r.arch] || '#5a6672';
      // selection keeps a ring on the dot, so the map itself shows what the
      // card is talking about after the pointer has moved away
      if (isSel) {
        ctx.beginPath();
        ctx.arc(x, y, rad + 4.5, 0, 6.2832);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, 6.2832);
      ctx.fillStyle = col + 'ee';
      ctx.fill();
      if (isHov) {
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(255,255,255,.95)';
        ctx.stroke();
      }
    }
  }

  function drawPinned() {
    for (const r of pinned) {
      const [x, y] = toScreen(r.lon, r.lat);
      r.p = [x, y];
      if (x < -40 || x > W + 40 || y < -40 || y > H + 40) continue;
      const on = selected && selected.id === r.id;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.PI / 4);
      const s = on ? 5.4 : 4.2;
      ctx.beginPath();
      ctx.rect(-s / 2, -s / 2, s, s);
      ctx.fillStyle = '#0e3440';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255,255,255,.9)';
      ctx.stroke();
      ctx.restore();

      // halo ring, pulse-free: this is a static drawing, not a dashboard
      ctx.beginPath();
      ctx.arc(x, y, on ? 11 : 8, 0, 6.2832);
      ctx.strokeStyle = 'rgba(14,52,64,.32)';
      ctx.lineWidth = 0.8;
      ctx.stroke();

      if (scale > 0.98 && W > 760) {
        ctx.font = '500 10px "Inter", system-ui, sans-serif';
        ctx.fillStyle = 'rgba(14,52,64,.8)';
        ctx.textAlign = 'left';
        ctx.fillText(r.short || r.name.toUpperCase(), x + 13, y + 3);
      }
    }
  }

  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    fit();
    clampPan();
    drawGraticule();
    drawLand();

    const list = visible();
    drawPoints(list);
    drawPinned();
    updateCount(list.length);
    updateScaleBar();
    resetBtn.hidden = scale <= 1.001;
  }

  function updateCount(n) {
    if (countEl) countEl.textContent = `${n.toLocaleString('en-GB')} of ${rows.length.toLocaleString('en-GB')} properties`;
  }

  function updateScaleBar() {
    if (!scaleEl) return;
    // one world unit is 180° of longitude at the equator ≈ 7,100 km; the fit
    // already folds W into baseScale, so dividing by W again reported "1 km"
    const kmPerPx = 7100 / (baseScale * scale);
    const targetPx = 96;
    const raw = kmPerPx * targetPx;
    const nice = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000]
      .reduce((a, b) => Math.abs(b - raw) < Math.abs(a - raw) ? b : a, 1);
    scaleEl.textContent = `${nice.toLocaleString('en-GB')} km`;
  }

  // ------------------------------------------------------------------- sizing
  function resize() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    W = stage.clientWidth;
    // The stage is a grid cell, so its height is set by the taller rail beside
    // it. Reading that height (rather than guessing an aspect) keeps the map
    // from floating in an empty band at the bottom of the panel.
    H = stage.clientHeight || Math.max(380, Math.min(640, Math.round(W * 0.52)));
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    // No inline width/height here: the stylesheet stretches the canvas to the
    // stage with `inset: 0`, and an inline size would override that and leave
    // the map sitting in the top-left of a taller panel.
    draw();
  }

  // ----------------------------------------------------------- interaction
  const hitTest = (mx, my) => {
    let best = null, bestD = 9 * 9;
    for (const r of pinned) {
      if (!r.p) continue;
      const d = (r.p[0] - mx) ** 2 + (r.p[1] - my) ** 2;
      if (d < bestD) { bestD = d; best = r; }
    }
    for (const r of visible()) {
      if (!r.p) continue;
      const rad = dotRadius(r) + 3;
      const d = (r.p[0] - mx) ** 2 + (r.p[1] - my) ** 2;
      if (d < rad * rad && d < bestD) { bestD = d; best = r; }
    }
    return best;
  };

  let dragging = false, moved = false, lastX = 0, lastY = 0;

  canvas.addEventListener('pointerdown', e => {
    dragging = true; moved = false;
    lastX = e.clientX; lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  });

  canvas.addEventListener('pointermove', e => {
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    if (dragging) {
      const dx = e.clientX - lastX, dy = e.clientY - lastY;
      if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
      tx += dx; ty += dy;
      lastX = e.clientX; lastY = e.clientY;
      draw();
      return;
    }
    const prev = hover;
    hover = hitTest(mx, my);
    if (hover !== prev) draw();
    canvas.style.cursor = hover ? 'pointer' : 'grab';
    if (hover && tooltipEl) {
      tooltipEl.textContent = hover.pinned
        ? `${hover.name} — instrumented site`
        : `${hover.name} · ${hover.country} · index ${hover.idx}`;
      tooltipEl.style.left = mx + 14 + 'px';
      tooltipEl.style.top = my - 6 + 'px';
      tooltipEl.classList.add('on');
    } else if (tooltipEl) {
      tooltipEl.classList.remove('on');
    }
  });

  const endDrag = () => { dragging = false; canvas.style.cursor = 'grab'; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', () => {
    endDrag();
    if (tooltipEl) tooltipEl.classList.remove('on');
  });

  canvas.addEventListener('click', e => {
    if (moved) return;
    const r = canvas.getBoundingClientRect();
    const hit = hitTest(e.clientX - r.left, e.clientY - r.top);
    selected = hit;
    draw();
    renderDetail(hit);
  });

  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const k = Math.exp(-e.deltaY * 0.0016);
    const next = Math.max(1, Math.min(14, scale * k));
    // The point under the cursor has to stay under the cursor. Pan is measured
    // from the centre of the panel (that is where the projection is pinned), so
    // the cursor is expressed in the same frame before solving for the new pan.
    const ux = mx - W / 2, uy = my - H / 2;
    const real = next / scale;
    tx = ux - (ux - tx) * real;
    ty = uy - (uy - ty) * real;
    scale = next;
    if (scale <= 1.0001) { tx = 0; ty = 0; }
    draw();
  }, { passive: false });

  // double-click returns to the fitted view; the interaction had no way back
  canvas.addEventListener('dblclick', e => {
    e.preventDefault();
    scale = 1; tx = 0; ty = 0;
    draw();
  });

  // ------------------------------------------------------------------ detail
  function renderDetail(r) {
    const body = pop.querySelector('.body');
    if (!detailEl && !body) return;
    if (!r) {
      if (detailEl) {
        detailEl.className = 'detail-empty';
        detailEl.textContent = 'Select a property on the map to read its exposure profile.';
      }
      pop.classList.remove('on');
      return;
    }
    const arch = r.pinned ? 'Instrumented here' : r.arch;
    const d = [
      ['Country', r.country || '—'],
      ['Inscribed', r.year || r.inscribed || '—'],
      ['Elevation', r.elev != null ? `${Math.round(r.elev)} m` : '—'],
      ['To coastline', r.d_coast != null ? `${Math.round(r.d_coast)} km` : '—'],
      ['To river', r.d_river != null ? `${Math.round(r.d_river)} km` : '—'],
      ['Archetype', arch]
    ].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');

    const html = `
      <h3>${r.name}</h3>
      <div class="country">${r.country || ''}</div>
      ${r.idx != null ? `<div class="idx-big">${r.idx}</div><div class="idx-cap">composite exposure index</div>` : ''}
      <dl>${d}</dl>
      ${r.pinned
        ? `<a class="link-sites" href="#site-${r.id}">Open the ${r.name} chapter →</a>`
        : `<p class="detail-empty" style="margin-top:20px;font-size:11.5px">Screened only. A high index means "check this one", not "this one will flood".</p>`}`;

    if (detailEl) { detailEl.className = 'detail'; detailEl.innerHTML = html; }

    // the floating card is a summary, not the whole profile: on a narrow screen
    // it has to sit in a corner without burying the map
    const pairs = [
      ['Country', r.country || '—'],
      ['Elevation', r.elev != null ? `${Math.round(r.elev)} m` : '—'],
      ['To coast', r.d_coast != null ? `${Math.round(r.d_coast)} km` : '—'],
      ['To river', r.d_river != null ? `${Math.round(r.d_river)} km` : '—']
    ].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
    body.innerHTML = `
      <h3>${r.name}</h3>
      <div class="country">${arch}</div>
      ${r.idx != null ? `<div class="row"><span class="idx-big">${r.idx}</span><span class="idx-cap">exposure index</span></div>` : ''}
      <dl>${pairs}</dl>
      ${r.pinned ? `<a class="link-sites" href="#site-${r.id}">Open the chapter →</a>` : ''}`;
    pop.classList.add('on');
    body.querySelectorAll('a[href^="#site-"]').forEach(a =>
      a.addEventListener('click', () => pop.classList.remove('on')));
  }

  // ------------------------------------------------------------------- rails
  function buildFacets() {
    if (!facetsEl) return;
    const counts = {};
    for (const r of rows) counts[r.arch] = (counts[r.arch] || 0) + 1;
    facetsEl.innerHTML = ARCH.map(([name, color]) => `
      <button class="facet" data-arch="${name}" aria-pressed="true">
        <span class="lbl"><i class="dot" style="background:${color}"></i>${name}</span>
        <span class="count">${counts[name] || 0}</span>
      </button>`).join('');
    facetsEl.querySelectorAll('.facet').forEach(btn => {
      btn.addEventListener('click', () => {
        const a = btn.dataset.arch;
        const on = !activeArch.has(a);
        on ? activeArch.add(a) : activeArch.delete(a);
        btn.setAttribute('aria-pressed', String(on));
        draw();
      });
    });
  }

  if (searchEl) {
    searchEl.addEventListener('input', () => {
      query = searchEl.value.trim().toLowerCase();
      draw();
    });
  }
  if (thresholdEl) {
    thresholdEl.addEventListener('input', () => {
      minIdx = +thresholdEl.value;
      if (thresholdValEl) thresholdValEl.textContent = minIdx;
      draw();
    });
  }

  buildFacets();
  const ro = new ResizeObserver(resize);
  ro.observe(stage);
  resize();

  return {
    draw,
    rows,
    summary: atlas.summary,
    focus(id) {
      const r = pinned.find(p => p.id === id);
      if (r) { selected = r; renderDetail(r); draw(); }
    }
  };
}