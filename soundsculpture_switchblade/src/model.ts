// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// Switchblade memory model (docs/SYSEX_FORMAT.md).
//
// The editor holds a copy of the unit's memory as one byte image, from the
// first preset to the end of the setup, and edits it in place: bytes the
// editor does not understand are never changed, so an unedited image goes back
// byte-identical. Preset and Setup are live views into that image.

// ---------------------------------------------------------------------------
// Models

export interface ModelSpec {
  /** Byte the unit returns in its `L` reply to a poll. */
  code: number;
  name: string;
  ins: number;
  outs: number;
  presets: number;
  presetBase: number;
  presetSize: number;
  setupBase: number;
  setupSize: number;
  /** Added to every gain (the 16 and SS read 6 dB higher). */
  gainOffsetDb: number;
  /** Relay (control) outputs on the rear panel. */
  relays: number;
  /** Where the setup keeps each field. */
  setup: SetupLayout;
  /** Name of an empty preset k (0-based) as the unit stores it. */
  blankName: (k: number) => string;
  /** False for models whose memory map is not known yet. */
  supported: boolean;
}

/** Offsets in the setup. Names are 8 characters per jack, channels one byte per output, remote-adjust one bit per output. */
export interface SetupLayout {
  /** Relay types (S / P), one bit per relay; null where it hasn't been found. */
  relayTypes: number | null;
  inNames: number;
  outNames: number;
  channels: number;
  ccDown: number;
  ccUp: number;
  remoteAdjust: number;
}

/** 8 / 8B (BladeEdit's parser at 0x4344B8; relay types found on a real 8B). */
export const SETUP_8B: SetupLayout = { relayTypes: 0, inNames: 1, outNames: 129, channels: 257, ccDown: 278, ccUp: 279, remoteAdjust: 280 };
/** GL: names, channels and flags at BladeEdit's GL offsets, confirmed by a real GL's read (not in the repository). Relay types not found yet. */
export const SETUP_GL: SetupLayout = { relayTypes: null, inNames: 0x70, outNames: 0xf0, channels: 0x170, ccDown: 0x185, ccUp: 0x186, remoteAdjust: 0x187 };

const FAMILY_8B = {
  ins: 8, outs: 8, presets: 75, presetBase: 0x8000, presetSize: 99, setupBase: 0x9d0f, setupSize: 741,
  gainOffsetDb: 0, relays: 2, setup: SETUP_8B, blankName: (k: number) => `NOT NAMED ${String(k + 1).padStart(2, '0')}`,
};

export const SB8B: ModelSpec = { code: 0x03, name: 'Switchblade 8B', ...FAMILY_8B, supported: true };

/** The GL: 16 × 16, 4 relays, same preset layout as the 8B. 125 presets (a real GL's read; some GLs have 75). */
export const SBGL: ModelSpec = {
  ...FAMILY_8B, code: 0x05, name: 'Switchblade GL', ins: 16, outs: 16, presets: 125, relays: 4,
  setupBase: 0xbba0, setupSize: 816, setup: SETUP_GL, blankName: (k: number) => `NO NAME ${String(k + 1).padStart(3, '0')}`, supported: true,
};

/** Poll reply byte → model. The 8, 8B and GL maps are known; the others are listed so the poll can name them. */
export const MODELS: ModelSpec[] = [
  SB8B,
  { code: 0x02, name: 'Switchblade 8', ...FAMILY_8B, supported: true },
  SBGL,
  { ...SBGL, code: 0x01, name: 'Switchblade GL (older)', supported: false },
  { code: 0x06, name: 'Switchblade 8F', ...FAMILY_8B, presetBase: 0, presetSize: 127, setupBase: 0x3c43, supported: false },
  { code: 0x0b, name: 'Switchblade ET', ...FAMILY_8B, presetBase: 0, presetSize: 199, setupBase: 0xec43, supported: false },
];

export const modelByCode = (code: number) => MODELS.find((m) => m.code === code) ?? null;

// ---------------------------------------------------------------------------
// Gains

/** Gain codes 0-15 (table at 0x7D8028 in BladeEdit). Code 0 is OFF: no connection. */
export const GAIN_DB: (number | null)[] = [null, -48, -42, -36, -33, -30, -27, -24, -21, -18, -15, -12, -9, -6, -3, 0];

export function gainText(code: number, offsetDb = 0, unit = true): string {
  const db = GAIN_DB[code & 0x0f];
  if (db === null) return 'OFF';
  const v = db + offsetDb;
  return `${v > 0 ? '+' : ''}${v}${unit ? 'dB' : ''}`;
}

