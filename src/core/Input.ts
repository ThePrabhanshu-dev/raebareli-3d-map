/**
 * Input.ts
 * Keyboard + mouse-drag state with edge-triggered "pressed" keys. Touch input
 * is merged in by TouchControls through the same virtual key codes.
 */
export class Input {
  private down = new Set<string>();
  private remap: Record<string, string> = {};
  private pressed = new Set<string>();
  private released = new Set<string>();
  /** accumulated pointer drag (pixels) since last consumeDrag() */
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
    }
  };
  private onPointerMove = (e: PointerEvent) => {
    if (!this.dragging || e.pointerId !== this.dragId) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.dragX += dx;
    this.dragY += dy;
    this.dragMoved += Math.abs(dx) + Math.abs(dy);
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
  };
  private onPointerUp = (e: PointerEvent) => {
    if (e.pointerId !== this.dragId) return;
    // a quick left (primary) mouse click on the canvas without dragging is a punch on foot
    if (this.dragging && this.downType === 'mouse' && this.downButton === 0 && this.dragMoved < 6 && performance.now() - this.downT < 400) {
      this.clicked = true;
    }
    this.dragging = false;
    this.dragId = -1;
  };
  private onContext = (e: Event) => e.preventDefault();

  constructor(target: HTMLElement) {
    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    target.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    target.addEventListener('contextmenu', this.onContext);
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
  /** virtual key press (touch buttons) */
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
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab', 'Slash', 'Backspace',
]);
