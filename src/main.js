import * as THREE from 'three';
import { createFigure } from './figure.js';
import { createHandHud } from './handHud.js';
import { startTracking } from './hands.js';
import { clamp, smoothstep } from './filters.js';

const CFG = {
  hover: 2.3, // figure hovers this many palm lengths above the palm centre
  radius: 0.8, // figure radius in palm lengths at scale 1
  followK: 180, // position spring: stiff enough to feel responsive...
  followC: 16, // ...underdamped enough to trail and overshoot a little
  gravity: 1400, // px/s^2, pulls an unpinned figure down once the lead hand is gone
  scaleMin: 0.35,
  scaleMax: 3.2,
  idleSpin: 0.9, // rad/s
  spinFriction: 0.7,
  spinGain: 0.84,
  maxBlur: 6,
  maxShapes: 6,
  pinHoldSec: 0.42,
  edgeDeleteMargin: 44,
};

const video = document.getElementById('cam');
const sceneCanvas = document.getElementById('scene');
const skeleton = document.getElementById('skeleton');
const statusEl = document.getElementById('status');
const hud = document.getElementById('hud');
const clearBtn = document.getElementById('clear-btn');
const sk = skeleton.getContext('2d');
const renderHandHud = createHandHud(sk);

const view = { W: innerWidth, H: innerHeight };
const renderer = new THREE.WebGLRenderer({ canvas: sceneCanvas, alpha: true, antialias: true });
renderer.setClearColor(0x000000, 0);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, 1, 1, 10000);

const IDENTITY_Q = new THREE.Quaternion();
const qTilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.5);
const dq = new THREE.Quaternion();
const axis = new THREE.Vector3();
const euler = new THREE.Euler();
const Z = new THREE.Vector3(0, 0, 1);
const Y = new THREE.Vector3(0, 1, 0);

// --- multi-shape pool & state -----------------------------------------------
const shapes = [];
const freePool = [];
let activeShape = null;
let grabbedShape = null;
let hoveredShape = null;
let deleteTarget = null;
let prevDeleteTarget = null;
let leftFistCount = 0;
let leftFistTimer = 0;
let leftWasFist = false;
let controlAll = false;
const prevAllMid = { x: 0, y: 0 };
let prevAllDist = 100;
let prevAllAng = 0;
const grabOffset = { x: 0, y: 0 };
let pinchCharge = 0;
let pinLockedUntilRelease = false;

let leadWasOpen = false;
let toolWasOpen = false;
let shatterCooldown = 0;
let openSpread = 0;
let implode = 0;
let clapCharged = false;
let apartTimer = 0;
let supernovaCooldown = 0;
let supernovaWave = null;
let clusterInfo = null;

function acquireShape() {
  const s = freePool.pop() || {
    figure: createFigure(scene),
    pos: { x: view.W / 2, y: view.H / 2 },
    vel: { x: 0, y: 0 },
    radius: 90,
    scale: 1,
    scaleV: 0,
    scaleTarget: 1,
    pop: 1,
    popV: 0,
    visibility: 0,
    appeared: false,
    pulse: 0,
    blur: 0,
    sides: -1,
    spinY: 0,
    omega: new THREE.Vector3(),
    qUser: new THREE.Quaternion(),
    qSpin: new THREE.Quaternion(),
    qBank: new THREE.Quaternion(),
    poses: [],
    pinned: false,
    supernova: false,
    deleting: 0,
    rotReset: 0,
  };
  s.pos.x = view.W / 2;
  s.pos.y = view.H / 2;
  s.vel.x = s.vel.y = 0;
  s.radius = 90;
  s.scale = s.scaleTarget = 1;
  s.scaleV = 0;
  s.pop = 0.3;
  s.popV = 0;
  s.visibility = 0;
  s.appeared = false;
  s.pulse = 0;
  s.blur = 0;
  s.sides = -1;
  s.spinY = 0;
  s.omega.set(0, 0, 0);
  s.qUser.copy(IDENTITY_Q);
  s.qSpin.copy(IDENTITY_Q);
  s.qBank.copy(IDENTITY_Q);
  s.poses.length = 0;
  s.pinned = false;
  s.supernova = false;
  s.deleting = 0;
  s.rotReset = 0;
  s.figure.reset();
  shapes.push(s);
  return s;
}

