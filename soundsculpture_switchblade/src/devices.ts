// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// Devices for the matrix's DEVICES view, as in BladeEdit's "Hardware
// Assignments": a device (an amp, an echo, a guitar) owns some of the
// Switchblade's jacks. The Switchblade inputs it feeds are its outputs, drawn
// on its right; the Switchblade outputs that feed it are its inputs, drawn on
// its left. A cable from a device output to a device input is a patch
// IN → OUT of the preset.
//
// Devices and where they sit are editor only: they are kept in this browser
// (`sb-devices`, one set per model), never sent to the unit or saved in .syx
// files. Jacks no device owns show as one-jack devices named after the jack,
// when the preset uses them or when ALL JACKS is on.
//
// No DOM here: tests/run.ts checks it in Node.

export interface Device {
  id: string;
  name: string;
  /** Switchblade inputs (0-based) this device feeds: its outputs, on its right. */
  toUnit: number[];
  /** Switchblade outputs (0-based) that feed this device: its inputs, on its left. */
  fromUnit: number[];
}

/** A device as the panel draws it: a user's device, or a jack no device owns. */
export interface Placed extends Device {
  /** A jack no device owns, drawn as a one-jack device. */
  loose: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

export const DEVICE_NAME_LEN = 16;

export class DeviceSet {
  devices: Device[] = [];
  /** Where each device (or loose jack, `in-3` / `out-5`) was put; the rest go to their default place. */
  pos: Record<string, { x: number; y: number }> = {};
  /** Show every jack no device owns, not only the ones the preset uses. */
  allJacks = false;
  private next = 1;

  static parse(v: unknown): DeviceSet {
    const d = new DeviceSet();
    if (!v || typeof v !== 'object') return d;
    const o = v as Record<string, unknown>;
    const nums = (a: unknown) => (Array.isArray(a) ? a.filter((n) => Number.isInteger(n) && n >= 0 && n < 16) as number[] : []);
    if (Array.isArray(o.devices)) {
      for (const x of o.devices as Record<string, unknown>[]) {
        if (!x || typeof x.id !== 'string') continue;
        d.devices.push({ id: x.id, name: String(x.name ?? '').slice(0, DEVICE_NAME_LEN), toUnit: nums(x.toUnit), fromUnit: nums(x.fromUnit) });
      }
    }
    if (o.pos && typeof o.pos === 'object') {
      for (const [k, p] of Object.entries(o.pos as Record<string, { x: unknown; y: unknown }>)) {
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) d.pos[k] = { x: Number(p.x), y: Number(p.y) };
      }
    }
    d.allJacks = o.allJacks === true;
    d.next = Math.max(1, ...d.devices.map((x) => Number(x.id.slice(1)) + 1).filter(Number.isFinite));
    return d;
  }

  toJSON(): unknown {
    return { devices: this.devices, pos: this.pos, allJacks: this.allJacks };
  }

  get(id: string): Device | undefined {
    return this.devices.find((d) => d.id === id);
  }

  add(name: string, toUnit: number[] = [], fromUnit: number[] = []): Device {
    const d: Device = { id: `d${this.next++}`, name: name.slice(0, DEVICE_NAME_LEN), toUnit: [], fromUnit: [] };
    this.devices.push(d);
    for (const j of toUnit) this.setToUnit(d, j, true);
    for (const j of fromUnit) this.setFromUnit(d, j, true);
    return d;
  }

  remove(id: string): void {
    this.devices = this.devices.filter((d) => d.id !== id);
    delete this.pos[id];
  }

  /** The device that feeds Switchblade input j. */
  ownerOfIn(j: number): Device | undefined {
    return this.devices.find((d) => d.toUnit.includes(j));
  }
  /** The device Switchblade output j feeds. */
  ownerOfOut(j: number): Device | undefined {
    return this.devices.find((d) => d.fromUnit.includes(j));
  }

  /** Give Switchblade input j to device d (taking it from any other), or take it away. */
  setToUnit(d: Device, j: number, on: boolean): void {
    for (const x of this.devices) x.toUnit = x.toUnit.filter((k) => k !== j);
    if (on) d.toUnit = [...d.toUnit, j].sort((a, b) => a - b);
  }
  setFromUnit(d: Device, j: number, on: boolean): void {
    for (const x of this.devices) x.fromUnit = x.fromUnit.filter((k) => k !== j);
    if (on) d.fromUnit = [...d.fromUnit, j].sort((a, b) => a - b);
  }

