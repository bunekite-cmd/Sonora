import { NOTE_NAMES, SCALE_BY_ID } from './scales';
import { synthEngine } from './synthEngine';
import { BedMode, BedSound, InstrumentId, ScaleId } from './types';

/**
 * A chord of the ambient bed, relative to the key. tones[0] is the bass.
 * Every progression below passes `chordClashes` = [] for its scale: no note of
 * the scale sits a semitone above a chord tone it is not itself part of
 * (the "avoid note", e.g. F over E in a C chord). So whatever the player
 * touches, it is a chord tone or a consonant colour tone (6, 9, 11, maj7).
 */
export interface ChordDef {
  root: number; // semitones above the key
  suffix: string; // display: '', 'm', 'sus2', ...
  tones: number[]; // semitones above the key, bass first
}

const C = (root: number, suffix: string, tones: number[]): ChordDef => ({ root, suffix, tones });

export const PROGRESSIONS: Record<ScaleId, ChordDef[]> = {
  // I – Vsus2 – vi – IV
  major_pentatonic: [C(0, '', [0, 4, 7]), C(7, 'sus2', [7, 9, 2]), C(9, 'm', [9, 0, 4]), C(5, '', [5, 9, 0])],
  // i – VI – III – VIIsus2  (the "epic" minor loop)
  minor_pentatonic: [C(0, 'm', [0, 3, 7]), C(8, '', [8, 0, 3]), C(3, '', [3, 7, 10]), C(10, 'sus2', [10, 0, 5])],
  // i(no5) – VI : the dark hirajoshi pendulum
  hirajoshi: [C(0, 'm', [0, 3, 12]), C(8, '', [8, 0, 3])],
  // i – IV (dorian colour)
  kumoi: [C(0, 'm', [0, 3, 7]), C(5, '', [5, 9, 0])],
  // Isus2 – bVII – IVsus2 – Isus4
  suspended: [C(0, 'sus2', [0, 2, 7]), C(10, '', [10, 2, 5]), C(5, 'sus2', [5, 7, 0]), C(0, 'sus4', [0, 5, 7])],
  // i7 – VI
  blues: [C(0, 'm7', [0, 3, 7, 10]), C(8, '', [8, 0, 3])],
  // i – IVsus2
  dorian: [C(0, 'm', [0, 3, 7]), C(5, 'sus2', [5, 7, 0])],
  // I – IIsus4 (lydian float)
  lydian: [C(0, '', [0, 4, 7]), C(2, 'sus4', [2, 7, 9])],
  // Isus2 – IVsus2 – Vsus4
  major: [C(0, 'sus2', [0, 2, 7]), C(5, 'sus2', [5, 7, 0]), C(7, 'sus4', [7, 0, 2])],
  // i(no5) – VI – VIIsus2
  natural_minor: [C(0, 'm', [0, 3, 12]), C(8, '', [8, 0, 3]), C(10, 'sus2', [10, 0, 5])],
  // i(no5) – VI
  harmonic_minor: [C(0, 'm', [0, 3, 12]), C(8, '', [8, 0, 3])],
  // a bare root: every pitch is allowed here, so clashes are the point
  chromatic: [C(0, '', [0, 12])],
};

/** Scale tones that form an "avoid note" (minor 9th above a chord tone). */
export function chordClashes(scaleId: ScaleId, chord: ChordDef): number[] {
  const scale = SCALE_BY_ID[scaleId].intervals;
  const chordPcs = new Set(chord.tones.map((t) => ((t % 12) + 12) % 12));
  return scale.filter(
    (s) => !chordPcs.has(s) && [...chordPcs].some((c) => (((s - c) % 12) + 12) % 12 === 1)
  );
}

export function chordName(keyPc: number, chord: ChordDef): string {
  return `${NOTE_NAMES[(keyPc + chord.root) % 12]}${chord.suffix}`;
}

export interface ChordInfo {
  name: string;
  rootPc: number;
  pcs: number[];
}

type Listener = (c: ChordInfo | null) => void;

const BED_INSTRUMENTS: Record<BedSound, { low: InstrumentId; high: InstrumentId }> = {
  strings: { low: 'cello', high: 'violins' },
  pad: { low: 'pad', high: 'pad' },
  organ: { low: 'organ', high: 'organ' },
};

/**
 * The ambient bed: a held drone or a slow chord progression, crossfaded
 * every `chordSeconds`. Voices live on the engine's bed bus.
 */
