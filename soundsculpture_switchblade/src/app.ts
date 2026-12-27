// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

import { CMD, fileModel, isCommand, MAX_BLOCK, REPLY, splitSysex, unitId, type Codec, type Parsed } from './codec.ts';
import { SbMidi } from './midi.ts';
import {
  chunks, gainText, IO_NAME_LEN, Memory, MODELS, modelByCode, NAME_CHARS, NAME_LEN, Preset, presetReads, runs, SB8B, SBGL,
  SWEEP_SHORT, type ModelSpec, type Range,
} from './model.ts';
import { rememberSyxName, saveSyx } from './savefile.ts';
import { CharLcd, h, led, PanelKey } from './ui/components.ts';
import { DEFAULT_DEVICE_COLOR, DeviceSet, type Placed } from './devices.ts';
import { openDeviceDialog } from './ui/devicedialog.ts';
import { DevicePanel, type PanelCable } from './ui/devicepanel.ts';

/**
 * LCD menus, in the order the MODE switch steps through them (manual pp.4-17).
 * The preset manager, copy, backup, control output configuration, input configuration
 * and switch time menus are not in the editor: their bytes are not decoded.
 */
type Menu = 'play' | 'group' | 'name' | 'patch' | 'midiout' | 'relays' | 'sweep' | 'iodef' | 'controller' | 'relaytype' | 'wait';
const PRESET_MENUS: Menu[] = ['name', 'patch', 'midiout', 'relays', 'sweep'];
const SETUP_MENUS: Menu[] = ['iodef', 'controller', 'relaytype'];
const GROUPS = ['PRSET', 'SETUP', 'PRSTMNGR'];

/** localStorage key of the last .syx name loaded or saved. */
const FILE_KEY = 'sb-filename';
/** The last device backup loaded or saved. */
const DEVICES_FILE_KEY = 'sb-devices-filename';
const REPLY_TIMEOUT = 2000; // BladeEdit's timeout for every request
const POLL_TIMEOUT = 600;
const WRITE_SETTLE = 30; // BladeEdit waits 30 ms after a write before reading it back
/** Bytes per 11 write: keeps each message within 61 bytes, the piece size BladeEdit sends. */
const WRITE_BLOCK = 24;
const BLOCK_READS_FROM = 38;
const BLOCK_WRITES_FROM = 41;

const toB64 = (b: Uint8Array) => {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
};
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const two = (n: number) => String(n).padStart(2, '0');
const three = (n: number) => String(n).padStart(3, '0');
const hex = (n: number, w = 2) => n.toString(16).toUpperCase().padStart(w, '0');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const noReply = (ch: number) =>
  `No reply from the Switchblade on MIDI channel ${ch + 1}. Check both MIDI cables, that the unit is in PLAY mode (green PLAY LED) and its channel, or press FIND UNIT.`;

class Cancelled extends Error {
  constructor() {
    super('Cancelled');
  }
}

export class App {
  // ---- data
  /** The model that answered the poll (the 8B until one does). Reads make memory of this model. */
  unit: ModelSpec = SB8B;
  bank = new Memory();
  /** The model of the memory the editor holds: the panel, matrix, list and menus follow it. */
  get spec(): ModelSpec {
    return this.bank.spec;
  }
  /** What the unit is known to hold (last read or written); null until the unit is read. */
  baseline: Memory | null = null;
  current = 0;
  /** The unit's MIDI channel (0-15). */
  channel = 0;
  /** Poll reply byte and revision of the unit found on `channel`, once asked. */
  modelCode: number | null = null;
  revision: number | null = null;
  private clipboard: Uint8Array | null = null;
  /** The preset (and model) the clipboard came from: a paste takes its devices panel too. */
  private clipboardFrom: { k: number; code: number } | null = null;

  // ---- panel state
  menu: Menu = 'play';
  field = 0;
  group = 0;
  patchIn = 0;
  patchOut = 0;
  midiOutSel = 0;
  jack = 0;
  ctlUp = false;
  private progress = '';
  private busy: AbortController | null = null;
  private busyWhat = '';

  // ---- ui
  readonly midi = new SbMidi();
  private lcd = new CharLcd(2, 20);
  private keys = {} as Record<'mode' | 'select' | 'down' | 'up', PanelKey>;
  private playLed = led('green');
  private progLed = led('red');
  private contLed = led('amber');
  private modelNum = h('span', { class: 'sb-num', text: '8B' });
  private matrixEl!: HTMLElement;
  /** The model the matrix grid was built for. */
  private matrixSpec: ModelSpec | null = null;
  private libList!: HTMLElement;
  private matrixTitle!: HTMLElement;
  /** ▼ / ▲ legend over the grid: controller numbers (setup) and how many cells follow each. */
  private ctlLegend!: HTMLElement;
  private ctlParts: { up: boolean; cc: HTMLInputElement; count: HTMLElement; note: HTMLElement }[] = [];
  private matrixExtra!: HTMLElement;
  /** The matrix as the grid of crosspoints or as devices wired on a panel; both edit the same preset. */
  view: 'grid' | 'devices' = 'devices';
  private panel!: DevicePanel;
  private viewBtns = {} as Record<'grid' | 'devices', HTMLButtonElement>;
  private ctlHelp!: HTMLElement;
  /** The devices of the DEVICES view, for the memory's model (editor only, `sb-devices`). */
  devices = new DeviceSet();
  private devicesFor: number | null = null;
  private cells: HTMLElement[][] = [];
  private inHeads: HTMLElement[] = [];
  /** Jack whose name is being typed in a matrix header, if any. */
  private ioEditing: { out: boolean; j: number } | null = null;
  private outHeads: HTMLElement[] = [];
  private libRows: HTMLElement[] = [];
  private libBtns = {} as Record<'init' | 'copy' | 'paste' | 'name', HTMLButtonElement>;
  /** Preset whose name is being typed in the list, if any. */
  private nameEditing: number | null = null;
  private setupFlag!: HTMLElement;
  private statusEl!: HTMLElement;
  private logEl!: HTMLElement;
  private unitEl!: HTMLElement;
  private inSel!: HTMLSelectElement;
  private outSel!: HTMLSelectElement;
  private chSel!: HTMLSelectElement;
  private midiLeds = {} as Record<'in' | 'out', HTMLElement>;
  private btns: Record<string, HTMLButtonElement> = {};
  private fileInput!: HTMLInputElement;

  constructor(private root: HTMLElement, private codec: Codec) {
    const restored = this.restore();
    this.build();
    this.wireMidi();
    this.wireKeyboard();
    this.render();
    // First start (nothing saved in this browser): ask which Switchblade, so the panel, matrix and list fit it.
    if (!restored) this.askModel();
    void this.autoConnect();
  }

  /** The first-start question: which model's memory to start from. FIND UNIT + READ ALL or LOAD change it later. */
  private askModel(): void {
    const dlg = h('dialog', { class: 'model-pick', 'aria-labelledby': 'model-pick-title' });
    const pick = (m: ModelSpec) => {
      this.unit = m;
      this.bank = new Memory(m);
      this.baseline = null;
      this.current = 0;
      dlg.close();
      dlg.remove();
      this.status(`Starting with a blank ${m.name} (${m.ins} × ${m.outs}, ${m.presets} presets). FIND UNIT and READ ALL load the unit itself.`);
      this.render();
    };
    // Only the models read on real hardware (the 8 shares the 8B's map but none has been tested).
    const choices = [SB8B, SBGL].map((m) => {
      const b = h('button', { class: 'rack-btn model-btn' },
        h('b', { text: m.name.replace(/^Switchblade\s*/, '').toUpperCase() }),
        h('span', { text: `${m.ins} × ${m.outs} · ${m.presets} presets · ${m.relays} relays` }));
      b.addEventListener('click', () => pick(m));
      return b;
    });
    dlg.append(
      h('div', { class: 'midi-title', id: 'model-pick-title', text: 'WHICH SWITCHBLADE?' }),
      h('p', { text: 'Pick the model you have, so the panel, matrix and preset list match it. The model is printed on the right of the front panel.' }),
      h('div', { class: 'model-choices' }, ...choices),
      h('p', { class: 'silk', text: 'More than one Switchblade model? No worries, the editor follows the one you use: FIND UNIT and READ ALL switch to the model that answers, and LOAD .SYX to the model of the file.' }));
    // A choice is needed: Esc doesn't close it.
    dlg.addEventListener('cancel', (e) => e.preventDefault());
    this.root.append(dlg);
    dlg.showModal();
  }

  // =========================================================================
  // Model helpers

  get preset(): Preset {
    return this.bank.preset(this.current);
  }

  private inLabel(i: number): string {
    return this.bank.setup.inName(i).trim() || `IN ${i + 1}`;
  }
  private outLabel(o: number): string {
    return this.bank.setup.outName(o).trim() || `OUT ${o + 1}`;
  }

  presetUnsent(k: number): boolean {
    return !!this.baseline && !this.bank.presetEquals(k, this.baseline);
  }
  /** True when a jack's name differs from what the unit holds. */
  nameUnsent(out: boolean, j: number): boolean {
    if (!this.baseline) return false;
    const a = this.bank.setup, b = this.baseline.setup;
    return out ? a.outName(j) !== b.outName(j) : a.inName(j) !== b.inName(j);
  }

  get setupUnsent(): boolean {
    return !!this.baseline && !this.bank.setup.equals(this.baseline.setup);
  }
  get unsentBytes(): number {
    return this.baseline ? this.bank.diff(this.baseline).length : 0;
  }

  /** Outputs with a MIDI channel: the only ones the MIDI OUT menu offers (manual p.15). */
  private midiOutputs(): number[] {
    const s = this.bank.setup;
    return Array.from({ length: this.spec.outs }, (_, o) => o).filter((o) => s.outChannel(o) !== null);
  }

  // =========================================================================
  // Front panel: MODE, SELECT, DOWN, UP/DOIT

  /** MODE: PLAY → group selection → the group's menus → PLAY. */
  pressMode(): void {
    if (this.menu === 'wait') return;
    this.keys.mode.flash();
    const next = (list: Menu[], from: number): Menu => {
      for (let i = from; i < list.length; i++) {
        if (list[i] === 'midiout' && !this.midiOutputs().length) continue; // skipped when no output has a channel
        return list[i];
      }
      return 'play';
    };
    if (this.menu === 'play') this.go('group');
    else if (this.menu === 'group') {
      if (this.group === 2) return this.status('The preset manager is not decoded yet: set it on the unit.');
      this.go(this.group === 0 ? next(PRESET_MENUS, 0) : next(this.setupMenus, 0));
    } else if (PRESET_MENUS.includes(this.menu)) this.go(next(PRESET_MENUS, PRESET_MENUS.indexOf(this.menu) + 1));
    else this.go(next(this.setupMenus, this.setupMenus.indexOf(this.menu) + 1));
  }

