const BONES = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11],
  [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];
const TIPS = [4, 8, 12, 16, 20];
const TRAIL_LEN = 10;

const LEAD_RGB = '125, 249, 255';
const TOOL_RGB = '255, 107, 214';

function palmCenter(pts) {
  const idx = [0, 5, 9, 13, 17];
  let x = 0;
  let y = 0;
  for (const i of idx) {
    x += pts[i].x;
    y += pts[i].y;
  }
  return { x: x / idx.length, y: y / idx.length };
}

function drawReticle(ctx, x, y, r, rgb, t, dir, gauge = null) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = `rgba(${rgb}, 0.55)`;
  ctx.lineWidth = 1.25;

  // Rotating segmented outer ring.
  const a0 = t * 1.4 * dir;
  for (let i = 0; i < 3; i++) {
    const start = a0 + (i * Math.PI * 2) / 3;
    ctx.beginPath();
    ctx.arc(0, 0, r, start, start + Math.PI * 0.38);
    ctx.stroke();
  }

  // Counter-rotating inner ticks.
  const a1 = -t * 2.1 * dir;
  ctx.strokeStyle = `rgba(${rgb}, 0.35)`;
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const ang = a1 + (i * Math.PI) / 2;
    ctx.moveTo(Math.cos(ang) * (r * 0.65), Math.sin(ang) * (r * 0.65));
    ctx.lineTo(Math.cos(ang) * (r * 0.8), Math.sin(ang) * (r * 0.8));
  }
  ctx.stroke();

  // Optional openness arc gauge for the tool hand.
  if (gauge !== null) {
    ctx.strokeStyle = `rgba(${rgb}, 0.85)`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.18, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0.04, gauge));
    ctx.stroke();
  }
  ctx.restore();
}

function drawPlasmaArc(ctx, ax, ay, bx, by, t, amplitude, rgb, phaseShift, width = 1.6) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (len < 8) return;
  const nx = -dy / len;
  const ny = dx / len;
  const steps = 24;

  ctx.save();
  ctx.strokeStyle = `rgba(${rgb}, 0.72)`;
  ctx.shadowColor = `rgba(${rgb}, 0.9)`;
  ctx.shadowBlur = 10;
  ctx.lineWidth = width;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const env = Math.sin(u * Math.PI);
    const wave =
      Math.sin(u * 11 - t * 14 + phaseShift) * 0.65 +
      Math.sin(u * 23 + t * 19 - phaseShift) * 0.35;
    const off = env * amplitude * wave;
    const px = ax + dx * u + nx * off;
    const py = ay + dy * u + ny * off;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();
}

function drawTether(ctx, ax, ay, bx, by, rgb, t) {
  ctx.save();
  ctx.strokeStyle = `rgba(${rgb}, 0.28)`;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 6]);
  ctx.lineDashOffset = -t * 36;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.stroke();
  ctx.restore();
}

/**
 * Creates a Cyberpunk Hand HUD & dual-hand plasma renderer on a 2D canvas.
 */
