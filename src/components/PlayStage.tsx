import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChordInfo } from '../audio/harmony';
import { pcHue, resolvePitchFromX } from '../audio/scales';
import { synthEngine } from '../audio/synthEngine';
import { Behavior, InstrumentDef, InstrumentId, PlayMode, ScaleNote } from '../audio/types';

interface PlayStageProps {
  notes: ScaleNote[];
  splitIndex: number;
  instrumentA: InstrumentDef;
  instrumentB: InstrumentDef;
  labelA: string;
  labelB: string;
  playMode: PlayMode;
  holdMode: boolean;
  vibratoSensitivity: number; // 0..100
  chord: ChordInfo | null;
  onGesture?: () => void;
  onActiveNoteChange?: (info: { label: string; freq: number; active: boolean }) => void;
}

interface ActivePointer {
  key: string;
  voiceId: string;
  instrumentId: InstrumentId;
  behavior: Behavior;
  x: number; // 0..1
  y: number; // 0..1, 0 = bottom
  midi: number;
  freq: number;
  noteIndex: number;
  label: string;
  zone: 'A' | 'B';
  pinned?: boolean;
  bornAt: number;
  basePressure: number;
  baseArea: number;
  lastClientX: number;
  wiggleEnergy: number;
  vibrato01: number;
}

interface Ripple {
  x: number;
  y: number;
  bornAt: number;
  hue: number;
  maxRadius: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  bornAt: number;
  hue: number;
  life: number;
}

const KEY_BINDINGS = ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', ';', "'"];
const STRUM_STAGGER_MS = 9;
const MAX_STRUM_STEP = 7;

