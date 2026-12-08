import { test } from 'node:test';
import assert from 'node:assert/strict';

import ScaleData from '../scales.js';
import { resolveScale, resolveChord } from '../resolver.js';
import {
  normalizePitches,
  pitchClassDisplayName,
  knownScaleIdForMask,
  twelveKeyProjection,
  scaleFromMessage,
  chordFromMessage,
  scaleStepToNote,
  stepValueToNote,
  scaleFromRoom,
  chordFromRoom,
  properAccidentals,
  colorPitchClass,
} from '../scaleMessage.js';
import { getScaleColor, PITCH_CLASS_COLORS } from '../visual.js';

// A quarter-tone scale: E-flat diatonic with D and G half-flat.
const TWO_QUARTER_TONES = {
  id: 'custom_two_quarter_tones',
  name: 'two quarter tones',
  root: 3,
  pitchClasses: [0, 1.5, 3, 5, 6.5, 8, 10],
  scaleClass: 'custom',
  isCustom: true,
};
// A-flat diatonic with G half-flat.
const ONE_QUARTER_TONE = {
  id: 'custom_one_quarter_tone',
  name: 'one quarter tone',
  root: 8,
  pitchClasses: [0, 1, 3, 5, 6.5, 8, 10],
  scaleClass: 'custom',
  isCustom: true,
};

test('the bundled table holds 57 scales, each with its own set of keys', () => {
  const ids = Object.keys(ScaleData);
  assert.equal(ids.length, 57);
  const masks = new Set(ids.map((id) => ScaleData[id].pitch_classes.reduce((m, pc) => m | (1 << pc), 0)));
  assert.equal(masks.size, 57);
  for (const id of ids) {
    const mask = ScaleData[id].pitch_classes.reduce((m, pc) => m | (1 << pc), 0);
    assert.equal(knownScaleIdForMask(mask), id);
  }
});

test('normalizePitches wraps, sorts and drops duplicates without rounding', () => {
  assert.deepEqual(normalizePitches([10, 6.5, 0, 13.5, 3, 5, 8, 6.5]), [0, 1.5, 3, 5, 6.5, 8, 10]);
  assert.deepEqual(normalizePitches([-0.5, 3.86]), [3.86, 11.5]);
});

test('pitchClassDisplayName names quarter tones and other decimals', () => {
  assert.equal(pitchClassDisplayName(3), 'E♭');
  // the standard signs (SMuFL), the note as its letter and one sign, named from the key above
  assert.equal(pitchClassDisplayName(6.5), 'G\uE280'); // G quarter-flat
  assert.equal(pitchClassDisplayName(1.5), 'D\uE280'); // D quarter-flat
  assert.equal(pitchClassDisplayName(7.5), 'A\uE281'); // under A-flat: A three-quarter-flat
  assert.equal(pitchClassDisplayName(0.5), 'C\uE282'); // under C-sharp: C quarter-sharp
  assert.equal(pitchClassDisplayName(5.5), 'F\uE282'); // under F-sharp: F quarter-sharp
  assert.equal(pitchClassDisplayName(11.5), 'C\uE280'); // under C: C quarter-flat
  for (let k = 0; k < 12; k++) assert.ok(!pitchClassDisplayName(k + 0.5).includes('½'));
  assert.equal(pitchClassDisplayName(6.69), 'G−31');
  assert.equal(pitchClassDisplayName(7.14), 'G+14');
});

