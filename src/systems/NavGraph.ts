/**
 * NavGraph.ts
 * The real OSM road graph (public/world/road_graph.json) loaded into a compact
 * CSR adjacency structure. Provides nearest-node lookup, A* shortest paths for
 * GPS / police / missions and outgoing-edge iteration for TrafficAI.
 */
import type { RoadGraphData } from '../world/types';

const GRID = 140; // meters, for nearest-node lookup

export class NavGraph {
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly xs: Float32Array;
  readonly zs: Float32Array;
  readonly highways: string[];
  readonly streets: string[];
  // CSR adjacency
  private adjStart: Uint32Array;
  private adjTo: Int32Array;
  private adjLen: Float32Array;
  private adjSpeed: Float32Array;
  private adjName: Int16Array;
  private adjHw: Uint8Array;
  private grid = new Map<number, number[]>();
  private gridMinX = 0;
  private gridMinZ = 0;
  // A* scratch buffers (no per-call allocation)
  private gScore: Float32Array;
  private fScore: Float32Array;
  private cameFrom: Int32Array;
  private seen: Uint32Array;
  private closed: Uint32Array;
  private run = 0;
  private heap: Int32Array;
  private heapSize = 0;

  constructor(data: RoadGraphData) {
    this.highways = data.hw;
    this.streets = data.streets;
    const n = data.n.length;
    this.nodeCount = n;
    this.xs = new Float32Array(n);
    this.zs = new Float32Array(n);
    let minX = Infinity, minZ = Infinity;
    for (let i = 0; i < n; i++) {
      const p = data.n[i];
      this.xs[i] = p[0];
      this.zs[i] = p[1];
      if (p[0] < minX) minX = p[0];
      if (p[1] < minZ) minZ = p[1];
    }
    this.gridMinX = minX;
    this.gridMinZ = minZ;

    const m = data.e.length;
    this.edgeCount = m;
    const deg = new Uint32Array(n + 1);
    for (let i = 0; i < m; i++) deg[data.e[i][0] + 1]++;
    for (let i = 0; i < n; i++) deg[i + 1] += deg[i];
    this.adjStart = deg;
    this.adjTo = new Int32Array(m);
    this.adjLen = new Float32Array(m);
    this.adjSpeed = new Float32Array(m);
    this.adjName = new Int16Array(m);
    this.adjHw = new Uint8Array(m);
    const cursor = new Uint32Array(this.adjStart.subarray(0, n));
    for (let i = 0; i < m; i++) {
      const e = data.e[i];
      const pos = cursor[e[0]]++;
      this.adjTo[pos] = e[1];
      this.adjLen[pos] = e[2];
      this.adjSpeed[pos] = e[3];
      this.adjName[pos] = e[4];
      this.adjHw[pos] = e[5];
    }

    // spatial grid for nearest node
    for (let i = 0; i < n; i++) {
      const k = this.cellKey(this.xs[i], this.zs[i]);
      let arr = this.grid.get(k);
      if (!arr) {
        arr = [];
        this.grid.set(k, arr);
      }
      arr.push(i);
    }

    this.gScore = new Float32Array(n);
    this.fScore = new Float32Array(n);
    this.cameFrom = new Int32Array(n);
    this.seen = new Uint32Array(n);
    this.closed = new Uint32Array(n);
    this.heap = new Int32Array(Math.max(1024, n));
  }

  private cellKey(x: number, z: number): number {
    const ix = Math.floor((x - this.gridMinX) / GRID);
    const iz = Math.floor((z - this.gridMinZ) / GRID);
    return ix * 65536 + iz;
  }

  /** Nearest graph node to (x,z), searching outward in grid rings. */
  nearest(x: number, z: number, maxRings = 8): number {
    const cx = Math.floor((x - this.gridMinX) / GRID);
    const cz = Math.floor((z - this.gridMinZ) / GRID);
    let best = -1, bestD = Infinity;
    for (let ring = 0; ring <= maxRings; ring++) {
      for (let ix = cx - ring; ix <= cx + ring; ix++) {
        for (let iz = cz - ring; iz <= cz + ring; iz++) {
          if (Math.max(Math.abs(ix - cx), Math.abs(iz - cz)) !== ring) continue;
          const arr = this.grid.get(ix * 65536 + iz);
          if (!arr) continue;
          for (let k = 0; k < arr.length; k++) {
            const i = arr[k];
            const dx = this.xs[i] - x, dz = this.zs[i] - z;
            const d = dx * dx + dz * dz;
            if (d < bestD) { bestD = d; best = i; }
          }
        }
      }
      // stop when the next ring cannot beat the best distance found
      if (best >= 0 && Math.sqrt(bestD) <= ring * GRID) break;
    }
    return best;
  }

