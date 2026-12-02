// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// MP-1 memory model: 128 programs of 11 bytes, held as the 1408-byte payload
// of the "all memories" SysEx message (docs/SYSEX_FORMAT.md). Each byte is one
// parameter's raw value (no packing). Values outside a parameter's range are
// kept as they are until that parameter is edited.

import { BANK_LEN, PROGRAM_LEN, PROGRAMS } from './codec.ts';

export { PROGRAMS };

export type ParamId =
  | 'od1' | 'od2' | 'master' | 'bass' | 'mid' | 'treble' | 'presence' | 'loop' | 'depth' | 'rate' | 'voicing';

export interface ParamDef {
  id: ParamId;
  /** Key legend on the panel (edit function). */
  label: string;
  /** Short column title. */
  short: string;
  offset: number;
  max: number;
  /** Text for the 4-character LED readout ('.' lights the previous digit's point). */
  led(v: number): string;
  /** Text for the strip and the program list. */
  text(v: number): string;
}

/** Overdrive 1 & 2: 0-.9 in .1 steps, 1.0-5.0 in .2 steps, 5.5-10.0 in .5 steps (manual v1 §10.2). */
export function overdriveValue(v: number): number {
  const x = v <= 10 ? v / 10 : v <= 30 ? 1 + (v - 10) * 0.2 : 5 + (v - 30) * 0.5;
  return Math.round(x * 10) / 10;
}

/** Master gain: 0-1.0 in .1 steps, then 1.5-10.0 in .5 steps (manual v1 §10.2). */
export function masterValue(v: number): number {
  return Math.round((v <= 10 ? v / 10 : 1 + (v - 10) * 0.5) * 10) / 10;
}

/** Bass & treble boost/cut in dB, indexed by the raw value 0-12 (manual v1 §10.2). */
export const BASS_TREBLE_DB = [-16, -12, -9, -6, -4, -2, 0, 2, 4, 6, 9, 12, 16];
/** Mid & presence boost/cut in dB, indexed by the raw value 0-12 (manual v1 §10.2). */
export const MID_PRESENCE_DB = [-12, -10, -8, -6, -4, -2, 0, 2, 4, 6, 8, 10, 12];

export const VOICINGS = ['S.S.', 'Dist', 'Clean'] as const;
export const VOICING_NAMES = ['Solid State', 'Distortion Tube', 'Clean Tube'];
export const SOLID_STATE = 0;
export const DIST_TUBE = 1;
export const CLEAN_TUBE = 2;

/** "5.0", ".4", "10.0" — the readout drops the leading zero below 1 (manual: ".1"). */
const gainLed = (x: number) => (x === 0 ? '0' : x < 1 ? `.${Math.round(x * 10)}` : x.toFixed(1));
const gainText = (x: number) => x.toFixed(1);
const db = (table: number[]) => ({
  led: (v: number) => (table[v] === undefined ? '---' : table[v] === 0 ? '0db' : String(table[v])),
  text: (v: number) => (table[v] === undefined ? `? (${v})` : table[v] === 0 ? '0 dB' : `${table[v] > 0 ? '+' : ''}${table[v]} dB`),
});
const raw = (unit = '') => ({ led: (v: number) => String(v), text: (v: number) => `${v}${unit}` });

