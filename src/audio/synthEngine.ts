import { DEFAULT_LIVE_FX, INSTRUMENT_BY_ID, isSampled } from './instruments';
import { createSampledVoice, SampleBank } from './sampler';
import { SAMPLE_LIBRARY } from './sampleManifest';
import {
  InstrumentId,
  LiveFxParams,
  SampledInstrumentId,
  VoiceOptions,
} from './types';

interface ActiveVoice {
  id: string;
  instrument: InstrumentId;
  baseFreq: number;
  expressionY: number;
  vibrato01: number;
  bed: boolean;
  voiceOut: AudioNode;
  setPitch: (freq: number, glideSec?: number) => void;
  setExpression: (y: number) => void;
  setVibrato: (vib01: number) => void;
  /** starts the release; returns seconds until silent */
  release: () => number;
  /** fast fade, used for voice stealing */
  kill: () => void;
}

const MAX_RINGING = 28;
// Gain staging measured in headless Chrome (3 loud fingers): recordings and
// synths both land around -15 dBFS RMS with these trims.
const SAMPLE_GAIN = 1.7;
const SYNTH_GAIN = 0.6;
export const toneToHz = (tone: number) => 400 * Math.pow(2, (tone / 100) * 5.5);
const freqToMidi = (f: number) => 69 + 12 * Math.log2(f / 440);

export class SynthEngine {
  private ctx: AudioContext | null = null;
  private voiceBus: GainNode | null = null;
  private bedBus: GainNode | null = null;

  // Master DSP FX Chain
  private masterFilter: BiquadFilterNode | null = null;

  private fuzzDry: GainNode | null = null;
  private fuzzWet: GainNode | null = null;
  private fuzzPreGain: GainNode | null = null;
  private fuzzShaper: WaveShaperNode | null = null;
  private fuzzTone: BiquadFilterNode | null = null;
  private postFuzzSum: GainNode | null = null;

  private chorusDry: GainNode | null = null;
  private chorusWet: GainNode | null = null;
  private chorusDelay: DelayNode | null = null;
  private chorusLfo: OscillatorNode | null = null;
  private chorusLfoGain: GainNode | null = null;
  private postChorusSum: GainNode | null = null;

  private echoDry: GainNode | null = null;
  private echoWet: GainNode | null = null;
  private echoDelay: DelayNode | null = null;
  private echoFeedback: GainNode | null = null;
  private echoDamp: BiquadFilterNode | null = null;
  private postEchoSum: GainNode | null = null;

  private reverbDry: GainNode | null = null;
  private reverbWet: GainNode | null = null;
  private reverbConvolver: ConvolverNode | null = null;
  private postReverbSum: GainNode | null = null;

  private masterGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;

  private fx: LiveFxParams = { ...DEFAULT_LIVE_FX };
  private masterVolume = 0.85;
  private bedLevel = 0.6;
  private muted = false;
  private lastFuzzDrive = -1;

  private voices = new Map<string, ActiveVoice>();
  private ringing: { voice: ActiveVoice; until: number }[] = [];
  private timeDomainBuffer: Float32Array<ArrayBuffer> = new Float32Array(
    new ArrayBuffer(2048 * 4)
  );
  private freqBuffer: Uint8Array<ArrayBuffer> = new Uint8Array(
    new ArrayBuffer(1024)
  );

  public readonly samples = new SampleBank(
    SAMPLE_LIBRARY,
    typeof document !== 'undefined' ? document.baseURI : 'http://localhost/'
  );

