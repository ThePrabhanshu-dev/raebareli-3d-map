# UP-33: Raebareli 1:1

A GTA-style 3D open-world browser game built street-by-street from the **real OpenStreetMap map of Raebareli, Uttar Pradesh** (centred at 26.2236° N, 81.2403° E — vehicle code **UP-33**). Walk, ride and drive across the city's real roads, chaurahas, bridges, railway tracks, the Sai River and Sharda Canal — all baked into compact local chunks so the game loads instantly with zero runtime map API calls.

**Live demo (GitHub Pages):** https://theprabhanshu-dev.github.io/raebareli-3d-map/

![UP-33: Raebareli 1:1 — start view](docs/shot-01-start.jpg)
![5-way chauraha with junction pads and tricolour flag](docs/shot-02-chauraha.jpg)
![Rae Bareli Junction platform, canopy and parked train on the real track](docs/shot-04-station-train.jpg)
![Stunt ramp on a real trunk road](docs/shot-03-stunt-ramp.jpg)
![Night drive with headlights, streetlamps and lit windows](docs/shot-05-night-drive.jpg)

## Features

- **Real 1:1 map of Raebareli** baked from OpenStreetMap: 3,782 road ways, 2,608 building footprints, 935 river/canal/drain segments, 399 railway segments, parks, 73 named POIs and 12 named streets, cut into **2,443 chunks of 250 m × 250 m** (≈1.9 MB total) plus a **35,779-node / 74,592-edge directed road graph** for AI traffic, police and A* GPS routing.
- **Chunk streaming & O(1) collision** — dynamic 5×5 / 3×3 / 2×2 active window, LRU JSON cache, budgeted builds, GPU resource disposal, 20 m spatial-hash collision against buildings.
- **Procedural graphics** — WebGL2 renderer with ACES filmic tone mapping, capped pixel ratio, tight player-following shadows, merged chunk geometry, instanced streetlights/trees/roof props, shikhara and dome silhouettes on tagged temples/mosques, animated GLSL water with Fresnel reflections, dynamic sky dome with stars and moon, PMREM environment reflections and matching fog.
- **Real terrain from DEMs** — the map is no longer flat. [`scripts/dem.mjs`](./scripts/dem.mjs) pulls NASA **SRTM 30 m** `.hgt` tiles or **Copernicus COP30** cloud-optimised GeoTIFFs and `scripts/bake_chunks.mjs` bakes the elevation into every chunk as an **11 × 11 height grid** (`terrain`, `terrainN`, `terrainStep`) plus a per-road elevation profile (`e`). The Sai River bed, the Sharda Canal banks, bridge approaches and the railway crossings therefore carry realistic slopes at runtime ([`src/world/ChunkManager.ts`](./src/world/ChunkManager.ts) samples the grid with `terrainHeightAt()`).
- **Full PBR materials** — [`src/world/Textures.ts`](./src/world/Textures.ts) generates complete PBR sets (**albedo + normal + roughness + metalness + AO**) for dusty asphalt, concrete, brick, terracotta, stucco, corrugated tin, grass and railway ballast, plus an **8 × 4 facade atlas** whose cells cover recessed balconies, tin/asbestos roofs, shop fronts, window + AC, painted bands, window grills, skirting and down pipes.
- **North Indian architecture** — [`src/world/BuildingBuilder.ts`](./src/world/BuildingBuilder.ts) runs rule-based facade grammars (recessed balconies, parapet rings, corrugated tin/asbestos roofs, rooftop water tanks, wall-mounted AC condensers, shop shutters with striped awnings and signboards), [`src/world/Props.ts`](./src/world/Props.ts) adds utility poles with sagging catenary cables and transformer drums, and [`src/world/RoadBuilder.ts`](./src/world/RoadBuilder.ts) paints road decals — potholes, tyre skids, oil stains, speed breakers, zebra crossings and kerb dirt.
- **Atmosphere, shadows & post-processing** - [`src/world/DayNightCycle.ts`](./src/world/DayNightCycle.ts) evaluates a Rayleigh + Mie scattering sky (turbidity, Rayleigh coefficient, Mie coefficient and directional g, sun disc, god-ray haze) and feeds the same values into the sun light, `FogExp2` and the PMREM environment map, tuned per preset for **Morning Mist / Noon / Golden Hour / Night**. [`src/world/CsmShadows.ts`](./src/world/CsmShadows.ts) replaces the single player-following shadow camera with up to four **cascaded shadow maps** (patched once into the three.js light chunks, so every material in the game is covered without opt-in). [`src/systems/PostFX.ts`](./src/systems/PostFX.ts) runs an `EffectComposer` chain: SSAO contact shadows + SSR, volumetric god rays, velocity motion blur while nitrating, thresholded HDR bloom and an `OutputPass` for ACES tone mapping.
- **Vehicles with real physics** — [`src/entities/VehicleModels.ts`](./src/entities/VehicleModels.ts) paints bodies with `MeshPhysicalMaterial` clearcoat car paint (`clearcoat: 1.0`, `clearcoatRoughness: 0.05`), transmissive glass and a night headlight cookie projector; [`src/entities/Vehicle.ts`](./src/entities/Vehicle.ts) adds a 4-wheel raycast suspension (spring stiffness, compression/rebound damping, anti-roll bars), simplified Pacejka tyre curves with separate grip for asphalt, dusty shoulder and dirt, and handbrake oversteer.
- **Crowded streets** — [`src/entities/PedestrianAI.ts`](./src/entities/PedestrianAI.ts) drives rigged glTF humanoids (spawned through the shared [`src/core/AssetLoader.ts`](./src/core/AssetLoader.ts)) with an `AnimationMixer` that cross-fades `idle` / `walk` / `fall` / `get_up`, shortest-angle waypoint turning, crosswalk pauses and a knockback-and-recover cycle; [`src/entities/PedestrianManager.ts`](./src/entities/PedestrianManager.ts) keeps a quality-scaled pool of them around the player.
- **Start at Prabhanshu Shukla's house** — the game opens inside the gate of a two-storey courtyard home on the Civil Lines service lane, with its Hindi/English name board over the gate, the SUV parked under the porch, other vehicles along the lane, and the house registered in the collision world. The loading screen also lets you pick the time of day (Noon / Golden hour / Night) and the steering strength (Soft / Normal / Strong), like a proper open-world title screen.
- **Living world** — 5 drivable vehicles with UP-33 plates (Scorpio-style SUV, Hatchback, green/yellow Auto-Rickshaw, Sport Motorcycle with lean, UP Police Jeep with flashing lightbar), real-graph AI traffic, sidewalk pedestrians you can punch or run into (they fall down, slide and get back up), 1–5 star wanted system with A*-chasing police, four replayable missions between real Raebareli POIs awarding ₹, and A* GPS routes.
- **HUD & UI** — circular canvas minimap with real OSM roads, river, rails, parks, GPS route, police and beacons; live street name, zone toasts, speedometer, gear, nitro bar, wanted stars, cash, `[F] Drive` prompt, searchable teleport/GPS, FPS debug overlay, pause/quality menu and touch controls.
- **Audio** — every sound effect (engines, horn, siren, skid, crash, UI) is synthesised with the Web Audio API.

