/**
 * VehicleModels.ts
 * Procedural low-poly vehicle models built from merged vertex-coloured boxes:
 * Scorpio-style SUV, Hatchback, Green/Yellow Auto-Rickshaw, Sport Motorcycle
 * and the UP Police Jeep. Each model is one body draw + one glass draw +
 * instanced wheels + light meshes + a UP-33 number plate.
 *
 * Realism:
 *  - the body uses a clearcoat car-paint MeshPhysicalMaterial (clearcoat 1,
 *    roughness ~0.3, metalness ~0.62, envMapIntensity ~1.25) that picks up
 *    the scene environment map. The per-vehicle paint colour still comes from
 *    the vertex colours, so the existing palette keeps working.
 *  - the windows / windscreen live on their own mesh with a separate glass
 *    material: transmissive MeshPhysicalMaterial (ior 1.5, thickness) on the
 *    PBR tier, a cheap tinted transparent material otherwise.
 *  - a night head-light rig (cookie spotlight + ground light pool) can be
 *    attached to any vehicle, see createHeadlightRig().
 */
import * as THREE from 'three';
import { GeoBuilder } from '../world/GeomUtil';

export type VehicleType = 'scorpio' | 'hatchback' | 'auto' | 'bike' | 'police';

export interface WheelDef {
  x: number;
  z: number;
  steer: boolean;
  r: number;
  w: number;
}

/**
 * Suspension + tyre model constants. The solver lives in Vehicle.ts, every
 * vehicle type only declares the numbers it needs.
 */
export interface SuspensionSpec {
  /** height of the strut top above the vehicle root (m) */
  mountY: number;
  /** maximum compression (m) */
  maxTravel: number;
  /** maximum extension before the wheel leaves the ground (m) */
  maxDroop: number;
  /** spring rate per wheel, front / rear (N/m) */
  kFront: number;
  kRear: number;
  /** compression / rebound damping (N.s/m) */
  cComp: number;
  cReb: number;
  /** anti-roll bar rate, front / rear (N/m) */
  arbFront: number;
  arbRear: number;
  /** sprung mass (kg) and yaw inertia (kg m^2) */
  mass: number;
  inertia: number;
  /** peak lateral acceleration the tyres can hold (m/s^2) */
  gripAccel: number;
  /** centre of gravity height above the contact patch (m) - load transfer */
  cgHeight: number;
}

export interface VehicleSpec {
  name: string;
  maxSpeed: number; // m/s
  accel: number; // m/s^2
  brake: number;
  wheelbase: number;
  radius: number; // collision circle
  grip: number; // lateral grip
  steerMax: number;
  lean: number; // rad per m/s^2 of lateral accel (bike leans hard)
  wheels: WheelDef[];
  /** hood camera anchor (local) */
  hood: { x: number; y: number; z: number };
  plateCell: number;
  siren: boolean;
  /** raycast suspension + Pacejka tyre parameters */
  susp: SuspensionSpec;
}

