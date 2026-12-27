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
// files.
//
// Each preset has its own panel: a device is on it when the user put it there
// (dragged from the device list), or when one of the preset's patches uses
// its jacks, so every patch is visible. Its place is kept per preset; a
// device that has none there yet takes the place it last had. Jacks no device
// owns show as one-jack devices named after the jack, when the preset uses
// them or when ALL JACKS is on.
//
// No DOM here: tests/run.ts checks it in Node.

export interface Device {
  id: string;
  name: string;
  /** Switchblade inputs (0-based) this device feeds: its outputs, on its right. */
  toUnit: number[];
  /** Switchblade outputs (0-based) that feed this device: its inputs, on its left. */
  fromUnit: number[];
  /** Box colour (#rrggbb); none = DEFAULT_DEVICE_COLOR. */
  color?: string;
}

/** A device as the panel draws it: a user's device, or a jack no device owns. */
/** Marks a device backup file (BACKUP… in the device editor). */
export const BACKUP_FORMAT = 'switchblade-devices';

/** What a preset patches: the jacks its patches use and, for laying devices out, the patches. */
export interface Used {
  ins: Set<number>;
  outs: Set<number>;
  links?: { input: number; output: number }[];
}

export interface Placed extends Device {
  /** A jack no device owns, drawn as a one-jack device. */
  loose: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

export const DEVICE_NAME_LEN = 16;

/** The editor's LCD green (`--lcd-bg`): the box colour of a device with none set. */
export const DEFAULT_DEVICE_COLOR = '#a8c43c';
/**
 * The colours offered for device boxes: the editor's own (LCD green, the
 * legends' gold, the LED amber and red) and a few more of the same weight.
 * All are light enough for the dark jack tags drawn on them.
 */
export const DEVICE_COLORS: { name: string; color: string }[] = [
  { name: 'Green', color: DEFAULT_DEVICE_COLOR },
  { name: 'Gold', color: '#d8c25e' },
  { name: 'Amber', color: '#f0a53a' },
  { name: 'Red', color: '#e0604e' },
  { name: 'Rose', color: '#d987b0' },
  { name: 'Lavender', color: '#8f93e0' },
  { name: 'Sky', color: '#62b6dc' },
  { name: 'Teal', color: '#4fc2a4' },
  { name: 'Steel', color: '#a3aab3' },
];
export const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
/** True when a box colour is dark enough to need light jack tags (a custom colour can be anything). */
export function isDark(color: string): boolean {
  const n = parseInt(color.slice(1), 16);
  // Rec. 709 luma of the sRGB values: below ~0.45 dark text loses contrast.
  return 0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 0xff) + 0.0722 * (n & 0xff) < 115;
}

type Pos = { x: number; y: number };

export class DeviceSet {
  devices: Device[] = [];
  /** Per preset (0-based index, as a string): the devices put on its panel, and where each device or loose jack (`in-3` / `out-5`) sits. */
  scenes: Record<string, Record<string, Pos>> = {};
  /** The last place of each device or loose jack, on any preset: where it goes on a preset that has no place for it. */
  pos: Record<string, Pos> = {};
  /** Show every jack no device owns, not only the ones the preset uses (the default). */
  allJacks = true;
  private next = 1;