## Controls

| Input | On foot | In a vehicle |
| --- | --- | --- |
| `W A S D` / Arrows | Move | Throttle · brake/reverse · steer |
| `Space` | Jump | Handbrake drift |
| `Shift` | Sprint | Nitro |
| `X` / Left click | Punch a pedestrian in front | — |
| `F` / `E` | Enter nearest vehicle | Exit vehicle |
| `H` | — | Horn · police siren |
| `R` | Unstuck | Flip / unstuck |
| `V` | Cycle camera (Chase / Close / Hood / Orbit) | same |
| `T` | Cycle time of day (Morning Mist → Noon → Golden Hour → Night) | same |
| `G` | Search any real street / POI — teleport & set A* GPS | same |
| `P` | Toggle debug overlay (FPS, draw calls, triangles, chunks, lat/lon) | same |
| `Esc` | Pause & quality menu (Auto / High / Medium / Low) | same |
| Mouse drag | Look around / orbit (in Orbit mode) | same |

On phones and tablets an on-screen joystick and touch buttons appear automatically: the stick walks / drives, `PUNCH` and `JUMP` work on foot, `ENTER` enters and exits a vehicle (it becomes `EXIT`, and `JUMP` becomes `DRIFT` for the handbrake), `NITRO` boosts, `CAM` changes the camera and `GPS` opens the search. The HUD scales for portrait and landscape phone screens and follows the visible viewport height.

