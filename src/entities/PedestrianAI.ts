/**
 * PedestrianAI.ts
 * Lifelike pedestrians for "UP-33: Raebareli 1:1".
 *
 * Two visual back-ends share a single behaviour model:
 *  1. a **rigged glTF humanoid** - loaded through the shared `AssetLoader`
 *     (DRACO / KTX2 / Meshopt), upgraded to `MeshPhysicalMaterial` with
 *     `sheen` on the cloth-like materials and animated by an
 *     `AnimationMixer` that cross-fades the clips `idle`, `walk`, `fall`
 *     and `get_up` (matched case-insensitively, missing clips tolerated);
 *  2. a **procedural fallback** - the merged vertex-coloured mesh that was
 *     used before, kept until the glTF arrives (and forever if the model
 *     file does not exist).
 *
 * The glTF is fetched asynchronously, so the frame is never blocked:
 * pedestrians walk around with the procedural mesh while the model is still
 * in flight.  A missing / broken model file is a *soft* failure - the load
 * promise rejects, the error is swallowed and the procedural pedestrians keep
 * working, so the game always runs.
 *
 * Behaviour:
 *  - planar waypoint walking with shortest-angle `atan2` heading and a
 *    bounded turn rate (no instant snapping), easing into and out of speed;
 *  - automatic crosswalk pauses: the pedestrian plays `idle` for
 *    `pauseSeconds` before it continues;
 *  - `hit()` applies an impulse and lets the body *slide* with friction
 *    (instead of teleporting), plays `fall`, then `get_up` -> `walk`;
 *  - clean `dispose()`: `mixer.uncacheRoot()`, `mixer.stopAllAction()`,
 *    `AssetLoader.releaseClone()` and disposal of the procedural assets.
 *
 * Public API
 * ----------
 * Legacy (pooled) usage - unchanged, main.ts keeps working:
 *     const peds = new PedestrianAI(scene, 16);
 *     peds.onPedHit = (x, z) => { ... };
 *     peds.update(dt, chunkManager, px, pz, range, vehicle);
 *     peds.punch(px, pz, yaw);
 * Single-agent usage (used by PedestrianManager):
 *     const ped = new PedestrianAI(scene, { modelUrl, quality, renderer });
 *     ped.setTarget(x, z); ped.setPause(1.5); ped.hit(dx, dz, power);
 *     ped.step(dt); ped.dispose();
 */
import * as THREE from 'three';
import { GeoBuilder } from '../world/GeomUtil';
import type { ChunkManager } from '../world/ChunkManager';
import type { Vehicle } from './Vehicle';
import { RagdollPool } from './Ragdoll';
import { AssetLoader } from '../core/AssetLoader';
import type { QualityScaler } from '../core/QualityScaler';

/** Names of the animation clips the system understands. */
export type PedestrianClipName = 'idle' | 'walk' | 'fall' | 'get_up';

/** Cross-fade duration between two clips (seconds). */
const CLIP_FADE = 0.25;
/** number of procedural colour variants */
export const PED_VARIANT_COUNT = 6;
/** maximum yaw change per second while walking (rad/s) */
const TURN_RATE = 4.2;
/** acceleration / deceleration of the walk speed (m/s^2) */
const ACCEL = 3.0;
const DECEL = 5.0;
/** distance to the waypoint at which the pedestrian "arrives" */
const ARRIVE_DIST = 0.45;
/** ground friction of a knocked-down pedestrian (1/s) */
const SLIDE_FRICTION = 3.6;
/** how long the `fall` clip runs before `get_up` starts (seconds) */
const FALL_TIME = 0.55;

const PED_VARIANTS: { shirt: string; pants: string; skin: string }[] = [
  { shirt: '#c0392b', pants: '#243b5e', skin: '#b9784f' },
  { shirt: '#2e86c1', pants: '#1b1d22', skin: '#8d5a36' },
  { shirt: '#e8e2d0', pants: '#6b5b3e', skin: '#c68a62' },
  { shirt: '#27ae60', pants: '#3a3f4a', skin: '#a56a42' },
  { shirt: '#f39c12', pants: '#2c3e50', skin: '#7a4a2c' },
  { shirt: '#8e44ad', pants: '#20242c', skin: '#c99270' },
];

/** The colour scheme of a pedestrian variant (used by the ragdoll pool). */
export function pedestrianLook(variant: number): { shirt: string; pants: string; skin: string } {
  return PED_VARIANTS[variant % PED_VARIANTS.length];
}

/** Options for a single pedestrian (or for a whole pool). */
export interface PedestrianOptions {
  /** glTF URL of the rigged humanoid. `null` / '' disables the rigged path. */
  modelUrl?: string | null;
  /** quality scaler - gates the PBR sheen pass and the ragdoll knockdowns. */
  quality?: QualityScaler | null;
  /** renderer, needed once to initialise the shared AssetLoader (KTX2). */
  renderer?: THREE.WebGLRenderer | null;
  /** colour variant of the procedural fallback (0..PED_VARIANT_COUNT-1). */
  variant?: number;
  /** seconds the pedestrian needs to get up again after a knockdown. */
  recoveryTime?: number;
}

