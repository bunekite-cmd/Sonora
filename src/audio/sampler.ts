import type { SampledInstrumentId } from './types';

export interface SampleZone {
  file: string;
  root: number; // measured sounding pitch, float MIDI
  lead: number; // index of first sample above -20 dB of peak in the source file
  loopStart?: number; // seconds
  loopEnd?: number; // seconds
}

export interface SampledInstrumentData {
  kind: 'sustain' | 'pluck';
  layers: SampleZone[][]; // [soft, loud] or [single]
}

export type SampleLibrary = Record<SampledInstrumentId, SampledInstrumentData>;

interface LoadedZone extends SampleZone {
  buffer: AudioBuffer;
}

export interface LoadedInstrument {
  id: SampledInstrumentId;
  kind: 'sustain' | 'pluck';
  layers: LoadedZone[][];
  /** decoder offset (s) of this browser vs. the source files, median over all zones */
  shift: number;
}

export type LoadState = 'idle' | 'loading' | 'ready' | 'error';

function leadIndex(buf: AudioBuffer): number {
  const d = buf.getChannelData(0);
  let peak = 0;
  for (let i = 0; i < d.length; i++) {
    const a = Math.abs(d[i]);
    if (a > peak) peak = a;
  }
  const thr = peak * 0.1; // -20 dB
  for (let i = 0; i < d.length; i++) {
    if (Math.abs(d[i]) > thr) return i;
  }
  return 0;
}

export function nearestZone(zones: LoadedZone[], midi: number): LoadedZone {
  let best = zones[0];
  let bestD = Infinity;
  for (const z of zones) {
    // Prefer pitching a sample down rather than up (sounds more natural): bias 0.3 st.
    const d = Math.abs(z.root - midi) + (z.root < midi ? 0.3 : 0);
    if (d < bestD) {
      bestD = d;
      best = z;
    }
  }
  return best;
}

export class SampleBank {
  private loaded = new Map<SampledInstrumentId, LoadedInstrument>();
  private pending = new Map<SampledInstrumentId, Promise<LoadedInstrument | null>>();
  private state = new Map<SampledInstrumentId, LoadState>();
  private listeners = new Set<() => void>();

  constructor(
    private library: SampleLibrary,
    private baseUrl: string
  ) {}

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getState(id: SampledInstrumentId): LoadState {
    return this.state.get(id) ?? 'idle';
  }

  get(id: SampledInstrumentId): LoadedInstrument | undefined {
    return this.loaded.get(id);
  }

  load(ctx: BaseAudioContext, id: SampledInstrumentId): Promise<LoadedInstrument | null> {
    const done = this.loaded.get(id);
    if (done) return Promise.resolve(done);
    const p = this.pending.get(id);
    if (p) return p;

    const data = this.library[id];
    this.setState(id, 'loading');
    const job = (async () => {
      try {
        const shifts: number[] = [];
        const layers = await Promise.all(
          data.layers.map((zones) =>
            Promise.all(
              zones.map(async (z) => {
                const res = await fetch(new URL(`samples/${z.file}`, this.baseUrl).toString());
                if (!res.ok) throw new Error(`${z.file}: HTTP ${res.status}`);
                const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
                shifts.push(leadIndex(buffer) - z.lead);
                return { ...z, buffer } as LoadedZone;
              })
            )
          )
        );
        shifts.sort((a, b) => a - b);
        const median = shifts[Math.floor(shifts.length / 2)] ?? 0;
        // A real decoder delay is ~500-2200 samples; smaller medians are marker noise.
        const shiftSamples = Math.abs(median) >= 400 && Math.abs(median) < 4000 ? median : 0;
        const inst: LoadedInstrument = {
          id,
          kind: data.kind,
          layers,
          shift: shiftSamples / ctx.sampleRate,
        };
        this.loaded.set(id, inst);
        this.setState(id, 'ready');
        return inst;
      } catch (err) {
        console.warn('Sample load failed', id, err);
        this.pending.delete(id);
        this.setState(id, 'error');
        return null;
      }
    })();
    this.pending.set(id, job);
    return job;
  }

  private setState(id: SampledInstrumentId, s: LoadState) {
    this.state.set(id, s);
    for (const fn of this.listeners) fn();
  }
}

// ---------------------------------------------------------------------------
// Voice
// ---------------------------------------------------------------------------

export interface SampledVoice {
  out: GainNode;
  setPitch(midi: number, glideSec: number): void;
  setExpression(y: number): void;
  /** returns seconds until the voice is silent */
  release(releaseSec?: number): number;
  kill(): void;
}

interface SourceSet {
  center: number; // midi the set was spawned for
  gain: GainNode; // legato crossfade gain
  layerGains: GainNode[];
  sources: { src: AudioBufferSourceNode; root: number }[];
}

const rateFor = (midi: number, root: number) => Math.pow(2, (midi - root) / 12);
const sustainLevel = (y: number) => 0.2 + 0.8 * Math.pow(y, 1.25);
const pluckLevel = (y: number) => 0.28 + 0.72 * Math.pow(y, 1.2);
const brightness = (y: number, floor: number) => Math.min(19000, floor * Math.pow(2, y * 4.4));