## Graphics quality tiers

[`src/core/QualityScaler.ts`](./src/core/QualityScaler.ts) exposes **Auto / High / Medium / Low** presets and every expensive system reads the live settings object, so switching tier at runtime takes effect without a reload.

| Gate | High | Medium | Low |
| ----- | ---- | ------ | --- |
| Cascaded shadows (`csm`) / cascades (`csmCascades`) | on / 4 | on / 3 | off / 1 |
| Screen-space AO (`ao`) | on | off | off |
| HDR bloom (`bloom`) | on | on | off |
| Reflections (`reflections`) | on | off | off |
| Motion blur (`motionBlur`) | on | on | off |
| High-detail PBR (`pbrHigh`) | on | on | off |
| Ragdolls (`ragdolls`) | on | off | off |
| Vehicle suspension (`vehicleSuspension`) | on | on | off |
| Volumetrics (`volumetrics`) | on | on | off |
| Max active pedestrians | 48 | 26 | 12 |
| Pedestrian active radius (m) | 120 | 80 | 50 |
| Pedestrian despawn radius (m) | 210 | 150 | 95 |
| Chunk window | 5 × 5 | 3 × 3 | 2 × 2 |
| Pixel ratio cap | 1.75 | 1.25 | 1 |

Every gate above is live. `applyQuality()` in [`src/main.ts`](./src/main.ts) pushes the settings into [`src/world/DayNightCycle.ts`](./src/world/DayNightCycle.ts) (Rayleigh/Mie sky + volumetrics), [`src/world/CsmShadows.ts`](./src/world/CsmShadows.ts) (cascaded shadow maps), [`src/systems/PostFX.ts`](./src/systems/PostFX.ts) (SSAO/SSR, god rays, motion blur, HDR bloom), the facade builder and every vehicle (suspension, clearcoat paint, head-light cookies). On the Low tier the `EffectComposer` is bypassed completely and the renderer draws straight to the canvas.

## Run locally

Requires Node.js 20.19+ or 22.12+.

```bash
npm install
npm run dev        # Vite dev server
npm run build      # type-check + production build into dist/
npm run preview    # serve dist/ locally
```

### npm scripts

| Script | Command | What it does |
| ------ | ------- | ------------ |
| `npm run dev` | `vite` | Vite dev server on `127.0.0.1:5173`. |
| `npm run build` | `tsc --noEmit && vite build` | Type-check, then production build into `dist/`. |
| `npm run preview` | `vite preview` | Serve the built `dist/` locally. |
| `npm run typecheck` | `tsc --noEmit` | Type-check only. |
| `npm run fetch:osm` | `node scripts/fetch_osm.mjs` | Overpass API → `data_raw/raebareli.osm.json`. |
| `npm run bake` | `node scripts/bake_chunks.mjs` | Project + bake OSM data into `public/world/` (chunks, road graph, terrain grid). |
| `npm run bake:ground` | `node scripts/bake_ground_atlas.mjs` | Bake orthorectified ground/satellite atlases per chunk. |
| `npm run copy:decoders` | `node scripts/copy_decoders.mjs` | Copy the version-matched Draco + Basis decoders into `public/`. |
| `npm run compress:models` | `node scripts/compress_models.mjs` | Compress `assets_raw/models/*.glb` into `public/models/` (Meshopt/Draco + KTX2). |
| `npm run verify:models` | `node scripts/verify_models.mjs` | Check every model in `public/models/` against the budgets and run the glTF validator. |
| `npm run assets` | `npm run copy:decoders && npm run compress:models` | Full asset pass: decoders + compressed models. |
| `npm run data` | `npm run fetch:osm && npm run bake && npm run bake:ground` | Full data pass: OSM → chunks → ground atlases. |