/** Live state of one pedestrian (the legacy `peds` array still exposes this). */
export interface PedestrianState {
  /** the object that is positioned in the world (holder of the visual) */
  mesh: THREE.Object3D;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  phase: number;
  active: boolean;
  /** seconds left of the knockdown timer */
  downT: number;
  variant: number;
}

// ---------------------------------------------------------------------------
// procedural fallback assets (shared per scene, reference counted)
// ---------------------------------------------------------------------------

function buildPedGeometry(variant: number): THREE.BufferGeometry {
  const v = PED_VARIANTS[variant % PED_VARIANTS.length];
  const g = new GeoBuilder();
  const shirt = new THREE.Color(v.shirt);
  const pants = new THREE.Color(v.pants);
  const skin = new THREE.Color(v.skin);
  const hair = new THREE.Color('#14100d');
  const shoe = new THREE.Color('#15161a');
  // legs
  g.addBox(-0.1, 0, 0.0, 0.86, 0.075, 0.085, pants.r, pants.g, pants.b);
  g.addBox(0.1, 0, 0.0, 0.86, 0.075, 0.085, pants.r, pants.g, pants.b);
  g.addBox(-0.1, 0.04, 0.0, 0.09, 0.08, 0.13, shoe.r, shoe.g, shoe.b);
  g.addBox(0.1, 0.04, 0.0, 0.09, 0.08, 0.13, shoe.r, shoe.g, shoe.b);
  // torso
  g.addBox(0, 0, 0.86, 1.45, 0.21, 0.115, shirt.r, shirt.g, shirt.b);
  // arms
  g.addBox(-0.28, 0, 0.88, 1.42, 0.055, 0.06, shirt.r, shirt.g, shirt.b);
  g.addBox(0.28, 0, 0.88, 1.42, 0.055, 0.06, shirt.r, shirt.g, shirt.b);
  g.addBox(-0.28, 0, 0.74, 0.9, 0.05, 0.055, skin.r, skin.g, skin.b);
  g.addBox(0.28, 0, 0.74, 0.9, 0.05, 0.055, skin.r, skin.g, skin.b);
  // head + hair
  g.addBox(0, 0, 1.5, 1.74, 0.115, 0.115, skin.r, skin.g, skin.b);
  g.addBox(0, -0.01, 1.68, 1.78, 0.125, 0.125, hair.r, hair.g, hair.b);
  // women's dupatta / shoulder cloth for every third variant
  if (variant % 3 === 2) {
    const d = new THREE.Color(variant % 2 ? '#e74c3c' : '#f1c40f');
    g.addBox(0, 0, 1.15, 1.46, 0.225, 0.13, d.r, d.g, d.b);
  }
  const geo = g.build();
  return geo ?? new THREE.BufferGeometry();
}

/** Geometry + material of the procedural fallback, shared by all pedestrians. */
class ProceduralAssets {
  readonly geos: THREE.BufferGeometry[] = [];
  readonly mat: THREE.MeshStandardMaterial;
  private refs = 0;

  constructor() {
    this.mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.0 });
    for (let i = 0; i < PED_VARIANT_COUNT; i++) this.geos.push(buildPedGeometry(i));
  }

  acquire(): void { this.refs++; }

  release(): void {
    this.refs--;
    if (this.refs > 0) return;
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.mat.dispose();
  }
}

const fallbackAssets = new WeakMap<THREE.Scene, ProceduralAssets>();

function acquireFallback(scene: THREE.Scene): ProceduralAssets {
  let a = fallbackAssets.get(scene);
  if (!a) {
    a = new ProceduralAssets();
    fallbackAssets.set(scene, a);
  }
  a.acquire();
  return a;
}

// ---------------------------------------------------------------------------
// rigged model loading (shared, soft failing)
// ---------------------------------------------------------------------------

interface ModelBundle {
  url: string;
  clips: Map<PedestrianClipName, THREE.AnimationClip>;
}

/**
 * Model bundles are cached per URL for the whole process, so a *missing*
 * model file is requested exactly once - every pedestrian of every pool then
 * reuses the same (failed) promise instead of hammering the network.
 */
const modelBundles = new Map<string, Promise<ModelBundle | null>>();

/** Clear the cached model bundles (retry after the model was added). */
export function resetPedestrianModelCache(): void {
  modelBundles.clear();
}

/**
 * The models that actually ship with the build.
 *
 * `public/models/manifest.json` is written by `npm run compress:models` and
 * lists every compressed GLB that was published.  Consulting it before we
 * request a GLB avoids a guaranteed 404 for assets that were never shipped
 * (the procedural pedestrian is used instead).  A missing / broken manifest
 * resolves to `null`, which means "unknown" - the direct load is then tried.
 */
let shippedModelsPromise: Promise<Set<string> | null> | null = null;