export const SWEEP_TYPES = ['OFF', 'SMOOTH SWEEP', 'MULTI PAN', 'ONE SHOT'];
export const SWEEP_SHORT = ['OFF', 'SMOOTH', 'MULTIPAN', 'ONESHOT'];

/** Characters offered by UP / DOWN when naming (the unit's own set is not documented). */
export const NAME_CHARS = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-+/.,:!?#&*()\'"<>=abcdefghijklmnopqrstuvwxyz';

export const cleanText = (s: string, len: number) => s.replace(/[^\x20-\x7e]/g, ' ').slice(0, len).padEnd(len, ' ');
const textAt = (d: Uint8Array, off: number, len: number) =>
  String.fromCharCode(...d.subarray(off, off + len).map((b) => (b >= 0x20 && b <= 0x7e ? b : 0x20)));
const putText = (d: Uint8Array, off: number, len: number, s: string) => {
  const t = cleanText(s, len);
  for (let i = 0; i < len; i++) d[off + i] = t.charCodeAt(i);
};

// ---------------------------------------------------------------------------
// Preset (99 bytes)

export const SLOTS = 32;
export const NAME_LEN = 12;
const RELAYS = 0x40;
const PC = 0x41;
const NAME = 0x51;
const SWEEP_TIME = 0x5d;
const SWEEP_TYPE = 0x5e;
const UP_BITS = 0x5f;

export interface Patch {
  slot: number;
  input: number;
  output: number;
  start: number;
  end: number;
  /** Assigned to the ▲ controller (and the autosweep); else ▼. Only matters when start ≠ end. */
  up: boolean;
}

export class Preset {
  readonly data: Uint8Array;
  constructor(data: Uint8Array) {
    this.data = data;
  }

  get name(): string {
    return textAt(this.data, NAME, NAME_LEN);
  }
  set name(s: string) {
    putText(this.data, NAME, NAME_LEN, s);
  }

  slotEmpty(s: number): boolean {
    return this.data[2 * s] === 0;
  }

  slot(s: number): Patch {
    const g = this.data[2 * s], io = this.data[2 * s + 1];
    return { slot: s, input: io & 0x0f, output: io >> 4, start: g & 0x0f, end: g >> 4, up: this.upBit(s) };
  }

  patches(): Patch[] {
    const out: Patch[] = [];
    for (let s = 0; s < SLOTS; s++) if (!this.slotEmpty(s)) out.push(this.slot(s));
    return out;
  }

  /** First slot holding input → output, or -1. */
  find(input: number, output: number): number {
    for (let s = 0; s < SLOTS; s++) {
      if (this.slotEmpty(s)) continue;
      const io = this.data[2 * s + 1];
      if ((io & 0x0f) === input && io >> 4 === output) return s;
    }
    return -1;
  }

  private upBit(s: number): boolean {
    return (this.data[UP_BITS + (s >> 3)] & (1 << (s & 7))) !== 0;
  }
  private setUpBit(s: number, on: boolean): void {
    const i = UP_BITS + (s >> 3), m = 1 << (s & 7);
    this.data[i] = on ? this.data[i] | m : this.data[i] & ~m;
  }

  /**
   * Set (or, with both gains OFF, remove) the patch input → output. A new patch takes the
   * first free slot. Returns false when all 32 slots are in use.
   */
  setPatch(input: number, output: number, start: number, end: number, up: boolean): boolean {
    let s = this.find(input, output);
    if (start === 0 && end === 0) {
      if (s >= 0) {
        this.data[2 * s] = 0;
        this.data[2 * s + 1] = 0;
        this.setUpBit(s, false);
      }
      return true;
    }
    if (s < 0) {
      for (let k = 0; k < SLOTS && s < 0; k++) if (this.slotEmpty(k)) s = k;
      if (s < 0) return false;
      this.data[2 * s + 1] = (input & 0x0f) | ((output & 0x0f) << 4);
    }
    this.data[2 * s] = (start & 0x0f) | ((end & 0x0f) << 4);
    this.setUpBit(s, up);
    return true;
  }

  /** The unit's "clear matrix" (DOWN + UP/DOIT in the patch menu): every slot open, gains OFF. */
  clearPatches(): void {
    this.data.fill(0, 0, 2 * SLOTS);
    this.data.fill(0, UP_BITS, UP_BITS + SLOTS / 8);
  }

  relay(i: number): boolean {
    return (this.data[RELAYS] & (1 << i)) !== 0;
  }
  setRelay(i: number, on: boolean): void {
    this.data[RELAYS] = on ? this.data[RELAYS] | (1 << i) : this.data[RELAYS] & ~(1 << i);
  }
  get relayByte(): number {
    return this.data[RELAYS];
  }

