# Asset Pipeline

Zero-CDN, `base: './'` compatible asset pipeline for **UP-33: Raebareli 1:1**.

Everything the game loads at runtime ships inside `public/` and is referenced with
relative paths only, so the built bundle works from any static host
(GitHub Pages, `https://<user>.github.io/raebareli-3d-map/`) without a CDN and
without server-side rewrites.

---

## 1. Decoders (`scripts/copy_decoders.mjs`)

```bash
npm run copy:decoders
```

Copies the **exact version-matched** decoder files out of
`node_modules/three/examples/jsm/libs/` into the served folder:

| Source (three r188)      | Destination          | Purpose                          |
| ------------------------ | -------------------- | -------------------------------- |
| `libs/basis/*`           | `public/basis/`      | KTX2 / Basis transcoder         |
| `libs/draco/*`           | `public/draco/`      | Draco geometry decoder (+ gltf/) |

The script also writes `public/decoders.json` recording the `three` version the
decoders were taken from, so a `three` upgrade that changes the decoder ABI is
detectable in CI.

The runtime loader (`src/core/AssetLoader.ts`) points at exactly these folders:

```ts
draco.setDecoderPath('./draco/');
ktx2.setTranscoderPath('./basis/');
```

Both are relative to the document base, so `base: './'` keeps working.

---

## 2. Model compression (`scripts/compress_models.mjs`)

```bash
npm run compress:models          # real run
npm run compress:models -- --dry # report only
```

Reads raw GLBs from `assets_raw/models/` and writes compressed GLBs to
`public/models/`, plus `public/models/manifest.json` describing every produced
model (category, triangle count, bone count, draw calls, byte size, valid flag).

### Geometry codec policy

| Category      | Codec    | Why                                                              |
| ------------- | -------- | ---------------------------------------------------------------- |
| pedestrians   | Meshopt  | Animated + spawned constantly; fast decode, keeps skinning alive |
| props         | Meshopt  | Spawned often, small                                              |
| vehicles      | Meshopt  | Spawned/destroyed at runtime                                      |
| buildings     | Meshopt  | Streamed in chunks                                               |
| hero landmark | Draco    | Static, loaded once and kept resident -> best ratio               |

### Texture codec policy

| Texture set                    | KTX2 codec | Reason                                   |
| ------------------------------ | ---------- | ---------------------------------------- |
| base colour / emissive         | ETC1S     | Small file size, RGB only is enough      |
| normal / occlusion / metal-rough | UASTC   | ETC1S quantisation destroys the gradients |

