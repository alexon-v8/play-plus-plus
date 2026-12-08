export type SfxKind =
  | 'jump'
  | 'collect'
  | 'hit'
  | 'shoot'
  | 'flip'
  | 'win'
  | 'beat'
  | 'dash'
  | 'coin'
  | 'fact'
  | 'laser'
  | 'damage'
  | 'door'
  | 'unlock'
  | 'bounce'
  | 'portal';

export type MusicMood = 'rock' | 'arcade' | 'intense' | 'chill' | 'boss' | (string & {});

interface WebkitAudioWindow {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
}

interface ChordBar {
  rootHz: number;
  fifthHz: number;
  octaveHz: number;
  leadScale: number[];
}

const MOOD_PROGRESSIONS: Record<string, ChordBar[]> = {
  // E minor driving rock: Em - C - G - D
  rock: [
    { rootHz: 82.41, fifthHz: 123.47, octaveHz: 164.81, leadScale: [329.63, 392.0, 440.0, 493.88, 587.33, 659.25] },
    { rootHz: 65.41, fifthHz: 98.0, octaveHz: 130.81, leadScale: [261.63, 329.63, 392.0, 493.88, 523.25, 659.25] },
    { rootHz: 98.0, fifthHz: 146.83, octaveHz: 196.0, leadScale: [392.0, 440.0, 493.88, 587.33, 659.25, 783.99] },
    { rootHz: 73.42, fifthHz: 110.0, octaveHz: 146.83, leadScale: [293.66, 369.99, 440.0, 493.88, 587.33, 659.25] },
  ],
  // Bright arcade punk: A - F# - D - E
  arcade: [
    { rootHz: 110.0, fifthHz: 164.81, octaveHz: 220.0, leadScale: [440.0, 493.88, 554.37, 659.25, 739.99, 880.0] },
    { rootHz: 92.5, fifthHz: 138.59, octaveHz: 185.0, leadScale: [369.99, 440.0, 493.88, 554.37, 659.25, 739.99] },
    { rootHz: 73.42, fifthHz: 110.0, octaveHz: 146.83, leadScale: [293.66, 369.99, 440.0, 493.88, 587.33, 739.99] },
    { rootHz: 82.41, fifthHz: 123.47, octaveHz: 164.81, leadScale: [329.63, 415.3, 493.88, 554.37, 659.25, 830.61] },
  ],
  // Intense Phrygian / boss metal: E - F - G - F
  intense: [
    { rootHz: 82.41, fifthHz: 123.47, octaveHz: 164.81, leadScale: [329.63, 349.23, 392.0, 440.0, 493.88, 659.25] },
    { rootHz: 87.31, fifthHz: 130.81, octaveHz: 174.61, leadScale: [349.23, 392.0, 440.0, 523.25, 587.33, 698.46] },
    { rootHz: 98.0, fifthHz: 146.83, octaveHz: 196.0, leadScale: [392.0, 440.0, 466.16, 587.33, 659.25, 783.99] },
    { rootHz: 87.31, fifthHz: 130.81, octaveHz: 174.61, leadScale: [349.23, 415.3, 493.88, 523.25, 659.25, 698.46] },
  ],
  // Chill groove: D - A - B - G
  chill: [
    { rootHz: 73.42, fifthHz: 110.0, octaveHz: 146.83, leadScale: [293.66, 329.63, 392.0, 440.0, 493.88, 587.33] },
    { rootHz: 110.0, fifthHz: 164.81, octaveHz: 220.0, leadScale: [329.63, 392.0, 440.0, 493.88, 587.33, 659.25] },
    { rootHz: 123.47, fifthHz: 185.0, octaveHz: 246.94, leadScale: [369.99, 440.0, 493.88, 587.33, 659.25, 739.99] },
    { rootHz: 98.0, fifthHz: 146.83, octaveHz: 196.0, leadScale: [293.66, 392.0, 440.0, 493.88, 587.33, 783.99] },
  ],
};

