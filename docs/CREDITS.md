# Credits and licences

This file lists every external source of map data, models, textures and sounds used by
**UP-33: Raebareli 1:1**, with its licence. If a source is not listed here, the game does
not use it.

## Map data

| Source | What we use | Licence | Link |
| --- | --- | --- | --- |
| © OpenStreetMap contributors | Roads, building footprints, water, railways, green areas, POIs, place names | Open Database License (ODbL) 1.0 | https://www.openstreetmap.org/copyright |
| Overture Maps Foundation — Buildings theme | Extra building footprints where OSM has none (OSM wins on overlap) | CDLA-Permissive-2.0 (data); source licences vary per feature | https://docs.overturemaps.org/attribution/ |
| Overture Maps Foundation — Transportation / Places themes | Road names and place names only when OSM has none; never invented | CDLA-Permissive-2.0 | https://docs.overturemaps.org/attribution/ |
| NASA SRTM 30 m (via AWS terrain tiles) and Copernicus DEM COP30 | Ground elevation grid and road elevation profiles | Public domain (NASA) / Copernicus licence | https://registry.opendata.aws/terrain-tiles/ , https://doi.org/10.5270/ESA-c5d3d65 |

In-game attribution is shown on the loading screen, the pause menu footer and in
`docs/BASELINE.md`. The running game makes **zero** map API calls: all data is baked
offline into `public/world/`.

## Not used

- Google Maps, Google Earth, Google Street View: **never** traced, scraped, screenshotted or
  derived from.
- No real brand logos, no real faces, no unblurred number plates or faces from photos.

## Graphics, models and textures

| Asset | Source | Licence |
| --- | --- | --- |
| PBR materials (asphalt, concrete, brick, stucco, tin, grass, ballast) and facade atlas | Generated procedurally in `src/world/Textures.ts` | Project code (MIT) |
| Vehicles, pedestrians, props, streetlights, trees | Generated procedurally in `src/entities/*Models.ts`, `src/world/Props.ts` | Project code (MIT) |
| GlTF rigged characters (`public/models/`) | None shipped yet — see PROGRESS.md Phase 4 | — |
| Photos and GPS tracks in `data_raw/survey/` | Supplied by the project owner | Project owner's own licence |

## Audio

| Sound | Source | Licence |
| --- | --- | --- |
| Engines, horn, siren, skid, crash, UI clicks, mission jingles | Synthesised with the Web Audio API in `src/core/AudioSys.ts` | Project code (MIT) |

## Code

- three.js (MIT) — https://threejs.org
- Vite (MIT), TypeScript (Apache-2.0)
- `@gltf-transform/cli` (MIT) for model compression, `tsx` (MIT) for headless tests,
  `playwright-core` (Apache-2.0) for the headless measurement script.
