// Scales and chords sent as a pitch list (the room's `scaleInfo` / `chordInfo`).
//
// A host can describe the sounding scale and chord in full instead of by id:
//   scale: { id, name, root, pitchClasses: [0, 1.5, 3, 5, 6.5, 8, 10], scaleClass, isCustom, period? }
//   chord: { id, name, root, pitchClasses, voicing?, isCustom }
// Pitches are semitones above C and may be decimals (6.5 = G half-flat). They
// are kept exactly as sent: nothing here rounds a pitch.

import ScaleData from './scales.js';
import { resolveScale, resolveChord, pcToNoteName, midiToNoteName } from './resolver.js';

const EPS = 1e-6;
const DISPLAY_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

// A pitch already inside the period is returned untouched: the usual
// ((x % p) + p) % p would nudge decimals (3.86 -> 3.8599999999999994).
const wrap = (x, period = 12) => (x >= 0 && x < period ? x : ((x % period) + period) % period);
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const isNumberList = (v) => Array.isArray(v) && v.length > 0 && v.every(isNumber);
const offGrid = (p) => Math.abs(p - Math.round(p)) >= 0.01;

/** Pitch classes wrapped into the period, sorted, duplicates (within a millionth) dropped. */
export function normalizePitches(pitches, period = 12) {
  const out = [];
  for (const p of pitches.map((x) => wrap(x, period)).sort((a, b) => a - b)) {
    if (out.length === 0 || p - out[out.length - 1] > EPS) out.push(p);
  }
  return out;
}

// Quarter-tone accidentals: the standard signs (Stein-Zimmermann, as LilyPond and every engraver draw them),
// the note as its letter and one sign, never "½♭". They are SMuFL code points, the same ones Ensemble Jammer
// uses; the badge draws them with the small font in accidentalsFont.js (cut from Bravura Text, SIL OFL). Any
// other place that shows these names needs a SMuFL font (Bravura Text, or that font) to draw the sign.
export const QUARTER_FLAT = '';
export const THREE_QUARTER_FLAT = '';
export const QUARTER_SHARP = '';
export const THREE_QUARTER_SHARP = '';
const DOUBLE_FLAT = '';

// The quarter tone just below each key, named from that key, lowered: under a natural the letter quarter-flat
// (6.5: G), under a flat the letter three-quarter-flat (7.5: A), under a sharp the letter quarter-sharp (0.5: C).
const QUARTER_BELOW = [
  'C' + QUARTER_FLAT, 'C' + QUARTER_SHARP, 'D' + QUARTER_FLAT, 'E' + THREE_QUARTER_FLAT,
  'E' + QUARTER_FLAT, 'F' + QUARTER_FLAT, 'F' + QUARTER_SHARP, 'G' + QUARTER_FLAT,
  'A' + THREE_QUARTER_FLAT, 'A' + QUARTER_FLAT, 'B' + THREE_QUARTER_FLAT, 'B' + QUARTER_FLAT,
];

/** Display name of a pitch class, decimals included: "E♭", G quarter-flat (6.5), "G−31" (cents off the nearest note). */
export function pitchClassDisplayName(pc) {
  const p = wrap(pc);
  const nearest = Math.round(p);
  if (Math.abs(p - nearest) < 0.005) return DISPLAY_NAMES[nearest % 12];
  if (Math.abs(p - Math.floor(p) - 0.5) < 0.005) return QUARTER_BELOW[(Math.floor(p) + 1) % 12];
  const cents = Math.round((p - nearest) * 100);
  return `${DISPLAY_NAMES[nearest % 12]}${cents > 0 ? '+' : '−'}${Math.abs(cents)}`;
}

/**
 * Text that writes a quarter tone the old way ("G½♭", "A♭ ½♭", "D♭ ½♯", "B♭ 1½♭": names typed by a host, a
 * cartridge's scale labels, older Dashboards) rewritten with the proper signs. Every name taken from a room
 * passes through here. Mirrors Ensemble Jammer's properAccidentals.
 */