function removeShape(s) {
  const idx = shapes.indexOf(s);
  if (idx >= 0) shapes.splice(idx, 1);
  s.figure.setVisible(false);
  freePool.push(s);
}

function startDeleteShape(s) {
  if (!s || s.deleting > 0) return;
  if (s === grabbedShape) grabbedShape = null;
  if (s === activeShape) activeShape = null;
  s.pinned = false;
  s.deleting = 0.38;
  s.pulse = 1.4;
  s.figure.triggerShatter(1.65);
}

function clearPinnedShapes() {
  for (let i = shapes.length - 1; i >= 0; i--) {
    if (shapes[i].pinned || shapes[i] === grabbedShape) {
      if (shapes[i] === grabbedShape) grabbedShape = null;
      removeShape(shapes[i]);
    }
  }
  hoveredShape = null;
  if (!activeShape && shapes.length < CFG.maxShapes) activeShape = acquireShape();
}

clearBtn.addEventListener('click', clearPinnedShapes);
addEventListener('keydown', (e) => {
  if (e.key === 'c' || e.key === 'C' || e.key === 'Delete' || e.key === 'Backspace') {
    clearPinnedShapes();
  }
});

activeShape = acquireShape();

function resize() {
  view.W = innerWidth;
  view.H = innerHeight;
  const dpr = Math.min(devicePixelRatio, 2);
  renderer.setPixelRatio(dpr);
  renderer.setSize(view.W, view.H, false);
  skeleton.width = view.W * dpr;
  skeleton.height = view.H * dpr;
  sk.setTransform(dpr, 0, 0, dpr, 0, 0);
  // Camera distance is chosen so that 1 world unit == 1 CSS pixel on the z = 0 plane.
  camera.aspect = view.W / view.H;
  camera.position.set(view.W / 2, -view.H / 2, view.H / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  camera.updateProjectionMatrix();
  for (const s of shapes) s.figure.resize(view.W, view.H);
  for (const s of freePool) s.figure.resize(view.W, view.H);
}
addEventListener('resize', resize);
resize();

function nearEdge(pos, margin = CFG.edgeDeleteMargin) {
  return pos.x < margin || pos.x > view.W - margin || pos.y < margin || pos.y > view.H - margin;
}

function isInDeleteZone(s) {
  if (!s) return false;
  return nearEdge(s.pos) || (Math.hypot(s.vel.x, s.vel.y) > 1350 && nearEdge(s.pos, 115));
}

function stepShapePhysics(s, dt, localImplode) {
  s.scaleV += (320 * (s.scaleTarget - s.scale) - 20 * s.scaleV) * dt;
  s.scale += s.scaleV * dt;
  s.popV += (260 * (1 - s.pop) - 14 * s.popV) * dt;
  s.pop += s.popV * dt;

  if (s.rotReset > 0) {
    s.rotReset = Math.max(0, s.rotReset - dt);
    s.qUser.slerp(IDENTITY_Q, 1 - Math.exp(-14 * dt));
    if (s.rotReset === 0) s.qUser.copy(IDENTITY_Q);
  }
  s.omega.clampLength(0, 21).multiplyScalar(Math.exp(-(s.pinned ? 3 : CFG.spinFriction) * dt));
  const angle = s.omega.length() * dt;
  if (angle > 1e-6) s.qUser.premultiply(dq.setFromAxisAngle(axis.copy(s.omega).normalize(), angle)).normalize();
  s.spinY += CFG.idleSpin * (s.pinned ? 0.45 : 1) * dt;
  s.qSpin.setFromAxisAngle(Y, s.spinY);
  s.qBank.setFromEuler(euler.set(clamp(s.vel.y * 0.00045, -0.5, 0.5), 0, clamp(s.vel.x * 0.00045, -0.5, 0.5)));

  s.figure.update(dt, localImplode);
  s.pulse *= Math.exp(-5 * dt);
}

function applyToolTo(s, tool, dt) {
  if (!s || !tool?.fresh) return;
  s.scaleTarget = CFG.scaleMin + (CFG.scaleMax - CFG.scaleMin) * tool.open;
  const steady = 1 - smoothstep(1, 2.5, Math.abs(tool.openRate));
  const r = Math.max(40, s.radius * s.scale);
  const wSwipe = smoothstep(150, 900, Math.hypot(tool.vx, tool.vy)) * steady;
  const kSwipe = 1 - Math.exp(-14 * wSwipe * dt);
  s.omega.x += ((tool.vy / r) * CFG.spinGain - s.omega.x) * kSwipe;
  s.omega.y += ((tool.vx / r) * CFG.spinGain - s.omega.y) * kSwipe;
  const kTwist = 1 - Math.exp(-14 * smoothstep(1, 5, Math.abs(tool.twist)) * steady * dt);
  s.omega.z += (-tool.twist * CFG.spinGain - s.omega.z) * kTwist;
}

function applyFingersTo(s, fingers) {
  if (!s || fingers === s.sides) return;
  const first = s.sides < 0;
  s.sides = fingers;
  s.figure.setSides(fingers);
  if (!first) {
    s.pulse = 1;
    s.popV += 5;
    s.omega.y += 5;
    s.figure.triggerBurst(1);
  }
}

function findCluster() {
  const live = shapes.filter((s) => s.deleting === 0 && s.visibility > 0.35);
  if (live.length < 2) return null;
  const visited = new Set();
  let best = [];
  for (let i = 0; i < live.length; i++) {
    if (visited.has(live[i])) continue;
    const comp = [live[i]];
    visited.add(live[i]);
    for (let k = 0; k < comp.length; k++) {
      const a = comp[k];
      for (const b of live) {
        if (visited.has(b)) continue;
        const limit = (a.radius * a.scale + b.radius * b.scale) * 1.3;
        if (Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y) < limit) {
          visited.add(b);
          comp.push(b);
        }
      }
    }
    if (comp.length > best.length) best = comp;
  }
  if (best.length < 2) return null;
  let cx = 0;
  let cy = 0;
  for (const s of best) {
    cx += s.pos.x;
    cy += s.pos.y;
  }
  cx /= best.length;
  cy /= best.length;
  let r = 60;
  for (const s of best) {
    r = Math.max(r, Math.hypot(s.pos.x - cx, s.pos.y - cy) + s.radius * s.scale);
  }
  return { members: best, cx, cy, r };
}

