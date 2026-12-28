/**
 * Input.ts
 * Keyboard + mouse-drag state with edge-triggered "pressed" keys. Touch input
 * is merged in by TouchControls through the same virtual key codes.
 */
export class Input {
  private down = new Set<string>();
  private pressed = new Set<string>();
  private released = new Set<string>();
  /** accumulated pointer drag (pixels) since last consumeDrag() */
  dragX = 0;
  dragY = 0;
  private dragging = false;
  lastPointerX = 0;
  lastPointerY = 0;
  /** true after the first user gesture (needed for audio unlock) */
  anyGesture = false;

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) {
      this.anyGesture = true;
      if (PREVENT.has(e.code)) e.preventDefault();
      return;
    }
    this.anyGesture = true;
    if (PREVENT.has(e.code)) e.preventDefault();
    this.down.add(e.code);
    this.pressed.add(e.code);
  };
  private onKeyUp = (e: KeyboardEvent) => {
    this.down.delete(e.code);
    this.released.add(e.code);
  };
  private onBlur = () => {
    this.down.clear();
  };
  private onPointerDown = (e: PointerEvent) => {
    this.anyGesture = true;
    // only drag on the 3D canvas (not on UI overlays)
    const el = e.target as HTMLElement | null;
    if (el && el.tagName === 'CANVAS' && el.id === 'game-canvas') {
      this.dragging = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
    }
  };
  private onPointerMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    this.dragX += e.clientX - this.lastPointerX;
    this.dragY += e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
  };
  private onPointerUp = () => {
    this.dragging = false;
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

  isDown(code: string): boolean {
    return this.down.has(code);
  }
  wasPressed(code: string): boolean {
    return this.pressed.has(code);
  }
  wasReleased(code: string): boolean {
    return this.released.has(code);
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
  }
}

const PREVENT = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab', 'Slash', 'Backspace',
]);