export function properAccidentals(text) {
  if (typeof text !== 'string' || text.indexOf('½') < 0) return text;
  const sign = (acc, n, dir) => {
    // the letter's own accidental in quarter tones, plus the bend
    const q = (acc === '♭' ? -2 : acc === '♯' ? 2 : 0) + (n === '1' ? 3 : 1) * (dir === '♭' ? -1 : 1);
    switch (q) {
      case -5: return DOUBLE_FLAT + QUARTER_FLAT;
      case -3: return THREE_QUARTER_FLAT;
      case -1: return QUARTER_FLAT;
      case 1: return QUARTER_SHARP;
      case 3: return THREE_QUARTER_SHARP;
      default: return q < 0 ? '♭' + QUARTER_FLAT : '♯' + QUARTER_SHARP;
    }
  };
  return text
    .replace(/([A-G])([♭♯]?) ?(1?)½([♭♯])/g, (_m, l, a, n, d) => l + sign(a, n, d))
    .replace(/½♭/g, QUARTER_FLAT)
    .replace(/½♯/g, QUARTER_SHARP);
}

/** The pitch class whose color and letter a pitch takes: itself on the grid, the upper note for a quarter tone. */
export function colorPitchClass(pc) {
  const p = wrap(pc);
  if (Math.abs(p - Math.floor(p) - 0.5) < 0.005) return (Math.floor(p) + 1) % 12;
  return Math.round(p) % 12;
}

// A host sends a name without its root (receivers print "<root> <name>"), as the Dashboard and Jammer show it.
const displayName = (rootName, name) => properAccidentals(`${rootName ?? ''} ${name ?? ''}`.trim());

// Name of a note number that may sit between keys: the octave is that of the key it is named after.
function noteDisplayName(midi) {
  if (Number.isInteger(midi)) return midiToNoteName(midi);
  const half = Math.abs(midi - Math.floor(midi) - 0.5) < 0.005;
  const key = half ? Math.floor(midi) + 1 : Math.round(midi);
  return `${pitchClassDisplayName(midi)}${Math.floor(key / 12) - 1}`;
}

// --- The Scale Navigator 12-key rule ---------------------------------------
// How a scale with pitches outside 12-TET sits on 12 keys, and which of the 57
// bundled scales stands in for it. This mirrors the shared Scale Navigator
// rule (the same one the Dashboard and the plugins apply) and must give the
// same answers as they do; change them together.

let scaleIdByMask = null;
const maskOf = (pitchClasses) => pitchClasses.reduce((m, pc) => m | (1 << pc), 0);

/** The id of the bundled scale whose keys are exactly `mask` (bit k = key k, C = 0), or null. */
export function knownScaleIdForMask(mask) {
  if (!scaleIdByMask) {
    scaleIdByMask = new Map();
    for (const id of Object.keys(ScaleData)) {
      const m = maskOf(ScaleData[id].pitch_classes);
      if (!scaleIdByMask.has(m)) scaleIdByMask.set(m, id);
    }
  }
  return scaleIdByMask.get(mask) ?? null;
}

/**
 * The 12-key projection of a scale.
 *   - a 12-TET pitch keeps its key;
 *   - every other pitch (a quarter tone, a just interval...) takes a key the
 *     scale leaves free: the key above or below it, and of the choices the
 *     first whose keys make one of the 57 scales; the key above is tried
 *     first; no neighbour free: the nearest free key; no free key at all: the
 *     pitch is left out.
 *
 * @param {number[]} pitchClasses semitones above C, decimals allowed
 * @returns {{ keyMask: number, keyOffsets: number[], keys: {key:number, offset:number, pitch:number}[],
 *             standInId: string|null, leftOut: number[] }}
 *   keyOffsets[k] is the semitones key k is retuned by (0 for a plain key).
 */
