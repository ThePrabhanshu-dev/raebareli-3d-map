/**
 * SpatialHash.ts
 * Uniform 20 m grid for O(1) collision lookups against every active building
 * footprint and the world boundary. Colliders are registered per chunk and
 * removed in one call when that chunk unloads.
 */
export interface Collider {
  id: number;
  /** flat ring [x,z,...] */
  pts: number[];
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  /** reusable query stamp (dedupe) */
  stamp: number;
}

const CELL = 20;
const OFFSET = 32768;

function cellKey(ix: number, iz: number): number {
  return (ix + OFFSET) * 65536 + (iz + OFFSET);
}

export interface WorldBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export class SpatialHash {
  private cells = new Map<number, Collider[]>();
  private byChunk = new Map<string, Collider[]>();
  private stampCounter = 1;
  private hits: Collider[] = [];
  private world: WorldBounds | null = null;

  setBounds(b: WorldBounds): void {
    this.world = b;
  }

  addCollider(chunkKey: string, c: Collider): void {
    let list = this.byChunk.get(chunkKey);
    if (!list) {
      list = [];
      this.byChunk.set(chunkKey, list);
    }
    list.push(c);
    const x0 = Math.floor(c.minX / CELL), x1 = Math.floor(c.maxX / CELL);
    const z0 = Math.floor(c.minZ / CELL), z1 = Math.floor(c.maxZ / CELL);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const k = cellKey(ix, iz);
        let arr = this.cells.get(k);
        if (!arr) {
          arr = [];
          this.cells.set(k, arr);
        }
        arr.push(c);
      }
    }
  }

  removeChunk(chunkKey: string): void {
    const list = this.byChunk.get(chunkKey);
    if (!list) return;
    for (const c of list) {
      const x0 = Math.floor(c.minX / CELL), x1 = Math.floor(c.maxX / CELL);
      const z0 = Math.floor(c.minZ / CELL), z1 = Math.floor(c.maxZ / CELL);
      for (let ix = x0; ix <= x1; ix++) {
        for (let iz = z0; iz <= z1; iz++) {
          const k = cellKey(ix, iz);
          const arr = this.cells.get(k);
          if (!arr) continue;
          const i = arr.indexOf(c);
          if (i >= 0) {
            arr[i] = arr[arr.length - 1];
            arr.pop();
          }
          if (arr.length === 0) this.cells.delete(k);
        }
      }
    }
    this.byChunk.delete(chunkKey);
  }

  /** Colliders whose cells overlap the circle (x,z,r). Reuses an internal array. */
  query(x: number, z: number, r: number): Collider[] {
    const hits = this.hits;
    hits.length = 0;
    const stamp = ++this.stampCounter;
    const x0 = Math.floor((x - r) / CELL), x1 = Math.floor((x + r) / CELL);
    const z0 = Math.floor((z - r) / CELL), z1 = Math.floor((z + r) / CELL);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const arr = this.cells.get(cellKey(ix, iz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const c = arr[i];
          if (c.stamp === stamp) continue;
          c.stamp = stamp;
          if (x + r < c.minX || x - r > c.maxX || z + r < c.minZ || z - r > c.maxZ) continue;
          hits.push(c);
        }
      }
    }
    return hits;
  }

  /**
   * Push a circle (pos.x, pos.z, radius) out of every building and keep it inside
   * the world bounds. Returns the number of contacts resolved.
   */
  resolveCircle(pos: { x: number; z: number }, radius: number, out?: { hit: boolean }): number {
    let contacts = 0;
    const hits = this.query(pos.x, pos.z, radius + 0.2);
    for (let i = 0; i < hits.length; i++) {
      const c = hits[i];
      if (resolvePolygon(c.pts, pos, radius)) contacts++;
    }
    const w = this.world;
    if (w) {
      const m = radius + 4;
      if (pos.x < w.minX + m) { pos.x = w.minX + m; contacts++; }
      if (pos.x > w.maxX - m) { pos.x = w.maxX - m; contacts++; }
      if (pos.z < w.minZ + m) { pos.z = w.minZ + m; contacts++; }
      if (pos.z > w.maxZ - m) { pos.z = w.maxZ - m; contacts++; }
    }
    if (out) out.hit = contacts > 0;
    return contacts;
  }

  /** True if a point is inside any building (for spawn validation). */
  pointBlocked(x: number, z: number): boolean {
    const hits = this.query(x, z, 0.1);
    for (const c of hits) if (pointInPolygon(c.pts, x, z)) return true;
    return false;
  }

  get colliderCount(): number {
    let n = 0;
    for (const l of this.byChunk.values()) n += l.length;
    return n;
  }
}

export function pointInPolygon(pts: number[], x: number, z: number): boolean {
  let inside = false;
  const n = pts.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i * 2], zi = pts[i * 2 + 1];
    const xj = pts[j * 2], zj = pts[j * 2 + 1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Circle vs polygon: pushes pos out along the nearest edge normal. Returns true on contact. */
export function resolvePolygon(pts: number[], pos: { x: number; z: number }, radius: number): boolean {
  const n = pts.length / 2;
  if (n < 3) return false;
  let bestD2 = Infinity;
  let bx = 0, bz = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = pts[j * 2], az = pts[j * 2 + 1];
    const cx = pts[i * 2], cz = pts[i * 2 + 1];
    const dx = cx - ax, dz = cz - az;
    const len2 = dx * dx + dz * dz;
    let t = len2 > 1e-9 ? ((pos.x - ax) * dx + (pos.z - az) * dz) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + dx * t, pz = az + dz * t;
    const d2 = (pos.x - px) * (pos.x - px) + (pos.z - pz) * (pos.z - pz);
    if (d2 < bestD2) {
      bestD2 = d2;
      bx = px;
      bz = pz;
    }
  }
  const inside = pointInPolygon(pts, pos.x, pos.z);
  if (!inside && bestD2 >= radius * radius) return false;
  let vx = pos.x - bx, vz = pos.z - bz;
  let d = Math.hypot(vx, vz);
  if (inside) {
    // push from the boundary point away from the interior: v points inward, so flip it
    if (d < 1e-6) { vx = 1; vz = 0; d = 1; }
    pos.x = bx - (vx / d) * radius;
    pos.z = bz - (vz / d) * radius;
  } else {
    if (d < 1e-6) { vx = 1; vz = 0; d = 1; }
    pos.x = bx + (vx / d) * radius;
    pos.z = bz + (vz / d) * radius;
  }
  return true;
}
