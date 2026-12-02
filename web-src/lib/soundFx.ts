const SFX_STORAGE_KEY = 'tmpa-sfx';
const BGM_STORAGE_KEY = 'tmpa-bgm';
const BGM_TARGET_VOL = 0.34;

type AudioCtxCtor = typeof AudioContext;
type SfxKey = 'hover' | 'scroll' | 'dock' | 'click' | 'confirm' | 'reject';

export interface AudioTelemetry {
  live: boolean;
  energy: number;
  bass: number;
  mid: number;
  treble: number;
  beatPulse: number;
  swell: number;
  bands: [number, number, number, number, number];
}

const SFX_FILES: Record<SfxKey, string> = {
  hover: './audio/hover.mp3',
  scroll: './audio/scroll.mp3',
  dock: './audio/dock.mp3',
  click: './audio/click.mp3',
  confirm: './audio/confirm.mp3',
  reject: './audio/reject.mp3',
};

function readStoredFlag(key: string): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

function writeStoredFlag(key: string, val: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, val ? '1' : '0');
  } catch {
    // Ignore storage errors in restricted browsing contexts.
  }
}

function getAudioContextCtor(): AudioCtxCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioCtxCtor; webkitAudioContext?: AudioCtxCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

class ProceduralSoundFx {
  private enabled = readStoredFlag(SFX_STORAGE_KEY);
  private bgmEnabled = readStoredFlag(BGM_STORAGE_KEY);
  private ctx: AudioContext | null = null;
  private unlocked = false;

  private buffers = new Map<SfxKey, AudioBuffer>();
  private loadingStarted = false;

  private bgmAudio: HTMLAudioElement | null = null;
  private bgmFadeRaf: number | null = null;
  private bgmSource: MediaElementAudioSourceNode | null = null;
  private bgmAnalyser: AnalyserNode | null = null;
  private bgmGain: GainNode | null = null;
  private freqBuf: Uint8Array<ArrayBuffer> | null = null;
  private avgBass = 0.15;
  private beatPulse = 0;
  private swell = 0.25;
  private lastBeatAt = 0;

  private lastHoverAt = 0;
  private lastScrollAt = 0;
  private lastDockAt = 0;
  private lastClickAt = 0;

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(next: boolean): boolean {
    this.enabled = next;
    writeStoredFlag(SFX_STORAGE_KEY, next);
    return this.enabled;
  }

  public toggle(): boolean {
    return this.setEnabled(!this.enabled);
  }

  public isBgmEnabled(): boolean {
    return this.bgmEnabled;
  }

  public setBgmEnabled(next: boolean): boolean {
    this.bgmEnabled = next;
    writeStoredFlag(BGM_STORAGE_KEY, next);
    if (next) {
      this.unlocked = true;
      this.startBgmIfNeeded();
    } else {
      this.fadeAudioTo(0, 320, true);
    }
    return this.bgmEnabled;
  }

  public toggleBgm(): boolean {
    return this.setBgmEnabled(!this.bgmEnabled);
  }