export function twelveKeyProjection(pitchClasses) {
  const inScale = new Array(12).fill(false);
  const bent = [];
  for (const raw of pitchClasses) {
    const pc = wrap(raw);
    if (!offGrid(pc)) inScale[Math.round(pc) % 12] = true;
    else bent.push(pc);
  }
  const options = bent.map((pc) => {
    const up = Math.ceil(pc);
    const down = Math.floor(pc);
    const opts = [];
    if (!inScale[up % 12]) opts.push(up);
    if (!inScale[wrap(down)]) opts.push(down);
    for (let d = 1; d <= 6 && opts.length === 0; d++) {
      if (!inScale[(up + d) % 12]) opts.push(up + d);
      else if (!inScale[wrap(down - d)]) opts.push(down - d);
    }
    return opts;
  });
  let baseMask = 0;
  for (let k = 0; k < 12; k++) if (inScale[k]) baseMask |= 1 << k;

  const chosen = new Array(bent.length).fill(null);
  let best = null;
  const search = (i, mask) => {
    if (i === bent.length) {
      if (best === null) best = chosen.slice(); // the first valid choice, if no scale fits
      return knownScaleIdForMask(mask) !== null;
    }
    for (const b of options[i]) {
      const key = wrap(b);
      if (mask & (1 << key)) continue; // two bent pitches never share a key
      chosen[i] = b;
      if (search(i + 1, mask | (1 << key))) {
        best = chosen.slice();
        return true;
      }
    }
    if (options[i].length === 0) {
      chosen[i] = null;
      return search(i + 1, mask);
    }
    return false;
  };
  search(0, baseMask);

  let keyMask = baseMask;
  const keyOffsets = new Array(12).fill(0);
  const leftOut = [];
  bent.forEach((pc, i) => {
    const b = best ? best[i] : null;
    if (b === null || b === undefined) {
      leftOut.push(pc);
      return;
    }
    const key = wrap(b);
    keyMask |= 1 << key;
    keyOffsets[key] = pc - b; // -0.5 / +0.5, or further on a borrowed key
  });
  const keys = [];
  for (let k = 0; k < 12; k++) {
    if (keyMask & (1 << k)) keys.push({ key: k, offset: keyOffsets[k], pitch: k + keyOffsets[k] });
  }
  return { keyMask, keyOffsets, keys, standInId: knownScaleIdForMask(keyMask), leftOut };
}

// --- Message -> the scale / chord objects the rest of the package uses ------

/**
 * Build a scale from a self-contained scale message. Returns null when the
 * message is missing or malformed.
 *
 * The result has the same fields as resolveScale(), with the pitch classes
 * exactly as sent, plus:
 *   isMicrotonal  any pitch off the semitone grid (or a period other than 12)
 *   standIn       the bundled scale the 12-key rule picks for it, or null
 *   strudelScale  the stand-in's Strudel name (a named Strudel scale has 12
 *                 keys, so this is the closest it can get), or null
 */
export function scaleFromMessage(info) {
  if (!info || typeof info !== 'object') return null;
  if (!isNumber(info.root) || !isNumberList(info.pitchClasses)) return null;
  const period = info.period === undefined || info.period === null ? 12 : info.period;
  if (!isNumber(period) || period <= 0) return null;

  const pitchClasses = normalizePitches(info.pitchClasses, period);
  const root = wrap(info.root, period);
  const isMicrotonal = period !== 12 || pitchClasses.some(offGrid);
  const standIn = period === 12 ? resolveScale(twelveKeyProjection(pitchClasses).standInId) : null;
  const id = typeof info.id === 'string' && info.id ? info.id : 'custom';

  const scale = {
    id,
    root,
    rootName: Number.isInteger(root) ? pcToNoteName(root) : pitchClassDisplayName(root),
    pitchClasses,
    scaleClass: typeof info.scaleClass === 'string' && info.scaleClass ? info.scaleClass : 'custom',
    strudelScale: standIn?.strudelScale ?? null,
    prettyName: typeof info.name === 'string' && info.name ? displayName(pitchClassDisplayName(root), info.name) : id,
    isCustom: info.isCustom === true,
    isMicrotonal,
    standIn,
  };
  if (period !== 12) scale.period = period;
  return scale;
}

