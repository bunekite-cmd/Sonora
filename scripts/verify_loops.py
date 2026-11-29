import json, re, subprocess, numpy as np, sys
src = open(sys.argv[1]).read()
lib = json.loads(src[src.index('SampleLibrary = ')+16: src.rindex(';')])
base = sys.argv[2]
def decode(p):
    raw = subprocess.run(['ffmpeg','-loglevel','error','-i',p,'-f','f32le','-ac','1','-ar','44100','-'],capture_output=True,check=True).stdout
    return np.frombuffer(raw, dtype=np.float32)
def lead(x): return int(np.argmax(np.abs(x) > np.abs(x).max()*10**(-20/20)))
worst=[]; shifts=set()
for inst, d in lib.items():
    for layer in d['layers']:
        for z in layer:
            y = decode(f"{base}/{z['file']}")
            sh = lead(y) - z['lead']; shifts.add(sh)
            if 'loopStart' not in z: continue
            ls = int(round(z['loopStart']*44100))+sh; le = int(round(z['loopEnd']*44100))+sh
            d1 = np.abs(np.diff(y[ls:le]))
            jump = abs(float(y[ls]) - float(y[le-1]))
            ratio = jump / (np.percentile(d1, 90)+1e-9)
            r1 = np.sqrt(np.mean(y[le-2205:le]**2)); r2 = np.sqrt(np.mean(y[ls:ls+2205]**2))
            worst.append((ratio, 20*np.log10(r2/r1), z['file']))
worst.sort(reverse=True)
print('decoder lead shifts (samples):', sorted(shifts))
print('max jump/p90-step ratio, level step dB, file:')
for w in worst[:6]: print(f"  {w[0]:.2f}  {w[1]:+.2f} dB  {w[2]}")
print('median ratio', np.median([w[0] for w in worst]), 'n', len(worst))
