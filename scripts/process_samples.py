"""Prepare VSCO-2 CE (CC0) samples for Sonora.

For every source file:
  * mono, 44.1 kHz, trimmed to onset (3 ms pre-roll)
  * root pitch measured with pYIN (librosa) -> exact float MIDI root, so
    playback is tuned to the measured pitch, not the file name
  * equal-loudness normalisation per note (RMS of sustain / attack window)
  * sustained instruments: seamless loop made with an equal-power crossfade
  * plucked instruments: cut to a max length with an exponential fade
  * encoded to mono MP3; a TS manifest is written for the app
"""
import json, os, re, subprocess, sys, glob
import numpy as np
import soundfile as sf
import librosa

SR = 44100
# Clone https://github.com/sgossner/VSCO-2-CE and point VSCO_DIR at it.
SRC = os.environ.get('VSCO_DIR', 'VSCO-2-CE')
OUT = sys.argv[1]  # .../public/samples
MANIFEST_TS = sys.argv[2]
PC = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}


def note_to_midi(name, octave_offset=0):
    m = re.search(r'([A-G])(#|b)?(-?\d)', name)
    pc = PC[m.group(1)] + (1 if m.group(2) == '#' else -1 if m.group(2) == 'b' else 0)
    return (int(m.group(3)) + 1) * 12 + pc + octave_offset


def load_mono(path):
    x, sr = sf.read(path, always_2d=True)
    assert sr == SR, (path, sr)
    return x.mean(axis=1).astype(np.float64)


def first_above(x, rel_db=-40.0):
    thr = np.abs(x).max() * 10 ** (rel_db / 20)
    return int(np.argmax(np.abs(x) > thr))


def rms_env(x, win=0.05):
    n = int(win * SR)
    k = np.ones(n) / n
    return np.sqrt(np.convolve(x * x, k, mode='same') + 1e-20)


def measure_pitch(x, nominal):
    """Median pYIN f0 over the steady part; returns float MIDI or None."""
    seg = x[int(0.12 * SR): int(1.8 * SR)]
    if len(seg) < SR * 0.3:
        seg = x[: int(1.5 * SR)]
    fmin = max(28.0, librosa.midi_to_hz(nominal - 14))
    fmax = min(librosa.midi_to_hz(nominal + 26), SR / 2 - 1000)
    frame = 8192 if fmin < 60 else 4096
    f0, voiced, prob = librosa.pyin(seg.astype(np.float32), fmin=fmin, fmax=fmax, sr=SR,
                                    frame_length=frame)
    f = f0[voiced & (prob > 0.5)]
    if len(f) < 5:
        return None
    return float(librosa.hz_to_midi(np.median(f)))


def encode(y, path):
    tmp = path + '.wav'
    sf.write(tmp, np.clip(y, -1, 1).astype(np.float32), SR, subtype='PCM_16')
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', tmp, '-ac', '1', '-ar', str(SR),
                    '-b:a', '96k', path], check=True)
    os.remove(tmp)


def make_loop(x, attack_end, max_len=4.6, xfade_max=0.45):
    """Equal-power crossfade loop. Returns (y, loopStart, loopEnd) in samples."""
    env = rms_env(x)
    sus = env[attack_end: attack_end + int(1.5 * SR)]
    level = np.median(sus)
    # end of steady sustain: last point where envelope is still >= 60 % of level
    above = np.where(env > 0.6 * level)[0]
    sus_end = int(above[-1]) if len(above) else len(x)
    loop_end = min(sus_end - int(0.25 * SR), int(max_len * SR))
    loop_start = max(attack_end + int(0.25 * SR), loop_end - int(2.6 * SR))
    if loop_end - loop_start < int(1.0 * SR):
        raise ValueError('sustain too short for loop')
    X = int(min(xfade_max * SR, 0.33 * (loop_end - loop_start), loop_start - attack_end))
    y = x[:loop_end].copy()
    t = (np.arange(X) + 0.5) / X
    a, b = np.cos(t * np.pi / 2), np.sin(t * np.pi / 2)
    y[loop_end - X: loop_end] = x[loop_end - X: loop_end] * a + x[loop_start - X: loop_start] * b
    # Pad with the loop's own continuation so a decoder offset of a few ms
    # can never push loopEnd past the end of the decoded buffer.
    y = np.concatenate([y, x[loop_start: loop_start + 8192]])
    return y, loop_start, loop_end