/**
 * Build a chord from a self-contained chord message. Returns null when the
 * message is missing or malformed. Same fields as resolveChord(), with pitch
 * classes and voicing exactly as sent. Without a voicing, the chord is voiced
 * in close position upward from its root in octave 4.
 */
export function chordFromMessage(info) {
  if (!info || typeof info !== 'object') return null;
  const hasVoicing = isNumberList(info.voicing);
  const hasPitchClasses = isNumberList(info.pitchClasses);
  if (!hasVoicing && !hasPitchClasses) return null;
  // Rehearse sends `root: null` for a custom chord that names no root: its lowest voiced note stands in, and
  // without a voicing its first pitch class.
  const hasRoot = isNumber(info.root);
  if (!hasRoot && info.root !== null && info.root !== undefined) return null;
  const root = wrap(hasRoot ? info.root : hasVoicing ? Math.min(...info.voicing) : info.pitchClasses[0]);
  const pitchClasses = normalizePitches(hasPitchClasses ? info.pitchClasses : info.voicing);
  const voicing = hasVoicing
    ? [...info.voicing]
    : pitchClasses.map((pc) => 60 + pc + (pc < root - EPS ? 12 : 0)).sort((a, b) => a - b);
  const id = typeof info.id === 'string' && info.id ? info.id : 'custom';
  const hasName = typeof info.name === 'string' && info.name;
  const name = hasName ? properAccidentals(info.name) : id;

  return {
    id,
    root,
    rootName: Number.isInteger(root) ? pcToNoteName(root) : pitchClassDisplayName(root),
    chordType: name,
    voicing,
    noteNames: voicing.map(noteDisplayName),
    pitchClasses,
    // a named root is printed before the name, as the Dashboard and Jammer show a custom chord
    prettyName: hasName && hasRoot ? displayName(pitchClassDisplayName(root), info.name) : name,
    isCustom: info.isCustom === true,
    isMicrotonal: pitchClasses.some(offGrid) || voicing.some(offGrid),
  };
}

/**
 * The note number of a scale step, counted upward from the scale's root (step
 * 0 = the root in `octave`, negative steps go below it), with every pitch
 * exactly as the scale lists it. For a bundled scale this is the note that
 * Strudel's `n(step).scale(scale.strudelScale)` gives.
 */
export function scaleStepToNote(scale, step, octave = 3) {
  const pcs = scale?.pitchClasses ?? [];
  if (!pcs.length || !isNumber(step)) return null;
  const period = scale.period ?? 12;
  const root = wrap(scale.root ?? 0, period);
  // pitches at or above the root first, then the ones that wrap past the period
  const ladder = pcs.map((pc) => pc + (pc < root - EPS ? period : 0)).sort((a, b) => a - b);
  const s = Math.ceil(step);
  const turns = Math.floor(s / ladder.length);
  return (octave + 1) * 12 + ladder[s - turns * ladder.length] + turns * period;
}

/**
 * A pattern value with its scale step turned into a note: a number (or a
 * numeric string) becomes a note number, `{ n, ...rest }` becomes
 * `{ ...rest, note }`. Anything that is not a step passes through unchanged.
 */
export function stepValueToNote(scale, value, octave = 3) {
  const toNote = (step) =>
    scaleStepToNote(scale, typeof step === 'string' && step.trim() !== '' ? Number(step) : step, octave);
  if (value && typeof value === 'object') {
    const { n, ...rest } = value;
    const note = toNote(n);
    return note === null ? value : { ...rest, note };
  }
  return toNote(value) ?? value;
}