  public unlock(): void {
    this.unlocked = true;
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    if (ctx && !this.loadingStarted) {
      this.preloadSamples(ctx);
    }
    if (this.bgmEnabled) {
      this.startBgmIfNeeded();
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const Ctor = getAudioContextCtor();
    if (!Ctor) return null;
    try {
      this.ctx = new Ctor();
      return this.ctx;
    } catch {
      return null;
    }
  }

  private preloadSamples(ctx: AudioContext): void {
    if (this.loadingStarted || typeof fetch !== 'function') return;
    this.loadingStarted = true;
    for (const [key, url] of Object.entries(SFX_FILES) as Array<[SfxKey, string]>) {
      void fetch(url)
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .then((buf) => (buf ? ctx.decodeAudioData(buf) : null))
        .then((decoded) => {
          if (decoded) this.buffers.set(key, decoded);
        })
        .catch(() => {
          // Silently keep procedural fallback if offline or blocked.
        });
    }
  }

  private ensureBgmElement(): HTMLAudioElement | null {
    if (this.bgmAudio) return this.bgmAudio;
    if (typeof Audio === 'undefined') return null;
    try {
      const audio = new Audio('./audio/bgm-ambient.mp3');
      audio.loop = true;
      audio.preload = 'auto';
      audio.volume = 0;
      this.bgmAudio = audio;
      return audio;
    } catch {
      return null;
    }
  }

  private attachBgmAnalyser(audio: HTMLAudioElement): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    if (this.bgmSource) return;
    try {
      const source = ctx.createMediaElementSource(audio);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, ctx.currentTime);
      audio.volume = 1;
      source.connect(analyser);
      analyser.connect(gain);
      gain.connect(ctx.destination);
      this.bgmSource = source;
      this.bgmAnalyser = analyser;
      this.bgmGain = gain;
      this.freqBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    } catch {
      // Fallback safely to native HTMLAudioElement volume if WebAudio media graph fails.
    }
  }

  private startBgmIfNeeded(): void {
    if (!this.bgmEnabled || !this.unlocked) return;
    const audio = this.ensureBgmElement();
    if (!audio) return;
    this.attachBgmAnalyser(audio);
    if (!audio.paused) {
      this.fadeAudioTo(BGM_TARGET_VOL, 600, false);
      return;
    }
    try {
      if (this.bgmGain && this.ctx) {
        this.bgmGain.gain.setValueAtTime(0, this.ctx.currentTime);
        audio.volume = 1;
      } else {
        audio.volume = 0;
      }
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (this.bgmEnabled) {
              this.fadeAudioTo(BGM_TARGET_VOL, 900, false);
            } else {
              audio.pause();
            }
          })
          .catch(() => {
            // Autoplay blocked cleanly until next user gesture.
          });
      }
    } catch {
      // Ignore audio element playback errors in restricted browsers.
    }
  }

  private fadeAudioTo(targetVol: number, durationMs: number, pauseOnZero: boolean): void {
    const audio = this.bgmAudio;
    if (!audio) return;
    if (this.bgmFadeRaf !== null) {
      cancelAnimationFrame(this.bgmFadeRaf);
      this.bgmFadeRaf = null;
    }
    const startVol = this.bgmGain ? this.bgmGain.gain.value : audio.volume;
    const startAt = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - startAt) / Math.max(16, durationMs));
      const eased = 1 - Math.pow(1 - t, 2);
      const nextVol = Math.max(0, Math.min(1, startVol + (targetVol - startVol) * eased));
      if (this.bgmGain && this.ctx) {
        this.bgmGain.gain.setValueAtTime(nextVol, this.ctx.currentTime);
        audio.volume = 1;
      } else {
        audio.volume = nextVol;
      }
      if (t < 1) {
        this.bgmFadeRaf = requestAnimationFrame(step);
      } else {
        this.bgmFadeRaf = null;
        if (pauseOnZero && targetVol <= 0.001) {
          audio.pause();
        }
      }
    };
    this.bgmFadeRaf = requestAnimationFrame(step);
  }

  public sampleAudioTelemetry(simTimeSec: number, dtSec: number): AudioTelemetry {
    const dt = Math.max(0.001, Math.min(0.1, dtSec || 0.016));
    if (
      this.bgmEnabled &&
      this.bgmAudio &&
      !this.bgmAudio.paused &&
      this.bgmAnalyser &&
      this.freqBuf &&
      this.ctx?.state === 'running'
    ) {
      this.bgmAnalyser.getByteFrequencyData(this.freqBuf);
      const buf = this.freqBuf;
      const avgRange = (from: number, to: number): number => {
        const hi = Math.min(buf.length - 1, to);
        const lo = Math.max(0, from);
        if (hi < lo) return 0;
        let sum = 0;
        for (let i = lo; i <= hi; i += 1) sum += buf[i];
        return sum / ((hi - lo + 1) * 255);
      };

      const bass = Math.min(1, avgRange(1, 7) * 1.45);
      const mid = Math.min(1, avgRange(8, 30) * 1.55);
      const treble = Math.min(1, avgRange(31, 72) * 1.75);
      const energy = Math.min(1, bass * 0.5 + mid * 0.35 + treble * 0.15);
      const bands: [number, number, number, number, number] = [
        Math.min(1, avgRange(1, 4) * 1.5),
        Math.min(1, avgRange(5, 10) * 1.55),
        Math.min(1, avgRange(11, 20) * 1.6),
        Math.min(1, avgRange(21, 36) * 1.7),
        Math.min(1, avgRange(37, 64) * 1.85),
      ];

      this.avgBass += (bass - this.avgBass) * Math.min(1, dt * 2.2);
      const nowMs = performance.now();
      if (bass > this.avgBass * 1.16 + 0.045 && nowMs - this.lastBeatAt > 240) {
        this.beatPulse = Math.min(1, Math.max(this.beatPulse, 0.72 + (bass - this.avgBass) * 1.8));
        this.lastBeatAt = nowMs;
      } else {
        this.beatPulse *= Math.exp(-dt * 4.5);
      }
      this.swell += (energy - this.swell) * Math.min(1, dt * 1.35);

      return {
        live: true,
        energy,
        bass,
        mid,
        treble,
        beatPulse: this.beatPulse,
        swell: this.swell,
        bands,
      };
    }

    const phase = (simTimeSec * (112 / 60)) % 1;
    const synthBeat = Math.exp(-phase * 6.5) * 0.55;
    const synthSwell = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(simTimeSec * 0.48));
    const synthBass = Math.min(1, 0.22 + synthSwell * 0.42 + synthBeat * 0.38);
    const synthMid = Math.min(1, 0.2 + synthSwell * 0.38 + 0.14 * Math.sin(simTimeSec * 1.9));
    const synthTreble = Math.min(1, 0.16 + synthSwell * 0.3 + 0.15 * Math.cos(simTimeSec * 2.7));
    const synthEnergy = Math.min(1, synthBass * 0.5 + synthMid * 0.35 + synthTreble * 0.15);
    return {
      live: false,
      energy: synthEnergy,
      bass: synthBass,
      mid: synthMid,
      treble: synthTreble,
      beatPulse: synthBeat,
      swell: synthSwell,
      bands: [synthBass, synthMid, synthEnergy, synthMid * 0.9, synthTreble],
    };
  }

  private readyContext(): AudioContext | null {
    if (!this.enabled || !this.unlocked) return null;
    const ctx = this.ensureContext();
    if (!ctx) return null;
    if (!this.loadingStarted) {
      this.preloadSamples(ctx);
    }
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    if (ctx.state !== 'running') return null;
    return ctx;
  }

  private playSample(ctx: AudioContext, key: SfxKey, gainVal: number, rate = 1): boolean {
    const buf = this.buffers.get(key);
    if (!buf) return false;
    try {
      const src = ctx.createBufferSource();
      const gain = ctx.createGain();
      src.buffer = buf;
      src.playbackRate.setValueAtTime(Math.max(0.5, Math.min(2.0, rate)), ctx.currentTime);
      gain.gain.setValueAtTime(gainVal, ctx.currentTime);
      src.connect(gain);
      gain.connect(ctx.destination);
      src.start(ctx.currentTime);
      return true;
    } catch {
      return false;
    }
  }

  public playHover(pitchScale = 1): void {
    const nowMs = performance.now();
    if (nowMs - this.lastHoverAt < 45) return;
    const ctx = this.readyContext();
    if (!ctx) return;
    this.lastHoverAt = nowMs;

    const jitterRate = (0.97 + Math.random() * 0.06) * pitchScale;
    if (this.playSample(ctx, 'hover', 0.24, jitterRate)) return;

    try {
      const t0 = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1320 * pitchScale, t0);
      osc.frequency.exponentialRampToValueAtTime(1680 * pitchScale, t0 + 0.026);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.032, t0 + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.028);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.03);
    } catch {
      // Ignore transient Web Audio scheduling errors.
    }
  }

  public playScrollTick(intensity = 0.5): void {
    const nowMs = performance.now();
    if (nowMs - this.lastScrollAt < 55) return;
    const ctx = this.readyContext();
    if (!ctx) return;
    this.lastScrollAt = nowMs;

    const clamped = Math.max(0, Math.min(1, intensity));
    if (this.playSample(ctx, 'scroll', 0.1 + clamped * 0.06, 0.9 + clamped * 0.35)) return;

    try {
      const t0 = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(760 + clamped * 280, t0);
      osc.frequency.exponentialRampToValueAtTime(420, t0 + 0.015);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.022, t0 + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.016);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.018);
    } catch {
      // Ignore transient Web Audio scheduling errors.
    }
  }

  public playDock(): void {
    const nowMs = performance.now();
    if (nowMs - this.lastDockAt < 160) return;
    const ctx = this.readyContext();
    if (!ctx) return;
    this.lastDockAt = nowMs;

    if (this.playSample(ctx, 'dock', 0.18, 0.96 + Math.random() * 0.08)) return;

    try {
      const t0 = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(340, t0);
      osc.frequency.exponentialRampToValueAtTime(740, t0 + 0.065);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.028, t0 + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.072);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.075);
    } catch {
      // Ignore transient Web Audio scheduling errors.
    }
  }

  public playClick(): void {
    const nowMs = performance.now();
    if (nowMs - this.lastClickAt < 35) return;
    this.unlock();
    const ctx = this.readyContext();
    if (!ctx) return;
    this.lastClickAt = nowMs;

    if (this.playSample(ctx, 'click', 0.26, 1.0)) return;

    try {
      const t0 = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(880, t0);
      osc.frequency.exponentialRampToValueAtTime(520, t0 + 0.02);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.052, t0 + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.022);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.024);
    } catch {
      // Ignore transient Web Audio scheduling errors.
    }
  }

  public playConfirm(kind: 'pass' | 'reject'): void {
    this.unlock();
    const ctx = this.readyContext();
    if (!ctx) return;

    if (this.playSample(ctx, kind === 'pass' ? 'confirm' : 'reject', 0.24, 1.0)) return;

    try {
      const t0 = ctx.currentTime;
      const freqs = kind === 'pass' ? [660, 990] : [420, 310];
      freqs.forEach((freq, idx) => {
        const start = t0 + idx * 0.055;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(0.045, start + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.075);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.08);
      });
    } catch {
      // Ignore transient Web Audio scheduling errors.
    }
  }
}

export const soundFx = new ProceduralSoundFx();