function triggerSupernova(cluster, canSpawnActive) {
  const survivor = cluster.members.find((s) => s.pinned) || cluster.members[0];
  for (const s of cluster.members) {
    if (s === survivor) continue;
    if (s === grabbedShape) grabbedShape = null;
    if (s === activeShape) activeShape = null;
    removeShape(s);
  }
  if (survivor === grabbedShape) grabbedShape = null;
  if (survivor === activeShape) activeShape = null;
  survivor.pos.x = cluster.cx;
  survivor.pos.y = cluster.cy;
  survivor.vel.x = survivor.vel.y = 0;
  survivor.pinned = true;
  survivor.supernova = true;
  survivor.scaleTarget = clamp(survivor.scaleTarget * 1.45, 1.45, CFG.scaleMax);
  survivor.scale = Math.max(survivor.scale, survivor.scaleTarget * 0.72);
  survivor.pop = 0.5;
  survivor.popV = 12;
  survivor.pulse = 2.0;
  survivor.omega.set(1.5, 9, 2.5);
  survivor.figure.setSupernova(true);
  survivor.figure.triggerShatter(2.4);
  supernovaWave = { x: cluster.cx, y: cluster.cy, age: 0, duration: 0.95 };
  if (!activeShape && canSpawnActive && shapes.length < CFG.maxShapes) {
    activeShape = acquireShape();
  }
}