export function createHandHud(ctx) {
  const trails = [[], []];

  function updateTrail(slot, pts, maxJump) {
    if (!pts) {
      trails[slot].length = 0;
      return;
    }
    const sample = TIPS.map((i) => ({ x: pts[i].x, y: pts[i].y }));
    const list = trails[slot];
    if (list.length > 0) {
      const prev = list[list.length - 1];
      if (Math.hypot(sample[1].x - prev[1].x, sample[1].y - prev[1].y) > maxJump) {
        list.length = 0;
      }
    }
    list.push(sample);
    if (list.length > TRAIL_LEN) list.shift();
  }

  function drawTrail(slot, rgb) {
    const list = trails[slot];
    if (list.length < 2) return;
    ctx.save();
    ctx.lineCap = 'round';
    for (let tip = 0; tip < TIPS.length; tip++) {
      for (let i = 1; i < list.length; i++) {
        const a = list[i - 1][tip];
        const b = list[i][tip];
        const alpha = (i / list.length) * 0.45;
        ctx.strokeStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.lineWidth = (i / list.length) * 2.2;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function drawSkeleton(pts, rgb) {
    ctx.save();
    ctx.strokeStyle = `rgba(${rgb}, 0.5)`;
    ctx.fillStyle = `rgba(${rgb}, 0.85)`;
    ctx.shadowColor = `rgba(${rgb}, 0.75)`;
    ctx.shadowBlur = 7;
    ctx.lineWidth = 1.2;

    ctx.beginPath();
    for (const [a, b] of BONES) {
      ctx.moveTo(pts[a].x, pts[a].y);
      ctx.lineTo(pts[b].x, pts[b].y);
    }
    ctx.stroke();

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      ctx.beginPath();
      ctx.arc(p.x, p.y, TIPS.includes(i) ? 2.6 : 1.7, 0, Math.PI * 2);
      ctx.fill();
    }

    // Crisp outer rings around fingertips.
    ctx.shadowBlur = 0;
    ctx.strokeStyle = `rgba(${rgb}, 0.6)`;
    ctx.lineWidth = 1;
    for (const idx of TIPS) {
      ctx.beginPath();
      ctx.arc(pts[idx].x, pts[idx].y, 5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  return function render(input, view, t, state) {
    const {
      activePos,
      allShapes = [],
      pinnedList = [],
      hovered = null,
      grabbed = null,
      deleteTarget = null,
      leftFistCount = 0,
      controlAll = false,
      clusterInfo = null,
      supernovaWave = null,
      deleteZone = false,
      pinchCharge = 0,
      implode = 0,
    } = state;

    ctx.clearRect(0, 0, view.W, view.H);
    const { lead, tool, hands } = input;
    const maxJump = view.W * 0.25;

    updateTrail(0, hands[0], maxJump);
    updateTrail(1, hands[1], maxJump);

    hands.forEach((pts, i) => {
      const rgb = i === 0 ? LEAD_RGB : TOOL_RGB;
      drawTrail(i, rgb);
      drawSkeleton(pts, rgb);
    });

    if (clusterInfo && !controlAll) {
      const pulse = 1 + 0.05 * Math.sin(t * 7);
      drawReticle(ctx, clusterInfo.cx, clusterInfo.cy, clusterInfo.r * pulse, '255, 216, 107', t * 2.4, -1);
      ctx.save();
      ctx.fillStyle = 'rgba(255, 216, 107, 0.85)';
      ctx.font = '600 10px -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('CLAP → SUPERNOVA', clusterInfo.cx, clusterInfo.cy - clusterInfo.r * pulse - 8);
      ctx.restore();
    }

    if (supernovaWave) {
      const p = Math.min(1, supernovaWave.age / supernovaWave.duration);
      const ease = 1 - Math.pow(1 - p, 3);
      const alpha = Math.pow(1 - p, 1.6);
      const maxR = Math.max(view.W, view.H) * 0.75;
      ctx.save();
      ctx.strokeStyle = `rgba(255, 224, 130, ${(alpha * 0.9).toFixed(3)})`;
      ctx.shadowColor = 'rgba(255, 216, 107, 0.95)';
      ctx.shadowBlur = 24;
      ctx.lineWidth = 4 * (1 - p) + 1;
      ctx.beginPath();
      ctx.arc(supernovaWave.x, supernovaWave.y, 24 + maxR * ease, 0, Math.PI * 2);
      ctx.stroke();

      // Radial supernova burst rays.
      ctx.strokeStyle = `rgba(255, 255, 255, ${(alpha * 0.65).toFixed(3)})`;
      ctx.lineWidth = 1.5;
      for (let i = 0; i < 16; i++) {
        const ang = (i / 16) * Math.PI * 2 + 0.15;
        const r0 = 20 + maxR * 0.35 * ease;
        const r1 = 45 + maxR * 0.95 * ease;
        ctx.beginPath();
        ctx.moveTo(supernovaWave.x + Math.cos(ang) * r0, supernovaWave.y + Math.sin(ang) * r0);
        ctx.lineTo(supernovaWave.x + Math.cos(ang) * r1, supernovaWave.y + Math.sin(ang) * r1);
        ctx.stroke();
      }
      ctx.restore();
    }

    if (controlAll && lead && tool) {
      const lc = hands[0] ? palmCenter(hands[0]) : { x: lead.x, y: lead.y };
      const tc = hands[1] ? palmCenter(hands[1]) : { x: tool.x, y: tool.y };
      for (const s of allShapes) {
        const r = Math.max(26, s.radius * s.scale * 1.18);
        drawReticle(ctx, s.pos.x, s.pos.y, r, '255, 255, 255', t * 1.8, 1);
        drawTether(ctx, lc.x, lc.y, s.pos.x, s.pos.y, LEAD_RGB, t);
        drawTether(ctx, tc.x, tc.y, s.pos.x, s.pos.y, TOOL_RGB, t);
      }
    }

    // Subtle anchor markers on pinned shapes; highlight hovered, grabbed, or delete-targeted shapes.
    for (const s of pinnedList) {
      const r = Math.max(24, s.radius * s.scale * 1.15);
      if (s === deleteTarget) {
        drawReticle(ctx, s.pos.x, s.pos.y, r * 1.05, '255, 90, 122', t * 2.6, 1, Math.max(0.15, leftFistCount / 2));
      } else if (s === hovered && !controlAll) {
        drawReticle(ctx, s.pos.x, s.pos.y, r, LEAD_RGB, t * 1.6, 1);
      } else if (!controlAll) {
        ctx.save();
        ctx.strokeStyle = 'rgba(232, 236, 245, 0.24)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(s.pos.x, s.pos.y, 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    if (grabbed && !controlAll) {
      const r = Math.max(28, grabbed.radius * grabbed.scale * 1.2);
      const isDel = deleteZone || grabbed === deleteTarget;
      const rgb = isDel ? '255, 90, 122' : LEAD_RGB;
      drawReticle(ctx, grabbed.pos.x, grabbed.pos.y, r, rgb, t * 2.2, 1, grabbed === deleteTarget ? leftFistCount / 2 : null);
    }

    const focusPos = grabbed ? grabbed.pos : activePos;

    if (lead) {
      const lc = hands[0] ? palmCenter(hands[0]) : { x: lead.x, y: lead.y };
      drawReticle(ctx, lc.x, lc.y, lead.size * 0.38, LEAD_RGB, t, 1);
      if (lead.side) {
        ctx.save();
        ctx.fillStyle = `rgba(${LEAD_RGB}, 0.75)`;
        ctx.font = '600 10px -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(lead.side[0], lc.x, lc.y + 3.5);
        ctx.restore();
      }
      if (!controlAll && focusPos) drawTether(ctx, lc.x, lc.y, focusPos.x, focusPos.y, LEAD_RGB, t);

      // Pinch cursor + hold-to-pin progress ring.
      if (!controlAll && lead.pinchX != null) {
        ctx.save();
        ctx.fillStyle = lead.pinching ? `rgba(${LEAD_RGB}, 0.95)` : `rgba(${LEAD_RGB}, 0.45)`;
        ctx.beginPath();
        ctx.arc(lead.pinchX, lead.pinchY, lead.pinching ? 4.2 : 2.6, 0, Math.PI * 2);
        ctx.fill();
        if (pinchCharge > 0.02) {
          ctx.strokeStyle = `rgba(${LEAD_RGB}, 0.9)`;
          ctx.shadowColor = `rgba(${LEAD_RGB}, 0.9)`;
          ctx.shadowBlur = 8;
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.arc(lead.pinchX, lead.pinchY, 15, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pinchCharge);
          ctx.stroke();
          if (activePos) {
            ctx.beginPath();
            ctx.arc(activePos.x, activePos.y, 26, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pinchCharge);
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }

    if (tool && tool.x != null) {
      const tc = hands[1] ? palmCenter(hands[1]) : { x: tool.x, y: tool.y };
      drawReticle(ctx, tc.x, tc.y, (tool.size || 90) * 0.36, TOOL_RGB, t, -1, controlAll ? 1 : tool.open);
      if (tool.side) {
        ctx.save();
        ctx.fillStyle = `rgba(${TOOL_RGB}, 0.75)`;
        ctx.font = '600 10px -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(tool.side[0], tc.x, tc.y + 3.5);
        ctx.restore();
      }

      // Dual-hand energy beams connecting tool hand to the focused figure and lead hand.
      const amp = 8 + (1 - tool.open) * 10 + implode * 12;
      if (!controlAll && focusPos) {
        drawPlasmaArc(ctx, tc.x, tc.y, focusPos.x, focusPos.y, t, amp, TOOL_RGB, 0, 1.8);
        drawPlasmaArc(ctx, tc.x, tc.y, focusPos.x, focusPos.y, t, amp * 0.65, '255, 255, 255', 2.1, 0.9);
      }
      if (lead) {
        const lc = hands[0] ? palmCenter(hands[0]) : { x: lead.x, y: lead.y };
        drawPlasmaArc(ctx, lc.x, lc.y, tc.x, tc.y, t, amp * 0.5, LEAD_RGB, 1.3, 1.1);

        // Pulsing compression core between palms during Two-Hand Clap / Implosion.
        if (implode > 0.06) {
          const mx = (lc.x + tc.x) * 0.5;
          const my = (lc.y + tc.y) * 0.5;
          const rCore = (18 + 26 * (1 - implode)) * (1 + 0.1 * Math.sin(t * 18));
          ctx.save();
          ctx.strokeStyle = `rgba(255, 255, 255, ${(0.35 + implode * 0.65).toFixed(2)})`;
          ctx.shadowColor = 'rgba(255, 255, 255, 0.9)';
          ctx.shadowBlur = 14 * implode;
          ctx.lineWidth = 1.5 + implode * 1.5;
          ctx.beginPath();
          ctx.arc(mx, my, rCore, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }
    }
  };
}