function createOverdriveCurve(drive = 28): Float32Array<ArrayBuffer> {
  const samples = 1024;
  const buffer = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(buffer);
  const deg = Math.PI / 180;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    // Asymmetric warm tube-style saturation
    const shaped = ((3 + drive) * x * 20 * deg) / (Math.PI + drive * Math.abs(x));
    curve[i] = Math.max(-1, Math.min(1, shaped * (x >= 0 ? 1.0 : 0.92)));
  }
  return curve;
}

export class SoundEngine {
  private muted: boolean;
  private disposed = false;
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterCompressor: DynamicsCompressorNode | null = null;
  private sfxBus: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private overdriveCurve: Float32Array<ArrayBuffer> | null = null;

  private beatTimer: ReturnType<typeof setInterval> | null = null;
  private beatStep = 0;

  private musicTimer: ReturnType<typeof setInterval> | null = null;
  private musicBpm = 138;
  private musicMood: string = 'rock';
  private musicStep = 0;
  private nextNoteTime = 0;

  constructor(muted = false) {
    this.muted = muted;
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      try {
        const now = this.ctx.currentTime;
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.38, now, 0.015);
      } catch {
        // Ignore WebAudio state errors in restricted contexts
      }
    }
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  unlock(): AudioContext | null {
    if (this.disposed) return null;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    try {
      const g = globalThis as unknown as WebkitAudioWindow;
      const AudioCtor = g.AudioContext ?? g.webkitAudioContext;
      if (typeof AudioCtor !== 'function') {
        return null;
      }
      const ctx = new AudioCtor();

      const masterGain = ctx.createGain();
      masterGain.gain.value = this.muted ? 0 : 0.38;
      masterGain.connect(ctx.destination);

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 18;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.15;
      compressor.connect(masterGain);

      const sfxBus = ctx.createGain();
      sfxBus.gain.value = 0.9;
      sfxBus.connect(compressor);

      const musicBus = ctx.createGain();
      musicBus.gain.value = 0.44;
      musicBus.connect(compressor);

      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      this.ctx = ctx;
      this.masterGain = masterGain;
      this.masterCompressor = compressor;
      this.sfxBus = sfxBus;
      this.musicBus = musicBus;
      this.overdriveCurve = createOverdriveCurve(30);
      this.noiseBuffer = this.createNoiseBuffer(ctx);
      return ctx;
    } catch {
      return null;
    }
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 1.0);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private triggerNoiseBurst(
    ctx: AudioContext,
    dest: AudioNode,
    startTime: number,
    duration: number,
    filterType: BiquadFilterType,
    freqStart: number,
    freqEnd: number,
    q: number,
    peakGain: number
  ): void {
    if (!this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.setValueAtTime(q, startTime);
    filter.frequency.setValueAtTime(freqStart, startTime);
    if (freqEnd !== freqStart) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), startTime + duration);
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.006, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);

    src.start(startTime);
    src.stop(startTime + duration + 0.01);
  }

  playSfx(kind: SfxKind): void {
    if (this.disposed || this.muted) return;
    const ctx = this.unlock();
    const bus = this.sfxBus ?? this.masterGain;
    if (!ctx || !bus) return;

    try {
      const now = ctx.currentTime;

      switch (kind) {
        case 'jump': {
          // Punchy layered arcade jump: triangle body sweep + crisp square snap
          const body = ctx.createOscillator();
          const bodyGain = ctx.createGain();
          body.type = 'triangle';
          body.frequency.setValueAtTime(210, now);
          body.frequency.exponentialRampToValueAtTime(620, now + 0.11);
          bodyGain.gain.setValueAtTime(0.001, now);
          bodyGain.gain.linearRampToValueAtTime(0.32, now + 0.008);
          bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
          body.connect(bodyGain);
          bodyGain.connect(bus);
          body.start(now);
          body.stop(now + 0.15);

          const snap = ctx.createOscillator();
          const snapGain = ctx.createGain();
          snap.type = 'square';
          snap.frequency.setValueAtTime(340, now);
          snap.frequency.exponentialRampToValueAtTime(880, now + 0.05);
          snapGain.gain.setValueAtTime(0.1, now);
          snapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
          snap.connect(snapGain);
          snapGain.connect(bus);
          snap.start(now);
          snap.stop(now + 0.06);
          break;
        }

        case 'dash': {
          // Whoosh noise sweep + fast downward synth punch
          this.triggerNoiseBurst(ctx, bus, now, 0.16, 'bandpass', 2200, 420, 1.8, 0.28);

          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(480, now);
          osc.frequency.exponentialRampToValueAtTime(130, now + 0.13);
          gain.gain.setValueAtTime(0.18, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
          osc.connect(gain);
          gain.connect(bus);
          osc.start(now);
          osc.stop(now + 0.15);
          break;
        }

        case 'collect':
        case 'coin': {
          // Crisp dual-tone coin/pickup chime with harmonic shimmer
          const freqs = [987.77, 1318.51]; // B5 -> E6
          freqs.forEach((f, idx) => {
            const start = now + idx * 0.055;
            const osc = ctx.createOscillator();
            const overtone = ctx.createOscillator();
            const gain = ctx.createGain();

            osc.type = 'sine';
            osc.frequency.setValueAtTime(f, start);
            overtone.type = 'triangle';
            overtone.frequency.setValueAtTime(f * 2, start);

            const overGain = ctx.createGain();
            overGain.gain.value = 0.25;

            gain.gain.setValueAtTime(0.001, start);
            gain.gain.linearRampToValueAtTime(0.28, start + 0.008);
            gain.gain.exponentialRampToValueAtTime(0.001, start + 0.16);

            osc.connect(gain);
            overtone.connect(overGain);
            overGain.connect(gain);
            gain.connect(bus);

            osc.start(start);
            overtone.start(start);
            osc.stop(start + 0.17);
            overtone.stop(start + 0.17);
          });
          break;
        }

        case 'fact': {
          // Sparkly 3-note knowledge chime
          const notes = [659.25, 880.0, 1318.51]; // E5 -> A5 -> E6
          notes.forEach((f, idx) => {
            const start = now + idx * 0.05;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(f, start);
            gain.gain.setValueAtTime(0.001, start);
            gain.gain.linearRampToValueAtTime(0.24, start + 0.01);
            gain.gain.exponentialRampToValueAtTime(0.001, start + 0.18);
            osc.connect(gain);
            gain.connect(bus);
            osc.start(start);
            osc.stop(start + 0.19);
          });
          break;
        }

        case 'shoot':
        case 'laser': {
          // Punchy sci-fi laser: rapid downward saw/square sweep + transient click
          const osc = ctx.createOscillator();
          const filter = ctx.createBiquadFilter();
          const gain = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(1150, now);
          osc.frequency.exponentialRampToValueAtTime(170, now + 0.1);

          filter.type = 'lowpass';
          filter.frequency.setValueAtTime(3600, now);
          filter.frequency.exponentialRampToValueAtTime(700, now + 0.1);

          gain.gain.setValueAtTime(0.001, now);
          gain.gain.linearRampToValueAtTime(0.24, now + 0.005);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

          osc.connect(filter);
          filter.connect(gain);
          gain.connect(bus);
          osc.start(now);
          osc.stop(now + 0.12);

          this.triggerNoiseBurst(ctx, bus, now, 0.035, 'highpass', 1800, 1800, 1.0, 0.14);
          break;
        }

        case 'hit':
        case 'damage': {
          // Heavy impact: sub thump + gritty sawtooth drop + noise crunch
          const sub = ctx.createOscillator();
          const subGain = ctx.createGain();
          sub.type = 'sine';
          sub.frequency.setValueAtTime(155, now);
          sub.frequency.exponentialRampToValueAtTime(38, now + 0.16);
          subGain.gain.setValueAtTime(0.38, now);
          subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
          sub.connect(subGain);
          subGain.connect(bus);
          sub.start(now);
          sub.stop(now + 0.19);

          const grit = ctx.createOscillator();
          const gritGain = ctx.createGain();
          grit.type = 'sawtooth';
          grit.frequency.setValueAtTime(210, now);
          grit.frequency.exponentialRampToValueAtTime(52, now + 0.15);
          gritGain.gain.setValueAtTime(0.2, now);
          gritGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
          grit.connect(gritGain);
          gritGain.connect(bus);
          grit.start(now);
          grit.stop(now + 0.17);

          this.triggerNoiseBurst(ctx, bus, now, 0.12, 'lowpass', 1600, 260, 1.2, 0.28);
          break;
        }

        case 'door':
        case 'unlock': {
          // Mechanical click + rising harmonic unlock chord
          this.triggerNoiseBurst(ctx, bus, now, 0.03, 'bandpass', 1400, 900, 2.5, 0.2);
          const chord = [392.0, 493.88, 587.33, 783.99]; // G4 B4 D5 G5
          chord.forEach((freq, idx) => {
            const start = now + 0.02 + idx * 0.045;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(freq, start);
            gain.gain.setValueAtTime(0.001, start);
            gain.gain.linearRampToValueAtTime(0.22, start + 0.01);
            gain.gain.exponentialRampToValueAtTime(0.001, start + 0.24);
            osc.connect(gain);
            gain.connect(bus);
            osc.start(start);
            osc.stop(start + 0.25);
          });
          break;
        }

        case 'bounce': {
          // Elastic boing sweep
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(175, now);
          osc.frequency.exponentialRampToValueAtTime(620, now + 0.08);
          osc.frequency.exponentialRampToValueAtTime(360, now + 0.14);
          osc.frequency.exponentialRampToValueAtTime(690, now + 0.21);
          gain.gain.setValueAtTime(0.001, now);
          gain.gain.linearRampToValueAtTime(0.32, now + 0.01);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.23);
          osc.connect(gain);
          gain.connect(bus);
          osc.start(now);
          osc.stop(now + 0.24);
          break;
        }

        case 'flip': {
          // Crisp gravity / lane flip chirp
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(310, now);
          osc.frequency.exponentialRampToValueAtTime(740, now + 0.06);
          osc.frequency.exponentialRampToValueAtTime(460, now + 0.13);
          gain.gain.setValueAtTime(0.26, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
          osc.connect(gain);
          gain.connect(bus);
          osc.start(now);
          osc.stop(now + 0.15);
          break;
        }

        case 'portal': {
          // Sci-fi warp: dual detuned oscillators through sweeping bandpass + shimmer
          [1, 1.015].forEach((detuneRatio) => {
            const osc = ctx.createOscillator();
            const filter = ctx.createBiquadFilter();
            const gain = ctx.createGain();

            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(220 * detuneRatio, now);
            osc.frequency.exponentialRampToValueAtTime(880 * detuneRatio, now + 0.28);

            filter.type = 'bandpass';
            filter.Q.value = 3.5;
            filter.frequency.setValueAtTime(380, now);
            filter.frequency.exponentialRampToValueAtTime(2400, now + 0.28);

            gain.gain.setValueAtTime(0.001, now);
            gain.gain.linearRampToValueAtTime(0.18, now + 0.04);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);

            osc.connect(filter);
            filter.connect(gain);
            gain.connect(bus);
            osc.start(now);
            osc.stop(now + 0.34);
          });
          break;
        }

        case 'win': {
          // Triumphant layered fanfare arpeggio
          const notes = [523.25, 659.25, 783.99, 1046.5];
          notes.forEach((freq, idx) => {
            const start = now + idx * 0.075;
            const lead = ctx.createOscillator();
            const sub = ctx.createOscillator();
            const gain = ctx.createGain();

            lead.type = 'triangle';
            lead.frequency.setValueAtTime(freq, start);
            sub.type = 'sine';
            sub.frequency.setValueAtTime(freq * 0.5, start);

            const subGain = ctx.createGain();
            subGain.gain.value = 0.45;

            const isFinal = idx === notes.length - 1;
            const dur = isFinal ? 0.38 : 0.16;

            gain.gain.setValueAtTime(0.001, start);
            gain.gain.linearRampToValueAtTime(0.28, start + 0.015);
            gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

            lead.connect(gain);
            sub.connect(subGain);
            subGain.connect(gain);
            gain.connect(bus);

            lead.start(start);
            sub.start(start);
            lead.stop(start + dur + 0.02);
            sub.stop(start + dur + 0.02);
          });
          break;
        }

        case 'beat': {
          const isDownbeat = this.beatStep % 4 === 0;
          if (isDownbeat) {
            this.scheduleKick(ctx, bus, now, 0.3);
          } else {
            this.scheduleHiHat(ctx, bus, now, false, 0.12);
          }
          break;
        }
      }
    } catch {
      // Ignore WebAudio scheduling errors
    }
  }

  // --- Band Instrumental Sequencer ---

  startMusic(bpm = 138, mood: MusicMood = 'rock'): void {
    this.stopMusic();
    if (this.disposed) return;

    this.musicBpm = Math.max(70, Math.min(210, Number.isFinite(bpm) ? bpm : 138));
    this.musicMood = typeof mood === 'string' && mood in MOOD_PROGRESSIONS ? mood : 'rock';
    this.musicStep = 0;

    const ctx = this.unlock();
    if (ctx) {
      this.nextNoteTime = ctx.currentTime + 0.03;
    }

    const scheduleAheadSec = 0.12;
    const tick = () => {
      if (this.disposed) return;
      const activeCtx = this.ctx;
      const bus = this.musicBus;
      if (!activeCtx || !bus) return;

      if (activeCtx.state === 'suspended') {
        activeCtx.resume().catch(() => {});
      }

      if (this.nextNoteTime < activeCtx.currentTime - 0.1) {
        this.nextNoteTime = activeCtx.currentTime + 0.02;
      }

      const sixteenthSec = 60 / this.musicBpm / 4;
      while (this.nextNoteTime < activeCtx.currentTime + scheduleAheadSec) {
        if (!this.muted) {
          this.scheduleBandStep(activeCtx, bus, this.musicStep, this.nextNoteTime, sixteenthSec);
        }
        this.nextNoteTime += sixteenthSec;
        this.musicStep = (this.musicStep + 1) % 64; // 4-bar 16th-note loop
      }
    };

    tick();
    this.musicTimer = setInterval(tick, 25);
  }

  stopMusic(): void {
    if (this.musicTimer !== null) {
      clearInterval(this.musicTimer);
      this.musicTimer = null;
    }
  }

  private scheduleBandStep(
    ctx: AudioContext,
    bus: AudioNode,
    step: number,
    time: number,
    sixteenthSec: number
  ): void {
    const barIndex = Math.floor(step / 16) % 4;
    const stepInBar = step % 16;
    const progression = MOOD_PROGRESSIONS[this.musicMood] ?? MOOD_PROGRESSIONS['rock'];
    const chord = progression?.[barIndex];
    if (!chord) return;

    // 1. Full Rock Drum Kit (16th-note grid)
    // Kick on 0, 6, 8, 10 (driving rock groove) + pickup on bar 3 step 14
    if (stepInBar === 0 || stepInBar === 6 || stepInBar === 8 || stepInBar === 10 || (barIndex === 3 && stepInBar === 14)) {
      this.scheduleKick(ctx, bus, time, 0.55);
    }
    // Snare on backbeats 4 and 12 + ghost/fill on bar 3 step 15
    if (stepInBar === 4 || stepInBar === 12 || (barIndex === 3 && stepInBar === 15)) {
      this.scheduleSnare(ctx, bus, time, stepInBar === 15 ? 0.3 : 0.45);
    }
    // Crisp eighth-note hi-hats (with open accent on step 14 of even bars)
    if (stepInBar % 2 === 0) {
      const isOpen = stepInBar === 14 && barIndex % 2 === 1;
      this.scheduleHiHat(ctx, bus, time, isOpen, stepInBar % 4 === 0 ? 0.16 : 0.1);
    }

    // 2. Driving Bass Guitar (triangle + sub-octave) locked to chord root
    // Eighth-note pulse with 16th-note push on step 14
    if (stepInBar % 2 === 0 || stepInBar === 15) {
      const isAccent = stepInBar === 0 || stepInBar === 8;
      const bassFreq = stepInBar === 14 ? chord.fifthHz : chord.rootHz;
      const bassDur = sixteenthSec * (isAccent ? 1.85 : 1.4);
      this.scheduleBass(ctx, bus, time, bassFreq, bassDur, isAccent ? 0.42 : 0.3);
    }

    // 3. Electric Guitar Rhythm: Power-chord riffs & palm-muted eighth-note chugs
    if (stepInBar === 0 || stepInBar === 6 || stepInBar === 12) {
      // Open power chord hit (root + fifth + octave) through overdrive + cab filter
      this.scheduleGuitarPowerChord(ctx, bus, time, chord, sixteenthSec * 2.4, false, 0.24);
    } else if (stepInBar % 2 === 0) {
      // Tight palm-muted eighth-note chug
      this.scheduleGuitarPowerChord(ctx, bus, time, chord, sixteenthSec * 0.95, true, 0.16);
    }

    // 4. Electric Guitar Melodic Pentatonic Lead Accents
    const leadPattern: Record<number, number> = {
      2: 0,
      5: 2,
      8: 4,
      10: 3,
      13: 5,
    };
    const scaleIdx = leadPattern[stepInBar];
    if (scaleIdx !== undefined && (barIndex % 2 === 1 || stepInBar >= 8)) {
      const leadFreq = chord.leadScale[scaleIdx % chord.leadScale.length];
      if (leadFreq !== undefined) {
        this.scheduleGuitarLead(ctx, bus, time, leadFreq, sixteenthSec * 1.9, 0.14);
      }
    }
  }

  private scheduleKick(ctx: AudioContext, bus: AudioNode, time: number, level: number): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(140, time);
    osc.frequency.exponentialRampToValueAtTime(42, time + 0.11);

    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(level, time + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.14);

    osc.connect(gain);
    gain.connect(bus);
    osc.start(time);
    osc.stop(time + 0.15);
  }

  private scheduleSnare(ctx: AudioContext, bus: AudioNode, time: number, level: number): void {
    // Noise crack
    this.triggerNoiseBurst(ctx, bus, time, 0.13, 'bandpass', 1800, 1100, 0.9, level);

    // Drum body tone
    const body = ctx.createOscillator();
    const bodyGain = ctx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime(195, time);
    body.frequency.exponentialRampToValueAtTime(110, time + 0.07);
    bodyGain.gain.setValueAtTime(level * 0.65, time);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, time + 0.085);
    body.connect(bodyGain);
    bodyGain.connect(bus);
    body.start(time);
    body.stop(time + 0.095);
  }

  private scheduleHiHat(ctx: AudioContext, bus: AudioNode, time: number, open: boolean, level: number): void {
    const dur = open ? 0.16 : 0.045;
    this.triggerNoiseBurst(ctx, bus, time, dur, 'highpass', 7200, 7200, 1.0, level);
  }

  private scheduleBass(
    ctx: AudioContext,
    bus: AudioNode,
    time: number,
    freq: number,
    duration: number,
    level: number
  ): void {
    const main = ctx.createOscillator();
    const sub = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    main.type = 'triangle';
    main.frequency.setValueAtTime(freq, time);
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq * 0.5, time);

    const subGain = ctx.createGain();
    subGain.gain.value = 0.65;

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(750, time);
    filter.frequency.exponentialRampToValueAtTime(340, time + duration);

    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(level, time + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, time + duration);

    main.connect(filter);
    sub.connect(subGain);
    subGain.connect(filter);
    filter.connect(gain);
    gain.connect(bus);

    main.start(time);
    sub.start(time);
    main.stop(time + duration + 0.015);
    sub.stop(time + duration + 0.015);
  }

  private scheduleGuitarPowerChord(
    ctx: AudioContext,
    bus: AudioNode,
    time: number,
    chord: ChordBar,
    duration: number,
    palmMute: boolean,
    level: number
  ): void {
    const shaper = ctx.createWaveShaper();
    shaper.curve = this.overdriveCurve;
    shaper.oversample = '2x';

    const cabFilter = ctx.createBiquadFilter();
    cabFilter.type = 'lowpass';
    cabFilter.Q.value = palmMute ? 2.2 : 1.0;
    cabFilter.frequency.setValueAtTime(palmMute ? 1150 : 2900, time);
    if (palmMute) {
      cabFilter.frequency.exponentialRampToValueAtTime(480, time + duration);
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(level, time + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, time + duration);

    shaper.connect(cabFilter);
    cabFilter.connect(gain);
    gain.connect(bus);

    // Power chord voices: root (sawtooth), fifth (square), octave (sawtooth, open hits only)
    const voices: Array<{ freq: number; type: OscillatorType; gain: number }> = [
      { freq: chord.rootHz * 2, type: 'sawtooth', gain: 0.5 },
      { freq: chord.fifthHz * 2, type: 'square', gain: 0.38 },
    ];
    if (!palmMute) {
      voices.push({ freq: chord.octaveHz * 2, type: 'sawtooth', gain: 0.3 });
    }

    for (const v of voices) {
      const osc = ctx.createOscillator();
      const vGain = ctx.createGain();
      osc.type = v.type;
      osc.frequency.setValueAtTime(v.freq, time);
      vGain.gain.value = v.gain;
      osc.connect(vGain);
      vGain.connect(shaper);
      osc.start(time);
      osc.stop(time + duration + 0.015);
    }
  }

  private scheduleGuitarLead(
    ctx: AudioContext,
    bus: AudioNode,
    time: number,
    freq: number,
    duration: number,
    level: number
  ): void {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const shaper = ctx.createWaveShaper();
    const cab = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc1.type = 'sawtooth';
    osc1.frequency.setValueAtTime(freq, time);
    osc2.type = 'square';
    osc2.frequency.setValueAtTime(freq * 1.004, time); // slight chorus detune

    const osc2Gain = ctx.createGain();
    osc2Gain.gain.value = 0.45;

    shaper.curve = this.overdriveCurve;
    shaper.oversample = '2x';

    cab.type = 'lowpass';
    cab.frequency.setValueAtTime(3400, time);
    cab.Q.value = 1.4;

    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(level, time + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.001, time + duration);

    osc1.connect(shaper);
    osc2.connect(osc2Gain);
    osc2Gain.connect(shaper);
    shaper.connect(cab);
    cab.connect(gain);
    gain.connect(bus);

    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + duration + 0.015);
    osc2.stop(time + duration + 0.015);
  }

  // --- Backwards-compatible Beat / Music API ---

  startBeat(bpm = 120, onBeat?: (step: number, isDownbeat: boolean) => void): void {
    this.stopBeat();
    if (this.disposed) return;

    const clampedBpm = Math.max(60, Math.min(200, Number.isFinite(bpm) ? bpm : 120));
    const intervalMs = Math.round(60000 / clampedBpm);
    this.beatStep = 0;

    // Auto-start the band instrumental with the beat
    this.startMusic(clampedBpm, this.musicMood);

    const tick = () => {
      if (this.disposed) return;
      const step = this.beatStep;
      const isDownbeat = step % 4 === 0;
      if (onBeat) {
        onBeat(step, isDownbeat);
      }
      this.beatStep++;
    };

    tick();
    this.beatTimer = setInterval(tick, intervalMs);
  }

  stopBeat(): void {
    if (this.beatTimer !== null) {
      clearInterval(this.beatTimer);
      this.beatTimer = null;
    }
    this.stopMusic();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopBeat();
    this.stopMusic();

    for (const node of [this.sfxBus, this.musicBus, this.masterCompressor, this.masterGain]) {
      if (node) {
        try {
          node.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      }
    }
    this.sfxBus = null;
    this.musicBus = null;
    this.masterCompressor = null;
    this.masterGain = null;
    this.noiseBuffer = null;
    this.overdriveCurve = null;

    if (this.ctx) {
      try {
        this.ctx.close().catch(() => {});
      } catch {
        // Ignore close errors
      }
      this.ctx = null;
    }
  }
}