function step(input, dt, t) {
  const { lead, tool } = input;
  shatterCooldown = Math.max(0, shatterCooldown - dt);
  supernovaCooldown = Math.max(0, supernovaCooldown - dt);
  apartTimer = Math.max(0, apartTimer - dt);
  if (supernovaWave) {
    supernovaWave.age += dt;
    if (supernovaWave.age >= supernovaWave.duration) supernovaWave = null;
  }

  // Advance any shapes playing their shatter-delete dissolve animation.
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    if (s.deleting > 0) {
      s.deleting -= dt;
      s.visibility = Math.max(0, s.deleting / 0.38);
      if (s.deleting <= 0) removeShape(s);
    }
  }

  // Identify physical Left & Right hands regardless of entry order.
  const handsList = [lead, tool].filter(Boolean);
  const rightHand = handsList.find((h) => h.side === 'Right') || null;
  const leftHand = handsList.find((h) => h.side === 'Left') || null;

  // Cluster + Clap Supernova: gather >= 2 shapes together and clap palms to fuse into a Supernova.
  clusterInfo = findCluster();
  if (lead && tool?.x != null) {
    const handDist = Math.hypot(lead.x - tool.x, lead.y - tool.y);
    const avgSize = (lead.size + (tool.size || lead.size)) * 0.5;
    if (handDist > avgSize * 1.35) apartTimer = 1.4;
    if (clusterInfo && apartTimer > 0 && handDist < avgSize * 0.92 && supernovaCooldown <= 0) {
      apartTimer = 0;
      supernovaCooldown = 1.2;
      controlAll = false;
      clapCharged = false;
      implode = 0;
      triggerSupernova(clusterInfo, !lead.pinching);
      clusterInfo = null;
    }
  }

  // Control-All Mode: holding 5 open fingers on BOTH hands controls all shapes together.
  const isControlAll =
    Boolean(lead && tool && lead.fingers === 5 && tool.fingers === 5 && !lead.pinching && !tool.pinching) &&
    shapes.length > 0;
  if (isControlAll) {
    const midX = (lead.x + tool.x) * 0.5;
    const midY = (lead.y + tool.y) * 0.5;
    const dist = Math.max(40, Math.hypot(lead.x - tool.x, lead.y - tool.y));
    const ang = Math.atan2(tool.y - lead.y, tool.x - lead.x);
    if (!controlAll) {
      controlAll = true;
      prevAllMid.x = midX;
      prevAllMid.y = midY;
      prevAllDist = dist;
      prevAllAng = ang;
    } else {
      const dx = midX - prevAllMid.x;
      const dy = midY - prevAllMid.y;
      const scaleFactor = clamp(dist / prevAllDist, 0.9, 1.1);
      const dAng = Math.atan2(Math.sin(ang - prevAllAng), Math.cos(ang - prevAllAng));
      const cosA = Math.cos(dAng);
      const sinA = Math.sin(dAng);
      for (const s of shapes) {
        if (s.deleting > 0) continue;
        const rx = s.pos.x - midX;
        const ry = s.pos.y - midY;
        const nx = rx * cosA - ry * sinA;
        const ny = rx * sinA + ry * cosA;
        s.pos.x = midX + nx * scaleFactor + dx;
        s.pos.y = midY + ny * scaleFactor + dy;
        s.vel.x = clamp((dx / Math.max(dt, 1e-3)) * 0.35, -700, 700);
        s.vel.y = clamp((dy / Math.max(dt, 1e-3)) * 0.35, -700, 700);
        s.scaleTarget = clamp(s.scaleTarget * scaleFactor, CFG.scaleMin, CFG.scaleMax);
        if (Math.abs(dAng) > 1e-4) s.qUser.premultiply(dq.setFromAxisAngle(Z, -dAng)).normalize();
      }
      prevAllMid.x = midX;
      prevAllMid.y = midY;
      prevAllDist = dist;
      prevAllAng = ang;
    }
    pinchCharge = 0;
    hoveredShape = null;
    deleteTarget = null;
    leftFistCount = 0;
    leftFistTimer = 0;
    shatterCooldown = Math.max(shatterCooldown, 0.25);
  } else {
    if (controlAll) {
      controlAll = false;
      for (const s of shapes) {
        if (s.pinned) s.vel.x = s.vel.y = 0;
      }
    }
  }

  if (!controlAll && lead) {
    hoveredShape = null;
    if (!grabbedShape && lead.pinchX != null) {
      let bestDist = Infinity;
      for (const s of shapes) {
        if (!s.pinned || s.deleting > 0) continue;
        const d = Math.hypot(lead.pinchX - s.pos.x, lead.pinchY - s.pos.y);
        const reach = Math.max(72, s.radius * s.scale * 1.45);
        if (d < reach && d < bestDist) {
          bestDist = d;
          hoveredShape = s;
        }
      }
    }

    if (!lead.pinching) {
      pinLockedUntilRelease = false;
      pinchCharge = Math.max(0, pinchCharge - dt * 4);
      if (grabbedShape) {
        if (isInDeleteZone(grabbedShape)) {
          startDeleteShape(grabbedShape);
        } else {
          grabbedShape.pinned = true;
          grabbedShape.vel.x = grabbedShape.vel.y = 0;
          grabbedShape.pulse = 0.85;
          grabbedShape.popV += 3.5;
          grabbedShape.figure.triggerBurst(0.7);
        }
        grabbedShape = null;
      }
      if (!activeShape && shapes.length < CFG.maxShapes) {
        activeShape = acquireShape();
      }
    } else {
      if (!grabbedShape && !pinLockedUntilRelease) {
        if (hoveredShape) {
          grabbedShape = hoveredShape;
          hoveredShape = null;
          grabbedShape.pinned = false;
          grabOffset.x = grabbedShape.pos.x - lead.pinchX;
          grabOffset.y = grabbedShape.pos.y - lead.pinchY;
          pinchCharge = 0;
          grabbedShape.popV += 3;
          grabbedShape.figure.triggerBurst(0.5);
        } else if (activeShape && activeShape.visibility > 0.25) {
          pinchCharge = Math.min(1, pinchCharge + dt / CFG.pinHoldSec);
          if (pinchCharge >= 1) {
            activeShape.pinned = true;
            activeShape.vel.x = activeShape.vel.y = 0;
            activeShape.pulse = 1;
            activeShape.popV += 5;
            activeShape.figure.triggerBurst(1.1);
            activeShape = shapes.length < CFG.maxShapes ? acquireShape() : null;
            pinchCharge = 0;
            pinLockedUntilRelease = true;
          }
        }
      }
    }
  } else if (!lead) {
    hoveredShape = null;
    pinchCharge = 0;
    pinLockedUntilRelease = false;
    if (grabbedShape) {
      grabbedShape.pinned = true;
      grabbedShape.vel.x = grabbedShape.vel.y = 0;
      grabbedShape = null;
    }
  }

  // Right-hand pinch on an object + Left-hand 2x fist = delete that object.
  deleteTarget = null;
  if (!controlAll && rightHand?.pinching) {
    if (rightHand === lead && grabbedShape && grabbedShape.deleting === 0) {
      deleteTarget = grabbedShape;
    } else if (rightHand.pinchX != null) {
      let bestDist = Infinity;
      for (const s of shapes) {
        if (s.deleting > 0) continue;
        if (!s.pinned && s !== grabbedShape) continue;
        const d = Math.hypot(rightHand.pinchX - s.pos.x, rightHand.pinchY - s.pos.y);
        const reach = Math.max(76, s.radius * s.scale * 1.45);
        if (d < reach && d < bestDist) {
          bestDist = d;
          deleteTarget = s;
        }
      }
    }
  }

  if (deleteTarget && leftHand) {
    if (deleteTarget !== prevDeleteTarget) {
      leftFistCount = 0;
      leftFistTimer = 0;
    }
    if (leftFistTimer > 0) {
      leftFistTimer = Math.max(0, leftFistTimer - dt);
      if (leftFistTimer === 0) leftFistCount = 0;
    }
    const isFist = Boolean(leftHand.fist);
    if (isFist && !leftWasFist) {
      leftFistCount += 1;
      leftFistTimer = 1.6;
      if (leftFistCount === 1) {
        deleteTarget.pulse = 0.7;
        deleteTarget.figure.triggerBurst(0.55);
      } else if (leftFistCount >= 2) {
        startDeleteShape(deleteTarget);
        deleteTarget = null;
        leftFistCount = 0;
        leftFistTimer = 0;
      }
    }
    leftWasFist = isFist;
  } else {
    leftFistCount = 0;
    leftFistTimer = 0;
    leftWasFist = leftHand ? Boolean(leftHand.fist) : false;
  }
  prevDeleteTarget = deleteTarget;

  const target = grabbedShape || activeShape;

  // Update lead hand motion & finger morphing (unless Control-All is driving all shapes).
  if (!controlAll && lead) {
    if (grabbedShape) {
      const tx = lead.pinchX + grabOffset.x;
      const ty = lead.pinchY + grabOffset.y;
      grabbedShape.vel.x += (CFG.followK * 1.4 * (tx - grabbedShape.pos.x) - CFG.followC * 1.2 * grabbedShape.vel.x) * dt;
      grabbedShape.vel.y += (CFG.followK * 1.4 * (ty - grabbedShape.pos.y) - CFG.followC * 1.2 * grabbedShape.vel.y) * dt;
      grabbedShape.pos.x += grabbedShape.vel.x * dt;
      grabbedShape.pos.y += grabbedShape.vel.y * dt;
      grabbedShape.visibility += (1 - grabbedShape.visibility) * (1 - Math.exp(-8 * dt));
    }

    if (activeShape) {
      activeShape.radius += (lead.size * CFG.radius - activeShape.radius) * (1 - Math.exp(-10 * dt));
      const tx = (lead.tipX ?? lead.x) + Math.cos(t * 1.7) * lead.size * 0.025;
      const ty = (lead.tipY ?? lead.y) + Math.sin(t * 2.3) * lead.size * 0.025;
      if (activeShape.visibility < 0.05 && !grabbedShape) {
        activeShape.pos.x = tx;
        activeShape.pos.y = ty;
        activeShape.vel.x = activeShape.vel.y = 0;
        activeShape.pop = 0.3;
      }
      if (!activeShape.appeared && !grabbedShape) {
        activeShape.appeared = true;
        activeShape.figure.triggerBurst(0.75);
      }
      activeShape.vel.x += (CFG.followK * (tx - activeShape.pos.x) - CFG.followC * activeShape.vel.x) * dt;
      activeShape.vel.y += (CFG.followK * (ty - activeShape.pos.y) - CFG.followC * activeShape.vel.y) * dt;
      activeShape.pos.x += activeShape.vel.x * dt;
      activeShape.pos.y += activeShape.vel.y * dt;
      if (grabbedShape) {
        activeShape.visibility *= Math.exp(-14 * dt);
      } else {
        activeShape.visibility += (1 - activeShape.visibility) * (1 - Math.exp(-8 * dt));
      }
      if (!grabbedShape && !lead.pinching && pinchCharge < 0.05 && !(deleteTarget && leftHand === lead)) {
        applyFingersTo(activeShape, lead.fingers);
      }
    }

    const leadOpen = lead.fingers === 5 ? 1 : clamp(lead.open ?? 0, 0, 1);
    const isLeadOpen = lead.fingers === 5 || leadOpen > 0.78;
    if (lead.pinching || lead.pinchLocked || (deleteTarget && leftHand === lead)) {
      shatterCooldown = Math.max(shatterCooldown, 0.3);
    } else if (((!leadWasOpen && isLeadOpen) || ((lead.openRate ?? 0) > 1.8 && leadOpen > 0.7)) && shatterCooldown <= 0 && target) {
      target.figure.triggerShatter(1.35);
      target.pulse = Math.max(target.pulse, 1.2);
      target.popV += 4.5;
      shatterCooldown = 0.45;
    }
    leadWasOpen = isLeadOpen;
    openSpread += (Math.max(leadOpen, tool?.fresh ? tool.open : 0) - openSpread) * (1 - Math.exp(-8 * dt));
  } else if (!lead) {
    if (activeShape) {
      activeShape.vel.y += CFG.gravity * dt;
      activeShape.pos.x += activeShape.vel.x * dt;
      activeShape.pos.y += activeShape.vel.y * dt;
      activeShape.visibility *= Math.exp(-4 * dt);
      if (activeShape.visibility < 0.02) activeShape.appeared = false;
    }
    leadWasOpen = false;
    openSpread *= Math.exp(-6 * dt);
  }

  if (!controlAll && tool?.fresh && !(deleteTarget && rightHand === tool)) {
    const isToolOpen = tool.open > 0.82;
    if (((!toolWasOpen && isToolOpen && tool.openRate > 0.9) || (tool.openRate > 2.2 && tool.open > 0.72)) && shatterCooldown <= 0 && target) {
      target.figure.triggerShatter(1.45);
      target.pulse = Math.max(target.pulse, 1.2);
      target.popV += 4.5;
      shatterCooldown = 0.45;
    }
    toolWasOpen = isToolOpen;
    applyToolTo(target, tool, dt);
  } else if (!tool) {
    toolWasOpen = false;
  }

  // Two-Hand Clap / Implosion (disabled while both hands are open 5 fingers in Control-All mode).
  let closeness = 0;
  if (!controlAll && lead && tool?.x != null && !deleteTarget) {
    const handDist = Math.hypot(lead.x - tool.x, lead.y - tool.y);
    const avgSize = (lead.size + (tool.size || lead.size)) * 0.5;
    closeness = clamp(1 - (handDist - avgSize * 0.72) / Math.max(20, avgSize * 0.78), 0, 1);
    if (implode > 0.55) clapCharged = true;
    if (clapCharged && closeness < 0.24) {
      clapCharged = false;
      const targets = target ? [target] : shapes;
      for (const s of targets) {
        s.omega.set(0, 0, 0);
        s.rotReset = 0.45;
        s.figure.triggerShatter(1.75);
        s.pulse = 1.4;
        s.popV += 6;
      }
      shatterCooldown = 0.45;
    }
  } else {
    clapCharged = false;
  }
  implode += (closeness - implode) * (1 - Math.exp(-12 * dt));

  for (const s of shapes) {
    if (s.deleting > 0) {
      stepShapePhysics(s, dt, 0);
    } else if (s.pinned && !controlAll) {
      s.vel.x = s.vel.y = 0;
      s.visibility += (1 - s.visibility) * (1 - Math.exp(-8 * dt));
      stepShapePhysics(s, dt, 0);
    } else {
      const isTarget = controlAll || s === target;
      stepShapePhysics(s, dt, isTarget ? implode : 0);
    }
  }
}