  /** SETUP menus; RELAY TYPES only where its byte is known (not on the GL yet). */
  private get setupMenus(): Menu[] {
    return SETUP_MENUS.filter((m) => m !== 'relaytype' || this.bank.setup.hasRelayTypes);
  }

  private go(menu: Menu, field = 0): void {
    this.menu = menu;
    this.field = field;
    this.render();
  }

  /** SELECT: move the cursor to the next item of the menu. */
  pressSelect(): void {
    if (this.menu === 'wait') return;
    this.keys.select.flash();
    const n = this.fieldCount();
    if (this.menu === 'group') this.group = (this.group + 1) % GROUPS.length;
    let f = (this.field + 1) % n;
    while (this.skipField(f)) f = (f + 1) % n;
    this.field = f;
    this.render();
  }

  /** Fields the cursor passes over: the controller arrow of a fixed-gain patch, channel and REMADJ of an input. */
  private skipField(f: number): boolean {
    if (this.menu === 'patch' && f === 4) {
      const s = this.preset.find(this.patchIn, this.patchOut);
      const p = s >= 0 ? this.preset.slot(s) : null;
      return !p || p.start === p.end;
    }
    if (this.menu === 'iodef' && f >= 9) return this.jack < this.spec.ins;
    return false;
  }

  /** UP/DOIT (+1) and DOWN (−1). */
  adjust(delta: number): void {
    if (this.menu === 'wait') return;
    this.keys[delta > 0 ? 'up' : 'down'].flash();
    const p = this.preset, s = this.bank.setup;
    const wrap = (v: number, n: number) => (v + n) % n;
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    switch (this.menu) {
      case 'play':
        return this.selectPreset(wrap(this.current + delta, this.spec.presets));
      case 'group':
        this.group = wrap(this.group + delta, GROUPS.length);
        this.field = this.group;
        return this.render();
      case 'name': {
        const name = p.name.split('');
        const i = NAME_CHARS.indexOf(name[this.field]);
        name[this.field] = NAME_CHARS[wrap((i < 0 ? 0 : i) + delta, NAME_CHARS.length)];
        p.name = name.join('');
        return this.changed();
      }
      case 'patch': {
        if (this.field === 0) this.patchIn = wrap(this.patchIn + delta, this.spec.ins);
        else if (this.field === 1) this.patchOut = wrap(this.patchOut + delta, this.spec.outs);
        else {
          const at = p.find(this.patchIn, this.patchOut);
          const cur = at >= 0 ? p.slot(at) : { start: 0, end: 0, up: false };
          let { start, end, up } = cur;
          if (this.field === 2) {
            // The end gain tracks the start gain until it is set apart (manual p.14).
            // Gains wrap: DOWN goes OFF → 0 → −3 dB …, UP goes … −3 → 0 dB → OFF.
            const tracking = start === end;
            start = wrap(start + delta, 16);
            if (tracking) end = start;
          } else if (this.field === 3) end = wrap(end + delta, 16);
          else up = delta > 0;
          if (!p.setPatch(this.patchIn, this.patchOut, start, end, up)) return this.status('All 32 patch slots of this preset are in use: remove a patch first.');
          return this.changed();
        }
        return this.render();
      }
      case 'midiout': {
        const outs = this.midiOutputs();
        if (!outs.length) return;
        if (this.field === 0) {
          this.midiOutSel = wrap(this.midiOutSel + delta, outs.length);
          return this.render();
        }
        const o = outs[Math.min(this.midiOutSel, outs.length - 1)];
        const v = p.programChange(o);
        const next = v === null ? (delta > 0 ? 0 : null) : v + delta < 0 ? null : Math.min(127, v + delta);
        p.setProgramChange(o, next);
        return this.changed();
      }
      case 'relays':
        p.setRelay(this.field, delta > 0);
        return this.changed();
      case 'sweep':
        if (this.field === 0) p.sweepType = clamp(p.sweepType + delta, 0, 3);
        else p.sweepTime = p.sweepTime + delta;
        return this.changed();
      case 'iodef': {
        const n = this.spec.ins + this.spec.outs;
        if (this.field === 0) {
          this.jack = wrap(this.jack + delta, n);
          return this.render();
        }
        const isOut = this.jack >= this.spec.ins, j = isOut ? this.jack - this.spec.ins : this.jack;
        if (this.field <= IO_NAME_LEN) {
          const name = (isOut ? s.outName(j) : s.inName(j)).split('');
          const i = NAME_CHARS.indexOf(name[this.field - 1]);
          name[this.field - 1] = NAME_CHARS[wrap((i < 0 ? 0 : i) + delta, NAME_CHARS.length)];
          if (isOut) s.setOutName(j, name.join(''));
          else s.setInName(j, name.join(''));
        } else if (this.field === 9) {
          const ch = s.outChannel(j);
          s.setOutChannel(j, ch === null ? (delta > 0 ? 0 : null) : ch + delta < 0 ? null : Math.min(15, ch + delta));
        } else s.setRemoteAdjust(j, delta > 0);
        return this.changed();
      }
      case 'controller':
        if (this.field === 0) this.ctlUp = delta > 0;
        else if (this.ctlUp) s.ccUp = clamp(s.ccUp + delta, 0, 127);
        else s.ccDown = clamp(s.ccDown + delta, 0, 127);
        return this.changed();
      case 'relaytype':
        // Two values, so either key switches S <-> P.
        s.setRelayPulse(this.field, !s.relayPulse(this.field));
        return this.changed();
    }
  }

  /** DOWN + UP/DOIT together: the clear function of the current menu. */
  clearMenu(): void {
    const p = this.preset;
    switch (this.menu) {
      case 'name':
        p.name = '';
        return this.changed();
      case 'patch':
        if (!confirm(`Clear every patch of preset ${this.current + 1}? All gains go to OFF.`)) return;
        p.clearPatches();
        return this.changed();
      case 'midiout':
        for (let o = 0; o < 16; o++) p.setProgramChange(o, null);
        return this.changed();
      case 'group':
        if (this.group === 0) return this.initPreset();
    }
  }

  /** A typed character in a name field: set it and move on. */
  typeChar(c: string): boolean {
    if (this.menu === 'name') {
      const name = this.preset.name.split('');
      name[this.field] = c;
      this.preset.name = name.join('');
      this.field = Math.min(NAME_LEN - 1, this.field + 1);
      this.changed();
      return true;
    }
    if (this.menu === 'iodef' && this.field >= 1 && this.field <= IO_NAME_LEN) {
      const s = this.bank.setup, isOut = this.jack >= this.spec.ins, j = isOut ? this.jack - this.spec.ins : this.jack;
      const name = (isOut ? s.outName(j) : s.inName(j)).split('');
      name[this.field - 1] = c;
      if (isOut) s.setOutName(j, name.join(''));
      else s.setInName(j, name.join(''));
      this.field = Math.min(IO_NAME_LEN, this.field + 1);
      this.changed();
      return true;
    }
    return false;
  }

  selectPreset(k: number, fromUnit = false): void {
    if (k < 0 || k >= this.spec.presets) return;
    this.current = k;
    if (!PRESET_MENUS.includes(this.menu) && this.menu !== 'play') this.menu = 'play';
    if (!fromUnit && this.midi.hasOutput && this.revision !== null) {
      this.trySend(() => this.midi.programChange(this.channel, k));
    }
    this.render();
  }

  /** Edit the patch input → output (from the matrix): patch menu, cursor on the start gain (2), end gain (3) or controller (4). */
  editPatch(input: number, output: number, field = 2): void {
    if (this.menu === 'wait') return;
    this.patchIn = input;
    this.patchOut = output;
    this.go('patch', field);
  }

  /** A cable wired in the DEVICES view: a new connection at 0 dB (the first gain after OFF on the unit), then edit it. */
  connectPatch(input: number, output: number): void {
    if (this.menu === 'wait') return;
    if (this.preset.find(input, output) < 0 && !this.preset.setPatch(input, output, 15, 15, false)) {
      this.status('All 32 patch slots of this preset are in use: remove a patch first.');
    }
    this.editPatch(input, output);
  }

  /** Gains and controller set from the strip's faders (both gains OFF removes the patch). */
  setPatchGains(input: number, output: number, start: number, end: number, up: boolean, field: number): void {
    if (this.menu === 'wait') return;
    if (!this.preset.setPatch(input, output, start, end, up)) this.status('All 32 patch slots of this preset are in use: remove a patch first.');
    this.editPatch(input, output, field);
  }

  /** REMOVE: both gains OFF, then back to PLAY, so nothing stays selected. */
  removePatch(input: number, output: number): void {
    if (this.menu === 'wait') return;
    this.preset.setPatch(input, output, 0, 0, false);
    this.go('play');
  }

  /** Show the matrix as the grid or as devices. */
  setView(v: 'grid' | 'devices'): void {
    this.view = v;
    // Only the view changes: the saved ports stay as they are, even before MIDI is connected.
    try {
      localStorage.setItem('sb-editor', JSON.stringify({ ...this.settings(), view: v }));
    } catch { /* storage unavailable */ }
    this.render();
  }

  /** The devices kept for each model (by poll code), so an 8B's and a GL's don't mix. */
  private loadDevices(): void {
    const code = this.spec.code;
    if (this.devicesFor === code) return;
    this.devicesFor = code;
    try {
      const all = JSON.parse(localStorage.getItem('sb-devices') ?? '{}');
      this.devices = DeviceSet.parse(all?.[code]);
    } catch {
      this.devices = new DeviceSet();
    }
  }

  private saveDevices(): void {
    try {
      const all = JSON.parse(localStorage.getItem('sb-devices') ?? '{}') ?? {};
      all[this.spec.code] = this.devices.toJSON();
      localStorage.setItem('sb-devices', JSON.stringify(all));
    } catch { /* storage unavailable */ }
  }

  /** The device editor, on a device (or the first one). */
  editDevices(d: Placed | null = null): void {
    if (this.menu === 'wait') return;
    this.loadDevices();
    const host = {
      ins: this.spec.ins, outs: this.spec.outs, set: this.devices, setup: this.bank.setup,
      unsent: (out: boolean, j: number) => this.nameUnsent(out, j),
      devicesChanged: () => { this.saveDevices(); this.render(); },
      setupChanged: () => this.render(),
      backup: () => void this.backupDevices(),
      restore: (f: File) => this.restoreDevices(f),
    };
    openDeviceDialog(this.root, host, d?.id ?? null);
  }

