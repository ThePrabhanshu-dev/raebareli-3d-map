/**
 * Hud.ts
 * All DOM HUD + overlays: street name pill, zone toast, mission card, wanted
 * stars, cash, speedometer, nitro bar, floating drive prompt, banners, debug
 * overlay, Search & Teleport (G) and the pause / quality menu (Esc).
 */
export interface SearchEntry {
  label: string;
  sub: string;
  kind: string;
  x: number;
  z: number;
}

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

import type { Input } from '../core/Input';

export class Hud {
  input: Input | null = null;
  private hud = $('hud');
  private streetName = $('street-name');
  private streetSub = $('street-sub');
  private zoneToastEl = $('zone-toast');
  private missionTitle = $('mission-title');
  private missionReward = $('mission-reward');
  private missionObj = $('mission-obj');
  private missionTimer = $('mission-timer');
  private timeName = $('time-name');
  private timeIcon = $('time-icon');
  private wantedRow = $('wanted-row');
  private wantedStars = $('wanted-stars');
  private cashRow = $('cash-row');
  private cashEl = $('cash');
  private speedEl = $('speed');
  private gearEl = $('gear');
  private vehName = $('veh-name');
  private nitroBar = $('nitro-bar');
  private promptEl = $('prompt');
  private toastEl = $('toast');
  private bannerEl = $('mission-banner');
  private camBadge = $('cam-badge');
  private debugEl = $('debug');
  private minimapWrap = $('minimap-wrap');
  private hudTl = $('hud-tl');
  private hudTr = $('hud-tr');

  // search
  private searchOverlay = $('search-overlay');
  private searchInput = $<HTMLInputElement>('search-input');
  private searchResults = $('search-results');
  private searchHint = $('search-hint');
  // pause
  private pauseOverlay = $('pause');
  // help + look settings
  private helpOverlay = $('help');
  private lookSens = 1;
  private invertY = false;
  private pointerLock = false;
  private qualityInfo = $('quality-info');
  private pauseStats = $('pause-stats');
  private btnMute = $('btn-mute');
  // loading
  private loadingEl = $('loading');
  private loadProgress = $('load-progress');
  private loadStatus = $('load-status');
  private playBtn = $<HTMLButtonElement>('play-btn');
  private touchEl = $('touch');

  private toastTimer = 0;
  private bannerTimer = 0;
  private zoneTimer = 0;
  private searchEntries: SearchEntry[] = [];
  private searchFiltered: SearchEntry[] = [];
  private searchSel = 0;
  private searchOpen = false;
  private cashShown = 500;

  onSearchPick: ((entry: SearchEntry) => void) | null = null;
  onSearchClose: (() => void) | null = null;
  onResume: (() => void) | null = null;
  onQuality: ((mode: string) => void) | null = null;
  onTimeCycle: (() => void) | null = null;
  onMute: (() => void) | null = null;
  onSkipMission: (() => void) | null = null;
  onRestartMission: (() => void) | null = null;
  onTimePick: ((presetIndex: number) => void) | null = null;
  onSteerPick: ((mode: string) => void) | null = null;
  onLookSettings: ((sens: number, invertY: boolean, pointerLock: boolean) => void) | null = null;

