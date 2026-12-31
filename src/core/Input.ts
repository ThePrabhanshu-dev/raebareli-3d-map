/**
 * Input.ts
 * Keyboard + mouse-drag + pointer-lock + gamepad + touch state with
 * edge-triggered "pressed" keys. Touch input is merged in by TouchControls
 * through the same virtual key codes and the analog axis.
 */
const GAMEPAD_DEAD = 0.18;

/** Standard-mapping gamepad buttons -> logical key codes */
const PAD_BUTTONS: Record<number, string> = {
  0: 'Space',      // A  jump / handbrake
  1: 'KeyX',       // B  punch
  2: 'KeyF',       // X  enter / exit vehicle
  3: 'KeyV',       // Y  camera
  4: 'KeyH',       // LB horn
  5: 'ShiftLeft',  // RB sprint / nitro
  8: 'KeyG',       // Back search / GPS
  9: 'Escape',     // Start pause
  12: 'ArrowUp',
  13: 'ArrowDown',
  14: 'ArrowLeft',
  15: 'ArrowRight',
};

export class Input {
  private down = new Set<string>();
  private remap: Record<string, string> = {};
  private pressed = new Set<string>();
  private released = new Set<string>();
  /** accumulated pointer drag (pixels, already scaled by lookSens / invertY) since last consumeDrag() */
  dragX = 0;
  dragY = 0;
  private dragging = false;
  private dragId = -1;
  private dragMoved = 0;
  private downT = 0;
  private downType = '';
  private downButton = 0;
  private clicked = false;
  lastPointerX = 0;
  lastPointerY = 0;
  /** true after the first user gesture (needed for audio unlock) */
  anyGesture = false;

  // ---- analog axes (touch joystick or gamepad stick): x = right, y = forward, each -1..1 ----
  private touchX = 0;
  private touchY = 0;
  private padX = 0;
  private padY = 0;
  get analogX(): number {
    return Math.abs(this.touchX) > 0.02 || Math.abs(this.touchY) > 0.02 ? this.touchX : this.padX;
  }
  get analogY(): number {
    return Math.abs(this.touchX) > 0.02 || Math.abs(this.touchY) > 0.02 ? this.touchY : this.padY;
  }
  /** true while the gamepad left stick is pushed past the dead zone */
  padStickActive = false;

  // ---- look settings ----
  lookSens = 1;
  invertY = false;
  pointerLock = false;
  private locked = false;
  private target: HTMLElement | null = null;
  private padHeld = new Set<string>();
  private padPrev: boolean[] = [];

  private translate(code: string): string {
    return this.remap[code] ?? code;
  }
  private onKeyDown = (e: KeyboardEvent) => {
    const code = this.translate(e.code);
    if (e.repeat) {
      this.anyGesture = true;
      if (PREVENT.has(code)) e.preventDefault();
      return;
    }
    this.anyGesture = true;
    if (PREVENT.has(code)) e.preventDefault();
    this.down.add(code);
    this.pressed.add(code);
  };
  private onKeyUp = (e: KeyboardEvent) => {
    const code = this.translate(e.code);
    this.down.delete(code);
    this.released.add(code);
  };
  private onBlur = () => {
    this.down.clear();
    this.dragging = false;
    this.dragId = -1;
    for (const c of [...this.padHeld]) this.release(c);
    this.padHeld.clear();
  };
  private onPointerLockChange = () => {
    this.locked = this.target !== null && document.pointerLockElement === this.target;
    if (!this.locked) {
      this.dragging = false;
      this.dragId = -1;
    }
  };
  private onPointerDown = (e: PointerEvent) => {
    this.anyGesture = true;
    // only drag on the 3D canvas (not on UI overlays)
    const el = e.target as HTMLElement | null;
    if (!this.dragging && el && el.tagName === 'CANVAS' && el.id === 'game-canvas') {
      this.dragId = e.pointerId;
      this.dragging = true;
      this.dragMoved = 0;
      this.downT = performance.now();
      this.downType = e.pointerType || 'mouse';
      this.downButton = e.button;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      if (this.pointerLock && e.pointerType === 'mouse' && !this.locked && this.target?.requestPointerLock) {
        try {
          const p = this.target.requestPointerLock() as unknown as Promise<void> | undefined;
          if (p && typeof p.catch === 'function') p.catch(() => { /* user / browser refused */ });
        } catch { /* ignore */ }
      }
    }
  };
  private onPointerMove = (e: PointerEvent) => {
    if (this.locked) {
      // pointer lock: relative motion, no button needed
      this.applyLook(e.movementX || 0, e.movementY || 0);
      return;
    }
    if (!this.dragging || e.pointerId !== this.dragId) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.dragMoved += Math.abs(dx) + Math.abs(dy);
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.applyLook(dx, dy);
  };
  private applyLook(dx: number, dy: number): void {
    this.dragX += dx * this.lookSens;
    this.dragY += dy * this.lookSens * (this.invertY ? -1 : 1);
  }
  private onPointerUp = (e: PointerEvent) => {
    if (e.pointerId !== this.dragId) return;
    // a quick left (primary) mouse click on the canvas without dragging is a punch on foot
    if (!this.locked && this.dragging && this.downType === 'mouse' && this.downButton === 0 && this.dragMoved < 6 && performance.now() - this.downT < 400) {
      this.clicked = true;
    }
    this.dragging = false;
    this.dragId = -1;
  };
  private onContext = (e: Event) => e.preventDefault();