// The Scale Navigator 12-key rule: these vectors are shared with its other
// implementations. bent: [key, offset in semitones].
const TWELVE_KEY_VECTORS = [
  { pitchClasses: [0, 1.5, 3, 5, 6.5, 8, 10], keys: [0, 2, 3, 5, 7, 8, 10], bent: [[2, -0.5], [7, -0.5]], standIn: 'ds_diatonic' },
  { pitchClasses: [0, 1, 3, 5, 6.5, 8, 10], keys: [0, 1, 3, 5, 7, 8, 10], bent: [[7, -0.5]], standIn: 'gs_diatonic' },
  { pitchClasses: [0, 1, 3, 5, 6, 7.5, 10], keys: [0, 1, 3, 5, 6, 8, 10], bent: [[8, -0.5]], standIn: 'cs_diatonic' },
  { pitchClasses: [0, 1, 3, 5, 7.5, 8, 10], keys: [0, 1, 3, 5, 7, 8, 10], bent: [[7, 0.5]], standIn: 'gs_diatonic' },
  { pitchClasses: [0, 1.5, 4, 5, 7, 8.5, 10], keys: [0, 2, 4, 5, 7, 9, 10], bent: [[2, -0.5], [9, -0.5]], standIn: 'f_diatonic' },
  { pitchClasses: [0, 2, 3, 5, 6.5, 8, 10], keys: [0, 2, 3, 5, 7, 8, 10], bent: [[7, -0.5]], standIn: 'ds_diatonic' },
  { pitchClasses: [0, 2, 3, 5, 7.5, 8, 10], keys: [0, 2, 3, 5, 7, 8, 10], bent: [[7, 0.5]], standIn: 'ds_diatonic' },
  { pitchClasses: [0, 1, 3, 5.5, 6, 8, 10], keys: [0, 1, 3, 5, 6, 8, 10], bent: [[5, 0.5]], standIn: 'cs_diatonic' },
  { pitchClasses: [0, 1, 3, 5, 7, 8, 10.5], keys: [0, 1, 3, 5, 7, 8, 10], bent: [[10, 0.5]], standIn: 'gs_diatonic' },
  { pitchClasses: [1, 3, 4, 6, 8, 9, 10.5], keys: [1, 3, 4, 6, 8, 9, 11], bent: [[11, -0.5]], standIn: 'e_diatonic' },
  { pitchClasses: [0, 2, 4, 5, 7, 9, 10], keys: [0, 2, 4, 5, 7, 9, 10], bent: [], standIn: 'f_diatonic' },
  { pitchClasses: [0, 2, 4, 6, 8, 9, 11], keys: [0, 2, 4, 6, 8, 9, 11], bent: [], standIn: 'd_acoustic' },
];

test('twelveKeyProjection matches the shared 12-key vectors', () => {
  for (const v of TWELVE_KEY_VECTORS) {
    const p = twelveKeyProjection(v.pitchClasses);
    assert.deepEqual(p.keys.map((k) => k.key), v.keys, `keys of ${v.pitchClasses}`);
    assert.deepEqual(
      p.keys.filter((k) => k.offset !== 0).map((k) => [k.key, k.offset]),
      v.bent,
      `bent keys of ${v.pitchClasses}`,
    );
    assert.equal(p.standInId, v.standIn, `stand-in of ${v.pitchClasses}`);
    assert.deepEqual(p.leftOut, []);
    // every pitch is still there: key + offset gives it back
    assert.deepEqual(p.keys.map((k) => k.pitch).sort((a, b) => a - b), v.pitchClasses);
  }
});

test('twelveKeyProjection has no stand-in when the keys form none of the 57 scales', () => {
  const p = twelveKeyProjection([0, 2.5, 7]);
  assert.equal(p.standInId, null);
  assert.deepEqual(p.keys, [
    { key: 0, offset: 0, pitch: 0 },
    { key: 3, offset: -0.5, pitch: 2.5 },
    { key: 7, offset: 0, pitch: 7 },
  ]);
});

test('a quarter-tone scale keeps its exact pitches (two quarter tones, root 3)', () => {
  const scale = scaleFromMessage(TWO_QUARTER_TONES);
  assert.deepEqual(scale.pitchClasses, [0, 1.5, 3, 5, 6.5, 8, 10]);
  assert.equal(scale.root, 3);
  assert.equal(scale.rootName, 'D#');
  assert.equal(scale.id, 'custom_two_quarter_tones');
  // a host sends the name without its root; it is shown as "<root> <name>"
  assert.equal(scale.prettyName, 'E♭ two quarter tones');
  assert.equal(scale.scaleClass, 'custom');
  assert.equal(scale.isCustom, true);
  assert.equal(scale.isMicrotonal, true);
  // the 12-key stand-in: E-flat diatonic
  assert.equal(scale.standIn.id, 'ds_diatonic');
  assert.equal(scale.strudelScale, resolveScale('ds_diatonic').strudelScale);
  assert.equal(scale.strudelScale, 'D#:major');
});