  /** Creates the context (possibly suspended) so samples can be decoded early. */
  public getContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      // iOS: play even when the ring/silent switch is on (Safari 16.4+).
      const nav = navigator as unknown as { audioSession?: { type: string } };
      if (nav.audioSession) {
        try {
          nav.audioSession.type = 'playback';
        } catch {
          /* unsupported */
        }
      }
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      this.buildGraph(this.ctx);
      this.applyLiveFx(this.fx);
    }
    return this.ctx;
  }

  /** Call from a user gesture: creates and resumes the context. */
  public ensureContext(): AudioContext {
    const ctx = this.getContext();
    if (ctx.state !== 'running') {
      void ctx.resume().catch(() => undefined);
    }
    return ctx;
  }

  public isRunning(): boolean {
    return this.ctx?.state === 'running';
  }

  /** Notifies when the context starts, or is suspended/interrupted (e.g. a phone call on iOS). */
  public onStateChange(fn: (running: boolean) => void): () => void {
    const ctx = this.getContext();
    const handler = () => fn(ctx.state === 'running');
    ctx.addEventListener('statechange', handler);
    return () => ctx.removeEventListener('statechange', handler);
  }

  /** Resume from a click/tap handler; resolves true when audio is running. */
  public async unlock(): Promise<boolean> {
    const ctx = this.getContext();
    try {
      await ctx.resume();
    } catch {
      /* refused */
    }
    return ctx.state === 'running';
  }

  public preload(id: InstrumentId): Promise<unknown> {
    if (!isSampled(id)) return Promise.resolve();
    return this.samples.load(this.getContext(), id as SampledInstrumentId);
  }

  private buildGraph(ctx: AudioContext): void {
    this.voiceBus = ctx.createGain();
    this.voiceBus.gain.value = 0.8;

    // 1. Tone (gentle master low-pass, "Barwa" knob)
    this.masterFilter = ctx.createBiquadFilter();
    this.masterFilter.type = 'lowpass';
    this.masterFilter.frequency.value = toneToHz(this.fx.tone);
    this.masterFilter.Q.value = 0.5;

    // 2. Fuzz / WaveShaper
    this.fuzzDry = ctx.createGain();
    this.fuzzWet = ctx.createGain();
    this.fuzzPreGain = ctx.createGain();
    this.fuzzShaper = ctx.createWaveShaper();
    this.fuzzShaper.oversample = '4x';
    this.fuzzTone = ctx.createBiquadFilter();
    this.fuzzTone.type = 'lowpass';
    this.fuzzTone.frequency.value = 3400;
    this.postFuzzSum = ctx.createGain();

    this.voiceBus.connect(this.masterFilter);
    this.masterFilter.connect(this.fuzzDry);
    this.masterFilter.connect(this.fuzzPreGain);
    this.fuzzPreGain.connect(this.fuzzShaper);
    this.fuzzShaper.connect(this.fuzzTone);
    this.fuzzTone.connect(this.fuzzWet);
    this.fuzzDry.connect(this.postFuzzSum);
    this.fuzzWet.connect(this.postFuzzSum);

    // Ambient bed: skips tone + fuzz, goes through chorus, echo and reverb.
    this.bedBus = ctx.createGain();
    this.bedBus.gain.value = this.bedLevel;
    this.bedBus.connect(this.postFuzzSum);

    // 3. Chorus
    this.chorusDry = ctx.createGain();
    this.chorusWet = ctx.createGain();
    this.chorusDelay = ctx.createDelay(0.1);
    this.chorusDelay.delayTime.value = 0.016;
    this.chorusLfo = ctx.createOscillator();
    this.chorusLfo.type = 'sine';
    this.chorusLfo.frequency.value = 0.9;
    this.chorusLfoGain = ctx.createGain();
    this.chorusLfoGain.gain.value = 0.0045;
    this.chorusLfo.connect(this.chorusLfoGain);
    this.chorusLfoGain.connect(this.chorusDelay.delayTime);
    this.chorusLfo.start();
    this.postChorusSum = ctx.createGain();

    this.postFuzzSum.connect(this.chorusDry);
    this.postFuzzSum.connect(this.chorusDelay);
    this.chorusDelay.connect(this.chorusWet);
    this.chorusDry.connect(this.postChorusSum);
    this.chorusWet.connect(this.postChorusSum);

    // 4. Tape Echo
    this.echoDry = ctx.createGain();
    this.echoWet = ctx.createGain();
    this.echoDelay = ctx.createDelay(1.5);
    this.echoDelay.delayTime.value = 0.36;
    this.echoFeedback = ctx.createGain();
    this.echoFeedback.gain.value = 0.42;
    this.echoDamp = ctx.createBiquadFilter();
    this.echoDamp.type = 'lowpass';
    this.echoDamp.frequency.value = 2800;
    this.postEchoSum = ctx.createGain();

    this.postChorusSum.connect(this.echoDry);
    this.postChorusSum.connect(this.echoDelay);
    this.echoDelay.connect(this.echoDamp);
    this.echoDamp.connect(this.echoFeedback);
    this.echoFeedback.connect(this.echoDelay);
    this.echoDamp.connect(this.echoWet);
    this.echoDry.connect(this.postEchoSum);
    this.echoWet.connect(this.postEchoSum);

    // 5. Hall reverb
    this.reverbDry = ctx.createGain();
    this.reverbWet = ctx.createGain();
    this.reverbConvolver = ctx.createConvolver();
    this.reverbConvolver.buffer = this.makeImpulseResponse(ctx, 3.6, 3.0);
    this.postReverbSum = ctx.createGain();

    this.postEchoSum.connect(this.reverbDry);
    this.postEchoSum.connect(this.reverbConvolver);
    this.reverbConvolver.connect(this.reverbWet);
    this.reverbDry.connect(this.postReverbSum);
    this.reverbWet.connect(this.postReverbSum);

    // 6. Master Gain + Safety Limiter + Real-time Analyser
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;

    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -5;
    this.limiter.knee.value = 6;
    this.limiter.ratio.value = 12;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.2;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.8;

    this.postReverbSum.connect(this.masterGain);
    this.masterGain.connect(this.limiter);
    this.limiter.connect(this.analyser);
    this.analyser.connect(ctx.destination);
  }

  private makeFuzzCurve(drive: number): Float32Array<ArrayBuffer> {
    const samples = 4096;
    const curve = new Float32Array(new ArrayBuffer(samples * 4));
    const amount = 1 + (drive / 100) * 32;
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      const biased = x + 0.06 * x * x;
      curve[i] = Math.tanh(biased * amount) / Math.tanh(amount);
    }
    return curve;
  }


  /**
   * Hall impulse response: pre-delay, a few early reflections, then
   * decorrelated noise whose decay is RT60-based and whose spectrum darkens
   * over time (air absorbs high frequencies faster).
   */
  private makeImpulseResponse(ctx: AudioContext, lengthSec: number, rt60: number): AudioBuffer {
    const sr = ctx.sampleRate;
    const length = Math.max(1, Math.floor(sr * lengthSec));
    const impulse = ctx.createBuffer(2, length, sr);
    const preDelay = Math.floor(0.018 * sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = preDelay; i < length; i++) {
        const t = (i - preDelay) / sr;
        const env = Math.exp((-6.91 * t) / rt60);
        const darkening = 0.12 + 0.8 * Math.min(1, t / (rt60 * 0.8));
        lp = lp * darkening + (Math.random() * 2 - 1) * (1 - darkening);
        const fadeIn = Math.min(1, t / 0.04);
        d[i] = lp * env * fadeIn * 2.2;
      }
      for (let k = 0; k < 7; k++) {
        const at = preDelay + Math.floor((0.007 + Math.random() * 0.07) * sr);
        if (at < length) d[at] += (Math.random() < 0.5 ? -1 : 1) * 0.5 * Math.exp(-k * 0.35);
      }
    }
    return impulse;
  }

  public applyLiveFx(next: LiveFxParams): void {
    this.fx = next;
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const tc = 0.02;

    if (this.masterFilter) {
      this.masterFilter.frequency.setTargetAtTime(toneToHz(next.tone), now, tc);
    }

    if (this.fuzzDry && this.fuzzWet && this.fuzzPreGain && this.fuzzShaper) {
      const active = next.fuzzDrive > 2;
      if (active && Math.abs(next.fuzzDrive - this.lastFuzzDrive) >= 1) {
        this.fuzzShaper.curve = this.makeFuzzCurve(next.fuzzDrive);
        this.lastFuzzDrive = next.fuzzDrive;
      }
      this.fuzzPreGain.gain.setTargetAtTime(1 + (next.fuzzDrive / 100) * 3.8, now, tc);
      const wet = active ? Math.min(0.88, 0.25 + (next.fuzzDrive / 100) * 0.65) : 0;
      const dry = active ? 1 - wet * 0.65 : 1;
      this.fuzzDry.gain.setTargetAtTime(dry, now, tc);
      this.fuzzWet.gain.setTargetAtTime(wet * 0.6, now, tc);
    }

    if (this.chorusDry && this.chorusWet && this.chorusLfoGain) {
      const wet = next.chorusMix / 100;
      this.chorusLfoGain.gain.setTargetAtTime(0.002 + wet * 0.0065, now, tc);
      this.chorusDry.gain.setTargetAtTime(1 - wet * 0.28, now, tc);
      this.chorusWet.gain.setTargetAtTime(wet * 0.85, now, tc);
    }

    if (this.echoDry && this.echoWet && this.echoFeedback) {
      const wet = next.echoMix / 100;
      this.echoFeedback.gain.setTargetAtTime(0.18 + wet * 0.44, now, tc);
      this.echoDry.gain.setTargetAtTime(1, now, tc);
      this.echoWet.gain.setTargetAtTime(wet * 0.75, now, tc);
    }

    if (this.reverbDry && this.reverbWet) {
      const wet = next.reverbMix / 100;
      this.reverbDry.gain.setTargetAtTime(1 - wet * 0.3, now, tc);
      this.reverbWet.gain.setTargetAtTime(wet * 1.1, now, tc);
    }

    for (const v of this.voices.values()) {
      v.setVibrato(v.vibrato01);
    }
  }

  public setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (this.ctx && this.masterGain && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.02);
    }
  }

  public setBedLevel(level: number): void {
    this.bedLevel = Math.max(0, Math.min(1.5, level));
    if (this.ctx && this.bedBus) {
      this.bedBus.gain.setTargetAtTime(this.bedLevel, this.ctx.currentTime, 0.3);
    }
  }

  public setMuted(mute: boolean): void {
    this.muted = mute;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(mute ? 0 : this.masterVolume, this.ctx.currentTime, 0.02);
    }
  }

  public triggerVoice(
    id: string,
    instrument: InstrumentId,
    freq: number,
    expressionY: number,
    vibrato01 = 0,
    opts: VoiceOptions = {}
  ): void {
    const ctx = this.getContext();
    const bus = opts.bed ? this.bedBus : this.voiceBus;
    if (!bus) return;

    if (this.voices.has(id)) {
      this.releaseVoice(id);
    }

    const voice = this.createVoice(ctx, id, instrument, freq, expressionY, vibrato01, opts);
    voice.voiceOut.connect(bus);
    this.voices.set(id, voice);
  }

  public updateVoice(
    id: string,
    freq: number,
    expressionY: number,
    vibrato01: number,
    glideSec = 0.022
  ): void {
    const voice = this.voices.get(id);
    if (!voice) return;
    voice.baseFreq = freq;
    voice.expressionY = expressionY;
    voice.vibrato01 = vibrato01;
    voice.setPitch(freq, glideSec);
    voice.setExpression(expressionY);
    voice.setVibrato(vibrato01);
  }

  public hasVoice(id: string): boolean {
    return this.voices.has(id);
  }

  public releaseVoice(id: string): void {
    const voice = this.voices.get(id);
    if (!voice) return;
    this.voices.delete(id);
    const tail = voice.release();
    const now = this.ctx?.currentTime ?? 0;
    this.ringing = this.ringing.filter((r) => r.until > now);
    this.ringing.push({ voice, until: now + tail });
    while (this.ringing.length > MAX_RINGING) {
      this.ringing.shift()?.voice.kill();
    }
  }

  /** Releases every non-bed voice (bed voices are owned by the Ambience). */
  public panic(): void {
    for (const [id, v] of Array.from(this.voices.entries())) {
      if (!v.bed) this.releaseVoice(id);
    }
  }

  private createVoice(
    ctx: AudioContext,
    id: string,
    instrument: InstrumentId,
    freq: number,
    expressionY: number,
    initialVibrato01: number,
    opts: VoiceOptions
  ): ActiveVoice {
    const now = ctx.currentTime;
    const gainMul = opts.gain ?? 1;

    // Per-voice vibrato LFO (drives detune in cents)
    const vibLfo = ctx.createOscillator();
    const vibGain = ctx.createGain();
    vibLfo.type = 'sine';
    vibLfo.frequency.setValueAtTime(5.4, now);
    const behavior = INSTRUMENT_BY_ID[instrument]?.behavior ?? 'sustain';
    // Sampled strings already vibrate; plucked samples only wobble slightly.
    const vibScale = isSampled(instrument) ? (behavior === 'pluck' ? 0.25 : 0.55) : 1;
    const computeVibCents = (v01: number) =>
      Math.max(0, Math.min(72, v01 * (this.fx.vibratoAmount / 100) * 72 * vibScale));
    vibGain.gain.setValueAtTime(computeVibCents(initialVibrato01), now);
    vibLfo.connect(vibGain);
    vibLfo.start(now);

    // Optional slow fade-in (ambient bed) after the voice's own envelope.
    let outNode: AudioNode;
    let attackGain: GainNode | null = null;
    const wrapAttack = (node: AudioNode) => {
      if (!opts.attack) return node;
      attackGain = ctx.createGain();
      attackGain.gain.setValueAtTime(0, now);
      attackGain.gain.linearRampToValueAtTime(1, now + opts.attack);
      node.connect(attackGain);
      return attackGain;
    };

    const setVibrato = (vib01: number) => {
      vibGain.gain.setTargetAtTime(computeVibCents(vib01), ctx.currentTime, 0.03);
      vibLfo.frequency.setTargetAtTime(4.8 + vib01 * 2.2, ctx.currentTime, 0.04);
    };

    // ---- Sampled instruments -------------------------------------------
    if (isSampled(instrument)) {
      const loaded = this.samples.get(instrument as SampledInstrumentId);
      if (!loaded) {
        void this.preload(instrument);
      } else {
        const sv = createSampledVoice(ctx, loaded, freqToMidi(freq), expressionY, vibGain, gainMul * SAMPLE_GAIN);
        outNode = wrapAttack(sv.out);
        return {
          id,
          instrument,
          baseFreq: freq,
          expressionY,
          vibrato01: initialVibrato01,
          bed: Boolean(opts.bed),
          voiceOut: outNode,
          setPitch: (f, glide = 0.03) => sv.setPitch(freqToMidi(f), glide),
          setExpression: (y) => sv.setExpression(y),
          setVibrato,
          release: () => {
            const tail = sv.release(opts.release);
            vibLfo.stop(ctx.currentTime + tail + 0.1);
            window.setTimeout(() => {
              try {
                outNode.disconnect();
              } catch {
                /* already disconnected */
              }
            }, (tail + 0.3) * 1000);
            return tail;
          },
          kill: () => {
            sv.kill();
            try {
              vibLfo.stop(ctx.currentTime + 0.1);
            } catch {
              /* noop */
            }
          },
        };
      }
      // Still loading: fall back to a synth stand-in so the touch is never silent.
      instrument = behavior === 'pluck' ? 'handpan' : 'pad';
    }

    // ---- Synth instruments ---------------------------------------------
    const voiceOut = ctx.createGain();
    voiceOut.gain.setValueAtTime(0.0001, now);
    const synthOut = ctx.createGain();
    synthOut.gain.value = gainMul * SYNTH_GAIN;
    voiceOut.connect(synthOut);
    outNode = wrapAttack(synthOut);

    const stopCallbacks: Array<() => void> = [
      () => vibLfo.stop(ctx.currentTime + releaseTime + 0.5),
    ];
    const pitchCallbacks: Array<(f: number, glide: number) => void> = [];
    const exprCallbacks: Array<(y: number) => void> = [];

    let releaseTime = 0.25;

    if (instrument === 'handpan') {
      releaseTime = 0.95;
      const fundamental = ctx.createOscillator();
      const octaveHarm = ctx.createOscillator();
      const fifthHarm = ctx.createOscillator();
      const mallet = ctx.createOscillator();

      fundamental.type = 'sine';
      octaveHarm.type = 'sine';
      fifthHarm.type = 'sine';
      mallet.type = 'triangle';

      fundamental.frequency.setValueAtTime(freq, now);
      octaveHarm.frequency.setValueAtTime(freq * 2, now);
      fifthHarm.frequency.setValueAtTime(freq * 2.996, now);
      mallet.frequency.setValueAtTime(freq * 1.48, now);
      mallet.frequency.exponentialRampToValueAtTime(Math.max(40, freq), now + 0.028);

      vibGain.connect(fundamental.detune);
      vibGain.connect(octaveHarm.detune);
      vibGain.connect(fifthHarm.detune);

      // Dedicated warmth lowpass filter + overtone expression bus controlled by Y axis
      const vFilter = ctx.createBiquadFilter();
      vFilter.type = 'lowpass';
      vFilter.Q.value = 0.85;
      const computeHandpanCutoff = (f: number, y: number) =>
        Math.max(210, Math.min(9500, f * (1.1 + y * 5.6) + y * 1500));
      vFilter.frequency.setValueAtTime(
        computeHandpanCutoff(freq, expressionY),
        now
      );

      const overtoneBus = ctx.createGain();
      overtoneBus.gain.setValueAtTime(0.32 + expressionY * 0.92, now);

      const octGain = ctx.createGain();
      octGain.gain.setValueAtTime(0.34, now);
      octGain.gain.exponentialRampToValueAtTime(0.065, now + 1.15);

      const fifthGain = ctx.createGain();
      fifthGain.gain.setValueAtTime(0.14, now);
      fifthGain.gain.exponentialRampToValueAtTime(0.01, now + 0.55);

      const malletGain = ctx.createGain();
      malletGain.gain.setValueAtTime(0.14 + expressionY * 0.18, now);
      malletGain.gain.exponentialRampToValueAtTime(0.001, now + 0.036);

      fundamental.connect(vFilter);
      octaveHarm.connect(octGain);
      octGain.connect(overtoneBus);
      fifthHarm.connect(fifthGain);
      fifthGain.connect(overtoneBus);
      overtoneBus.connect(vFilter);
      mallet.connect(malletGain);
      malletGain.connect(vFilter);
      vFilter.connect(voiceOut);

      voiceOut.gain.linearRampToValueAtTime(0.46, now + 0.008);
      voiceOut.gain.setTargetAtTime(0.11, now + 0.06, 0.48);

      fundamental.start(now);
      octaveHarm.start(now);
      fifthHarm.start(now);
      mallet.start(now);

      let currentFreq = freq;
      pitchCallbacks.push((f, glide) => {
        currentFreq = f;
        const t = ctx.currentTime;
        fundamental.frequency.setTargetAtTime(f, t, glide);
        octaveHarm.frequency.setTargetAtTime(f * 2, t, glide);
        fifthHarm.frequency.setTargetAtTime(f * 2.996, t, glide);
      });
      exprCallbacks.push((y) => {
        const t = ctx.currentTime;
        vFilter.frequency.setTargetAtTime(
          computeHandpanCutoff(currentFreq, y),
          t,
          0.03
        );
        overtoneBus.gain.setTargetAtTime(0.32 + y * 0.92, t, 0.035);
      });
      stopCallbacks.push(() => {
        const end = ctx.currentTime + releaseTime + 0.05;
        fundamental.stop(end);
        octaveHarm.stop(end);
        fifthHarm.stop(end);
        mallet.stop(end);
      });
    } else if (instrument === 'orchestra') {
      releaseTime = 0.92;
      const vFilter = ctx.createBiquadFilter();
      vFilter.type = 'lowpass';
      vFilter.Q.value = 1.05;

      const startCutoff = Math.max(260, 420 + expressionY * 950);
      const orchSwell = (y: number) => Math.max(620, 1050 + y * 4900);
      const swellCutoff = orchSwell(expressionY);
      vFilter.frequency.setValueAtTime(startCutoff, now);
      vFilter.frequency.linearRampToValueAtTime(swellCutoff, now + 0.28);

      // Sub Cellos & Contrabass
      const subCello = ctx.createOscillator();
      subCello.type = 'sawtooth';
      subCello.frequency.setValueAtTime(freq * 0.5, now);
      subCello.detune.value = -5;
      const subGain = ctx.createGain();
      subGain.gain.value = 0.24;

      // Wide Detuned String Ensemble (Violas & Violins)
      const strDetunes = [-13, 0, 13];
      const strPans = [-0.45, 0, 0.45];
      const stringOscs = strDetunes.map((detune, idx) => {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.setValueAtTime(freq, now);
        o.detune.value = detune;
        vibGain.connect(o.detune);

        const g = ctx.createGain();
        g.gain.value = idx === 1 ? 0.26 : 0.22;

        if (typeof ctx.createStereoPanner === 'function') {
          const pan = ctx.createStereoPanner();
          pan.pan.value = strPans[idx];
          o.connect(g);
          g.connect(pan);
          pan.connect(vFilter);
        } else {
          o.connect(g);
          g.connect(vFilter);
        }
        o.start(now);
        return o;
      });

      // Cinematic Horn Swell + High Air Choir Shimmer
      const hornOsc = ctx.createOscillator();
      hornOsc.type = 'sawtooth';
      hornOsc.frequency.setValueAtTime(freq, now);
      hornOsc.detune.value = 4;
      const hornGain = ctx.createGain();
      hornGain.gain.setValueAtTime(0.06, now);
      hornGain.gain.linearRampToValueAtTime(0.16 + expressionY * 0.14, now + 0.24);

      const airOsc = ctx.createOscillator();
      airOsc.type = 'triangle';
      airOsc.frequency.setValueAtTime(freq * 2, now);
      const airGain = ctx.createGain();
      airGain.gain.value = 0.08 + expressionY * 0.18;

      vibGain.connect(subCello.detune);
      vibGain.connect(hornOsc.detune);
      vibGain.connect(airOsc.detune);

      subCello.connect(subGain);
      subGain.connect(vFilter);
      hornOsc.connect(hornGain);
      hornGain.connect(vFilter);
      airOsc.connect(airGain);
      airGain.connect(vFilter);
      vFilter.connect(voiceOut);

      // Cinematic bowed attack & rich sustain
      voiceOut.gain.linearRampToValueAtTime(0.28, now + 0.16);
      voiceOut.gain.setTargetAtTime(0.23, now + 0.22, 0.25);

      subCello.start(now);
      hornOsc.start(now);
      airOsc.start(now);

      pitchCallbacks.push((f, glide) => {
        const t = ctx.currentTime;
        subCello.frequency.setTargetAtTime(f * 0.5, t, glide);
        for (const o of stringOscs) {
          o.frequency.setTargetAtTime(f, t, glide);
        }
        hornOsc.frequency.setTargetAtTime(f, t, glide);
        airOsc.frequency.setTargetAtTime(f * 2, t, glide);
      });
      exprCallbacks.push((y) => {
        const t = ctx.currentTime;
        // Expression scales the swell envelope via detune instead of overwriting it.
        vFilter.detune.setTargetAtTime(
          1200 * Math.log2(orchSwell(y) / swellCutoff),
          t,
          0.04
        );
        hornGain.gain.setTargetAtTime(0.1 + y * 0.2, t, 0.04);
        airGain.gain.setTargetAtTime(0.06 + y * 0.22, t, 0.04);
      });
      stopCallbacks.push(() => {
        const end = ctx.currentTime + releaseTime + 0.05;
        subCello.stop(end);
        for (const o of stringOscs) o.stop(end);
        hornOsc.stop(end);
        airOsc.stop(end);
      });
    } else if (instrument === 'pad') {
      releaseTime = 0.65;
      const vFilter = ctx.createBiquadFilter();
      vFilter.type = 'lowpass';
      vFilter.frequency.setValueAtTime(900 + expressionY * 3200, now);
      vFilter.Q.value = 1.4;

      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const osc3 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc2.type = 'sawtooth';
      osc3.type = 'triangle';
      osc1.frequency.setValueAtTime(freq, now);
      osc2.frequency.setValueAtTime(freq, now);
      osc3.frequency.setValueAtTime(freq * 0.5, now);
      osc1.detune.value = -9;
      osc2.detune.value = 9;

      vibGain.connect(osc1.detune);
      vibGain.connect(osc2.detune);
      vibGain.connect(osc3.detune);

      const g3 = ctx.createGain();
      g3.gain.value = 0.35;

      osc1.connect(vFilter);
      osc2.connect(vFilter);
      osc3.connect(g3);
      g3.connect(vFilter);
      vFilter.connect(voiceOut);

      voiceOut.gain.linearRampToValueAtTime(0.28, now + 0.14);
      osc1.start(now);
      osc2.start(now);
      osc3.start(now);

      pitchCallbacks.push((f, glide) => {
        const t = ctx.currentTime;
        osc1.frequency.setTargetAtTime(f, t, glide);
        osc2.frequency.setTargetAtTime(f, t, glide);
        osc3.frequency.setTargetAtTime(f * 0.5, t, glide);
      });
      exprCallbacks.push((y) => {
        vFilter.frequency.setTargetAtTime(
          750 + y * 3600,
          ctx.currentTime,
          0.03
        );
      });
      stopCallbacks.push(() => {
        const end = ctx.currentTime + releaseTime + 0.05;
        osc1.stop(end);
        osc2.stop(end);
        osc3.stop(end);
      });
    } else if (instrument === 'bell') {
      releaseTime = 0.85;
      const carrier = ctx.createOscillator();
      const mod = ctx.createOscillator();
      const modGain = ctx.createGain();
      carrier.type = 'sine';
      mod.type = 'sine';
      carrier.frequency.setValueAtTime(freq, now);
      mod.frequency.setValueAtTime(freq * 1.4, now); // inharmonic 1:1.4 -> bell (Chowning)
      vibGain.connect(carrier.detune);
      vibGain.connect(mod.detune);

      const index = freq * (1.2 + expressionY * 2.8);
      modGain.gain.setValueAtTime(index, now);
      modGain.gain.exponentialRampToValueAtTime(
        Math.max(8, index * 0.12),
        now + 1.1
      );

      // Separate stage for live expression + pitch tracking, so the bell's
      // decaying FM-index envelope on modGain is never overwritten.
      const exprGain = ctx.createGain();
      exprGain.gain.value = 1;
      let bellFreq = freq;
      let bellY = expressionY;
      const bellIndexScale = () =>
        (bellFreq / freq) *
        ((1.2 + bellY * 2.8) / (1.2 + expressionY * 2.8));

      mod.connect(modGain);
      modGain.connect(exprGain);
      exprGain.connect(carrier.frequency);
      carrier.connect(voiceOut);

      voiceOut.gain.linearRampToValueAtTime(0.36, now + 0.012);
      voiceOut.gain.setTargetAtTime(0.14, now + 0.08, 0.35);

      carrier.start(now);
      mod.start(now);

      pitchCallbacks.push((f, glide) => {
        const t = ctx.currentTime;
        carrier.frequency.setTargetAtTime(f, t, glide);
        mod.frequency.setTargetAtTime(f * 1.4, t, glide);
        bellFreq = f;
        exprGain.gain.setTargetAtTime(bellIndexScale(), t, glide);
      });
      exprCallbacks.push((y) => {
        bellY = y;
        exprGain.gain.setTargetAtTime(bellIndexScale(), ctx.currentTime, 0.04);
      });
      stopCallbacks.push(() => {
        const end = ctx.currentTime + releaseTime + 0.05;
        carrier.stop(end);
        mod.stop(end);
      });
    } else if (instrument === 'acid') {
      releaseTime = 0.18;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now);
      vibGain.connect(osc.detune);

      const vFilter = ctx.createBiquadFilter();
      vFilter.type = 'lowpass';
      vFilter.Q.value = 11;
      const acidPeak = (y: number) => 1200 + y * 5400;
      const peakCutoff = acidPeak(expressionY);
      vFilter.frequency.setValueAtTime(peakCutoff, now);
      vFilter.frequency.exponentialRampToValueAtTime(
        Math.max(220, peakCutoff * 0.25),
        now + 0.26
      );

      osc.connect(vFilter);
      vFilter.connect(voiceOut);
      voiceOut.gain.linearRampToValueAtTime(0.32, now + 0.01);
      osc.start(now);

      pitchCallbacks.push((f, glide) => {
        osc.frequency.setTargetAtTime(f, ctx.currentTime, glide);
      });
      exprCallbacks.push((y) => {
        // Scale the filter envelope via detune; writing .frequency here
        // re-opened the filter ~0.26 s into every held note.
        vFilter.detune.setTargetAtTime(
          1200 * Math.log2(acidPeak(y) / peakCutoff),
          ctx.currentTime,
          0.025
        );
      });
      stopCallbacks.push(() => {
        osc.stop(ctx.currentTime + releaseTime + 0.05);
      });
    } else if (instrument === 'koto') {
      releaseTime = 0.45;
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      osc1.type = 'triangle';
      osc2.type = 'sawtooth';
      osc1.frequency.setValueAtTime(freq, now);
      osc2.frequency.setValueAtTime(freq * 2, now);
      vibGain.connect(osc1.detune);
      vibGain.connect(osc2.detune);

      const g2 = ctx.createGain();
      g2.gain.setValueAtTime(0.42, now);
      g2.gain.exponentialRampToValueAtTime(0.02, now + 0.22);

      const vFilter = ctx.createBiquadFilter();
      vFilter.type = 'lowpass';
      const kotoPeak = (y: number) => 1600 + y * 4500;
      vFilter.frequency.setValueAtTime(kotoPeak(expressionY), now);
      vFilter.frequency.exponentialRampToValueAtTime(420, now + 0.65);

      osc1.connect(vFilter);
      osc2.connect(g2);
      g2.connect(vFilter);
      vFilter.connect(voiceOut);

      voiceOut.gain.linearRampToValueAtTime(0.42, now + 0.008);
      voiceOut.gain.setTargetAtTime(0.08, now + 0.04, 0.26);

      osc1.start(now);
      osc2.start(now);

      pitchCallbacks.push((f, glide) => {
        const t = ctx.currentTime;
        osc1.frequency.setTargetAtTime(f, t, glide);
        osc2.frequency.setTargetAtTime(f * 2, t, glide);
      });
      exprCallbacks.push((y) => {
        // Scale the pluck envelope via detune instead of overwriting it.
        vFilter.detune.setTargetAtTime(
          1200 * Math.log2(kotoPeak(y) / kotoPeak(expressionY)),
          ctx.currentTime,
          0.03
        );
      });
      stopCallbacks.push(() => {
        const end = ctx.currentTime + releaseTime + 0.05;
        osc1.stop(end);
        osc2.stop(end);
      });
    } else if (instrument === 'theremin') {
      releaseTime = 0.28;
      const osc = ctx.createOscillator();
      const oscSub = ctx.createOscillator();
      osc.type = 'sine';
      oscSub.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      oscSub.frequency.setValueAtTime(freq, now);
      vibGain.connect(osc.detune);
      vibGain.connect(oscSub.detune);

      const subGain = ctx.createGain();
      subGain.gain.value = 0.12 + expressionY * 0.18;

      osc.connect(voiceOut);
      oscSub.connect(subGain);
      subGain.connect(voiceOut);

      voiceOut.gain.linearRampToValueAtTime(0.36, now + 0.05);
      osc.start(now);
      oscSub.start(now);

      pitchCallbacks.push((f, glide) => {
        const t = ctx.currentTime;
        osc.frequency.setTargetAtTime(f, t, Math.max(glide, 0.025));
        oscSub.frequency.setTargetAtTime(f, t, Math.max(glide, 0.025));
      });
      exprCallbacks.push((y) => {
        subGain.gain.setTargetAtTime(0.08 + y * 0.25, ctx.currentTime, 0.03);
      });
      stopCallbacks.push(() => {
        const end = ctx.currentTime + releaseTime + 0.05;
        osc.stop(end);
        oscSub.stop(end);
      });
    } else if (instrument === 'chiptune') {
      releaseTime = 0.12;
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      osc1.type = 'square';
      osc2.type = 'square';
      osc1.frequency.setValueAtTime(freq, now);
      osc2.frequency.setValueAtTime(freq * 1.5, now);
      vibGain.connect(osc1.detune);
      vibGain.connect(osc2.detune);

      const g2 = ctx.createGain();
      g2.gain.value = 0.25 + expressionY * 0.25;

      osc1.connect(voiceOut);
      osc2.connect(g2);
      g2.connect(voiceOut);

      voiceOut.gain.linearRampToValueAtTime(0.22, now + 0.008);
      osc1.start(now);
      osc2.start(now);

      pitchCallbacks.push((f, glide) => {
        const t = ctx.currentTime;
        osc1.frequency.setTargetAtTime(f, t, glide * 0.4);
        osc2.frequency.setTargetAtTime(f * 1.5, t, glide * 0.4);
      });
      exprCallbacks.push((y) => {
        g2.gain.setTargetAtTime(0.1 + y * 0.4, ctx.currentTime, 0.02);
      });
      stopCallbacks.push(() => {
        const end = ctx.currentTime + releaseTime + 0.05;
        osc1.stop(end);
        osc2.stop(end);
      });
    } else if (instrument === 'sub') {
      releaseTime = 0.24;
      const subOsc = ctx.createOscillator();
      const harmOsc = ctx.createOscillator();
      subOsc.type = 'sine';
      harmOsc.type = 'triangle';
      subOsc.frequency.setValueAtTime(freq * 0.5, now);
      harmOsc.frequency.setValueAtTime(freq, now);
      vibGain.connect(subOsc.detune);
      vibGain.connect(harmOsc.detune);

      const harmGain = ctx.createGain();
      harmGain.gain.value = 0.15 + expressionY * 0.3;

      subOsc.connect(voiceOut);
      harmOsc.connect(harmGain);
      harmGain.connect(voiceOut);

      voiceOut.gain.linearRampToValueAtTime(0.46, now + 0.02);
      subOsc.start(now);
      harmOsc.start(now);

      pitchCallbacks.push((f, glide) => {
        const t = ctx.currentTime;
        subOsc.frequency.setTargetAtTime(f * 0.5, t, glide);
        harmOsc.frequency.setTargetAtTime(f, t, glide);
      });
      exprCallbacks.push((y) => {
        harmGain.gain.setTargetAtTime(0.1 + y * 0.38, ctx.currentTime, 0.03);
      });
      stopCallbacks.push(() => {
        const end = ctx.currentTime + releaseTime + 0.05;
        subOsc.stop(end);
        harmOsc.stop(end);
      });
    } else {
      releaseTime = 0.18;
      const ratios = [1, 2, 3, 4];
      const weights = [0.45, 0.3, 0.15, 0.1];
      const oscs = ratios.map((r, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = i === 0 ? 'triangle' : 'sine';
        o.frequency.setValueAtTime(freq * r, now);
        vibGain.connect(o.detune);
        g.gain.value = weights[i] * (i > 1 ? 0.4 + expressionY * 0.8 : 1);
        o.connect(g);
        g.connect(voiceOut);
        o.start(now);
        return { o, g, r, w: weights[i] };
      });

      voiceOut.gain.linearRampToValueAtTime(0.32, now + 0.012);

      pitchCallbacks.push((f, glide) => {
        const t = ctx.currentTime;
        for (const item of oscs) {
          item.o.frequency.setTargetAtTime(f * item.r, t, glide);
        }
      });
      exprCallbacks.push((y) => {
        const t = ctx.currentTime;
        oscs.forEach((item, idx) => {
          if (idx > 1) {
            item.g.gain.setTargetAtTime(item.w * (0.2 + y * 1.1), t, 0.03);
          }
        });
      });
      stopCallbacks.push(() => {
        const end = ctx.currentTime + releaseTime + 0.05;
        for (const item of oscs) {
          item.o.stop(end);
        }
      });
    }


    if (opts.release !== undefined) releaseTime = opts.release;

    return {
      id,
      instrument,
      baseFreq: freq,
      expressionY,
      vibrato01: initialVibrato01,
      bed: Boolean(opts.bed),
      voiceOut: outNode,
      setPitch: (f, glide = 0.02) => {
        for (const cb of pitchCallbacks) cb(f, glide);
      },
      setExpression: (y) => {
        for (const cb of exprCallbacks) cb(y);
      },
      setVibrato,
      release: () => {
        const t = ctx.currentTime;
        voiceOut.gain.cancelScheduledValues(t);
        voiceOut.gain.setValueAtTime(Math.max(0.0001, voiceOut.gain.value), t);
        voiceOut.gain.exponentialRampToValueAtTime(0.0001, t + releaseTime);
        for (const stop of stopCallbacks) stop();
        window.setTimeout(() => {
          try {
            outNode.disconnect();
          } catch {
            // Already disconnected
          }
        }, (releaseTime + 0.15) * 1000);
        return releaseTime;
      },
      kill: () => {
        const t = ctx.currentTime;
        voiceOut.gain.cancelScheduledValues(t);
        voiceOut.gain.setValueAtTime(Math.max(0.0001, voiceOut.gain.value), t);
        voiceOut.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
        window.setTimeout(() => {
          try {
            outNode.disconnect();
          } catch {
            /* noop */
          }
        }, 120);
      },
    };
  }

  public getWaveformAndRms(): {
    samples: Float32Array;
    rms: number;
    peak: number;
  } {
    if (!this.analyser || this.muted) {
      this.timeDomainBuffer.fill(0);
      return { samples: this.timeDomainBuffer, rms: 0, peak: 0 };
    }

    this.analyser.getFloatTimeDomainData(this.timeDomainBuffer);
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < this.timeDomainBuffer.length; i++) {
      const v = this.timeDomainBuffer[i];
      sumSq += v * v;
      const abs = Math.abs(v);
      if (abs > peak) peak = abs;
    }
    const rms = Math.sqrt(sumSq / this.timeDomainBuffer.length);
    return { samples: this.timeDomainBuffer, rms, peak };
  }

  public getFrequencySpectrum(): Uint8Array {
    if (!this.analyser || this.muted) {
      this.freqBuffer.fill(0);
      return this.freqBuffer;
    }
    this.analyser.getByteFrequencyData(this.freqBuffer);
    return this.freqBuffer;
  }
}

export const synthEngine = new SynthEngine();