  /** Program change sent to the device on output `o` when the preset is selected; null = none (0xFF). */
  programChange(o: number): number | null {
    const v = this.data[PC + o];
    return v === 0xff ? null : v;
  }
  setProgramChange(o: number, v: number | null): void {
    this.data[PC + o] = v === null ? 0xff : v & 0x7f;
  }

  get sweepType(): number {
    const t = this.data[SWEEP_TYPE];
    return t > 3 ? 0 : t;
  }
  set sweepType(t: number) {
    this.data[SWEEP_TYPE] = Math.max(0, Math.min(3, t));
  }
  /** Raw autosweep time code (0 is read as 1). Its mapping to milliseconds is unknown. */
  get sweepTime(): number {
    return this.data[SWEEP_TIME] || 1;
  }
  set sweepTime(v: number) {
    this.data[SWEEP_TIME] = Math.max(1, Math.min(255, v));
  }

  equals(o: Preset): boolean {
    return this.data.length === o.data.length && this.data.every((b, i) => b === o.data[i]);
  }

  /** Overwrite this preset with another's bytes. */
  copyFrom(o: Preset): void {
    this.data.set(o.data);
  }

  /** An empty preset as a factory-fresh unit holds it (presets 2-75 of a real 8B), named `name`. */
  static fill(d: Uint8Array, name: string): void {
    d.fill(0);
    d.fill(0xff, PC, PC + 16);
    putText(d, NAME, NAME_LEN, name);
    d[SWEEP_TIME] = 1;
  }

  get isEmpty(): boolean {
    return this.patches().length === 0;
  }
}

// ---------------------------------------------------------------------------
// Setup (741 bytes on the 8 / 8B, 816 on the GL; offsets in SetupLayout)

export const IO_NAME_LEN = 8;

export class Setup {
  readonly data: Uint8Array;
  readonly layout: SetupLayout;
  constructor(data: Uint8Array, layout: SetupLayout = SETUP_8B) {
    this.data = data;
    this.layout = layout;
  }

  inName(i: number): string {
    return textAt(this.data, this.layout.inNames + IO_NAME_LEN * i, IO_NAME_LEN);
  }
  setInName(i: number, s: string): void {
    putText(this.data, this.layout.inNames + IO_NAME_LEN * i, IO_NAME_LEN, s);
  }
  outName(o: number): string {
    return textAt(this.data, this.layout.outNames + IO_NAME_LEN * o, IO_NAME_LEN);
  }
  setOutName(o: number, s: string): void {
    putText(this.data, this.layout.outNames + IO_NAME_LEN * o, IO_NAME_LEN, s);
  }

  /** MIDI channel (0-15) of the device on output `o`, or null (0xFF). */
  outChannel(o: number): number | null {
    const v = this.data[this.layout.channels + o];
    return v === 0xff ? null : v & 0x0f;
  }
  setOutChannel(o: number, ch: number | null): void {
    this.data[this.layout.channels + o] = ch === null ? 0xff : ch & 0x0f;
  }

  get ccDown(): number {
    return this.data[this.layout.ccDown];
  }
  set ccDown(v: number) {
    this.data[this.layout.ccDown] = v & 0x7f;
  }
  get ccUp(): number {
    return this.data[this.layout.ccUp];
  }
  set ccUp(v: number) {
    this.data[this.layout.ccUp] = v & 0x7f;
  }

  /** Remote adjust ("final output") flag of output `o`. */
  remoteAdjust(o: number): boolean {
    return (this.data[this.layout.remoteAdjust + (o >> 3)] & (1 << (o & 7))) !== 0;
  }
  setRemoteAdjust(o: number, on: boolean): void {
    const i = this.layout.remoteAdjust + (o >> 3), m = 1 << (o & 7);
    this.data[i] = on ? this.data[i] | m : this.data[i] & ~m;
  }

  /** True when the relay types' location is known for this model. */
  get hasRelayTypes(): boolean {
    return this.layout.relayTypes !== null;
  }
  /** True when relay `i` is set to P (pulse), false for S (steady state) or where the types aren't known. */
  relayPulse(i: number): boolean {
    const at = this.layout.relayTypes;
    return at !== null && (this.data[at] & (1 << i)) !== 0;
  }
  setRelayPulse(i: number, pulse: boolean): void {
    const at = this.layout.relayTypes, m = 1 << i;
    if (at === null) return;
    this.data[at] = pulse ? this.data[at] | m : this.data[at] & ~m;
  }

