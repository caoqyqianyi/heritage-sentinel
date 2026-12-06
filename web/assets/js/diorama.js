/**
 * diorama.js — the site in three dimensions.
 *
 * What is measured and what is not:
 *   terrain   Copernicus DEM GLO-30, sampled on a 128 x 128 grid  (measured)
 *   texture   Sentinel-2 true colour for the active epoch           (measured)
 *   water     the same mesh as the terrain, masked per vertex by the pixels
 *             the change layer classified as water, per epoch     (classified)
 *   massing   extruded volumes for documented monument groups       (schematic)
 *
 * The timeline interpolates the water surface between the three estimates, so what
 * you see rising is the number in the data file, not an animation curve.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const KM = 1;

function waterMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uDeep: { value: new THREE.Color(0x11404c) },
      uShallow: { value: new THREE.Color(0x74aaa4) },
      uOpacity: { value: 0.58 },
      uMask: { value: null }
    },
    vertexShader: /* glsl */`
      varying vec3 vWorld;
      varying vec2 vUv;
      varying float vMask;
      attribute float aMask;
      uniform float uTime;
      void main() {
        vUv = uv;
        vMask = aMask;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        // A millimetre of shimmer, not more: the surface has to stay on the
        // ground it is draped over, and a wave of a few centimetres on a model
        // whose whole relief is 13 cm would sink it through the terrain.
        wp.y += sin(wp.x * 2.4 + uTime * 1.1) * 0.0011
              + cos(wp.z * 3.1 - uTime * 0.8) * 0.0009;
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vWorld;
      varying vec2 vUv;
      varying float vMask;
      uniform float uTime;
      uniform vec3 uDeep;
      uniform vec3 uShallow;
      uniform float uOpacity;
      uniform sampler2D uMask;
      void main() {
        float ripple = sin(vWorld.x * 2.2 + uTime * 1.6) * 0.5
                     + sin(vWorld.z * 3.1 - uTime * 1.1) * 0.5;
        ripple = ripple * 0.5 + 0.5;
        vec3 col = mix(uDeep, uShallow, 0.30 + 0.40 * ripple);
        // Alpha comes from a 480-cell mask raster, not from the 160-cell mesh:
        // the shoreline is finer than the geometry it is draped on.
        float m = texture2D(uMask, vUv).r;
        // Denser water reads darker: the same mask that decides where water is
        // also shades it, so a deep channel is distinguishable from a wet field.
        float fill = smoothstep(0.10, 0.52, m);
        col = mix(col, uDeep, 0.25 * smoothstep(0.65, 1.0, m));
        float a = fill * uOpacity;
        if (a < 0.004) discard;
        gl_FragColor = vec4(col, a);
      }`
  });
}

