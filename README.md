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
- **Procedural graphics** — WebGL2 renderer with ACES filmic tone mapping, capped pixel ratio, tight player-following shadows, 100% canvas-generated textures (asphalt with lane markings, terracotta/stucco walls, night-emissive windows, shop signs, awnings, sidewalks, grass, ballast), merged chunk geometry, instanced streetlights/trees/roof props, shikhara and dome silhouettes on tagged temples/mosques, animated GLSL water with Fresnel reflections, dynamic sky dome with stars and moon, PMREM environment reflections and matching fog.
- **Start at Prabhanshu Shukla's house** — the game opens inside the gate of a two-storey courtyard home on the Civil Lines service lane, with its Hindi/English name board over the gate, the SUV parked under the porch, other vehicles along the lane, and the house registered in the collision world. The loading screen also lets you pick the time of day (Afternoon / Golden hour / Night) and the steering strength (Soft / Normal / Strong), like a proper open-world title screen.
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

## Run locally

Requires Node.js 20.19+ or 22.12+.

```bash
npm install
npm run dev        # Vite dev server
npm run build      # type-check + production build into dist/
npm run preview    # serve dist/ locally
```

## Rebuilding the map data

The baked world files in `public/world/` are committed so the game works out of the box. To regenerate them from OpenStreetMap:

```bash
npm run fetch:osm  # Overpass API, 2×2 tiles + dedupe → data_raw/raebareli.osm.json (gitignored)
npm run bake       # project, simplify, split into chunks → public/world/
```

- `scripts/fetch_osm.mjs` queries the Overpass API (`overpass-api.de`, with `kumi.systems` and `mail.ru` fallbacks) for the bounding box `south 26.185, west 81.195, north 26.265, east 81.295`: roads, buildings (ways + multipolygon relations), water, railways, green areas and named POIs.
- `scripts/bake_chunks.mjs` projects `(lat, lon)` to local metres with an equirectangular tangent-plane projection around the origin (same constants as `src/world/Projection.ts`), simplifies with Ramer–Douglas–Peucker (0.4 m), assigns realistic widths and heights, splits polylines at chunk borders, and writes `chunks/c_<cx>_<cz>.json`, `road_graph.json` and `manifest.json`.

## Project structure

```
scripts/            fetch_osm.mjs, bake_chunks.mjs — data pipeline
public/world/       baked manifest, road_graph and 250 m chunks (committed)
src/core/           Input, AudioSys, QualityScaler
src/world/          Projection, Textures, GeomUtil, SpatialHash, RoadBuilder,
                    BuildingBuilder, Props, ChunkManager, DayNightCycle, Landmarks
src/entities/       VehicleModels, Vehicle, PlayerController, TrafficAI,
                    PedestrianAI, PoliceAI
src/systems/        NavGraph, CameraRig, Gps, Effects, Missions
src/ui/             Hud, Minimap, TouchControls
src/main.ts         game loop, state, streaming, HUD wiring
```

## Tech

Vite · TypeScript · three.js · vanilla HTML/CSS. No UI frameworks; `base: './'` so every asset resolves on GitHub Pages.

**Deployment:** the live site is served by GitHub Pages from the `gh-pages` branch (a static copy of `dist/` with `.nojekyll`). `.github/workflows/deploy.yml` builds and deploys `./dist` through GitHub Actions (`actions/upload-pages-artifact@v3` + `actions/deploy-pages@v4`) on every push to `main`; to use it, set **Settings → Pages → Source** to **GitHub Actions**.

## Credits & licence

**Map data © OpenStreetMap contributors**, available under the [Open Database License (ODbL)](https://www.openstreetmap.org/copyright). This game is an independent fan project; it is not affiliated with or endorsed by Rockstar Games or the GTA franchise.