function shippedModels(): Promise<Set<string> | null> {
  if (!shippedModelsPromise) {
    shippedModelsPromise = fetch('./models/manifest.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((m) => {
        // A readable manifest is authoritative: an empty model list means
        // "nothing was shipped" and no GLB may be requested.  Only an
        // unusable manifest resolves to `null` ("unknown").
        const list = m && Array.isArray(m.models) ? (m.models as { file?: string }[]) : null;
        if (!list) return null;
        const files = list.map((x) => (x && x.file ? String(x.file) : '')).filter(Boolean);
        return new Set(files.map((f) => f.replace(/^\.\//, '')));
      })
      .catch(() => null);
  }
  return shippedModelsPromise;
}

function normaliseClipName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const CLIP_ALIASES: Record<PedestrianClipName, string[]> = {
  idle: ['idle', 'idlestance', 'stand', 'standing', 'breathe', 'wait'],
  walk: ['walk', 'walking', 'walkcycle', 'walkforward', 'run'],
  fall: ['fall', 'falling', 'collapse', 'hit', 'knockdown', 'death'],
  get_up: ['getup', 'getupfromfloor', 'rise', 'standup', 'recover', 'recoverfromfloor'],
};

/**
 * Pick the four clips we need out of the glTF animations.  Names are matched
 * case-insensitively (and ignoring spaces / underscores); missing clips are
 * simply not mapped - the caller then falls back to the procedural visuals.
 */
function pickClips(animations: THREE.AnimationClip[]): Map<PedestrianClipName, THREE.AnimationClip> {
  const out = new Map<PedestrianClipName, THREE.AnimationClip>();
  const names = Object.keys(CLIP_ALIASES) as PedestrianClipName[];
  for (const name of names) {
    const aliases = CLIP_ALIASES[name];
    let clip = animations.find((a) => aliases.includes(normaliseClipName(a.name)));
    if (!clip) clip = animations.find((a) => aliases.some((al) => normaliseClipName(a.name).startsWith(al)));
    if (clip) out.set(name, clip);
  }
  return out;
}

/**
 * Load the rigged humanoid.  Never rejects: a failure resolves to `null` and
 * the caller keeps the procedural pedestrian.
 */
function loadModelBundle(url: string, renderer: THREE.WebGLRenderer | null): Promise<ModelBundle | null> {
  const cached = modelBundles.get(url);
  if (cached) return cached;
  const promise = (async (): Promise<ModelBundle | null> => {
    try {
      // Only request a GLB that the build actually ships.
      const shipped = await shippedModels();
      if (shipped && !shipped.has(url.replace(/^\.\//, ''))) return null;
      // KTX2 support detection needs the renderer; without it we simply try
      // to load (and fail softly if the loader was never initialised).
      if (renderer) await AssetLoader.instance.init(renderer);
      const gltf = await AssetLoader.instance.load(url);
      return { url, clips: pickClips(gltf.animations) };
    } catch {
      // soft failure: no model file, no network, broken file - keep walking.
      return null;
    }
  })();
  modelBundles.set(url, promise);
  return promise;
}

// ---------------------------------------------------------------------------
// small maths helpers
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Move `cur` towards `target` with a maximum rate (units per second). */
function approach(cur: number, target: number, rate: number, dt: number): number {
  const d = target - cur;
  const step = rate * dt;
  if (Math.abs(d) <= step) return target;
  return cur + Math.sign(d) * step;
}

/** Shortest signed angle from `a` to `b` (radians, -PI..PI). */
function angleDelta(a: number, b: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// ---------------------------------------------------------------------------
// PedestrianAI
// ---------------------------------------------------------------------------

export class PedestrianAI {
  /** default glTF of the rigged humanoid (may be overridden per instance). */
  static MODEL_URL = './models/pedestrian.glb';

  /** legacy view on the pooled pedestrians (single mode: one entry). */
  readonly peds: PedestrianState[] = [];
  /** called whenever a pedestrian is knocked down by the player */
  onPedHit: ((x: number, z: number) => void) | null = null;

  private readonly scene: THREE.Scene;
  private readonly fallback: ProceduralAssets;
  private readonly options: PedestrianOptions;
  private readonly variant: number;
  private readonly recoveryTime: number;

  /** pool mode: the children managed by this instance */
  private readonly children: PedestrianAI[] = [];
  private readonly isPool: boolean;
  private ragdolls: RagdollPool | null = null;

  // ---- visual ----
  private readonly holder = new THREE.Object3D();
  private procMesh: THREE.Mesh | null = null;
  private modelRoot: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private readonly actions = new Map<PedestrianClipName, THREE.AnimationAction>();
  private currentAction: THREE.AnimationAction | null = null;
  private currentClip: PedestrianClipName | null = null;
  private readonly ownedMaterials: THREE.Material[] = [];
  private modelReady = false;

  // ---- state ----
  private x = 0;
  private z = 0;
  private yaw = 0;
  private speed = 0;
  private targetSpeed = 1.25;
  private tx = 0;
  private tz = 0;
  private hasTarget = false;
  private pauseT = 0;
  private slideVx = 0;
  private slideVz = 0;
  private phase = 0;
  private tilt = 0;
  private mode: 'idle' | 'walk' | 'fall' | 'getup' = 'idle';
  private modeT = 0;
  private downT = 0;
  private active = false;
  private arrived = false;
  private disposed = false;
  /** seconds left before a knocked-down pedestrian is recycled (pool mode) */
  private respawnTimer = 0;
  private readonly stateObj: PedestrianState;

  /** number of ragdolls currently falling / lying (debug + tests) */
  get ragdollCount(): number { return this.ragdolls ? this.ragdolls.activeCount : 0; }

  /**
   * @param scene      the scene the pedestrian lives in
   * @param countOrOptions  a number creates a *pool* of that many pedestrians
   *                        (legacy API), an options object creates a *single*
   *                        pedestrian (used by PedestrianManager).
   */
  constructor(scene: THREE.Scene, countOrOptions?: number | PedestrianOptions) {
    this.scene = scene;
    this.fallback = acquireFallback(scene);

    if (typeof countOrOptions === 'number') {
      // ---- pool mode (legacy) -------------------------------------------
      this.isPool = true;
      this.options = {};
      this.variant = 0;
      this.recoveryTime = 1.0;
      this.stateObj = this.makeState();
      const count = Math.max(0, Math.floor(countOrOptions));
      for (let i = 0; i < count; i++) {
        const child = new PedestrianAI(scene, { variant: i % PED_VARIANT_COUNT });
        this.children.push(child);
        this.peds.push(child.stateObj);
      }
      this.ragdolls = new RagdollPool(scene);
      return;
    }

    // ---- single agent mode ----------------------------------------------
    this.isPool = false;
    this.options = countOrOptions ?? {};
    this.variant = (this.options.variant ?? 0) % PED_VARIANT_COUNT;
    this.recoveryTime = this.options.recoveryTime ?? 1.0;
    this.stateObj = this.makeState();
    this.peds.push(this.stateObj);
    this.buildVisual();
    this.startModelLoad();
  }

  // -------------------------------------------------------------------------
  // construction helpers
  // -------------------------------------------------------------------------

  private makeState(): PedestrianState {
    return {
      mesh: this.holder,
      x: 0, z: 0, yaw: 0, speed: 0, phase: 0,
      active: false, downT: 0, variant: this.variant,
    };
  }

  /** Build the procedural fallback mesh and place the holder in the scene. */
  private buildVisual(): void {
    this.holder.name = 'pedestrian';
    this.holder.matrixAutoUpdate = true;
    this.holder.visible = false;
    this.scene.add(this.holder);

    const mesh = new THREE.Mesh(this.fallback.geos[this.variant], this.fallback.mat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.visible = true;
    this.holder.add(mesh);
    this.procMesh = mesh;
  }

  /** Kick off the asynchronous glTF load; the pedestrian stays procedural. */
  private startModelLoad(): void {
    const url = this.options.modelUrl ?? PedestrianAI.MODEL_URL;
    if (!url) return;
    void loadModelBundle(url, this.options.renderer ?? null).then((bundle) => {
      if (!bundle || this.disposed) return;
      void this.applyModel(bundle);
    });
  }

  /** Attach the rigged clone and set up the mixer. */
  private async applyModel(bundle: ModelBundle): Promise<void> {
    try {
      const clone = await AssetLoader.instance.spawnClone(bundle.url, true);
      if (this.disposed) {
        AssetLoader.instance.releaseClone(clone);
        return;
      }
      this.modelRoot = clone;
      this.holder.add(clone);
      clone.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.castShadow = true;
        m.receiveShadow = true;
        m.material = this.upgradeMaterial(m.material);
      });

      this.mixer = new THREE.AnimationMixer(clone);
      for (const [name, clip] of bundle.clips) {
        this.actions.set(name, this.mixer.clipAction(clip));
      }
      this.modelReady = true;
      if (this.procMesh) this.procMesh.visible = false;
      this.currentClip = null;
      this.playClip(this.mode === 'walk' ? 'walk' : 'idle');
    } catch {
      // the clone could not be created - stay with the procedural mesh
      this.modelReady = false;
    }
  }

  /**
   * Upgrade a loaded material to `MeshPhysicalMaterial` and add a fabric
   * sheen to the cloth-like materials.  The upgraded materials are owned by
   * this pedestrian and disposed in `dispose()`.
   */
  private upgradeMaterial(material: THREE.Material | THREE.Material[]): THREE.Material | THREE.Material[] {
    const pbrHigh = this.options.quality ? this.options.quality.settings.pbrHigh : true;
    const convert = (m: THREE.Material): THREE.Material => {
      if (!pbrHigh) return m;
      const phys = m as THREE.MeshPhysicalMaterial;
      if (phys.isMeshPhysicalMaterial) {
        this.applySheen(phys, m.name);
        return phys;
      }
      const std = m as THREE.MeshStandardMaterial;
      if (!std.isMeshStandardMaterial) return m;
      const p = new THREE.MeshPhysicalMaterial();
      p.name = std.name;
      p.color.copy(std.color);
      p.map = std.map;
      p.normalMap = std.normalMap;
      p.normalScale.copy(std.normalScale);
      p.roughnessMap = std.roughnessMap;
      p.metalnessMap = std.metalnessMap;
      p.aoMap = std.aoMap;
      p.emissive.copy(std.emissive);
      p.emissiveIntensity = std.emissiveIntensity;
      p.emissiveMap = std.emissiveMap;
      p.roughness = std.roughness;
      p.metalness = std.metalness;
      p.vertexColors = std.vertexColors;
      p.flatShading = std.flatShading;
      p.side = std.side;
      p.transparent = std.transparent;
      p.opacity = std.opacity;
      p.alphaTest = std.alphaTest;
      p.envMapIntensity = std.envMapIntensity;
      this.applySheen(p, std.name);
      this.ownedMaterials.push(p);
      return p;
    };
    if (Array.isArray(material)) return material.map(convert);
    return convert(material);
  }

  /** Fabric sheen for the clothing materials of the model. */
  private applySheen(m: THREE.MeshPhysicalMaterial, name: string): void {
    if (!/cloth|fabric|shirt|pants|trouser|dress|skirt|top|coat|suit|saree|lehenga|kurta|dupatta|shalwar|jacket|sweater|jean/i.test(name)) return;
    m.sheen = 0.65;
    m.sheenColor.copy(m.color).lerp(new THREE.Color(0xffffff), 0.35);
    m.sheenRoughness = 0.55;
  }

  // -------------------------------------------------------------------------
  // public single-agent API (used by PedestrianManager)
  // -------------------------------------------------------------------------

  /** true when the rigged humanoid is in use */
  get isRigged(): boolean { return this.modelReady; }
  /** true when the pedestrian is knocked down */
  get isDown(): boolean { return this.mode === 'fall' || this.mode === 'getup'; }
  /** true when the pedestrian is alive (not knocked down) and visible */
  get isActive(): boolean { return this.active; }
  /** world position of the pedestrian */
  get position(): { x: number; z: number } { return { x: this.x, z: this.z }; }
  /** current facing (radians) */
  get heading(): number { return this.yaw; }
  /** the object placed in the scene (holder of the visual) */
  get object3D(): THREE.Object3D { return this.holder; }

  /** Teleport the pedestrian and (re)start it walking towards (tx,tz). */
  place(x: number, z: number, yaw: number, tx?: number, tz?: number): void {
    this.x = x;
    this.z = z;
    this.yaw = yaw;
    this.active = true;
    this.downT = 0;
    this.mode = 'idle';
    this.modeT = 0;
    this.slideVx = 0;
    this.slideVz = 0;
    this.speed = 0;
    this.tilt = 0;
    this.holder.visible = true;
    if (tx !== undefined && tz !== undefined) this.setTarget(tx, tz);
    else { this.hasTarget = false; }
    this.playClip('idle');
    this.syncState();
  }

  /** Set the waypoint the pedestrian walks to. */
  setTarget(tx: number, tz: number): void {
    this.tx = tx;
    this.tz = tz;
    this.hasTarget = true;
  }

  /** Forget the current waypoint (the pedestrian stands still). */
  clearTarget(): void {
    this.hasTarget = false;
  }

  /** True while the pedestrian still has a waypoint to walk to. */
  get hasWaypoint(): boolean { return this.hasTarget; }

  /** Distance from the pedestrian to its waypoint. */
  get waypointDistance(): number {
    if (!this.hasTarget) return 0;
    return Math.hypot(this.tx - this.x, this.tz - this.z);
  }

  /** True once the pedestrian reached its waypoint (consumed by `consumeArrived`). */
  consumeArrived(): boolean {
    if (!this.arrived) return false;
    this.arrived = false;
    return true;
  }

  /** Small positional nudge (used to sidestep the player). */
  nudge(dx: number, dz: number): void {
    this.x += dx;
    this.z += dz;
  }

  /** Crosswalk pause: stand still and play `idle` for `seconds`. */
  setPause(seconds: number): void {
    if (seconds <= 0) return;
    this.pauseT = seconds;
    this.playClip('idle');
  }

  /** Desired walking speed (m/s). */
  setWalkSpeed(speed: number): void {
    this.targetSpeed = Math.max(0, speed);
  }

  /** Show / hide the visual (used while a ragdoll replaces the pedestrian). */
  setVisualVisible(visible: boolean): void {
    this.holder.visible = visible;
  }

  /**
   * Knock the pedestrian down: an impulse is applied and the body *slides*
   * with friction (no teleport), `fall` is played, then `get_up` -> `walk`.
   */
  hit(dirX: number, dirZ: number, power = 4.5): void {
    const len = Math.hypot(dirX, dirZ);
    const nx = len > 1e-4 ? dirX / len : 1;
    const nz = len > 1e-4 ? dirZ / len : 0;
    this.slideVx = nx * power;
    this.slideVz = nz * power;
    this.hasTarget = false;
    this.speed = 0;
    this.mode = 'fall';
    this.modeT = FALL_TIME;
    this.downT = FALL_TIME + this.recoveryTime;
    this.playClip('fall');
  }

  /**
   * Advance the behaviour and the animation by `dt` seconds.
   * The manager only calls this for pedestrians inside `pedActiveRadius`.
   */
  step(dt: number): void {
    if (this.disposed) return;
    const d = Math.min(Math.max(dt, 0), 1 / 20);
    switch (this.mode) {
      case 'fall': this.stepFall(d); break;
      case 'getup': this.stepGetUp(d); break;
      default: this.stepWalk(d); break;
    }
    if (this.mixer) this.mixer.update(d);
    this.updateVisual();
    this.syncState();
  }

  /** Stop the pedestrian and hide it. */
  deactivate(): void {
    this.active = false;
    this.hasTarget = false;
    this.speed = 0;
    this.holder.visible = false;
    this.syncState();
  }

  /** Bring the pedestrian back (used when it is recycled from the pool). */
  reactivate(): void {
    this.active = true;
    this.holder.visible = true;
    this.downT = 0;
    this.mode = 'idle';
    this.slideVx = 0;
    this.slideVz = 0;
    this.tilt = 0;
    this.speed = 0;
  }

  // -------------------------------------------------------------------------
  // behaviour
  // -------------------------------------------------------------------------

  private stepWalk(dt: number): void {
    // crosswalk pause: stand still and wait for the green light
    if (this.pauseT > 0) {
      this.pauseT -= dt;
      this.speed = approach(this.speed, 0, DECEL, dt);
      this.playClip('idle');
      if (this.pauseT <= 0) {
        this.pauseT = 0;
        this.playClip('walk');
      }
      return;
    }
    if (!this.hasTarget) {
      this.speed = approach(this.speed, 0, DECEL, dt);
      this.playClip('idle');
      return;
    }
    const dx = this.tx - this.x;
    const dz = this.tz - this.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= ARRIVE_DIST) {
      this.hasTarget = false;
      this.arrived = true;
      this.speed = approach(this.speed, 0, DECEL, dt);
      this.playClip('idle');
      return;
    }
    // turn towards the target heading, bounded by the maximum turn rate
    const desired = Math.atan2(dx, dz);
    const diff = angleDelta(this.yaw, desired);
    const maxStep = TURN_RATE * dt;
    this.yaw += clamp(diff, -maxStep, maxStep);
    // while turning sharply the pedestrian stands still (no orbiting)
    const aligned = Math.abs(diff) < 1.0;
    const want = aligned ? this.targetSpeed : 0;
    this.speed = approach(this.speed, want, want > this.speed ? ACCEL : DECEL, dt);
    // move along the current facing
    this.x += Math.sin(this.yaw) * this.speed * dt;
    this.z += Math.cos(this.yaw) * this.speed * dt;
    this.phase += dt * this.speed * 4.6;
    this.playClip('walk');
  }

  private stepFall(dt: number): void {
    this.modeT -= dt;
    // slide with ground friction
    const damp = Math.exp(-SLIDE_FRICTION * dt);
    this.x += this.slideVx * dt;
    this.z += this.slideVz * dt;
    this.slideVx *= damp;
    this.slideVz *= damp;
    this.speed = 0;
    this.tilt = approach(this.tilt, -1.35, 6, dt);
    this.playClip('fall');
    if (this.modeT <= 0) {
      this.mode = 'getup';
      this.modeT = this.recoveryTime;
      this.playClip('get_up');
    }
  }

  private stepGetUp(dt: number): void {
    this.modeT -= dt;
    this.speed = 0;
    this.slideVx = 0;
    this.slideVz = 0;
    this.tilt = approach(this.tilt, 0, 4, dt);
    if (this.modeT <= 0) {
      this.mode = 'walk';
      this.playClip('walk');
    }
  }

  /** Cross-fade to the given clip (missing clips are silently ignored). */
  private playClip(name: PedestrianClipName): void {
    if (this.currentClip === name) return;
    this.currentClip = name;
    const next = this.actions.get(name);
    if (!next) return;
    next.reset();
    if (name === 'fall' || name === 'get_up') {
      next.setLoop(THREE.LoopOnce, 1);
      next.clampWhenFinished = false;
    } else {
      next.setLoop(THREE.LoopRepeat, Infinity);
    }
    next.enabled = true;
    next.play();
    const current = this.currentAction;
    if (current && current !== next) current.crossFadeTo(next, CLIP_FADE, true);
    this.currentAction = next;
  }

  /** Place the visual and apply the procedural bob / fall tilt. */
  private updateVisual(): void {
    this.holder.position.set(this.x, 0, this.z);
    this.holder.rotation.y = this.yaw;
    const mesh = this.procMesh;
    if (!mesh) return;
    const bob = this.mode === 'walk' ? Math.abs(Math.sin(this.phase)) * 0.045 : 0;
    mesh.position.y = bob;
    mesh.rotation.x = this.tilt;
    mesh.rotation.z = this.mode === 'walk' ? Math.sin(this.phase) * 0.035 : 0;
  }

  /** Copy the internal state into the public `peds` entry. */
  private syncState(): void {
    const s = this.stateObj;
    s.x = this.x;
    s.z = this.z;
    s.yaw = this.yaw;
    s.speed = this.speed;
    s.phase = this.phase;
    s.active = this.active;
    s.downT = this.downT;
    s.variant = this.variant;
  }

  // -------------------------------------------------------------------------
  // legacy pool API
  // -------------------------------------------------------------------------

  /** Pick a random sidewalk line near (px,pz) from the active chunks. */
  private assign(ped: PedestrianAI, mgr: ChunkManager, px: number, pz: number, range: number): boolean {
    const chunks = [...mgr.active.values()];
    if (chunks.length === 0) return false;
    for (let attempt = 0; attempt < 14; attempt++) {
      const ch = chunks[Math.floor(Math.random() * chunks.length)];
      const segs = ch.segments;
      if (segs.length === 0) continue;
      const s = segs[Math.floor(Math.random() * segs.length)];
      if (s.w < 5 || s.b) continue;
      const dx = s.x2 - s.x1, dz = s.z2 - s.z1;
      const l = Math.hypot(dx, dz);
      if (l < 6) continue;
      const nx = -dz / l, nz = dx / l;
      const side = Math.random() < 0.5 ? 1 : -1;
      const off = side * (s.w / 2 + 1.05);
      let ax = s.x1 + nx * off, az = s.z1 + nz * off;
      let bx = s.x2 + nx * off, bz = s.z2 + nz * off;
      // start a random distance along the segment
      const t = Math.random() * 0.85;
      const sx = ax + (bx - ax) * t, sz = az + (bz - az) * t;
      if (Math.abs(sx - px) > range || Math.abs(sz - pz) > range) continue;
      if (Math.hypot(sx - px, sz - pz) < 14) continue;
      if (mgr.hash.pointBlocked(sx, sz)) continue;
      let ex = bx, ez = bz;
      if (Math.random() < 0.5) { // walk the other way
        ex = ax; ez = az;
        ax = bx; az = bz; // now start at (sx,sz) heading to (ex,ez)
      }
      ped.place(sx, sz, Math.atan2(ex - sx, ez - sz), ex, ez);
      ped.setWalkSpeed(1.1 + Math.random() * 0.55);
      return true;
    }
    return false;
  }

  /**
   * Knock a pedestrian off their feet in direction (dx,dz): the walking mesh is
   * hidden and a ragdoll is launched with the push speed, an upward `launch`
   * (m/s), a little tumble and `lieTime` seconds before the ped respawns.
   */
  private knockDown(ped: PedestrianAI, dx: number, dz: number, power: number, launch: number, lieTime: number, spin: number): void {
    const l = Math.hypot(dx, dz) || 1;
    const nx = dx / l, nz = dz / l;
    const useRagdoll = this.ragdolls !== null;
    ped.hit(nx, nz, power);
    ped.deactivate();
    ped.setVisualVisible(false);
    if (useRagdoll && this.ragdolls) {
      this.ragdolls.spawn(ped.position.x, ped.position.z, Math.atan2(nx, nz), PED_VARIANTS[ped.variant % PED_VARIANTS.length], nx * power, launch, nz * power, lieTime, spin);
    }
    ped.respawnTimer = lieTime;
  }

  /**
   * Player punch: knocks down the nearest pedestrian in front of (px,pz)
   * facing yaw.  Returns true when somebody was hit.
   */
  punch(px: number, pz: number, yaw: number): boolean {
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    let best: PedestrianAI | null = null;
    let bestD = 2.4;
    const candidates = this.isPool ? this.children : [this];
    for (const ped of candidates) {
      if (!ped.active) continue;
      const dx = ped.position.x - px, dz = ped.position.z - pz;
      const d = Math.hypot(dx, dz);
      if (d > bestD) continue;
      const dot = d > 0.01 ? (dx * fx + dz * fz) / d : 1;
      if (dot < 0.15) continue; // must be in front
      bestD = d;
      best = ped;
    }
    if (!best) return false;
    this.knockDown(best, best.position.x - px, best.position.z - pz, 3.6, 1.25, 4.2, 2.6 + Math.random() * 1.6);
    this.onPedHit?.(best.position.x, best.position.z);
    return true;
  }

  /**
   * Legacy update loop.  `mgr` is the chunk manager (sidewalk polylines),
   * `range` the entity range, `playerVehicle` the vehicle the player drives
   * (pedestrians get run over).
   */
  update(dt: number, mgr: ChunkManager, px: number, pz: number, range: number, playerVehicle: Vehicle | null): void {
    if (this.isPool) {
      if (this.ragdolls) this.ragdolls.update(dt, mgr.hash);
      for (const child of this.children) this.updateOne(child, dt, mgr, px, pz, range, playerVehicle);
      return;
    }
    this.updateOne(this, dt, mgr, px, pz, range, playerVehicle);
  }

  /** Update a single pedestrian of the pool. */
  private updateOne(
    ped: PedestrianAI, dt: number, mgr: ChunkManager, px: number, pz: number, range: number, playerVehicle: Vehicle | null,
  ): void {
    if (!ped.active) {
      // knocked down: the ragdoll plays the fall; only the respawn timer ticks here
      if (ped.respawnTimer > 0) {
        ped.respawnTimer -= dt;
        if (ped.respawnTimer <= 0) {
          ped.respawnTimer = 0;
          ped.setVisualVisible(true);
          if (!this.assign(ped, mgr, px, pz, range)) ped.deactivate();
          else ped.reactivate();
        }
      }
      return;
    }
    const dP = Math.hypot(ped.position.x - px, ped.position.z - pz);
    if (dP > range + 60) {
      if (!this.assign(ped, mgr, px, pz, range)) ped.deactivate();
      return;
    }
    // walk toward the waypoint
    let dx = ped.tx - ped.x;
    let dz = ped.tz - ped.z;
    const d = Math.hypot(dx, dz);
    if (d < 1.2 || !ped.hasTarget) {
      if (!this.assign(ped, mgr, px, pz, range)) { ped.deactivate(); return; }
      return;
    }
    dx /= d; dz /= d;
    // sidestep the player on foot
    const toPlayer = Math.hypot(px - ped.position.x, pz - ped.position.z);
    if (!playerVehicle && toPlayer < 1.4) {
      const side = ((px - ped.position.x) * -dz + (pz - ped.position.z) * dx) > 0 ? -1 : 1;
      ped.nudge(-dz * side * dt * 1.6, dx * side * dt * 1.6);
    }
    // hit by the player's vehicle?
    if (playerVehicle && Math.abs(playerVehicle.speed) > 2.6 && Math.hypot(playerVehicle.x - ped.position.x, playerVehicle.z - ped.position.z) < playerVehicle.spec.radius + 0.5) {
      const sp = Math.abs(playerVehicle.speed);
      const spin = (Math.random() < 0.5 ? -1 : 1) * (2.2 + sp * 0.32 + Math.random() * 1.6);
      this.knockDown(ped, playerVehicle.vx + dx * 0.4, playerVehicle.vz + dz * 0.4, Math.min(11, 2.2 + sp * 0.55), Math.min(4.8, 0.5 + sp * 0.26), 5 + Math.random() * 3, spin);
      this.onPedHit?.(ped.position.x, ped.position.z);
      return;
    }
    ped.step(dt);
  }

  /** Reset every pedestrian (used when the game restarts). */
  reset(): void {
    if (this.isPool) {
      for (const child of this.children) {
        child.deactivate();
        child.respawnTimer = 0;
        child.setVisualVisible(true);
      }
      this.ragdolls?.reset();
      return;
    }
    this.deactivate();
    this.respawnTimer = 0;
    this.setVisualVisible(true);
  }

  // -------------------------------------------------------------------------
  // teardown
  // -------------------------------------------------------------------------

  /** Free every resource of this pedestrian (and of a pooled instance). */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.isPool) {
      for (const child of this.children) child.dispose();
      this.children.length = 0;
      if (this.ragdolls) {
        this.ragdolls.reset();
        removeRagdollMeshes(this.scene);
      }
      this.ragdolls = null;
      this.peds.length = 0;
      this.fallback.release();
      return;
    }
    if (this.mixer) {
      this.mixer.stopAllAction();
      if (this.modelRoot) this.mixer.uncacheRoot(this.modelRoot);
      this.mixer = null;
    }
    this.actions.clear();
    this.currentAction = null;
    if (this.modelRoot) {
      AssetLoader.instance.releaseClone(this.modelRoot);
      this.modelRoot = null;
    }
    for (const m of this.ownedMaterials) m.dispose();
    this.ownedMaterials.length = 0;
    if (this.procMesh) {
      this.holder.remove(this.procMesh);
      this.procMesh = null;
    }
    this.holder.removeFromParent();
    this.fallback.release();
  }
}

/**
 * Remove the instanced meshes of the ragdoll pool from the scene.
 * `RagdollPool` does not expose its parts, so they are found by name.
 */
function removeRagdollMeshes(scene: THREE.Scene): void {
  const doomed: THREE.Object3D[] = [];
  scene.traverse((o) => {
    if (o.name.startsWith('ragdoll-')) doomed.push(o);
  });
  for (const o of doomed) {
    const mesh = o as THREE.Mesh;
    mesh.geometry?.dispose();
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) for (const m of mat) m.dispose();
    else mat?.dispose();
    o.removeFromParent();
  }
}