  equals(o: Setup): boolean {
    return this.data.length === o.data.length && this.data.every((b, i) => b === o.data[i]);
  }

  /** Names blank, no channels, controllers 7 (▼) and 0 (▲); everything else zero. */
  static fill(d: Uint8Array, layout: SetupLayout = SETUP_8B): void {
    d.fill(0);
    d.fill(0x20, layout.inNames, layout.inNames + 16 * IO_NAME_LEN);
    d.fill(0x20, layout.outNames, layout.outNames + 16 * IO_NAME_LEN);
    d.fill(0xff, layout.channels, layout.channels + 16);
    d[layout.ccDown] = 7;
    d[layout.ccUp] = 0;
  }
}

// ---------------------------------------------------------------------------
// Memory image

export interface Range {
  address: number;
  length: number;
}

export class Memory {
  readonly image: Uint8Array;
  readonly spec: ModelSpec;

  constructor(spec: ModelSpec = SB8B, image?: Uint8Array) {
    this.spec = spec;
    const len = spec.setupBase + spec.setupSize - spec.presetBase;
    this.image = new Uint8Array(len);
    if (image) {
      if (image.length !== len) throw new Error(`Memory image is ${image.length} bytes, expected ${len} for the ${spec.name}`);
      this.image.set(image);
    } else {
      for (let k = 0; k < spec.presets; k++) Preset.fill(this.presetBytes(k), spec.blankName(k));
      Setup.fill(this.setupBytes(), spec.setup);
    }
  }

  get start(): number {
    return this.spec.presetBase;
  }

  private presetBytes(k: number): Uint8Array {
    const o = k * this.spec.presetSize;
    return this.image.subarray(o, o + this.spec.presetSize);
  }
  private setupBytes(): Uint8Array {
    const o = this.spec.setupBase - this.spec.presetBase;
    return this.image.subarray(o, o + this.spec.setupSize);
  }

  preset(k: number): Preset {
    return new Preset(this.presetBytes(k));
  }
  get setup(): Setup {
    return new Setup(this.setupBytes(), this.spec.setup);
  }

  presetAddress(k: number): number {
    return this.spec.presetBase + k * this.spec.presetSize;
  }

  /** The two areas the editor reads and writes: all presets, then the setup. */
  regions(): Range[] {
    return [
      { address: this.spec.presetBase, length: this.spec.presets * this.spec.presetSize },
      { address: this.spec.setupBase, length: this.spec.setupSize },
    ];
  }

  /** True when `address` lies in a preset or in the setup. */
  holds(address: number): boolean {
    return this.regions().some((r) => address >= r.address && address < r.address + r.length);
  }

  byte(address: number): number {
    return this.image[address - this.start];
  }

  /** Store bytes received or loaded at `address`; bytes outside the presets and setup are skipped. Returns how many were stored. */
  put(address: number, bytes: Uint8Array): number {
    let n = 0;
    bytes.forEach((b, i) => {
      if (!this.holds(address + i)) return;
      this.image[address + i - this.start] = b;
      n++;
    });
    return n;
  }

  /** Addresses (in the presets and setup) whose bytes differ from `other`. */
  diff(other: Memory): number[] {
    const out: number[] = [];
    for (const r of this.regions()) {
      for (let a = r.address; a < r.address + r.length; a++) {
        if (this.byte(a) !== other.byte(a)) out.push(a);
      }
    }
    return out;
  }

  presetEquals(k: number, other: Memory): boolean {
    return this.preset(k).equals(other.preset(k));
  }

  equals(other: Memory): boolean {
    return this.diff(other).length === 0;
  }

  clone(): Memory {
    return new Memory(this.spec, this.image);
  }
}

/** Group sorted addresses into runs of at most `max` consecutive bytes. */
export function runs(addresses: number[], max: number): Range[] {
  const out: Range[] = [];
  for (const a of addresses) {
    const last = out[out.length - 1];
    if (last && a === last.address + last.length && last.length < max) last.length++;
    else out.push({ address: a, length: 1 });
  }
  return out;
}

/** A region split into reads of at most `max` bytes. */
export function chunks(r: Range, max: number): Range[] {
  const out: Range[] = [];
  for (let a = r.address; a < r.address + r.length; a += max) out.push({ address: a, length: Math.min(max, r.address + r.length - a) });
  return out;
}

/** Reads of one preset as BladeEdit makes them: 64 + 35 bytes. */
export function presetReads(mem: Memory, k: number, max = 64): Range[] {
  return chunks({ address: mem.presetAddress(k), length: mem.spec.presetSize }, max);
}