test('a quarter-tone scale keeps its exact pitches (one quarter tone, root 8)', () => {
  const scale = scaleFromMessage(ONE_QUARTER_TONE);
  assert.deepEqual(scale.pitchClasses, [0, 1, 3, 5, 6.5, 8, 10]);
  assert.equal(scale.root, 8);
  assert.equal(scale.isMicrotonal, true);
  assert.equal(scale.standIn.id, 'gs_diatonic');
  assert.equal(scale.strudelScale, 'G#:major');
});

test('scale steps climb from the root with the exact pitches', () => {
  const two = scaleFromMessage(TWO_QUARTER_TONES);
  // E-flat 3 = 51; G half-flat = 54.5; D half-flat = 61.5
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 7, 8].map((s) => scaleStepToNote(two, s)),
    [51, 53, 54.5, 56, 58, 60, 61.5, 63, 65],
  );
  assert.deepEqual([-1, -2, -7].map((s) => scaleStepToNote(two, s)), [49.5, 48, 39]);
  assert.equal(scaleStepToNote(two, 2, 4), 66.5);

  const one = scaleFromMessage(ONE_QUARTER_TONE);
  // A-flat 3 = 56; the seventh step is G half-flat = 66.5
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 7].map((s) => scaleStepToNote(one, s)),
    [56, 58, 60, 61, 63, 65, 66.5, 68],
  );
});

test('stepValueToNote maps numbers, numeric strings and { n } values, and passes the rest through', () => {
  const scale = scaleFromMessage(TWO_QUARTER_TONES);
  assert.equal(stepValueToNote(scale, 2), 54.5);
  assert.equal(stepValueToNote(scale, '6'), 61.5);
  assert.deepEqual(stepValueToNote(scale, { n: 2, s: 'piano' }), { s: 'piano', note: 54.5 });
  assert.deepEqual(stepValueToNote(scale, { s: 'bd' }), { s: 'bd' });
  assert.equal(stepValueToNote(scale, '~'), '~');
  assert.equal(stepValueToNote(null, 2), 2);
});

test('a decimal chord keeps its exact pitches and voicing', () => {
  const chord = chordFromMessage({
    id: 'custom_chord',
    name: 'Fm7 (G half-flat on top)',
    root: 5,
    pitchClasses: [5, 8, 0, 3, 6.5],
    voicing: [53, 56, 60, 63, 66.5],
    isCustom: true,
  });
  assert.deepEqual(chord.pitchClasses, [0, 3, 5, 6.5, 8]);
  assert.deepEqual(chord.voicing, [53, 56, 60, 63, 66.5]);
  assert.deepEqual(chord.noteNames, ['F3', 'G#3', 'C4', 'D#4', 'G\uE2804']);
  assert.equal(chord.root, 5);
  assert.equal(chord.rootName, 'F');
  assert.equal(chord.prettyName, 'F Fm7 (G half-flat on top)');
  assert.equal(chord.isMicrotonal, true);
});

test('a chord sent without a voicing is voiced upward from its root', () => {
  const chord = chordFromMessage({ root: 5, pitchClasses: [0, 3, 5, 6.5, 8] });
  assert.deepEqual(chord.voicing, [65, 66.5, 68, 72, 75]);
  assert.equal(chord.id, 'custom');
});

test('malformed messages give null', () => {
  assert.equal(scaleFromMessage(null), null);
  assert.equal(scaleFromMessage({ root: 3 }), null);
  assert.equal(scaleFromMessage({ root: 3, pitchClasses: [] }), null);
  assert.equal(scaleFromMessage({ root: 3, pitchClasses: [0, 'x'] }), null);
  assert.equal(scaleFromMessage({ root: NaN, pitchClasses: [0, 2] }), null);
  assert.equal(scaleFromMessage({ root: 0, pitchClasses: [0, 2], period: 0 }), null);
  assert.equal(chordFromMessage(undefined), null);
  assert.equal(chordFromMessage({ root: 0 }), null);
  assert.equal(chordFromMessage({ root: 'c', pitchClasses: [0, 4, 7] }), null);
});

test('a chord sent with no root (Rehearse sends null) takes its lowest voiced note, or its first pitch class', () => {
  const voiced = chordFromMessage({ id: 'customchord_x', name: 'triad', root: null, pitchClasses: [0, 4, 7], voicing: [52, 55, 60], isCustom: true });
  assert.equal(voiced.root, 4);
  assert.deepEqual(voiced.voicing, [52, 55, 60]);
  assert.equal(voiced.prettyName, 'triad'); // no root was named, so none is printed
  const unvoiced = chordFromMessage({ pitchClasses: [7, 0, 4], voicing: null });
  assert.equal(unvoiced.root, 7);
  assert.deepEqual(unvoiced.voicing, [67, 72, 76]);
});

