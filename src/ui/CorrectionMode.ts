/**
 * CorrectionMode.ts
 * In-game building correction mode (key C).
 *
 * Click a building -> edit height / floors / kind / wall colour / shop name ->
 * Export JSON. The downloaded file has the same format as data_raw/overrides.json:
 *   { "buildings": { "<id>": { "floors": 3, "k": 1, "color": "#d9c7a8", "shop": "..." } } }
 * Put it at data_raw/overrides.json and run `node scripts/bake_chunks.mjs` to
 * bake the corrections into the world. (The running chunk is not rebuilt live.)
 */
import * as THREE from 'three';
import type { ChunkManager } from '../world/ChunkManager';
import type { BuildingItem } from '../world/types';

interface Pick {
  id: number;
  entry: BuildingItem;
  chunk: string;
}

interface Edit {
  floors?: number;
  h?: number;
  k?: number;
  color?: string;
  shop?: string;
}

function pointInPoly(p: number[], x: number, z: number): boolean {
  let inside = false;
  const n = p.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = p[i * 2], zi = p[i * 2 + 1];
    const xj = p[j * 2], zj = p[j * 2 + 1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function polyCentroid(p: number[]): [number, number] {
  let sx = 0, sz = 0;
  const n = p.length / 2;
  for (let i = 0; i < n; i++) { sx += p[i * 2]; sz += p[i * 2 + 1]; }
  return [sx / n, sz / n];
}

export class CorrectionMode {
  active = false;
  private camera: THREE.Camera;
  private mgr: ChunkManager;
  private canvas: HTMLCanvasElement;
  private toast: (msg: string) => void;
  private panel: HTMLDivElement;
  private info: HTMLDivElement;
  private edits = new Map<string, Edit>();
  private current: Pick | null = null;
  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();

  constructor(camera: THREE.Camera, mgr: ChunkManager, canvas: HTMLCanvasElement, toast: (msg: string) => void) {
    this.camera = camera;
    this.mgr = mgr;
    this.canvas = canvas;
    this.toast = toast;
    this.panel = document.createElement('div');
    this.panel.id = 'correction-panel';
    this.panel.className = 'hidden';
    this.panel.innerHTML = `
      <div class="corr-head">BUILDING CORRECTION MODE <span>· C to exit</span></div>
      <div class="corr-sub">Click a building in view.</div>
      <div id="corr-fields" class="hidden">
        <div id="corr-info" class="corr-info"></div>
        <label>Floors <input id="corr-floors" type="number" min="1" max="14"></label>
        <label>Height (m) <input id="corr-h" type="number" step="0.1" min="2.6" max="60"></label>
        <label>Kind
          <select id="corr-k">
            <option value="">(keep)</option>
            <option value="0">0 residential</option>
            <option value="1">1 commercial</option>
            <option value="2">2 institutional</option>
            <option value="3">3 industrial</option>
            <option value="4">4 religious</option>
          </select>
        </label>
        <label>Wall colour (hex) <input id="corr-color" placeholder="#d9c7a8"></label>
        <label>Shop / name <input id="corr-shop"></label>
        <div class="corr-row">
          <button id="corr-apply" class="q-btn">Stage edit</button>
          <button id="corr-export" class="q-btn">Export JSON</button>
        </div>
        <div id="corr-msg" class="corr-info"></div>
      </div>`;
    document.body.appendChild(this.panel);
    this.info = this.panel.querySelector('#corr-info') as HTMLDivElement;

    this.canvas.addEventListener('pointerdown', this.onPointerDown, true);
    (this.panel.querySelector('#corr-apply') as HTMLButtonElement).addEventListener('click', () => this.stage());
    (this.panel.querySelector('#corr-export') as HTMLButtonElement).addEventListener('click', () => this.exportJson());
  }

  toggle(): void {
    this.active = !this.active;
    this.panel.classList.toggle('hidden', !this.active);
    if (!this.active) this.current = null;
    else this.showCurrent();
    this.toast(this.active ? 'Correction mode ON · click a building' : 'Correction mode OFF');
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.active || e.button !== 0) return;
    // only clicks on the game canvas; panel clicks bubble to document but not canvas
    if (e.target !== this.canvas) return;
    this.pick(e.clientX, e.clientY);
  };

  private pick(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    this.ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    let point: THREE.Vector3 | null = null;
    const groups: THREE.Object3D[] = [];
    for (const ch of this.mgr.active.values()) groups.push(ch.group);
    const hits = this.raycaster.intersectObjects(groups, true);
    for (const h of hits) {
      if (h.object.name.startsWith('ground') || h.object.name.startsWith('terrain')) { point = h.point; break; }
      if (h.object.name.startsWith('walls') || h.object.name.startsWith('detail') || h.object.name.startsWith('roof')) { point = h.point; break; }
      if (!point) point = h.point;
    }
    if (!point) point = this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    if (!point) { this.toast('No building under the cursor'); return; }
    const px = point.x, pz = point.z;
    let best: Pick | null = null;
    let bestD = 14;
    for (const [key, ch] of this.mgr.active) {
      for (const b of ch.data.buildings) {
        if (pointInPoly(b.p, px, pz)) { best = { id: b.id, entry: b, chunk: key }; bestD = 0; break; }
      }
      if (best && bestD === 0) break;
    }
    if (!best) {
      for (const [key, ch] of this.mgr.active) {
        for (const b of ch.data.buildings) {
          const [cx, cz] = polyCentroid(b.p);
          const d = Math.hypot(cx - px, cz - pz);
          if (d < bestD) { bestD = d; best = { id: b.id, entry: b, chunk: key }; }
        }
      }
    }
    if (!best) { this.toast('No building within 14 m of the click'); return; }
    this.current = best;
    this.showCurrent();
  }

  private showCurrent(): void {
    const fields = this.panel.querySelector('#corr-fields') as HTMLDivElement;
    if (!this.current) { fields.classList.add('hidden'); return; }
    fields.classList.remove('hidden');
    const b = this.current.entry;
    this.info.textContent = `id ${b.id} · kind ${b.k} · ${b.h} m${b.o ? ' · Overture (zone estimate)' : ''}${b.n ? ' · ' + b.n : ''}`;
    const fl = this.panel.querySelector('#corr-floors') as HTMLInputElement;
    const h = this.panel.querySelector('#corr-h') as HTMLInputElement;
    const k = this.panel.querySelector('#corr-k') as HTMLSelectElement;
    const col = this.panel.querySelector('#corr-color') as HTMLInputElement;
    const shop = this.panel.querySelector('#corr-shop') as HTMLInputElement;
    const prev = this.edits.get(String(b.id));
    fl.value = prev?.floors ? String(prev.floors) : String(Math.max(1, Math.round((b.h - 0.8) / 3.15)));
    h.value = prev?.h ? String(prev.h) : String(b.h);
    k.value = prev?.k !== undefined ? String(prev.k) : '';
    col.value = prev?.color ?? (b.c ?? '');
    shop.value = prev?.shop ?? (b.n ?? '');
  }

  private stage(): void {
    if (!this.current) return;
    const b = this.current.entry;
    const ed: Edit = {};
    const fl = Number((this.panel.querySelector('#corr-floors') as HTMLInputElement).value);
    const h = Number((this.panel.querySelector('#corr-h') as HTMLInputElement).value);
    const kv = (this.panel.querySelector('#corr-k') as HTMLSelectElement).value;
    const col = (this.panel.querySelector('#corr-color') as HTMLInputElement).value.trim();
    const shop = (this.panel.querySelector('#corr-shop') as HTMLInputElement).value.trim();
    if (Number.isFinite(fl) && fl >= 1 && fl <= 14) ed.floors = Math.round(fl);
    if (Number.isFinite(h) && h >= 2.6 && h <= 60) ed.h = Math.round(h * 10) / 10;
    if (kv !== '') ed.k = Number(kv);
    if (/^#[0-9a-fA-F]{6}$/.test(col)) ed.color = col;
    if (shop && shop !== (b.n ?? '')) ed.shop = shop.slice(0, 48);
    this.edits.set(String(b.id), ed);
    const msg = this.panel.querySelector('#corr-msg') as HTMLDivElement;
    msg.textContent = `Staged id ${b.id} (${this.edits.size} pending). Export to save.`;
  }

  private exportJson(): void {
    const out = { buildings: Object.fromEntries(this.edits) };
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'overrides.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    const msg = this.panel.querySelector('#corr-msg') as HTMLDivElement;
    msg.textContent = `Exported overrides.json (${this.edits.size}). Put it at data_raw/overrides.json and run npm run bake.`;
  }
}