## Rebuilding the map data

The baked world files in `public/world/` are committed so the game works out of the box. To regenerate them from OpenStreetMap:

```bash
npm run fetch:osm  # Overpass API, 2×2 tiles + dedupe → data_raw/raebareli.osm.json (gitignored)
npm run bake       # project, simplify, split into chunks → public/world/
npm run bake:ground # ortho ground atlases → public/world/ground/
```

- `scripts/fetch_osm.mjs` queries the Overpass API (`overpass-api.de`, with `kumi.systems` and `mail.ru` fallbacks) for the bounding box `south 26.185, west 81.195, north 26.265, east 81.295`: roads, buildings (ways + multipolygon relations), water, railways, green areas and named POIs.
- `scripts/dem.mjs` provides the elevation source: `openDem({ provider, bbox, dir })` opens **SRTM 30 m** `.hgt` tiles (AWS terrain-tiles mirror) or **Copernicus COP30** cloud-optimised GeoTIFFs (decoded by a built-in pure-Node TIFF reader — no GDAL binary required), and `makeElevSampler(source, originElev)` returns a bilinear sampler in metres relative to the map origin. Tiles are cached in `data_raw/elevation/`; if nothing is available the baker degrades to a flat world.
- `scripts/bake_chunks.mjs` projects `(lat, lon)` to local metres with an equirectangular tangent-plane projection around the origin (same constants as `src/world/Projection.ts`), simplifies with Ramer–Douglas–Peucker (0.4 m), assigns realistic widths and heights, splits polylines at chunk borders, and writes `chunks/c_<cx>_<cz>.json`, `road_graph.json` and `manifest.json`. It also samples the DEM **per chunk vertex** into the `terrain` / `terrainN` / `terrainStep` fields (an 11 × 11 grid at a 25 m step) and writes a per-road elevation profile `e` (with bridge decks raised above the terrain), so the Sai River bed, the Sharda Canal banks, the bridges and the railway crossings carry real slopes. Select the source with `--dem=srtm` (default), `--dem=cop30` or `--dem=none`.
- `scripts/bake_ground_atlas.mjs` bakes one orthorectified ground/satellite atlas per chunk into `public/world/ground/c_<cx>_<cz>.png` (indexed PNG, 512 px by default, `--size=1024` for a sharper layer) and records `ground` / `groundSize` in the chunk JSON; the runtime drapes it over the procedural terrain.
- `scripts/imageio.mjs` is the dependency-free image helper the bakers use: PNG writing (truecolour and indexed), PNG/PPM reading and a 6 × 6 × 6 web-safe palette for the ortho atlases.

## Project structure

```
scripts/            fetch_osm.mjs, bake_chunks.mjs, bake_ground_atlas.mjs — data pipeline
                    dem.mjs (SRTM / Copernicus COP30 elevation), imageio.mjs
                    (PNG encode/decode helpers), copy_decoders.mjs,
                    compress_models.mjs, verify_models.mjs - asset pipeline
public/world/       baked manifest, road_graph, terrain grids and 250 m chunks (committed)
public/world/ground/  orthorectified ground atlases per chunk (generated by npm run bake:ground)
public/models/      compressed glTF assets + manifest.json (currently empty — see below)
public/draco/       version-matched Draco decoder (copied by npm run copy:decoders)
public/basis/       version-matched KTX2 / Basis transcoder (same)
src/core/           Input, AudioSys, QualityScaler, AssetLoader
src/world/          Projection, Textures, GeomUtil, SpatialHash, RoadBuilder,
                    BuildingBuilder, Props, ChunkManager, DayNightCycle, CsmShadows,
                    Landmarks
src/entities/       VehicleModels, Vehicle, PlayerController, TrafficAI,
                    PedestrianAI, PedestrianManager, PoliceAI, Ragdoll
src/systems/        NavGraph, CameraRig, Gps, Effects, Missions, PostFX
src/ui/             Hud, Minimap, TouchControls
src/main.ts         game loop, state, streaming, HUD wiring
```