test('names from a room are rewritten with the proper signs, and nothing else is touched', () => {
  assert.equal(properAccidentals('D♭ diatonic, G½♭'), 'D♭ diatonic, G\uE280');
  assert.equal(properAccidentals('A♭ ½♭'), 'A\uE281');
  assert.equal(properAccidentals('D♭ ½♯'), 'D\uE280');
  assert.equal(properAccidentals('B♭ 1½♭'), 'B\uE264\uE280');
  assert.equal(properAccidentals('F m11'), 'F m11');
  const scale = scaleFromMessage({ id: 's', name: 'diatonic, G½♭', root: 1, pitchClasses: [0, 1, 3, 5, 6.5, 8, 10], isCustom: true });
  assert.equal(scale.prettyName, 'D♭ diatonic, G\uE280');
  const chord = chordFromMessage({ id: 'c', name: 'm7', root: 6.5, pitchClasses: [6.5, 10, 1.5, 5] });
  assert.equal(chord.prettyName, 'G\uE280 m7');
  assert.equal(chord.rootName, 'G\uE280');
});

test('a quarter-tone root takes the color of the note it is named after', () => {
  assert.equal(colorPitchClass(6.5), 7);
  assert.equal(colorPitchClass(11.5), 0);
  assert.equal(colorPitchClass(3), 3);
  assert.equal(getScaleColor(6.5, 'custom'), PITCH_CLASS_COLORS[7]);
  assert.equal(getScaleColor(1, 'diatonic'), PITCH_CLASS_COLORS[1]);
});

test('room: a quarter-tone scale is taken from scaleInfo, whether or not its id is a bundled one', () => {
  const custom = scaleFromRoom({ scaleData: TWO_QUARTER_TONES.id, scaleInfo: TWO_QUARTER_TONES });
  assert.deepEqual(custom.pitchClasses, [0, 1.5, 3, 5, 6.5, 8, 10]);

  const bundledId = scaleFromRoom({
    scaleData: 'gs_diatonic',
    scaleInfo: { ...ONE_QUARTER_TONE, id: 'gs_diatonic' },
  });
  assert.deepEqual(bundledId.pitchClasses, [0, 1, 3, 5, 6.5, 8, 10]);
  assert.equal(bundledId.strudelScale, 'G#:major');
});

test('room: a 12-tone custom scale with an unknown id is taken from scaleInfo', () => {
  const scale = scaleFromRoom({
    scaleData: 'custom_pentatonic',
    scaleInfo: { id: 'custom_pentatonic', name: 'pentatonic', root: 0, pitchClasses: [0, 2, 4, 7, 9], isCustom: true },
  });
  assert.deepEqual(scale.pitchClasses, [0, 2, 4, 7, 9]);
  assert.equal(scale.isMicrotonal, false);
  assert.equal(scale.standIn, null);
  assert.equal(scale.strudelScale, null);
  assert.deepEqual([0, 4, 5].map((s) => scaleStepToNote(scale, s)), [48, 57, 60]);
});

test('room: standard scales and chords resolve exactly as before', () => {
  for (const id of Object.keys(ScaleData)) {
    const expected = resolveScale(id);
    // id only (what hosts have always sent)
    assert.deepEqual(scaleFromRoom({ scaleData: id }), expected);
    // id plus the same scale in full
    const info = {
      id,
      name: id,
      root: expected.root,
      pitchClasses: [...expected.pitchClasses],
      scaleClass: expected.scaleClass,
      isCustom: false,
    };
    assert.deepEqual(scaleFromRoom({ scaleData: id, scaleInfo: info }), expected);
  }
  const chord = resolveChord('a_13-100');
  assert.ok(chord);
  assert.deepEqual(chordFromRoom({ chordData: 'a_13-100' }), chord);
  assert.deepEqual(
    chordFromRoom({
      chordData: 'a_13-100',
      chordInfo: { id: 'a_13-100', name: '_13-100', root: 9, pitchClasses: [1, 4, 6, 7, 9, 11], voicing: [...chord.voicing], isCustom: false },
    }),
    chord,
  );
});

