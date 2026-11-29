import { ArrowLeftRight, Maximize2, Minimize2, SlidersHorizontal, Volume2, VolumeX } from 'lucide-react';
import { type CSSProperties, useCallback, useEffect, useMemo, useState } from 'react';
import { ambience, ChordInfo } from './audio/harmony';
import { DEFAULT_LIVE_FX, INSTRUMENT_BY_ID, INSTRUMENTS, isSampled, SCENES } from './audio/instruments';
import { buildDualScaleNotes, laneCount, NOTE_NAMES, pcHue, SCALE_BY_ID, SCALES } from './audio/scales';
import { synthEngine } from './audio/synthEngine';
import {
  BedMode,
  BedSound,
  InstrumentId,
  LiveFxParams,
  PlayMode,
  SampledInstrumentId,
  Scene,
  ScaleId,
} from './audio/types';
import { PlayStage } from './components/PlayStage';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { RotaryKnob } from './components/RotaryKnob';

type OctaveMode = 'auto' | 1 | 2;

interface Settings {
  sceneId: string;
  instA: InstrumentId;
  instB: InstrumentId;
  scaleA: ScaleId;
  scaleB: ScaleId;
  splitScales: boolean;
  keyPc: number;
  baseOctave: number;
  octaveMode: OctaveMode;
  playMode: PlayMode;
  bed: BedMode;
  bedSound: BedSound;
  fx: LiveFxParams;
}

const STORAGE_KEY = 'sonora.settings.v2';

const fromScene = (s: Scene): Settings => ({
  sceneId: s.id,
  instA: s.instrumentA,
  instB: s.instrumentB,
  scaleA: s.scale,
  scaleB: s.scale,
  splitScales: false,
  keyPc: s.rootPc,
  baseOctave: s.baseOctave,
  octaveMode: 'auto',
  playMode: s.playMode,
  bed: s.bed,
  bedSound: s.bedSound,
  fx: { ...s.fx },
});

function loadSettings(): Settings {
  const base = fromScene(SCENES[0]);
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const s = { ...base, ...JSON.parse(raw) } as Settings;
    // Discard anything that no longer exists.
    if (!INSTRUMENT_BY_ID[s.instA] || !INSTRUMENT_BY_ID[s.instB] || !SCALE_BY_ID[s.scaleA] || !SCALE_BY_ID[s.scaleB]) return base;
    s.fx = { ...DEFAULT_LIVE_FX, ...s.fx };
    return s;
  } catch {
    return base;
  }
}

function useViewport() {
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const update = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);
  return { ...size, landscapePhone: size.w > size.h && size.h <= 540, narrow: size.w < 768 };
}