  /** Save the devices (for the memory's model) to a backup file. */
  private async backupDevices(): Promise<void> {
    const text = this.devices.backup(this.spec.code, this.spec.name);
    try {
      const done = await saveSyx(new Blob([text], { type: 'application/json' }), DEVICES_FILE_KEY, 'switchblade-devices.json',
        { description: 'Switchblade devices', ext: '.json', mime: 'application/json' });
      if (done) this.status(`${done} ${this.devices.devices.length} devices backed up.`);
    } catch (e) {
      this.status(`Backup failed: ${(e as Error).message}`);
    }
  }

  /** Replace the devices with a backup file's, after a check that it fits. */
  private async restoreDevices(file: File): Promise<boolean> {
    const r = DeviceSet.restore(await file.text());
    if (typeof r === 'string') {
      this.status(`${file.name}: ${r}`);
      return false;
    }
    const other = r.code !== null && r.code !== this.spec.code;
    const ask = `${other ? `${file.name} was made for a ${r.model || 'different model'}, not the ${this.spec.name}. ` : ''}` +
      `Replace the ${this.devices.devices.length} devices here with the ${r.set.devices.length} in ${file.name}?`;
    if ((this.devices.devices.length || other) && !confirm(ask)) return false;
    this.devices.assign(r.set);
    this.saveDevices();
    rememberSyxName(DEVICES_FILE_KEY, file.name);
    this.render();
    this.status(`Restored ${r.set.devices.length} devices from ${file.name}.`);
    return true;
  }

  /** Put a device from the list on this preset's panel: at p, or at the free spot nearest where it last was. */
  private placeDevice(id: string, p: { x: number; y: number } | null): void {
    if (this.menu === 'wait' || !this.devices.get(id)) return;
    if (!p) {
      const { ins, outs, used, jackName } = this.panelParts();
      p = this.devices.placed(this.current, ins, outs, used, jackName, id).find((d) => d.id === id) ?? null;
      if (!p) return;
    }
    this.devices.setPlace(this.current, id, p);
    this.saveDevices();
    this.render();
  }

  /**
   * The ▼/▲ badge of a matrix cell: switch the controller of a gain range, or turn a fixed
   * gain into a range on ▲ or ▼ (`up`; end OFF, or 0 dB when the start is OFF), as on the unit, where
   * the controller exists only once the end gain differs.
   */
  toggleController(input: number, output: number, up = false): void {
    if (this.menu === 'wait') return;
    const p = this.preset, at = p.find(input, output);
    if (at < 0) return this.editPatch(input, output);
    const g = p.slot(at);
    if (g.start === g.end) p.setPatch(input, output, g.start, g.start === 0 ? 15 : 0, up);
    else p.setPatch(input, output, g.start, g.end, !g.up);
    this.editPatch(input, output, 4);
  }

  private changed(): void {
    this.render();
  }

  // =========================================================================
  // Librarian

  initPreset(): void {
    if (this.menu === 'wait') return;
    const k = this.current;
    const blank = this.spec.blankName(k);
    if (!confirm(`Clear preset ${k + 1} "${this.preset.name.trim()}"? It becomes an empty preset named ${blank}. The unit keeps its copy until you WRITE.`)) return;
    Preset.fill(this.preset.data, blank);
    this.status(`Preset ${k + 1} cleared.`);
    this.changed();
  }