test('room: scale steps of a standard scale start on its root in octave 3', () => {
  // E-flat diatonic from E-flat 3, the notes n("0 .. 7").scale("D#:major") gives
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 7].map((s) => scaleStepToNote(resolveScale('ds_diatonic'), s)),
    [51, 53, 55, 56, 58, 60, 62, 63],
  );
});

test('room: unknown ids without a usable message still give null, and stale info is ignored', () => {
  assert.equal(scaleFromRoom({ scaleData: 'custom_unknown' }), null);
  assert.equal(chordFromRoom({ chordData: 'custom_unknown' }), null);
  assert.equal(scaleFromRoom({}), null);
  // scaleInfo left over from an earlier scale beside a newer id
  assert.deepEqual(scaleFromRoom({ scaleData: 'c_diatonic', scaleInfo: TWO_QUARTER_TONES }), resolveScale('c_diatonic'));
  assert.equal(scaleFromRoom({ scaleData: 'custom_newer', scaleInfo: TWO_QUARTER_TONES }), null);
});

test('room: a decimal chord is taken from chordInfo', () => {
  const chord = chordFromRoom({
    chordData: 'f_m7-1',
    chordInfo: { id: 'f_m7-1', name: 'm7', root: 5, pitchClasses: [0, 3, 5, 6.5, 8], voicing: [53, 56, 60, 63, 66.5] },
  });
  assert.deepEqual(chord.voicing, [53, 56, 60, 63, 66.5]);
  assert.deepEqual(chord.pitchClasses, [0, 3, 5, 6.5, 8]);
});

// --- a plain chord beside a scale that bends keys ---------------------------
import { fitToScale, fitChordToScale, chordFromRoom as chordFromRoomFit } from '../scaleMessage.js';

test('fitToScale: a pitch takes the scale\'s bent pitch a quarter tone away, and nothing else moves', () => {
  const scale = [0, 1, 3, 5, 7.5, 8, 10];
  assert.equal(fitToScale(7, scale), 7.5);
  assert.equal(fitToScale(67, scale), 67.5);
  assert.equal(fitToScale(8, scale), 8);
  assert.equal(fitToScale(2, scale), 2);
  assert.equal(fitToScale(0, [1, 3, 5, 6, 8, 10, 11.5]), -0.5);
  assert.equal(fitToScale(7, [0, 2, 4, 5, 7, 9, 11]), 7);
});

test('chordFromRoom: a plain custom chord under a quarter-tone scale sounds the bent note', () => {
  const room = {
    scaleData: 'custom_s', chordData: 'customchord_c',
    scaleInfo: { id: 'custom_s', name: 'diatonic (G quarter-sharp)', root: 8, pitchClasses: [0, 1, 3, 5, 7.5, 8, 10], isCustom: true },
    chordInfo: { id: 'customchord_c', name: 'm11', root: 5, pitchClasses: [3, 5, 7, 8, 10], voicing: [53, 56, 63, 67, 70], isCustom: true },
  };
  const chord = chordFromRoomFit(room);
  assert.deepEqual(chord.pitchClasses, [3, 5, 7.5, 8, 10]);
  assert.deepEqual(chord.voicing, [53, 56, 63, 67.5, 70]);
  assert.equal(chord.root, 5);
  assert.equal(chord.isMicrotonal, true);
  assert.equal(chord.prettyName, 'F m11'); // its root is not bent, so the name stands
});

test('chordFromRoom: a chord whose root the scale bends is named with the bent root', () => {
  const chord = chordFromRoomFit({
    scaleData: 'custom_s', chordData: 'g_m7-13',
    scaleInfo: { id: 'custom_s', name: 'diatonic, G quarter-flat', root: 1, pitchClasses: [0, 1, 3, 5, 6.5, 8, 10], isCustom: true },
  });
  assert.equal(resolveChord('g_m7-13').prettyName, 'G m7');
  assert.equal(chord.root, 6.5);
  assert.equal(chord.prettyName, 'G\uE280 m7');
});

test('fitChordToScale: a scale on the semitone grid returns the very same chord', () => {
  const chord = { root: 0, voicing: [60, 64, 67], pitchClasses: [0, 4, 7], isMicrotonal: false };
  assert.equal(fitChordToScale(chord, { isMicrotonal: false, pitchClasses: [0, 2, 4, 5, 7, 9, 11] }), chord);
});