// Once per rendered frame: record poses for ghost trails and set blur/glow.
function present(dt) {
  const target = grabbedShape || activeShape;
  for (const s of shapes) {
    const speed = Math.hypot(s.vel.x, s.vel.y);
    const spin = s.omega.length();
    const isTarget = s === target;
    const localImplode = isTarget ? implode : 0;
    const localSpread = isTarget ? openSpread : 0;
    const pose = s.poses.length > s.figure.ghosts ? s.poses.pop() : { q: new THREE.Quaternion() };
    pose.x = s.pos.x;
    pose.y = -s.pos.y;
    pose.r = Math.max(1, s.radius * s.scale * s.pop * (1 - localImplode * 0.22));
    pose.q.copy(s.qBank).multiply(s.qUser).multiply(qTilt).multiply(s.qSpin);
    s.poses.unshift(pose);
    s.figure.place(s.poses, s.visibility, clamp(speed / 700 + spin / 8 + s.pulse, 0, 1), localSpread, localImplode);
  }

  const focus = target || shapes[0];
  if (focus) {
    const speed = Math.hypot(focus.vel.x, focus.vel.y);
    const spin = focus.omega.length();
    const blurTarget = clamp(speed / 450 + spin * 0.35 + Math.abs(focus.scaleV) * 0.5 + focus.pulse * 4, 0, CFG.maxBlur);
    focus.blur += (blurTarget - focus.blur) * (1 - Math.exp(-18 * dt));
    const glow = `drop-shadow(0 0 12px #${focus.figure.color.getHexString()})`;
    sceneCanvas.style.filter = focus.blur > 0.25 ? `blur(${focus.blur.toFixed(2)}px) ${glow}` : glow;
  }
}