/** The order of the parameters in a program (confirmed with factory presets in a real 2.01 dump). */
export const PARAMS: ParamDef[] = [
  { id: 'od1', label: 'Overdrive 1', short: 'OD1', offset: 0, max: 40,
    led: (v) => gainLed(overdriveValue(v)), text: (v) => gainText(overdriveValue(v)) },
  { id: 'od2', label: 'Overdrive 2', short: 'OD2', offset: 1, max: 40,
    led: (v) => gainLed(overdriveValue(v)), text: (v) => gainText(overdriveValue(v)) },
  { id: 'master', label: 'Master Gain', short: 'Mstr', offset: 2, max: 28,
    led: (v) => gainLed(masterValue(v)), text: (v) => gainText(masterValue(v)) },
  { id: 'bass', label: 'Bass', short: 'Bass', offset: 3, max: 12, ...db(BASS_TREBLE_DB) },
  { id: 'mid', label: 'Mid', short: 'Mid', offset: 4, max: 12, ...db(MID_PRESENCE_DB) },
  { id: 'treble', label: 'Treble', short: 'Treb', offset: 5, max: 12, ...db(BASS_TREBLE_DB) },
  { id: 'presence', label: 'Presence', short: 'Pres', offset: 6, max: 12, ...db(MID_PRESENCE_DB) },
  { id: 'loop', label: 'Effect Loop', short: 'Loop', offset: 7, max: 1,
    // Manual v1: 0 = out, non-zero = in.
    led: (v) => (v ? 'In' : 'Out'), text: (v) => (v ? 'In' : 'Out') },
  { id: 'depth', label: 'Chorus Depth', short: 'Dpth', offset: 8, max: 100, ...raw() },
  { id: 'rate', label: 'Chorus Rate', short: 'Rate', offset: 9, max: 100,
    led: (v) => String(v), text: (v) => (v === 0 ? 'Off' : String(v)) },
  { id: 'voicing', label: 'Voicing', short: 'Voice', offset: 10, max: 2,
    led: (v) => (v === SOLID_STATE ? 'S.S.' : v <= CLEAN_TUBE ? 'tUBE' : '---'),
    text: (v) => VOICINGS[v] ?? `? (${v})` },
];
export const PARAM_BY_ID = Object.fromEntries(PARAMS.map((p) => [p.id, p])) as Record<ParamId, ParamDef>;

/** An empty memory as found in a real unit (programs 70-128 after loading the presets). */
export const INIT = [0, 0, 0, 6, 6, 6, 6, 0, 0, 0, 2];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** One program: a copy of its 11 bytes. */
export class Program {
  readonly data: Uint8Array;

  constructor(data?: ArrayLike<number>) {
    this.data = new Uint8Array(PROGRAM_LEN);
    if (data) this.data.set(Array.from(data).slice(0, PROGRAM_LEN));
  }

  static init(): Program {
    return new Program(INIT);
  }

  get(id: ParamId): number {
    return this.data[PARAM_BY_ID[id].offset];
  }

  /** Sets a parameter, clamped to its range. */
  set(id: ParamId, v: number): void {
    const p = PARAM_BY_ID[id];
    this.data[p.offset] = clamp(Math.round(v), 0, p.max);
  }

  /** True when the stored value is outside the documented range. */
  outOfRange(id: ParamId): boolean {
    return this.get(id) > PARAM_BY_ID[id].max;
  }

  equals(o: Program): boolean {
    return this.data.every((b, i) => b === o.data[i]);
  }

  get isInit(): boolean {
    return this.data.every((b, i) => b === INIT[i]);
  }

  clone(): Program {
    return new Program(this.data);
  }
}

/** All 128 memories. Programs are numbered 1-128 on the unit; index 0-127 here. */
export class Bank {
  readonly data: Uint8Array;

  constructor(data?: Uint8Array) {
    this.data = new Uint8Array(BANK_LEN);
    if (data) {
      if (data.length !== BANK_LEN) throw new Error(`MP-1 memory must be ${BANK_LEN} bytes, got ${data.length}`);
      this.data.set(data);
    } else {
      for (let i = 0; i < PROGRAMS; i++) this.data.set(INIT, i * PROGRAM_LEN);
    }
  }

  program(i: number): Program {
    return new Program(this.data.subarray(i * PROGRAM_LEN, (i + 1) * PROGRAM_LEN));
  }

  setProgram(i: number, p: Program): void {
    this.data.set(p.data, i * PROGRAM_LEN);
  }

  programEquals(i: number, other: Bank): boolean {
    for (let k = i * PROGRAM_LEN; k < (i + 1) * PROGRAM_LEN; k++) if (this.data[k] !== other.data[k]) return false;
    return true;
  }

  equals(other: Bank): boolean {
    return this.data.every((b, i) => b === other.data[i]);
  }

  clone(): Bank {
    return new Bank(this.data);
  }
}

// ---------------------------------------------------------------------------
// Factory presets (software 2.x: 69 programs, manual v2 p.8).
//
// Names from the manual's list. Values from a real 2.01 unit right after
// "load all presets" (docs/samples/default_patches.syx).

