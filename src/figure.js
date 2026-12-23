import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';

const RING = 120; // perimeter samples; divisible by 1..5 so corners stay sharp
const PILLARS = 5;
const HALF_H = 0.7;
const GHOSTS = 10;
const GHOST_STEP = 0.4; // frames of history between neighbouring ghosts (sub-frame, so the trail is dense)
const MORPH_K = 240; // per-vertex spring: underdamped, so the outline wobbles into the new shape
const MORPH_C = 15;
const PARTICLE_COUNT = 84;
const CORE_COUNT = 340;
const SHOCK_SEGMENTS = 64;
const SHOCK_POOL = 6;
const TILT_AXIS = new THREE.Vector3(1, 0.4, 0).normalize();
const TMP_Q = new THREE.Quaternion();
const TMP_V = new THREE.Vector3();

const COLORS = [0xc8d8ff, 0x7df9ff, 0x7dffb2, 0xffe66d, 0xffa05a, 0xff6bd6].map((c) => new THREE.Color(c));

// Point on the perimeter of a regular n-gon (radius 1) at fraction t.
// n = 0 is a circle, n = 1 collapses to a point (the prism becomes a single line).
function perimeter(n, t, out) {
  if (n === 0) {
    out[0] = Math.cos(t * Math.PI * 2);
    out[1] = Math.sin(t * Math.PI * 2);
  } else if (n === 1) {
    out[0] = out[1] = 0;
  } else {
    const u = t * n;
    const k = Math.floor(u);
    const f = u - k;
    const a0 = (k / n) * Math.PI * 2;
    const a1 = ((k + 1) / n) * Math.PI * 2;
    out[0] = Math.cos(a0) + (Math.cos(a1) - Math.cos(a0)) * f;
    out[1] = Math.sin(a0) + (Math.sin(a1) - Math.sin(a0)) * f;
  }
  return out;
}

function lineMaterial(linewidth = 2.4) {
  // MAX blending: overlapping segment caps and ghosts never add up into bright beads.
  return new LineMaterial({
    linewidth,
    transparent: true,
    depthTest: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.MaxEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
  });
}

function createGlowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.6, 'rgba(255,255,255,0.22)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

function createCircleGeometry(segments) {
  const arr = new Float32Array(segments * 6);
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const o = i * 6;
    arr[o] = Math.cos(a0);
    arr[o + 1] = Math.sin(a0);
    arr[o + 3] = Math.cos(a1);
    arr[o + 4] = Math.sin(a1);
  }
  const geom = new LineSegmentsGeometry();
  geom.setPositions(arr);
  return geom;
}

