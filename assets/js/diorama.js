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
      uDeep: { value: new THREE.Color(0x1d5f78) },
      uShallow: { value: new THREE.Color(0x6fa8a4) },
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
        // A body of water that runs off the edge of the plate ends in a razor
        // line, which reads as a rendering fault rather than a shore. Let it
        // thin out over the last few percent of the tile.
        float rim = smoothstep(0.0, 0.045, min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y)));
        float a = fill * uOpacity * mix(0.25, 1.0, rim);
        if (a < 0.004) discard;
        gl_FragColor = vec4(col, a);
      }`
  });
}

export async function createDiorama(container, { siteId, siteName, epochTextures, onEpoch }) {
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
  renderer.setClearColor(0xffffff, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xffffff, 2.6, 4.6);

  const camera = new THREE.PerspectiveCamera(34, 1, 0.05, 40);
  const VIEW_DIR = new THREE.Vector3(0, 1.45, 2.7).normalize();
  // Framing is solved numerically instead of by fitting a bounding sphere: the
  // plate is tilted, so its projected height is much smaller than its diagonal,
  // and a sphere fit leaves the model floating in empty white. Corners are
  // sampled at two azimuths (auto-rotate turns the scene under a fixed camera)
  // and the distance is iterated until they fill the frame with a small margin.
  const FIT = 0.9;
  const CORNERS = [];
  for (const turn of [0, Math.PI / 4]) {
    const c = Math.cos(turn), sn = Math.sin(turn);
    for (const [x, z] of [[-1, -depth], [1, -depth], [1, depth], [-1, depth], [0, 0]]) {
      CORNERS.push(new THREE.Vector3(x * c - z * sn, 0, x * sn + z * c));
    }
  }

  const fitDistance = aspect => {
    // the solver moves the camera to test extents; put it back where it was so a
    // window resize never steals the reader's orbit
    const keepPos = camera.position.clone();
    const keepQuat = camera.quaternion.clone();
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    let d = 3.2;
    for (let k = 0; k < 8; k++) {
      camera.position.copy(VIEW_DIR).multiplyScalar(d);
      camera.lookAt(0, 0.05, 0);
      camera.updateMatrixWorld();
      let extent = 0;
      for (const corner of CORNERS) {
        const v = corner.clone().project(camera);
        extent = Math.max(extent, Math.abs(v.x), Math.abs(v.y));
      }
      if (!isFinite(extent) || extent <= 0) break;
      d *= extent / FIT;
    }
    camera.position.copy(keepPos);
    camera.quaternion.copy(keepQuat);
    return d;
  };
  const startDistance = fitDistance(container.clientWidth / Math.max(container.clientHeight, 1) || 1.6);
  camera.position.copy(VIEW_DIR).multiplyScalar(startDistance);
  camera.lookAt(0, 0.05, 0);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.minDistance = startDistance * 0.45;
  controls.maxDistance = startDistance * 1.5;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.target.set(0, 0.05, 0);
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.35;

  // ---------------------------------------------------------------- overlay
  // Two pieces of orientation the scene cannot give on its own: which way north
  // is now that the camera can orbit, and where the property actually sits.
  const overlay = document.createElement('div');
  overlay.className = 'dio-overlay';
  overlay.innerHTML = `
    <div class="dio-compass" aria-hidden="true">
      <svg viewBox="0 0 46 46">
        <circle cx="23" cy="23" r="17" fill="none" stroke="currentColor" stroke-opacity=".28"/>
        <g class="needle">
          <path d="M23 6 L27 20 L23 17.6 L19 20 Z" fill="currentColor"/>
          <path d="M23 40 L19 26 L23 28.4 L27 26 Z" fill="currentColor" fill-opacity=".22"/>
        </g>
        <text class="north" x="23" y="4" text-anchor="middle" dominant-baseline="middle">N</text>
      </svg>
    </div>
    <div class="dio-pin"><span class="ring"></span><span class="name"></span></div>`;
  container.appendChild(overlay);
  const needle = overlay.querySelector('.needle');
  const northLabel = overlay.querySelector('.north');
  const pin = overlay.querySelector('.dio-pin');
  const pinName = overlay.querySelector('.dio-pin .name');
  if (siteName) pinName.textContent = siteName;

  const ORIGIN = new THREE.Vector3(0, 0, 0);
  const NORTH = new THREE.Vector3(0, 0, -1);

  function orient() {
    // project world north onto the screen and rotate the needle to match; this
    // stays correct at any orbit angle and any tilt, unlike an azimuth formula
    const a = ORIGIN.clone().project(camera);
    const b = NORTH.clone().add(ORIGIN).project(camera);
    // NDC y grows upward and the SVG rose is drawn pointing up, so the bearing
    // off vertical is atan2(dx, dy) — clockwise positive, which is what
    // rotate() expects.
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const deg = Math.atan2(dx, dy) * 180 / Math.PI;
    needle.setAttribute('transform', `rotate(${deg.toFixed(1)} 23 23)`);
    // ride the letter around the rim but keep the glyph upright, the way a
    // printed rose reads
    const rad = deg * Math.PI / 180;
    northLabel.setAttribute('x', (23 + 17.5 * Math.sin(rad)).toFixed(2));
    northLabel.setAttribute('y', (23 - 17.5 * Math.cos(rad)).toFixed(2));

    // the ring sits at the property centroid; keep its label on the ground
    const p = new THREE.Vector3(0, ringY + 0.02, 0).project(camera);
    const x = (p.x * 0.5 + 0.5) * 100;
    const y = (-p.y * 0.5 + 0.5) * 100;
    pin.style.left = x + '%';
    pin.style.top = y + '%';
    pin.style.opacity = p.z > 1 ? '0' : '1';
  }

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
    new THREE.MeshStandardMaterial({ color: 0xe4e1d9, roughness: 1 })
  );
  slab.position.y = -0.034;
  scene.add(slab);

  // ---------------------------------------------------------------- marker
  // A single ground ring marks the inscribed property. Earlier builds extruded
  // schematic building volumes here, and at this scale they read as loose cubes
  // floating on the flood; they were dropped, because the subject of the scene
  // is the water, not the massing.
  const widthM = terrain.size_km[0] * 1000;
  const heightM = terrain.size_km[1] * 1000;
  const groundAt = (xm, zm) => {
    const ix = Math.min(n - 1, Math.max(0, Math.round((xm + widthM / 2) / widthM * (n - 1))));
    const iy = Math.min(n - 1, Math.max(0, Math.round((heightM / 2 - zm) / heightM * (n - 1))));
    return (h[iy][ix] - terrain.zmin) * vscale;
  };

  const ringR = 0.055;
  const ringY = groundAt(0, 0) + 0.002;
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(ringR * 0.99, ringR, 128),
    new THREE.MeshBasicMaterial({
      color: 0x9a672c, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = ringY;
  ring.renderOrder = 4;
  scene.add(ring);

  const halo = new THREE.Mesh(
    new THREE.RingGeometry(ringR, ringR * 1.05, 128),
    new THREE.MeshBasicMaterial({
      color: 0x9a672c, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false
    })
  );
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = ringY - 0.0002;
  halo.renderOrder = 4;
  scene.add(halo);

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
  scene.add(new THREE.HemisphereLight(0xfdfbf3, 0xa79c86, 1.25));
  const sun = new THREE.DirectionalLight(0xfff2dd, 1.7);
  sun.position.set(-1.6, 2.4, 1.2);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0x9dc6d8, 0.3);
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

    return { lvl };
  }

  let touched = false;
  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const d = fitDistance(camera.aspect);
    // haze is tied to the framing distance, so the far rim always fades by the
    // same amount instead of turning the whole plate grey on a wide screen
    scene.fog.near = d * 0.78;
    scene.fog.far = d * 1.6;
    controls.minDistance = d * 0.45;
    controls.maxDistance = d * 1.5;
    // until the reader takes the controls, keep the whole plate in frame
    if (!touched) {
      camera.position.copy(VIEW_DIR).multiplyScalar(d);
      controls.update();
    }
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  container.addEventListener('pointerdown', () => { controls.autoRotate = false; touched = true; }, { passive: true });
  renderer.domElement.addEventListener('wheel', () => { touched = true; }, { passive: true });

  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; }, { threshold: 0 });
  io.observe(container);

  let lastOrient = -1;

  function loop() {
    raf = requestAnimationFrame(loop);
    if (!visible) return;
    const dt = clock.getDelta();
    const time = clock.getElapsedTime();

    for (const mesh of Object.values(waterMeshes)) mesh.material.uniforms.uTime.value = time;
    if (fallback) fallback.material.uniforms.uTime.value = time;

    controls.update();
    renderer.render(scene, camera);
    if (time - lastOrient > 0.08) { orient(); lastOrient = time; }
  }
  loop();
  setTimeline(0.5);

  return {
    setTimeline,
    dispose() { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); renderer.dispose(); }
  };
}