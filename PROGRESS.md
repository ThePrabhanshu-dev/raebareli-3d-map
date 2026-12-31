# PROGRESS — UP-33: Raebareli 1:1

Last update: Phase 0 + Phase 1 done, Phase 2 starting.

## How to test

```bash
npm install
npm test              # headless control tests (8 tests)
npm run build         # tsc --noEmit + vite build
npm run dev           # http://127.0.0.1:5173/
node scripts/measure.mjs http://127.0.0.1:5173/ docs/baseline   # needs the dev server running
```

In the game: **WASD** move/drive, **F** enter/exit (you step out on the right),
**V** camera, **G** search/teleport, **F1** or **/** controls help, **Esc** pause (graphics,
sound, camera look, key bindings), **P** debug overlay.

---

## Phase 0 — Baseline (DONE)

Measured with `scripts/measure.mjs` in headless Chromium (Intel UHD Graphics, ANGLE D3D11,
viewpoint at the nearest road node). Full data: `docs/baseline/phase0.json`. Screenshots:
`docs/baseline/{high,low}-{home,station,chauraha,bridge}.png`, `00-start-screen.png`.

| Place | Tier | FPS | Draw calls / frame | Triangles / frame | Chunks | Geometries | Textures |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Home (Civil Lines) | High | 10.3 | 512 | 619,978 | 25 | 147 | 87 |
| Rae Bareli Junction | High | 7.6 | 500 | 578,222 | 25 | 155 | 87 |
| 5-way chauraha | High | 12.2 | 472 | 786,250 | 25 | 151 | 87 |
| Sai River bridge | High | 12.0 | 521 | 536,856 | 25 | 148 | 87 |
| Home | Low | 56.0 | 105 | 70,333 | 4 | 113 | 87 |
| Rae Bareli Junction | Low | 55.3 | 113 | 51,510 | 4 | 114 | 87 |
| 5-way chauraha | Low | 56.1 | 76 | 65,218 | 4 | 113 | 87 |
| Sai River bridge | Low | 55.0 | 119 | 49,611 | 4 | 108 | 87 |

Load size (gzipped, production `dist/`):
- HTML + entry JS + CSS: **303 KB**
- `world/manifest.json` + `world/road_graph.json`: **612 KB**
- 25 chunks (High window): **97 KB**; 4 chunks (Low window): about 16 KB
- Estimated first load: High ≈ **1.0 MB**, Low ≈ **0.94 MB**
- Whole `dist/` (all 2,443 chunks + decoders): 3.74 MB gzipped

Baseline problems seen in the screenshots (what Phase 2+ must fix):
- Vast empty yellow ground between roads; only 2,608 buildings in 114 chunks.
- People are box figures; no rigged models exist (`public/models` is empty).
- The Sai River bridge area has no visible river, banks or bridge structure.
- Golden-hour grade is heavily yellow/overexposed.

---

## Phase 1 — Controls (DONE)

Core fixes (commit `9c109c5`):
- `src/main.ts`: vehicle steer is `left - right` (D goes right). "Strong" (1.3×) is no longer
  clamped to 1, so it turns more than Normal. `Vehicle.ts` unchanged.
- `src/entities/PlayerController.ts`: camera right vector is `(-cos, sin)`; D moves right.
- `src/systems/CameraRig.ts`: on-foot camera never auto-follows or auto-recentres; Orbit
  auto-rotates only while standing still; teleport (`snap()`) still resets it.
- `src/ui/TouchControls.ts`: stick right sends `KeyD`.
- `src/core/Input.ts`: camera drag stays locked to the pointer that started it.
- `src/entities/TrafficAI.ts`: lane offset keeps left (India drives on the left).
- `src/ui/Minimap.ts`: player arrow rotated by `PI - yaw` (points forward).

Improvements (commit `cda8726`):
- Analog touch joystick (proportional walk and steering).
- Smooth keyboard steering ramp.
- Gamepad support (standard mapping: left stick move/steer, right stick look, A/B/X/Y,
  shoulders, D-pad, Back/Start).
- Optional pointer-lock mouse look, look sensitivity and invert-Y in the pause menu
  (saved in `localStorage` `up33_look`).
- Camera wall collision in Chase / Close / Hood / Orbit via `CameraRig.setBlocker`.
- Driver exits on the right-hand side of the vehicle.
- Controls help screen (F1 or `/`) covering keyboard, mouse, touch and gamepad.
- 8 headless tests in `tests/controls.test.ts` (PlayerController, CameraRig, Vehicle).

Verified: `npm test` 8/8 pass; `npm run build` passes. NOT verified by hand: real phone
multi-touch, a physical gamepad, and pointer lock on a real browser window (headless only).

---

## Phase 2 — Real streets and buildings (IN PROGRESS)

- [ ] Overture buildings download + merge into `bake_chunks.mjs` (OSM wins)
- [ ] Check bbox against a licensed 229001 boundary; report uncovered areas
- [ ] Real heights/floors, zone-based estimates, drop footprints on roads/water/rail
- [ ] `docs/MAP_GAPS.md` + GeoJSON of unnamed roads, empty areas, missing landmarks
- [ ] Survey tool (click 4 wall corners → facade texture → `data_raw/overrides.json`)
- [ ] In-game correction mode (click building, edit, export JSON)
- [ ] Terrain spikes, bridge approaches, river/canal banks, railway crossings
- [ ] Compact chunks, LOD/instancing, re-measure load size and FPS

## Phase 3 — Houses and streets (NOT STARTED)
## Phase 4 — Real people (NOT STARTED; modelled characters need licensed GLBs or generated rigs)
## Phase 5 — Vehicles and traffic (NOT STARTED)
## Phase 6 — Light, weather and sound (NOT STARTED)
## Phase 7 — New features (NOT STARTED)
## Phase 8 — Performance and QA (NOT STARTED)

## Blocked / needs from you

- **Survey material**: geotagged photos and GPX tracks in `data_raw/survey/` (none yet).
- **Landmark photos** for the station, chaurahas, temples and mosques.
- **Licensed rigged characters**: no GLB exists and none can be downloaded here with a
  clear public-game licence; see Phase 4 for the pipeline and what to supply.
- **PIN 229001 boundary**: a licensed boundary file (e.g. from data.gov.in or your own
  survey) for the bbox check.