export function createSampledVoice(
  ctx: AudioContext,
  inst: LoadedInstrument,
  midi: number,
  y: number,
  vibratoCents: AudioNode,
  gainMul = 1
): SampledVoice {
  const now = ctx.currentTime;
  const isPluck = inst.kind === 'pluck';
  const out = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.Q.value = 0.5;
  filter.frequency.value = brightness(y, isPluck ? 1500 : 900);
  filter.connect(out);

  const level = (isPluck ? pluckLevel(y) : sustainLevel(y)) * gainMul;
  out.gain.setValueAtTime(0, now);
  out.gain.linearRampToValueAtTime(level, now + (isPluck ? 0.002 : 0.012));

  let currentY = y;
  let sets: SourceSet[] = [];
  let stopped = false;

  const layerMix = (yy: number, n: number): number[] => {
    if (n === 1) return [1];
    // equal-power crossfade soft -> loud along the vertical axis
    const t = Math.max(0, Math.min(1, (yy - 0.15) / 0.7));
    return [Math.cos((t * Math.PI) / 2), Math.sin((t * Math.PI) / 2)];
  };

  const spawn = (m: number, offset: number, fadeIn: number): SourceSet => {
    const t = ctx.currentTime;
    const setGain = ctx.createGain();
    setGain.gain.setValueAtTime(fadeIn > 0 ? 0 : 1, t);
    if (fadeIn > 0) setGain.gain.linearRampToValueAtTime(1, t + fadeIn);
    setGain.connect(filter);

    // Plucked instruments with two layers switch by velocity instead of mixing.
    const layers = isPluck && inst.layers.length > 1 ? [inst.layers[y < 0.55 ? 0 : 1]] : inst.layers;
    const mix = isPluck ? [1] : layerMix(currentY, layers.length);
    const layerGains: GainNode[] = [];
    const sources: SourceSet['sources'] = [];
    layers.forEach((zones, i) => {
      const z = nearestZone(zones, m);
      const g = ctx.createGain();
      g.gain.value = mix[i] ?? 1;
      g.connect(setGain);
      const src = ctx.createBufferSource();
      src.buffer = z.buffer;
      src.playbackRate.value = rateFor(m, z.root);
      if (!isPluck && z.loopStart !== undefined && z.loopEnd !== undefined) {
        src.loop = true;
        src.loopStart = z.loopStart + inst.shift;
        src.loopEnd = z.loopEnd + inst.shift;
      }
      try {
        vibratoCents.connect(src.detune);
      } catch {
        // detune unsupported: no vibrato for this source
      }
      src.connect(g);
      src.start(t, Math.max(0, inst.shift + offset));
      layerGains.push(g);
      sources.push({ src, root: z.root });
    });
    const set: SourceSet = { center: m, gain: setGain, layerGains, sources };
    sets.push(set);
    return set;
  };

  const retire = (set: SourceSet, fade: number) => {
    const t = ctx.currentTime;
    set.gain.gain.cancelScheduledValues(t);
    set.gain.gain.setValueAtTime(set.gain.gain.value, t);
    set.gain.gain.linearRampToValueAtTime(0, t + fade);
    for (const s of set.sources) {
      try {
        s.src.stop(t + fade + 0.02);
      } catch {
        /* already stopped */
      }
    }
    sets = sets.filter((s) => s !== set);
  };

  spawn(midi, 0, 0);

  return {
    out,
    setPitch(m, glide) {
      if (stopped || isPluck) return;
      const cur = sets[sets.length - 1];
      if (!cur) return;
      // Bend the running samples within +-3 semitones; beyond that, crossfade
      // to a sample recorded closer to the target (legato, attack skipped).
      if (Math.abs(m - cur.center) <= 3) {
        const t = ctx.currentTime;
        for (const s of cur.sources) {
          s.src.playbackRate.setTargetAtTime(rateFor(m, s.root), t, Math.max(0.005, glide));
        }
      } else {
        for (const old of [...sets]) retire(old, 0.12);
        spawn(m, 0.22, 0.09);
      }
    },
    setExpression(yy) {
      if (stopped) return;
      currentY = yy;
      const t = ctx.currentTime;
      filter.frequency.setTargetAtTime(brightness(yy, isPluck ? 1500 : 900), t, 0.05);
      if (!isPluck) {
        out.gain.setTargetAtTime(sustainLevel(yy) * gainMul, t, 0.06);
        for (const set of sets) {
          const mix = layerMix(yy, set.layerGains.length);
          set.layerGains.forEach((g, i) => g.gain.setTargetAtTime(mix[i], t, 0.06));
        }
      }
    },
    release(releaseSec) {
      if (stopped) return 0;
      stopped = true;
      const t = ctx.currentTime;
      if (isPluck) {
        // Let it ring like a harp string; the sample carries its own decay.
        let remaining = 0;
        for (const set of sets)
          for (const s of set.sources) {
            const dur = (s.src.buffer?.duration ?? 0) / s.src.playbackRate.value;
            remaining = Math.max(remaining, dur);
          }
        const tail = Math.min(remaining, releaseSec ?? remaining);
        if (releaseSec !== undefined) {
          out.gain.setTargetAtTime(0, t, releaseSec / 4);
          for (const set of sets) for (const s of set.sources) s.src.stop(t + releaseSec + 0.05);
        }
        return tail;
      }
      const rel = releaseSec ?? 0.45;
      out.gain.cancelScheduledValues(t);
      out.gain.setValueAtTime(out.gain.value, t);
      out.gain.setTargetAtTime(0, t, rel / 4);
      for (const set of sets) for (const s of set.sources) s.src.stop(t + rel + 0.1);
      return rel + 0.1;
    },
    kill() {
      const t = ctx.currentTime;
      stopped = true;
      out.gain.cancelScheduledValues(t);
      out.gain.setValueAtTime(out.gain.value, t);
      out.gain.linearRampToValueAtTime(0, t + 0.06);
      for (const set of sets)
        for (const s of set.sources) {
          try {
            s.src.stop(t + 0.08);
          } catch {
            /* noop */
          }
        }
    },
  };
}
