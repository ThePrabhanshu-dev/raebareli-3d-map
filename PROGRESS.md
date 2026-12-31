# PROGRESS — UP-33: Raebareli 1:1

Last update: Phase 0, Phase 1, Phase 2 and Phase 3 done. Phase 4 next.

## How to test

```bash
npm install
npm test              # headless controls + zone tests (12 tests)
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
  saves to `data_raw/overrides.json`. Re-run `npm run bake` to apply. Tested in a visible
  browser with a synthetic test photo (13 buildings near the house listed, 4 corners,
  crop 256×256, save wrote `data_raw/overrides.json` + `public/facades/f_<id>.jpg`; test
  files removed afterwards). **Not tested with a real survey photo yet — `data_raw/survey/` is empty.**
  Fixed: the server ignored `PORT` collisions (now `SURVEY_PORT`, default 8787); the crop
  no longer reads one pixel at a time from the canvas (samples one ImageData copy).
- [x] **In-game correction mode** (key **C**, `src/ui/CorrectionMode.ts`): click a building
  in view, edit floors / height / kind / colour / shop name, stage edits, export
  `overrides.json` (drop it at `data_raw/overrides.json` and run `npm run bake`). Tested
  in a visible browser: C opens the panel, a click picked building 1663786342, the export
  downloaded `overrides.json` with `{ buildings: { "1663786342": { floors: 3, color:
  "#d9c7a8", shop: "Test Shop", h: 7.1 } } }`. Fixed: it was constructed before
  `ChunkManager` existed, so clicking threw on `mgr.active`.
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
and FPS is similar or lower; chunk build blocks frames while streaming. A first pass of
Phase 8 work is recorded at the end of this file (`docs/perf_before/`, `docs/perf_after/`).

Load size (gzipped, production `dist/`):
- HTML + entry JS + CSS: **319 KB**
- `manifest.json` + `road_graph.json`: **629 KB**
- all 2,553 chunks: **3.75 MB** (avg 2 KB, largest 15 KB)
- whole `dist/`: **5.97 MB** (18.76 MB raw)

Caveat: the Phase 0 baseline "Sai River bridge" point (-422, -1378) is **not** the Sai River
bridge. The real Sai crossing on the trunk road is at about **(-2220, -473)** (chunk
`c_-9_-2.json`). `scripts/measure.mjs` now uses that point, so the Phase 0 bridge numbers
are at a different place and are not directly comparable.

## Phase 8 — Performance, QA fixes and full map (part 1 done)

- **Full Raebareli map** (`src/ui/WorldMap.ts`, opens on minimap click or **M**): draws the
  whole 74,592-edge road graph with the main roads highlighted, railway station, the
  player arrow, the A* GPS route and **Prabhanshu Shukla's House · Civil Lines** with a
  gold house marker. Click the map to drop a pin and set the A* GPS route immediately
  (Drag = pan, wheel or +/− = zoom, "🏠 Shukla House" button = zoom to the house and set
  the route home, Esc/M = close, "Set GPS to pin" re-sends the route). The game pauses
  while the map is open. Checked in headless Chromium: minimap click opened the map, a
  map click set a pin at (450, 368), produced a 41-point / 762 m route and a toast; the
  house button set a 55 m route to (62, -14.55); M closed it.
- **Correction mode and survey tool** checked in a visible browser (see Phase 2 notes):
  both work, including a downloaded `overrides.json` and a saved override with facade.
- **High-tier triangle cuts** (`docs/perf_before/phase0.json` → `docs/perf_after/phase0.json`,
  same machine Intel UHD, headless, 10 s settle, `scripts/measure.mjs`):
  - `BuildingBuilder`: walls without balconies use one quad per edge instead of one per
    storey; Overture (`simple`) buildings skip the parapet inner face, use 4.8 m tin-roof
    panels, wider window spacing and fewer shop signs; facade detail distance is High
    280 m / Medium 210 m / Low 140 m.
  - `RoadBuilder`: raised sidewalks + kerbs only on main roads (residential/unclassified
    lanes stay plain), smaller pothole rings (6 points), 12-segment junction pads, fewer
    tyre skids, wider speed-breaker cells.
  - Result (High tier, chunk triangles built / visible in LOD / rendered per frame):
    home 362,707 → 225,641 (−38%) / 294,391 → 167,267 (−43%) / 1.28 M → 0.96 M (−25%);
    station 337,280 → 207,656 (−38%) / 288,780 → 161,674 / 1.17 M → 0.88 M (−25%);
    chauraha 290,813 → 181,491 (−38%) / 248,369 → 142,883 / 1.18 M → 0.96 M (−18%);
    bridge 153,699 → 107,055 (−30%) / 121,441 → 76,449 / 0.45 M → 0.39 M (−13%).
    Low tier chunks are 8–35% smaller too.
- **Streaming hitches**: `ChunkManager.buildReady` now stops after a chunk that used the
  7 ms frame budget (up to 2 cheap/empty chunks per frame, never a second expensive one),
  fetch concurrency 6 → 8, and `ChunkManager` records build CPU time (`buildMsTotal`,
  `buildMsMax`). Measured chunk-build CPU: High home first chunk 149 → 25 ms max; chauraha
  25 chunks 378 ms → 190–335 ms total, max per chunk 29 → 13–19 ms; bridge 189 → 87–215 ms.
  Settle-time and FPS numbers are noisy across runs: High FPS stayed about 11–13, Low rose
  from 38–52 to 40–57 in two of three runs; one High-station FPS sample was a 1.2 FPS
  outlier (max frame 132 ms), so no FPS speed-up is claimed on High.
- Still open for Phase 8: High tier is still about 1 M rendered triangles/frame on this GPU;
  wall geometry, prop instance rebuilds (`PropsField.update`) and shadow/post passes are
  the next targets; FPS on `docs/after`-class hardware remains below real-time.

## Phase 3 — Houses and streets (DONE, with gaps noted)

- **Zone looks** (`src/world/Zones.ts`): OSM has only two place nodes in this bbox
  ("Raebareli" city node and the county node), so the four looks come from real anchors,
  not invented names. `civil` = within 380 m of Prabhanshu Shukla's house; `village` =
  farther than 2,200 m from the OSM city node; `bazaar` = commercial building (kind 1) or
  a house within 26 m of a trunk/primary/secondary/tertiary road; `mohalla` = every other
  residential building inside the city radius. `main.ts` sets the anchors from
  `manifest.zones` (city) and `manifest.landmarks.home` at load.
- **Styles**: wall palettes per zone and building kind — bazaar distemper colours with
  cream/pale shop fronts, Civil Lines cream/white/mint/pale-pink bungalows, mohalla
  exposed brick with weathered plaster and faded blue/green, village mud plaster, brick and
  whitewash. Tin roofs: village 62%, civil 52%, mohalla 34%, bazaar 20%.
  Mohalla simple houses get balconies 28% of the time (Civil Lines rich houses keep them).
  Window spacing is tighter in bazaar/mohalla than in the village.
- **Wear** (in the `detail` mesh, existing atlas cells): per edge a damp patch, a peeling
  plaster patch and a paan/gutkha stain, seeded by building id and edge index.
- **Boundary walls and gates** (`boundary_` GeoBuilder with the `m.wall` material, added to
  `lodDetail` so they hide past `detailDist`): low wall + coping cap runs on both sides of
  a 1.5 m gate gap, with two gate pillars, 1.55 m in front of the longest footprint edge.
  Residential, civil/mohalla/village zones, up to 3 floors and 11 m, 82% of eligible houses.
- **Shops**: narrower bays in the bazaar, simple awnings (55%), sign boards 60% in bazaar,
  1–2 goods crates on the plinth for bazaar/mohalla shops and houses.
- **Ground blending** (no generated ground images): the `ground` material now honours
  vertex colours; each chunk terrain cell is tinted from OSM features — green polygons →
  green, waterways/water areas within 9 m → damp earth, roads within 12 m → dusty
  shoulder, open plots → soil/dust with dry-grass patches. Road paving is unchanged.
- **Open drains**: on residential/unclassified lanes (width ≥ 4.5 m, not a bridge, no
  raised sidewalk) one side gets a dark channel with a low kerb lip (`concrete` mesh).
- **Street furniture** (`src/world/Props.ts`): 4 instanced vertex-coloured meshes sharing
  one material — hand cart (thela), tea stall, hand pump, parked cycle — placed 1.0–1.5 m
  off the kerb on road pieces by zone (bazaar: tea stalls/thelas/cycles; mohalla: hand
  pumps/cycles; village: hand pumps first; civil: mostly cycles). High window at (780, 380):
  55 thelas, 30 tea stalls, 63 hand pumps, 66 cycles. Deterministic seeded pick per chunk.
- **Trees**: peepal and banyan added (5 kinds with their own trunk/canopy proportions and
  greens); 16% peepal and 12% banyan in scattered trees, 45% peepal/banyan among main-road
  roadside trees.
- **Checked headless** (High, dev server, Playwright): screenshots at home, station,
  chauraha, a bazaar lane, a mohalla point and a village-edge point; no page errors. The
  tea stall, signal poles, shop awnings/signs, boundary walls with gate pillars, wall
  wear and pedestrians were visible in the bazaar shot; goods crates on a shop plinth at
  home; boundary walls and gate pillars at home. Screenshots were temporary and are not
  kept in the repo.
- **Measurements** (`docs/p3/phase3.json`, Intel UHD headless, 10 s settle): High home
  triangles/frame 0.96 M → 1.28 M, draw calls 571 → 618, FPS 10.7 → 10.8; visible
  triangles before shadow passes 167 k → 211 k (+44 k, mostly the boundary walls on the
  two front chunks plus one more chunk in the LOD window); chunk build CPU max 25 → 33 ms.
  Low home 76 k → 81 k triangles, FPS 40 → 36.3 (noisy). The other places stayed in the
  same range (High 0.96–1.22 M, Low 69–94 k). No FPS gain is claimed.
- **Not done / gaps**:
  - Landmarks modelled from photos (station buildings, chaurahas, temples, mosques): no
    photos are in `data_raw/survey/`, so these stay as the Phase 2 kit geometry.
  - No generated ground images (per the brief); ground variation is procedural + OSM tint.
  - The zone rule is a heuristic; OSM has no land-use polygons in this bbox to do better.
  - The debug teleport to the village shot showed a low on-foot camera when the terrain
    height is negative there; walking there normally still needs a hand check.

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