  /**
   * Everything the panel draws for a model with `ins` × `outs` jacks: the user's devices
   * (only their jacks the model has), then loose jacks, each at its place.
   */
  placed(ins: number, outs: number, used: { ins: Set<number>; outs: Set<number> }, jackName: (out: boolean, j: number) => string): Placed[] {
    const H = panelHeight(Math.max(ins, outs));
    const out: Placed[] = [];
    this.devices.forEach((d, k) => {
      const dev = { ...d, toUnit: d.toUnit.filter((j) => j < ins), fromUnit: d.fromUnit.filter((j) => j < outs) };
      out.push(this.place({ ...dev, loose: false }, defaultDevicePos(k), H));
    });
    const n = Math.max(ins, outs);
    for (let j = 0; j < ins; j++) {
      if (this.ownerOfIn(j) || !(this.allJacks || used.ins.has(j))) continue;
      out.push(this.place({ id: `in-${j}`, name: jackName(false, j), toUnit: [j], fromUnit: [], loose: true }, { x: EDGE, y: TOP + j * looseRow(n) }, H));
    }
    for (let j = 0; j < outs; j++) {
      if (this.ownerOfOut(j) || !(this.allJacks || used.outs.has(j))) continue;
      out.push(this.place({ id: `out-${j}`, name: jackName(true, j), toUnit: [], fromUnit: [j], loose: true }, { x: PANEL_W - BOX_W - EDGE, y: TOP + j * looseRow(n) }, H));
    }
    return out;
  }

  private place(d: Omit<Placed, 'x' | 'y' | 'w' | 'h'>, def: { x: number; y: number }, H: number): Placed {
    const w = BOX_W, h = boxHeight(d);
    const p = clampPos(this.pos[d.id] ?? def, w, h, H);
    return { ...d, ...p, w, h };
  }
}

// ---------------------------------------------------------------------------
// Geometry

export const PANEL_W = 1376;
export const BOX_W = 150;
export const PORT_ROW = 18;
/** Room above a box for its name. */
export const NAME_H = 15;
const EDGE = 16;
const TOP = 22;

export const looseRow = (n: number) => (n > 8 ? 38 : 46);
export const panelHeight = (n: number) => TOP + n * looseRow(n) + 6;
export const boxHeight = (d: Pick<Device, 'toUnit' | 'fromUnit'>) => 10 + Math.max(1, d.toUnit.length, d.fromUnit.length) * PORT_ROW;

/** Where a new user device goes: three columns in the middle of the panel. */
export const defaultDevicePos = (k: number) => ({ x: 320 + (k % 3) * 260, y: TOP + Math.floor(k / 3) * 90 + (k % 3) * 24 });

export function clampPos(p: { x: number; y: number }, w: number, h: number, H: number): { x: number; y: number } {
  return {
    x: Math.round(Math.max(4, Math.min(PANEL_W - w - 4, p.x))),
    y: Math.round(Math.max(NAME_H + 2, Math.min(H - h - 4, p.y))),
  };
}

export type Pt = { x: number; y: number };

/** Port k of a side, centred on that side of the box: inputs (fromUnit) on the left, outputs (toUnit) on the right. */
export function portPos(d: Placed, output: boolean, k: number): Pt {
  const n = output ? d.toUnit.length : d.fromUnit.length;
  const off = (d.h - n * PORT_ROW) / 2;
  return { x: output ? d.x + d.w : d.x, y: d.y + off + (k + 0.5) * PORT_ROW };
}

/** A cable from a device output to a device input: level ends, an S when it runs backwards. */
export function cableCurve(a: Pt, b: Pt): [Pt, Pt, Pt, Pt] {
  const k = Math.max(50, Math.abs(b.x - a.x) * 0.45);
  return [a, { x: a.x + k, y: a.y }, { x: b.x - k, y: b.y }, b];
}

export function bezierAt(p: [Pt, Pt, Pt, Pt], t: number): Pt {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return { x: a * p[0].x + b * p[1].x + c * p[2].x + d * p[3].x, y: a * p[0].y + b * p[1].y + c * p[2].y + d * p[3].y };
}

const T_TRIES = [0.5, 0.42, 0.58, 0.34, 0.66, 0.27, 0.73, 0.46, 0.54, 0.38, 0.62, 0.3, 0.7, 0.22, 0.78];

/**
 * Where to write each cable's gain: on the cable, at its middle if free, else slid along
 * it to the first spot that overlaps no label placed before it.
 */
export function placeLabels(curves: [Pt, Pt, Pt, Pt][], boxes: { w: number; h: number }[]): Pt[] {
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  return curves.map((c, k) => {
    const { w, h } = boxes[k];
    let best = bezierAt(c, 0.5);
    for (const t of T_TRIES) {
      const p = bezierAt(c, t);
      if (!placed.some((q) => Math.abs(q.x - p.x) * 2 < q.w + w + 4 && Math.abs(q.y - p.y) * 2 < q.h + h + 2)) { best = p; break; }
    }
    placed.push({ ...best, w, h });
    return best;
  });
}