export default function App() {
  const vp = useViewport();
  const [st, setSt] = useState<Settings>(loadSettings);
  const [muted, setMuted] = useState(false);
  const [holdMode, setHoldMode] = useState(false);
  const [panelOpen, setPanelOpen] = useState(() => window.innerWidth >= 1024);
  const [fullscreen, setFullscreen] = useState(false);
  const [chord, setChord] = useState<ChordInfo | null>(null);
  const [readout, setReadout] = useState({ label: '', freq: 0, active: false });
  const [, setLoadTick] = useState(0);
  const [audioOn, setAudioOn] = useState(() => synthEngine.isRunning());

  const update = useCallback((patch: Partial<Settings>, keepScene = false) => {
    setSt((prev) => ({ ...prev, ...patch, sceneId: keepScene ? prev.sceneId : '' }));
  }, []);

  // Persist.
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(st));
    } catch {
      /* storage unavailable */
    }
  }, [st]);

  // Audio wiring.
  useEffect(() => synthEngine.samples.subscribe(() => setLoadTick((t) => t + 1)), []);
  useEffect(() => ambience.subscribe(setChord), []);
  useEffect(
    () =>
      synthEngine.onStateChange((running) => {
        setAudioOn(running);
        if (running) ambience.kick();
      }),
    []
  );
  useEffect(() => {
    synthEngine.applyLiveFx(st.fx);
  }, [st.fx]);
  useEffect(() => {
    void synthEngine.preload(st.instA);
    void synthEngine.preload(st.instB);
  }, [st.instA, st.instB]);
  useEffect(() => {
    ambience.configure({ mode: st.bed, sound: st.bedSound, keyPc: st.keyPc, scaleId: st.scaleA });
  }, [st.bed, st.bedSound, st.keyPc, st.scaleA]);
  useEffect(() => {
    const onFs = () => {
      if (!document.fullscreenElement) setFullscreen(false);
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const scaleB = st.splitScales ? st.scaleB : st.scaleA;

  // Octaves per zone: as many as keep lanes at least ~34 px wide.
  const surfaceWidth = vp.landscapePhone && panelOpen && !fullscreen ? vp.w - 236 : vp.w;
  const octavesPerZone: 1 | 2 = useMemo(() => {
    if (st.octaveMode !== 'auto') return st.octaveMode;
    const lanes2 = laneCount({ zoneAScaleId: st.scaleA, zoneBScaleId: scaleB }, 2);
    return surfaceWidth / lanes2 >= 34 ? 2 : 1;
  }, [st.octaveMode, st.scaleA, scaleB, surfaceWidth]);

  const { notes, splitIndex } = useMemo(
    () =>
      buildDualScaleNotes({
        rootMidi: st.keyPc,
        baseOctave: st.baseOctave + (octavesPerZone === 1 ? 1 : 0),
        octavesPerZone,
        zoneAScaleId: st.scaleA,
        zoneBScaleId: scaleB,
      }),
    [st.keyPc, st.baseOctave, octavesPerZone, st.scaleA, scaleB]
  );

  const instA = INSTRUMENT_BY_ID[st.instA];
  const instB = INSTRUMENT_BY_ID[st.instB];
  const loadLabel = (id: InstrumentId) => {
    if (!isSampled(id)) return '';
    const s = synthEngine.samples.getState(id as SampledInstrumentId);
    return s === 'loading' ? ' · ładuję…' : s === 'error' ? ' · brak próbek' : '';
  };
  const hue = pcHue(chord?.rootPc ?? st.keyPc);
  const accent = `hsl(${hue} 70% 68%)`;

  const handleGesture = useCallback(() => ambience.kick(), []);

  // Phones only unlock audio on a completed tap (click), not on touch-down.
  const start = async () => {
    const ok = await synthEngine.unlock();
    setAudioOn(ok);
    if (ok) ambience.kick();
  };

  const startOverlay = !audioOn && (
    <div className="absolute inset-0 z-40 flex items-center justify-center bg-[#0a0b10]/80 backdrop-blur-sm p-6">
      <div className="max-w-[420px] text-center">
        <h1 className="font-display italic text-[52px] leading-none text-[#fffaf0]">Sonora</h1>
        <p className="mt-3 text-[16px] text-[#f3ead8]/80" style={{ textWrap: 'balance' }}>
          Instrument, na którym nie da się zagrać fałszywej nuty.
        </p>
        <ul className="mt-5 space-y-1.5 text-[14px] text-[#f3ead8]/60 text-left inline-block">
          <li>Lewa strona gra niżej, prawa wyżej.</li>
          <li>Wyżej na płycie znaczy głośniej i jaśniej.</li>
          <li>Przeciągnij palcem po harfie: glissando.</li>
          <li>Kołysz palcem, a dźwięk zadrży (wibrato).</li>
        </ul>
        <button
          type="button"
          onClick={start}
          className="mt-6 min-h-[52px] px-8 rounded-2xl text-[17px] font-semibold text-[#0a0b10] transition-transform active:scale-[0.98]"
          style={{ background: accent }}
        >
          Zacznij grać
        </button>
      </div>
    </div>
  );

  const toggleMute = () => {
    synthEngine.setMuted(!muted);
    setMuted(!muted);
  };

  const toggleFullscreen = async () => {
    const next = !fullscreen;
    setFullscreen(next);
    try {
      if (next && !document.fullscreenElement) await document.documentElement.requestFullscreen?.();
      if (!next && document.fullscreenElement) await document.exitFullscreen?.();
    } catch {
      /* sandboxed frame: the immersive layout still applies */
    }
  };

  const applyScene = (s: Scene) => {
    synthEngine.panic();
    setSt((prev) => ({ ...fromScene(s), octaveMode: prev.octaveMode }));
  };

  // ---------------------------------------------------------------- pieces
  const btn = 'min-h-[40px] min-w-[40px] px-3 rounded-xl border text-[13px] font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap';
  const btnIdle = 'border-white/10 bg-white/[0.04] text-[#f3ead8]/85 hover:bg-white/[0.08]';
  const btnOn = 'border-[color:var(--accent)] bg-[color:var(--accent)]/15 text-[#fffaf0]';

  const sceneStrip = (
    <nav aria-label="Nastroje" className="chip-scroll flex gap-2 overflow-x-auto px-3 py-2">
      {SCENES.map((s) => {
        const on = st.sceneId === s.id;
        const h = pcHue(s.rootPc);
        return (
          <button
            key={s.id}
            type="button"
            onClick={() => applyScene(s)}
            className={`shrink-0 text-left rounded-xl border px-3 py-1.5 transition-colors ${
              on ? 'bg-white/[0.09]' : 'bg-white/[0.03] border-white/10 hover:bg-white/[0.07]'
            }`}
            style={{ borderColor: on ? `hsl(${h} 70% 62%)` : undefined, scrollSnapAlign: 'start' }}
          >
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full" style={{ background: `hsl(${h} 70% 62%)` }} />
              <span className="font-display text-[19px] leading-none text-[#fffaf0]">{s.label}</span>
            </span>
            <span className="mood block text-[11px] text-[#f3ead8]/55 mt-0.5">{s.mood}</span>
          </button>
        );
      })}
    </nav>
  );

  const instrumentSelect = (side: 'A' | 'B') => {
    const value = side === 'A' ? st.instA : st.instB;
    return (
      <label className="flex-1 min-w-0 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-1.5">
        <span className="block text-[11px] text-[#f3ead8]/55">{side === 'A' ? 'Lewa ręka (niżej)' : 'Prawa ręka (wyżej)'}</span>
        <select
          className="ctl-select font-medium"
          value={value}
          onChange={(e) => update(side === 'A' ? { instA: e.target.value as InstrumentId } : { instB: e.target.value as InstrumentId })}
        >
          <optgroup label="Orkiestra (nagrania)">
            {INSTRUMENTS.filter((i) => i.group === 'orchestra').map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </optgroup>
          <optgroup label="Syntezatory">
            {INSTRUMENTS.filter((i) => i.group === 'synth').map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </optgroup>
        </select>
        <span className="block text-[11px] text-[#f3ead8]/45 truncate">{INSTRUMENT_BY_ID[value].character}</span>
      </label>
    );
  };

  const segmented = <T extends string | number>(
    label: string,
    value: T,
    options: { v: T; label: string }[],
    onPick: (v: T) => void
  ) => (
    <div className="min-w-0">
      <span className="block text-[11px] text-[#f3ead8]/55 mb-1">{label}</span>
      <div className="flex rounded-xl border border-white/10 bg-white/[0.03] p-0.5">
        {options.map((o) => (
          <button
            key={String(o.v)}
            type="button"
            onClick={() => onPick(o.v)}
            className={`flex-1 min-h-[36px] px-2 rounded-[10px] text-[13px] transition-colors ${
              value === o.v ? 'bg-white/[0.12] text-[#fffaf0] font-semibold' : 'text-[#f3ead8]/65 hover:text-[#fffaf0]'
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );

  const fieldSelect = (label: string, value: string | number, onChange: (v: string) => void, options: { v: string | number; label: string }[]) => (
    <label className="min-w-0 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-1.5 block">
      <span className="block text-[11px] text-[#f3ead8]/55">{label}</span>
      <select className="ctl-select font-medium" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.v} value={o.v}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );

  const knobs = (
    <div className="grid grid-cols-6 gap-1 place-items-center">
      {(
        [
          ['reverbMix', 'Pogłos'],
          ['echoMix', 'Echo'],
          ['chorusMix', 'Chorus'],
          ['tone', 'Barwa'],
          ['vibratoAmount', 'Wibrato'],
          ['fuzzDrive', 'Fuzz'],
        ] as [keyof LiveFxParams, string][]
      ).map(([k, label]) => (
        <RotaryKnob
          key={k}
          size="xs"
          label={label}
          value={st.fx[k]}
          min={0}
          max={100}
          defaultValue={DEFAULT_LIVE_FX[k]}
          accentColor={accent}
          formatValue={(v) => (k === 'fuzzDrive' && v <= 2 ? 'wył.' : `${Math.round(v)}`)}
          onChange={(v) => setSt((p) => ({ ...p, sceneId: '', fx: { ...p.fx, [k]: v } }))}
        />
      ))}
    </div>
  );

  const scaleOptions = SCALES.map((s) => ({ v: s.id, label: s.name }));
  const panel = (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex items-stretch gap-2">
        {instrumentSelect('A')}
        <button
          type="button"
          aria-label="Zamień instrumenty stronami"
          title="Zamień strony"
          onClick={() => update({ instA: st.instB, instB: st.instA })}
          className={`${btn} ${btnIdle} self-center px-2`}
        >
          <ArrowLeftRight className="w-4 h-4" />
        </button>
        {instrumentSelect('B')}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        {fieldSelect(st.splitScales ? 'Skala lewa' : 'Skala', st.scaleA, (v) => update({ scaleA: v as ScaleId }), scaleOptions)}
        {st.splitScales && fieldSelect('Skala prawa', st.scaleB, (v) => update({ scaleB: v as ScaleId }), scaleOptions)}
        {fieldSelect('Tonacja', st.keyPc, (v) => update({ keyPc: Number(v) }), NOTE_NAMES.map((n, i) => ({ v: i, label: n })))}
        <div className="min-w-0">
          <span className="block text-[11px] text-[#f3ead8]/55 mb-1">Rejestr</span>
          <div className="flex rounded-xl border border-white/10 bg-white/[0.03] p-0.5">
            <button type="button" className="flex-1 min-h-[36px] rounded-[10px] text-[15px] hover:bg-white/10" onClick={() => update({ baseOctave: Math.max(1, st.baseOctave - 1) }, true)} aria-label="Niżej">
              −
            </button>
            <span className="flex-1 min-h-[36px] flex items-center justify-center text-[13px] tabular-nums">{notes[0]?.label}</span>
            <button type="button" className="flex-1 min-h-[36px] rounded-[10px] text-[15px] hover:bg-white/10" onClick={() => update({ baseOctave: Math.min(4, st.baseOctave + 1) }, true)} aria-label="Wyżej">
              +
            </button>
          </div>
        </div>
        {segmented<OctaveMode>('Zakres', st.octaveMode, [
          { v: 'auto', label: 'Auto' },
          { v: 1, label: '2 okt' },
          { v: 2, label: '4 okt' },
        ], (v) => update({ octaveMode: v }, true))}
        {segmented<PlayMode>('Ruch palca', st.playMode, [
          { v: 'quantized', label: 'Nuty' },
          { v: 'glide', label: 'Płynnie' },
        ], (v) => update({ playMode: v }))}
        {segmented<BedMode>('Tło', st.bed, [
          { v: 'off', label: 'Cisza' },
          { v: 'drone', label: 'Burdon' },
          { v: 'chords', label: 'Akordy' },
        ], (v) => update({ bed: v }))}
        {segmented<BedSound>('Brzmienie tła', st.bedSound, [
          { v: 'strings', label: 'Smyczki' },
          { v: 'pad', label: 'Pad' },
          { v: 'organ', label: 'Organy' },
        ], (v) => update({ bedSound: v }))}
        <label className="flex items-center gap-2 text-[13px] text-[#f3ead8]/75 min-h-[40px] self-end">
          <input
            type="checkbox"
            className="w-4 h-4 accent-[color:var(--accent)]"
            checked={st.splitScales}
            onChange={(e) => update({ splitScales: e.target.checked, scaleB: st.scaleA })}
          />
          Inna skala po prawej
        </label>
      </div>

      {knobs}

      <p className="text-[11px] leading-snug text-[#f3ead8]/40">
        Nagrania: VSCO‑2 Community Edition, Versilian Studios (CC0); pianino: Simon Dalzell / Ivy Audio. Tło gra akordy dobrane tak, by żaden dźwięk skali z nimi nie zgrzytał.
      </p>
    </div>
  );

  const chordChip = (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-[#f3ead8]/80 tabular-nums truncate">
      <span className="w-2 h-2 rounded-full shrink-0" style={{ background: accent }} />
      {readout.active ? `${readout.label}` : chord ? chord.name : `${NOTE_NAMES[st.keyPc]} ${SCALE_BY_ID[st.scaleA].shortName.toLowerCase()}`}
    </span>
  );

  const header = (
    <header className="shrink-0 h-12 px-3 flex items-center justify-between gap-2 border-b border-white/[0.06] bg-[#0d0e14]">
      <div className="flex items-center gap-3 min-w-0">
        <span className="font-display italic text-[26px] leading-none text-[#fffaf0]">Sonora</span>
        {chordChip}
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button type="button" onClick={() => setHoldMode((h) => !h)} className={`${btn} ${holdMode ? btnOn : btnIdle}`} title="Hold: dotknij, by zostawić dźwięk; dotknij go znowu, by zgasić">
          Hold
        </button>
        <button type="button" onClick={toggleMute} aria-label={muted ? 'Włącz dźwięk' : 'Wycisz'} className={`${btn} ${muted ? btnOn : btnIdle}`}>
          {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
        </button>
        {!fullscreen && (
          <button type="button" onClick={() => setPanelOpen((o) => !o)} aria-expanded={panelOpen} className={`${btn} ${panelOpen ? btnOn : btnIdle}`}>
            <SlidersHorizontal className="w-4 h-4" />
            <span className="hidden sm:inline">Studio</span>
          </button>
        )}
        {!fullscreen && <PWAInstallButton compact />}
        <button type="button" onClick={toggleFullscreen} aria-label={fullscreen ? 'Wyjdź z pełnego ekranu' : 'Pełny ekran'} className={`${btn} ${btnIdle}`}>
          {fullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
        </button>
      </div>
    </header>
  );

  const stage = (
    <PlayStage
      notes={notes}
      splitIndex={splitIndex}
      instrumentA={instA}
      instrumentB={instB}
      labelA={`${instA.name}${loadLabel(instA.id)}`}
      labelB={`${instB.name}${loadLabel(instB.id)}`}
      playMode={st.playMode}
      holdMode={holdMode}
      vibratoSensitivity={st.fx.vibratoAmount}
      chord={chord}
      onGesture={handleGesture}
      onActiveNoteChange={setReadout}
    />
  );

  const rootStyle = { ['--accent' as string]: accent } as CSSProperties;

  if (fullscreen) {
    return (
      <div style={rootStyle} className="h-[100dvh] w-screen overflow-hidden flex flex-col bg-[#0a0b10]">
        {header}
        <main className="relative flex-1 min-h-0 flex flex-col">
          {stage}
          {startOverlay}
        </main>
      </div>
    );
  }

  if (vp.landscapePhone) {
    return (
      <div style={rootStyle} className="h-[100dvh] w-screen overflow-hidden flex flex-col bg-[#0a0b10]">
        {header}
        <OfflineIndicator />
        <div className="shrink-0 border-b border-white/[0.06] bg-[#0d0e14] [&_nav]:py-1.5 [&_.mood]:hidden">{sceneStrip}</div>
        <div className="flex-1 min-h-0 flex">
          {panelOpen && (
            <aside className="w-[236px] shrink-0 overflow-y-auto studio-scroll border-r border-white/[0.06] bg-[#0d0e14]">
              {panel}
            </aside>
          )}
          <main className="relative flex-1 min-w-0 flex flex-col">
            {stage}
            {startOverlay}
          </main>
        </div>
      </div>
    );
  }

  return (
    <div style={rootStyle} className="h-[100dvh] w-full overflow-hidden flex flex-col bg-[#0a0b10]">
      {header}
      <OfflineIndicator />
      <div className="shrink-0 border-b border-white/[0.06] bg-[#0d0e14]">{sceneStrip}</div>
      {panelOpen && (
        <section aria-label="Studio" className="shrink-0 max-h-[46dvh] overflow-y-auto studio-scroll border-b border-white/[0.06] bg-[#0d0e14]">
          <div className="max-w-[1100px] mx-auto">{panel}</div>
        </section>
      )}
      <main className="relative flex-1 min-h-0 flex flex-col">
        {stage}
        {startOverlay}
      </main>
    </div>
  );
}