New in this pass:

| File | Role |
| ---- | ---- |
| [`src/core/AssetLoader.ts`](./src/core/AssetLoader.ts) | Singleton glTF pipeline: one `GLTFLoader`, one `DRACOLoader` (`./draco/`), one `KTX2Loader` (`./basis/`), one `MeshoptDecoder`; promise cache, `spawnClone()` / `releaseClone()` / `clearCache()` / `dispose()`. |
| [`src/entities/PedestrianManager.ts`](./src/entities/PedestrianManager.ts) | Quality-scaled pedestrian pool (`maxActive`, `activeRadius`, `despawnRadius`), chunk registration and optional ragdolls. |
| [`src/entities/Ragdoll.ts`](./src/entities/Ragdoll.ts) | Pooled physical ragdolls used on the High tier. |
| [`scripts/dem.mjs`](./scripts/dem.mjs) | SRTM 30 m `.hgt` and Copernicus COP30 COG elevation sources, `openDem()`, `makeElevSampler()`. |
| [`scripts/bake_ground_atlas.mjs`](./scripts/bake_ground_atlas.mjs) | Per-chunk orthorectified ground/satellite atlases. |
| [`scripts/imageio.mjs`](./scripts/imageio.mjs) | Dependency-free PNG write/read and PPM read helpers. |
| [`scripts/copy_decoders.mjs`](./scripts/copy_decoders.mjs) | Copies the three.js-matched Draco + Basis decoders into `public/`. |
| [`scripts/compress_models.mjs`](./scripts/compress_models.mjs) | Batch-compresses raw GLBs with `@gltf-transform/cli` (Meshopt / Draco + KTX2) and enforces the budgets. |
| [`src/world/CsmShadows.ts`](./src/world/CsmShadows.ts) | Cascaded shadow maps: the three.js light chunks are patched once and the cascade uniforms are injected into every material, so no material can silently lose its shadows. |
| [`src/systems/PostFX.ts`](./src/systems/PostFX.ts) | `EffectComposer` chain: SSAO + SSR composite pass, god rays, velocity motion blur, HDR bloom and `OutputPass`; fully gated by the quality tier. |
| [`scripts/verify_models.mjs`](./scripts/verify_models.mjs) | Verifies every shipped model against the triangle / size / draw-call / bone budgets and runs the official glTF validator. |

> **No GLB assets ship yet.** `public/models/` currently holds only `.gitkeep` and `manifest.json` — the game renders every vehicle, pedestrian and prop procedurally today. Drop raw models into `assets_raw/models/` and run `npm run assets` to produce compressed ones; until then `npx @gltf-transform/cli inspect|validate` has nothing to run against. See [`docs/ASSET_PIPELINE.md`](./docs/ASSET_PIPELINE.md).

## Tech

Vite · TypeScript · three.js · vanilla HTML/CSS. No UI frameworks; `base: './'` so every asset resolves on GitHub Pages.

**Zero runtime map calls.** The geometry, the elevation grid, the road graph and the ground atlases are all baked offline into `public/world/`, so the running game never talks to OpenStreetMap, Overpass, a DEM service or an imagery service. [`src/world/ChunkManager.ts`](./src/world/ChunkManager.ts) streams chunks in and out around the player (LRU JSON cache, budgeted builds) and disposes the GPU resources — geometries, materials and the per-chunk ground-atlas texture — of every chunk it evicts.

**Deployment:** the live site is served by GitHub Pages from the `gh-pages` branch (a static copy of `dist/` with `.nojekyll`). `.github/workflows/deploy.yml` builds and deploys `./dist` through GitHub Actions (`actions/upload-pages-artifact@v3` + `actions/deploy-pages@v4`) on every push to `main`; to use it, set **Settings → Pages → Source** to **GitHub Actions**.

## Credits & licence

**Map data © OpenStreetMap contributors**, available under the [Open Database License (ODbL)](https://www.openstreetmap.org/copyright). This game is an independent fan project; it is not affiliated with or endorsed by Rockstar Games or the GTA franchise.