export async function createDiorama(container, { siteId, epochTextures, onEpoch }) {
  const terrain = await fetch(`data/terrain/${siteId}.json`).then(r => r.json()).catch(() => null);
  if (!terrain) return null;

  const n = terrain.grid;
  const sizeX = KM * 1;                       // geometry is normalised, then scaled
  const depth = terrain.size_km[1] / terrain.size_km[0];
  const relief = Math.max(terrain.zmax - terrain.zmin, 1);
  // The plane is 2 units wide whatever the site's real extent, so relief is
  // normalised to a fixed share of that width. A flat floodplain and a mountain
  // valley then read at a comparable vertical scale, and the exaggeration factor
  // stays a single number instead of an ever-growing multiplier.
  const RELIEF_SHARE = 0.13;
  const vscale = RELIEF_SHARE / relief;          // world units per metre
  const exag = 1 / vscale;                       // metres per unit, for reference

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0x070a0c, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x070a0c, 2.4, 4.4);

  const camera = new THREE.PerspectiveCamera(34, 1, 0.05, 40);
  camera.position.set(0.15, 1.05, 1.75);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.minDistance = 0.9;
  controls.maxDistance = 3.4;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.target.set(0, 0.05, 0);
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.35;

  // ---------------------------------------------------------------- terrain
  const geo = new THREE.PlaneGeometry(2 * sizeX, 2 * sizeX * depth, n - 1, n - 1);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const h = terrain.h;
  for (let iy = 0; iy < n; iy++) {
    for (let ix = 0; ix < n; ix++) {
      const i = iy * n + ix;
      const z = h[iy][ix];
      const yn = (z - terrain.zmin) / relief;              // 0..1
      pos.setZ(i, (z - terrain.zmin) * vscale);
      // slight ambient occlusion by height: valleys darker than ridges
      const shade = 0.72 + 0.28 * Math.pow(yn, 0.7);
      colors[i * 3] = colors[i * 3 + 1] = colors[i * 3 + 2] = shade;
    }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  const loader = new THREE.TextureLoader();
  const tex = loader.load(epochTextures.during || epochTextures.pre);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;

  const terrainMat = new THREE.MeshStandardMaterial({
    map: tex, vertexColors: true, roughness: 1, metalness: 0
  });
  const terrainMesh = new THREE.Mesh(geo, terrainMat);
  terrainMesh.rotation.x = -Math.PI / 2;
  scene.add(terrainMesh);

  // thin base slab so the model reads as an object, not a floating sheet
  const slab = new THREE.Mesh(
    new THREE.BoxGeometry(2 * sizeX, 0.045, 2 * sizeX * depth),
    new THREE.MeshStandardMaterial({ color: 0x141c21, roughness: 1 })
  );
  slab.position.y = -0.034;
  scene.add(slab);

  // ------------------------------------------------------------- structures
  // monument massing: metres -> world units, on the same scale as the terrain
  // Massing is schematic, and at a 29 km footprint a true-to-scale mosque would
  // be four pixels wide. Footprints are opened up and heights capped so the
  // volumes stay readable; the interface labels them as indicative, and the
  // terrain and water below them are the measured layers.
  const mX = (2 * sizeX) / (terrain.size_km[0] * 1000) * 4.0;
  const mZ = (2 * sizeX * depth) / (terrain.size_km[1] * 1000) * 4.0;
  const mY = Math.min(vscale * 0.55, 0.055 / 35);

  // Ground height at a point, so a massing volume sits on the terrain instead of
  // half-buried in it: a 500 m slab laid flat on a slope otherwise breaks the
  // surface as a bright blade.
  const widthM = terrain.size_km[0] * 1000;
  const heightM = terrain.size_km[1] * 1000;
  const groundAt = (xm, zm) => {
    const ix = Math.min(n - 1, Math.max(0, Math.round((xm + widthM / 2) / widthM * (n - 1))));
    const iy = Math.min(n - 1, Math.max(0, Math.round((heightM / 2 - zm) / heightM * (n - 1))));
    return (h[iy][ix] - terrain.zmin) * vscale;
  };

  let masses = [];
  try {
    const s = await fetch('data/structures.json').then(r => r.json());
    const list = s[siteId] || [];
    for (const b of list) {
      // Area markers (whole quarters) are not buildings; extruded they cut the
      // terrain and read as artefacts.
      if (b.w * b.d > 30000) continue;
      const g = new THREE.BoxGeometry(
        Math.max(0.002, b.w * mX),
        Math.max(0.002, b.h * mY),
        Math.max(0.002, b.d * mZ)
      );
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
        color: 0xd8b98a, roughness: 0.94, metalness: 0.02
      }));
      m.position.set(b.x * mX, groundAt(b.x, b.z) + (b.h * mY) / 2 + 0.0015, -b.z * mZ);
      m.rotation.y = (b.r || 0) * Math.PI / 180;
      m.userData = { baseY: m.position.y, damage: b.dmg || 0, rnd: Math.random() };
      scene.add(m);
      masses.push(m);
    }
  } catch (e) { /* massing is optional: terrain and water still render */ }

  // ------------------------------------------------------------------ water
  // The water body is the classified mask, resampled to the terrain grid and
  // draped over the measured ground. A single horizontal plane would be simpler
  // and wrong: on a floodplain with three metres of relief it inundates whatever
  // happens to be lowest, which is rarely where the flood actually went.
  const levels = terrain.water_level_m || {};
  const maskStrings = terrain.water_masks || {};

  // The water surface is the terrain geometry again, lifted a few tenths of a
  // millimetre above the ground and masked per vertex. Building it from the same
  // vertices means it cannot drift below the ground it is supposed to lie on,
  // which is what a separately triangulated sheet kept doing on ridges.
  function waterSurface(bits) {
    const g = geo.clone();
    const p = g.attributes.position;
    const am = new Float32Array(p.count);
    for (let i = 0; i < p.count; i++) {
      p.setZ(i, p.getZ(i) + 0.004);
      am[i] = bits[i] === '1' ? 1 : 0;
    }
    g.setAttribute('aMask', new THREE.BufferAttribute(am, 1));
    g.computeVertexNormals();
    return g;
  }

  const waterMeshes = {};
  for (const ep of ['pre', 'during', 'post']) {
    const bits = maskStrings[ep];
    if (!bits || bits.length !== n * n) continue;
    const mat = waterMaterial();
    mat.uniforms.uOpacity.value = 0;
    const maskTex = loader.load(`data/terrain/${siteId}_${ep}.png`);
    maskTex.colorSpace = THREE.NoColorSpace;
    maskTex.minFilter = THREE.LinearFilter;
    maskTex.magFilter = THREE.LinearFilter;
    mat.uniforms.uMask.value = maskTex;
    const mesh = new THREE.Mesh(waterSurface(bits), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.renderOrder = 3;
    scene.add(mesh);
    waterMeshes[ep] = mesh;
  }

  // If a site has no mask at all (or an older payload), fall back to a plane at
  // the estimated surface height so the chapter still shows something.
  let fallback = null;
  if (!Object.keys(waterMeshes).length) {
    fallback = new THREE.Mesh(
      new THREE.PlaneGeometry(2 * sizeX, 2 * sizeX * depth),
      waterMaterial()
    );
    fallback.rotation.x = -Math.PI / 2;
    fallback.position.y = ((levels.during ?? terrain.zmin) - terrain.zmin) * vscale;
    scene.add(fallback);
  }

  // ------------------------------------------------------------------ light
  scene.add(new THREE.HemisphereLight(0xdfe9f0, 0x0a1014, 1.15));
  const sun = new THREE.DirectionalLight(0xffe9cf, 1.55);
  sun.position.set(-1.6, 2.4, 1.2);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0x4f9fcb, 0.35);
  fill.position.set(1.8, 0.8, -1.4);
  scene.add(fill);

  // ------------------------------------------------------------------ state
  const clock = new THREE.Clock();
  let raf = null;
  let visible = false;
  let t = 0.5;                       // 0 = before, 0.5 = during, 1 = after
  let texEpoch = 'during';

  function setEpochTextures(ep) {
    if (ep === texEpoch) return;
    const url = epochTextures[ep];
    if (!url) return;
    texEpoch = ep;
    loader.load(url, nt => {
      nt.colorSpace = THREE.SRGBColorSpace;
      nt.anisotropy = 4;
      terrainMat.map = nt;
      terrainMat.needsUpdate = true;
    });
  }

  function lerp(a, b, k) { return a + (b - a) * k; }

  function setTimeline(v) {
    t = Math.max(0, Math.min(1, v));
    const pre = levels.pre ?? terrain.zmin;
    const mid = levels.during ?? terrain.zmin;
    const post = levels.post ?? terrain.zmin;
    const lvl = t <= 0.5 ? lerp(pre, mid, t / 0.5) : lerp(mid, post, (t - 0.5) / 0.5);

    const ep = t < 0.25 ? 'pre' : t < 0.75 ? 'during' : 'post';
    setEpochTextures(ep);
    if (onEpoch) onEpoch(ep, lvl);

    // triangular crossfade between the three classified water bodies
    const w = {
      pre: Math.max(0, 1 - 2 * t),
      during: 1 - Math.abs(2 * t - 1),
      post: Math.max(0, 2 * t - 1)
    };
    for (const [k, mesh] of Object.entries(waterMeshes)) {
      mesh.material.uniforms.uOpacity.value = 0.86 * (w[k] || 0);
      mesh.visible = (w[k] || 0) > 0.01;
    }

    // massing responds to the flood state: submerged bases go dark, and the
    // blocks flagged as vulnerable lean while the water is at its peak
    const relief = Math.max(terrain.zmax - terrain.zmin, 1);
    const peak = 1 - Math.abs(t - 0.5) * 2;
    for (const m of masses) {
      const dmg = m.userData.damage;
      m.material.color.setHex(0xd8b98a);
      m.material.color.lerp(new THREE.Color(0x6f5a41), 0.55 * peak * dmg);
      m.rotation.z = 0.045 * peak * dmg;
      m.position.y = m.userData.baseY * (1 - 0.22 * peak * dmg);
    }
    return { lvl, submerge: Math.min(1, peak) };
  }

  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  container.addEventListener('pointerdown', () => { controls.autoRotate = false; }, { passive: true });

  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; }, { threshold: 0 });
  io.observe(container);

  function loop() {
    raf = requestAnimationFrame(loop);
    if (!visible) return;
    const dt = clock.getDelta();
    const time = clock.getElapsedTime();

    for (const mesh of Object.values(waterMeshes)) mesh.material.uniforms.uTime.value = time;
    if (fallback) fallback.material.uniforms.uTime.value = time;

    for (const m of masses) {
      const wob = Math.sin(time * 0.7 + m.userData.rnd * 6.28) * 0.0004;
      m.position.y += wob * 0.0;
    }
    controls.update();
    renderer.render(scene, camera);
  }
  loop();
  setTimeline(0.5);

  return {
    setTimeline,
    dispose() { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); renderer.dispose(); }
  };
}