export const VEHICLE_SPECS: Record<VehicleType, VehicleSpec> = {
  scorpio: {
    name: 'Scorpio SUV', maxSpeed: 31, accel: 8.6, brake: 21, wheelbase: 2.8, radius: 1.3, grip: 8.0, steerMax: 0.56, lean: 0.014,
    wheels: [
      { x: -0.83, z: 1.4, steer: true, r: 0.38, w: 0.26 },
      { x: 0.83, z: 1.4, steer: true, r: 0.38, w: 0.26 },
      { x: -0.83, z: -1.4, steer: false, r: 0.38, w: 0.26 },
      { x: 0.83, z: -1.4, steer: false, r: 0.38, w: 0.26 },
    ],
    hood: { x: 0, y: 1.35, z: 1.2 }, plateCell: 0, siren: false,
    susp: {
      mountY: 0.66, maxTravel: 0.22, maxDroop: 0.14,
      kFront: 78000, kRear: 78000, cComp: 4200, cReb: 6000, arbFront: 14000, arbRear: 10000,
      mass: 1550, inertia: 3200, gripAccel: 8.0, cgHeight: 0.58,
    },
  },
  hatchback: {
    name: 'Hatchback', maxSpeed: 27, accel: 8.2, brake: 20, wheelbase: 2.42, radius: 1.12, grip: 8.6, steerMax: 0.6, lean: 0.016,
    wheels: [
      { x: -0.72, z: 1.21, steer: true, r: 0.31, w: 0.2 },
      { x: 0.72, z: 1.21, steer: true, r: 0.31, w: 0.2 },
      { x: -0.72, z: -1.21, steer: false, r: 0.31, w: 0.2 },
      { x: 0.72, z: -1.21, steer: false, r: 0.31, w: 0.2 },
    ],
    hood: { x: 0, y: 1.1, z: 1.05 }, plateCell: 1, siren: false,
    susp: {
      mountY: 0.58, maxTravel: 0.2, maxDroop: 0.13,
      kFront: 63000, kRear: 63000, cComp: 3600, cReb: 5200, arbFront: 11000, arbRear: 8500,
      mass: 1150, inertia: 2100, gripAccel: 8.6, cgHeight: 0.52,
    },
  },
  auto: {
    name: 'Auto-Rickshaw', maxSpeed: 16, accel: 5.6, brake: 14, wheelbase: 1.9, radius: 0.95, grip: 9.5, steerMax: 0.62, lean: 0.03,
    wheels: [
      { x: 0, z: 1.0, steer: true, r: 0.25, w: 0.12 },
      { x: -0.58, z: -0.85, steer: false, r: 0.25, w: 0.14 },
      { x: 0.58, z: -0.85, steer: false, r: 0.25, w: 0.14 },
    ],
    hood: { x: 0, y: 1.5, z: 0.7 }, plateCell: 2, siren: false,
    susp: {
      mountY: 0.52, maxTravel: 0.18, maxDroop: 0.12,
      kFront: 56000, kRear: 56000, cComp: 3000, cReb: 4400, arbFront: 7000, arbRear: 6000,
      mass: 700, inertia: 900, gripAccel: 9.5, cgHeight: 0.5,
    },
  },
  bike: {
    name: 'Sport Motorcycle', maxSpeed: 39, accel: 14, brake: 22, wheelbase: 1.42, radius: 0.62, grip: 9.0, steerMax: 0.5, lean: 0.042,
    wheels: [
      { x: 0, z: 0.71, steer: true, r: 0.32, w: 0.12 },
      { x: 0, z: -0.69, steer: false, r: 0.33, w: 0.16 },
    ],
    hood: { x: 0, y: 1.28, z: 0.3 }, plateCell: 3, siren: false,
    susp: {
      mountY: 0.52, maxTravel: 0.16, maxDroop: 0.1,
      kFront: 33000, kRear: 33000, cComp: 1800, cReb: 2600, arbFront: 0, arbRear: 0,
      mass: 190, inertia: 180, gripAccel: 9.0, cgHeight: 0.55,
    },
  },
  police: {
    name: 'UP Police Jeep', maxSpeed: 34, accel: 10.5, brake: 23, wheelbase: 2.6, radius: 1.25, grip: 8.4, steerMax: 0.58, lean: 0.014,
    wheels: [
      { x: -0.8, z: 1.3, steer: true, r: 0.36, w: 0.24 },
      { x: 0.8, z: 1.3, steer: true, r: 0.36, w: 0.24 },
      { x: -0.8, z: -1.3, steer: false, r: 0.36, w: 0.24 },
      { x: 0.8, z: -1.3, steer: false, r: 0.36, w: 0.24 },
    ],
    hood: { x: 0, y: 1.28, z: 1.25 }, plateCell: 4, siren: true,
    susp: {
      mountY: 0.64, maxTravel: 0.21, maxDroop: 0.14,
      kFront: 72500, kRear: 72500, cComp: 4000, cReb: 5800, arbFront: 13000, arbRear: 9500,
      mass: 1450, inertia: 3000, gripAccel: 8.4, cgHeight: 0.56,
    },
  },
};

// ---------------------------------------------------------------------------
// Shared materials
// ---------------------------------------------------------------------------
let pbrHigh = true;
let bodyPhysical: THREE.MeshPhysicalMaterial | null = null;
let bodyStandard: THREE.MeshStandardMaterial | null = null;
let glassPhysical: THREE.MeshPhysicalMaterial | null = null;
let glassStandard: THREE.MeshStandardMaterial | null = null;
let rubberMat: THREE.MeshStandardMaterial | null = null;
let plateMat: THREE.MeshStandardMaterial | null = null;
const wheelGeoCache = new Map<string, THREE.BufferGeometry>();
const visuals = new Set<VehicleVisual>();

/** Clearcoat car paint. Vertex colours still carry the per-vehicle paint. */
function bodyMaterial(high: boolean): THREE.Material {
  if (high) {
    if (!bodyPhysical) {
      bodyPhysical = new THREE.MeshPhysicalMaterial({
        vertexColors: true,
        color: 0xffffff,
        roughness: 0.3,
        metalness: 0.62,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
        envMapIntensity: 1.25,
      });
    }
    return bodyPhysical;
  }
  if (!bodyStandard) {
    bodyStandard = new THREE.MeshStandardMaterial({
      vertexColors: true,
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.45,
      envMapIntensity: 0.9,
    });
  }
  return bodyStandard;
}

/** Tinted glass. Transmission only on the PBR tier (it is expensive). */
function glassMaterial(high: boolean): THREE.Material {
  if (high) {
    if (!glassPhysical) {
      glassPhysical = new THREE.MeshPhysicalMaterial({
        color: 0x9db6c2,
        roughness: 0.07,
        metalness: 0.0,
        transmission: 0.72,
        thickness: 0.35,
        ior: 1.5,
        transparent: true,
        opacity: 1,
        envMapIntensity: 1.3,
        side: THREE.DoubleSide,
      });
    }
    return glassPhysical;
  }
  if (!glassStandard) {
    glassStandard = new THREE.MeshStandardMaterial({
      color: 0x7d97a4,
      roughness: 0.12,
      metalness: 0.1,
      transparent: true,
      opacity: 0.46,
      envMapIntensity: 1.0,
    });
  }
  return glassStandard;
}