def process(inst, files, kind, nominal_of, layer_of=lambda f: 0, max_pluck=4.5,
            attack_sec=0.35, gain_db=0.0):
    zones = {}
    rows = []
    for f in files:
        x = load_mono(f)
        on = max(0, first_above(x) - int(0.003 * SR))
        x = x[on:]
        x[: int(0.003 * SR)] *= np.linspace(0, 1, int(0.003 * SR))
        nominal = nominal_of(f)
        est = measure_pitch(x, nominal)
        rows.append((f, x, nominal, est, layer_of(f)))
    # instrument-wide octave offset between file names and sounding pitch (majority vote)
    offs = [int(round((est - nom) / 12)) * 12 for _, _, nom, est, _ in rows if est is not None]
    octave = max(set(offs), key=offs.count) if offs else 0
    def valid(est, nominal):
        return est is not None and abs(est - (nominal + octave)) <= 0.5
    shared = {}
    for _, _, nominal, est, _ in rows:
        if valid(est, nominal):
            shared.setdefault(nominal, []).append(est)
    for f, x, nominal, est, layer in rows:
        root = nominal + octave
        if not valid(est, nominal) and nominal in shared:
            est = float(np.median(shared[nominal]))  # tuning from the other dynamic layer
        fine = (est - root) if est is not None else None
        flag = ''
        if fine is None or abs(fine) > 0.5:
            flag = '  !! pitch check failed, using name'
            fine = 0.0
        root_f = root + fine
        if kind == 'sustain':
            attack_end = int(attack_sec * SR)
            env = rms_env(x)
            ref = np.median(env[attack_end: attack_end + int(1.2 * SR)])
            y, ls, le = make_loop(x, attack_end)
            y = y / ref * 10 ** (-20 / 20)
        else:
            n = min(len(x), int(max_pluck * SR))
            y = x[:n].copy()
            fade = int(0.6 * SR) if n > SR else int(0.15 * n)
            y[n - fade:] *= np.exp(-np.linspace(0, 6, fade))
            ref = np.sqrt(np.mean(y[: int(0.25 * SR)] ** 2))
            y = y / ref * 10 ** (-17 / 20)
            ls = le = None
        y *= 10 ** (gain_db / 20)
        peak = np.abs(y).max()
        if peak > 0.89:
            y *= 0.89 / peak
        fname = f"{inst}/{inst}_{layer}_{int(round(root_f))}.mp3"
        os.makedirs(os.path.join(OUT, inst), exist_ok=True)
        encode(y, os.path.join(OUT, fname))
        z = {'file': fname, 'root': round(root_f, 3), 'lead': first_above(y, -20.0)}
        if ls is not None:
            z['loopStart'] = round(ls / SR, 5)
            z['loopEnd'] = round(le / SR, 5)
        zones.setdefault(layer, []).append(z)
        print(f"{inst:8s} L{layer} {os.path.basename(f):38s} name={nominal:3d}{octave:+d} "
              f"est={est if est is None else round(est, 2)} root={root_f:.2f}"
              f"{'' if ls is None else f' loop={ls/SR:.2f}-{le/SR:.2f}s'}{flag}")
    layers = [sorted(zones[k], key=lambda z: z['root']) for k in sorted(zones)]
    return {'kind': kind, 'layers': layers}


def g(p):
    return sorted(glob.glob(os.path.join(SRC, p)))


def main():
    lib = {}
    # Cello section, sustain with vibrato: v1 = soft, v3 = loud
    lib['cello'] = process('cello', [f for f in g('Strings/Cello Section/susvib/*.wav') if f.endswith('_1.wav') and ('_v1_' in f or '_v3_' in f)],
                           'sustain', lambda f: note_to_midi(os.path.basename(f).split('_')[1]),
                           layer_of=lambda f: 0 if '_v1_' in f else 1)
    lib['violins'] = process('violins', g('Strings/Violin Section/susVib/*.wav'), 'sustain',
                             lambda f: note_to_midi(os.path.basename(f).split('_')[2]),
                             layer_of=lambda f: 0 if '_v1' in f else 1)
    lib['flute'] = process('flute', [f for f in g('Woodwinds/Flute/expvib/*.wav') if f.endswith('_1.wav')], 'sustain',
                           lambda f: note_to_midi(os.path.basename(f).split('_')[2]), attack_sec=0.3)
    horn = [f for f in g('Brass/F Horn/sus/*.wav') if '_v2_' in f or ('_v1_' in f and not any(
        os.path.basename(f).replace('_v1_', '_v2_') == os.path.basename(h) for h in g('Brass/F Horn/sus/*_v2_*.wav')))]
    lib['horn'] = process('horn', horn, 'sustain', lambda f: note_to_midi(os.path.basename(f).split('_')[2]),
                          attack_sec=0.4)
    lib['harp'] = process('harp', g('Strings/Harp/*.wav'), 'pluck',
                          lambda f: note_to_midi(os.path.basename(f).split('_')[1]), max_pluck=4.5)
    lib['piano'] = process('piano', g('Keys/Upright Piano/Player_dyn1_*.wav') + g('Keys/Upright Piano/Player_dyn3_*.wav'),
                           'pluck', lambda f: 21 + 2 * int(os.path.basename(f)[-7:-4]),
                           layer_of=lambda f: 0 if 'dyn1' in f else 1, max_pluck=4.5)
    lib['pizz'] = process('pizz', g('Strings/Cello Section/pizzT/*_v2_RR1.wav'), 'pluck',
                          lambda f: note_to_midi(os.path.basename(f).split('_')[1]), max_pluck=2.5)
    lib['glock'] = process('glock', g('Percussion/Glock/*.wav'), 'pluck',
                           lambda f: note_to_midi(os.path.basename(f).split('_')[2][:-4]), max_pluck=4.0,
                           gain_db=-4)
    lib['marimba'] = process('marimba', g('Percussion/Marimba/*.wav'), 'pluck',
                             lambda f: note_to_midi(os.path.basename(f).split('_')[3]), max_pluck=3.0)
    with open(MANIFEST_TS, 'w') as fh:
        fh.write('// Generated by tools/process_samples.py from VSCO-2 CE (CC0). Do not edit.\n')
        fh.write('// root = measured sounding pitch (float MIDI); lead = index of the first sample\n')
        fh.write('// above -20 dB of peak, used to compensate MP3 decoder delay; loop points in seconds.\n')
        fh.write("import type { SampleLibrary } from './sampler';\n\n")
        fh.write('export const SAMPLE_LIBRARY: SampleLibrary = ')
        fh.write(json.dumps(lib, indent=1))
        fh.write(';\n')


if __name__ == '__main__':
    main()