  /**
   * Type preset k's name in its list row (12 characters, the unit's own name, written
   * with WRITE). The LCD shows the PRESET NAME menu meanwhile. Enter or clicking away
   * keeps it, Esc restores the old name.
   */
  editPresetName(k = this.current): void {
    if (this.menu === 'wait' || this.nameEditing !== null) return;
    if (k !== this.current) this.selectPreset(k);
    const cell = this.libRows[k].querySelector('.name');
    if (!cell) return;
    const p = this.bank.preset(k);
    const before = p.name;
    this.nameEditing = k;
    this.go('name');
    const input = h('input', {
      class: 'name-input', maxlength: String(NAME_LEN), spellcheck: 'false', 'aria-label': `Name of preset ${k + 1}`,
    });
    input.value = before.trimEnd();
    let done = false;
    const finish = (keep: boolean) => {
      if (done) return;
      done = true;
      if (!keep) p.name = before;
      this.nameEditing = null;
      if (this.menu === 'name') this.menu = 'play';
      this.render();
    };
    input.addEventListener('input', () => {
      input.value = input.value.replace(/[^\x20-\x7e]/g, '');
      p.name = input.value;
      this.field = Math.min(NAME_LEN - 1, input.selectionStart ?? 0);
      this.render();
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    for (const ev of ['click', 'dblclick']) input.addEventListener(ev, (e) => e.stopPropagation());
    cell.replaceChildren(input);
    this.libRows[k].dataset.sig = ''; // rebuilt once the name is kept or cancelled
    this.renderLibrary();
    input.focus();
    input.select();
  }

  copyPreset(): void {
    this.clipboard = this.preset.data.slice();
    this.clipboardFrom = { k: this.current, code: this.spec.code };
    this.status(`Preset ${this.current + 1} "${this.preset.name.trim()}" copied.`);
    this.render();
  }

  pastePreset(): void {
    if (!this.clipboard || this.menu === 'wait') return;
    const name = new Preset(this.clipboard).name.trim();
    if (!confirm(`Replace preset ${this.current + 1} "${this.preset.name.trim()}" with the copy of "${name}"?`)) return;
    this.preset.data.set(this.clipboard);
    // The devices panel goes with it (editor only).
    const from = this.clipboardFrom;
    if (from && from.code === this.spec.code && from.k !== this.current) {
      this.loadDevices();
      this.devices.copyScene(from.k, this.current);
      this.saveDevices();
    }
    this.status(`Pasted "${name}" into preset ${this.current + 1}.`);
    this.changed();
  }

  // =========================================================================
  // MIDI

  private wireMidi(): void {
    this.midi.onPortsChanged = () => this.refreshPorts();
    this.midi.onActivity = (d) => this.blink(d);
    this.midi.onProgramChange = (p, ch) => {
      if (ch !== this.channel || this.busy) return;
      this.log(`← program change ${p + 1} (ch ${ch + 1})`);
      if (p < this.spec.presets) this.selectPreset(p, true);
    };
    this.midi.onSysex((m) => {
      if (this.busy || !this.codec.isSwitchblade(m)) return;
      try {
        const d = this.codec.parse(m);
        if (!isCommand(d)) this.log(`← Switchblade reply ${String.fromCharCode(d.kind)} (${m.length} bytes, not asked for)`);
      } catch (e) {
        this.error(e as Error);
      }
    });
  }

  async connect(): Promise<void> {
    try {
      await this.midi.connect();
      this.refreshPorts();
      this.status(this.portsSummary('connected') ?? 'MIDI ready. Pick the ports connected to the Switchblade, then FIND UNIT.');
    } catch (e) {
      this.error(e as Error);
    }
  }

  /**
   * Reconnect on page load when the browser has already granted MIDI with
   * SysEx, so the saved ports come back without pressing CONNECT. Without a
   * grant nothing is asked: the permission prompt only appears from CONNECT.
   */
  private async autoConnect(): Promise<void> {
    if (!SbMidi.supported || !navigator.permissions) return;
    try {
      const st = await navigator.permissions.query({ name: 'midi', sysex: true } as unknown as PermissionDescriptor);
      if (st.state !== 'granted') return;
      await this.midi.connect();
      this.refreshPorts();
      this.status(this.portsSummary('reconnected') ?? 'MIDI reconnected. Pick the ports connected to the Switchblade, then FIND UNIT.');
    } catch { /* stay disconnected; CONNECT still works */ }
  }

  private portsSummary(verb: string): string | null {
    const i = this.inSel.selectedOptions[0], o = this.outSel.selectedOptions[0];
    if (!this.inSel.value && !this.outSel.value) return null;
    return `MIDI ${verb}: IN ${this.inSel.value ? i.text : '—'}, OUT ${this.outSel.value ? o.text : '—'}.`;
  }

  private refreshPorts(): void {
    const s = this.settings();
    const fill = (sel: HTMLSelectElement, ports: { id: string; name: string }[], cur: string | null, saved?: string) => {
      sel.replaceChildren(h('option', { value: '', text: '— none —' }), ...ports.map((p) => h('option', { value: p.id, text: p.name })));
      const pick = ports.find((p) => p.id === cur) ?? ports.find((p) => p.name === saved);
      sel.value = pick?.id ?? '';
    };
    fill(this.inSel, this.midi.inputs(), this.midi.inputId, s.input);
    fill(this.outSel, this.midi.outputs(), this.midi.outputId, s.output);
    this.midi.selectInput(this.inSel.value || null);
    this.midi.selectOutput(this.outSel.value || null);
    this.renderMidi();
  }

  // ---- request / reply

  /** Send `req` and wait for the reply `letter` from the unit on `ch`; echoes of the request are skipped. */
  private async ask(req: Uint8Array, letter: number, ch = this.channel, ms = REPLY_TIMEOUT): Promise<Parsed> {
    const signal = this.busy?.signal;
    if (signal?.aborted) throw new Cancelled();
    try {
      const m = await this.midi.waitForSysex(
        (x) => x.length > 6 && this.codec.isSwitchblade(x) && x[4] === unitId(ch) && x[5] === letter,
        ms, { request: req, signal, timeoutMessage: noReply(ch) });
      return this.codec.parse(m);
    } catch (e) {
      if ((e as Error).message === 'Cancelled') throw new Cancelled();
      throw e;
    }
  }

  /** Same as ask(), with one retry after a timeout. */
  private async askTwice(req: Uint8Array, letter: number): Promise<Parsed> {
    try {
      return await this.ask(req, letter);
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      this.log(`no reply, retrying ${hex(req[5])}`);
      return this.ask(req, letter);
    }
  }

  private async read(r: Range): Promise<Uint8Array> {
    const id = unitId(this.channel);
    if ((this.revision ?? 0) >= BLOCK_READS_FROM) {
      const d = await this.askTwice(this.codec.readBlock(id, r.address, r.length), REPLY.block);
      if (d.data.length !== r.length) throw new Error(`Read ${r.length} bytes at ${hex(r.address, 4)}: got ${d.data.length}`);
      return d.data;
    }
    const out = new Uint8Array(r.length);
    for (let i = 0; i < r.length; i++) out[i] = (await this.askTwice(this.codec.readByte(id, r.address + i), REPLY.byte)).data[0];
    return out;
  }

  /** Poll one channel; returns the model byte or null. */
  private async pollChannel(ch: number): Promise<number | null> {
    try {
      const d = await this.ask(this.codec.command(unitId(ch), [CMD.poll]), REPLY.poll, ch, POLL_TIMEOUT);
      return d.data[0] ?? null;
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      return null;
    }
  }

  private async askRevision(): Promise<void> {
    const d = await this.askTwice(this.codec.command(unitId(this.channel), [CMD.revision]), REPLY.revision);
    this.revision = d.data[0] ?? 0;
  }

  private adoptModel(code: number): void {
    this.modelCode = code;
    const m = modelByCode(code);
    if (m?.supported) this.unit = m;
  }

  private get modelName(): string {
    if (this.modelCode === null) return '';
    return modelByCode(this.modelCode)?.name ?? `unknown model ${hex(this.modelCode)}`;
  }

  /** Poll the set channel and ask the revision, once per session. Throws when the unit does not answer or is not supported. */
  private async ensureUnit(): Promise<void> {
    if (this.revision !== null) return;
    const code = await this.pollChannel(this.channel);
    if (code === null) throw new Error(noReply(this.channel));
    this.adoptModel(code);
    if (!modelByCode(code)?.supported) throw new Error(`Found a ${this.modelName}. Only the Switchblade 8, 8B and GL memory maps are known so far.`);
    await this.askRevision();
    this.log(`${this.modelName} on channel ${this.channel + 1}, revision ${this.revision}`);
  }

  /** Run a MIDI job; pressing its button again cancels it. */
  private async job(what: string, fn: () => Promise<void>): Promise<void> {
    if (this.busy) {
      if (this.busyWhat === what) this.busy.abort();
      return;
    }
    if (!this.midi.hasOutput || !this.midi.inputId) return this.status('Pick the MIDI IN and OUT ports connected to the Switchblade first.');
    this.busy = new AbortController();
    this.busyWhat = what;
    const back = this.menu;
    this.menu = 'wait';
    this.progress = '';
    this.render();
    try {
      await fn();
    } catch (e) {
      if (e instanceof Cancelled) this.status('Stopped.');
      else this.error(e as Error);
    } finally {
      this.busy = null;
      this.busyWhat = '';
      this.menu = back === 'wait' ? 'play' : back;
      this.render();
    }
  }

  private step(text: string): void {
    this.progress = text;
    this.renderDisplay();
    this.statusEl.textContent = text;
    this.statusEl.classList.remove('err');
  }

  /** FIND UNIT: poll the channel set in CH first, then the others from 1 to 16; keep the first that answers, ask its revision. */
  findUnit(): Promise<void> {
    return this.job('find', async () => {
      const order = [this.channel, ...Array.from({ length: 16 }, (_, ch) => ch).filter((ch) => ch !== this.channel)];
      for (const ch of order) {
        this.step(`POLL CH ${two(ch + 1)}`);
        const code = await this.pollChannel(ch);
        if (code === null) continue;
        this.setChannel(ch);
        this.adoptModel(code);
        if (!modelByCode(code)?.supported) {
          this.revision = null;
          return this.status(`Found a ${this.modelName} on channel ${ch + 1}. Only the Switchblade 8, 8B and GL memory maps are known so far.`);
        }
        await this.askRevision();
        const switched = this.followUnit();
        return this.status(`Found a ${this.modelName} on channel ${ch + 1}, revision ${this.revision}` +
          `${(this.revision ?? 0) < BLOCK_READS_FROM ? ' (older firmware: reads go a byte at a time)' : ''}.` +
          `${switched ? ` Switched the editor to a blank ${this.unit.name}.` : ''} Press READ ALL.`);
      }
      this.revision = null;
      this.modelCode = null;
      this.status('No Switchblade answered on channels 1–16. Check both MIDI cables and that the unit is in PLAY mode (green PLAY LED).');
    });
  }

  /**
   * After FIND UNIT: when the unit is another model than the memory held (say an 8B after
   * loading a GL file), switch to a blank memory of the unit's model, so the panel, matrix
   * and list match it. Asks first when the memory held isn't blank. True when it switched.
   */
  private followUnit(): boolean {
    const held = this.bank.spec;
    if (held === this.unit) return false;
    const blank = this.bank.equals(new Memory(held));
    if (!blank && !confirm(`The editor holds ${held.name} memory, but the unit is a ${this.unit.name}. Switch to the ${this.unit.name}? ` +
      `The ${held.name} memory here is cleared: SAVE .SYX first to keep it.`)) return false;
    this.bank = new Memory(this.unit);
    this.baseline = null;
    this.current = Math.min(this.current, this.unit.presets - 1);
    return true;
  }

  readAll(): Promise<void> {
    if (this.baseline && this.unsentBytes && !confirm('Read the whole unit? Changes not written to the Switchblade will be lost.')) return Promise.resolve();
    return this.job('readAll', async () => {
      await this.ensureUnit();
      const mem = this.bank.spec === this.unit ? this.bank.clone() : new Memory(this.unit);
      const plan: { label: string; r: Range }[] = [];
      for (const c of chunks(mem.regions()[1], MAX_BLOCK)) plan.push({ label: 'SETUP', r: c });
      for (let k = 0; k < this.unit.presets; k++) for (const c of presetReads(mem, k)) plan.push({ label: `PRESET ${three(k + 1)}`, r: c });
      for (const p of plan) {
        this.step(`READ ${p.label}`);
        mem.put(p.r.address, await this.read(p.r));
      }
      this.bank = mem;
      this.baseline = mem.clone();
      this.current = Math.min(this.current, this.unit.presets - 1);
      this.status(`Read the setup and ${this.unit.presets} presets from the ${this.modelName}.`);
    });
  }

  readPreset(): Promise<void> {
    const k = this.current;
    if (this.presetUnsent(k) && !confirm(`Read preset ${k + 1} from the unit? Its changes here will be lost.`)) return Promise.resolve();
    return this.job('readPreset', async () => {
      await this.ensureUnit();
      if (this.bank.spec !== this.unit) {
        // Another model's memory: start from a blank one of this unit's (nothing to compare against yet).
        this.bank = new Memory(this.unit);
        this.baseline = null;
      }
      const at = Math.min(k, this.unit.presets - 1);
      this.current = at;
      for (const r of presetReads(this.bank, at)) {
        this.step(`READ PRESET ${three(at + 1)}`);
        const d = await this.read(r);
        this.bank.put(r.address, d);
        this.baseline?.put(r.address, d);
      }
      this.status(`Read preset ${at + 1} "${this.bank.preset(at).name.trim()}".`);
    });
  }

  /** Write every byte that differs from what the unit holds, reading each one back. */
  writeChanges(): Promise<void> {
    const base = this.baseline;
    if (!base) return Promise.resolve(this.status('READ ALL first: the editor writes only the bytes that differ from what the unit holds.'));
    const addrs = this.bank.diff(base);
    if (!addrs.length) return Promise.resolve(this.status('Nothing to write: the editor matches the unit.'));
    const presets = new Set(addrs.filter((a) => a < this.spec.setupBase).map((a) => Math.floor((a - this.spec.presetBase) / this.spec.presetSize) + 1));
    const what = `${[...presets].length ? `preset${presets.size > 1 ? 's' : ''} ${[...presets].join(', ')}` : ''}${this.setupUnsent ? `${presets.size ? ' and ' : ''}the setup` : ''}`;
    if (!confirm(`Write changes (${what}) to the Switchblade? Each change is read back and checked.`)) return Promise.resolve();
    return this.job('write', async () => {
      await this.ensureUnit();
      // Never write one model's memory to another: the addresses mean different things.
      if (this.bank.spec !== this.unit) throw new Error(`The editor holds ${this.bank.spec.name} memory, but the unit is a ${this.unit.name}. READ ALL first.`);
      const id = unitId(this.channel);
      const blocks = (this.revision ?? 0) >= BLOCK_WRITES_FROM;
      const pieces = runs(addrs, blocks ? WRITE_BLOCK : 1);
      let done = 0;
      for (const r of pieces) {
        this.step(`WRITE ${done}/${addrs.length}`);
        const want = this.bank.image.slice(r.address - this.bank.start, r.address - this.bank.start + r.length);
        this.midi.send(blocks ? this.codec.writeBlock(id, r.address, want) : this.codec.writeByte(id, r.address, want[0]));
        await sleep(WRITE_SETTLE);
        const got = await this.read(r);
        const bad = want.findIndex((b, i) => got[i] !== b);
        if (bad >= 0) {
          throw new Error(`Write check failed at ${hex(r.address + bad, 4)}: wrote ${hex(want[bad])}, read back ${hex(got[bad])}. Stopped after ${done} bytes.`);
        }
        base.put(r.address, want);
        done += r.length;
      }
      this.status(`Wrote and checked ${done} byte${done > 1 ? 's' : ''} (${what}).`);
    });
  }

  /** 04 pp: leave remote mode and play preset pp + 1 (BladeEdit's "Local"). */
  playOnUnit(): void {
    this.trySend(() => {
      this.midi.send(this.codec.command(unitId(this.channel), [CMD.exitRemote, this.current]));
      this.status(`Sent EXIT REMOTE: the unit returns to PLAY on preset ${this.current + 1}.`);
    });
  }

  private trySend(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.error(e as Error);
    }
  }

  // ---- files

  /**
   * Load a .syx file: 11 / 0A writes (this editor's files) or a log of reads and
   * replies (the test page's replies file, where the echoed 10 / 09 requests give
   * each P / I reply its address).
   */
  async loadFile(file: File): Promise<void> {
    try {
      const msgs = splitSysex(new Uint8Array(await file.arrayBuffer())).filter((m) => this.codec.isSwitchblade(m));
      const parsed: (Parsed | null)[] = msgs.map((m) => {
        try {
          return this.codec.parse(m);
        } catch {
          return null;
        }
      });
      const spec = fileModel(parsed.filter((d): d is Parsed => d !== null));
      const other = spec !== this.bank.spec;
      const mem = other ? new Memory(spec) : this.bank.clone();
      let stored = 0, skipped = 0, id = -1;
      let pending: { address: number } | null = null;
      for (const d of parsed) {
        if (!d) {
          skipped++;
          continue;
        }
        let at = -1;
        if (d.kind === CMD.readBlock || d.kind === CMD.readByte) pending = { address: d.address };
        else if (d.kind === CMD.writeBlock || d.kind === CMD.writeByte) at = d.address;
        else if ((d.kind === REPLY.block || d.kind === REPLY.byte) && pending) {
          at = pending.address;
          pending = null;
        }
        if (at < 0 || !d.data.length) continue;
        const n = mem.put(at, d.data);
        stored += n;
        skipped += d.data.length - n;
        id = d.id;
      }
      if (!stored) throw new Error(`${file.name}: no Switchblade memory found`);
      rememberSyxName(FILE_KEY, file.name);
      this.bank = mem;
      if (other) {
        // Another model's memory: what was read from the unit no longer applies.
        this.baseline = null;
        this.current = Math.min(this.current, spec.presets - 1);
      }
      if (id >= 0 && (id & 0xf0) === 0x20 && this.revision === null) this.setChannel(id & 0x0f);
      this.status(`Loaded ${stored} bytes of ${spec.name} memory from ${file.name}${skipped ? ` (${skipped} outside the presets and setup skipped)` : ''}.` +
        `${this.baseline ? ' WRITE sends what differs from the unit.' : ' READ ALL, then WRITE, to send it to the unit.'}`);
      this.render();
    } catch (e) {
      this.error(e as Error);
    }
  }

  /** The presets and setup as 11 block writes of 64 bytes, on the unit's channel. */
  fileBytes(): Uint8Array {
    const id = unitId(this.channel);
    const parts: Uint8Array[] = [];
    for (const r of this.bank.regions()) {
      for (const c of chunks(r, MAX_BLOCK)) {
        parts.push(this.codec.writeBlock(id, c.address, this.bank.image.slice(c.address - this.bank.start, c.address - this.bank.start + c.length)));
      }
    }
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  async saveFile(): Promise<void> {
    try {
      const done = await saveSyx(new Blob([this.fileBytes() as BlobPart], { type: 'application/octet-stream' }), FILE_KEY, 'switchblade.syx');
      if (done) this.status(done);
    } catch (e) {
      this.error(e as Error);
    }
  }

  // =========================================================================
  // Feedback

  private status(t: string): void {
    this.statusEl.textContent = t;
    this.statusEl.classList.remove('err');
    this.log(t);
  }

  private error(e: Error): void {
    this.statusEl.textContent = e.message;
    this.statusEl.classList.add('err');
    this.log(`ERROR: ${e.message}`);
    console.error(e);
  }

  private log(t: string): void {
    this.logEl.prepend(h('div', { text: `${new Date().toLocaleTimeString()}  ${t}` }));
    while (this.logEl.childElementCount > 50) this.logEl.lastElementChild!.remove();
  }

  private blink(dir: 'in' | 'out'): void {
    const el = this.midiLeds[dir];
    el.classList.add('on');
    clearTimeout(Number(el.dataset.t));
    el.dataset.t = String(setTimeout(() => el.classList.remove('on'), 90));
  }

  // =========================================================================
  // Persistence (browser storage only)

  private settings(): { channel?: number; input?: string; output?: string; view?: 'grid' | 'devices' } {
    try {
      return JSON.parse(localStorage.getItem('sb-editor') ?? '{}');
    } catch {
      return {};
    }
  }

  private saveSettings(): void {
    try {
      localStorage.setItem('sb-editor', JSON.stringify({
        channel: this.channel,
        input: this.inSel.selectedOptions[0]?.text,
        output: this.outSel.selectedOptions[0]?.text,
        view: this.view,
      }));
    } catch { /* storage unavailable */ }
  }

  private setChannel(ch: number): void {
    if (ch !== this.channel) {
      this.revision = null;
      this.modelCode = null;
    }
    this.channel = ch;
    this.chSel.value = String(ch);
    this.saveSettings();
    this.renderMidi();
  }

  /** Settings and memory saved in this browser; false when there is no memory (first start). */
  private restore(): boolean {
    const ch = Number(this.settings().channel ?? 0);
    // DEVICES unless GRID was the last view picked.
    this.view = this.settings().view === 'grid' ? 'grid' : 'devices';
    this.channel = Number.isInteger(ch) && ch >= 0 && ch < 16 ? ch : 0;
    try {
      const m = JSON.parse(localStorage.getItem('sb-memory') ?? 'null');
      if (m?.bank) {
        // The model the memory was saved as (older saves are 8B memory).
        const found = modelByCode(m.model ?? SB8B.code);
        const spec = found?.supported ? found : SB8B;
        this.bank = new Memory(spec, fromB64(m.bank));
        this.baseline = m.baseline ? new Memory(spec, fromB64(m.baseline)) : null;
        this.current = Math.max(0, Math.min(spec.presets - 1, m.current ?? 0));
        this.unit = spec;
        return true;
      }
    } catch { /* ignore */ }
    return false;
  }

  private persistTimer = 0;
  private persistSoon(): void {
    clearTimeout(this.persistTimer);
    this.persistTimer = window.setTimeout(() => {
      try {
        localStorage.setItem('sb-memory', JSON.stringify({
          model: this.bank.spec.code, bank: toB64(this.bank.image), baseline: this.baseline ? toB64(this.baseline.image) : null, current: this.current,
        }));
      } catch { /* storage unavailable */ }
    }, 300);
  }

  // =========================================================================
  // DOM

  private build(): void {
    const scaler = h('div', { class: 'scaler' });
    scaler.append(this.buildPanel(), this.buildMatrix(), this.buildMidiUnit(), this.buildLibrary());
    this.root.append(scaler);
    const fit = () => {
      const cs = getComputedStyle(this.root);
      const w = this.root.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      scaler.style.setProperty('zoom', String(Math.min(1.25, w / 1520)));
    };
    new ResizeObserver(fit).observe(this.root);
    fit();

    this.fileInput = h('input', { type: 'file', accept: '.syx,application/octet-stream', hidden: '' });
    this.fileInput.addEventListener('change', () => {
      const f = this.fileInput.files?.[0];
      if (f) void this.loadFile(f);
      this.fileInput.value = '';
    });
    this.root.append(this.fileInput);
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      const f = e.dataTransfer?.files?.[0];
      if (f) void this.loadFile(f);
    });
  }