export const FACTORY_NAMES = [
  'Marshall', 'Notched Grind', 'Liquid Grind', 'Edge Rhythm', 'Saturated Notch',
  'Clean with Compression', 'Clean and Warm', 'Compressed Vibrato', 'Over Chorused Clean', 'Beefy Fender',
  'Brittle Rhythm', 'Chorused Lead', 'Classic Clean', 'Shimmering Clean', 'Slap Funk',
  'Flanged Rockman', 'Tubular Metal', 'Clean Flange', 'Straight Ahead Metal', 'Classic Overdrive',
  'Damped Lead', 'Notched Lead', 'Dry Lead', 'Rockman', 'Crystal Clean',
  'Sparkling Chorus', 'Compressed Chorus', 'Mild Grind', 'Compressed Rhythm', 'Humbuck Hot Rod',
  'Humbuck Heavy Mod', 'Humbuck 50 Watt Stock', 'Sgl. Coil 50 Watt Clean', 'Sgl. Coil 50 Watt Tube Clean', 'Humbuck Tube Clean',
  'Humbuck 50 Watt Clean', 'Sgl. Coil 50 Watt Stock', 'Sgl. Coil 50 Watt Hot Rod', 'Sgl. Coil 50 Watt Heavy Mod', 'Rhythm Jazz',
  'Fat Jazz', 'Chorus Jazz', 'Jazz Sweep', 'Solo Jazz I', 'Solid Jazz',
  'New Age', 'Compressed Jazz', 'Jazz Edge', 'Solo Jazz II', 'Flat Pick',
  'Fat Pick', 'Chorus Country', 'Country Vibrato', 'Country Rhythm', 'Country Crunch',
  'Compressed Flat', 'Compressed Fat', 'Country Slide', 'Country Lead', 'Humbuck Hot Rod',
  'Humbuck Heavy Mod', 'Humbuck 50 Watt Stock', 'Sgl. Coil 50 Watt Clean', 'Sgl. Coil 50 Watt Tube Clean', 'Humbuck Tube Clean',
  'Humbuck 50 Watt Clean', 'Sgl. Coil 50 Watt Stock', 'Sgl. Coil 50 Watt Hot Rod', 'Sgl. Coil 50 Watt Heavy Mod',
];