// --- Room document -> scale / chord -----------------------------------------
// A room carries the scale and chord ids (`scaleData`, `chordData`) and may
// carry them in full beside the ids (`scaleInfo`, `chordInfo`). A known id
// keeps resolving from the bundled tables, exactly as before. The sent pitch
// list is used when the id is not a bundled one (a custom scale or chord) or
// when it has pitches off the semitone grid (quarter tones), so those play as
// sent. An info object left over from an earlier scale (its id differs from
// the id on the room) is ignored.

const sentFor = (info, id) => (info && (id == null || info.id == null || info.id === id) ? info : null);

export function scaleFromRoom(data) {
  const known = resolveScale(data?.scaleData);
  const sent = scaleFromMessage(sentFor(data?.scaleInfo, data?.scaleData));
  return sent && (!known || sent.isMicrotonal) ? sent : known;
}

/**
 * A pitch as it sounds in a scale that bends some keys: a pitch the scale does not have, while the scale has a pitch
 * off the semitone grid a quarter tone from it, takes the scale's pitch. Everything else is returned as it is.
 */
export function fitToScale(pitch, scalePitchClasses) {
  if (!isNumber(pitch) || !isNumberList(scalePitchClasses)) return pitch;
  const dist = (a, b) => { const d = Math.abs(wrap(a) - wrap(b)); return Math.min(d, 12 - d); };
  if (scalePitchClasses.some((q) => dist(q, pitch) < EPS)) return pitch;
  let best = null;
  for (const q of scalePitchClasses) {
    if (!offGrid(q)) continue;
    const d = dist(q, pitch);
    if (d > 0.51) continue;
    if (best === null || d < dist(best, pitch) - EPS) best = q;
  }
  if (best === null) return pitch;
  const up = wrap(best - wrap(pitch));
  return Math.round((pitch + (up <= 6 ? up : up - 12)) * 1e6) / 1e6;
}

/**
 * A chord as it sounds in the room's scale. A host can send a chord in 12-key terms beside a scale with quarter
 * tones (a bent state keeps the chord's plain shape and bends the scale: F m11 under "A flat diatonic, G a quarter
 * tone sharp", whose G is that bent G). Its pitch classes, voicing and root take the scale's bent pitches, so
 * chord patterns (arp, block, the chord's notes) agree with scale patterns. A scale on the semitone grid changes
 * nothing.
 */
export function fitChordToScale(chord, scale) {
  if (!chord || !scale || !scale.isMicrotonal || (scale.period ?? 12) !== 12) return chord;
  const fit = (x) => fitToScale(x, scale.pitchClasses);
  const voicing = chord.voicing.map(fit);
  const pitchClasses = normalizePitches(chord.pitchClasses.map(fit));
  const root = wrap(fit(chord.root));
  if (voicing.every((v, k) => v === chord.voicing[k]) && root === chord.root) return chord;
  // a bent root is written bent in the chord's name too ("G m7" on a G a quarter tone sharp)
  const was = `${pitchClassDisplayName(chord.root)} `;
  const prettyName =
    root !== chord.root && typeof chord.prettyName === 'string' && chord.prettyName.startsWith(was)
      ? `${pitchClassDisplayName(root)} ${chord.prettyName.slice(was.length)}`
      : chord.prettyName;
  return {
    ...chord,
    root,
    rootName: Number.isInteger(root) ? pcToNoteName(root) : pitchClassDisplayName(root),
    prettyName,
    voicing,
    noteNames: voicing.map(noteDisplayName),
    pitchClasses,
    isMicrotonal: true,
  };
}

export function chordFromRoom(data) {
  const known = resolveChord(data?.chordData);
  const sent = chordFromMessage(sentFor(data?.chordInfo, data?.chordData));
  return fitChordToScale(sent && (!known || sent.isMicrotonal) ? sent : known, scaleFromRoom(data));
}