  private ear(): HTMLElement {
    return h('div', { class: 'ear' });
  }

  private buildPanel(): HTMLElement {
    // Layout from a photo of the user's 8B: brand, the 2 × 16 LCD, DOWN, UP/DOIT and
    // SELECT (CLEAR under DOWN + UP/DOIT), MODE apart, the PLAY / PROG / CONTINUOUS
    // LEDs and the model name. No power switch on the front.
    const mk = (id: 'mode' | 'select' | 'down' | 'up', legend: string, title: string, fn: () => void) => {
      this.keys[id] = new PanelKey({ legend, title, onClick: fn });
      return this.keys[id].el;
    };
    const ind = (l: HTMLElement, text: string, title: string) => h('div', { class: 'ind', title }, l, h('span', { class: 'gold', text }));
    this.lcd.onCellClick = (r, c) => this.clickLcd(r, c);
    return h('section', { class: 'unit sb', 'aria-label': 'Sound Sculpture Switchblade front panel' },
      this.ear(),
      h('div', { class: 'face' },
        h('div', { class: 'sb-title', text: 'BALANCED CONTINUOUS MATRIX ROUTING SYSTEM' }),
        h('div', { class: 'brand' },
          h('div', { class: 'brand-maker', text: 'Sound' }),
          h('div', { class: 'brand-maker', text: 'Sculpture' })),
        h('div', { class: 'lcd-bezel' }, this.lcd.el),
        h('div', { class: 'pkeys' },
          h('div', { class: 'pkeys-edit' },
            mk('down', 'DOWN', 'DOWN (↓) — previous value · DOWN + UP/DOIT together (Delete) clears', () => this.adjust(-1)),
            mk('up', 'UP/DOIT', 'UP/DOIT (↑) — next value', () => this.adjust(1)),
            mk('select', 'SELECT', 'SELECT (Enter) — move the cursor to the next item', () => this.pressSelect()),
            h('div', { class: 'clear-mark', title: 'DOWN + UP/DOIT together (Delete) clears' },
              h('span', { class: 'tick' }), h('span', { text: 'CLEAR' }), h('span', { class: 'tick' }))),
          mk('mode', 'MODE', 'MODE (Tab) — PLAY → group selection → menus → PLAY', () => this.pressMode())),
        h('div', { class: 'inds' },
          ind(this.playLed, 'PLAY', 'PLAY: lit in play mode'),
          ind(this.progLed, 'PROG', 'PROG: lit while programming (a guess; the manual does not describe it)'),
          ind(this.contLed, 'CONTINUOUS', 'CONTINUOUS: lit when the preset has continuous control, a gain range or autosweep (a guess; the manual does not describe it)')),
        h('div', { class: 'sb-model' }, h('span', { class: 'sb-name', text: 'Switchblade' }), this.modelNum)),
      this.ear());
  }

  /** Clicking an item on the LCD moves the cursor there. */
  private clickLcd(r: number, c: number): void {
    if (this.menu === 'wait') return;
    const fields = this.screen().cursors;
    const f = fields.findIndex((x) => x[0] === r && c >= x[1] && c < x[2]);
    if (f < 0 || this.skipField(f)) return;
    if (this.menu === 'group') this.group = f;
    this.field = f;
    this.render();
  }

  private buildMatrix(): HTMLElement {
    this.matrixTitle = h('div', { class: 'midi-title' });
    this.matrixExtra = h('div', { class: 'mx-extra' });
    const grid = h('div', { class: 'mx-grid' });
    this.matrixEl = grid;
    this.layoutMatrix();
    this.ctlLegend = h('div', { class: 'mx-legend' });
    this.ctlParts = [false, true].map((up) => {
      const cc = h('input', { type: 'number', min: '0', max: '127', class: 'cc-input', 'aria-label': `${up ? '▲' : '▼'} controller number`,
        title: `Control Change number of the ${up ? '▲' : '▼'} controller (setup, the same in every preset; sent to the unit with WRITE)` }) as HTMLInputElement;
      cc.addEventListener('change', () => {
        const v = Math.max(0, Math.min(127, Math.round(Number(cc.value)) || 0));
        if (up) this.bank.setup.ccUp = v;
        else this.bank.setup.ccDown = v;
        this.changed();
      });
      const count = h('span', { class: 'ctl-count' }), note = h('span', { class: 'ctl-note' });
      const item = h('div', { class: `ctl-item ${up ? 'up' : 'dn'}` },
        h('b', { class: 'ctl-badge', text: up ? '▲' : '▼' }), h('span', { text: 'CC' }), cc, count, note);
      item.addEventListener('mouseenter', () => { this.matrixEl.classList.add(up ? 'hl-up' : 'hl-dn'); this.panel.highlight(up ? 'hl-up' : 'hl-dn'); });
      item.addEventListener('mouseleave', () => { this.matrixEl.classList.remove('hl-up', 'hl-dn'); this.panel.highlight(null); });
      this.ctlLegend.append(item);
      return { up, cc, count, note };
    });
    this.ctlHelp = h('span', { class: 'ctl-help' });
    this.ctlLegend.append(this.ctlHelp);
    this.panel = new DevicePanel({
      select: (i, o, f) => this.editPatch(i, o, f),
      connect: (i, o) => this.connectPatch(i, o),
      set: (i, o, start, end, up, f) => this.setPatchGains(i, o, start, end, up, f),
      remove: (i, o) => this.removePatch(i, o),
      moved: (id, x, y) => { this.devices.setPlace(this.current, id, { x, y }); this.saveDevices(); this.render(); },
      place: (id, p) => this.placeDevice(id, p),
      takeOff: (id) => { this.devices.takeOff(this.current, id); this.saveDevices(); this.render(); },
      edit: (d) => this.editDevices(d),
      devices: () => this.editDevices(),
      allJacks: (on) => { this.devices.allJacks = on; this.saveDevices(); this.render(); },
    });
    const viewBtn = (v: 'grid' | 'devices', text: string, title: string) => {
      const b = h('button', { class: 'rack-btn lib-btn view-btn', text, title });
      b.addEventListener('click', () => this.setView(v));
      this.viewBtns[v] = b;
      return b;
    };
    return h('section', { class: 'unit matrix' }, this.ear(), h('div', { class: 'face' },
      h('div', { class: 'lib-head' }, this.matrixTitle,
        h('div', { class: 'view-sw', role: 'group', 'aria-label': 'Matrix view' },
          viewBtn('grid', 'GRID', 'The matrix as a grid of crosspoints: inputs down, outputs across'),
          viewBtn('devices', 'DEVICES', 'The matrix as the devices wired to the Switchblade, with a cable for each patch'))),
      this.ctlLegend, grid, this.panel.el, this.matrixExtra), this.ear());
  }