  outCount(node: number): number {
    return this.adjStart[node + 1] - this.adjStart[node];
  }
  outTo(node: number, k: number): number {
    return this.adjTo[this.adjStart[node] + k];
  }
  outLen(node: number, k: number): number {
    return this.adjLen[this.adjStart[node] + k];
  }
  outSpeed(node: number, k: number): number {
    return this.adjSpeed[this.adjStart[node] + k];
  }
  outName(node: number, k: number): string {
    const i = this.adjName[this.adjStart[node] + k];
    return i >= 0 ? this.streets[i] : '';
  }
  outHw(node: number, k: number): string {
    return this.highways[this.adjHw[this.adjStart[node] + k]] ?? 'residential';
  }

  /** True when an edge node -> to exists. */
  hasEdge(node: number, to: number): boolean {
    const s = this.adjStart[node], e = this.adjStart[node + 1];
    for (let i = s; i < e; i++) if (this.adjTo[i] === to) return true;
    return false;
  }

  /**
   * Pick the next outgoing edge of `node` that best continues the current
   * heading (dx,dz normalized), never making a U-turn unless it is a dead end.
   */
  bestNext(node: number, fromNode: number, dirX: number, dirZ: number, rnd: number): number {
    const s = this.adjStart[node], e = this.adjStart[node + 1];
    let best = -1, bestScore = -Infinity;
    let fallback = -1;
    for (let i = s; i < e; i++) {
      const to = this.adjTo[i];
      if (to === fromNode) { fallback = i; continue; }
      const dx = this.xs[to] - this.xs[node], dz = this.zs[to] - this.zs[node];
      const l = Math.hypot(dx, dz) || 1;
      const dot = (dx / l) * dirX + (dz / l) * dirZ;
      const score = dot * (0.9 + rnd * 0.2);
      if (score > bestScore) { bestScore = score; best = i; }
    }
    return best >= 0 ? best : s <= fallback && fallback < e ? fallback : -1;
  }

  // --- A* ----------------------------------------------------------------
  private heapPush(node: number): void {
    const heap = this.heap, f = this.fScore;
    let i = this.heapSize++;
    if (i >= heap.length) {
      // grow (rare)
      const bigger = new Int32Array(heap.length * 2);
      bigger.set(heap);
      this.heap = bigger;
      return this.heapPush(node);
    }
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (f[heap[p]] <= f[node]) break;
      heap[i] = heap[p];
      i = p;
    }
    heap[i] = node;
  }
  private heapPop(): number {
    const heap = this.heap;
    const top = heap[0];
    const last = heap[--this.heapSize];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.heapSize) break;
      if (c + 1 < this.heapSize && this.fScore[heap[c + 1]] < this.fScore[heap[c]]) c++;
      if (this.fScore[heap[c]] >= this.fScore[last]) break;
      heap[i] = heap[c];
      i = c;
    }
    heap[i] = last;
    return top;
  }

  /**
   * A* shortest path (by travel time) from node `from` to node `to`.
   * Returns the node sequence including both ends, or an empty array.
   */
  findPath(from: number, to: number): Int32Array {
    if (from < 0 || to < 0) return new Int32Array(0);
    if (from === to) return Int32Array.from([from]);
    const run = ++this.run;
    const { xs, zs, gScore, fScore, cameFrom, seen, closed, adjStart, adjTo, adjLen, adjSpeed } = this;
    this.heapSize = 0;
    const tx = xs[to], tz = zs[to];
    const MAX_SPEED = 55; // m/s ~ 200 km/h upper bound for admissible heuristic scaling
    const h = (i: number) => Math.hypot(xs[i] - tx, zs[i] - tz);
    gScore[from] = 0;
    fScore[from] = h(from) / 22;
    cameFrom[from] = -1;
    seen[from] = run;
    this.heapPush(from);
    let found = false;
    let iter = 0;
    while (this.heapSize > 0 && iter++ < 400000) {
      const cur = this.heapPop();
      if (closed[cur] === run) continue;
      closed[cur] = run;
      if (cur === to) { found = true; break; }
      const s = adjStart[cur], e = adjStart[cur + 1];
      const gc = gScore[cur];
      for (let i = s; i < e; i++) {
        const nb = adjTo[i];
        if (closed[nb] === run) continue;
        const speed = Math.max(5, adjSpeed[i] / 3.6); // km/h -> m/s
        const tentative = gc + adjLen[i] / speed;
        if (seen[nb] !== run || tentative < gScore[nb]) {
          seen[nb] = run;
          gScore[nb] = tentative;
          fScore[nb] = tentative + h(nb) / MAX_SPEED * 2.2;
          cameFrom[nb] = cur;
          this.heapPush(nb);
        }
      }
    }
    if (!found) return new Int32Array(0);
    // reconstruct
    let len = 0;
    for (let c = to; c !== -1; c = cameFrom[c]) len++;
    const out = new Int32Array(len);
    let k = len - 1;
    for (let c = to; c !== -1; c = cameFrom[c]) out[k--] = c;
    return out;
  }
}