export const PlayStage: React.FC<PlayStageProps> = ({
  notes,
  splitIndex,
  instrumentA,
  instrumentB,
  labelA,
  labelB,
  playMode,
  holdMode,
  vibratoSensitivity,
  chord,
  onGesture,
  onActiveNoteChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const pointersRef = useRef<Map<string, ActivePointer>>(new Map());
  const hoverRef = useRef({ x: 0.5, y: 0.5, inside: false });
  const ripplesRef = useRef<Ripple[]>([]);
  const particlesRef = useRef<Particle[]>([]);
  const flashRef = useRef<Map<number, number>>(new Map()); // lane -> time of last pluck
  const serialRef = useRef(0);
  const hueRef = useRef(pcHue(chord?.rootPc ?? notes[0]?.pc ?? 0));

  // Latest props for event handlers and the render loop.
  const live = useRef({ notes, splitIndex, instrumentA, instrumentB, playMode, holdMode, vibratoSensitivity, chord });
  live.current = { notes, splitIndex, instrumentA, instrumentB, playMode, holdMode, vibratoSensitivity, chord };

  const [activeLanes, setActiveLanes] = useState<number[]>([]);
  const [stageWidth, setStageWidth] = useState(600);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) setStageWidth(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const instrumentForZone = (zone: 'A' | 'B') =>
    zone === 'A' ? live.current.instrumentA : live.current.instrumentB;

  const syncUi = useCallback(() => {
    const ps = Array.from(pointersRef.current.values());
    setActiveLanes(ps.map((p) => p.noteIndex));
    const primary = ps[ps.length - 1];
    onActiveNoteChange?.(
      primary ? { label: primary.label, freq: primary.freq, active: true } : { label: '', freq: 0, active: false }
    );
  }, [onActiveNoteChange]);

  const spawnBurst = (normX: number, normYTop: number, hue: number, strength = 1) => {
    const now = performance.now();
    ripplesRef.current.push({ x: normX, y: normYTop, bornAt: now, hue, maxRadius: 70 + 60 * strength });
    if (ripplesRef.current.length > 30) ripplesRef.current.shift();
    const n = Math.round(6 + 8 * strength);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 0.02 + Math.random() * 0.07 * strength;
      particlesRef.current.push({
        x: normX,
        y: normYTop,
        vx: Math.cos(a) * sp * 0.6,
        vy: Math.sin(a) * sp - 0.05,
        bornAt: now,
        hue: hue + (Math.random() - 0.5) * 24,
        life: 700 + Math.random() * 700,
      });
    }
    if (particlesRef.current.length > 260) particlesRef.current.splice(0, particlesRef.current.length - 260);
  };

  const coords = (clientX: number, clientY: number) => {
    const el = containerRef.current;
    if (!el) return { x: 0.5, y: 0.5, yTop: 0.5 };
    const r = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    const yTop = Math.max(0, Math.min(1, (clientY - r.top) / r.height));
    return { x, y: 1 - yTop, yTop };
  };

  const pointerVibrato = (e: React.PointerEvent, p: ActivePointer): number => {
    if (live.current.vibratoSensitivity <= 0) return 0;
    const pressure = e.pressure ?? 0.5;
    const pressureDrive =
      pressure > 0 && pressure - p.basePressure > 0.06 ? Math.min(1, (pressure - p.basePressure) * 2.2) : 0;
    const area = Math.max(1, (e.width || 1) * (e.height || 1));
    const growth = area / Math.max(1, p.baseArea) - 1;
    const squash = growth > 0.12 ? Math.min(1, (growth - 0.12) * 1.4) : 0;
    return Math.max(0, Math.min(1, Math.max(pressureDrive, squash, p.wiggleEnergy, p.vibrato01 * 0.98)));
  };

  /** Plays one lane as a new plucked note (rings on after the finger moves on). */
  const pluckLane = (laneIdx: number, y: number, vib: number, delayMs: number, keepId?: string) => {
    const { notes: ns } = live.current;
    const note = ns[laneIdx];
    if (!note) return '';
    const inst = instrumentForZone(note.zone);
    const id = keepId ?? `strum-${++serialRef.current}`;
    const fire = () => {
      synthEngine.triggerVoice(id, inst.id, note.freq, y, vib);
      flashRef.current.set(laneIdx, performance.now());
      spawnBurst((laneIdx + 0.5) / ns.length, 1 - y, pcHue(note.pc), 0.55);
      // Strum notes that are not the finger's current note ring out on their own.
      if (!keepId) synthEngine.releaseVoice(id);
      else {
        const stillHeld = Array.from(pointersRef.current.values()).some((p) => p.voiceId === id);
        if (!stillHeld) synthEngine.releaseVoice(id);
      }
    };
    if (delayMs > 0) window.setTimeout(fire, delayMs);
    else fire();
    return id;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    synthEngine.ensureContext();
    onGesture?.();
    e.currentTarget.setPointerCapture(e.pointerId);
    const { notes: ns, playMode: pm, holdMode: hold } = live.current;
    const { x, y, yTop } = coords(e.clientX, e.clientY);
    hoverRef.current = { x, y, inside: true };
    const res = resolvePitchFromX(x, ns, pm);
    const note = ns[res.noteIndex];
    const inst = instrumentForZone(res.zone);
    const now = performance.now();

    // Hold mode pins sustained notes: tap to start, tap the same spot to stop.
    if (hold && inst.behavior === 'sustain') {
      for (const [k, p] of pointersRef.current) {
        if (p.pinned && Math.hypot(p.x - x, 1 - p.y - yTop) < 0.06) {
          synthEngine.releaseVoice(p.voiceId);
          pointersRef.current.delete(k);
          syncUi();
          return;
        }
      }
    }

    const key = hold && inst.behavior === 'sustain' ? `pin-${++serialRef.current}` : `ptr-${e.pointerId}`;
    const voiceId = `${key}-${++serialRef.current}`;
    const ptr: ActivePointer = {
      key,
      voiceId,
      instrumentId: inst.id,
      behavior: inst.behavior,
      x,
      y,
      midi: note?.midi ?? 60,
      freq: res.freq,
      noteIndex: res.noteIndex,
      label: res.label,
      zone: res.zone,
      pinned: key.startsWith('pin-'),
      bornAt: now,
      basePressure: e.pressure ?? 0.5,
      baseArea: Math.max(1, (e.width || 1) * (e.height || 1)),
      lastClientX: e.clientX,
      wiggleEnergy: 0,
      vibrato01: key.startsWith('pin-') ? 0.25 : 0,
    };
    pointersRef.current.set(key, ptr);
    synthEngine.triggerVoice(voiceId, inst.id, res.freq, y, ptr.vibrato01);
    flashRef.current.set(res.noteIndex, now);
    spawnBurst(x, yTop, pcHue(note?.pc ?? 0), 1);
    syncUi();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const { notes: ns, playMode: pm } = live.current;
    const { x, y } = coords(e.clientX, e.clientY);
    hoverRef.current = { x, y, inside: true };
    const p = pointersRef.current.get(`ptr-${e.pointerId}`);
    if (!p) return;

    const dx = Math.abs(e.clientX - p.lastClientX);
    p.lastClientX = e.clientX;
    p.wiggleEnergy = dx > 1.2 && dx < 28 ? Math.min(1, p.wiggleEnergy + dx * 0.035) : p.wiggleEnergy * 0.9;
    p.x = x;
    p.y = y;
    p.vibrato01 = pointerVibrato(e, p);

    const res = resolvePitchFromX(x, ns, pm);
    const laneChanged = res.noteIndex !== p.noteIndex;

    if (p.behavior === 'pluck') {
      if (laneChanged) {
        // Strum every lane crossed since the last event, in order.
        const dir = Math.sign(res.noteIndex - p.noteIndex);
        const lanes: number[] = [];
        for (let i = p.noteIndex + dir; dir > 0 ? i <= res.noteIndex : i >= res.noteIndex; i += dir) lanes.push(i);
        const picked = lanes.length > MAX_STRUM_STEP ? lanes.filter((_, i) => i % Math.ceil(lanes.length / MAX_STRUM_STEP) === 0 || i === lanes.length - 1) : lanes;
        synthEngine.releaseVoice(p.voiceId);
        const newId = `${p.key}-${++serialRef.current}`;
        p.voiceId = newId; // before plucking, so the held note is recognised as held
        picked.forEach((lane, k) => {
          const last = k === picked.length - 1;
          pluckLane(lane, y, p.vibrato01, k * STRUM_STAGGER_MS, last ? newId : undefined);
        });
        const note = ns[res.noteIndex];
        p.noteIndex = res.noteIndex;
        p.zone = res.zone;
        p.instrumentId = instrumentForZone(res.zone).id;
        p.midi = note?.midi ?? p.midi;
        p.freq = note?.freq ?? p.freq;
        p.label = note?.label ?? p.label;
        syncUi();
      } else {
        synthEngine.updateVoice(p.voiceId, p.freq, y, p.vibrato01, 0.02);
      }
      return;
    }

    // Sustained: legato inside one instrument; crossing the split hands the
    // note over to the other zone's instrument.
    const zoneInst = instrumentForZone(res.zone);
    if (zoneInst.id !== p.instrumentId) {
      synthEngine.releaseVoice(p.voiceId);
      p.voiceId = `${p.key}-${++serialRef.current}`;
      p.instrumentId = zoneInst.id;
      p.behavior = zoneInst.behavior;
      synthEngine.triggerVoice(p.voiceId, zoneInst.id, res.freq, y, p.vibrato01);
    } else {
      synthEngine.updateVoice(p.voiceId, res.freq, y, p.vibrato01, pm === 'glide' ? 0.03 : 0.045);
    }
    if (laneChanged && pm === 'quantized') {
      const note = ns[res.noteIndex];
      spawnBurst((res.noteIndex + 0.5) / ns.length, 1 - y, pcHue(note?.pc ?? 0), 0.4);
    }
    p.noteIndex = res.noteIndex;
    p.zone = res.zone;
    p.midi = ns[res.noteIndex]?.midi ?? p.midi;
    p.freq = res.freq;
    p.label = res.label;
    if (laneChanged) syncUi();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const key = `ptr-${e.pointerId}`;
    const p = pointersRef.current.get(key);
    if (p) {
      synthEngine.releaseVoice(p.voiceId);
      pointersRef.current.delete(key);
      syncUi();
    }
  };

  // Leaving Hold mode releases pinned notes.
  useEffect(() => {
    if (holdMode) return;
    let changed = false;
    for (const [k, p] of pointersRef.current) {
      if (p.pinned) {
        synthEngine.releaseVoice(p.voiceId);
        pointersRef.current.delete(k);
        changed = true;
      }
    }
    if (changed) syncUi();
  }, [holdMode, syncUi]);

  // Scale / key changes: retune held sustained notes to the new lane under the finger.
  useEffect(() => {
    for (const p of pointersRef.current.values()) {
      if (p.key.startsWith('key-') || p.behavior === 'pluck') continue;
      const res = resolvePitchFromX(p.x, notes, playMode);
      if (Math.abs(res.freq - p.freq) > 0.05) {
        p.freq = res.freq;
        p.noteIndex = res.noteIndex;
        p.label = res.label;
        synthEngine.updateVoice(p.voiceId, res.freq, p.y, p.vibrato01, 0.05);
      }
    }
    syncUi();
  }, [notes, playMode, syncUi]);

  // Computer keyboard: a s d f ... plays the right zone from its first lane.
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
      const k = e.key.toLowerCase();
      const idx = KEY_BINDINGS.indexOf(k);
      if (idx === -1) return;
      const { notes: ns, splitIndex: si } = live.current;
      const lane = Math.min(ns.length - 1, si + idx);
      const note = ns[lane];
      const key = `key-${k}`;
      if (!note || pointersRef.current.has(key)) return;
      synthEngine.ensureContext();
      onGesture?.();
      const inst = instrumentForZone(note.zone);
      const voiceId = `${key}-${++serialRef.current}`;
      pointersRef.current.set(key, {
        key,
        voiceId,
        instrumentId: inst.id,
        behavior: inst.behavior,
        x: (lane + 0.5) / ns.length,
        y: 0.6,
        midi: note.midi,
        freq: note.freq,
        noteIndex: lane,
        label: note.label,
        zone: note.zone,
        bornAt: performance.now(),
        basePressure: 0.5,
        baseArea: 1,
        lastClientX: 0,
        wiggleEnergy: 0,
        vibrato01: 0.2,
      });
      synthEngine.triggerVoice(voiceId, inst.id, note.freq, 0.6, 0.2);
      flashRef.current.set(lane, performance.now());
      spawnBurst((lane + 0.5) / ns.length, 0.4, pcHue(note.pc), 0.8);
      syncUi();
    };
    const onUp = (e: KeyboardEvent) => {
      const key = `key-${e.key.toLowerCase()}`;
      const p = pointersRef.current.get(key);
      if (p) {
        synthEngine.releaseVoice(p.voiceId);
        pointersRef.current.delete(key);
        syncUi();
      }
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
    };
  }, [onGesture, syncUi]);

  // ---- Render loop ---------------------------------------------------------
  useEffect(() => {
    let raf = 0;
    const render = (now: number) => {
      raf = requestAnimationFrame(render);
      const canvas = canvasRef.current;
      const box = containerRef.current;
      if (!canvas || !box) return;
      const { notes: ns, splitIndex: si, chord: ch, vibratoSensitivity: vs } = live.current;

      // Held sustained notes bloom into vibrato after a moment.
      for (const p of pointersRef.current.values()) {
        if (p.wiggleEnergy > 0.01) p.wiggleEnergy *= 0.94;
        if (p.behavior !== 'sustain' || vs <= 0) continue;
        const held = now - p.bornAt;
        if (held > 260) {
          const bloom = Math.min(0.45, (held - 260) / 1400);
          if (bloom - p.vibrato01 > 0.02) {
            p.vibrato01 = bloom;
            synthEngine.updateVoice(p.voiceId, p.freq, p.y, bloom, 0.03);
          }
        }
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = box.clientWidth;
      const H = box.clientHeight;
      if (!W || !H) return;
      if (canvas.width !== Math.floor(W * dpr) || canvas.height !== Math.floor(H * dpr)) {
        canvas.width = Math.floor(W * dpr);
        canvas.height = Math.floor(H * dpr);
      }
      const g = canvas.getContext('2d');
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Background follows the chord: hue glides around the colour wheel.
      const targetHue = pcHue(ch?.rootPc ?? ns[0]?.pc ?? 0);
      let dh = targetHue - hueRef.current;
      dh = ((dh + 540) % 360) - 180;
      hueRef.current = (hueRef.current + dh * 0.02 + 360) % 360;
      const hue = hueRef.current;
      g.fillStyle = '#0a0b10';
      g.fillRect(0, 0, W, H);
      const bg = g.createRadialGradient(W * 0.5, H * 1.05, 0, W * 0.5, H * 1.05, Math.max(W, H) * 0.95);
      bg.addColorStop(0, `hsla(${hue}, 55%, 32%, 0.42)`);
      bg.addColorStop(0.55, `hsla(${hue + 30}, 45%, 18%, 0.18)`);
      bg.addColorStop(1, 'hsla(0, 0%, 0%, 0)');
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);

      const n = Math.max(1, ns.length);
      const laneW = W / n;
      const chordSet = new Set(ch?.pcs ?? []);
      const breathe = 0.5 + 0.5 * Math.sin(now / 1400);
      const active = new Set<number>();
      for (const p of pointersRef.current.values()) active.add(p.noteIndex);

      for (let i = 0; i < n; i++) {
        const note = ns[i];
        if (!note) continue;
        const x0 = i * laneW;
        const h = pcHue(note.pc);
        const flash = flashRef.current.get(i);
        const flashA = flash ? Math.max(0, 1 - (now - flash) / 600) : 0;
        let a = note.isRoot ? 0.075 : 0.035;
        if (chordSet.has(note.pc)) a += 0.05 + 0.06 * breathe;
        if (active.has(i)) a = Math.max(a, 0.32);
        a = Math.max(a, flashA * 0.4);
        const lg = g.createLinearGradient(0, 0, 0, H);
        lg.addColorStop(0, `hsla(${h}, 70%, 60%, ${a * 0.25})`);
        lg.addColorStop(1, `hsla(${h}, 70%, 58%, ${a})`);
        g.fillStyle = lg;
        g.fillRect(x0, 0, laneW, H);
        if (i > 0) {
          const split = i === si;
          g.fillStyle = split ? 'rgba(255, 244, 220, 0.38)' : 'rgba(255, 255, 255, 0.045)';
          g.fillRect(Math.round(x0) - (split ? 1 : 0), 0, split ? 2 : 1, H);
        }
      }

      // Waveform, tinted with the chord colour.
      const { samples, rms, peak } = synthEngine.getWaveformAndRms();
      const cy = H * 0.46;
      const amp = 0.24 * H * Math.min(1.6, 0.5 / Math.max(peak, 0.05));
      const slices = Math.min(240, Math.max(100, Math.floor(W / 4)));
      const step = Math.floor(samples.length / slices);
      g.beginPath();
      for (let i = 0; i <= slices; i++) {
        const s = samples[Math.min(samples.length - 1, i * step)] || 0;
        const idle = rms < 0.0015 ? Math.sin(i * 0.08 + now * 0.0018) * 1.5 : 0;
        const px = (i / slices) * W;
        const py = cy - s * amp + idle;
        if (i === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.strokeStyle = `hsla(${hue}, 80%, 70%, ${rms > 0.002 ? 0.16 : 0.05})`;
      g.lineWidth = 7;
      g.stroke();
      g.strokeStyle = `hsla(${hue}, 60%, 86%, ${rms > 0.002 ? 0.7 : 0.22})`;
      g.lineWidth = 1.4;
      g.stroke();

      // Particles and ripples.
      particlesRef.current = particlesRef.current.filter((pt) => now - pt.bornAt < pt.life);
      for (const pt of particlesRef.current) {
        const t = (now - pt.bornAt) / 1000;
        const life = (now - pt.bornAt) / pt.life;
        const px = (pt.x + pt.vx * t) * W;
        const py = (pt.y + pt.vy * t - 0.02 * t * t) * H;
        g.fillStyle = `hsla(${pt.hue}, 85%, 72%, ${(1 - life) * 0.85})`;
        g.beginPath();
        g.arc(px, py, 1.2 + (1 - life) * 1.8, 0, Math.PI * 2);
        g.fill();
      }
      ripplesRef.current = ripplesRef.current.filter((r) => now - r.bornAt < 900);
      for (const r of ripplesRef.current) {
        const prog = (now - r.bornAt) / 900;
        const ease = 1 - Math.pow(1 - prog, 3);
        g.beginPath();
        g.arc(r.x * W, r.y * H, 8 + ease * r.maxRadius, 0, Math.PI * 2);
        g.strokeStyle = `hsla(${r.hue}, 85%, 70%, ${(1 - prog) * 0.6})`;
        g.lineWidth = 1.6 * (1 - prog * 0.6);
        g.stroke();
      }

      // Fingers.
      for (const p of pointersRef.current.values()) {
        const note = ns[p.noteIndex];
        const h = pcHue(note?.pc ?? 0);
        const px = p.x * W;
        const py = (1 - p.y) * H;
        const pulse = p.vibrato01 > 0.05 && vs > 0 ? Math.sin(now * 0.035) * (2 + p.vibrato01 * 6) : 0;
        const R = 28 + Math.min(40, rms * 160) + Math.abs(pulse);
        const glow = g.createRadialGradient(px, py, 2, px, py, R);
        glow.addColorStop(0, `hsla(${h}, 90%, 75%, 0.75)`);
        glow.addColorStop(0.5, `hsla(${h}, 80%, 60%, 0.18)`);
        glow.addColorStop(1, 'hsla(0,0%,0%,0)');
        g.fillStyle = glow;
        g.beginPath();
        g.arc(px, py, R, 0, Math.PI * 2);
        g.fill();
        g.beginPath();
        g.arc(px, py, p.pinned ? 6 : 4.5, 0, Math.PI * 2);
        g.fillStyle = '#fffaf0';
        g.fill();
        g.font = '600 12px "DM Sans", system-ui, sans-serif';
        g.fillStyle = 'rgba(255, 250, 240, 0.92)';
        const right = px > W - 70;
        g.textAlign = right ? 'right' : 'left';
        g.fillText(p.label, px + (right ? -20 : 20), py - 14);
      }
    };
    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, []);

  const labelStride = useMemo(() => {
    const lanePx = stageWidth / Math.max(1, notes.length);
    return lanePx >= 30 ? 1 : Math.ceil(30 / Math.max(8, lanePx));
  }, [stageWidth, notes.length]);
  const chordSet = new Set(chord?.pcs ?? []);
  const splitPct = (splitIndex / Math.max(1, notes.length)) * 100;

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={() => (hoverRef.current.inside = false)}
      onContextMenu={(e) => e.preventDefault()}
      className="play-surface relative w-full h-full flex-1 min-h-[200px] cursor-crosshair overflow-hidden bg-[#0a0b10]"
    >
      <canvas ref={canvasRef} className="block w-full h-full" />

      <div className="pointer-events-none absolute top-2 inset-x-0 flex text-[11px] tracking-wide">
        <div style={{ width: `${splitPct}%` }} className="px-3 truncate text-[#f3ead8]/70">
          {labelA}
        </div>
        <div style={{ width: `${100 - splitPct}%` }} className="px-3 truncate text-right text-[#f3ead8]/70">
          {labelB}
        </div>
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 flex bg-[#0a0b10]/80 border-t border-white/5">
        {notes.map((note, idx) => {
          const on = activeLanes.includes(idx);
          const inChord = chordSet.has(note.pc);
          const show = note.isRoot || on || idx % labelStride === 0;
          const h = pcHue(note.pc);
          return (
            <div
              key={`${note.midi}-${idx}`}
              className="flex-1 min-w-0 flex flex-col items-center justify-center overflow-hidden tabular-nums"
              style={{
                color: on ? `hsl(${h} 90% 80%)` : note.isRoot ? 'rgba(243,234,216,0.85)' : 'rgba(243,234,216,0.38)',
                background: on ? `hsla(${h}, 70%, 50%, 0.22)` : undefined,
              }}
            >
              {show && <span className="text-[10px] leading-none font-medium">{note.label}</span>}
              <span
                className="mt-[3px] h-[3px] w-[3px] rounded-full"
                style={{ background: inChord ? `hsl(${h} 80% 70%)` : 'transparent' }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
};