/**
 * Switch every live vehicle between the clearcoat + transmissive material set
 * and the cheap Low-tier set. Call this from the quality menu / auto scaler.
 */
export function setVehicleMaterialQuality(high: boolean): void {
  pbrHigh = high;
  for (const v of visuals) applyMaterials(v, high);
}

/** true when the clearcoat + transmissive material set is active */
export function getVehicleMaterialQuality(): boolean {
  return pbrHigh;
}

/**
 * Swap a single vehicle between the clearcoat + transmissive material set and
 * the cheap Low-tier set (used by Vehicle.setQuality).
 */
export function setVehicleVisualQuality(v: VehicleVisual, high: boolean): void {
  applyMaterials(v, high);
}

function applyMaterials(v: VehicleVisual, high: boolean): void {
  v.body.material = bodyMaterial(high);
  if (v.glass) v.glass.material = glassMaterial(high);
}

function getRubberMat(): THREE.MeshStandardMaterial {
  if (!rubberMat) rubberMat = new THREE.MeshStandardMaterial({ color: 0x121316, roughness: 0.92, metalness: 0.05 });
  return rubberMat;
}
function wheelGeometry(r: number, w: number): THREE.BufferGeometry {
  const key = `${r}|${w}`;
  let g = wheelGeoCache.get(key);
  if (!g) {
    g = new THREE.CylinderGeometry(r, r, w, 12);
    g.rotateZ(Math.PI / 2);
    wheelGeoCache.set(key, g);
  }
  return g;
}

/** Canvas number plates, one per vehicle type: "UP-33 ..." (Raebareli RTO code). */
function getPlateMat(): THREE.MeshStandardMaterial {
  if (plateMat) return plateMat;
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 128;
  const g = c.getContext('2d');
  if (g) {
    const texts = ['UP 33 AB 3301', 'UP 33 CA 7812', 'UP 33 AT 0456', 'UP 33 BM 9001', 'UP 33 PB 0100'];
    for (let i = 0; i < 5; i++) {
      const x = i * 204.8;
      g.fillStyle = i === 4 ? '#f4f1e6' : '#f2c21a';
      g.fillRect(x + 2, 2, 200.8, 124);
      g.strokeStyle = '#111';
      g.lineWidth = 5;
      g.strokeRect(x + 6, 6, 192.8, 116);
      g.fillStyle = '#111';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = "900 38px 'Arial Narrow',Arial,sans-serif";
      g.fillText('IND', x + 102.4, 26);
      g.font = "900 36px 'Arial Narrow',Arial,sans-serif";
      g.fillText(texts[i], x + 102.4, 70);
      g.font = "700 20px Arial,sans-serif";
      g.fillText('RAEBARELI  ·  UP-33', x + 102.4, 104);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  plateMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0.1, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.12 });
  return plateMat;
}

// ---------------------------------------------------------------------------
// Head-light cookie + rig
// ---------------------------------------------------------------------------
let cookieTex: THREE.Texture | null = null;

/**
 * Procedural low-beam head-light cookie: a hot spot in the upper (far) half
 * of the cone plus a sharp low-beam cutoff so the road right in front of the
 * bumper stays dark. v = 1 (top of the canvas) is the far/up part of the cone.
 */
