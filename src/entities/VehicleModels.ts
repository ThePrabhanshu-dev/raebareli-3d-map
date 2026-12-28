/**
 * VehicleModels.ts
 * Procedural low-poly vehicle models built from merged vertex-coloured boxes:
 * Scorpio-style SUV, Hatchback, Green/Yellow Auto-Rickshaw, Sport Motorcycle
 * and the UP Police Jeep. Each model is one body draw + instanced wheels +
 * light meshes + a UP-33 number plate.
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
  },
  auto: {
    name: 'Auto-Rickshaw', maxSpeed: 16, accel: 5.6, brake: 14, wheelbase: 1.9, radius: 0.95, grip: 9.5, steerMax: 0.62, lean: 0.03,
    wheels: [
      { x: 0, z: 1.0, steer: true, r: 0.25, w: 0.12 },
      { x: -0.58, z: -0.85, steer: false, r: 0.25, w: 0.14 },
      { x: 0.58, z: -0.85, steer: false, r: 0.25, w: 0.14 },
    ],
    hood: { x: 0, y: 1.5, z: 0.7 }, plateCell: 2, siren: false,
  },
  bike: {
    name: 'Sport Motorcycle', maxSpeed: 39, accel: 14, brake: 22, wheelbase: 1.42, radius: 0.62, grip: 9.0, steerMax: 0.5, lean: 0.042,
    wheels: [
      { x: 0, z: 0.71, steer: true, r: 0.32, w: 0.12 },
      { x: 0, z: -0.69, steer: false, r: 0.33, w: 0.16 },
    ],
    hood: { x: 0, y: 1.28, z: 0.3 }, plateCell: 3, siren: false,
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
  },
};

// ---------------------------------------------------------------------------
// Shared materials & geometries
// ---------------------------------------------------------------------------
let bodyMat: THREE.MeshStandardMaterial | null = null;
let rubberMat: THREE.MeshStandardMaterial | null = null;
let plateMat: THREE.MeshStandardMaterial | null = null;
const wheelGeoCache = new Map<string, THREE.BufferGeometry>();
const wheelMatCache = new Map<string, THREE.MeshStandardMaterial>();

function getBodyMat(): THREE.MeshStandardMaterial {
  if (!bodyMat) bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.36, metalness: 0.42, envMapIntensity: 0.9 });
  return bodyMat;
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
  head: GeoBuilder;
  brake: GeoBuilder;
  rider?: GeoBuilder;
  lightbarRed?: GeoBuilder;
  lightbarBlue?: GeoBuilder;
}

function addVehicleBody(type: VehicleType, v: number): BodyBuild {
  const gb = new GeoBuilder();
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
    const glass = [0.04, 0.06, 0.085];
    const silver = [0.62, 0.64, 0.66];
    // main body
    box(gb, 0, 0, 0.44, 1.14, 0.92, 2.26, paint);
    // hood
    box(gb, 0, 1.72, 1.08, 1.2, 0.88, 0.56, mul(paint, 0.96));
    // cabin
    box(gb, 0, -0.32, 1.14, 1.78, 0.84, 1.46, paint);
    // window band
    box(gb, 0, -0.3, 1.25, 1.63, 0.86, 1.36, glass);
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
    const out: BodyBuild = { gb, head, brake };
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
    const glass = [0.04, 0.06, 0.085];
    box(gb, 0, 0, 0.36, 0.96, 0.83, 1.88, paint);
    box(gb, 0, 1.42, 0.9, 1.02, 0.8, 0.48, paintD);
    box(gb, 0, -0.24, 0.96, 1.52, 0.76, 1.14, paint);
    box(gb, 0, -0.22, 1.06, 1.42, 0.78, 1.06, glass);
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
    return { gb, head, brake };
  }

  if (type === 'auto') {
    const yellow = col('#f2c21a');
    const green = col('#1e8a45');
    const dark = [0.06, 0.065, 0.07];
    const glass = [0.06, 0.1, 0.12];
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
    // windshield
    box(gb, 0, 0.88, 0.94, 1.62, 0.56, 0.03, glass);
    // seat backs (dark)
    box(gb, 0, -0.34, 0.62, 1.36, 0.5, 0.1, dark);
    box(gb, 0, 0.2, 0.58, 1.3, 0.46, 0.08, [0.25, 0.16, 0.1]);
    // handlebar
    box(gb, 0, 0.72, 1.08, 1.14, 0.36, 0.05, dark);
    // headlight + brake
    box(head, 0, 1.39, 0.66, 0.82, 0.13, 0.04, W);
    box(brake, -0.44, -1.365, 0.92, 1.06, 0.1, 0.03, W);
    box(brake, 0.44, -1.365, 0.92, 1.06, 0.1, 0.03, W);
    return { gb, head, brake };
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
  // front cowl with windscreen
  box(gb, 0, 0.82, 0.92, 1.16, 0.2, 0.06, [0.05, 0.08, 0.1]);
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
  return { gb, head, brake, rider };
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------
export function buildVehicleVisual(type: VehicleType, variant = 0): VehicleVisual {
  const spec = VEHICLE_SPECS[type];
  const b = addVehicleBody(type, variant);
  const root = new THREE.Group();
  root.name = `vehicle_${type}`;
  const tilt = new THREE.Group();
  root.add(tilt);

  const bodyGeo = b.gb.build();
  b.gb.clear();
  const bodyMatInst = getBodyMat();
  const body = new THREE.Mesh(bodyGeo ?? new THREE.BufferGeometry(), bodyMatInst);
  body.castShadow = true;
  body.receiveShadow = false;
  tilt.add(body);

  // wheels: one InstancedMesh with shared geometry per (r,w)
  const w0 = spec.wheels[0];
  const wheelMat = wheelMatCache.get(type) ?? getRubberMat();
  wheelMatCache.set(type, wheelMat);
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
  if (b.lightbarRed && b.lightbarBlue) {
    const redMat = new THREE.MeshBasicMaterial({ color: 0xff1a10, toneMapped: false });
    const blueMat = new THREE.MeshBasicMaterial({ color: 0x1a4cff, toneMapped: false });
    const redMesh = new THREE.Mesh(b.lightbarRed.build() ?? new THREE.BufferGeometry(), redMat);
    const blueMesh = new THREE.Mesh(b.lightbarBlue.build() ?? new THREE.BufferGeometry(), blueMat);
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

  return {
    root, tilt, body, wheels, headMat, headMesh, brakeMat, brakeMesh, plates, lightbar, rider,
    dispose() {
      body.geometry.dispose();
      headMesh.geometry.dispose();
      brakeMesh.geometry.dispose();
      plates.geometry.dispose();
      headMat.dispose();
      brakeMat.dispose();
      if (lightbar) { lightbar.redMat.dispose(); lightbar.blueMat.dispose(); }
      if (rider) { rider.geometry.dispose(); (rider.material as THREE.Material).dispose(); }
      if (lightbar) {
        tilt.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh && m.geometry !== body.geometry && m.geometry !== headMesh.geometry && m.geometry !== brakeMesh.geometry && m.geometry !== plates.geometry && m.geometry !== rider?.geometry && m !== wheels) {
            m.geometry.dispose();
          }
        });
      }
      wheels.dispose();
    },
  };
}
