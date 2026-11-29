export type SampledInstrumentId =
  | 'cello'
  | 'violins'
  | 'flute'
  | 'horn'
  | 'harp'
  | 'piano'
  | 'pizz'
  | 'glock'
  | 'marimba';

export type SynthInstrumentId =
  | 'handpan'
  | 'orchestra'
  | 'pad'
  | 'bell'
  | 'acid'
  | 'koto'
  | 'theremin'
  | 'chiptune'
  | 'sub'
  | 'organ';

export type InstrumentId = SampledInstrumentId | SynthInstrumentId;

/** pluck: tap = note, dragging across lanes strums, notes ring after release.
 *  sustain: note held while touching, dragging = legato / glide. */
export type Behavior = 'pluck' | 'sustain';

export interface InstrumentDef {
  id: InstrumentId;
  name: string;
  shortName: string;
  group: 'orchestra' | 'synth';
  behavior: Behavior;
  character: string;
}

export type PlayMode = 'quantized' | 'glide';

export type ScaleId =
  | 'major_pentatonic'
  | 'minor_pentatonic'
  | 'hirajoshi'
  | 'kumoi'
  | 'suspended'
  | 'blues'
  | 'dorian'
  | 'lydian'
  | 'major'
  | 'natural_minor'
  | 'harmonic_minor'
  | 'chromatic';

export interface ScaleDef {
  id: ScaleId;
  name: string;
  shortName: string;
  intervals: number[];
}

export interface ScaleNote {
  midi: number;
  freq: number;
  label: string;
  pc: number; // pitch class 0..11
  degree: number;
  isRoot: boolean;
  zone: 'A' | 'B';
}

export interface DualScaleConfig {
  rootMidi: number; // pitch class of the key, 0 = C
  baseOctave: number; // octave of the lowest note (scientific pitch)
  octavesPerZone: 1 | 2;
  zoneAScaleId: ScaleId;
  zoneBScaleId: ScaleId;
}

export interface LiveFxParams {
  reverbMix: number; // 0..100
  echoMix: number; // 0..100
  fuzzDrive: number; // 0..100 (0 = bypassed)
  tone: number; // 0..100 -> master low-pass 400 Hz .. 18 kHz (log)
  vibratoAmount: number; // 0..100
  chorusMix: number; // 0..100
}

export type BedMode = 'off' | 'drone' | 'chords';
export type BedSound = 'strings' | 'pad' | 'organ';

export interface Scene {
  id: string;
  label: string;
  mood: string;
  instrumentA: InstrumentId;
  instrumentB: InstrumentId;
  scale: ScaleId;
  rootPc: number;
  baseOctave: number;
  playMode: PlayMode;
  bed: BedMode;
  bedSound: BedSound;
  fx: LiveFxParams;
}

export interface VoiceOptions {
  /** seconds; slow fade-in on top of the instrument's own attack */
  attack?: number;
  /** seconds; overrides the instrument's release */
  release?: number;
  /** route to the ambient bed bus instead of the main voice bus */
  bed?: boolean;
  /** linear gain multiplier for this voice */
  gain?: number;
}