  /** (Re)build the grid for the memory's model: 8 × 8 or 16 × 16. */
  private layoutMatrix(): void {
    const grid = this.matrixEl, ins = this.spec.ins, outs = this.spec.outs;
    this.matrixSpec = this.spec;
    this.outHeads = [];
    this.inHeads = [];
    this.cells = [];
    grid.replaceChildren(h('div', { class: 'mx-corner', text: 'IN ↓  OUT →' }));
    grid.style.setProperty('--outs', String(outs));
    grid.classList.toggle('wide', outs > 8);
    for (let o = 0; o < outs; o++) {
      const head = h('div', { class: 'mx-head out', title: `Click to name OUT ${o + 1} (setup, sent to the unit with WRITE)` });
      head.addEventListener('click', () => this.editIoName(true, o));
      this.outHeads.push(head);
      grid.append(head);
    }
    for (let i = 0; i < ins; i++) {
      const head = h('div', { class: 'mx-head in', title: `Click to name IN ${i + 1} (setup, sent to the unit with WRITE)` });
      head.addEventListener('click', () => this.editIoName(false, i));
      this.inHeads.push(head);
      grid.append(head);
      const row: HTMLElement[] = [];
      for (let o = 0; o < outs; o++) {
        const cell = h('button', { class: 'mx-cell' });
        const partOf = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>('[data-part]')?.dataset.part;
        // A click only moves the LCD cursor; the controller changes on a double click, so a stray click edits nothing.
        cell.addEventListener('click', (e) => {
          const part = partOf(e);
          const range = this.cellRange(i, o);
          this.editPatch(i, o, part === 'end' ? 3 : part === 'ctl' && range ? 4 : 2);
        });
        cell.addEventListener('dblclick', (e) => {
          const part = partOf(e);
          if (part === 'ctl') this.toggleController(i, o);
          else if (part === 'up' || part === 'dn') this.toggleController(i, o, part === 'up');
        });
        row.push(cell);
        grid.append(cell);
      }
      this.cells.push(row);
    }
  }

  /**
   * Type the name of an input or output in its matrix header (8 characters, as in the
   * I/O DEF menu, which the LCD shows meanwhile). Enter or clicking away keeps it, Esc cancels.
   */
  editIoName(out: boolean, j: number): void {
    if (this.menu === 'wait' || this.ioEditing) return;
    const s = this.bank.setup;
    const head = (out ? this.outHeads : this.inHeads)[j];
    const before = out ? s.outName(j) : s.inName(j);
    this.ioEditing = { out, j };
    this.jack = out ? this.spec.ins + j : j;
    this.go('iodef', 1);
    const input = h('input', {
      class: 'io-input', maxlength: String(IO_NAME_LEN), spellcheck: 'false',
      'aria-label': `Name of ${out ? 'OUT' : 'IN'} ${j + 1}`, placeholder: `${out ? 'OUT' : 'IN'} ${j + 1}`,
    });
    input.value = before.trimEnd();
    const set = (v: string) => (out ? s.setOutName(j, v) : s.setInName(j, v));
    let done = false;
    const finish = (keep: boolean) => {
      if (done) return;
      done = true;
      if (!keep) set(before);
      this.ioEditing = null;
      this.render();
    };
    input.addEventListener('input', () => {
      input.value = input.value.replace(/[^\x20-\x7e]/g, '');
      set(input.value);
      this.field = Math.min(IO_NAME_LEN, Math.max(1, (input.selectionStart ?? 0) + 1));
      this.render();
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('click', (e) => e.stopPropagation());
    head.replaceChildren(h('b', { text: `${out ? 'OUT' : 'IN'} ${j + 1}` }), input);
    input.focus();
    input.select();
  }

  private buildMidiUnit(): HTMLElement {
    this.inSel = h('select', { 'aria-label': 'MIDI input' });
    this.outSel = h('select', { 'aria-label': 'MIDI output' });
    this.chSel = h('select', { 'aria-label': 'Switchblade MIDI channel', title: 'The Switchblade\'s own MIDI channel (I/O DEF menu, after the last output). FIND UNIT sets it.' });
    for (let i = 0; i < 16; i++) this.chSel.append(h('option', { value: String(i), text: String(i + 1) }));
    this.chSel.value = String(this.channel);
    this.inSel.addEventListener('change', () => { this.midi.selectInput(this.inSel.value || null); this.saveSettings(); this.renderMidi(); });
    this.outSel.addEventListener('change', () => { this.midi.selectOutput(this.outSel.value || null); this.saveSettings(); this.renderMidi(); });
    this.chSel.addEventListener('change', () => { this.setChannel(Number(this.chSel.value)); this.render(); });

    const btn = (id: string, label: string, fn: () => void, title: string) => {
      const b = h('button', { class: 'rack-btn', title, text: label });
      b.addEventListener('click', fn);
      this.btns[id] = b;
      return b;
    };
    this.midiLeds = { in: led('green'), out: led('amber') };
    this.statusEl = h('div', { class: 'status', role: 'status' });
    this.logEl = h('div', { class: 'log' });
    this.unitEl = h('div', { class: 'silk unit-info' });
    const field = (label: string, ctl: HTMLElement) => h('label', { class: 'field' }, h('span', { class: 'silk', text: label }), ctl);

    return h('section', { class: 'unit midi' }, this.ear(), h('div', { class: 'face' },
      h('div', { class: 'midi-brand' }, h('div', { class: 'midi-title', text: 'MIDI' }), h('div', { class: 'silk', text: 'SYSTEM EXCLUSIVE' }),
        h('div', { class: 'midi-leds' }, h('span', { class: 'silk', text: 'IN' }), this.midiLeds.in, h('span', { class: 'silk', text: 'OUT' }), this.midiLeds.out),
        this.unitEl),
      h('div', { class: 'midi-ports' },
        btn('connect', 'CONNECT', () => void this.connect(), 'Request Web MIDI access (with SysEx)'),
        field('IN', this.inSel), field('OUT', this.outSel), field('CH', this.chSel)),
      h('div', { class: 'midi-actions' },
        btn('find', 'FIND UNIT', () => void this.findUnit(), 'Poll MIDI channels 1–16 for a Switchblade and ask its firmware revision'),
        btn('readAll', 'READ ALL', () => void this.readAll(), 'Read the setup and every preset from the unit'),
        btn('readPreset', 'READ PRESET', () => void this.readPreset(), 'Read the selected preset from the unit'),
        btn('write', 'WRITE', () => void this.writeChanges(), 'Write the bytes that differ from the unit, reading each back'),
        btn('play', 'PLAY ON UNIT', () => this.playOnUnit(), 'Leave remote mode and play the selected preset on the unit (04)'),
        btn('load', 'LOAD .SYX', () => this.fileInput.click(), 'Load a Switchblade .syx file'),
        btn('save', 'SAVE .SYX', () => void this.saveFile(), 'Save the presets and setup as a .syx file (you choose the name)')),
      h('div', { class: 'midi-status' }, this.statusEl, this.logEl)), this.ear());
  }

  private buildLibrary(): HTMLElement {
    const list = h('div', { class: 'lib-list', role: 'listbox', 'aria-label': 'Presets' });
    this.libList = list;
    for (let k = 0; k < Math.max(...MODELS.filter((m) => m.supported).map((m) => m.presets)); k++) {
      const row = h('div', { class: 'lib-row', role: 'option' });
      row.addEventListener('click', () => this.selectPreset(k));
      row.addEventListener('dblclick', () => this.editPresetName(k));
      this.libRows.push(row);
      list.append(row);
    }
    const b = (id: 'init' | 'copy' | 'paste' | 'name', title: string, fn: () => void) => {
      this.libBtns[id] = h('button', { class: 'rack-btn lib-btn', title });
      this.libBtns[id].addEventListener('click', fn);
      return this.libBtns[id];
    };
    const cols = ['#', 'Name', 'Patches', 'Sweep', 'Relays', 'PC', ''];
    const head = () => h('div', { class: 'lib-cols' }, ...cols.map((t) => h('span', { text: t })));
    return h('section', { class: 'unit library' }, this.ear(), h('div', { class: 'face' },
      h('div', { class: 'lib-head' }, h('div', { class: 'midi-title', text: 'PRESETS' }),
        h('div', { class: 'silk', text: 'click to select · double-click or N to name · * = not written to the unit' }),
        this.setupFlag = h('div', { class: 'silk setup-flag', text: 'SETUP *', title: 'The setup (names, channels, controllers) has changes not written to the unit' }),
        b('name', 'Name the selected preset (N, or double-click its row). The name is stored in the unit with WRITE.', () => this.editPresetName()),
        b('copy', 'Copy the selected preset (C)', () => this.copyPreset()),
        b('paste', 'Paste the copied preset over the selected one (V)', () => this.pastePreset()),
        b('init', 'Clear the selected preset (DOWN + UP/DOIT under PRSET on the unit)', () => this.initPreset())),
      h('div', { class: 'lib-scroll' }, h('div', { class: 'lib-heads' }, head(), head()), list)), this.ear());
  }

  private wireKeyboard(): void {
    document.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
      const naming = this.menu === 'name' || (this.menu === 'iodef' && this.field >= 1 && this.field <= IO_NAME_LEN);
      if (naming && e.key.length === 1 && e.key >= ' ' && e.key <= '~') {
        if (this.typeChar(e.key)) e.preventDefault();
        return;
      }
      const k = e.key.toLowerCase();
      // In PLAY, ↑/↓ follow the preset list (↑ = previous); in the menus ↑ is UP/DOIT.
      const list = this.menu === 'play';
      if (e.key === 'ArrowUp') this.adjust(list ? -1 : 1);
      else if (e.key === 'ArrowDown') this.adjust(list ? 1 : -1);
      else if (e.key === 'ArrowRight' && naming) this.pressSelect();
      else if (e.key === 'ArrowLeft' && naming) this.field = Math.max(this.menu === 'iodef' ? 1 : 0, this.field - 1);
      else if (e.key === 'Tab' && !e.shiftKey) this.pressMode();
      else if (e.key === 'Enter') this.pressSelect();
      else if (e.key === 'Delete' || e.key === 'Backspace') this.clearMenu();
      else if (e.key === 'Escape') this.menu === 'wait' ? this.busy?.abort() : this.go('play');
      else if (e.key === ' ' && this.menu === 'patch') this.toggleController(this.patchIn, this.patchOut);
      else if (k === 'n' && this.menu === 'play') this.editPresetName();
      else if (k === 'c' && this.menu === 'play') this.copyPreset();
      else if (k === 'v' && this.menu === 'play') this.pastePreset();
      else return;
      e.preventDefault();
      this.render();
    });
  }