  constructor() {
    // wanted star glyphs
    for (let i = 0; i < 5; i++) {
      const s = document.createElement('span');
      s.className = 'star';
      s.textContent = '★';
      this.wantedStars.appendChild(s);
    }
    // search input events
    this.searchInput.addEventListener('input', () => this.filterSearch());
    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); this.moveSearch(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); this.moveSearch(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); this.pickSearch(); }
      else if (e.key === 'Escape') { e.preventDefault(); this.closeSearch(); }
      e.stopPropagation();
    });
    $('search-close').addEventListener('click', () => this.closeSearch());
    this.searchOverlay.addEventListener('pointerdown', (e) => {
      if (e.target === this.searchOverlay) this.closeSearch();
    });
    // pause events
    $('pause-close').addEventListener('click', () => this.onResume?.());
    $('btn-resume').addEventListener('click', () => this.onResume?.());
    this.pauseOverlay.addEventListener('pointerdown', (e) => {
      if (e.target === this.pauseOverlay) this.onResume?.();
    });
    const qb = $('quality-buttons');
    qb.querySelectorAll<HTMLButtonElement>('.q-btn').forEach((b) => {
      b.addEventListener('click', () => this.onQuality?.(b.dataset.q ?? 'Auto'));
    });
    $('btn-time').addEventListener('click', () => this.onTimeCycle?.());
    this.btnMute.addEventListener('click', () => this.onMute?.());
    $('btn-skip-mission').addEventListener('click', () => this.onSkipMission?.());
    $('btn-restart-mission').addEventListener('click', () => this.onRestartMission?.());
    // start screen options (time of day / steering strength)
    document.querySelectorAll<HTMLButtonElement>('#time-opts .q-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll<HTMLButtonElement>('#time-opts .q-btn').forEach((o) => o.classList.toggle('active', o === b));
        this.onTimePick?.(parseInt(b.dataset.t ?? '2', 10));
      });
    });
    document.querySelectorAll<HTMLButtonElement>('#steer-opts .q-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll<HTMLButtonElement>('#steer-opts .q-btn').forEach((o) => o.classList.toggle('active', o === b));
        this.onSteerPick?.(b.dataset.s ?? 'normal');
      });
    });

    // Accessibility: colorblind palette toggle
    const cbBtn = document.getElementById('btn-colorblind') as HTMLButtonElement | null;
    const cbModes = ['Off', 'Deuteranopia', 'Protanopia', 'Tritanopia'];
    let cbIndex = 0;
    try { cbIndex = parseInt(localStorage.getItem('up33_colorblind') ?? '0', 10) || 0; } catch { /* ignore */ }
    const applyCb = (): void => {
      document.body.classList.remove('cb-deuteranopia', 'cb-protanopia', 'cb-tritanopia');
      if (cbIndex === 1) document.body.classList.add('cb-deuteranopia');
      if (cbIndex === 2) document.body.classList.add('cb-protanopia');
      if (cbIndex === 3) document.body.classList.add('cb-tritanopia');
      if (cbBtn) cbBtn.textContent = `Colorblind: ${cbModes[cbIndex]}`;
      try { localStorage.setItem('up33_colorblind', String(cbIndex)); } catch { /* ignore */ }
    };
    applyCb();
    cbBtn?.addEventListener('click', () => { cbIndex = (cbIndex + 1) % cbModes.length; applyCb(); });

    // Key bindings: remap a physical key to a logical action code
    const actionSelect = document.getElementById('keybind-action') as HTMLSelectElement | null;
    const status = document.getElementById('keybind-status') as HTMLElement | null;
    const captureBtn = document.getElementById('keybind-capture') as HTMLButtonElement | null;
    const resetBtn = document.getElementById('keybind-reset') as HTMLButtonElement | null;
    const actions = [
      { label: 'Move forward', code: 'KeyW' },
      { label: 'Move back', code: 'KeyS' },
      { label: 'Move left', code: 'KeyA' },
      { label: 'Move right', code: 'KeyD' },
      { label: 'Jump / handbrake', code: 'Space' },
      { label: 'Sprint / nitro', code: 'ShiftLeft' },
      { label: 'Punch', code: 'KeyX' },
      { label: 'Enter / exit vehicle', code: 'KeyF' },
      { label: 'Camera', code: 'KeyV' },
      { label: 'Time of day', code: 'KeyT' },
      { label: 'Search / GPS', code: 'KeyG' },
      { label: 'Flip vehicle', code: 'KeyR' },
      { label: 'Horn', code: 'KeyH' },
    ];
    if (actionSelect) {
      for (const a of actions) {
        const opt = document.createElement('option');
        opt.value = a.code;
        opt.textContent = a.label;
        actionSelect.appendChild(opt);
      }
    }
    let capturing = false;
    captureBtn?.addEventListener('click', () => {
      if (capturing) return;
      capturing = true;
      if (status) status.textContent = 'Press a key now…';
      const handler = (e: KeyboardEvent): void => {
        e.preventDefault();
        e.stopPropagation();
        const physical = e.code;
        const logical = actionSelect?.value ?? '';
        if (logical && this.input) {
          const remap = this.input.getRemap();
          for (const k of Object.keys(remap)) if (remap[k] === logical) delete remap[k];
          remap[physical] = logical;
          this.input.setRemap(remap);
          try { localStorage.setItem('up33_keymap', JSON.stringify(remap)); } catch { /* ignore */ }
        }
        if (status) status.textContent = logical ? `Bound ${physical} to ${logical}` : 'No action selected.';
        capturing = false;
        window.removeEventListener('keydown', handler, true);
      };
      window.addEventListener('keydown', handler, true);
    });
    resetBtn?.addEventListener('click', () => {
      if (this.input) {
        this.input.setRemap({});
        try { localStorage.removeItem('up33_keymap'); } catch { /* ignore */ }
      }
      if (status) status.textContent = 'Key bindings reset.';
    });

    // ---- camera look settings + controls help ----
    try {
      const raw = localStorage.getItem('up33_look');
      if (raw) {
        const o = JSON.parse(raw) as { sens?: unknown; invertY?: unknown; pointerLock?: unknown };
        if (typeof o.sens === 'number' && Number.isFinite(o.sens)) this.lookSens = Math.max(0.3, Math.min(2.5, o.sens));
        this.invertY = o.invertY === true;
        this.pointerLock = o.pointerLock === true;
      }
    } catch { /* ignore */ }
    const sensInput = document.getElementById('set-sens') as HTMLInputElement | null;
    const sensVal = document.getElementById('set-sens-val');
    const invertBtn = document.getElementById('btn-invert-y') as HTMLButtonElement | null;
    const lockBtn = document.getElementById('btn-pointer-lock') as HTMLButtonElement | null;
    const refreshLook = (): void => {
      if (sensInput) sensInput.value = String(this.lookSens);
      if (sensVal) sensVal.textContent = `${this.lookSens.toFixed(1)}×`;
      if (invertBtn) invertBtn.textContent = `Invert Y: ${this.invertY ? 'On' : 'Off'}`;
      if (lockBtn) lockBtn.textContent = `Mouse lock: ${this.pointerLock ? 'On' : 'Off'}`;
      try { localStorage.setItem('up33_look', JSON.stringify({ sens: this.lookSens, invertY: this.invertY, pointerLock: this.pointerLock })); } catch { /* ignore */ }
      this.onLookSettings?.(this.lookSens, this.invertY, this.pointerLock);
    };
    sensInput?.addEventListener('input', () => {
      this.lookSens = Math.max(0.3, Math.min(2.5, parseFloat(sensInput.value) || 1));
      refreshLook();
    });
    invertBtn?.addEventListener('click', () => { this.invertY = !this.invertY; refreshLook(); });
    lockBtn?.addEventListener('click', () => { this.pointerLock = !this.pointerLock; refreshLook(); });
    refreshLook();

    // help overlay
    const openHelp = (): void => {
      this.helpOverlay.classList.remove('hidden');
      this.pauseOverlay.classList.add('hidden');
    };
    document.getElementById('btn-help')?.addEventListener('click', openHelp);
    document.getElementById('help-close')?.addEventListener('click', () => this.closeHelp());
    document.getElementById('help-ok')?.addEventListener('click', () => this.closeHelp());
    this.helpOverlay.addEventListener('pointerdown', (e) => { if (e.target === this.helpOverlay) this.closeHelp(); });
  }

  /** Push the stored look settings into the Input instance (call after Input exists). */
  applyLookSettings(): void {
    this.onLookSettings?.(this.lookSens, this.invertY, this.pointerLock);
  }
  openHelp(): void {
    this.helpOverlay.classList.remove('hidden');
    this.pauseOverlay.classList.add('hidden');
  }
  closeHelp(): void {
    this.helpOverlay.classList.add('hidden');
  }
  isHelpOpen(): boolean {
    return !this.helpOverlay.classList.contains('hidden');
  }

  /** Start location shown on the loading screen (e.g. Prabhanshu Shukla's House). */
  setStartLocation(text: string): void {
    const el = document.getElementById('start-loc');
    if (el) el.textContent = text;
  }

  // ----------------------------- loading --------------------------------
  onPlay(cb: () => void): void {
    this.playBtn.addEventListener('click', () => {
      if (!this.playBtn.disabled) cb();
    });
  }
  setLoading(progress01: number, status: string): void {
    const p = Math.max(0, Math.min(1, progress01));
    this.loadProgress.style.width = `${Math.round(p * 100)}%`;
    this.loadStatus.textContent = status;
  }
  setReady(): void {
    this.playBtn.disabled = false;
    this.playBtn.textContent = 'PLAY';
    this.loadStatus.textContent = 'World ready — Raebareli is waiting.';
  }
  hideLoading(): void {
    this.loadingEl.classList.add('hidden');
    this.hud.classList.remove('hidden');
  }
  showTouch(show: boolean): void {
    this.touchEl.classList.toggle('hidden', !show);
  }
  get minimapElement(): HTMLElement {
    return this.minimapWrap;
  }

  // ------------------------------- HUD ----------------------------------
  setStreet(name: string, sub?: string): void {
    if (this.streetName.textContent !== name) this.streetName.textContent = name;
    if (sub && this.streetSub.textContent !== sub) this.streetSub.textContent = sub;
  }
  zoneToast(text: string): void {
    this.zoneToastEl.textContent = text;
    this.zoneToastEl.classList.add('show');
    this.zoneTimer = 3.2;
  }
  setMission(title: string, reward: string, objective: string, timeLeft: number, running: boolean): void {
    this.missionTitle.textContent = title;
    this.missionReward.textContent = reward;
    this.missionObj.textContent = objective;
    if (running) {
      const tl = Math.max(0, Math.ceil(timeLeft));
      const m = Math.floor(tl / 60), s = tl % 60;
      this.missionTimer.textContent = `${m}:${s < 10 ? '0' : ''}${s}`;
      this.missionTimer.classList.toggle('low', tl <= 15);
    } else {
      this.missionTimer.textContent = '';
    }
  }
  setCash(v: number, bump = false): void {
    this.cashShown = Math.round(v);
    this.cashEl.textContent = `₹${this.cashShown.toLocaleString('en-IN')}`;
    if (bump) {
      this.cashRow.classList.remove('bump');
      void this.cashRow.offsetWidth;
      this.cashRow.classList.add('bump');
    }
  }
  setWanted(stars: number): void {
    const kids = this.wantedStars.children;
    for (let i = 0; i < kids.length; i++) kids[i].classList.toggle('on', i < stars);
    this.wantedRow.classList.toggle('active', stars > 0);
  }
  setSpeed(kmh: number, gear: string, vehName: string, nitro01: number, boosting: boolean, inVehicle: boolean): void {
    const s = Math.round(kmh);
    const txt = String(s);
    if (this.speedEl.textContent !== txt) this.speedEl.textContent = txt;
    if (this.gearEl.textContent !== gear) this.gearEl.textContent = gear;
    if (this.vehName.textContent !== vehName) this.vehName.textContent = vehName;
    const w = `${Math.round(Math.max(0, Math.min(1, nitro01)) * 100)}%`;
    if (this.nitroBar.style.width !== w) this.nitroBar.style.width = w;
    this.nitroBar.classList.toggle('boost', boosting);
    this.gearEl.style.opacity = inVehicle ? '1' : '0.6';
  }
  setTime(name: string, icon: string): void {
    this.timeName.textContent = name;
    this.timeIcon.textContent = icon;
  }
  setPrompt(html: string | null): void {
    if (html === null) {
      if (!this.promptEl.classList.contains('hidden')) this.promptEl.classList.add('hidden');
      return;
    }
    if (this.promptEl.innerHTML !== html) this.promptEl.innerHTML = html;
    this.promptEl.classList.remove('hidden');
  }
  setCam(mode: string): void {
    this.camBadge.textContent = `CAM · ${mode.toUpperCase()}`;
  }
  toast(text: string, ms = 2800): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.remove('hidden');
    this.positionToast();
    this.toastTimer = ms / 1000;
  }
  /** Keep the toast below the top HUD cards on every screen size. */
  private positionToast(): void {
    const top = Math.max(this.hudTl.getBoundingClientRect().bottom, this.hudTr.getBoundingClientRect().bottom) + 8;
    const v = `${Math.round(top)}px`;
    if (this.toastEl.style.top !== v) this.toastEl.style.top = v;
  }
  banner(title: string, text: string, ms = 2800): void {
    this.bannerEl.innerHTML = '';
    const h = document.createElement('h3');
    h.textContent = title;
    const p = document.createElement('p');
    p.textContent = text;
    this.bannerEl.append(h, p);
    this.bannerEl.classList.remove('hidden');
    // restart the pop animation
    this.bannerEl.style.animation = 'none';
    void this.bannerEl.offsetWidth;
    this.bannerEl.style.animation = '';
    this.bannerTimer = ms / 1000;
  }
  debug(visible: boolean, text: string): void {
    this.debugEl.classList.toggle('hidden', !visible);
    if (visible && this.debugEl.textContent !== text) this.debugEl.textContent = text;
  }
  /** per-frame HUD timers */
  tick(dt: number): void {
    if (this.toastTimer > 0) {
      this.positionToast();
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.toastEl.classList.add('hidden');
    }
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.bannerEl.classList.add('hidden');
    }
    if (this.zoneTimer > 0) {
      this.zoneTimer -= dt;
      if (this.zoneTimer <= 0) this.zoneToastEl.classList.remove('show');
    }
  }

  // ------------------------------ search --------------------------------
  openSearch(entries: SearchEntry[]): void {
    this.searchEntries = entries;
    this.searchOpen = true;
    this.searchOverlay.classList.remove('hidden');
    this.searchInput.value = '';
    this.filterSearch();
    this.searchHint.textContent = `Search ${entries.length} real streets, chaurahas and landmarks. Enter teleports you and sets the A* GPS route.`;
    setTimeout(() => this.searchInput.focus(), 30);
  }
  isSearchOpen(): boolean {
    return this.searchOpen;
  }
  closeSearch(): void {
    if (!this.searchOpen) return;
    this.searchOpen = false;
    this.searchOverlay.classList.add('hidden');
    this.searchInput.blur();
    this.onSearchClose?.();
  }
  private filterSearch(): void {
    const q = this.searchInput.value.trim().toLowerCase();
    let list: SearchEntry[];
    if (!q) {
      list = this.searchEntries.slice(0, 40);
    } else {
      const starts: SearchEntry[] = [], inc: SearchEntry[] = [];
      for (const e of this.searchEntries) {
        const l = e.label.toLowerCase();
        const s = e.sub.toLowerCase();
        if (l.startsWith(q) || s.startsWith(q)) starts.push(e);
        else if (l.includes(q) || s.includes(q)) inc.push(e);
        if (starts.length > 80) break;
      }
      list = starts.concat(inc).slice(0, 60);
    }
    this.searchFiltered = list;
    this.searchSel = 0;
    this.renderSearch();
  }
  private renderSearch(): void {
    this.searchResults.innerHTML = '';
    if (this.searchFiltered.length === 0) {
      const d = document.createElement('div');
      d.className = 'sr-empty';
      d.textContent = 'No matching street or landmark in Raebareli.';
      this.searchResults.appendChild(d);
      return;
    }
    const frag = document.createDocumentFragment();
    this.searchFiltered.forEach((e, i) => {
      const b = document.createElement('button');
      b.className = `sr-item${i === this.searchSel ? ' sel' : ''}`;
      const left = document.createElement('span');
      const kind = document.createElement('span');
      kind.className = 'sr-kind';
      kind.textContent = e.kind;
      left.append(kind, document.createTextNode(e.label));
      const right = document.createElement('span');
      right.className = 'sr-sub';
      right.textContent = e.sub;
      b.append(left, right);
      b.addEventListener('click', () => {
        this.searchSel = i;
        this.pickSearch();
      });
      frag.appendChild(b);
    });
    this.searchResults.appendChild(frag);
  }
  private moveSearch(d: number): void {
    const n = this.searchFiltered.length;
    if (n === 0) return;
    this.searchSel = (this.searchSel + d + n) % n;
    this.renderSearch();
    const sel = this.searchResults.children[this.searchSel] as HTMLElement | undefined;
    sel?.scrollIntoView({ block: 'nearest' });
  }
  private pickSearch(): void {
    const e = this.searchFiltered[this.searchSel];
    if (!e) return;
    this.searchOpen = false;
    this.searchOverlay.classList.add('hidden');
    this.searchInput.blur();
    this.onSearchPick?.(e);
  }

  // ------------------------------- pause --------------------------------
  openPause(): void {
    this.pauseOverlay.classList.remove('hidden');
  }
  closePause(): void {
    this.pauseOverlay.classList.add('hidden');
  }
  isPauseOpen(): boolean {
    return !this.pauseOverlay.classList.contains('hidden');
  }
  setQualityUI(mode: string, info: string): void {
    $('quality-buttons')
      .querySelectorAll<HTMLButtonElement>('.q-btn')
      .forEach((b) => b.classList.toggle('active', b.dataset.q === mode));
    this.qualityInfo.textContent = info;
  }
  setPauseStats(text: string): void {
    this.pauseStats.textContent = text;
  }
  setMuteLabel(muted: boolean): void {
    this.btnMute.textContent = muted ? 'Unmute Audio' : 'Mute Audio';
  }
}
