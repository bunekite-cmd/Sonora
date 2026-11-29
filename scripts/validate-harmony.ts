// Checks every bed chord against its scale: no scale tone may sit a minor
// second above a chord tone it does not belong to (classic "avoid note").
import { chordClashes, chordName, PROGRESSIONS } from '../src/audio/harmony';
import { SCALES, NOTE_NAMES } from '../src/audio/scales';

let failures = 0;
for (const scale of SCALES) {
  const prog = PROGRESSIONS[scale.id];
  const row = prog.map((ch) => {
    const bad = chordClashes(scale.id, ch);
    if (bad.length && scale.id !== 'chromatic') failures++;
    return `${chordName(0, ch)}${bad.length ? ` [zgrzyt: ${bad.map((b) => NOTE_NAMES[b]).join(',')}]` : ''}`;
  });
  console.log(`${scale.shortName.padEnd(16)} (C) ${row.join(' -> ')}`);
}
console.log(failures === 0 ? 'OK: zero avoid-note clashes outside chromatic' : `FAIL: ${failures}`);
process.exit(failures ? 1 : 0);
