/**
 * Self-contained procedural Web Audio API synthesizer.
 * Zero external files. Routed through DynamicsCompressorNode with strict
 * active voice limiting & max 3 concurrent thud voices so ragdoll falls never drumroll.
 */
const MAX_ACTIVE_VOICES = 28;
const MAX_THUD_VOICES = 3;

export class ProceduralAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private convolver: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private activeVoices = 0;
  private activeThuds = 0;

  public unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      this.initContext();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.9, this.ctx.currentTime, 0.01);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private ensureReady(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    if (!this.ctx) {
      this.initContext();
    }
    if (!this.ctx || !this.compressor) return null;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    if (this.activeVoices >= MAX_ACTIVE_VOICES) return null;
    return this.ctx;
  }

  private trackVoice(node: AudioScheduledSourceNode, isThud = false): void {
    this.activeVoices += 1;
    if (isThud) this.activeThuds += 1;
    node.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      if (isThud) this.activeThuds = Math.max(0, this.activeThuds - 1);
    };
  }

  private initContext(): void {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      const ctx = new AudioCtx();
      const sr = ctx.sampleRate;

    const nLen = sr;
    const nBuf = ctx.createBuffer(1, nLen, sr);
    const nd = nBuf.getChannelData(0);
    for (let i = 0; i < nLen; i++) {
      nd[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = nBuf;

    // Algorithmic stereo room reverb IR (1.25s)
    const rLen = Math.floor(sr * 1.25);
    const ir = ctx.createBuffer(2, rLen, sr);
    const taps = [0.015, 0.027, 0.043, 0.068, 0.097, 0.145, 0.21];
    for (let ch = 0; ch < 2; ch++) {
      const out = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < rLen; i++) {
        const t = i / sr;
        const env = Math.exp(-t * 5.0) * (1 - Math.exp(-t * 110));
        const raw = (Math.random() * 2 - 1) * env;
        const alpha = Math.max(0.08, 0.56 - t * 0.36);
        lp += (raw - lp) * alpha;
        out[i] = lp * 0.65;
      }
      for (let k = 0; k < taps.length; k++) {
        const idx = Math.floor((taps[k] + (ch === 1 ? 0.0021 : 0)) * sr);
        if (idx >= 0 && idx < rLen - 4) {
          out[idx] += ((k + ch) % 2 === 0 ? 1 : -1) * (0.45 / (k * 0.5 + 1));
        }
      }
    }

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -11;
    comp.knee.value = 14;
    comp.ratio.value = 10;
    comp.attack.value = 0.002;
    comp.release.value = 0.09;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.9;

    const conv = ctx.createConvolver();
    conv.buffer = ir;

    const revSend = ctx.createGain();
    revSend.gain.value = 0.4;

    const revLp = ctx.createBiquadFilter();
    revLp.type = 'lowpass';
    revLp.frequency.value = 2300;

    comp.connect(master);
    master.connect(ctx.destination);
    revSend.connect(conv);
    conv.connect(revLp);
    revLp.connect(comp);

      this.ctx = ctx;
      this.compressor = comp;
      this.masterGain = master;
      this.convolver = conv;
      this.reverbSend = revSend;
    } catch {
      this.ctx = null;
      this.compressor = null;
      this.masterGain = null;
      this.convolver = null;
      this.reverbSend = null;
    }
  }

  private randPitch(): number {
    return 0.97 + Math.random() * 0.06;
  }

  public playGunshot(): void {
    const ctx = this.ensureReady();
    if (!ctx || !this.noiseBuffer || !this.compressor || !this.reverbSend) return;

    const now = ctx.currentTime;
    const p = this.randPitch();

    // 1. High-passed supersonic noise crack
    const crack = ctx.createBufferSource();
    crack.buffer = this.noiseBuffer;
    crack.playbackRate.value = p;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1850 * p;
    const crackGain = ctx.createGain();
    crackGain.gain.setValueAtTime(0.001, now);
    crackGain.gain.linearRampToValueAtTime(0.95, now + 0.001);
    crackGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.065);
    crack.connect(hp).connect(crackGain);
    crackGain.connect(this.compressor);
    crackGain.connect(this.reverbSend);
    this.trackVoice(crack);
    crack.start(now, Math.random() * 0.4, 0.075);

    // 2. Low-end pitch-swept triangle punch
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(165 * p, now);
    osc.frequency.exponentialRampToValueAtTime(38 * p, now + 0.11);
    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(0.001, now);
    oscGain.gain.linearRampToValueAtTime(0.88, now + 0.0025);
    oscGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.135);
    osc.connect(oscGain);
    oscGain.connect(this.compressor);
    oscGain.connect(this.reverbSend);
    this.trackVoice(osc);
    osc.start(now);
    osc.stop(now + 0.145);

    // 3. Offset mechanical bolt cycle clicks
    this.playMetallicClick(ctx, now + 0.038, 0.24, 1780 * p, 0.032);
    this.playMetallicClick(ctx, now + 0.088, 0.28, 1080 * p, 0.042);

    // 4. Short mid-bark feeding room reverb tail
    const bark = ctx.createBufferSource();
    bark.buffer = this.noiseBuffer;
    bark.playbackRate.value = p;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(980 * p, now);
    bp.frequency.exponentialRampToValueAtTime(310, now + 0.11);
    bp.Q.value = 0.7;
    const barkGain = ctx.createGain();
    barkGain.gain.setValueAtTime(0.001, now);
    barkGain.gain.linearRampToValueAtTime(0.55, now + 0.002);
    barkGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.125);
    bark.connect(bp).connect(barkGain);
    barkGain.connect(this.reverbSend);
    this.trackVoice(bark);
    bark.start(now, Math.random() * 0.4, 0.14);
  }

  private playMetallicClick(
    ctx: AudioContext,
    startTime: number,
    volume: number,
    freq: number,
    decay: number,
  ): void {
    if (!this.noiseBuffer || !this.compressor) return;
    if (this.activeVoices >= MAX_ACTIVE_VOICES) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq;
    bp.Q.value = 6.5;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(volume, startTime + 0.0015);
    g.gain.exponentialRampToValueAtTime(0.0001, startTime + decay);
    src.connect(bp).connect(g).connect(this.compressor);
    this.trackVoice(src);
    src.start(startTime, Math.random() * 0.35, decay + 0.01);
  }

  /** Velocity-scaled limb floor thud (strictly capped to max 3 concurrent thud voices!) */
  public playLimbFloorThud(impactSpeed: number): void {
    const ctx = this.ensureReady();
    if (!ctx || !this.noiseBuffer || !this.compressor) return;
    if (this.activeThuds >= MAX_THUD_VOICES) return;
    const now = ctx.currentTime;
    const norm = Math.min(1, Math.max(0.1, (impactSpeed - 1.25) / 5.5));
    const p = this.randPitch();

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = 0.62 * p;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = (155 + norm * 120) * p;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.22 + norm * 0.34, now + 0.009);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.16 + norm * 0.11);
    src.connect(lp).connect(g).connect(this.compressor);
    this.trackVoice(src, true);
    src.start(now, Math.random() * 0.2, 0.28);
  }

  /** Muted bone-knock for head-to-floor physics contact (shares max 3 thud cap!) */
  public playHeadFloorKnock(impactSpeed: number): void {
    const ctx = this.ensureReady();
    if (!ctx || !this.noiseBuffer || !this.compressor) return;
    if (this.activeThuds >= MAX_THUD_VOICES) return;
    const now = ctx.currentTime;
    const norm = Math.min(1, Math.max(0.12, (impactSpeed - 1.25) / 5.0));
    const p = this.randPitch();

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 260 * p;
    bp.Q.value = 2.4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.2 + norm * 0.26, now + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.068);
    src.connect(bp).connect(g).connect(this.compressor);
    this.trackVoice(src, true);
    src.start(now, Math.random() * 0.2, 0.08);
  }

  /** Realistic damped brass-on-matte-concrete clink (randomized pitch, decay & filter bandwidth) */
  public playCasingBounce(impactSpeed: number): void {
    const ctx = this.ensureReady();
    if (!ctx || !this.compressor || !this.noiseBuffer) return;
    const now = ctx.currentTime;
    const norm = Math.min(1, Math.max(0.1, (impactSpeed - 0.55) / 3.8));
    const baseFreq = (2550 + Math.random() * 980) * this.randPitch();
    const decay = 0.016 + Math.random() * 0.018 + norm * 0.014;

    // Bandpassed matte metallic clink (no pure bell ring!)
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = baseFreq;
    bp.Q.value = 3.2 + Math.random() * 2.2;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.0001, now);
    ng.gain.linearRampToValueAtTime(0.075 + norm * 0.11, now + 0.001);
    ng.gain.exponentialRampToValueAtTime(0.0001, now + decay);
    src.connect(bp).connect(ng).connect(this.compressor);
    this.trackVoice(src);
    src.start(now, Math.random() * 0.4, decay + 0.01);

    // Very short muted brass undertone
    if (this.activeVoices < MAX_ACTIVE_VOICES) {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(baseFreq * 1.18, now);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.016 + norm * 0.028, now + 0.001);
      g.gain.exponentialRampToValueAtTime(0.0001, now + decay * 0.85);
      osc.connect(g).connect(this.compressor);
      this.trackVoice(osc);
      osc.start(now);
      osc.stop(now + decay + 0.01);
    }
  }

  /**
   * Tight, dry low-mid filtered noise burst + subtle punch transient
   * (no rubbery/bubbly bloop!). Distinct dry crisp snap on headshot.
   */
  public playFleshHit(isHeadshot: boolean): void {
    const ctx = this.ensureReady();
    if (!ctx || !this.noiseBuffer || !this.compressor) return;
    const now = ctx.currentTime + 0.012;
    const p = this.randPitch();

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = p;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = isHeadshot ? 780 * p : 390 * p;
    bp.Q.value = isHeadshot ? 1.15 : 0.9;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(isHeadshot ? 0.52 : 0.40, now + 0.0015);
    g.gain.exponentialRampToValueAtTime(0.0001, now + (isHeadshot ? 0.055 : 0.048));
    src.connect(bp).connect(g).connect(this.compressor);
    this.trackVoice(src);
    src.start(now, Math.random() * 0.25, 0.068);

    // Subtle dry punch transient (no pitch-bend pop!)
    const punch = ctx.createBufferSource();
    punch.buffer = this.noiseBuffer;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = isHeadshot ? 320 * p : 190 * p;
    const pg = ctx.createGain();
    pg.gain.setValueAtTime(0.0001, now);
    pg.gain.linearRampToValueAtTime(0.32, now + 0.001);
    pg.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);
    punch.connect(lp).connect(pg).connect(this.compressor);
    this.trackVoice(punch);
    punch.start(now, Math.random() * 0.25, 0.042);

    if (isHeadshot) {
      this.playMetallicClick(ctx, now, 0.26, 1380 * p, 0.024);
    }
  }

  public playFloorBulletHit(ricochet: boolean): void {
    const ctx = this.ensureReady();
    if (!ctx || !this.noiseBuffer || !this.compressor) return;
    const now = ctx.currentTime + 0.012;
    const p = this.randPitch();

    this.playMetallicClick(ctx, now, 0.28, 2250 * p, 0.042);

    if (ricochet && this.activeVoices < MAX_ACTIVE_VOICES) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(1650 * p, now);
      osc.frequency.exponentialRampToValueAtTime(620 * p, now + 0.16);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1150 * p;
      bp.Q.value = 4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.09, now + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
      osc.connect(bp).connect(g).connect(this.compressor);
      this.trackVoice(osc);
      osc.start(now);
      osc.stop(now + 0.2);
    }
  }

  public playDryFire(): void {
    const ctx = this.ensureReady();
    if (!ctx) return;
    this.playMetallicClick(ctx, ctx.currentTime, 0.34, 2150 * this.randPitch(), 0.028);
  }

  public playFootstep(sprint: boolean): void {
    const ctx = this.ensureReady();
    if (!ctx || !this.noiseBuffer || !this.compressor) return;
    const now = ctx.currentTime;
    const p = this.randPitch();

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = (sprint ? 0.92 : 0.72) * p;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = (sprint ? 310 : 210) * p;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(sprint ? 0.22 : 0.13, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
    src.connect(lp).connect(g).connect(this.compressor);
    this.trackVoice(src);
    src.start(now, Math.random() * 0.2, 0.1);
  }

  public playReloadStage(stage: 'magOut' | 'magIn' | 'boltSlap'): void {
    const ctx = this.ensureReady();
    if (!ctx) return;
    const now = ctx.currentTime;
    const p = this.randPitch();
    if (stage === 'magOut') {
      this.playMetallicClick(ctx, now, 0.24, 960 * p, 0.045);
    } else if (stage === 'magIn') {
      this.playMetallicClick(ctx, now, 0.32, 740 * p, 0.055);
    } else {
      this.playMetallicClick(ctx, now, 0.38, 1520 * p, 0.06);
    }
  }

  public dispose(): void {
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      try {
        if (ctx.state !== 'closed') {
          void ctx.close().catch(() => {});
        }
      } catch {
        // Ignore teardown errors from already-closed or restricted AudioContext
      }
    }
    this.compressor = null;
    this.masterGain = null;
    this.convolver = null;
    this.reverbSend = null;
    this.noiseBuffer = null;
    this.activeVoices = 0;
    this.activeThuds = 0;
  }
}