  static parse(v: unknown): DeviceSet {
    const d = new DeviceSet();
    if (!v || typeof v !== 'object') return d;
    const o = v as Record<string, unknown>;
    const nums = (a: unknown) => (Array.isArray(a) ? a.filter((n) => Number.isInteger(n) && n >= 0 && n < 16) as number[] : []);
    if (Array.isArray(o.devices)) {
      for (const x of o.devices as Record<string, unknown>[]) {
        if (!x || typeof x.id !== 'string') continue;
        const dev: Device = { id: x.id, name: String(x.name ?? '').slice(0, DEVICE_NAME_LEN), toUnit: nums(x.toUnit), fromUnit: nums(x.fromUnit) };
        if (isColor(x.color)) dev.color = x.color.toLowerCase();
        d.devices.push(dev);
      }
    }
    const places = (v: unknown): Record<string, Pos> => {
      const out: Record<string, Pos> = {};
      if (v && typeof v === 'object') {
        for (const [k, p] of Object.entries(v as Record<string, { x: unknown; y: unknown }>)) {
          if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) out[k] = { x: Number(p.x), y: Number(p.y) };
        }
      }
      return out;
    };
    d.pos = places(o.pos);
    if (o.scenes && typeof o.scenes === 'object') {
      for (const [k, v] of Object.entries(o.scenes as Record<string, unknown>)) if (/^\d+$/.test(k)) d.scenes[k] = places(v);
    }
    d.allJacks = o.allJacks !== false;
    d.next = Math.max(1, ...d.devices.map((x) => Number(x.id.slice(1)) + 1).filter(Number.isFinite));
    return d;
  }

  toJSON(): unknown {
    return { devices: this.devices, scenes: this.scenes, pos: this.pos, allJacks: this.allJacks };
  }

  /** Take everything (devices, panels, places, ALL JACKS) from `from`, keeping this object. */
  assign(from: DeviceSet): void {
    this.devices = from.devices;
    this.scenes = from.scenes;
    this.pos = from.pos;
    this.allJacks = from.allJacks;
    this.next = from.next;
  }

  /** A backup file of these devices, for the model with poll code `code` (named `model`). */
  backup(code: number, model: string): string {
    return JSON.stringify({ format: BACKUP_FORMAT, version: 1, model, code, ...(this.toJSON() as object) }, null, 2);
  }

  /** Read a backup file: its devices and the model it was made for, or an error message. */
  static restore(text: string): { set: DeviceSet; code: number | null; model: string } | string {
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(text);
    } catch {
      return 'This is not a device backup (not JSON).';
    }
    if (!o || typeof o !== 'object' || o.format !== BACKUP_FORMAT) return 'This is not a Switchblade device backup.';
    return { set: DeviceSet.parse(o), code: Number.isInteger(o.code) ? (o.code as number) : null, model: typeof o.model === 'string' ? o.model : '' };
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

  /** Set a device's box colour; the default (or anything not #rrggbb) clears it. */
  setColor(d: Device, color: string | null): void {
    const c = isColor(color) ? color.toLowerCase() : null;
    if (!c || c === DEFAULT_DEVICE_COLOR) delete d.color;
    else d.color = c;
  }

  remove(id: string): void {
    this.devices = this.devices.filter((d) => d.id !== id);
    delete this.pos[id];
    for (const s of Object.values(this.scenes)) delete s[id];
  }

  /** True when the user put device `id` on preset k's panel. */
  onPanel(k: number, id: string): boolean {
    return !!this.scenes[k]?.[id];
  }
  /** Put a device (or a loose jack) on preset k's panel at p, or move it there. */
  setPlace(k: number, id: string, p: Pos): void {
    (this.scenes[k] ??= {})[id] = { x: Math.round(p.x), y: Math.round(p.y) };
    this.pos[id] = { x: Math.round(p.x), y: Math.round(p.y) };
  }
  /** Take a device off preset k's panel (it stays while the preset's patches use its jacks). */
  takeOff(k: number, id: string): void {
    const s = this.scenes[k];
    if (!s) return;
    delete s[id];
    if (!Object.keys(s).length) delete this.scenes[k];
  }
  /** Preset `to` gets preset `from`'s panel (a pasted preset). */
  copyScene(from: number, to: number): void {
    if (this.scenes[from]) this.scenes[to] = structuredClone(this.scenes[from]);
    else delete this.scenes[to];
  }
  /** True when a device owns a jack the preset uses. */
  static uses(d: Device, used: { ins: Set<number>; outs: Set<number> }): boolean {
    return d.toUnit.some((j) => used.ins.has(j)) || d.fromUnit.some((j) => used.outs.has(j));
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
   * Everything preset k's panel draws for a model with `ins` × `outs` jacks: the devices
   * put on it or whose jacks the preset uses (only their jacks the model has), then loose
   * jacks, each at its place. `extra` is a device to show as well (one about to be put on
   * the panel). A device with no place on this preset yet is laid out along the signal flow
   * when `used.links` (the preset's patches) wire it: a column after the devices that feed
   * it, level with what it is wired to, so cables cross as little as possible. Others go to
   * the place they last had (or their default place). Either way they move to the nearest
   * spot clear of everything else on the panel.
   */
  placed(k: number, ins: number, outs: number, used: Used, jackName: (out: boolean, j: number) => string, extra?: string): Placed[] {
    const H = panelHeight(Math.max(ins, outs));
    const scene = this.scenes[k] ?? {};
    const devices: (Placed | null)[] = [];
    const auto: { n: number; d: Omit<Placed, 'x' | 'y' | 'w' | 'h'> }[] = [];
    this.devices.forEach((d) => {
      const dev = { ...d, toUnit: d.toUnit.filter((j) => j < ins), fromUnit: d.fromUnit.filter((j) => j < outs), loose: false };
      if (!scene[d.id] && !DeviceSet.uses(dev, used) && d.id !== extra) return;
      if (scene[d.id]) devices.push(this.place(scene, dev, scene[d.id], H));
      else {
        auto.push({ n: devices.length, d: dev });
        devices.push(null);
      }
    });
    const loose: Placed[] = [];
    const n = Math.max(ins, outs);
    for (let j = 0; j < ins; j++) {
      if (this.ownerOfIn(j) || !(this.allJacks || used.ins.has(j))) continue;
      loose.push(this.place(scene, { id: `in-${j}`, name: jackName(false, j), toUnit: [j], fromUnit: [], loose: true }, { x: EDGE, y: TOP + j * looseRow(n) }, H));
    }
    for (let j = 0; j < outs; j++) {
      if (this.ownerOfOut(j) || !(this.allJacks || used.outs.has(j))) continue;
      loose.push(this.place(scene, { id: `out-${j}`, name: jackName(true, j), toUnit: [], fromUnit: [j], loose: true }, { x: PANEL_W - LOOSE_W - EDGE, y: TOP + j * looseRow(n) }, H));
    }
    const taken = [...devices.filter((d): d is Placed => !!d), ...loose];
    // Who feeds whom: a patch from input i to output o is a cable from the box owning IN i
    // (its output port) to the box owning OUT o (its input port).
    const all = (): Omit<Placed, 'x' | 'y' | 'w' | 'h'>[] => [...devices.map((d, n) => d ?? auto.find((a) => a.n === n)!.d), ...loose];
    const boxIn = (i: number) => all().find((d) => d.toUnit.includes(i))?.id;
    const boxOut = (o: number) => all().find((d) => d.fromUnit.includes(o))?.id;
    const edges = (used.links ?? []).map((l) => ({ from: boxIn(l.input), to: boxOut(l.output), i: l.input, o: l.output }))
      .filter((e): e is { from: string; to: string; i: number; o: number } => !!e.from && !!e.to && e.from !== e.to);
    // Column of each device: the longest chain of devices feeding it. A loop (a send and its
    // return) is cut where it comes back, found by walking the chains from where the signal
    // starts: devices fed from the Switchblade's own jacks, then any left over.
    const isDev = new Set(all().filter((d) => !d.loose).map((d) => d.id));
    const devEdges = edges.filter((e) => isDev.has(e.from) && isDev.has(e.to));
    const fedByJack = new Set(edges.filter((e) => !isDev.has(e.from) && isDev.has(e.to)).map((e) => e.to));
    const fedByDev = new Set(devEdges.map((e) => e.to));
    const starts = [...isDev].sort((a, b) => Number(fedByJack.has(b)) - Number(fedByJack.has(a)) || Number(fedByDev.has(a)) - Number(fedByDev.has(b)));
    const back = new Set<(typeof edges)[number]>();
    const state = new Map<string, 1 | 2>();
    const walk = (id: string) => {
      state.set(id, 1);
      for (const e of devEdges) {
        if (e.from !== id) continue;
        if (state.get(e.to) === 1) back.add(e);
        else if (!state.has(e.to)) walk(e.to);
      }
      state.set(id, 2);
    };
    for (const id of starts) if (!state.has(id)) walk(id);
    const forward = devEdges.filter((e) => !back.has(e));
    const rank = new Map<string, number>([...isDev].map((id) => [id, 0]));
    for (let pass = 0; pass < isDev.size; pass++) {
      let changed = false;
      for (const e of forward) {
        const r = rank.get(e.from)! + 1;
        if (r > rank.get(e.to)!) { rank.set(e.to, r); changed = true; }
      }
      if (!changed) break;
    }
    const cols = Math.max(0, ...rank.values()) + 1;
    const left = EDGE + LOOSE_W + 70, right = PANEL_W - LOOSE_W - EDGE - 70 - BOX_W;
    const colX = (r: number) => Math.round(left + ((right - left) * (r + 0.5)) / cols);
    // Where a box's end of a cable sits, once the box has a place.
    const at = new Map<string, Placed>(taken.map((d) => [d.id, d]));
    const portY = (id: string, output: boolean, j: number): number | null => {
      const d = at.get(id);
      if (!d) return null;
      const list = output ? d.toUnit : d.fromUnit;
      return portPos(d, output, Math.max(0, list.indexOf(j))).y;
    };
    // Where a device would like to be: in its column, level with what feeds it (or, when
    // nothing placed yet does, with what it feeds). Returns from a loop do not count.
    const target = (a: (typeof auto)[number]) => {
      const id = a.d.id;
      const p = this.place(scene, a.d, defaultDevicePos(this.devices.findIndex((d) => d.id === id)), H);
      const wiredTo = edges.filter((e) => (e.from === id || e.to === id) && !back.has(e));
      const feeds = wiredTo.filter((e) => e.to === id && at.has(e.from));
      const mine = feeds.length ? feeds : wiredTo;
      if (!mine.length) return { p, wired: false, want: p.y };
      const probe = { ...p, x: 0, y: 0 };
      const ys: number[] = [];
      for (const e of mine) {
        const other = e.from === id ? portY(e.to, false, e.o) : portY(e.from, true, e.i);
        if (other === null) continue;
        // Line this device's own port up with the other end, not its middle.
        const own = e.from === id ? portPos(probe, true, Math.max(0, a.d.toUnit.indexOf(e.i))).y : portPos(probe, false, Math.max(0, a.d.fromUnit.indexOf(e.o))).y;
        ys.push(other - own);
      }
      const y = ys.length ? ys.reduce((s, v) => s + v, 0) / ys.length : p.y;
      return { p: { ...p, ...clampPos({ x: colX(rank.get(id) ?? 0), y }, p.w, p.h, H) }, wired: true, want: y };
    };
    // Column by column, each column top to bottom in the order its devices would like, so
    // they keep the order of what feeds them and their cables run side by side.
    const ranks = [...new Set(auto.map((a) => rank.get(a.d.id) ?? 0))].sort((a, b) => a - b);
    for (const r of ranks) {
      const col = auto.filter((a) => (rank.get(a.d.id) ?? 0) === r).map((a) => ({ a, ...target(a) }));
      // (by the place they want, before it is kept on the panel, so ties at an edge keep their order)
      col.sort((x, y) => Number(y.wired) - Number(x.wired) || x.want - y.want);
      for (const { a, p, wired } of col) {
        // Wired devices keep to their column (up or down before sideways), with room for cables.
        const d = { ...p, ...(wired ? freeSpot(p, taken, H, 2, 1, AIR) : freeSpot(p, taken, H)) };
        devices[a.n] = d;
        taken.push(d);
        at.set(a.d.id, d);
      }
    }
    return [...(devices as Placed[]), ...loose];
  }

  private place(scene: Record<string, Pos>, d: Omit<Placed, 'x' | 'y' | 'w' | 'h'>, def: Pos, H: number): Placed {
    const w = d.loose ? LOOSE_W : BOX_W, h = d.loose ? LOOSE_H : boxHeight(d);
    const p = clampPos(scene[d.id] ?? this.pos[d.id] ?? def, w, h, H);
    return { ...d, ...p, w, h };
  }
}

/** Room kept around a box: its name above, and some air for the cables. */
const GAP = 14;
/** Room kept between devices laid out along the signal flow, so their cables and gains have space. */
const AIR = 34;
/** True when two boxes (a device's with its name above; a loose jack's has none) come closer than `gap`. */
export function overlaps(a: Placed, b: Placed, gap = GAP): boolean {
  const top = (d: Placed) => d.y - (d.loose ? 0 : NAME_H);
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && top(a) < b.y + b.h + gap && top(b) < a.y + a.h + gap;
}

/** The spot nearest `d` (x and y distances weighted wx, wy) where it overlaps none of `taken`; its own place when no spot is free. */
function freeSpot(d: Placed, taken: Placed[], H: number, wx = 1, wy = 1.5, gap = GAP): Pos {
  if (!taken.some((t) => overlaps(d, t, gap))) return { x: d.x, y: d.y };
  let best: Pos | null = null, dist = Infinity;
  for (let y = NAME_H + 2; y <= H - d.h - 4; y += 6) {
    for (let x = 4; x <= PANEL_W - d.w - 4; x += 10) {
      const q = Math.hypot((x - d.x) * wx, (y - d.y) * wy);
      if (q >= dist || taken.some((t) => overlaps({ ...d, x, y }, t, gap))) continue;
      best = { x, y };
      dist = q;
    }
  }
  return best ?? (gap > GAP ? freeSpot(d, taken, H, wx, wy) : { x: d.x, y: d.y });
}

// ---------------------------------------------------------------------------
// Geometry

/** The panel (with its 2px borders) and the device list beside it fill the section's 1412px, 10px apart; the list is as wide as ALL JACKS and CONFIGURE… above it. */
export const PANEL_W = 1218;
export const LIST_W = 180;
export const BOX_W = 150;
/** A loose jack's box: just wide enough for an 8-character jack name beside its port. */
export const LOOSE_W = 60;
export const LOOSE_H = 18;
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
