/**
 * AudioSys.ts
 * Every sound in the game is synthesized live with the Web Audio API: engine
 * hum, horn, police siren, skid noise, nitro whoosh, jump blip, cash register,
 * crashes, UI clicks. No audio files are downloaded.
 */
export type SfxName =
  | 'jump' | 'land' | 'cash' | 'click' | 'crash' | 'nitro' | 'pickup' | 'enter' | 'exit'
  | 'mission' | 'wanted' | 'busted' | 'ramp' | 'teleport' | 'pothole';

export class AudioSys {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineOsc2: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private skidGain: GainNode | null = null;
  private hornGain: GainNode | null = null;
  private hornOn = false;
  private sirenGain: GainNode | null = null;
  private sirenOn = false;
  muted = false;

  /** Must be called from a user gesture (the PLAY button). */
  unlock(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.55;
    this.master.connect(ctx.destination);

    // 2 second white-noise buffer shared by skid + crash sounds
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;

    // --- Engine: two detuned oscillators through a low-pass ---
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 320;
    filter.Q.value = 1.2;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 48;
    const osc2 = ctx.createOscillator();
    osc2.type = 'square';
    osc2.frequency.value = 24;
    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    osc.start();
    osc2.start();
    this.engineOsc = osc;
    this.engineOsc2 = osc2;
    this.engineGain = gain;
    this.engineFilter = filter;

    // --- Skid noise loop ---
    const skidSrc = ctx.createBufferSource();
    skidSrc.buffer = buf;
    skidSrc.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1900;
    bp.Q.value = 0.9;
    const sg = ctx.createGain();
    sg.gain.value = 0;
    skidSrc.connect(bp);
    bp.connect(sg);
    sg.connect(this.master);
    skidSrc.start();
    this.skidGain = sg;

    // --- Horn: two square waves a fifth apart ---
    const hg = ctx.createGain();
    hg.gain.value = 0;
    const h1 = ctx.createOscillator();
    h1.type = 'square';
    h1.frequency.value = 415;
    const h2 = ctx.createOscillator();
    h2.type = 'sawtooth';
    h2.frequency.value = 494;
    const hf = ctx.createBiquadFilter();
    hf.type = 'lowpass';
    hf.frequency.value = 2400;
    h1.connect(hf);
    h2.connect(hf);
    hf.connect(hg);
    hg.connect(this.master);
    h1.start();
    h2.start();
    this.hornGain = hg;

    // --- Police siren: wailing oscillator with LFO ---
    const sirenGain = ctx.createGain();
    sirenGain.gain.value = 0;
    const so = ctx.createOscillator();
    so.type = 'triangle';
    so.frequency.value = 780;
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 1.6;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 260;
    lfo.connect(lfoGain);
    lfoGain.connect(so.frequency);
    so.connect(sirenGain);
    sirenGain.connect(this.master);
    so.start();
    lfo.start();
    this.sirenGain = sirenGain;
  }

  get ready(): boolean {
    return this.ctx !== null;
  }

  /** Engine + skid update, called every frame. rpm01 0..1, load 0..1. */
  setEngine(active: boolean, rpm01: number, load: number, skid: number, nitro: boolean): void {
    const ctx = this.ctx;
    if (!ctx || !this.engineOsc || !this.engineGain || !this.engineFilter || !this.engineOsc2) return;
    const t = ctx.currentTime;
    const rpm = Math.max(0, Math.min(1.25, rpm01));
    const base = 42 + rpm * 150;
    this.engineOsc.frequency.setTargetAtTime(base, t, 0.05);
    this.engineOsc2.frequency.setTargetAtTime(base * 0.5, t, 0.05);
    this.engineFilter.frequency.setTargetAtTime(260 + rpm * 1500 + (nitro ? 600 : 0), t, 0.08);
    this.engineGain.gain.setTargetAtTime(active ? 0.055 + load * 0.07 : 0, t, 0.09);
    if (this.skidGain) this.skidGain.gain.setTargetAtTime(active ? Math.min(0.22, skid * 0.22) : 0, t, 0.05);
  }