// --- input ------------------------------------------------------------------
// `?demo` drives the figure with a synthetic hand, to check rendering without a camera.
function demoInput(t) {
  const fast = Math.sin(t * 0.5) > 0.3 ? 2 : 0.6;
  const fingers = Math.floor(t / 2) % 6;
  const x = view.W / 2 + Math.sin(t * 1.1 * fast) * view.W * 0.25;
  const y = view.H * 0.7 + Math.cos(t * 0.8) * view.H * 0.08;
  return {
    lead: {
      x,
      y,
      tipX: x,
      tipY: y - 160,
      size: 110,
      side: 'Left',
      fingers,
      rawFingers: fingers,
      fist: fingers === 0,
      open: fingers === 5 ? 0.95 : 0.35 + fingers * 0.08,
      openRate: 0,
      pinchX: x,
      pinchY: y,
      pinching: false,
      pinchLocked: false,
      pinchRatio: 0.8,
    },
    tool: t % 12 > 6 && {
      x: view.W * 0.72 + Math.cos(t * 1.2) * view.W * 0.1,
      y: view.H * 0.68 + Math.sin(t * 1.4) * view.H * 0.08,
      size: 100,
      side: 'Right',
      fingers: 4,
      rawFingers: 4,
      fist: false,
      open: 0.5 + 0.5 * Math.sin(t * 1.5),
      openRate: 0.75 * Math.cos(t * 1.5),
      pinchX: view.W * 0.72,
      pinchY: view.H * 0.68,
      pinching: false,
      pinchLocked: false,
      pinchRatio: 0.8,
      vx: 700 * Math.sin(t * 2),
      vy: 0,
      twist: 0,
      fresh: true,
    },
    hands: [],
  };
}

