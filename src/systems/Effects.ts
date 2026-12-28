/**
 * Effects.ts
 * Zero-allocation ring-buffer effects:
 *   - tyre skid marks (dynamic quad strip)
 *   - smoke / dust particles (Points with per-particle velocity + life)
 *   - crash sparks (additive Points with gravity + ground bounce)
 */
import * as THREE from 'three';

const MAX_MARKS = 700;
const MAX_PARTICLES = 260;
const MAX_SPARKS = 96;
const MAX_RAIN = 900;

export class Effects {
  private markPos: Float32Array;
  private markGeo: THREE.BufferGeometry;
  private markIdx = 0;
  private markMat: THREE.MeshBasicMaterial;

  private pPos: Float32Array;
  private pVel: Float32Array;
  private pLife: Float32Array;
  private pGeo: THREE.BufferGeometry;
  private pIdx = 0;
  private pMat: THREE.PointsMaterial;
  private tmpColor = new THREE.Color();

  private sPos: Float32Array;
  private sVel: Float32Array;
  private sLife: Float32Array;
  private sGeo: THREE.BufferGeometry;
  private sIdx = 0;
  private sMat: THREE.PointsMaterial;

  private rainPos: Float32Array;
  private rainVel: Float32Array;
  private rainGeo: THREE.BufferGeometry;
  private rainMat: THREE.PointsMaterial;
  private rainMesh: THREE.Points;
  private rainOn = false;