/** Wireframe prism whose base morphs between n-gons, plus trailing ghost copies for motion blur. */
export function createFigure(scene) {
  const NV = RING + PILLARS;
  const cur = new Float32Array(NV * 2);
  const vel = new Float32Array(NV * 2);
  const tgt = new Float32Array(NV * 2);
  const tmp = [0, 0];

  const geometry = new LineSegmentsGeometry();
  geometry.setPositions(new Float32Array((RING * 2 + PILLARS) * 6));
  const buffer = geometry.attributes.instanceStart.data;

  const layers = [];
  for (let i = 0; i <= GHOSTS; i++) {
    const mesh = new LineSegments2(geometry, lineMaterial());
    mesh.frustumCulled = false;
    mesh.renderOrder = GHOSTS - i;
    scene.add(mesh);
    layers.push(mesh);
  }

  const color = COLORS[0].clone();
  const sparkColor = new THREE.Color();
  const coreColor = new THREE.Color();
  const white = new THREE.Color(0xffffff);
  const gold = new THREE.Color(0xffd86b);
  let sides = 0;
  let supernova = false;
  let novaClock = 0;
  let burst = 0;
  let burstV = 0;
  let shatterFlash = 0;
  let shatterHang = 0;
  let pendingShock = 0;

  // Interior quantum-like point cloud filling the 3D shape; shatters outward in a vortex when hand opens.
  const corePos = new Float32Array(CORE_COUNT * 3);
  const coreCol = new Float32Array(CORE_COUNT * 3);
  const coreSize = new Float32Array(CORE_COUNT);
  const coreGeom = new THREE.BufferGeometry();
  coreGeom.setAttribute('position', new THREE.BufferAttribute(corePos, 3));
  coreGeom.setAttribute('color', new THREE.BufferAttribute(coreCol, 3));
  coreGeom.setAttribute('aSize', new THREE.BufferAttribute(coreSize, 1));
  const glowMap = createGlowTexture();
  const calcPointScale = (h) => (h * Math.min(devicePixelRatio, 2)) / (2 * Math.tan(THREE.MathUtils.degToRad(17.5)));
  const coreMat = new THREE.ShaderMaterial({
    uniforms: {
      uScale: { value: calcPointScale(innerHeight) },
      uOpacity: { value: 1 },
      uFlash: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute float aSize;
      varying vec3 vColor;
      uniform float uScale;
      void main() {
        vColor = color;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * (uScale / max(1.0, -mvPosition.z));
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      uniform float uOpacity;
      uniform float uFlash;
      void main() {
        vec2 p = gl_PointCoord - 0.5;
        float d = length(p) * 2.0;
        if (d > 1.0) discard;
        float core = exp(-d * d * 8.0);
        float halo = pow(max(0.0, 1.0 - d), 2.4) * 0.55;
        float flare = (exp(-abs(p.x) * 26.0) * exp(-abs(p.y) * 5.0)
                     + exp(-abs(p.y) * 26.0) * exp(-abs(p.x) * 5.0)) * (0.25 + uFlash * 0.75);
        float alpha = (core + halo + flare) * uOpacity;
        gl_FragColor = vec4(vColor * (1.0 + uFlash * 0.45), alpha);
      }
    `,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  const coreMesh = new THREE.Points(coreGeom, coreMat);
  coreMesh.frustumCulled = false;
  coreMesh.renderOrder = GHOSTS + 1;
  scene.add(coreMesh);

  const corePts = Array.from({ length: CORE_COUNT }, () => ({
    frac: Math.random(),
    radial: 0.1 + Math.sqrt(Math.random()) * 0.84,
    y: (Math.random() * 2 - 1) * HALF_H * 0.9,
    lx: 0,
    ly: 0,
    lz: 0,
    tx: 0,
    ty: 0,
    tz: 0,
    sx: 0,
    sy: 0,
    sz: 0,
    svx: 0,
    svy: 0,
    svz: 0,
    phase: Math.random() * Math.PI * 2,
    tone: 0.12 + Math.random() * 0.55,
    baseSize: 6 + Math.random() * 11,
    tier: Math.random(),
  }));

  // Orbiting energy particles around the wireframe figure.
  const particlePos = new Float32Array(PARTICLE_COUNT * 3);
  const particleGeom = new THREE.BufferGeometry();
  particleGeom.setAttribute('position', new THREE.BufferAttribute(particlePos, 3));
  const particleMat = new THREE.PointsMaterial({
    size: 13,
    map: glowMap,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  const particlesMesh = new THREE.Points(particleGeom, particleMat);
  particlesMesh.frustumCulled = false;
  particlesMesh.renderOrder = GHOSTS + 2;
  scene.add(particlesMesh);

  const particles = Array.from({ length: PARTICLE_COUNT }, (_, i) => ({
    theta: (i / PARTICLE_COUNT) * Math.PI * 2 + Math.random() * 0.4,
    phi: (Math.random() - 0.5) * 1.4,
    orbit: 1.05 + Math.random() * 0.85,
    speed: (0.7 + Math.random() * 1.3) * (i % 2 === 0 ? 1 : -1),
    bobPhase: Math.random() * Math.PI * 2,
    kick: 0.4 + Math.random() * 0.9,
  }));

  // Pooled expanding shockwave rings triggered on morph / appear.
  const ringGeom = createCircleGeometry(SHOCK_SEGMENTS);
  const shockwaves = Array.from({ length: SHOCK_POOL }, (_, i) => {
    const mesh = new LineSegments2(ringGeom, lineMaterial(i % 2 === 0 ? 3.0 : 1.8));
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = GHOSTS + 1;
    scene.add(mesh);
    return {
      mesh,
      active: false,
      age: 0,
      duration: 0.55,
      x: 0,
      y: 0,
      baseR: 60,
      maxScale: 2.6,
      color: new THREE.Color(),
      q: new THREE.Quaternion(),
    };
  });

  function triggerBurst(strength = 1) {
    burstV += 9 * strength;
    pendingShock = Math.max(pendingShock, strength);
  }

  function triggerShatter(strength = 1) {
    shatterFlash = Math.min(1.8, shatterFlash + strength * 1.15);
    shatterHang = Math.max(shatterHang, 0.36);
    triggerBurst(1.25 * strength);
    for (const pt of corePts) {
      const px = pt.lx + pt.sx;
      const py = pt.ly + pt.sy;
      const pz = pt.lz + pt.sz;
      const len = Math.hypot(px, py, pz);
      let dx = len > 0.05 ? px / len : Math.random() * 2 - 1;
      let dy = len > 0.05 ? py / len : Math.random() * 2 - 1;
      let dz = len > 0.05 ? pz / len : Math.random() * 2 - 1;
      // Tangential vortex swirl + 3D spread so points erupt into a spinning supernova.
      dx += -pz * 0.85 + (Math.random() - 0.5) * 1.05;
      dy += (Math.random() - 0.5) * 1.2;
      dz += px * 0.85 + (Math.random() - 0.5) * 1.05;
      const n = Math.hypot(dx, dy, dz) || 1;
      const superBoost = pt.tier > 0.78 ? 1.65 : 1.0;
      const speed = (10.5 + Math.random() * 10.5) * strength * superBoost;
      pt.svx += (dx / n) * speed;
      pt.svy += (dy / n) * speed;
      pt.svz += (dz / n) * speed;
    }
  }

  function setSides(n) {
    sides = n;
    for (let i = 0; i < RING; i++) {
      perimeter(n, i / RING, tmp);
      tgt[i * 2] = tmp[0];
      tgt[i * 2 + 1] = tmp[1];
    }
    for (let j = 0; j < PILLARS; j++) {
      perimeter(n, n === 0 ? j / PILLARS : (j % n) / n, tmp);
      tgt[(RING + j) * 2] = tmp[0];
      tgt[(RING + j) * 2 + 1] = tmp[1];
    }
    for (const pt of corePts) {
      perimeter(n, pt.frac, tmp);
      pt.tx = tmp[0] * pt.radial;
      pt.ty = pt.y;
      pt.tz = tmp[1] * pt.radial;
    }
  }
  setSides(0);
  cur.set(tgt);
  for (const pt of corePts) {
    pt.lx = pt.tx;
    pt.ly = pt.ty;
    pt.lz = pt.tz;
  }

  function seg(arr, s, ax, ay, az, bx, by, bz) {
    const o = s * 6;
    arr[o] = ax;
    arr[o + 1] = ay;
    arr[o + 2] = az;
    arr[o + 3] = bx;
    arr[o + 4] = by;
    arr[o + 5] = bz;
  }

  function update(dt, implode = 0) {
    for (let i = 0; i < NV * 2; i++) {
      vel[i] += (MORPH_K * (tgt[i] - cur[i]) - MORPH_C * vel[i]) * dt;
      cur[i] += vel[i] * dt;
    }
    const arr = buffer.array;
    for (let i = 0; i < RING; i++) {
      const j = (i + 1) % RING;
      seg(arr, i, cur[i * 2], HALF_H, cur[i * 2 + 1], cur[j * 2], HALF_H, cur[j * 2 + 1]);
      seg(arr, RING + i, cur[i * 2], -HALF_H, cur[i * 2 + 1], cur[j * 2], -HALF_H, cur[j * 2 + 1]);
    }
    for (let p = 0; p < PILLARS; p++) {
      const x = cur[(RING + p) * 2];
      const z = cur[(RING + p) * 2 + 1];
      seg(arr, RING * 2 + p, x, -HALF_H, z, x, HALF_H, z);
    }
    buffer.needsUpdate = true;
    novaClock += dt;
    const targetColor = supernova ? gold : COLORS[sides];
    color.lerp(targetColor, 1 - Math.exp(-8 * dt));

    // Interior point morph + zero-G hang-time + swirling magnetic reassembly.
    const morphStep = 1 - Math.exp(-12 * dt);
    shatterFlash *= Math.exp(-2.2 * dt);
    shatterHang = Math.max(0, shatterHang - dt);
    const hangRatio = shatterHang / 0.36;
    const returnK = 0.4 + (1 - hangRatio) * 6.8;
    const drag = 1.6 + (1 - hangRatio) * 1.4;
    for (const pt of corePts) {
      pt.lx += (pt.tx - pt.lx) * morphStep;
      pt.ly += (pt.ty - pt.ly) * morphStep;
      pt.lz += (pt.tz - pt.lz) * morphStep;

      // Subtle vortex curl while scattered so particles spiral gracefully back home.
      const swirlX = -pt.sz * 2.2;
      const swirlZ = pt.sx * 2.2;
      pt.svx += (-returnK * pt.sx + swirlX - drag * pt.svx) * dt;
      pt.svy += (-returnK * pt.sy - drag * pt.svy) * dt;
      pt.svz += (-returnK * pt.sz + swirlZ - drag * pt.svz) * dt;
      pt.sx += pt.svx * dt;
      pt.sy += pt.svy * dt;
      pt.sz += pt.svz * dt;
      pt.phase += dt * (3.5 + shatterFlash * 4.0);
    }

    // Energy particle burst spring + orbital advance (accelerates inward during implosion).
    burstV += (-90 * burst - 11 * burstV) * dt;
    burst = Math.max(0, burst + burstV * dt);
    const spinBoost = 1 + burst * 2.4 + implode * 5.0 + (supernova ? 1.4 : 0);
    for (const p of particles) {
      p.theta += p.speed * spinBoost * dt;
      p.bobPhase += dt * 2.6;
    }
    for (const sw of shockwaves) {
      if (!sw.active) continue;
      sw.age += dt;
      if (sw.age >= sw.duration) {
        sw.active = false;
        sw.mesh.visible = false;
      }
    }
  }

  function spawnShockwave(head, strength, delayScale = 1, tiltOffset = 0) {
    const slot = shockwaves.find((s) => !s.active) || shockwaves[0];
    slot.active = true;
    slot.age = 0;
    slot.duration = 0.48 * delayScale;
    slot.x = head.x;
    slot.y = head.y;
    slot.baseR = Math.max(24, head.r);
    slot.maxScale = 2.4 * strength * delayScale;
    slot.color.copy(color).lerp(white, 0.25);
    slot.q.copy(head.q);
    if (tiltOffset) {
      slot.q.multiply(TMP_Q.setFromAxisAngle(TILT_AXIS, tiltOffset));
    }
  }

  /**
   * poses[0] is the current pose, poses[1..] are previous frames.
   * `motion` (0..1) controls how visible the trailing ghosts are.
   */
  function place(poses, visibility, motion, openSpread = 0, implode = 0) {
    layers.forEach((mesh, i) => {
      const f = Math.min(i * GHOST_STEP, poses.length - 1);
      const a0 = poses[Math.floor(f)];
      const a1 = poses[Math.ceil(f)];
      const k = f - Math.floor(f);
      mesh.position.set(a0.x + (a1.x - a0.x) * k, a0.y + (a1.y - a0.y) * k, 0);
      mesh.quaternion.slerpQuaternions(a0.q, a1.q, k);
      mesh.scale.setScalar(a0.r + (a1.r - a0.r) * k);
      const a = i === 0 ? visibility : visibility * motion * 0.55 * (1 - i / (GHOSTS + 1));
      mesh.visible = a > 0.01;
      // Premultiplied output: the canvas is transparent over the video.
      mesh.material.color.copy(color).multiplyScalar(a);
      mesh.material.opacity = a;
    });

    const head = poses[0];
    if (pendingShock > 0 && head) {
      spawnShockwave(head, pendingShock, 1, 0);
      if (pendingShock >= 0.9) spawnShockwave(head, pendingShock, 1.4, 0.65);
      if (pendingShock >= 1.15) spawnShockwave(head, pendingShock * 1.1, 1.85, -0.75);
      pendingShock = 0;
    }

    if (head && visibility > 0.02) {
      particlesMesh.visible = true;
      const baseR = head.r;
      const spread = (1 + burst * 0.85 + motion * 0.25) * (1 - implode * 0.62);
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const p = particles[i];
        const r = baseR * p.orbit * (spread + burst * 0.45 * p.kick);
        const c = Math.cos(p.phi);
        const o = i * 3;
        particlePos[o] = head.x + Math.cos(p.theta) * c * r;
        particlePos[o + 1] = head.y + Math.sin(p.phi + Math.sin(p.bobPhase) * 0.15) * r;
        particlePos[o + 2] = Math.sin(p.theta) * c * r;
      }
      particleGeom.attributes.position.needsUpdate = true;
      sparkColor.copy(color).lerp(white, Math.min(1, 0.35 + motion * 0.25 + implode * 0.65 + (supernova ? 0.35 : 0)));
      particleMat.color.copy(sparkColor);
      particleMat.opacity = visibility * Math.min(1, 0.45 + motion * 0.45 + Math.min(0.4, burst * 0.3) + implode * 0.55 + (supernova ? 0.25 : 0));
      particleMat.size = 11 + motion * 5 + Math.min(6, burst * 4) + implode * 5 + (supernova ? 4.5 : 0);

      coreMesh.visible = true;
      const expand = (1 + openSpread * 0.38) * (1 - implode * 0.72);
      const novaGlow = supernova ? 0.48 + 0.22 * Math.sin(novaClock * 5.5) : 0;
      const flash = Math.min(1, Math.max(shatterFlash, implode * 0.95, novaGlow));
      for (let i = 0; i < CORE_COUNT; i++) {
        const pt = corePts[i];
        TMP_V.set(pt.lx * expand + pt.sx * (1 - implode * 0.8), pt.ly * expand + pt.sy * (1 - implode * 0.8), pt.lz * expand + pt.sz * (1 - implode * 0.8))
          .applyQuaternion(head.q)
          .multiplyScalar(baseR);
        const o = i * 3;
        corePos[o] = head.x + TMP_V.x;
        corePos[o + 1] = head.y + TMP_V.y;
        corePos[o + 2] = TMP_V.z;

        const twinkle = 0.6 + 0.4 * Math.sin(pt.phase);
        coreColor.copy(color).lerp(white, Math.min(1, pt.tone + flash * 0.55 + implode * 0.6)).multiplyScalar(twinkle);
        coreCol[o] = coreColor.r;
        coreCol[o + 1] = coreColor.g;
        coreCol[o + 2] = coreColor.b;
        const speedGlow = Math.min(1.4, Math.hypot(pt.svx, pt.svy, pt.svz) * 0.08);
        coreSize[i] = pt.baseSize * (0.85 + openSpread * 0.35 + flash * 0.8 + speedGlow) * twinkle;
      }
      coreGeom.attributes.position.needsUpdate = true;
      coreGeom.attributes.color.needsUpdate = true;
      coreGeom.attributes.aSize.needsUpdate = true;
      coreMat.uniforms.uOpacity.value = visibility * (0.78 + flash * 0.22);
      coreMat.uniforms.uFlash.value = flash;
    } else {
      particlesMesh.visible = false;
      coreMesh.visible = false;
    }

    for (const sw of shockwaves) {
      if (!sw.active) continue;
      const t = Math.min(1, sw.age / sw.duration);
      const ease = 1 - Math.pow(1 - t, 3);
      const fade = Math.pow(1 - t, 1.8) * Math.max(0.25, visibility);
      sw.mesh.visible = fade > 0.01;
      sw.mesh.position.set(sw.x, sw.y, 0);
      sw.mesh.quaternion.copy(sw.q);
      sw.mesh.scale.setScalar(sw.baseR * (0.75 + sw.maxScale * ease));
      sw.mesh.material.color.copy(sw.color).multiplyScalar(fade);
      sw.mesh.material.opacity = fade;
    }
  }

  function resize(w, h) {
    for (const mesh of layers) mesh.material.resolution.set(w, h);
    for (const sw of shockwaves) sw.mesh.material.resolution.set(w, h);
    coreMat.uniforms.uScale.value = calcPointScale(h);
  }

  function setVisible(visible) {
    if (visible) return;
    for (const mesh of layers) mesh.visible = false;
    particlesMesh.visible = false;
    coreMesh.visible = false;
    for (const sw of shockwaves) {
      sw.active = false;
      sw.mesh.visible = false;
    }
  }

  function setSupernova(enabled) {
    supernova = Boolean(enabled);
  }

  function reset() {
    supernova = false;
    novaClock = 0;
    burst = burstV = shatterFlash = shatterHang = pendingShock = 0;
    for (const pt of corePts) {
      pt.sx = pt.sy = pt.sz = pt.svx = pt.svy = pt.svz = 0;
    }
    setVisible(false);
  }

  return { setSides, setSupernova, triggerBurst, triggerShatter, update, place, resize, setVisible, reset, color, ghosts: GHOSTS };
}