async function openCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } },
  });
  video.srcObject = stream;
  await video.play();
}

async function main() {
  let read;
  if (new URLSearchParams(location.search).has('demo')) {
    read = (now) => demoInput(now / 1000);
  } else {
    const [, tracker] = await Promise.all([openCamera(), startTracking(video, view)]);
    read = tracker.read;
  }

  let last = performance.now();
  let fps = 60;
  let frame = 0;
  function loop(now) {
    requestAnimationFrame(loop);
    const rawDt = (now - last) / 1000;
    last = now;
    const input = read(now);
    // Substeps keep the springs stable when a frame is dropped.
    const dt = Math.min(rawDt, 0.05);
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    for (let i = 0; i < n; i++) step(input, dt / n, now / 1000 - dt + ((i + 1) * dt) / n);
    present(dt);
    renderer.render(scene, camera);

    const pinnedList = shapes.filter((s) => s.pinned && s.deleting === 0);
    renderHandHud(input, view, now / 1000, {
      activePos: activeShape && activeShape.visibility > 0.05 ? activeShape.pos : null,
      allShapes: shapes.filter((s) => s.deleting === 0 && s.visibility > 0.05),
      pinnedList,
      hovered: hoveredShape,
      grabbed: grabbedShape,
      deleteTarget,
      leftFistCount,
      controlAll,
      clusterInfo,
      supernovaWave,
      deleteZone: isInDeleteZone(grabbedShape),
      pinchCharge,
      implode,
    });

    fps += (1 / Math.max(rawDt, 1e-3) - fps) * 0.05;
    if (frame++ % 10 === 0) {
      const pinnedCount = pinnedList.length;
      const target = grabbedShape || activeShape;
      statusEl.style.opacity = input.lead || pinnedCount > 0 ? 0 : 1;
      statusEl.textContent = 'Show your hand in frame';
      clearBtn.hidden = pinnedCount === 0 && !grabbedShape;
      const modeLabel = controlAll
        ? 'CONTROL ALL'
        : deleteTarget
          ? `delete ${leftFistCount}/2`
          : grabbedShape
            ? 'grabbed'
            : `lead hand: ${input.lead ? input.lead.fingers : '-'}`;
      hud.textContent = input.lead
        ? `shapes: ${shapes.length}/${CFG.maxShapes} · ${modeLabel} · second hand: ${input.tool && target ? `scale ×${target.scale.toFixed(2)}` : 'none'} · ${fps.toFixed(0)} fps`
        : `${pinnedCount ? `pinned: ${pinnedCount}/${CFG.maxShapes} · ` : ''}${fps.toFixed(0)} fps`;
    }
  }
  requestAnimationFrame(loop);
}

main().catch((err) => {
  console.error(err);
  statusEl.style.opacity = 1;
  statusEl.textContent =
    err.name === 'NotAllowedError'
      ? 'Camera access denied. Allow camera access for this page and reload.'
      : `Failed to start: ${err.message}`;
});