export class Ambience {
  private mode: BedMode = 'off';
  private sound: BedSound = 'strings';
  private keyPc = 2;
  private scaleId: ScaleId = 'major_pentatonic';
  private chordIdx = 0;
  private timer: number | null = null;
  private activeIds: string[] = [];
  private serial = 0;
  private listeners = new Set<Listener>();
  private current: ChordInfo | null = null;
  readonly chordSeconds = 9;

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.current);
    return () => this.listeners.delete(fn);
  }

  configure(next: { mode: BedMode; sound: BedSound; keyPc: number; scaleId: ScaleId }) {
    const changed =
      next.mode !== this.mode ||
      next.sound !== this.sound ||
      next.keyPc !== this.keyPc ||
      next.scaleId !== this.scaleId;
    if (!changed) return;
    const harmonyChanged = next.keyPc !== this.keyPc || next.scaleId !== this.scaleId;
    this.mode = next.mode;
    this.sound = next.sound;
    this.keyPc = next.keyPc;
    this.scaleId = next.scaleId;
    if (harmonyChanged) this.chordIdx = 0;
    const pair = BED_INSTRUMENTS[this.sound];
    void synthEngine.preload(pair.low);
    void synthEngine.preload(pair.high);
    if (synthEngine.isRunning()) this.restart();
    else this.publish(this.mode === 'off' ? null : this.chordInfo());
  }

  /** Call from a user gesture once the audio context runs. */
  kick() {
    if (this.mode !== 'off' && this.activeIds.length === 0) this.restart();
  }

  stop() {
    this.clearTimer();
    this.releaseAll(2.5);
    this.publish(null);
  }

  private restart() {
    this.clearTimer();
    if (this.mode === 'off') {
      this.releaseAll(2.5);
      this.publish(null);
      return;
    }
    this.playChord();
    if (this.mode === 'chords' && PROGRESSIONS[this.scaleId].length > 1) {
      this.timer = window.setInterval(() => {
        this.chordIdx = (this.chordIdx + 1) % PROGRESSIONS[this.scaleId].length;
        this.playChord();
      }, this.chordSeconds * 1000);
    }
  }

  private chordDef(): ChordDef {
    const prog = PROGRESSIONS[this.scaleId];
    return this.mode === 'drone' ? prog[0] : prog[this.chordIdx % prog.length];
  }

  private chordInfo(): ChordInfo {
    const chord = this.chordDef();
    return {
      name: chordName(this.keyPc, chord),
      rootPc: (this.keyPc + chord.root) % 12,
      pcs: chord.tones.map((t) => (this.keyPc + t) % 12),
    };
  }

  private playChord() {
    const chord = this.chordDef();
    this.releaseAll(3.2);
    const pair = BED_INSTRUMENTS[this.sound];
    // Bass in C2..B2, upper tones spread upwards from G3.
    const bass = 36 + ((this.keyPc + chord.tones[0]) % 12);
    const uppers: number[] = [];
    let floor = 55;
    for (const t of chord.tones.slice(1)) {
      const pc = (this.keyPc + t) % 12;
      let m = floor + ((pc - (floor % 12) + 12) % 12);
      if (uppers.includes(m)) m += 12;
      uppers.push(m);
      floor = m + 1;
    }
    // Synth beds are denser than the recorded strings: trim them to match.
    const trim = this.sound === 'strings' ? 1 : 0.5;
    const tones: { midi: number; inst: InstrumentId; gain: number }[] = [
      { midi: bass, inst: pair.low, gain: 0.9 * trim },
      { midi: bass + 12, inst: pair.low, gain: 0.35 * trim },
      ...uppers.map((m) => ({ midi: m, inst: pair.high, gain: 0.42 * trim })),
    ];
    this.activeIds = tones.map((tone) => {
      const id = `bed-${++this.serial}`;
      synthEngine.triggerVoice(id, tone.inst, 440 * Math.pow(2, (tone.midi - 69) / 12), 0.2, 0, {
        bed: true,
        attack: 2.4,
        release: 3.2,
        gain: tone.gain,
      });
      return id;
    });
    this.publish(this.chordInfo());
  }

  private releaseAll(_sec: number) {
    for (const id of this.activeIds) synthEngine.releaseVoice(id);
    this.activeIds = [];
  }

  private clearTimer() {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
  }

  private publish(c: ChordInfo | null) {
    this.current = c;
    for (const fn of this.listeners) fn(c);
  }
}

export const ambience = new Ambience();