  // =========================================================================
  // Rendering

  render(): void {
    this.persistSoon();
    this.renderDisplay();
    this.renderMatrix();
    this.renderLibrary();
    this.renderMidi();
  }

  /** The LCD text of the current menu and the cursor position of each of its items. */
  private screen(): { lines: string[]; cursors: [number, number, number][] } {
    const p = this.preset, s = this.bank.setup, off = this.spec.gainOffsetDb;
    switch (this.menu) {
      case 'wait':
        return { lines: ['MIDI TRANSFER', this.progress], cursors: [] };
      case 'play':
        return {
          lines: [`${two(this.current + 1)} ${p.name}`, `${SWEEP_SHORT[p.sweepType].padEnd(8)} ${Array.from({ length: this.spec.relays }, (_, i) => `${i + 1}${p.relay(i) ? '+' : '-'}`).join(' ')}`],
          cursors: [[0, 0, 2]],
        };
      case 'group':
        // As on a real 8B (user's photo): "PROGRAMMING SELECT" / "PRSET SETUP PRSTMNGR".
        return { lines: ['PROGRAMMING SELECT', 'PRSET SETUP PRSTMNGR'], cursors: [[1, 0, 5], [1, 6, 11], [1, 12, 20]] };
      case 'name':
        return { lines: ['PRESET NAME', p.name], cursors: Array.from({ length: NAME_LEN }, (_, i) => [1, i, i + 1]) };
      case 'patch': {
        const at = p.find(this.patchIn, this.patchOut);
        const g = at >= 0 ? p.slot(at) : null;
        const start = g ? gainText(g.start, off) : 'OFF';
        const range = g && g.start !== g.end;
        const end = range ? gainText(g.end, off) : '';
        return {
          lines: [`${this.inLabel(this.patchIn).padEnd(8).slice(0, 8)}${this.outLabel(this.patchOut).padEnd(8).slice(0, 8)}`,
            `${start.padEnd(6)} ${end.padEnd(6)}  ${range ? (g.up ? '▲' : '▼') : ' '}`],
          cursors: [[0, 0, 8], [0, 8, 16], [1, 0, 6], [1, 7, 13], [1, 15, 16]],
        };
      }
      case 'midiout': {
        const outs = this.midiOutputs();
        if (!outs.length) return { lines: ['MIDI OUT', 'NO CHANNELS SET'], cursors: [] };
        const o = outs[Math.min(this.midiOutSel, outs.length - 1)];
        const v = p.programChange(o);
        return {
          lines: [`${this.outLabel(o).padEnd(8).slice(0, 8)} CH${two((s.outChannel(o) ?? 0) + 1)}`, `PROG ${v === null ? 'OFF' : three(v + 1)}`],
          cursors: [[0, 0, 8], [1, 5, 8]],
        };
      }
      case 'relays':
        return {
          lines: ['CONTROL OUTPUTS', Array.from({ length: this.spec.relays }, (_, i) => `${i + 1}${p.relay(i) ? '+' : '-'}`).join(' ')],
          cursors: Array.from({ length: this.spec.relays }, (_, i) => [1, 3 * i, 3 * i + 2]),
        };
      case 'sweep':
        return { lines: ['AUTOSWEEP', `${SWEEP_SHORT[p.sweepType].padEnd(8)} T${three(p.sweepTime)}`], cursors: [[1, 0, 8], [1, 9, 13]] };
      case 'iodef': {
        const isOut = this.jack >= this.spec.ins, j = isOut ? this.jack - this.spec.ins : this.jack;
        const ch = isOut ? s.outChannel(j) : null;
        return {
          lines: [`${isOut ? 'OUT' : 'IN '} ${two(j + 1)}${isOut ? ` ${ch === null ? 'NOCH' : `CH${two(ch + 1)}`}` : ''}`,
            `${isOut ? s.outName(j) : s.inName(j)}${isOut ? ` RA>${s.remoteAdjust(j) ? 'ON' : 'OFF'}` : ''}`],
          cursors: [[0, 0, 6], ...Array.from({ length: IO_NAME_LEN }, (_, i) => [1, i, i + 1] as [number, number, number]), [0, 7, 11], [1, 9, 15]],
        };
      }
      case 'relaytype':
        return {
          // As on a real 8B (user's photo): "RELAY TYPES" / "1P  2P", cursor under the letter.
          lines: ['RELAY TYPES', Array.from({ length: this.spec.relays }, (_, i) => `${i + 1}${s.relayPulse(i) ? 'P' : 'S'}`).join('  ')],
          cursors: Array.from({ length: this.spec.relays }, (_, i) => [1, 4 * i + 1, 4 * i + 2]),
        };
      case 'controller':
        return { lines: ['CONTROLLER', `${this.ctlUp ? '▲' : '▼'} ${three(this.ctlUp ? s.ccUp : s.ccDown)}`], cursors: [[1, 0, 1], [1, 2, 5]] };
    }
  }

  private fieldCount(): number {
    return Math.max(1, this.screen().cursors.length);
  }

  private renderDisplay(): void {
    const { lines, cursors } = this.screen();
    if (this.menu === 'group') this.field = this.group;
    // The unit's cursor is an underscore under one character (user's photos): the first of the item.
    // The ranges stay whole for clicks on the LCD.
    const c = cursors[this.field];
    this.lcd.set(lines, c ? [c[0], c[1], c[1] + 1] : null);
    this.playLed.classList.toggle('on', this.menu === 'play');
    this.modelNum.textContent = this.spec.name.replace(/^Switchblade\s*/, '');
    this.progLed.classList.toggle('on', this.menu !== 'play' && this.menu !== 'wait');
    this.contLed.classList.toggle('on', this.preset.sweepType !== 0 || this.preset.patches().some((x) => x.start !== x.end));
  }

  private renderMatrix(): void {
    if (this.matrixSpec !== this.spec) this.layoutMatrix();
    const p = this.preset, off = this.spec.gainOffsetDb, ins = this.spec.ins, outs = this.spec.outs;
    this.matrixTitle.textContent = p.name.trim() || `PRESET ${two(this.current + 1)}`;
    this.renderLegend();
    const ed = this.ioEditing;
    for (let o = 0; o < Math.max(ins, outs); o++) {
      const name = (out: boolean) => {
        const el = h('span', { text: (out ? this.bank.setup.outName(o) : this.bank.setup.inName(o)).trim() });
        if (this.nameUnsent(out, o)) el.append(h('em', { class: 'unsent', text: '*', title: 'Name not written to the unit' }));
        return el;
      };
      if (o < outs && !(ed?.out && ed.j === o)) this.outHeads[o].replaceChildren(h('b', { text: `OUT ${o + 1}` }), name(true));
      if (o < ins && !(ed && !ed.out && ed.j === o)) this.inHeads[o].replaceChildren(h('b', { text: `IN ${o + 1}` }), name(false));
    }
    const shown = new Set<number>();
    // 16 columns are narrower: a range's gains are written without the space before "dB".
    const wide = outs > 8;
    for (let i = 0; i < ins; i++) {
      for (let o = 0; o < outs; o++) {
        const s = p.find(i, o);
        const cell = this.cells[i][o];
        const g = s >= 0 ? p.slot(s) : null;
        if (g) shown.add(s);
        const range = !!g && g.start !== g.end;
        // A range on 16 columns is written "−12dB" without the space, so it still fits.
        const db = (c: number) => (wide && range ? gainText(c, off) : gainText(c, off).replace('dB', ' dB'));
        const part = (name: string, text: string, title: string) => h('span', { class: `mx-${name}`, text, title, 'data-part': name });
        // Rebuild only when the content changes: a click re-renders, and replacing the badge
        // under the mouse would keep the browser from seeing a double click.
        const sig = g ? `${g.start}/${g.end}/${g.up}/${wide}/${off}` : "";
        if (cell.dataset.sig === sig && cell.childNodes.length) { /* unchanged */ }
        else if (!g) cell.replaceChildren('·');
        else if (!range) cell.replaceChildren(part('start', db(g.start), 'Gain: click, then DOWN / UP/DOIT (↓ / ↑)'),
          // No controller yet: both, side by side, on hover. Double-click one to sweep this patch with it.
          h('span', { class: 'mx-pick' },
            part('up', '▲', 'Double-click to make this patch a gain range on the ▲ controller'),
            part('dn', '▼', 'Double-click to make this patch a gain range on the ▼ controller')));
        else cell.replaceChildren(part('start', db(g.start), 'Start gain (controller all the way up)'), wide ? '→' : ' → ',
          part('end', db(g.end), 'End gain (controller all the way down)'),
          part('ctl', g.up ? '▲' : '▼', `On the ${g.up ? '▲' : '▼'} controller: double-click to switch to ${g.up ? '▼' : '▲'}`));
        cell.dataset.sig = sig;
        cell.classList.toggle('on', !!g);
        cell.classList.toggle('range', range);
        cell.classList.toggle('dn', range && !g.up);
        cell.classList.toggle('up', range && g.up);
        cell.classList.toggle('sel', this.menu === 'patch' && this.patchIn === i && this.patchOut === o);
        cell.title = `${this.inLabel(i)} → ${this.outLabel(o)}${g ? `: ${gainText(g.start, off)}${g.start !== g.end ? ` → ${gainText(g.end, off)}, ${g.up ? '▲' : '▼'} controller` : ''} (slot ${s + 1})` : ': not connected'}\nClick a gain, then DOWN / UP/DOIT (↓ / ↑) change it; double-click ▼ ▲ for the controller`;
      }
    }
    // Slots the grid cannot show: a second slot for the same crosspoint, or jacks this model does not have.
    const extra = p.patches().filter((x) => !shown.has(x.slot));
    this.matrixExtra.textContent = extra.length
      ? `Slots not shown in the grid (kept as they are): ${extra.map((x) => `${x.slot + 1}: IN ${x.input + 1} → OUT ${x.output + 1} ${gainText(x.start, off)}${x.start !== x.end ? `→${gainText(x.end, off)}` : ''}`).join(' · ')}`
      : '';
    this.matrixEl.classList.toggle('busy', this.menu === 'wait');
    this.renderPanel();
  }