> **KTX-Software is required for KTX2 encoding.**
> Install [KTX-Software](https://github.com/KhronosGroup/KTX-Software) (4.4.0+)
> and make sure the `ktx` binary is on `PATH`. When the binary is missing the
> script still performs the geometry optimisation + Meshopt/Draco pass and
> leaves textures as PNG, printing a warning instead of failing the batch.

### Budgets (enforced, batch fails on violation)

| Category   | Triangles | File size | Draw calls | Bones |
| ---------- | --------- | --------- | ---------- | ----- |
| pedestrian | 8 000     | 500 kB    | 3          | 64    |
| prop       | 8 000     | 500 kB    | 3          | —     |
| vehicle    | 25 000    | 1.5 MB    | 5          | —     |
| building   | 20 000    | 1.5 MB    | 5          | —     |
| hero       | 60 000    | 4 MB      | 8          | —     |

**Initial load budget: < 5 MB gzipped.** Only the hero vehicle + the first
chunk of terrain/props are in the initial payload; everything else streams in
with the chunk manager.

### Verification

```bash
npx @gltf-transform/cli inspect public/models/<file>.glb
npx @gltf-transform/cli validate public/models/<file>.glb
npm run verify:models
```

`compress_models.mjs` runs `validate` + `inspect` on every produced file
automatically and exits non-zero if any file is invalid or over budget.

`scripts/verify_models.mjs` is the standalone gate for everything that ends
up in `public/models`. It reads the triangles, draw calls, bones and file size
of every glTF, runs the official glTF validator (the same engine the CLI uses)
and compares the result against the budget table. It exits non-zero when a
model is invalid or over budget:

```
$ npm run verify:models
Verifying 3 model(s) in public/models

? pedestrian_woman.glb              pedestrian 4 812 tris     412 kB       3 draws       58 bones     0 err / 0 warn
? vehicle_scorpio.glb               vehicle    18 240 tris    1.21 MB      4 draws       0 bones      0 err / 0 warn
? hero_station.glb                  hero       41 300 tris    2.84 MB      6 draws       0 bones      0 err / 0 warn

? all models are inside the budget and validate cleanly.
```

---

## 3. Runtime loader (`src/core/AssetLoader.ts`)

A single shared singleton, so the game never creates more than one decoder set:

```ts
const assetLoader = AssetLoader.instance;  // singleton, lazily created
await assetLoader.init(renderer);          // detectSupport(renderer) for KTX2

const model  = await assetLoader.load('./models/hero.glb');
const clone  = await assetLoader.spawnClone('./models/pedestrian.glb', true);
assetLoader.releaseClone(clone);          // detaches, keeps shared textures alive
assetLoader.clearCache();                 // drops cached models
assetLoader.dispose();                    // full teardown
```

* **One** `GLTFLoader`, **one** `DRACOLoader` (`./draco/`), **one** `KTX2Loader`
  (`./basis/`, `detectSupport(renderer)`), **one** `MeshoptDecoder` — created
  once in `init()` and reused for the lifetime of the page.
* Promise-based cache keyed by the normalised URL — concurrent requests for the
  same asset share a single in-flight promise, and a failed load is evicted so
  it cannot poison the cache.
* `spawnClone(url, isSkinned)` uses `SkeletonUtils.clone` for rigged meshes so
  the bone hierarchy and animations are preserved; every clone is tagged with
  the resources it owns exclusively.
* `releaseClone()` detaches the clone from the scene graph and disposes only
  the resources that are *not* shared with the cached template (geometry and
  textures of the cached model stay alive for the next spawn).
* Pedestrians use `mixer.uncacheRoot(root)` before releasing the clone so the
  animation mixer does not retain the rig.
* `clearCache()` disposes the cached templates (geometry, materials, textures),
  `releaseAllClones()` detaches live clones and `dispose()` tears the whole
  thing down, including the decoders.

---

## 4. Terrain & elevation baking

### DEM elevation

```bash
node scripts/bake_chunks.mjs --dem=srtm     # SRTM 30 m (HGT tiles) - default
node scripts/bake_chunks.mjs --dem=cop30    # Copernicus GLO-30 / COP30 (COG GeoTIFF)
node scripts/bake_chunks.mjs --dem=none     # flat world
```

[`scripts/dem.mjs`](../scripts/dem.mjs) is the elevation source module:

| Provider | Source | Format | Reader |
| -------- | ------ | ------ | ------ |
| `srtm` | NASA SRTM 1-arc-second, AWS terrain-tiles mirror | 3601 × 3601 `.hgt` (gzipped on the bucket) | built-in HGT reader, bilinear |
| `cop30` | Copernicus GLO-30 / COP30, `copernicus-dem-30m` S3 bucket | cloud-optimised GeoTIFF (`.tif`) | built-in pure-Node TIFF reader (tiled + striped, Deflate, predictor 2) — **no GDAL binary required** |

* `openDem({ provider, bbox, dir })` downloads and caches the tiles under
  `data_raw/elevation/` and returns a source exposing `elev(lat, lon)` in
  metres above sea level (`NaN` on void pixels). It returns `null` when no
  tile could be obtained, and the baker then degrades gracefully to the
  previous flat world instead of failing.
* `makeElevSampler(source, originElev)` turns a source into a bilinear sampler
  that returns metres **relative to the map origin**, filling voids with `0`.

### What the baker writes

[`scripts/bake_chunks.mjs`](../scripts/bake_chunks.mjs) samples the DEM **per
chunk vertex**, so the slopes are real rather than decorative:

| Chunk field | Meaning |
| ------------ | ------- |
| `terrain` | flat array of elevations, `terrainN × terrainN` (11 × 11) |
| `terrainN` | grid resolution (`11`) |
| `terrainStep` | grid spacing in metres (`25`) |
| `e` | per-road-piece elevation profile, one value per polyline point |

Bridges get a raised deck (4.4 m) blended over a 30 m ramp above the sampled
terrain, so the Sai River bed, the Sharda Canal banks, the railway crossings
and the bridge approaches all carry realistic slopes at runtime. The runtime
reads the grid back in [`src/world/ChunkManager.ts`](../src/world/ChunkManager.ts)
through `terrainHeightAt(x, z)` and feeds it to the vehicle suspension.

### Image helpers

[`scripts/imageio.mjs`](../scripts/imageio.mjs) is the dependency-free image
layer used by the bakers: PNG writing (truecolour `writePNG()` and indexed
`writePNGIndexed()`), PNG reading (`readPNG()`), PPM/PGM reading (`readPPM()`)
and a 6 × 6 × 6 web-safe palette with `nearestPaletteIndex()` for the ortho
atlases. There is no JPEG encoder — the atlas is deliberately written as
indexed PNG to stay inside the loading budget.

---

## 5. Ground (ortho) atlas baking

```bash
npm run bake:ground            # or: node scripts/bake_ground_atlas.mjs --size=512
```

[`scripts/bake_ground_atlas.mjs`](../scripts/bake_ground_atlas.mjs) bakes one
orthorectified ground/satellite atlas per chunk into
`public/world/ground/c_<cx>_<cz>.png` (indexed PNG, 512 px by default —
0.49 m/px for a 250 m chunk; `--size=1024` for a sharper layer) and records
`"ground"` / `"groundSize"` in the chunk JSON.

The ortho sources are read from `data_raw/imagery/ortho.png` (or `.ppm`) plus
the geo-tagged `data_raw/imagery/ortho.json`
(`{ "south": .., "west": .., "north": .., "east": .. }`); uncovered pixels are
written as fully transparent so the procedural ground shows through. The
runtime ([`src/world/ChunkManager.ts`](../src/world/ChunkManager.ts)) loads the
atlas as a per-chunk overlay material on top of the terrain grid.

No imagery is shipped with the repo, so `public/world/ground/` is empty until
ortho sources are placed in `data_raw/imagery/`; without them the baker prints
"No ortho imagery found" and the game falls back to the procedural terrain.

---

## 6. PBR material pipeline

[`src/world/Textures.ts`](../src/world/Textures.ts) generates everything from
canvas at runtime — no texture downloads, no CDN. A single `pbrSet()` helper
turns one procedural albedo canvas into a complete material set:

| Map | How it is derived |
| --- | --- |
| Albedo | the procedural canvas itself (aggregate, mortar, corrugations, trowel marks …) |
| Normal | Sobel pass over the albedo luminance, per surface strength |
| Roughness | albedo luminance remapped into a per-material range |
| Metalness | flat or value-driven (0 for stone, ~0.72 for corrugated tin) |
| AO | per-cell ambient occlusion derived from the albedo height field |

Material sets exist for **dusty asphalt, concrete, brick, terracotta, stucco,
corrugated tin/asbestos, roof plaster, grass, park ground, steel rail and
railway ballast**.

### Facade atlas

The same module packs an **8 × 4 atlas of 128 px cells** (24 cells) with
per-cell normal / roughness / metalness / AO maps:

| Cell | Content |
| ---- | ------- |
| 0–3 | windows (plain, shuttered, dark, grilled) |
| 4–9 | shop signboards |
| 10–11 | striped corrugated awnings |
| 12–13 | door, rolling shutter |
| 14–15 | dark window, stone cladding |
| 16 | **recessed balcony** (shaded opening, slab, painted railing) |
| 17 | **corrugated tin / asbestos roof sheet** |
| 18 | **shop front** (rolling shutter + Hindi/English board) |
| 19 | **window with AC condenser** |
| 20 | **painted band** |
| 21 | **window with grill** and curtain |
| 22 | **marble / tile skirting** |
| 23 | **down pipe** + bracket |

---

## 7. North Indian architecture, props and road decals

* [`src/world/BuildingBuilder.ts`](../src/world/BuildingBuilder.ts) runs
  rule-based facade grammars per building kind (residential, commercial,
  industrial, religious): recessed balconies cut into wall bands, parapet
  rings that follow the footprint, pitched corrugated tin/asbestos roofs on low
  houses and sheds, rooftop water tanks and wall-mounted AC condensers with
  drip stains, and shop bays with rolling shutters, striped awnings and
  Hindi/English signboards.
* [`src/world/Props.ts`](../src/world/Props.ts) adds street lights, trees and
  the overhead utility network: concrete poles with crossarms and insulators,
  sagging catenary cables strung along and across the street, and transformer
  drums clamped to the poles (all instanced, with scene-wide caps of 320
  poles, 2 800 cable segments and 160 transformers).
* [`src/world/RoadBuilder.ts`](../src/world/RoadBuilder.ts) paints the road
  decals: ragged potholes in the wheel tracks, repaired patches, oil stains,
  tyre skids, kerb dirt, zebra crossings and speed breakers — each on its own
  height layer so the decals never z-fight.

---

## 8. People & traffic

* [`src/entities/PedestrianAI.ts`](../src/entities/PedestrianAI.ts) spawns
  **rigged glTF humanoids** through `AssetLoader.instance.spawnClone(url, true)`
  and drives them with an `AnimationMixer` that cross-fades the clips `idle`,
  `walk`, `fall` and `get_up` (clip names are matched case-insensitively and
  missing clips are tolerated). Behaviour: planar waypoint walking with
  shortest-angle `atan2` heading, automatic crosswalk pauses, knockback slide
  (no teleport) → `fall` → `get_up` → `walk`, and a clean `dispose()` that
  uncaches the mixer root and releases the clone. When no model is available
  the pedestrian falls back to a shared procedural vertex-coloured mesh.
* [`src/entities/PedestrianManager.ts`](../src/entities/PedestrianManager.ts)
  owns a **quality-scaled pool**: `maxActive` from
  `QualityScaler.settings.maxActivePedestrians`, `activeRadius` (frozen
  pedestrians) and `despawnRadius` (recycled pedestrians) from the same
  settings object, `registerChunk()` / `unregisterChunk()` to add and remove
  sidewalk paths as chunks stream, `getActivePedestrians()` for the HUD and
  debug overlay, throttled distance checks (a few times per second) and an
  optional physical ragdoll pool (`src/entities/Ragdoll.ts`) on the High tier.

---

## 9. Vehicles

* [`src/entities/VehicleModels.ts`](../src/entities/VehicleModels.ts) builds
  the car paint as a `MeshPhysicalMaterial` with **clearcoat car paint**
  (`clearcoat: 1.0`, `clearcoatRoughness: 0.05`), **transmissive glass**
  (`transmission`, `ior`, thickness) and a night **headlight cookie projector
  rig** (a cookie-textured spotlight plus a matching ground light pool).

  > **Texture-unit budget.** Every spotlight that owns a `map` (a cookie)
  > consumes one texture unit in *every* lit shader of the scene
  > (`spotLightMap[]`), and WebGL2 only exposes `MAX_TEXTURE_IMAGE_UNITS = 16`.
  > Combined with the CSM cascades (4 shadow maps) and the PBR material maps
  > (albedo / normal / roughness / metalness / AO) that budget is nearly
  > exhausted, so **only the vehicle the player drives keeps the textured
  > spotlight** (`Vehicle.setHeadlightCookie()`). All other vehicles keep the
  > additive ground pool that renders the very same cookie on the road, which
  > keeps the number of texture units per shader at ~11.
* [`src/entities/Vehicle.ts`](../src/entities/Vehicle.ts) adds a **4-wheel
  raycast suspension** (per-axle spring stiffness, compression/rebound damping,
  anti-roll bars fitted over the wheel contact heights) and a **simplified
  Pacejka** lateral tyre curve whose peak grip follows the surface (asphalt,
  dusty shoulder, dirt) and the handbrake, which kills most of the rear grip so
  the car oversteers and drifts. The suspension is gated by
  `QualityScaler.settings.vehicleSuspension`.

---

## 10. Lighting, atmosphere & post-processing

### Sky and atmosphere (`src/world/DayNightCycle.ts`)

The sky is a custom dome shader (radius 5200 m) that evaluates a Rayleigh +
Mie scattering model: `uTurbidity`, `uRayleigh`, `uMieCoefficient`,
`uMieDirectionalG`, `uSunSize` and `uSunLight` drive the horizon glow and
the sun disc, `uGodRayStrength` adds the volumetric haze term and the
`VOLUMETRICS` define compiles it out on the Low tier. Every preset (Morning
Mist, Noon, Golden Hour, Night) carries its own scattering values, and the
same values feed the PMREM environment map that lights the clearcoat car paint
and the glass. `configureQuality({ csm, volumetrics, shadowSize, pbrHigh })`
re-compiles the sky when the tier changes, `setVolumetricsEnabled(on)`
toggles the haze at runtime, and `sunDirection` / `sunColor` /
`sunIntensity` expose the live light state to the shadow and post-processing
systems.

### Cascaded shadow maps (`src/world/CsmShadows.ts`)

three.js supports only one shadow map per directional light, so a single
player-following shadow camera has to compromise between razor sharp near
shadows and shimmering distant ones. `CsmShadows` splits the view frustum into
up to four cascades (High: 4, Medium: 3, Low: 1), each with its own shadow map
and therefore its own texel density.

It deliberately does **not** use `csm.setupMaterial()` per material: this
project creates materials all over the place (per chunk, per vehicle, per
pedestrian, per landmark) and one forgotten material would silently lose its
shadows. Instead the two light chunks (`lights_pars_begin`,
`lights_fragment_begin`) are patched exactly once and the three cascade
uniforms are handed to *every* material through
`Material.prototype.onBeforeCompile`. The patched fragment chunk resolves the
cascade from the fragment depth and applies only that cascade's shadow map, so
every material in the game - past, present or future - behaves identically and
needs no opt-in. While the cascades are active the legacy sun light is hidden
so the sunlight is never counted twice, and the cascade lights follow the sun
colour, intensity and direction of the current time of day (`syncSun`).

### Post-processing (`src/systems/PostFX.ts`)

`PostFX` owns an `EffectComposer` with a half-float render target and its
own `DepthTexture`:

| Pass | What it does | Gate |
| --- | --- | --- |
| `RenderPass` | the scene, into the composer buffer | always |
| `CompositePass` | SSAO contact shadows + SSR from the depth buffer | `ao`, `reflections` |
| `GodRayPass` | volumetric haze around the sun in screen space | `volumetrics` |
| `MotionBlurPass` | velocity blur driven by the camera rotation | `motionBlur` |
| `UnrealBloomPass` | thresholded HDR bloom (head lights, brake lights, light bars) | `bloom` |
| `OutputPass` | ACES tone mapping + sRGB | always |

The composite pass reconstructs the view position from the fragment's own NDC
depth (`uProjectionInverse`), derives the normal from central differences and
then marches an AO kernel and a view-space reflection ray. The sun position is
projected into normalised screen space every frame (`setSunScreenPosition`),
the blur strength follows the speed and the nitro (`setMotionStrength`) and
the camera rotation steers the blur direction.

When no effect is enabled the composer is bypassed entirely and the renderer
draws straight to the canvas, so the Low tier pays nothing.

> Note: three.js applies tone mapping only when it renders to the canvas, so
> the scene is rendered into a linear half-float buffer and `OutputPass` does
> the ACES + sRGB conversion at the end of the chain.

---

## 11. Quality gating

All expensive features are gated by [`src/core/QualityScaler.ts`](../src/core/QualityScaler.ts)
(`Auto` / `High` / `Medium` / `Low`):

| Feature            | Auto / High | Medium | Low |
| ------------------ | ----------- | ------ | --- |
| Cascaded shadows (`csm`) | on (4 cascades) | on (3) | off (1) |
| Ambient occlusion (`ao`) | on | off | off |
| Bloom (`bloom`) | on | on | off |
| Reflections (`reflections`) | on | off | off |
| Motion blur (`motionBlur`) | on | on | off |
| High-detail PBR (`pbrHigh`) | on | on | off |
| Ragdolls (`ragdolls`) | on | off | off |
| Vehicle suspension (`vehicleSuspension`) | on | on | off |
| Volumetrics (`volumetrics`) | on | on | off |
| Active pedestrians | 48 | 26 | 12 |
| Pedestrian active radius | 120 m | 80 m | 50 m |
| Pedestrian despawn radius | 210 m | 150 m | 95 m |

Every flag above is live. `applyQuality()` in `src/main.ts` pushes them into
`DayNightCycle.configureQuality()`, `CsmShadows.apply()`,
`PostFX.setSettings()`, `setFacadeQuality()` and every vehicle
(`Vehicle.setQuality()` / `Vehicle.enableHeadlightCookies()`), so switching
tier at runtime - from the in-game settings menu or from the auto-scaler -
takes effect without a reload.

---

## 12. Budgets & current asset state

The hard per-category budgets are the table in [section 2](#2-model-compression-scriptscompress_modelsmjs):
**initial load < 5 MB gzipped**, vehicles ≤ 25 000 tris / ≤ 1.5 MB / ≤ 5 draw
calls, pedestrians ≤ 8 000 tris / ≤ 500 kB / ≤ 64 bones. `compress_models.mjs`
treats them as limits and exits non-zero when a model is invalid or over
budget. In practice the working targets are ≈ 15 000 triangles for a vehicle
and ≈ 5 000 for a pedestrian, so there is headroom below the hard ceilings.

### No GLB assets ship yet

`public/models/` currently contains **only `.gitkeep` and `manifest.json`** —
no `.glb` file has been produced or committed, because the raw source models
have not been dropped into `assets_raw/models/` yet. The game therefore
renders every vehicle, pedestrian and prop procedurally at runtime.

That means the verification commands have nothing to run against:

```bash
npm run verify:models
# ? no models in public\models - nothing to verify.
```

`npm run compress:models` reports "no .glb files found in assets_raw/models"
and leaves the existing manifest in place. Drop the raw models into
`assets_raw/models/` (the file name selects the budget category, e.g.
`ped_woman.glb`, `scorpio.glb`, `hero_station.glb`) and run `npm run assets`
to produce the compressed, budget-checked GLBs in `public/models/`.