  constructor(target: HTMLElement) {
    this.target = target;
    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    target.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    target.addEventListener('contextmenu', this.onContext);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
  }

  // ---- settings ----
  setLookSettings(sens: number, invertY: boolean): void {
    this.lookSens = Math.max(0.2, Math.min(3, sens));
    this.invertY = invertY;
  }
  setPointerLockEnabled(on: boolean): void {
    this.pointerLock = on;
    if (!on && this.locked && document.exitPointerLock) {
      try { document.exitPointerLock(); } catch { /* ignore */ }
    }
  }
  get isPointerLocked(): boolean {
    return this.locked;
  }

  /** Analog stick from the touch joystick (x = right, y = forward). */
  setAnalog(x: number, y: number): void {
    this.touchX = Math.max(-1, Math.min(1, x));
    this.touchY = Math.max(-1, Math.min(1, y));
  }

  /**
   * Poll the first connected gamepad. Call once per frame before simulation.
   * Left stick = move / steer, right stick = look, A/B/X/Y + shoulders mapped.
   */
  pollGamepad(dt: number): void {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : null;
    if (!pads) return;
    let pad: Gamepad | null = null;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (p && p.connected && p.buttons.length >= 10) { pad = p; break; }
    }
    if (!pad) {
      if (this.padStickActive) { this.padX = 0; this.padY = 0; this.padStickActive = false; }
      return;
    }
    const dz = (v: number): number => {
      const a = Math.abs(v);
      if (a < GAMEPAD_DEAD) return 0;
      return Math.sign(v) * Math.min(1, (a - GAMEPAD_DEAD) / (1 - GAMEPAD_DEAD));
    };
    const lx = dz(pad.axes[0] ?? 0), ly = dz(pad.axes[1] ?? 0);
    this.padX = lx;
    this.padY = -ly; // stick up (negative axis) = forward
    this.padStickActive = lx !== 0 || ly !== 0;

    // face buttons / shoulders / dpad
    for (const [idxStr, code] of Object.entries(PAD_BUTTONS)) {
      const idx = Number(idxStr);
      const on = !!pad.buttons[idx] && (pad.buttons[idx].pressed || pad.buttons[idx].value > 0.5);
      const prev = this.padPrev[idx] ?? false;
      this.padPrev[idx] = on;
      if (on && !prev) {
        this.padHeld.add(code);
        this.press(code);
      } else if (!on && prev) {
        this.padHeld.delete(code);
        this.release(code);
      }
    }
    // right stick look
    const rx = dz(pad.axes[2] ?? 0), ry = dz(pad.axes[3] ?? 0);
    if (rx !== 0 || ry !== 0) {
      this.applyLook(rx * 620 * dt, ry * 420 * dt);
    }
  }

  setRemap(map: Record<string, string>): void {
    this.remap = { ...map };
  }
  getRemap(): Record<string, string> {
    return { ...this.remap };
  }
  isDown(code: string): boolean {
    return this.down.has(code);
  }
  wasPressed(code: string): boolean {
    return this.pressed.has(code);
  }
  wasReleased(code: string): boolean {
    return this.released.has(code);
  }
  /** true for one frame after a quick left click on the 3D canvas */
  wasClicked(): boolean {
    return this.clicked;
  }
  /** virtual key press (touch buttons / gamepad) */
  press(code: string): void {
    if (!this.down.has(code)) this.pressed.add(code);
    this.down.add(code);
  }
  release(code: string): void {
    if (this.down.has(code)) this.released.add(code);
    this.down.delete(code);
  }
  /** true if any of the given codes is held */
  any(...codes: string[]): boolean {
    for (const c of codes) if (this.down.has(c)) return true;
    return false;
  }
  /** true if any of the given codes was pressed this frame */
  anyPressed(...codes: string[]): boolean {
    for (const c of codes) if (this.pressed.has(c)) return true;
    return false;
  }
  /** -1..1 axis from two keys */
  axis(neg: string, pos: string): number {
    return (this.down.has(pos) ? 1 : 0) - (this.down.has(neg) ? 1 : 0);
  }
  consumeDrag(): void {
    this.dragX = 0;
    this.dragY = 0;
  }
  /** call at the end of every frame */
  endFrame(): void {
    this.pressed.clear();
    this.released.clear();
    this.clicked = false;
  }
}

const PREVENT = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab', 'Slash', 'Backspace', 'F1',
]);

export { PAD_BUTTONS, GAMEPAD_DEAD };