const FACTORY_DATA = [
  [30, 30, 18, 9, 8, 8, 12, 0, 0, 0, 1],
  [29, 21, 24, 8, 2, 9, 12, 0, 21, 0, 2],
  [32, 32, 22, 7, 5, 8, 9, 0, 14, 12, 1],
  [28, 27, 23, 6, 6, 8, 8, 0, 1, 1, 2],
  [40, 40, 20, 7, 2, 10, 9, 0, 100, 0, 2],
  [25, 25, 27, 7, 6, 8, 8, 0, 1, 1, 0],
  [20, 20, 27, 9, 8, 7, 12, 0, 100, 1, 2],
  [25, 38, 23, 6, 12, 9, 11, 0, 38, 90, 0],
  [18, 33, 28, 8, 1, 11, 4, 0, 30, 18, 0],
  [20, 38, 21, 6, 8, 10, 7, 0, 0, 0, 2],
  [20, 20, 23, 8, 4, 10, 10, 0, 30, 3, 1],
  [38, 31, 19, 8, 8, 7, 11, 0, 23, 1, 1],
  [23, 30, 23, 7, 8, 12, 12, 0, 0, 0, 0],
  [19, 17, 28, 6, 1, 12, 12, 0, 58, 12, 2],
  [40, 40, 25, 7, 2, 8, 10, 0, 28, 0, 0],
  [27, 27, 20, 7, 2, 8, 11, 0, 100, 3, 1],
  [40, 23, 23, 7, 0, 7, 7, 0, 14, 0, 1],
  [30, 12, 27, 9, 6, 8, 12, 0, 100, 1, 0],
  [24, 34, 22, 7, 9, 6, 8, 0, 0, 0, 1],
  [30, 31, 23, 9, 12, 8, 9, 0, 47, 0, 2],
  [39, 38, 22, 10, 3, 9, 10, 0, 100, 0, 2],
  [40, 29, 19, 9, 4, 9, 12, 0, 100, 0, 1],
  [34, 31, 19, 8, 4, 10, 10, 0, 0, 0, 1],
  [39, 20, 19, 6, 3, 11, 8, 0, 65, 0, 1],
  [25, 37, 24, 10, 3, 9, 10, 0, 100, 0, 0],
  [18, 18, 28, 10, 4, 10, 12, 0, 26, 3, 2],
  [26, 40, 21, 10, 4, 12, 12, 0, 100, 2, 0],
  [26, 26, 22, 10, 2, 7, 12, 0, 100, 1, 2],
  [30, 36, 25, 8, 2, 9, 12, 0, 50, 0, 0],
  [35, 35, 18, 7, 6, 3, 10, 0, 0, 0, 1],
  [40, 36, 20, 8, 8, 3, 10, 0, 0, 0, 1],
  [28, 27, 21, 8, 4, 1, 11, 0, 0, 0, 1],
  [9, 26, 28, 9, 5, 8, 10, 0, 0, 0, 0],
  [19, 20, 28, 8, 4, 4, 9, 0, 0, 0, 2],
  [20, 19, 28, 9, 3, 7, 4, 0, 0, 0, 2],
  [14, 21, 28, 7, 2, 4, 5, 0, 0, 0, 0],
  [28, 28, 20, 7, 2, 7, 2, 0, 0, 0, 1],
  [33, 33, 19, 7, 1, 2, 11, 0, 0, 0, 1],
  [37, 35, 19, 7, 2, 3, 7, 0, 0, 0, 1],
  [23, 23, 28, 7, 5, 7, 6, 0, 0, 0, 2],
  [23, 23, 28, 8, 5, 7, 6, 0, 0, 0, 2],
  [23, 23, 28, 8, 7, 6, 7, 0, 26, 5, 2],
  [23, 23, 28, 8, 9, 7, 7, 0, 18, 15, 2],
  [23, 23, 28, 7, 8, 9, 7, 0, 40, 4, 2],
  [28, 26, 22, 7, 6, 7, 7, 0, 0, 0, 0],
  [28, 26, 22, 7, 6, 7, 7, 0, 17, 8, 0],
  [20, 38, 22, 7, 7, 8, 6, 0, 50, 1, 0],
  [24, 24, 18, 7, 6, 7, 6, 0, 13, 2, 1],
  [26, 24, 18, 7, 6, 8, 6, 0, 12, 6, 1],
  [19, 19, 28, 6, 6, 6, 6, 0, 0, 0, 2],
  [19, 19, 28, 9, 4, 8, 7, 0, 0, 0, 2],
  [19, 19, 28, 9, 4, 8, 7, 0, 36, 3, 2],
  [19, 19, 28, 9, 4, 8, 7, 0, 85, 50, 2],
  [19, 19, 28, 8, 7, 8, 7, 0, 0, 0, 2],
  [25, 25, 20, 9, 3, 8, 10, 0, 85, 0, 2],
  [9, 40, 28, 6, 6, 6, 6, 0, 0, 0, 0],
  [9, 40, 27, 9, 4, 8, 7, 0, 0, 0, 0],
  [9, 40, 28, 9, 4, 8, 7, 0, 36, 3, 0],
  [25, 25, 17, 6, 9, 8, 6, 0, 6, 3, 1],
  [35, 35, 18, 7, 6, 5, 8, 0, 0, 0, 1],
  [40, 36, 20, 8, 8, 5, 8, 0, 0, 0, 1],
  [28, 27, 21, 8, 4, 2, 9, 0, 0, 0, 1],
  [9, 26, 28, 9, 5, 10, 8, 0, 0, 0, 0],
  [19, 20, 28, 8, 4, 6, 7, 0, 0, 0, 2],
  [20, 19, 28, 9, 3, 9, 2, 0, 0, 0, 2],
  [14, 21, 28, 7, 2, 6, 3, 0, 0, 0, 0],
  [28, 28, 20, 7, 2, 9, 0, 0, 0, 0, 1],
  [33, 33, 19, 7, 1, 4, 9, 0, 0, 0, 1],
  [37, 35, 19, 7, 2, 5, 5, 0, 0, 0, 1],
];

export const FACTORY: { name: string; program: Program }[] = FACTORY_DATA.map((d, i) => ({
  name: FACTORY_NAMES[i],
  program: new Program(d),
}));

/** The factory name when memory `i` still holds that preset unchanged, else ''. */
export function factoryName(i: number, p: Program): string {
  const f = FACTORY[i];
  return f && f.program.equals(p) ? f.name : '';
}
