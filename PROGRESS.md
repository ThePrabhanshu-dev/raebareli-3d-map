# PROGRESS — UP-33: Raebareli 1:1

Last update: Phase 0, Phase 1 and Phase 2 done. Phase 3 next.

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

## Phase 2 — Real streets and buildings (DONE, with gaps noted)

- [x] **Overture buildings merged** into `scripts/bake_chunks.mjs`. Source:
  `data_raw/overture_buildings.geojson` (Overture Buildings, 70,650 polygons; 52,255
  Google Open Buildings, 15,451 Microsoft ML, 2,944 OSM). OSM wins: footprints that touch an
  OSM footprint, road/rail/water corridor or water polygon are dropped; tiny ones (< 7 m²) too.
  Result: **59,547 buildings** (OSM 2,608 + Overture 56,939). Skipped: 2,761 OSM overlap,
  7,924 corridor, 3,025 small. `--no-overture` gives the old OSM-only bake.
- [x] **Heights/floors**: OSM `height` / `building:levels` are used when present; otherwise a
  seeded estimate by kind. Overture has **no** height/floors in this bbox, so its buildings
  use kind-based zone estimates (residential 1–3 floors, commercial 2–4, etc.).
- [x] **Chunks compacted**: 2,553 chunks, 11.00 MB raw / 3.75 MB gz (avg 2 KB gz, largest
  15 KB gz `c_5_8.json`). New compact keys `o` (Overture flag), `c` (colour override),
  `e` (water elevation per vertex).
- [x] **LOD**: Overture footprints use a reduced facade grammar (`simple`: walls, roof,
  parapet, shutters, signs; no balconies/AC/awnings/downpipes/roof props). Chunk-level LOD
  hides facade detail + roof props beyond `detailDist` (High 330 m, Medium 260 m, Low 150 m).
- [x] **Water + terrain**: every waterway carries a smoothed DEM surface profile `e`; the
  bake carves river bed (2.6 m), canal (1.8 m) and drain channels with banks (9/6/3 m) into
  the 11×11 chunk terrain grid; the runtime draws water at that elevation. In the bridge
  screenshot the blue Sai River is now visible on both sides of the trunk-road deck.
- [x] **`docs/MAP_GAPS.md` + `docs/map_gaps.geojson`** (`node scripts/map_gaps.mjs`):
  8,085 road pieces, 3,770 unnamed OSM ways (95.8% of road length has no name), 425 chunks
  with roads but no buildings, all 22 chaurahas unnamed, missing landmark footprints list,
  4×4 coverage grid (no empty cells), tag audit (lanes/width/oneway/surface mostly missing).
- [ ] **PIN 229001 boundary is not available** — the bbox check uses the OSM fetch bbox
  instead. Send a licensed boundary file to finish this item.
- [x] **Survey tool** `scripts/survey_server.mjs` (`node scripts/survey_server.mjs` →
  http://127.0.0.1:8787/): lists photos in `data_raw/survey/`, lists buildings near a
  world x/z, click the 4 facade corners (TL→TR→BR→BL), straightens the quad to a 256 px
  facade texture (`public/facades/f_<id>.jpg`), floors / height / kind / colour / shop,
  saves to `data_raw/overrides.json`. Re-run `npm run bake` to apply. **Not tested with a
  real photo yet — `data_raw/survey/` is empty.**
- [x] **In-game correction mode** (key **C**, `src/ui/CorrectionMode.ts`): click a building
  in view, edit floors / height / kind / colour / shop name, stage edits, export
  `overrides.json` (drop it at `data_raw/overrides.json` and run `npm run bake`). Its
  panel and key are wired; **not clicked through by hand in a visible browser** (headless
  only, preview tab is hidden).
- [x] **Railway crossings**: rails stay grade-separated strips over roads (no new geometry);
  level-crossing nodes are listed in MAP_GAPS.md. Bridge piers/railings from Phase 1 remain.

### After measurements (`docs/after/`, Intel UHD headless, 10 s settle)

| Place | Tier | FPS | Calls | Tris | Chunks |
| --- | --- | --- | --- | --- | --- |
| Home | High | 5.6–11.5 | 536–593 | 1.07–1.28 M | 19–25 |
| Station | High | 10.0–10.7 | 547–554 | 1.10–1.17 M | 22–25 |
| Chauraha | High | 10.1–11.5 | 360–445 | 0.60–0.88 M | 9–21 |
| Sai bridge | High | 14.3–18.8 | 277–328 | 0.43–0.54 M | 25 |
| Home | Low | 42.8–49.5 | 112–121 | 93 k | 4 |
| Station | Low | 32.9–52.7 | 106–112 | 63 k | 4 |
| Chauraha | Low | 19.2–45.2 | 94–98 | 83 k | 4 |
| Sai bridge | Low | 56.2–57.7 | 74 | 39 k | 4 |

Note: headless FPS is noisy (the Low tier dropped while a gzip job ran in parallel).
High tier now draws about 2× the triangles of the Phase 0 baseline (59k buildings vs 2.6k)
and FPS is similar or lower; chunk build blocks frames while streaming (2 chunks/frame).
Still open for Phase 8: cut High-tier triangles (walls 125–200k, detail 40–70k, roof props).

Load size (gzipped, production `dist/`):
- HTML + entry JS + CSS: **319 KB**
- `manifest.json` + `road_graph.json`: **629 KB**
- all 2,553 chunks: **3.75 MB** (avg 2 KB, largest 15 KB)
- whole `dist/`: **5.97 MB** (18.76 MB raw)

Caveat: the Phase 0 baseline "Sai River bridge" point (-422, -1378) is **not** the Sai River
bridge. The real Sai crossing on the trunk road is at about **(-2220, -473)** (chunk
`c_-9_-2.json`). `scripts/measure.mjs` now uses that point, so the Phase 0 bridge numbers
are at a different place and are not directly comparable.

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