  /** What the devices panel is drawn from: the preset's cables, the jacks they use, the jacks' names. */
  private panelParts() {
    const p = this.preset, s = this.bank.setup, ins = this.spec.ins, outs = this.spec.outs;
    const cables: PanelCable[] = p.patches().filter((x) => x.input < ins && x.output < outs && p.find(x.input, x.output) === x.slot);
    // Only patches bring devices and jacks onto the panel: the crosspoint the LCD (or the grid) is on does not.
    const used = { ins: new Set(cables.map((c) => c.input)), outs: new Set(cables.map((c) => c.output)), links: cables };
    // The jack's name on the unit, or "IN 3" while it has none.
    const jackName = (out: boolean, j: number) => (out ? s.outName(j) : s.inName(j)).trim() || `${out ? 'OUT' : 'IN'} ${j + 1}`;
    return { ins, outs, cables, used, jackName };
  }

  /** The DEVICES view: the same preset as the grid, one cable per crosspoint the grid shows. */
  private renderPanel(): void {
    const dev = this.view === 'devices';
    this.matrixEl.hidden = dev;
    this.panel.el.hidden = !dev;
    for (const v of ['grid', 'devices'] as const) {
      this.viewBtns[v].classList.toggle('on', this.view === v);
      this.viewBtns[v].setAttribute('aria-pressed', String(this.view === v));
    }
    this.ctlHelp.textContent = dev
      ? 'Hover ▼ ▲ to light the cables each controller sweeps'
      : 'Click a gain to change it with DOWN / UP/DOIT (↓ / ↑); double-click ▼ ▲ to switch the controller, or to give a fixed gain a range';
    if (!dev) return;
    this.loadDevices();
    const s = this.bank.setup, off = this.spec.gainOffsetDb;
    const { ins, outs, cables, used, jackName } = this.panelParts();
    const jackLabel = (out: boolean, j: number) => {
      const n = (out ? s.outName(j) : s.inName(j)).trim();
      return `${out ? 'OUT' : 'IN'} ${j + 1}${n ? ` ${n}` : ''}`;
    };
    const k = this.current;
    this.panel.render({
      ins, outs, cables,
      devices: this.devices.placed(k, ins, outs, used, jackName),
      list: this.devices.devices.map((d) => {
        const own = { toUnit: d.toUnit.filter((j) => j < ins), fromUnit: d.fromUnit.filter((j) => j < outs) };
        return {
          id: d.id, name: d.name, color: d.color ?? DEFAULT_DEVICE_COLOR,
          jacks: [...own.fromUnit.map((j) => `OUT ${j + 1}`), ...own.toUnit.map((j) => `IN ${j + 1}`)].join(', '),
          state: DeviceSet.uses({ ...d, ...own }, used) ? 'used' as const : this.devices.onPanel(k, d.id) ? 'on' as const : 'off' as const,
        };
      }),
      sel: this.menu === 'patch' ? { input: this.patchIn, output: this.patchOut } : null,
      jackLabel,
      jackName,
      unsent: (out, j) => this.nameUnsent(out, j),
      finalOut: (o) => s.remoteAdjust(o),
      gain: (c) => gainText(c, off),
      allJacks: this.devices.allJacks,
      busy: this.menu === 'wait',
    });
  }

  private cellRange(i: number, o: number): boolean {
    const at = this.preset.find(i, o);
    return at >= 0 && this.preset.slot(at).start !== this.preset.slot(at).end;
  }

  /** The ▼ / ▲ legend: each controller's CC number and the cells of this preset that follow it. */
  private renderLegend(): void {
    const p = this.preset, s = this.bank.setup;
    const ranges = p.patches().filter((x) => x.start !== x.end);
    for (const c of this.ctlParts) {
      if (document.activeElement !== c.cc) c.cc.value = String(c.up ? s.ccUp : s.ccDown);
      const n = ranges.filter((x) => x.up === c.up).length;
      c.count.textContent = `${n} ${n === 1 ? 'cell' : 'cells'}`;
      // ▲ patches follow the autosweep instead of the pedal when the preset's autosweep is on (manual, "Using MIDI continuous control").
      c.note.textContent = c.up && p.sweepType !== 0 ? 'autosweep ON in this preset: ▲ follows the sweep, not the pedal' : '';
    }
  }

  /** The list's relay column: one toggle per relay, lit when the preset closes it. */
  private relayCell(k: number, p: Preset): HTMLElement {
    return h('span', { class: 'relays' }, ...Array.from({ length: this.spec.relays }, (_, i) => {
      const s = this.bank.setup, on = p.relay(i);
      const type = !s.hasRelayTypes ? 'type set on the unit (SETUP → CONTROL OUTPUT CONFIGURATION)'
        : `type ${s.relayPulse(i) ? 'pulse (P)' : 'steady state (S)'} (SETUP → RELAY TYPES)`;
      const b = h('button', {
        class: `relay-tgl${on ? ' on' : ''}`, text: String(i + 1), 'aria-pressed': String(on),
        title: `Preset ${k + 1}: relay ${i + 1} ${on ? 'on (closed)' : 'off (open)'}, ${type}. Double-click to turn it ${on ? 'off' : 'on'}.`,
      });
      // A click selects the row as usual; a double-click switches the relay (not naming the preset).
      b.addEventListener('dblclick', (e) => { e.stopPropagation(); this.toggleRelay(k, i); });
      return b;
    }));
  }

  /** Switch relay i of preset k from the list (double-click), and select that preset. */
  private toggleRelay(k: number, i: number): void {
    if (this.menu === 'wait') return;
    const p = this.bank.preset(k);
    p.setRelay(i, !p.relay(i));
    if (k !== this.current) this.selectPreset(k);
    else this.changed();
  }

  private renderLibrary(): void {
    const k0 = this.current;
    this.libBtns.init.textContent = `CLEAR PRESET ${k0 + 1}`;
    this.setupFlag.hidden = !this.setupUnsent;
    this.libBtns.copy.textContent = 'COPY';
    this.libBtns.name.textContent = `NAME PRESET ${k0 + 1}`;
    this.libBtns.name.disabled = this.menu === 'wait' || this.nameEditing !== null;
    this.libBtns.paste.textContent = 'PASTE';
    this.libBtns.paste.disabled = !this.clipboard || this.menu === 'wait';
    this.libBtns.init.disabled = this.menu === 'wait';
    // Two columns of rows, and room for each relay's toggle.
    this.libList.style.setProperty('--rows', String(Math.ceil(this.spec.presets / 2)));
    this.libList.parentElement!.parentElement!.style.setProperty('--relays', String(this.spec.relays));
    for (let k = 0; k < this.libRows.length; k++) {
      const row = this.libRows[k];
      row.hidden = k >= this.spec.presets;
      if (row.hidden) continue;
      const p = this.bank.preset(k);
      const n = p.patches().length;
      const pcs = Array.from({ length: 16 }, (_, o) => p.programChange(o)).filter((v) => v !== null).length;
      // The relay types (S/P, setup) are in the signature so the toggles' tooltips follow them.
      const s = this.bank.setup;
      const relays = Array.from({ length: this.spec.relays }, (_, i) => `${p.relay(i) ? i + 1 : '-'}${s.hasRelayTypes ? (s.relayPulse(i) ? 'P' : 'S') : ''}`).join('');
      const cells = [String(k + 1), p.name.trimEnd(), n ? String(n) : '—', p.sweepType ? SWEEP_SHORT[p.sweepType] : '', relays, pcs ? String(pcs) : '', this.presetUnsent(k) ? '*' : ''];
      // Rebuild a row only when its text changes: replacing the cells under the pointer
      // between the two clicks of a double-click would stop the browser from firing dblclick.
      const sig = cells.join('\u0001');
      if (k !== this.nameEditing && row.dataset.sig !== sig) {
        row.dataset.sig = sig;
        row.replaceChildren(...cells.map((t, i) => i === 4 ? this.relayCell(k, p)
          : h('span', { class: i === 0 ? 'n' : i === 1 ? 'name' : i === cells.length - 1 ? 'flags' : '', text: t })));
      }
      row.classList.toggle('sel', k === k0);
      row.classList.toggle('blank', n === 0);
      row.setAttribute('aria-selected', String(k === k0));
    }
  }

  private renderMidi(): void {
    if (!this.statusEl) return;
    const c = this.midi.connected, ok = this.midi.hasOutput && !!this.midi.inputId;
    const busy = (id: string) => this.busyWhat === id;
    this.btns.connect.textContent = c ? 'RESCAN' : 'CONNECT';
    this.inSel.disabled = !c;
    this.outSel.disabled = !c;
    this.chSel.disabled = !!this.busy;
    const label: Record<string, string> = { find: 'FIND UNIT', readAll: 'READ ALL', readPreset: 'READ PRESET', write: 'WRITE' };
    for (const [id, text] of Object.entries(label)) {
      this.btns[id].textContent = busy(id) ? 'STOP' : text;
      this.btns[id].disabled = !ok || (!!this.busy && !busy(id));
    }
    this.btns.write.disabled ||= !this.busy && !this.baseline;
    this.btns.play.disabled = !this.midi.hasOutput || !!this.busy;
    this.btns.load.disabled = !!this.busy;
    this.unitEl.textContent = this.modelCode === null ? 'NO UNIT FOUND'
      : `${this.modelName.toUpperCase()} · CH ${this.channel + 1}${this.revision !== null ? ` · REV ${this.revision}` : ''}`;
    if (!this.statusEl.textContent) {
      this.statusEl.textContent = SbMidi.supported
        ? 'Press CONNECT, pick the Switchblade\'s MIDI ports, then FIND UNIT and READ ALL. The unit must be in PLAY mode (green PLAY LED).'
        : 'Web MIDI is unavailable in this browser — use Chrome, Firefox, Edge or Opera. You can still load and save .syx files.';
    }
  }
}