  constructor(scene: THREE.Scene) {
    // ---- skid marks ----
    this.markPos = new Float32Array(MAX_MARKS * 4 * 3);
    for (let i = 1; i < MAX_MARKS * 4; i++) this.markPos[i * 3 + 1] = -1000;
    const idx = new Uint32Array(MAX_MARKS * 6);
    for (let i = 0; i < MAX_MARKS; i++) {
      const b = i * 4;
      idx.set([b, b + 2, b + 1, b, b + 3, b + 2], i * 6);
    }
    this.markGeo = new THREE.BufferGeometry();
    const attr = new THREE.BufferAttribute(this.markPos, 3);
    attr.setUsage(THREE.DynamicDrawUsage);
    this.markGeo.setAttribute('position', attr);
    this.markGeo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.markMat = new THREE.MeshBasicMaterial({ color: 0x0d0d0f, transparent: true, opacity: 0.62, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    const marks = new THREE.Mesh(this.markGeo, this.markMat);
    marks.frustumCulled = false;
    marks.renderOrder = 2;
    marks.name = 'skid-marks';
    scene.add(marks);

    // ---- smoke particles ----
    this.pPos = new Float32Array(MAX_PARTICLES * 3);
    this.pVel = new Float32Array(MAX_PARTICLES * 3);
    this.pLife = new Float32Array(MAX_PARTICLES);
    for (let i = 0; i < MAX_PARTICLES; i++) this.pPos[i * 3 + 1] = -1000;
    this.pGeo = new THREE.BufferGeometry();
    const pAttr = new THREE.BufferAttribute(this.pPos, 3);
    pAttr.setUsage(THREE.DynamicDrawUsage);
    this.pGeo.setAttribute('position', pAttr);
    this.pMat = new THREE.PointsMaterial({ color: 0xd8d6d0, size: 1.5, sizeAttenuation: true, transparent: true, opacity: 0.42, depthWrite: false, toneMapped: false, map: softPuffTexture() });
    const pts = new THREE.Points(this.pGeo, this.pMat);
    pts.frustumCulled = false;
    pts.renderOrder = 4;
    pts.name = 'smoke';
    scene.add(pts);

    // ---- crash sparks ----
    this.sPos = new Float32Array(MAX_SPARKS * 3);
    this.sVel = new Float32Array(MAX_SPARKS * 3);
    this.sLife = new Float32Array(MAX_SPARKS);
    for (let i = 0; i < MAX_SPARKS; i++) this.sPos[i * 3 + 1] = -1000;
    this.sGeo = new THREE.BufferGeometry();
    const sAttr = new THREE.BufferAttribute(this.sPos, 3);
    sAttr.setUsage(THREE.DynamicDrawUsage);
    this.sGeo.setAttribute('position', sAttr);
    this.sMat = new THREE.PointsMaterial({ color: 0xffc46b, size: 0.3, sizeAttenuation: true, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, map: softPuffTexture() });
    const sparks = new THREE.Points(this.sGeo, this.sMat);
    sparks.frustumCulled = false;
    sparks.renderOrder = 5;
    sparks.name = 'sparks';
    scene.add(sparks);

    // ---- rain ----
    this.rainPos = new Float32Array(MAX_RAIN * 3);
    this.rainVel = new Float32Array(MAX_RAIN * 3);
    for (let i = 0; i < MAX_RAIN; i++) {
      this.rainPos[i * 3] = (Math.random() - 0.5) * 80;
      this.rainPos[i * 3 + 1] = Math.random() * 40;
      this.rainPos[i * 3 + 2] = (Math.random() - 0.5) * 80;
      this.rainVel[i * 3 + 1] = -(18 + Math.random() * 10);
    }
    this.rainGeo = new THREE.BufferGeometry();
    const rAttr = new THREE.BufferAttribute(this.rainPos, 3);
    rAttr.setUsage(THREE.DynamicDrawUsage);
    this.rainGeo.setAttribute('position', rAttr);
    this.rainMat = new THREE.PointsMaterial({ color: 0xbfd6ee, size: 0.12, sizeAttenuation: true, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false });
    this.rainMesh = new THREE.Points(this.rainGeo, this.rainMat);
    this.rainMesh.frustumCulled = false;
    this.rainMesh.renderOrder = 3;
    this.rainMesh.name = 'rain';
    this.rainMesh.visible = false;
    scene.add(this.rainMesh);
  }

  /** Number of sparks currently alive (debug / tests). */
  get liveSparks(): number {
    let n = 0;
    for (let i = 0; i < MAX_SPARKS; i++) if (this.sLife[i] > 0) n++;
    return n;
  }

  /** Add one dark tyre mark segment (world meters). */
  addSkid(x1: number, z1: number, x2: number, z2: number, width: number): void {
    let dx = x2 - x1, dz = z2 - z1;
    const l = Math.hypot(dx, dz);
    if (l < 0.012) return;
    dx /= l; dz /= l;
    const nx = -dz * width * 0.5, nz = dx * width * 0.5;
    const b = this.markIdx * 12;
    const p = this.markPos;
    const y = 0.075;
    // two triangles: (0,2,1) and (0,3,2) with 0=a+n, 1=a-n, 2=b-n, 3=b+n
    p[b] = x1 + nx; p[b + 1] = y; p[b + 2] = z1 + nz;
    p[b + 3] = x1 - nx; p[b + 4] = y; p[b + 5] = z1 - nz;
    p[b + 6] = x2 - nx; p[b + 7] = y; p[b + 8] = z2 - nz;
    p[b + 9] = x2 + nx; p[b + 10] = y; p[b + 11] = z2 + nz;
    this.markIdx = (this.markIdx + 1) % MAX_MARKS;
    (this.markGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  /** Emit a puff of smoke / dust. */
  addSmoke(x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
    const i = this.pIdx;
    this.pIdx = (this.pIdx + 1) % MAX_PARTICLES;
    this.pPos[i * 3] = x; this.pPos[i * 3 + 1] = y; this.pPos[i * 3 + 2] = z;
    this.pVel[i * 3] = vx; this.pVel[i * 3 + 1] = vy; this.pVel[i * 3 + 2] = vz;
    this.pLife[i] = 0.55 + Math.random() * 0.5;
  }

  /**
   * Spray hot sparks from a crash point (x,y,z) away from a surface with normal
   * (nx,nz) (points FROM the surface toward the car). `power` scales speed.
   */
  addSparks(x: number, y: number, z: number, nx: number, nz: number, count: number, power: number): void {
    const tx = -nz, tz = nx;
    for (let n = 0; n < count; n++) {
      const i = this.sIdx;
      this.sIdx = (this.sIdx + 1) % MAX_SPARKS;
      const k = i * 3;
      const out = (0.35 + Math.random()) * power;
      const side = (Math.random() - 0.5) * power * 1.2;
      this.sPos[k] = x + (Math.random() - 0.5) * 0.3;
      this.sPos[k + 1] = y + (Math.random() - 0.5) * 0.3;
      this.sPos[k + 2] = z + (Math.random() - 0.5) * 0.3;
      this.sVel[k] = nx * out + tx * side + (Math.random() - 0.5) * 1.4;
      this.sVel[k + 1] = 1.1 + Math.random() * (0.9 + power * 0.16);
      this.sVel[k + 2] = nz * out + tz * side + (Math.random() - 0.5) * 1.4;
      this.sLife[i] = 0.22 + Math.random() * 0.32;
    }
  }

  update(dt: number): void {
    // ---- sparks: gravity, one soft ground bounce ----
    const sp = this.sPos, sv = this.sVel, sl = this.sLife;
    for (let i = 0; i < MAX_SPARKS; i++) {
      if (sl[i] <= 0) continue;
      sl[i] -= dt;
      const k = i * 3;
      if (sl[i] <= 0) {
        sp[k + 1] = -1000;
        continue;
      }
      sv[k + 1] -= 15 * dt;
      sp[k] += sv[k] * dt;
      sp[k + 1] += sv[k + 1] * dt;
      sp[k + 2] += sv[k + 2] * dt;
      if (sp[k + 1] < 0.04) {
        sp[k + 1] = 0.04;
        if (sv[k + 1] < 0) sv[k + 1] *= -0.35;
        sv[k] *= 0.72;
        sv[k + 2] *= 0.72;
      }
    }
    (this.sGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;

    const p = this.pPos, v = this.pVel, life = this.pLife;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (life[i] <= 0) continue;
      life[i] -= dt;
      if (life[i] <= 0) {
        p[i * 3 + 1] = -1000;
        continue;
      }
      p[i * 3] += v[i * 3] * dt;
      p[i * 3 + 1] += v[i * 3 + 1] * dt;
      p[i * 3 + 2] += v[i * 3 + 2] * dt;
      v[i * 3] *= 1 - dt * 1.2;
      v[i * 3 + 2] *= 1 - dt * 1.2;
      v[i * 3 + 1] += dt * 0.6;
    }
    (this.pGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  /** Fade the smoke slightly with the time of day (brighter dust at noon, invisible at night). */
  setNight(night: boolean): void {
    this.tmpColor.setRGB(night ? 0.25 : 0.85, night ? 0.25 : 0.84, night ? 0.27 : 0.8);
    (this.pMat.color as THREE.Color).copy(this.tmpColor);
  }
  setRain(on: boolean): void {
    if (this.rainOn === on) return;
    this.rainOn = on;
    this.rainMesh.visible = on;
  }

  updateRain(dt: number, px: number, pz: number): void {
    if (!this.rainOn) return;
    const pos = this.rainPos;
    for (let i = 0; i < MAX_RAIN; i++) {
      pos[i * 3 + 1] += this.rainVel[i * 3 + 1] * dt;
      if (pos[i * 3 + 1] < 0) {
        pos[i * 3] = px + (Math.random() - 0.5) * 90;
        pos[i * 3 + 1] = 25 + Math.random() * 20;
        pos[i * 3 + 2] = pz + (Math.random() - 0.5) * 90;
      }
    }
    this.rainGeo.attributes.position.needsUpdate = true;
  }

}

/** Soft round smoke puff (radial alpha falloff) used as the PointsMaterial sprite. */
function softPuffTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const g = c.getContext('2d');
  if (g) {
    const grad = g.createRadialGradient(32, 32, 2, 32, 32, 31);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.45, 'rgba(255,255,255,0.55)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
  }
  return new THREE.CanvasTexture(c);

}
