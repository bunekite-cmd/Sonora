import { DualScaleConfig, ScaleDef, ScaleNote } from './types';

export const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const;

export const SCALES: ScaleDef[] = [
  { id: 'major_pentatonic', name: 'Pentatonika durowa', shortName: 'Pentatonika dur', intervals: [0, 2, 4, 7, 9] },
  { id: 'minor_pentatonic', name: 'Pentatonika molowa', shortName: 'Pentatonika mol', intervals: [0, 3, 5, 7, 10] },
  { id: 'hirajoshi', name: 'Hirajoshi (japońska, mroczna)', shortName: 'Japońska', intervals: [0, 2, 3, 7, 8] },
  { id: 'kumoi', name: 'Kumoi (japońska, jasna)', shortName: 'Kumoi', intervals: [0, 2, 3, 7, 9] },
  { id: 'suspended', name: 'Celtycka (zawieszona)', shortName: 'Celtycka', intervals: [0, 2, 5, 7, 10] },
  { id: 'blues', name: 'Bluesowa', shortName: 'Bluesowa', intervals: [0, 3, 5, 6, 7, 10] },
  { id: 'dorian', name: 'Dorycka', shortName: 'Dorycka', intervals: [0, 2, 3, 5, 7, 9, 10] },
  { id: 'lydian', name: 'Lidyjska', shortName: 'Lidyjska', intervals: [0, 2, 4, 6, 7, 9, 11] },
  { id: 'major', name: 'Durowa', shortName: 'Durowa', intervals: [0, 2, 4, 5, 7, 9, 11] },
  { id: 'natural_minor', name: 'Molowa', shortName: 'Molowa', intervals: [0, 2, 3, 5, 7, 8, 10] },
  { id: 'harmonic_minor', name: 'Molowa harmoniczna', shortName: 'Harmoniczna', intervals: [0, 2, 3, 5, 7, 8, 11] },
  { id: 'chromatic', name: 'Chromatyczna (wszystko, także zgrzyty)', shortName: 'Chromatyczna', intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
];

export const SCALE_BY_ID = Object.fromEntries(SCALES.map((s) => [s.id, s])) as Record<ScaleDef['id'], ScaleDef>;

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToLabel(midi: number): string {
  const rounded = Math.round(midi);
  const noteName = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${noteName}${octave}`;
}

/** Number of lanes for a layout, so the UI can pick octaves that stay playable. */
export function laneCount(config: Pick<DualScaleConfig, 'zoneAScaleId' | 'zoneBScaleId'>, octavesPerZone: 1 | 2): number {
  return (SCALE_BY_ID[config.zoneAScaleId].intervals.length + SCALE_BY_ID[config.zoneBScaleId].intervals.length) * octavesPerZone + 1;
}

export function buildDualScaleNotes(config: DualScaleConfig): {
  notes: ScaleNote[];
  splitIndex: number;
} {
  const scaleA = SCALE_BY_ID[config.zoneAScaleId] ?? SCALES[0];
  const scaleB = SCALE_BY_ID[config.zoneBScaleId] ?? SCALES[0];

  const notes: ScaleNote[] = [];
  const startMidiA = (config.baseOctave + 1) * 12 + config.rootMidi;
  const push = (midi: number, degree: number, zone: 'A' | 'B') =>
    notes.push({
      midi,
      freq: midiToFreq(midi),
      label: midiToLabel(midi),
      pc: ((midi % 12) + 12) % 12,
      degree,
      isRoot: degree === 0,
      zone,
    });

  for (let oct = 0; oct < config.octavesPerZone; oct++) {
    scaleA.intervals.forEach((iv, deg) => push(startMidiA + oct * 12 + iv, deg, 'A'));
  }
  const splitIndex = notes.length;
  const startMidiB = startMidiA + config.octavesPerZone * 12;
  for (let oct = 0; oct < config.octavesPerZone; oct++) {
    scaleB.intervals.forEach((iv, deg) => push(startMidiB + oct * 12 + iv, deg, 'B'));
  }
  push(startMidiB + config.octavesPerZone * 12, 0, 'B');

  return { notes, splitIndex };
}

export function resolvePitchFromX(
  normX: number,
  notes: ScaleNote[],
  mode: 'quantized' | 'glide'
): { freq: number; noteIndex: number; label: string; zone: 'A' | 'B' } {
  const clamped = Math.max(0, Math.min(0.9999, normX));
  if (notes.length === 0) {
    return { freq: 220, noteIndex: 0, label: 'A3', zone: 'A' };
  }

  if (mode === 'quantized') {
    const idx = Math.min(notes.length - 1, Math.floor(clamped * notes.length));
    const note = notes[idx];
    return { freq: note.freq, noteIndex: idx, label: note.label, zone: note.zone };
  }

  // Glide: lane centres are exact scale notes, pitch slides linearly in between.
  const pos = Math.max(0, Math.min(notes.length - 1, clamped * notes.length - 0.5));
  const lowIdx = Math.floor(pos);
  const highIdx = Math.min(notes.length - 1, lowIdx + 1);
  const frac = pos - lowIdx;
  const continuousMidi = notes[lowIdx].midi + frac * (notes[highIdx].midi - notes[lowIdx].midi);
  const nearestIdx = Math.min(notes.length - 1, Math.floor(clamped * notes.length));
  return {
    freq: midiToFreq(continuousMidi),
    noteIndex: nearestIdx,
    label: midiToLabel(continuousMidi),
    zone: notes[nearestIdx].zone,
  };
}

/**
 * Pitch-class colour: hues follow the circle of fifths, so notes that sound
 * close (a fifth apart) also look close. Returns an HSL hue in degrees.
 */
export function pcHue(pc: number): number {
  const fifthsIndex = (pc * 7) % 12; // C=0, G=1, D=2, A=3 ...
  return (fifthsIndex * 30 + 48) % 360; // C = warm yellow, G = orange-gold ...
}
