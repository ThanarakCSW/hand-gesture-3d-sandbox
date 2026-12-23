# hands-detect-figer-motion

Interactive browser 3D hand-gesture playground: a glowing wireframe prism filled with quantum particles attaches to your fingertip and responds to single-hand and two-hand gestures.

Runs 100% locally in the browser using **MediaPipe Hand Landmarker** (`@mediapipe/tasks-vision`) and **Three.js** (`three`), bundled with **Vite** — no backend required.

## Features

- **Fingertip-Attached 3D Wireframe Prism**: Smooth spring-lag following, motion blur, and trailing ghost layers (`src/figure.js`).
- **0–5 Finger Shape Morphing**: Morphs smoothly between 6 geometric forms (`0` cylinder, `1` line, `2` flat frame, `3` triangular prism, `4` cube, `5` pentagonal prism) with color transitions and shockwave rings.
- **Interior Point Cloud & Vortex Shatter**: 340 star-flare particles fill the interior volume of the 3D shape and erupt outward in a spinning vortex with cascading shockwaves when you snap your hand open.
- **Multi-Shape Pinning & Manipulation (up to 6 shapes)**: Pinch to pin shapes in place, grab and move pinned shapes, resize/spin individual shapes, or delete them.
- **Two-Hand Special Gestures**:
  - **Control All (`5` fingers on both hands)**: Move, zoom, and tilt every shape on screen together as a group.
  - **Merge + Clap → Supernova**: Bring 2 or more shapes close together and clap both palms to fuse them into a radiant golden Supernova.
  - **Clap & Apart Implosion**: Compress particles between both palms and pull apart to burst and reset rotation.
  - **Right-Hand Pinch + Left-Hand Fist ×2**: Target any pinned/grabbed shape with your right pinch and close your left fist twice to shatter-delete it.
- **Cyberpunk Hand HUD & Tips Overlay**: Glowing hand skeleton, `L`/`R` palm reticles, fingertip motion trails, dual-hand plasma beams, and a rounded gesture Tips card in the bottom-right corner.

## Quick Start

```bash
npm install   # also copies MediaPipe WASM files and downloads hand_landmarker.task into public/
npm run dev
```

Open the printed local URL and allow camera access.

- **No-camera preview**: append `/?demo` to the URL to drive the scene with synthetic hand input.
- **Production build**:

```bash
npm run build
npm run preview
```

## Controls

### 1st Hand (Lead)
- **Move fingertip** — active shape attaches to your index fingertip and follows
- **Raise `0–5` fingers** — morph shape:
  - `0` — Cylinder
  - `1` — Line
  - `2` — Flat frame
  - `3` — Triangular prism
  - `4` — Cube
  - `5` — Pentagonal prism
- **Snap hand open** — scatter interior particles outward in a 3D vortex burst
- **Pinch thumb + index in empty space (hold ~0.42s)** — pin the current shape in place and spawn a new one (max `6` shapes; finger count locks before/during pinch so the shape won't change accidentally)
- **Pinch near a pinned shape** — grab and move it (drag or fling to the screen edge to delete)

### 2nd Hand (Tool)
- **Open / pinch** — grow / shrink the target shape (`0.35×` to `3.2×`)
- **Quick index-finger flick** — spin the shape with inertia
- **Twist wrist** — roll the shape in the screen plane
- **Snap hand open** — trigger a particle shatter burst

### Both Hands
- **Both `5` open fingers** — move, zoom, and tilt all shapes together
- **Bring `2+` shapes together + clap** — fuse clustered shapes into a golden **Supernova**
- **Bring palms together & pull apart** — implode & charge particles, then burst and reset rotation
- **Right hand pinch on a shape + Left hand fist ×2** — shatter-delete the targeted shape

### Keyboard & UI
- **`Clear (C)` button** or **`C` / `Delete` / `Backspace`** — clear all pinned shapes

## Project Structure

- `index.html` — page layout, HUD bar (`#hud`, `#clear-btn`), and bottom-right `#tips` guide
- `src/main.js` — `CFG` tuning constants, multi-shape state pool, gesture state machine, and render loop
- `src/hands.js` — MediaPipe Hand Landmarker tracking, mirrored Left/Right handedness mapping, pinch-lock history, and gesture metrics
- `src/figure.js` — Three.js morphing `LineSegments2` prism, ghost trails, orbiting particles, custom GLSL star-flare point cloud, shockwaves, and Supernova styling
- `src/handHud.js` — 2D Cyberpunk Hand HUD overlay, trails, reticles, plasma arcs, and Supernova flash waves
- `src/filters.js` — `OneEuro` smoothing filter and math helpers (`clamp`, `smoothstep`)
- `scripts/fetch-assets.mjs` — `postinstall` script copying MediaPipe WASM runtime and downloading `hand_landmarker.task`

## Tuning

- Edit `CFG` in `src/main.js` to adjust spring stiffness (`followK`, `followC`), scale bounds (`scaleMin`, `scaleMax`), spin friction, blur, `maxShapes`, `pinHoldSec`, and `edgeDeleteMargin`.
- Edit the constants at the top of `src/hands.js` (`LEAD_GRACE_MS`, `TOOL_GRACE_MS`, `OPEN_MIN`, `OPEN_MAX`, `PINCH_MIN`, `PINCH_MAX`) to tune gesture sensitivity.

## Credits

- Based on and extended from [Ramazanm1nd3R/hands-detect-figer-motion](https://github.com/Ramazanm1nd3R/hands-detect-figer-motion) by Ramazan Ospan.
