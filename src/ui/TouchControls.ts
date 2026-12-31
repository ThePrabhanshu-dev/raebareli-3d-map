/**
 * TouchControls.ts
 * Responsive on-screen controls for phones/tablets: a virtual joystick that
 * feeds the same WASD virtual keys as the keyboard, plus action buttons
 * (F enter/exit, Space jump/handbrake, Shift nitro/sprint, V camera, G GPS).
 */
import type { Input } from '../core/Input';

export class TouchControls {
  readonly isTouchDevice: boolean;
  private stick: HTMLElement;
  private knob: HTMLElement;
  private input: Input;
  private activeId = -1;
  private centerX = 0;
  private centerY = 0;
  private held = new Set<string>();
  private driveMode: boolean | null = null;
  private btnF: HTMLButtonElement | null = null;
  private btnSpace: HTMLButtonElement | null = null;

  constructor(input: Input) {
    this.input = input;
    this.isTouchDevice =
      typeof matchMedia === 'function' && (matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window);
    this.stick = document.getElementById('touch-stick') as HTMLElement;
    this.knob = document.getElementById('touch-knob') as HTMLElement;
    const radius = 44;
    const setFromEvent = (e: PointerEvent): void => {
      let dx = e.clientX - this.centerX;
      let dy = e.clientY - this.centerY;
      const l = Math.hypot(dx, dy);
      if (l > radius) { dx = (dx / l) * radius; dy = (dy / l) * radius; }
      this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
      const nx = dx / radius, ny = dy / radius;
      // analog axis for smooth walking / driving
      this.input.setAnalog(nx, -ny);
      // digital keys for the same direction (thresholded, with the correct signs)
      this.setKey('KeyD', nx > 0.32);
      this.setKey('KeyA', nx < -0.32);
      this.setKey('KeyS', ny > 0.32);
      this.setKey('KeyW', ny < -0.32);
    };
    const reset = (): void => {
      this.activeId = -1;
      this.knob.style.transform = 'translate(0px, 0px)';
      this.input.setAnalog(0, 0);
      for (const k of [...this.held]) this.setKey(k, false);
    };
    this.stick.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const r = this.stick.getBoundingClientRect();
      this.centerX = r.left + r.width / 2;
      this.centerY = r.top + r.height / 2;
      this.activeId = e.pointerId;
      try { this.stick.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      setFromEvent(e);
    });
    this.stick.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.activeId) return;
      e.preventDefault();
      setFromEvent(e);
    });
    const up = (e: PointerEvent): void => {
      if (e.pointerId === this.activeId) reset();
    };
    this.stick.addEventListener('pointerup', up);
    this.stick.addEventListener('pointercancel', up);
    this.stick.addEventListener('lostpointercapture', up);

    // action buttons
    document.querySelectorAll<HTMLButtonElement>('#touch-buttons .tbtn').forEach((btn) => {
      const code = btn.dataset.key ?? '';
      if (!code) return;
      if (code === 'KeyF') this.btnF = btn;
      if (code === 'Space') this.btnSpace = btn;
      const down = (e: PointerEvent): void => {
        e.preventDefault();
        this.input.press(code);
        btn.style.background = 'rgba(255, 210, 63, 0.9)';
        btn.style.color = '#111';
      };
      const upEv = (e: PointerEvent): void => {
        e.preventDefault();
        this.input.release(code);
        btn.style.background = '';
        btn.style.color = '';
      };
      btn.addEventListener('pointerdown', down);
      btn.addEventListener('pointerup', upEv);
      btn.addEventListener('pointercancel', upEv);
      btn.addEventListener('pointerleave', upEv);
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
    });
  }

  private setKey(code: string, on: boolean): void {
    if (on) {
      if (!this.held.has(code)) {
        this.held.add(code);
        this.input.press(code);
      }
    } else if (this.held.has(code)) {
      this.held.delete(code);
      this.input.release(code);
    }
  }

  /** Relabel action buttons for driving (F = enter/exit, Space = handbrake drift). */
  setMode(driving: boolean): void {
    if (this.driveMode === driving) return;
    this.driveMode = driving;
    if (this.btnF) this.btnF.textContent = driving ? 'EXIT' : 'ENTER';
    if (this.btnSpace) this.btnSpace.textContent = driving ? 'DRIFT' : 'JUMP';
  }

  reset(): void {
    for (const k of [...this.held]) this.setKey(k, false);
  }
}