export function getHeadlightCookie(): THREE.Texture {
  if (cookieTex) return cookieTex;
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S; c.height = S;
  const g = c.getContext('2d');
  if (g) {
    g.fillStyle = '#000';
    g.fillRect(0, 0, S, S);
    // wide, soft low beam
    g.globalCompositeOperation = 'lighter';
    const beam = g.createRadialGradient(S * 0.5, S * 0.34, S * 0.03, S * 0.5, S * 0.34, S * 0.62);
    beam.addColorStop(0, 'rgba(255,255,255,0.85)');
    beam.addColorStop(0.45, 'rgba(255,255,255,0.34)');
    beam.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = beam;
    g.fillRect(0, 0, S, S);
    // hot spot (high beam centre, slightly above the cutoff)
    const hot = g.createRadialGradient(S * 0.5, S * 0.3, 2, S * 0.5, S * 0.3, S * 0.24);
    hot.addColorStop(0, 'rgba(255,255,255,1)');
    hot.addColorStop(0.5, 'rgba(255,255,255,0.5)');
    hot.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = hot;
    g.fillRect(0, 0, S, S);
    // side falloff so the beam does not spill onto the road edges
    const side = g.createLinearGradient(0, 0, S, 0);
    side.addColorStop(0, 'rgba(0,0,0,0.85)');
    side.addColorStop(0.22, 'rgba(0,0,0,0)');
    side.addColorStop(0.78, 'rgba(0,0,0,0)');
    side.addColorStop(1, 'rgba(0,0,0,0.85)');
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = side;
    g.fillRect(0, 0, S, S);
    // low-beam cutoff: everything below v = 0.3 stays dark
    const cut = g.createLinearGradient(0, S * 0.54, 0, S * 0.74);
    cut.addColorStop(0, 'rgba(0,0,0,0)');
    cut.addColorStop(1, 'rgba(0,0,0,1)');
    g.fillStyle = cut;
    g.fillRect(0, S * 0.54, S, S * 0.46);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  cookieTex = tex;
  return tex;
}

interface LightAnchor {
  y: number;      // head-lamp height above the vehicle root
  z: number;      // head-lamp distance from the centre (local +Z = forward)
  dist: number;   // spot light range
  angle: number;  // spot cone half angle
  poolW: number;  // ground pool width
  poolL: number;  // ground pool length
  power: number;  // spot intensity
}

const LIGHT_ANCHOR: Record<VehicleType, LightAnchor> = {
  scorpio: { y: 0.95, z: 2.2, dist: 58, angle: 0.5, poolW: 9, poolL: 16, power: 520 },
  hatchback: { y: 0.8, z: 1.85, dist: 50, angle: 0.52, poolW: 8, poolL: 14, power: 470 },
  auto: { y: 0.75, z: 1.35, dist: 34, angle: 0.56, poolW: 6, poolL: 10, power: 330 },
  bike: { y: 0.9, z: 0.95, dist: 40, angle: 0.44, poolW: 5, poolL: 11, power: 380 },
  police: { y: 0.95, z: 2.2, dist: 60, angle: 0.5, poolW: 9.5, poolL: 17, power: 540 },
};

let poolGeo: THREE.PlaneGeometry | null = null;
function getPoolGeo(): THREE.PlaneGeometry {
  if (!poolGeo) poolGeo = new THREE.PlaneGeometry(1, 1);
  return poolGeo;
}

/**
 * Night head-light rig: a cookie textured spotlight plus a matching
 * ground-projected light pool. The rig is meant to be parented to the vehicle
 * root, so it follows the car automatically.
 */
export interface HeadlightRig {
  readonly spot: THREE.SpotLight;
  readonly target: THREE.Object3D;
  readonly pool: THREE.Mesh;
  /** turn the whole rig on / off (the intensity still ramps) */
  setEnabled(on: boolean): void;
  /** keep the spotlight but drop the projected ground pool (or the reverse) */
  setSpotEnabled(on: boolean): void;
  setPoolEnabled(on: boolean): void;
  /**
   * Attach / detach the cookie texture from the spotlight.
   *
   * Every spotlight that owns a map costs one texture unit in *every* lit
   * shader of the scene (`spotLightMap[]`), and a WebGL2 context only has 16
   * of them. The ground pool keeps the visible cookie projection, so only the
   * vehicle the player is driving keeps the textured spotlight.
   */
  setSpotCookie(on: boolean): void;
  /** per-frame update; nightFactor 0..1 blends the beam in */
  update(dt: number, nightFactor: number): void;
  dispose(): void;
}

export function createHeadlightRig(type: VehicleType): HeadlightRig {
  const a = LIGHT_ANCHOR[type];
  const cookie = getHeadlightCookie();
  const spot = new THREE.SpotLight(0xfff1cf, 0, a.dist, a.angle, 0.55, 1.35);
  spot.map = cookie;
  spot.castShadow = false;
  spot.position.set(0, a.y, a.z);
  const target = new THREE.Object3D();
  target.position.set(0, -0.35, a.z + 18);
  const poolMat = new THREE.MeshBasicMaterial({
    map: cookie,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
    opacity: 0,
    color: 0xfff0cf,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const pool = new THREE.Mesh(getPoolGeo(), poolMat);
  pool.rotation.x = Math.PI / 2;   // texture v = 1 (bright) points forward
  pool.position.set(0, 0.05, a.z + a.poolL * 0.42);
  pool.scale.set(a.poolW, a.poolL, 1);
  pool.renderOrder = 3;
  pool.frustumCulled = false;
  pool.visible = false;
  spot.visible = false;

  let enabled = false;
  let spotEnabled = true;
  let poolEnabled = true;
  let level = 0;
  return {
    spot,
    target,
    pool,
    setEnabled(on: boolean): void {
      enabled = on;
    },
    setSpotEnabled(on: boolean): void {
      spotEnabled = on;
    },
    setPoolEnabled(on: boolean): void {
      poolEnabled = on;
    },
    setSpotCookie(on: boolean): void {
      spot.map = on ? cookie : null;
    },
    update(dt: number, nightFactor: number): void {
      const want = enabled ? Math.max(0, Math.min(1, nightFactor)) : 0;
      level += (want - level) * Math.min(1, dt * 4);
      const l = level;
      spot.visible = spotEnabled && l > 0.015;
      spot.intensity = l * a.power;
      pool.visible = poolEnabled && l > 0.015;
      poolMat.opacity = l * 0.55;
    },
    dispose(): void {
      spot.map = null;
      poolMat.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// Visual instance
// ---------------------------------------------------------------------------
export interface Lightbar {
  redMat: THREE.MeshBasicMaterial;
  blueMat: THREE.MeshBasicMaterial;
}

export interface VehicleVisual {
  root: THREE.Group;
  tilt: THREE.Group;
  body: THREE.Mesh;
  /** separate glass mesh (windows / windscreen), null when the type has none */
  glass: THREE.Mesh | null;
  wheels: THREE.InstancedMesh;
  headMat: THREE.MeshBasicMaterial;
  headMesh: THREE.Mesh;
  brakeMat: THREE.MeshBasicMaterial;
  brakeMesh: THREE.Mesh;
  plates: THREE.Mesh;
  lightbar: Lightbar | null;
  rider: THREE.Mesh | null;
  dispose(): void;
}

export interface VehicleVisualOptions {
  /** use the clearcoat + transmissive material set for this vehicle */
  pbrHigh?: boolean;
}

type RGB = [number, number, number];
function col(hex: string, shade = 1): RGB {
  const color = new THREE.Color(hex);
  return [color.r * shade, color.g * shade, color.b * shade];
}
function mul(c: RGB, k: number): RGB {
  return [c[0] * k, c[1] * k, c[2] * k];
}

/** Wheel positions local to the vehicle (axles). */
export function wheelLocalPositions(spec: VehicleSpec): { x: number; y: number; z: number; steer: boolean }[] {
  return spec.wheels.map((w) => ({ x: w.x, y: w.r, z: w.z, steer: w.steer }));
}

interface BodyBuild {
  gb: GeoBuilder;
  glass: GeoBuilder;
  head: GeoBuilder;
  brake: GeoBuilder;
  rider?: GeoBuilder;
  lightbarRed?: GeoBuilder;
  lightbarBlue?: GeoBuilder;
}

function addVehicleBody(type: VehicleType, v: number): BodyBuild {
  const gb = new GeoBuilder();
  const glassGb = new GeoBuilder();
  const head = new GeoBuilder();
  const brake = new GeoBuilder();
  const W: RGB = [1, 1, 1];
  const box = (g: GeoBuilder, cx: number, cz: number, y0: number, y1: number, hx: number, hz: number, c: readonly number[]) =>
    g.addBox(cx, cz, y0, y1, hx, hz, c[0], c[1], c[2]);

  if (type === 'scorpio' || type === 'police') {
    const isPolice = type === 'police';
    const palette: RGB[] = [col('#23272e'), col('#3a0f12'), col('#e9e6df'), col('#14304f')];
    const paint: RGB = isPolice ? col('#eef0f2') : palette[v % palette.length];
    const dark = [0.07, 0.075, 0.085];
    const silver = [0.62, 0.64, 0.66];
    // main body
    box(gb, 0, 0, 0.44, 1.14, 0.92, 2.26, paint);
    // hood
    box(gb, 0, 1.72, 1.08, 1.2, 0.88, 0.56, mul(paint, 0.96));
    // cabin: sill + roof, the window band in between is real glass
    box(gb, 0, -0.32, 1.14, 1.25, 0.84, 1.46, paint);
    box(gb, 0, -0.32, 1.63, 1.78, 0.84, 1.46, paint);
    box(glassGb, 0, -0.3, 1.25, 1.63, 0.86, 1.36, W);
    // pillars (front/back/centre) to break the glass band
    for (const pz of [-1.66, -0.32, 1.04]) box(gb, 0, pz, 1.25, 1.63, 0.87, 0.07, paint);
    // bumpers + skid plates
    box(gb, 0, 2.26, 0.42, 0.74, 0.95, 0.12, silver);
    box(gb, 0, -2.26, 0.42, 0.74, 0.95, 0.12, silver);
    // side steps
    box(gb, -0.96, 0, 0.34, 0.42, 0.08, 1.3, dark);
    box(gb, 0.96, 0, 0.34, 0.42, 0.08, 1.3, dark);
    // roof rails
    box(gb, -0.7, -0.3, 1.78, 1.84, 0.04, 1.25, dark);
    box(gb, 0.7, -0.3, 1.78, 1.84, 0.04, 1.25, dark);
    // grille
    box(gb, 0, 2.27, 0.86, 1.06, 0.42, 0.05, dark);
    // wheel arches (dark)
    for (const ax of [-0.94, 0.94]) for (const az of [-1.4, 1.4]) box(gb, ax, az, 0.42, 0.8, 0.07, 0.52, dark);
    if (isPolice) {
      // blue stripe + "POLICE" band
      box(gb, 0, 0, 0.78, 0.96, 0.935, 2.27, col('#1b4fb8'));
      box(gb, 0, -0.62, 1.15, 1.78, 0.85, 0.5, col('#1b4fb8'));
      // bull bar
      box(gb, 0, 2.38, 0.5, 1.1, 0.8, 0.05, dark);
      box(gb, -0.55, 2.38, 0.5, 1.1, 0.05, 0.05, dark);
      box(gb, 0.55, 2.38, 0.5, 1.1, 0.05, 0.05, dark);
    }
    // headlights
    box(head, -0.68, 2.275, 0.88, 1.02, 0.17, 0.04, W);
    box(head, 0.68, 2.275, 0.88, 1.02, 0.17, 0.04, W);
    // brake lights
    box(brake, -0.76, -2.275, 0.86, 1.08, 0.13, 0.04, W);
    box(brake, 0.76, -2.275, 0.86, 1.08, 0.13, 0.04, W);
    box(brake, 0, -1.8, 1.6, 1.68, 0.3, 0.03, W);
    const out: BodyBuild = { gb, glass: glassGb, head, brake };
    if (isPolice) {
      const red = new GeoBuilder(), blue = new GeoBuilder();
      box(red, -0.3, -0.25, 1.84, 1.98, 0.24, 0.11, W);
      box(blue, 0.3, -0.25, 1.84, 1.98, 0.24, 0.11, W);
      box(gb, 0, -0.25, 1.78, 1.84, 0.62, 0.14, dark);
      out.lightbarRed = red;
      out.lightbarBlue = blue;
    }
    return out;
  }

  if (type === 'hatchback') {
    const palette: RGB[] = ['#e8e6e0', '#b3261e', '#8f98a3', '#1f4e8c', '#f0c63a', '#3d6b52'].map((h) => col(h));
    const paint: RGB = palette[v % palette.length];
    const paintD: RGB = mul(paint, 0.94);
    const dark = [0.07, 0.075, 0.085];
    box(gb, 0, 0, 0.36, 0.96, 0.83, 1.88, paint);
    box(gb, 0, 1.42, 0.9, 1.02, 0.8, 0.48, paintD);
    // cabin sill + roof, glass in between
    box(gb, 0, -0.24, 0.96, 1.06, 0.76, 1.14, paint);
    box(gb, 0, -0.24, 1.42, 1.52, 0.76, 1.14, paint);
    box(glassGb, 0, -0.22, 1.06, 1.42, 0.78, 1.06, W);
    for (const pz of [-1.36, -0.24, 0.9]) box(gb, 0, pz, 1.06, 1.42, 0.79, 0.06, paint);
    box(gb, 0, 1.88, 0.36, 0.62, 0.86, 0.09, dark);
    box(gb, 0, -1.88, 0.36, 0.62, 0.86, 0.09, dark);
    // grille + arches
    box(gb, 0, 1.89, 0.64, 0.8, 0.34, 0.04, dark);
    for (const ax of [-0.84, 0.84]) for (const az of [-1.21, 1.21]) box(gb, ax, az, 0.36, 0.68, 0.06, 0.46, dark);
    // roof spoiler
    box(gb, 0, -1.4, 1.5, 1.56, 0.72, 0.12, paintD);
    box(head, -0.6, 1.885, 0.72, 0.86, 0.16, 0.04, W);
    box(head, 0.6, 1.885, 0.72, 0.86, 0.16, 0.04, W);
    box(brake, -0.66, -1.885, 0.7, 0.88, 0.12, 0.04, W);
    box(brake, 0.66, -1.885, 0.7, 0.88, 0.12, 0.04, W);
    return { gb, glass: glassGb, head, brake };
  }

  if (type === 'auto') {
    const yellow = col('#f2c21a');
    const green = col('#1e8a45');
    const dark = [0.06, 0.065, 0.07];
    // floor + nose
    box(gb, 0, 0.05, 0.32, 0.86, 0.62, 1.28, yellow);
    box(gb, 0, 1.02, 0.46, 0.92, 0.34, 0.36, green);
    // front apron
    box(gb, 0, 1.3, 0.36, 0.62, 0.4, 0.08, yellow);
    // canopy roof
    box(gb, 0, -0.22, 1.66, 1.78, 0.68, 1.32, green);
    // rear hood (green) with yellow roof edge
    box(gb, 0, -1.14, 0.86, 1.66, 0.64, 0.22, green);
    // side pillars + lower panels
    for (const px of [-0.62, 0.62]) {
      for (const pz of [0.86, 0.1, -0.82]) box(gb, px, pz, 0.86, 1.66, 0.05, 0.05, green);
      box(gb, px, -0.62, 0.86, 1.12, 0.04, 0.72, green);
    }
    // windshield -> glass
    box(glassGb, 0, 0.88, 0.94, 1.62, 0.56, 0.03, W);
    // seat backs (dark)
    box(gb, 0, -0.34, 0.62, 1.36, 0.5, 0.1, dark);
    box(gb, 0, 0.2, 0.58, 1.3, 0.46, 0.08, [0.25, 0.16, 0.1]);
    // handlebar
    box(gb, 0, 0.72, 1.08, 1.14, 0.36, 0.05, dark);
    // headlight + brake
    box(head, 0, 1.39, 0.66, 0.82, 0.13, 0.04, W);
    box(brake, -0.44, -1.365, 0.92, 1.06, 0.1, 0.03, W);
    box(brake, 0.44, -1.365, 0.92, 1.06, 0.1, 0.03, W);
    return { gb, glass: glassGb, head, brake };
  }

  // sport motorcycle
  const palette: RGB[] = ['#d81f26', '#1b1d22', '#1d5fd1', '#f2c21a'].map((h) => col(h));
  const paint: RGB = palette[v % palette.length];
  const dark = [0.06, 0.065, 0.07];
  const metal = [0.5, 0.52, 0.55];
  // engine + frame
  box(gb, 0, 0.02, 0.36, 0.72, 0.2, 0.5, metal);
  // tank + fairing
  box(gb, 0, 0.12, 0.72, 1.0, 0.22, 0.42, paint);
  box(gb, 0, 0.6, 0.62, 1.04, 0.25, 0.3, paint);
  // front cowl with windscreen (glass)
  box(glassGb, 0, 0.82, 0.92, 1.16, 0.2, 0.06, W);
  // seat + tail
  box(gb, 0, -0.32, 0.82, 0.94, 0.17, 0.34, dark);
  box(gb, 0, -0.74, 0.86, 1.0, 0.13, 0.22, paint);
  // exhaust
  box(gb, 0.2, -0.45, 0.42, 0.56, 0.07, 0.36, metal);
  // swingarm
  box(gb, 0, -0.4, 0.42, 0.5, 0.06, 0.32, dark);
  // handlebars + forks
  box(gb, 0, 0.56, 1.06, 1.12, 0.36, 0.04, dark);
  for (const fx of [-0.09, 0.09]) box(gb, fx, 0.66, 0.5, 1.06, 0.025, 0.03, metal);
  // headlight + tail light
  box(head, 0, 0.9, 0.82, 0.96, 0.12, 0.03, W);
  box(brake, 0, -0.965, 0.9, 0.98, 0.09, 0.02, W);

  // seated rider (shown only when the bike is ridden)
  const rider = new GeoBuilder();
  const shirt = col('#c0392b');
  const jeans = col('#243b5e');
  const skin = [0.72, 0.5, 0.36];
  const helmet = col('#16181c');
  // torso leaning forward
  rider.addBox(0, -0.16, 1.0, 1.48, 0.2, 0.14, shirt[0], shirt[1], shirt[2]);
  // head + helmet
  rider.addBox(0, -0.02, 1.5, 1.74, 0.13, 0.13, helmet[0], helmet[1], helmet[2]);
  rider.addBox(0, 0.06, 1.54, 1.66, 0.1, 0.06, skin[0], skin[1], skin[2]);
  // arms reaching to the bars
  for (const ax of [-0.25, 0.25]) {
    rider.addBox(ax, 0.12, 1.1, 1.34, 0.06, 0.05, shirt[0], shirt[1], shirt[2], 0);
    rider.addBox(ax * 0.9, 0.42, 0.98, 1.2, 0.05, 0.24, skin[0], skin[1], skin[2]);
  }
  // thighs + shins
  for (const lx of [-0.17, 0.17]) {
    rider.addBox(lx, -0.08, 0.84, 1.02, 0.08, 0.22, jeans[0], jeans[1], jeans[2]);
    rider.addBox(lx * 1.15, 0.12, 0.46, 0.9, 0.06, 0.08, jeans[0], jeans[1], jeans[2]);
    rider.addBox(lx * 1.15, 0.16, 0.38, 0.48, 0.07, 0.13, dark[0], dark[1], dark[2]);
  }
  return { gb, glass: glassGb, head, brake, rider };
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------
export function buildVehicleVisual(type: VehicleType, variant = 0, opts?: VehicleVisualOptions): VehicleVisual {
  const spec = VEHICLE_SPECS[type];
  const high = opts?.pbrHigh ?? pbrHigh;
  const b = addVehicleBody(type, variant);
  const root = new THREE.Group();
  root.name = `vehicle_${type}`;
  const tilt = new THREE.Group();
  root.add(tilt);

  const bodyGeo = b.gb.build();
  b.gb.clear();
  const body = new THREE.Mesh(bodyGeo ?? new THREE.BufferGeometry(), bodyMaterial(high));
  body.castShadow = true;
  body.receiveShadow = false;
  tilt.add(body);

  // glass: separate draw so it can use transmission / a tinted blend
  const glassGeo = b.glass.build();
  b.glass.clear();
  let glass: THREE.Mesh | null = null;
  if (glassGeo) {
    glass = new THREE.Mesh(glassGeo, glassMaterial(high));
    glass.castShadow = false;
    glass.receiveShadow = false;
    glass.renderOrder = 1;
    tilt.add(glass);
  }

  // wheels: one InstancedMesh with shared geometry per (r,w)
  const w0 = spec.wheels[0];
  const wheelMat = getRubberMat();
  const wheels = new THREE.InstancedMesh(wheelGeometry(w0.r, w0.w), wheelMat, spec.wheels.length);
  wheels.frustumCulled = false;
  wheels.castShadow = false;
  root.add(wheels);
  // wheels with a different radius (bike rear) are drawn from the same geometry scaled a bit
  const dummy = new THREE.Object3D();
  for (let i = 0; i < spec.wheels.length; i++) {
    const w = spec.wheels[i];
    dummy.position.set(w.x, w.r, w.z);
    dummy.rotation.set(0, 0, 0);
    const s = w.r / w0.r;
    dummy.scale.set(w.w / w0.w, s, s);
    dummy.updateMatrix();
    wheels.setMatrixAt(i, dummy.matrix);
  }
  wheels.instanceMatrix.needsUpdate = true;

  // head + brake lights
  const headMat = new THREE.MeshBasicMaterial({ color: 0xfff1c4, toneMapped: false });
  const headMesh = new THREE.Mesh(b.head.build() ?? new THREE.BufferGeometry(), headMat);
  headMesh.visible = false;
  tilt.add(headMesh);
  const brakeMat = new THREE.MeshBasicMaterial({ color: 0xff2a1c, toneMapped: false });
  const brakeMesh = new THREE.Mesh(b.brake.build() ?? new THREE.BufferGeometry(), brakeMat);
  brakeMat.color.setRGB(0.3, 0.04, 0.03);
  tilt.add(brakeMesh);

  // lightbar (police)
  let lightbar: Lightbar | null = null;
  let lightbarGeos: THREE.BufferGeometry[] = [];
  if (b.lightbarRed && b.lightbarBlue) {
    const redMat = new THREE.MeshBasicMaterial({ color: 0xff1a10, toneMapped: false });
    const blueMat = new THREE.MeshBasicMaterial({ color: 0x1a4cff, toneMapped: false });
    const redGeo = b.lightbarRed.build();
    const blueGeo = b.lightbarBlue.build();
    if (redGeo) lightbarGeos.push(redGeo);
    if (blueGeo) lightbarGeos.push(blueGeo);
    const redMesh = new THREE.Mesh(redGeo ?? new THREE.BufferGeometry(), redMat);
    const blueMesh = new THREE.Mesh(blueGeo ?? new THREE.BufferGeometry(), blueMat);
    tilt.add(redMesh, blueMesh);
    lightbar = { redMat, blueMat };
  }

  // rider (bike)
  let rider: THREE.Mesh | null = null;
  if (b.rider) {
    const riderMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.05 });
    rider = new THREE.Mesh(b.rider.build() ?? new THREE.BufferGeometry(), riderMat);
    rider.visible = false;
    rider.castShadow = true;
    tilt.add(rider);
  }

  // UP-33 number plates (front + rear) as one mesh
  const pg = new GeoBuilder();
  const cell = spec.plateCell;
  const u0 = cell / 5, u1 = (cell + 1) / 5;
  const plateZFront = type === 'bike' ? 0.93 : type === 'auto' ? 1.4 : type === 'hatchback' ? 1.9 : 2.3;
  const plateY = type === 'bike' ? 0.62 : 0.56;
  const pw = 0.24, ph = 0.11;
  // rear plate faces -Z
  pg.addQuad([pw, plateY - ph, -plateZFront], [pw, plateY + ph, -plateZFront], [-pw, plateY + ph, -plateZFront], [-pw, plateY - ph, -plateZFront],
    [u1, 0.08], [u1, 0.92], [u0, 0.92], [u0, 0.08], 1, 1, 1, 0, 0, -1);
  // front plate faces +Z
  pg.addQuad([-pw, plateY - ph, plateZFront], [-pw, plateY + ph, plateZFront], [pw, plateY + ph, plateZFront], [pw, plateY - ph, plateZFront],
    [u0, 0.08], [u0, 0.92], [u1, 0.92], [u1, 0.08], 1, 1, 1, 0, 0, 1);
  const plates = new THREE.Mesh(pg.build() ?? new THREE.BufferGeometry(), getPlateMat());
  plates.name = 'plates';
  tilt.add(plates);

  const visual: VehicleVisual = {
    root, tilt, body, glass, wheels, headMat, headMesh, brakeMat, brakeMesh, plates, lightbar, rider,
    dispose() {
      body.geometry.dispose();
      if (glass) glass.geometry.dispose();
      headMesh.geometry.dispose();
      brakeMesh.geometry.dispose();
      plates.geometry.dispose();
      headMat.dispose();
      brakeMat.dispose();
      if (lightbar) {
        lightbar.redMat.dispose();
        lightbar.blueMat.dispose();
        for (const g of lightbarGeos) g.dispose();
      }
      if (rider) {
        rider.geometry.dispose();
        (rider.material as THREE.Material).dispose();
      }
      wheels.dispose();
      visuals.delete(visual);
    },
  };
  visuals.add(visual);
  return visual;
}
