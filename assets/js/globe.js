/**
 * globe.js — the hero object.
 *
 * A dot-matrix earth: land polygons from Natural Earth are resampled into evenly
 * spaced points on the sphere, so the continents read as stipple rather than as a
 * texture. The four instrumented properties sit on it as pulsing markers.
 */
import * as THREE from 'three';

const R = 1;

/**
 * Land as a dot matrix rather than a texture: a latitude/longitude lattice is
 * tested against the coastline polygons, and only the points that fall on land
 * are kept. Even spacing is the point — a texture stretched over a sphere bunches
 * at the poles and stops reading as a grid.
 */
function landToPoints(geojson, spacing = 1.15) {
  const rings = [];
  if (Array.isArray(geojson.rings)) {
    for (const flat of geojson.rings) {
      const ring = [];
      for (let i = 0; i < flat.length; i += 2) ring.push([flat[i], flat[i + 1]]);
      rings.push(ring);
    }
  } else {
    for (const f of geojson.features) {
      const g = f.geometry;
      const polys = g.type === 'Polygon' ? g.coordinates
        : g.type === 'MultiPolygon' ? g.coordinates.flat() : [];
      rings.push(...polys);
    }
  }

  // bounding boxes, so the lattice test skips most rings immediately
  const boxes = rings.map(ring => {
    let x0 = 180, x1 = -180, y0 = 90, y1 = -90;
    for (const [x, y] of ring) {
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    return [x0, y0, x1, y1];
  });

  const inside = (ring, x, y) => {
    let hit = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  };

  const pts = [];
  for (let lat = -78; lat <= 84; lat += spacing) {
    // keep the horizontal spacing roughly equal in ground distance
    const cos = Math.max(0.18, Math.cos(lat * Math.PI / 180));
    const stepLon = spacing / cos;
    for (let lon = -180; lon < 180; lon += stepLon) {
      let onLand = false;
      for (let r = 0; r < rings.length; r++) {
        const b = boxes[r];
        if (lon < b[0] - 0.1 || lon > b[2] + 0.1 || lat < b[1] - 0.1 || lat > b[3] + 0.1) continue;
        if (inside(rings[r], lon, lat)) { onLand = true; break; }
      }
      if (!onLand) continue;
      const phi = (90 - lat) * Math.PI / 180;
      const theta = (lon + 180) * Math.PI / 180;
      pts.push(
        -R * Math.sin(phi) * Math.cos(theta),
        R * Math.cos(phi),
        R * Math.sin(phi) * Math.sin(theta)
      );
    }
  }
  return new Float32Array(pts);
}

function haloTexture() {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, 'rgba(216,185,138,0.85)');
  g.addColorStop(0.25, 'rgba(216,185,138,0.35)');
  g.addColorStop(1, 'rgba(216,185,138,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createGlobe(container, { landUrl, sites = [] }) {
  const canvas = document.createElement('canvas');
  container.appendChild(canvas);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 20);
  camera.position.set(0.18, 0.30, 3.95);

  const world = new THREE.Group();
  scene.add(world);

  const globe = new THREE.Group();
  world.add(globe);

  // wireframe latitude / longitude, deliberately quiet
  const grid = new THREE.Mesh(
    new THREE.SphereGeometry(R * 1.001, 36, 24),
    new THREE.MeshBasicMaterial({
      color: 0xeae5db, wireframe: true, transparent: true, opacity: 0.055
    })
  );
  globe.add(grid);

  // occlusion sphere: hides the back hemisphere of dots so the front reads cleanly
  const core = new THREE.Mesh(
    new THREE.SphereGeometry(R * 0.995, 48, 32),
    new THREE.MeshBasicMaterial({ color: 0x0a0e11 })
  );
  globe.add(core);

  let dots = null;
  let markers = [];
  let raf = null;
  let dragging = false;
  let lastX = 0, lastY = 0;
  let velX = 0.0009, velY = 0;
  let visible = true;

  fetch(landUrl).then(r => r.json()).then(gj => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(landToPoints(gj, 1.1), 3));
    dots = new THREE.Points(geo, new THREE.PointsMaterial({
      color: 0xd8b98a, size: 0.011, sizeAttenuation: true,
      transparent: true, opacity: 0.62, depthWrite: false
    }));
    dots.renderOrder = 2;
    globe.add(dots);

    const halo = haloTexture();
    for (const s of sites) {
      const phi = (90 - s.lat) * Math.PI / 180;
      const theta = (s.lon + 180) * Math.PI / 180;
      const v = new THREE.Vector3(
        -R * 1.004 * Math.sin(phi) * Math.cos(theta),
        R * 1.004 * Math.cos(phi),
        R * 1.004 * Math.sin(phi) * Math.sin(theta)
      );
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: halo, color: 0x8fd0ea, transparent: true, opacity: 0.9,
        depthWrite: false, blending: THREE.AdditiveBlending
      }));
      sprite.position.copy(v);
      sprite.scale.setScalar(0.14);
      globe.add(sprite);
      markers.push({ sprite, phase: Math.random() * Math.PI * 2 });
    }
    container.dataset.ready = '1';
  }).catch(() => { /* the globe is decorative; failure must not break the page */ });

  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  canvas.addEventListener('pointerdown', e => {
    dragging = true; lastX = e.clientX; lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', e => {
    if (!dragging) return;
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    globe.rotation.y += dx * 0.005;
    globe.rotation.x = Math.max(-0.9, Math.min(0.9, globe.rotation.x + dy * 0.004));
    velX = dx * 0.0004;
  });
  const stop = e => { dragging = false; if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId); };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);
  canvas.addEventListener('pointerleave', () => { dragging = false; });

  const io = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; }, { threshold: 0 });
  io.observe(container);

  const clock = new THREE.Clock();
  function loop() {
    raf = requestAnimationFrame(loop);
    if (!visible) return;
    const t = clock.getElapsedTime();
    if (!dragging) {
      velX += (0.0011 - velX) * 0.02;
      globe.rotation.y += velX;
      globe.rotation.x += (0.16 - globe.rotation.x) * 0.006;
    }
    for (const m of markers) {
      const p = 0.8 + 0.2 * Math.sin(t * 1.6 + m.phase);
      m.sprite.scale.setScalar(0.11 + 0.05 * p);
      m.sprite.material.opacity = 0.55 + 0.35 * p;
    }
    renderer.render(scene, camera);
  }
  loop();

  return {
    dispose() { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); renderer.dispose(); }
  };
}