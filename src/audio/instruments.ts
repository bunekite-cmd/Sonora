import { InstrumentDef, InstrumentId, LiveFxParams, Scene } from './types';

export const INSTRUMENTS: InstrumentDef[] = [
  // Real recordings: Versilian Studios VSCO-2 Community Edition (CC0)
  { id: 'cello', name: 'Wiolonczele', shortName: 'Wiolonczele', group: 'orchestra', behavior: 'sustain', character: 'Sekcja wiolonczel, smyczek z vibrato' },
  { id: 'violins', name: 'Skrzypce', shortName: 'Skrzypce', group: 'orchestra', behavior: 'sustain', character: 'Sekcja skrzypiec, smyczek z vibrato' },
  { id: 'horn', name: 'Waltornia', shortName: 'Waltornia', group: 'orchestra', behavior: 'sustain', character: 'Ciepły, szlachetny róg' },
  { id: 'flute', name: 'Flet', shortName: 'Flet', group: 'orchestra', behavior: 'sustain', character: 'Flet poprzeczny z vibrato' },
  { id: 'harp', name: 'Harfa', shortName: 'Harfa', group: 'orchestra', behavior: 'pluck', character: 'Przeciągnij palcem: glissando' },
  { id: 'piano', name: 'Fortepian', shortName: 'Fortepian', group: 'orchestra', behavior: 'pluck', character: 'Pianino, dwie warstwy dynamiki' },
  { id: 'pizz', name: 'Pizzicato', shortName: 'Pizzicato', group: 'orchestra', behavior: 'pluck', character: 'Szarpane wiolonczele' },
  { id: 'marimba', name: 'Marimba', shortName: 'Marimba', group: 'orchestra', behavior: 'pluck', character: 'Drewniane sztabki' },
  { id: 'glock', name: 'Dzwonki', shortName: 'Dzwonki', group: 'orchestra', behavior: 'pluck', character: 'Glockenspiel, kryształowy' },
  // Synthesis
  { id: 'handpan', name: 'Handpan', shortName: 'Handpan', group: 'synth', behavior: 'pluck', character: 'Stalowy bęben melodyczny' },
  { id: 'bell', name: 'Dzwon FM', shortName: 'Dzwon FM', group: 'synth', behavior: 'pluck', character: 'Szklany dzwon FM' },
  { id: 'koto', name: 'Koto', shortName: 'Koto', group: 'synth', behavior: 'pluck', character: 'Szarpana struna' },
  { id: 'pad', name: 'Pad', shortName: 'Pad', group: 'synth', behavior: 'sustain', character: 'Miękka, analogowa plama' },
  { id: 'orchestra', name: 'Smyczki synt.', shortName: 'Smyczki S', group: 'synth', behavior: 'sustain', character: 'Syntetyczna orkiestra' },
  { id: 'theremin', name: 'Theremin', shortName: 'Theremin', group: 'synth', behavior: 'sustain', character: 'Płynny sinus' },
  { id: 'organ', name: 'Organy', shortName: 'Organy', group: 'synth', behavior: 'sustain', character: 'Addytywne organy' },
  { id: 'acid', name: 'Acid 303', shortName: 'Acid', group: 'synth', behavior: 'sustain', character: 'Rezonansowy lead' },
  { id: 'chiptune', name: '8-bit', shortName: '8-bit', group: 'synth', behavior: 'sustain', character: 'Fala prostokątna' },
  { id: 'sub', name: 'Sub bas', shortName: 'Sub bas', group: 'synth', behavior: 'sustain', character: 'Głęboki bas' },
];

export const INSTRUMENT_BY_ID = Object.fromEntries(
  INSTRUMENTS.map((i) => [i.id, i])
) as Record<InstrumentId, InstrumentDef>;

const SAMPLED = new Set<InstrumentId>(['cello', 'violins', 'horn', 'flute', 'harp', 'piano', 'pizz', 'marimba', 'glock']);
export const isSampled = (id: InstrumentId) => SAMPLED.has(id);

const fx = (reverbMix: number, echoMix: number, chorusMix: number, tone: number, vibratoAmount: number, fuzzDrive = 0): LiveFxParams => ({
  reverbMix,
  echoMix,
  chorusMix,
  tone,
  vibratoAmount,
  fuzzDrive,
});

export const SCENES: Scene[] = [
  { id: 'swit', label: 'Świt', mood: 'jasno i spokojnie', instrumentA: 'cello', instrumentB: 'harp', scale: 'major_pentatonic', rootPc: 2, baseOctave: 2, playMode: 'quantized', bed: 'chords', bedSound: 'strings', fx: fx(58, 20, 10, 90, 45) },
  { id: 'kino', label: 'Kino', mood: 'epicko, molowo', instrumentA: 'cello', instrumentB: 'violins', scale: 'minor_pentatonic', rootPc: 2, baseOctave: 2, playMode: 'quantized', bed: 'chords', bedSound: 'strings', fx: fx(66, 16, 12, 92, 50) },
  { id: 'kioto', label: 'Kioto nocą', mood: 'mrocznie, japońsko', instrumentA: 'harp', instrumentB: 'flute', scale: 'hirajoshi', rootPc: 4, baseOctave: 2, playMode: 'quantized', bed: 'chords', bedSound: 'pad', fx: fx(70, 34, 18, 82, 55) },
  { id: 'kolysanka', label: 'Kołysanka', mood: 'miękko i ciepło', instrumentA: 'piano', instrumentB: 'glock', scale: 'major_pentatonic', rootPc: 5, baseOctave: 3, playMode: 'quantized', bed: 'drone', bedSound: 'pad', fx: fx(55, 24, 0, 84, 30) },
  { id: 'bohater', label: 'Bohater', mood: 'szeroko, celtycko', instrumentA: 'horn', instrumentB: 'violins', scale: 'suspended', rootPc: 2, baseOctave: 2, playMode: 'quantized', bed: 'chords', bedSound: 'strings', fx: fx(62, 14, 10, 90, 45) },
  { id: 'wyspa', label: 'Wyspa', mood: 'lekko, drewnianie', instrumentA: 'pizz', instrumentB: 'marimba', scale: 'major_pentatonic', rootPc: 7, baseOctave: 2, playMode: 'quantized', bed: 'chords', bedSound: 'pad', fx: fx(36, 30, 0, 92, 30) },
  { id: 'kosmos', label: 'Kosmos', mood: 'eterycznie', instrumentA: 'pad', instrumentB: 'bell', scale: 'lydian', rootPc: 0, baseOctave: 2, playMode: 'quantized', bed: 'chords', bedSound: 'pad', fx: fx(78, 46, 45, 80, 60) },
  { id: 'handpan', label: 'Handpan', mood: 'medytacyjnie', instrumentA: 'handpan', instrumentB: 'handpan', scale: 'kumoi', rootPc: 2, baseOctave: 2, playMode: 'quantized', bed: 'drone', bedSound: 'pad', fx: fx(60, 30, 15, 86, 45) },
  { id: 'blues', label: 'Blues nocą', mood: 'zadymiony klub', instrumentA: 'pizz', instrumentB: 'piano', scale: 'blues', rootPc: 9, baseOctave: 2, playMode: 'quantized', bed: 'drone', bedSound: 'organ', fx: fx(40, 18, 0, 86, 40) },
];

export const DEFAULT_LIVE_FX: LiveFxParams = { ...SCENES[0].fx };