  setHorn(on: boolean, siren = false): void {
    const ctx = this.ctx;
    if (!ctx || !this.hornGain || !this.sirenGain) return;
    const t = ctx.currentTime;
    this.hornGain.gain.setTargetAtTime(on && !siren ? 0.16 : 0, t, 0.02);
    this.sirenGain.gain.setTargetAtTime(on && siren ? 0.13 : 0, t, 0.03);
    this.hornOn = on && !siren;
    this.sirenOn = on && siren;
  }
  get isHornOn(): boolean {
    return this.hornOn || this.sirenOn;
  }

  private tone(freq: number, start: number, dur: number, type: OscillatorType, gain: number, freqEnd?: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const t = ctx.currentTime + start;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (freqEnd !== undefined) o.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private noise(start: number, dur: number, gain: number, filterFreq: number, type: BiquadFilterType = 'bandpass'): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.noiseBuf) return;
    const t = ctx.currentTime + start;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = filterFreq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  play(name: SfxName): void {
    if (!this.ctx) return;
    switch (name) {
      case 'jump':
        this.tone(240, 0, 0.16, 'square', 0.08, 520);
        break;
      case 'land':
        this.noise(0, 0.09, 0.12, 220, 'lowpass');
        break;
      case 'cash':
        this.tone(880, 0, 0.09, 'triangle', 0.14);
        this.tone(1175, 0.08, 0.1, 'triangle', 0.14);
        this.tone(1568, 0.16, 0.22, 'triangle', 0.14);
        break;
      case 'click':
        this.tone(660, 0, 0.05, 'square', 0.05);
        break;
      case 'crash':
        this.noise(0, 0.32, 0.4, 420, 'lowpass');
        this.tone(90, 0, 0.22, 'sawtooth', 0.16, 40);
        break;
      case 'nitro':
        this.noise(0, 0.6, 0.2, 2600, 'highpass');
        this.tone(180, 0, 0.5, 'sawtooth', 0.08, 900);
        break;
      case 'pickup':
        this.tone(523, 0, 0.1, 'triangle', 0.13);
        this.tone(784, 0.09, 0.16, 'triangle', 0.13);
        break;
      case 'enter':
        this.tone(330, 0, 0.07, 'square', 0.07, 440);
        break;
      case 'exit':
        this.tone(440, 0, 0.07, 'square', 0.07, 300);
        break;
      case 'mission':
        this.tone(523, 0, 0.13, 'triangle', 0.16);
        this.tone(659, 0.12, 0.13, 'triangle', 0.16);
        this.tone(784, 0.24, 0.13, 'triangle', 0.16);
        this.tone(1047, 0.36, 0.34, 'triangle', 0.18);
        break;
      case 'wanted':
        this.tone(220, 0, 0.2, 'sawtooth', 0.12, 440);
        this.tone(440, 0.18, 0.25, 'sawtooth', 0.12, 220);
        break;
      case 'busted':
        this.tone(400, 0, 0.25, 'square', 0.14, 120);
        this.tone(120, 0.28, 0.4, 'sawtooth', 0.14, 60);
        break;
      case 'ramp':
        this.tone(300, 0, 0.3, 'sawtooth', 0.1, 880);
        break;
      case 'teleport':
        this.tone(1200, 0, 0.12, 'sine', 0.12, 300);
        this.tone(300, 0.1, 0.18, 'sine', 0.12, 1400);
        break;
      case 'pothole':
        // suspension thump: low sine drop + short low-passed noise knock
        this.noise(0, 0.11, 0.3, 170, 'lowpass');
        this.tone(78, 0, 0.13, 'sine', 0.2, 38);
        break;
    }
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.55, this.ctx.currentTime, 0.05);
  }
}
