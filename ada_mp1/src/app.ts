// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

import { ALL_MESSAGE_LEN, CMD, splitSysex, WORKING, type Codec } from './codec.ts';
import { Mp1Midi } from './midi.ts';
import {
  Bank, CLEAN_TUBE, DIST_TUBE, FACTORY, factoryName, PARAM_BY_ID, Program, PROGRAMS, VOICINGS, type ParamId,
} from './model.ts';
import { cleanLabel, decodeLabels, encodeLabels, LABEL_MAX } from './labels.ts';
import { h, inputJack, MembraneKey, SevenSeg, staticKnob } from './ui/components.ts';

/** Front-panel modes (manual v2 pp.6-11). */
type Mode = 'play' | 'edit' | 'store' | 'channel' | 'wait';

/**
 * The 14 keys, left to right as on the unit's panel (photos of a 2.01 unit): play function below,
 * edit function on the grey band above. BANK, 0 and 1 have no edit function.
 */
type PlayFn = number | 'bank' | 'chnl' | 'PRGM' | 'MEM';
const KEYS: { id: string; bottom: string; play: PlayFn; param?: ParamId; kbd: string }[] = [
  { id: 'bank', bottom: 'BANK', play: 'bank', kbd: 'B' },
  ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => ({
    id: `d${d}`, bottom: String(d), play: d as PlayFn, kbd: String(d),
    param: ([undefined, undefined, 'od1', 'od2', 'master', 'bass', 'mid', 'treble', 'presence', 'loop'] as const)[d],
  })),
  { id: 'chnl', bottom: 'MIDI\nCHNL', play: 'chnl', param: 'depth', kbd: 'C' },
  { id: 'prgm', bottom: 'PRGM', play: 'PRGM', param: 'rate', kbd: 'P' },
  { id: 'mem', bottom: 'MEM', play: 'MEM', param: 'voicing', kbd: 'M' },
];
/** List order: as on the panel. */
const PANEL_ORDER = KEYS.filter((k) => k.param).map((k) => PARAM_BY_ID[k.param!]);
const TOP_LEGENDS: Partial<Record<ParamId, string>> = {
  od1: 'OVER\nDRIVE 1', od2: 'OVER\nDRIVE 2', master: 'MASTER\nGAIN', bass: 'BASS', mid: 'MID',
  treble: 'TREBLE', presence: 'PRESENCE', loop: 'EFFECTS\nLOOP', depth: 'DEPTH', rate: 'RATE', voicing: 'VOICING',
};

const LABEL_HELP = 'Labels are editor only: the MP-1 stores no names. They are kept in this browser and saved inside .syx files from SAVE .SYX, but never sent to the unit.';

const MAX_BANK = 12;
const READ_TIMEOUT = 6000;
const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const num = (i: number) => String(i + 1);
const NO_REPLY =
  'No reply from the MP-1. Check both MIDI cables, that the MP-1 is on the editor\'s MIDI channel (not ALL or OFF), ' +
  'that Memory Protect is OFF (STORE, hold BANK, press 8) and that the unit is not in EDIT, STORE, PRGM or MEM.';

export class App {
  // ---- data
  bank = new Bank();
  /** What the MP-1 is believed to hold (last memory received / sent / loaded). */
  baseline = new Bank();
  names: string[] = Array.from({ length: PROGRAMS }, () => '');
  current = 0;
  edit: Program = this.bank.program(0);
  /** Channel byte of the last memory message received or loaded, so an unedited file saves byte-identical. */
  private bankChannel: number | null = null;

  // ---- panel state
  mode: Mode = 'play';
  param: ParamId | null = null;
  bankEntry: number | null = null;
  storeTarget = 0;
  private storeFrom: 'play' | 'edit' = 'play';
  /** The MP-1's MIDI channel as set in the editor (0-15). */
  channel = 0;
  channelDraft = 0;
  live = false;
  private message: { frames: string[]; i: number; timer: number } | null = null;
  private waitAbort: AbortController | null = null;
  private liveTimer = 0;

  // ---- ui
  readonly midi = new Mp1Midi();
  private display = new SevenSeg(4);
  private keys = {} as Record<string, MembraneKey>;
  private voiceLeds = {} as Record<'dist' | 'clean', HTMLElement>;
  /** Program whose label is being typed in the list, if any. */
  private labelEditing: number | null = null;
  private labelBtn!: HTMLButtonElement;
  private libRows: HTMLElement[] = [];
  private initBtn!: HTMLButtonElement;
  private statusEl!: HTMLElement;
  private logEl!: HTMLElement;
  private inSel!: HTMLSelectElement;
  private outSel!: HTMLSelectElement;
  private chSel!: HTMLSelectElement;
  private liveBox!: HTMLInputElement;
  private midiLeds = {} as Record<'in' | 'out', HTMLElement>;
  private btns: Record<string, HTMLButtonElement> = {};
  private fileInput!: HTMLInputElement;

  constructor(private root: HTMLElement, private codec: Codec) {
    this.restore();
    this.build();
    this.wireMidi();
    this.wireKeyboard();
    this.render();
    void this.autoConnect();
  }

  // =========================================================================
  // Model helpers

  get editDirty(): boolean {
    return !this.edit.equals(this.bank.program(this.current));
  }

  programUnsent(i: number): boolean {
    return !this.bank.programEquals(i, this.baseline);
  }

  get anyUnsent(): boolean {
    return !this.bank.equals(this.baseline);
  }

  private loadEdit(): void {
    this.edit = this.bank.program(this.current);
  }

  /** Label shown for a program: the editor label, else the factory name while the preset is unchanged. */
  private labelOf(i: number, p: Program): { text: string; factory: boolean } {
    if (this.names[i]) return { text: this.names[i], factory: false };
    return { text: factoryName(i, p), factory: true };
  }

  // =========================================================================
  // Front-panel actions

  /** ▲ / ▼ */
  arrow(delta: number): void {
    if (this.mode === 'wait') return;
    this.clearMessage();
    if (this.bankEntry !== null) {
      this.bankEntry = Math.max(0, Math.min(MAX_BANK, this.bankEntry + delta));
      return this.render();
    }
    switch (this.mode) {
      case 'play':
        return this.selectProgram((this.current + delta + PROGRAMS) % PROGRAMS);
      case 'edit': {
        if (!this.param) return;
        const before = this.edit.get(this.param);
        this.edit.set(this.param, before + delta);
        // The unit resets MASTER GAIN to 0 when the voicing changes, "to suppress any loud surprises" (manual v1 §3.3).
        if (this.param === 'voicing' && this.edit.get('voicing') !== before) this.edit.set('master', 0);
        return this.changed();
      }
      case 'store':
        this.storeTarget = (this.storeTarget + delta + PROGRAMS) % PROGRAMS;
        return this.render();
      case 'channel':
        this.channelDraft = (this.channelDraft + delta + 16) % 16;
        return this.render();
    }
  }

  /** One of the 14 keys (k = 0 for BANK, 1-10 for 0-9, 11-13 for MIDI CHNL, PRGM, MEM). */
  pressKey(k: number): void {
    const key = KEYS[k];
    if (this.mode === 'wait') return;
    if (this.mode === 'edit') {
      if (!key.param) return;
      this.clearMessage();
      this.param = key.param;
      return this.render();
    }
    if (key.play === 'chnl') return this.pressChannel();
    if (key.play === 'PRGM' || key.play === 'MEM') return this.pressMap(key.play);
    if (this.mode === 'channel') return;
    this.clearMessage();
    const target = this.mode === 'store' ? this.storeTarget : this.current;
    if (key.play === 'bank') {
      this.bankEntry = Math.min(MAX_BANK, Math.floor((target + 1) / 10));
      return this.render();
    }
    // A ones digit completes the number: bank (tens) × 10 + digit, 1-128.
    const n = (this.bankEntry ?? Math.floor((target + 1) / 10)) * 10 + key.play;
    this.bankEntry = null;
    if (n < 1 || n > PROGRAMS) {
      this.flash('----');
      return this.render();
    }
    if (this.mode === 'store') this.commitStore(n - 1);
    else this.selectProgram(n - 1);
    this.render();
  }

  /** EDIT: enter edit mode; pressed again it abandons the edit session (manual v1 §3.2). */
  pressEdit(): void {
    if (this.mode === 'wait') return;
    this.clearMessage();
    this.bankEntry = null;
    if (this.mode === 'edit' || (this.mode === 'store' && this.storeFrom === 'edit')) {
      if (this.editDirty && !confirm(`Abandon the edits to program ${num(this.current)}? The MP-1 drops an edit session that is not stored.`)) return;
      this.loadEdit();
      this.mode = 'play';
      this.param = null;
      this.scheduleLive();
    } else {
      this.mode = 'edit';
      this.param = null;
    }
    this.render();
  }

  /** STORE: pick a location with BANK/▲▼ and a ones digit; STORE again cancels. */
  pressStore(): void {
    if (this.mode === 'wait') return;
    this.clearMessage();
    this.bankEntry = null;
    if (this.mode === 'store') {
      this.mode = this.storeFrom;
    } else {
      this.storeFrom = this.mode === 'edit' ? 'edit' : 'play';
      this.mode = 'store';
      this.storeTarget = this.current;
    }
    this.render();
  }

  private commitStore(target: number): void {
    if (target !== this.current && !this.names[target]) this.names[target] = this.names[this.current];
    this.bank.setProgram(target, this.edit);
    this.current = target;
    this.loadEdit();
    this.saveNames();
    this.mode = 'play';
    this.param = null;
    this.status(`Stored in program ${num(target)} of the editor. Press SEND ALL to write the MP-1's memory.`);
    this.render();
  }

  pressChannel(): void {
    if (this.mode === 'wait') return;
    this.clearMessage();
    this.bankEntry = null;
    if (this.mode !== 'channel') {
      if (this.mode !== 'play') return;
      this.mode = 'channel';
      this.channelDraft = this.channel;
    } else {
      this.setChannel(this.channelDraft);
      this.mode = 'play';
    }
    this.render();
  }

  private setChannel(ch: number): void {
    this.channel = ch;
    this.chSel.value = String(ch);
    this.saveSettings();
  }

  pressMap(which: 'PRGM' | 'MEM'): void {
    if (this.mode === 'wait') return;
    this.flash(which === 'PRGM' ? 'PrG' : 'MEM');
    this.status('MIDI mapping (PRGM / MEM) is set on the MP-1 itself: it is not part of the SysEx data, so the editor cannot read or write it.');
  }

  selectProgram(i: number, fromUnit = false): void {
    const next = (i + PROGRAMS) % PROGRAMS;
    if (next === this.current) return this.render();
    if (this.editDirty) {
      if (fromUnit) return this.log(`Program ${num(next)} selected on the MP-1; the editor keeps program ${num(this.current)} (unstored edits).`);
      if (!confirm(`Program ${num(this.current)} has edits that are not stored. Discard them?`)) return;
    }
    this.current = next;
    this.loadEdit();
    if (this.mode === 'edit' || this.mode === 'store' || this.mode === 'channel') this.mode = 'play';
    this.param = null;
    if (!fromUnit && this.midi.hasOutput) this.trySend(() => this.midi.programChange(this.channel, next));
    this.render();
  }

  private changed(): void {
    this.render();
    this.scheduleLive();
  }

  // =========================================================================
  // MIDI

  private wireMidi(): void {
    this.midi.onPortsChanged = () => this.refreshPorts();
    this.midi.onActivity = (d) => this.blink(d);
    this.midi.onProgramChange = (p, ch) => {
      this.log(`← program change ${p + 1} (ch ${ch + 1})`);
      if (ch === this.channel && this.mode !== 'wait') this.selectProgram(p, true);
    };
    this.midi.onSysex((m) => {
      if (this.waitAbort) return; // handled by the request in progress
      if (!this.codec.isMp1(m)) return this.log(`← SysEx (${m.length} bytes, not from an ADA unit)`);
      try {
        const d = this.codec.decode(m);
        if (d.command === CMD.all) {
          if (this.anyUnsent && !confirm('The MP-1 sent its whole memory. Replace the editor contents (unsent changes will be lost)?')) return;
          this.acceptAll(d.payload, d.channel, 'Memory received from the MP-1 (STORE + BANK + 6).');
        } else if (d.command === CMD.current) {
          this.acceptCurrent(d.payload, 'Current sound received from the MP-1 (STORE + BANK + 5).');
        } else {
          this.log(`← MP-1 message ${d.command.toString(16).padStart(2, '0').toUpperCase()} (${m.length} bytes, ignored)`);
        }
      } catch (e) {
        this.error(e as Error);
      }
    });
  }

  async connect(): Promise<void> {
    try {
      await this.midi.connect();
      this.refreshPorts();
      this.status(this.portsSummary('connected') ?? 'MIDI ready. Pick the ports connected to the MP-1 and its MIDI channel.');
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
    if (!Mp1Midi.supported || !navigator.permissions) return;
    try {
      const st = await navigator.permissions.query({ name: 'midi', sysex: true } as unknown as PermissionDescriptor);
      if (st.state !== 'granted') return;
      await this.midi.connect();
      this.refreshPorts();
      this.status(this.portsSummary('reconnected') ?? 'MIDI reconnected. Pick the ports connected to the MP-1 and its MIDI channel.');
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

  private acceptAll(payload: Uint8Array, channel: number, msg: string): void {
    this.bank = new Bank(payload);
    this.baseline = this.bank.clone();
    this.bankChannel = channel;
    this.loadEdit();
    this.mode = 'play';
    this.param = null;
    this.flash('LoAdEd');
    this.status(msg);
    this.render();
  }

  private acceptCurrent(payload: Uint8Array, msg: string): void {
    this.edit = new Program(payload.subarray(1));
    if (this.mode !== 'edit') {
      this.mode = 'edit';
      this.param = null;
    }
    this.status(`${msg} ${this.editDirty ? `It differs from program ${num(this.current)}: STORE it to keep it.` : `Same as program ${num(this.current)}.`}`);
    this.render();
  }

  private async request(kind: 'current' | 'all'): Promise<void> {
    if (this.waitAbort) return this.waitAbort.abort();
    if (kind === 'all' && this.anyUnsent && !confirm('Read the MP-1 memory? Changes not sent to the MP-1 will be lost.')) return;
    const req = kind === 'all'
      ? this.codec.encode(CMD.requestAll, this.channel, [])
      : this.codec.encode(CMD.requestCurrent, this.channel, [WORKING]);
    const want = kind === 'all' ? CMD.all : CMD.current;
    this.waitAbort = new AbortController();
    this.mode = 'wait';
    this.bankEntry = null;
    this.render();
    this.status(kind === 'all' ? 'Reading all 128 memories…' : 'Reading the current sound…');
    try {
      const m = await this.midi.waitForSysex((x) => {
        if (!this.codec.isMp1(x) || x.length < 4 || x[3] !== want) return false;
        return true;
      }, READ_TIMEOUT, { request: req, signal: this.waitAbort.signal, timeoutMessage: NO_REPLY });
      this.waitAbort = null;
      this.mode = 'play';
      const d = this.codec.decode(m);
      if (kind === 'all') this.acceptAll(d.payload, d.channel, `Memory read: 128 programs (${m.length} bytes).`);
      else this.acceptCurrent(d.payload, 'Current sound read from the MP-1.');
    } catch (e) {
      this.waitAbort = null;
      this.mode = 'play';
      if ((e as Error).message === 'Cancelled') this.status('Read cancelled.');
      else this.error(e as Error);
      this.render();
    }
  }

  readCurrent(): Promise<void> {
    return this.request('current');
  }

  readAll(): Promise<void> {
    return this.request('all');
  }

  /** Send the edit buffer to the MP-1's working register (heard at once, not stored). */
  sendCurrent(quiet = false): void {
    this.trySend(() => {
      this.midi.send(this.codec.encode(CMD.current, this.channel, [WORKING, ...this.edit.data]));
      if (!quiet) this.status(`Sound sent to the MP-1's working register (not stored). Store it on the unit, or STORE here and SEND ALL.`);
    });
  }

  sendAll(): void {
    if (!confirm('Send the editor memory to the MP-1? This overwrites all 128 programs (Memory Protect must be OFF).')) return;
    this.trySend(() => {
      this.midi.send(this.codec.encode(CMD.all, this.channel, this.bank.data));
      this.baseline = this.bank.clone();
      this.flash('LoAding');
      this.status(`Memory sent (${ALL_MESSAGE_LEN} bytes). The MP-1 shows "Loading" while it stores it.`);
    });
    this.render();
  }

  /** LIVE: every edit goes to the working register; program changes follow the selection. */
  private scheduleLive(): void {
    if (!this.live || !this.midi.hasOutput) return;
    clearTimeout(this.liveTimer);
    this.liveTimer = window.setTimeout(() => this.sendCurrent(true), 120);
  }

  private trySend(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.error(e as Error);
    }
  }

  // ---- files
  async loadFile(file: File): Promise<void> {
    try {
      const all = splitSysex(new Uint8Array(await file.arrayBuffer()));
      const decoded = all.filter((m) => this.codec.isMp1(m)).map((m) => this.codec.decode(m));
      const mem = decoded.find((d) => d.command === CMD.all);
      const cur = decoded.find((d) => d.command === CMD.current);
      if (!mem && !cur) throw new Error(`${file.name}: no MP-1 memory or sound found`);
      const labels = all.map(decodeLabels).find((l) => l !== null);
      if (mem) {
        this.rememberFileName(file.name);
        this.bank = new Bank(mem.payload);
        this.bankChannel = mem.channel;
        if (labels) {
          this.names = labels;
          this.saveNames();
        }
        this.loadEdit();
        this.mode = 'play';
        this.param = null;
        this.status(`Loaded ${file.name}${labels ? ' (with editor labels)' : ''}. Press SEND ALL to transfer it to the MP-1.`);
        this.render();
      } else if (cur) {
        this.acceptCurrent(cur.payload, `Loaded the sound in ${file.name} into program ${num(this.current)}'s edit buffer.`);
      }
    } catch (e) {
      this.error(e as Error);
    }
  }

  /** The memory message, followed by the editor-only label message when any label is set (see labels.ts). */
  async saveFile(): Promise<void> {
    const parts: BlobPart[] = [this.codec.encode(CMD.all, this.bankChannel ?? this.channel, this.bank.data) as BlobPart];
    if (this.names.some((n) => n)) parts.push(encodeLabels(this.names) as BlobPart);
    const blob = new Blob(parts, { type: 'application/octet-stream' });
    const suggested = this.fileName || 'ada-mp1.syx';

    // Chrome, Edge and Opera: the system Save dialog (name and folder).
    const picker = (window as unknown as { showSaveFilePicker?: (o: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
    if (picker) {
      try {
        const handle = await picker({
          suggestedName: suggested,
          types: [{ description: 'SysEx file', accept: { 'application/octet-stream': ['.syx'] } }],
        });
        const w = await handle.createWritable();
        await w.write(blob);
        await w.close();
        this.rememberFileName(handle.name);
        this.status(`Saved ${handle.name}.`);
      } catch (e) {
        if ((e as Error).name !== 'AbortError') this.error(e as Error);
      }
      return;
    }

    // Other browsers (e.g. Firefox): ask for the name, then download it.
    const typed = prompt('Save as:', suggested);
    if (typed === null) return;
    let name = typed.trim().replace(/[\\/:*?"<>|]/g, '_') || suggested;
    if (!/\.syx$/i.test(name)) name += '.syx';
    this.rememberFileName(name);
    const url = URL.createObjectURL(blob);
    h('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.status(`Saved ${name} to your downloads.`);
  }

  /** Last name used to load or save a .syx file, offered next time. */
  private fileName = '';

  private rememberFileName(name: string): void {
    this.fileName = name;
    try {
      localStorage.setItem('mp1-filename', name);
    } catch { /* storage unavailable */ }
  }

  /** Type a label for program i in its list row: Enter or leaving the field keeps it, Esc cancels. */
  editLabel(i = this.current): void {
    if (this.mode === 'wait' || this.labelEditing !== null) return;
    if (i !== this.current) {
      this.selectProgram(i);
      if (this.current !== i) return;
    }
    const cell = this.libRows[i].querySelector('.name');
    if (!cell) return;
    this.labelEditing = i;
    const input = h('input', {
      class: 'label-input', maxlength: String(LABEL_MAX), 'aria-label': `Label for program ${num(i)} (editor only)`, title: LABEL_HELP,
      placeholder: factoryName(i, this.bank.program(i)) || 'label (editor only)',
    });
    input.value = this.names[i];
    let done = false;
    const finish = (keep: boolean) => {
      if (done) return;
      done = true;
      if (keep && cleanLabel(input.value) !== this.names[i]) {
        this.names[i] = cleanLabel(input.value);
        this.saveNames();
      }
      this.labelEditing = null;
      this.render();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    for (const ev of ['click', 'dblclick']) input.addEventListener(ev, (e) => e.stopPropagation());
    cell.replaceChildren(input);
    this.renderLibrary();
    input.focus();
    input.select();
  }

  /** Reset the selected program to an empty memory (as the unit stores one) and drop its label. */
  initProgram(): void {
    if (this.mode === 'wait') return;
    const i = this.current;
    const label = this.names[i] ? ` "${this.names[i]}"` : '';
    if (!confirm(`Clear program ${num(i)}${label}? It becomes an empty memory (gains 0, EQ flat, Clean). The MP-1 keeps its copy until you SEND ALL.`)) return;
    this.bank.setProgram(i, Program.init());
    this.names[i] = '';
    this.saveNames();
    this.loadEdit();
    this.mode = 'play';
    this.param = null;
    this.status(`Program ${num(i)} cleared.`);
    this.changed();
  }

  loadFactory(): void {
    if (!confirm('Load the 69 factory presets into programs 1–69 of the editor? (The MP-1 can reload them itself: STORE, hold BANK, press 1.)')) return;
    FACTORY.forEach((f, i) => {
      this.bank.setProgram(i, f.program);
      if (this.names[i] === f.name) this.names[i] = '';
    });
    this.saveNames();
    this.loadEdit();
    this.mode = 'play';
    this.param = null;
    this.status('Factory presets loaded into programs 1–69 (not sent yet).');
    this.changed();
  }

  // =========================================================================
  // Feedback

  /** Show a word on the readout for a moment; longer words scroll like the unit's messages. */
  private flash(text: string): void {
    this.clearMessage();
    const frames = text.length <= 4 ? [text.padStart(4, ' '), text.padStart(4, ' '), text.padStart(4, ' '), text.padStart(4, ' ')] : [];
    if (!frames.length) {
      const t = `${text}   `;
      for (let i = 0; i + 4 <= t.length; i++) frames.push(t.slice(i, i + 4));
      frames.unshift(t.slice(0, 4), t.slice(0, 4));
    }
    this.message = { frames, i: 0, timer: 0 };
    const step = () => {
      if (!this.message) return;
      if (this.message.i >= this.message.frames.length) {
        this.message = null;
        return this.renderDisplay();
      }
      this.renderDisplay();
      this.message.i++;
      this.message.timer = window.setTimeout(step, 230);
    };
    step();
  }

  private clearMessage(): void {
    if (this.message) clearTimeout(this.message.timer);
    this.message = null;
  }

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
  // Persistence (labels and settings live in the browser; the MP-1 has no program names)

  private settings(): { channel?: number; input?: string; output?: string } {
    try {
      return JSON.parse(localStorage.getItem('mp1-editor') ?? '{}');
    } catch {
      return {};
    }
  }

  private saveSettings(): void {
    try {
      localStorage.setItem('mp1-editor', JSON.stringify({
        channel: this.channel,
        input: this.inSel.selectedOptions[0]?.text,
        output: this.outSel.selectedOptions[0]?.text,
      }));
    } catch { /* storage unavailable */ }
  }

  private saveNames(): void {
    try {
      localStorage.setItem('mp1-names', JSON.stringify(this.names));
    } catch { /* storage unavailable */ }
  }

  private restore(): void {
    try {
      this.fileName = localStorage.getItem('mp1-filename') ?? '';
    } catch { /* storage unavailable */ }
    const ch = Number(this.settings().channel ?? 0);
    this.channel = Number.isInteger(ch) && ch >= 0 && ch < 16 ? ch : 0;
    try {
      const n = JSON.parse(localStorage.getItem('mp1-names') ?? 'null');
      if (Array.isArray(n)) this.names = Array.from({ length: PROGRAMS }, (_, i) => cleanLabel(String(n[i] ?? '')));
      const m = JSON.parse(localStorage.getItem('mp1-memory') ?? 'null');
      if (m?.bank && m?.baseline) {
        this.bank = new Bank(fromB64(m.bank));
        this.baseline = new Bank(fromB64(m.baseline));
        this.bankChannel = typeof m.channel === 'number' ? m.channel : null;
        this.current = Math.max(0, Math.min(PROGRAMS - 1, m.current ?? 0));
        this.loadEdit();
      }
    } catch { /* ignore */ }
  }

  private persistTimer = 0;
  /** Keep the editor memory across reloads (browser storage only). */
  private persistSoon(): void {
    clearTimeout(this.persistTimer);
    this.persistTimer = window.setTimeout(() => {
      try {
        localStorage.setItem('mp1-memory', JSON.stringify({
          bank: toB64(this.bank.data), baseline: toB64(this.baseline.data), current: this.current, channel: this.bankChannel,
        }));
      } catch { /* storage unavailable */ }
    }, 300);
  }

  // =========================================================================
  // DOM

  private build(): void {
    const scaler = h('div', { class: 'scaler' });
    scaler.append(this.buildPanel(), this.buildMidiUnit(), this.buildLibrary());
    this.root.append(scaler);
    const fit = () => scaler.style.setProperty('zoom', String(Math.min(1.25, this.root.clientWidth / 1520)));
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
    // Every part sits where it is on the user's photo of a 2.01 unit (positions in style.css):
    // CLIP LEDs (INPUT, OD 1, MASTER, EQ), INPUT, OUTPUT LEVEL, the readout with the brand under
    // it, ▲▼ stacked, 14 blue keys (BANK, 0-9, MIDI CHNL, PRGM, MEM; edit legends on a grey band
    // from 2 to MEM), EDIT on a grey tile and a red STORE key at the far right.
    const clip = h('div', { class: 'clip' },
      h('div', { class: 'clip-names' }, ...['INPUT', 'OD 1', 'MASTER', 'EQ'].map((t) => h('span', { class: 'silk', text: t }))),
      h('div', { class: 'clip-leds' }, ...[0, 1, 2, 3].map(() => h('span', { class: 'clip-led' }))),
      h('div', { class: 'silk', text: 'CLIP' }));
    const input = h('div', { class: 'jack-wrap' }, h('div', { class: 'silk', text: 'INPUT' }), inputJack());
    const out = h('div', { class: 'out-level' }, h('div', { class: 'silk two', text: 'OUTPUT\nLEVEL' }), staticKnob('Output Level'));

    this.voiceLeds = { dist: h('span', { class: 'vled' }), clean: h('span', { class: 'vled' }) };
    const readout = h('div', { class: 'readout' },
      h('div', { class: 'silk readout-title', text: 'MIDI PROGRAMMABLE TUBE PREAMP' }),
      h('div', { class: 'vrow clean' }, h('span', { class: 'silk', text: 'CLEAN' }), this.voiceLeds.clean),
      h('div', { class: 'vrow dist' }, h('span', { class: 'silk', text: 'DIST' }), this.voiceLeds.dist),
      h('div', { class: 'display-window' }, this.display.el),
      h('div', { class: 'brand' }, h('span', { class: 'brand-name', text: 'ADA' }), h('span', { class: 'brand-model', text: 'MP-1' })));

    const mk = (id: string, o: { top?: string; bottom?: string; glyph?: string; title: string; className?: string }, fn: () => void) => {
      const k = new MembraneKey({ ...o, onClick: fn });
      this.keys[id] = k;
      return k.el;
    };
    const arrows = h('div', { class: 'arrows' },
      mk('up', { glyph: '∧', title: '▲ — next program / raise value (→)', className: 'arrow' }, () => this.arrow(1)),
      mk('down', { glyph: '∨', title: '▼ — previous program / lower value (←)', className: 'arrow' }, () => this.arrow(-1)));

    const playTitle = (play: PlayFn) =>
      play === 'bank' ? 'BANK — then ▲▼ for the tens, then a ones digit'
        : play === 'chnl' ? 'MIDI CHNL — select the MP-1\'s channel 1–16 with ▲▼, press again to keep it'
          : typeof play === 'number' ? `${play} — ones digit of the program number`
            : `${play} — MIDI program change mapping (set on the unit; not in the SysEx data)`;
    const keys = KEYS.map((key, k) => mk(key.id, {
      top: key.param ? TOP_LEGENDS[key.param] : undefined, bottom: key.bottom,
      title: `${playTitle(key.play)}${key.param ? ` · in EDIT: ${PARAM_BY_ID[key.param].label}` : ''} (${key.kbd})`,
    }, () => this.pressKey(k)));
    keys[11].classList.add('chorus-start');
    keys[12].classList.add('prgm-start');
    const edit = mk('edit', { top: 'EDIT', title: 'EDIT (E) — edit the program; press again to abandon the edits', className: 'edit' }, () => this.pressEdit());
    const store = mk('store', { top: 'STORE', title: 'STORE (S) — then BANK/▲▼ and a ones digit; STORE again cancels', className: 'red' }, () => this.pressStore());

    return h('section', { class: 'unit mp1', 'aria-label': 'ADA MP-1 front panel' },
      this.ear(),
      h('div', { class: 'face' },
        h('div', { class: 'band' }), h('div', { class: 'edit-tile' }),
        clip, input, out, readout, arrows, h('div', { class: 'key-row' }, ...keys),
        h('div', { class: 'edit-pos' }, edit), h('div', { class: 'store-pos' }, store)),
      this.ear());
  }

  private buildMidiUnit(): HTMLElement {
    this.inSel = h('select', { 'aria-label': 'MIDI input' });
    this.outSel = h('select', { 'aria-label': 'MIDI output' });
    this.chSel = h('select', { 'aria-label': 'MP-1 MIDI channel', title: 'The MIDI channel set on the MP-1 (MIDI CHNL). SysEx needs a single channel, not ALL.' });
    for (let i = 0; i < 16; i++) this.chSel.append(h('option', { value: String(i), text: String(i + 1) }));
    this.chSel.value = String(this.channel);
    this.inSel.addEventListener('change', () => { this.midi.selectInput(this.inSel.value || null); this.saveSettings(); this.renderMidi(); });
    this.outSel.addEventListener('change', () => { this.midi.selectOutput(this.outSel.value || null); this.saveSettings(); this.renderMidi(); });
    this.chSel.addEventListener('change', () => { this.setChannel(Number(this.chSel.value)); this.render(); });
    this.liveBox = h('input', { type: 'checkbox' });
    this.liveBox.addEventListener('change', () => {
      this.live = this.liveBox.checked;
      if (this.live) {
        this.status('LIVE: each edit is sent to the MP-1\'s working register (heard at once, not stored), and selecting a program sends a program change.');
        this.scheduleLive();
      }
    });

    const btn = (id: string, label: string, fn: () => void, title: string) => {
      const b = h('button', { class: 'rack-btn', title, text: label });
      b.addEventListener('click', fn);
      this.btns[id] = b;
      return b;
    };
    this.midiLeds = { in: h('span', { class: 'led green' }), out: h('span', { class: 'led amber' }) };
    this.statusEl = h('div', { class: 'status', role: 'status' });
    this.logEl = h('div', { class: 'log' });
    const field = (label: string, ctl: HTMLElement) => h('label', { class: 'field' }, h('span', { class: 'silk', text: label }), ctl);

    return h('section', { class: 'unit midi' }, this.ear(), h('div', { class: 'face' },
      h('div', { class: 'midi-brand' }, h('div', { class: 'midi-title', text: 'MIDI' }), h('div', { class: 'silk', text: 'SYSTEM EXCLUSIVE' }),
        h('div', { class: 'midi-leds' }, h('span', { class: 'silk', text: 'IN' }), this.midiLeds.in, h('span', { class: 'silk', text: 'OUT' }), this.midiLeds.out)),
      h('div', { class: 'midi-ports' },
        btn('connect', 'CONNECT', () => void this.connect(), 'Request Web MIDI access (with SysEx)'),
        field('IN', this.inSel), field('OUT', this.outSel), field('CH', this.chSel),
        h('label', { class: 'field check', title: 'Send every edit to the working register and follow the selection with program changes' }, this.liveBox, h('span', { class: 'silk', text: 'LIVE' }))),
      h('div', { class: 'midi-actions' },
        btn('readCurrent', 'READ CURRENT', () => void this.readCurrent(), 'Read the sound the MP-1 is playing (its working register) into the edit buffer'),
        btn('readAll', 'READ ALL', () => void this.readAll(), 'Read all 128 programs from the MP-1'),
        btn('factory', 'FACTORY 1–69', () => this.loadFactory(), 'Load the 69 factory presets into the editor'),
        btn('sendCurrent', 'SEND CURRENT', () => this.sendCurrent(), 'Send the edit buffer to the MP-1\'s working register (heard at once, not stored)'),
        btn('sendAll', 'SEND ALL', () => this.sendAll(), 'Write all 128 programs to the MP-1 (Memory Protect OFF)'),
        btn('load', 'LOAD .SYX', () => this.fileInput.click(), 'Load an MP-1 .syx file'),
        btn('save', 'SAVE .SYX', () => void this.saveFile(), 'Save the editor memory as an MP-1 .syx file (you choose the name)')),
      h('div', { class: 'midi-status' }, this.statusEl, this.logEl)), this.ear());
  }

  private buildLibrary(): HTMLElement {
    const list = h('div', { class: 'lib-list', role: 'listbox', 'aria-label': 'Programs' });
    for (let i = 0; i < PROGRAMS; i++) {
      const row = h('div', { class: 'lib-row', role: 'option' });
      row.addEventListener('click', () => this.selectProgram(i));
      row.addEventListener('dblclick', () => this.editLabel(i));
      this.libRows.push(row);
      list.append(row);
    }
    this.initBtn = h('button', { class: 'rack-btn lib-btn', title: 'Clear the selected program to an empty memory (Delete key)' });
    this.initBtn.addEventListener('click', () => this.initProgram());
    this.labelBtn = h('button', { class: 'rack-btn lib-btn label-btn', title: `Label the selected program (L). ${LABEL_HELP}` });
    this.labelBtn.addEventListener('click', () => this.editLabel());
    const cols = ['#', 'Label', ...PANEL_ORDER.map((p) => p.short), ''];
    const head = () => h('div', { class: 'lib-cols' }, ...cols.map((t) => h('span', { text: t })));
    return h('section', { class: 'unit library' }, this.ear(), h('div', { class: 'face' },
      h('div', { class: 'lib-head' }, h('div', { class: 'midi-title', text: 'PROGRAMS' }),
        h('div', { class: 'silk', text: '1–128 · click to select · double-click or L to label (editor only — the MP-1 has no names; grey = factory name of an unchanged preset) · ✎ = edited, not stored · * = not sent to the MP-1' }),
        this.labelBtn, this.initBtn),
      h('div', { class: 'lib-scroll' }, h('div', { class: 'lib-heads' }, head(), head()), list)), this.ear());
  }

  private wireKeyboard(): void {
    document.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      // In play and store modes ↑/↓ follow the program list (↑ = previous); elsewhere ↑ raises the value.
      const listMode = (this.mode === 'play' || this.mode === 'store') && this.bankEntry === null;
      const up = listMode ? -1 : 1;
      if (e.key === 'ArrowUp') this.arrow(up);
      else if (e.key === 'ArrowDown') this.arrow(-up);
      else if (e.key === 'ArrowRight') this.arrow(1);
      else if (e.key === 'ArrowLeft') this.arrow(-1);
      else if (KEYS.some((x) => x.kbd.toLowerCase() === k)) this.pressKey(KEYS.findIndex((x) => x.kbd.toLowerCase() === k));
      else if (k === 'e') this.pressEdit();
      else if (k === 'l') this.editLabel();
      else if (k === 's') this.pressStore();
      else if (e.key === 'Enter' && this.mode === 'store') this.commitStore(this.storeTarget);
      else if (e.key === 'Escape') this.escape();
      else if (e.key === 'Delete') this.initProgram();
      else return;
      e.preventDefault();
    });
  }

  private escape(): void {
    if (this.bankEntry !== null) this.bankEntry = null;
    else if (this.mode === 'store') this.mode = this.storeFrom;
    else if (this.mode === 'channel') this.mode = 'play';
    else if (this.mode === 'edit') return this.pressEdit();
    else if (this.mode === 'wait') this.waitAbort?.abort();
    this.render();
  }

  // =========================================================================
  // Rendering

  render(): void {
    this.persistSoon();
    this.renderDisplay();
    this.renderKeys();
    this.renderLibrary();
    this.renderMidi();
  }

  private renderDisplay(): void {
    const v = this.edit.get('voicing');
    this.voiceLeds.dist.classList.toggle('on', v === DIST_TUBE);
    this.voiceLeds.clean.classList.toggle('on', v === CLEAN_TUBE);
    if (this.message) {
      this.display.setBlink(false);
      return this.display.set(this.message.frames[Math.min(this.message.i, this.message.frames.length - 1)]);
    }
    const choosing = this.bankEntry !== null;
    // Choosing a bank or a store location blinks, as does a waiting request.
    this.display.setBlink(choosing || this.mode === 'store' || this.mode === 'wait');
    if (choosing) return this.display.set(`${this.bankEntry}_`.padStart(4, ' '));
    const prog = (i: number) => num(i).padStart(4, ' ');
    switch (this.mode) {
      case 'play':
        return this.display.set(prog(this.current));
      case 'edit':
        if (!this.param) return this.display.set('Edit');
        return this.display.set(PARAM_BY_ID[this.param].led(this.edit.get(this.param)).padStart(4, ' '));
      case 'store':
        return this.display.set(prog(this.storeTarget));
      case 'channel':
        return this.display.set(String(this.channelDraft + 1).padStart(4, ' '));
      case 'wait':
        return this.display.set('----');
    }
  }

  private renderKeys(): void {
    const editing = this.mode === 'edit' || (this.mode === 'store' && this.storeFrom === 'edit');
    for (const key of KEYS) {
      // The selected parameter's LED blinks (manual v1 §3.2); BANK lights while a bank is chosen,
      // MIDI CHNL while the channel is being set.
      const sel = this.mode === 'edit' && key.param !== undefined && this.param === key.param;
      const lit = (key.play === 'bank' && this.bankEntry !== null) || (key.play === 'chnl' && this.mode === 'channel');
      this.keys[key.id].set(sel ? 'flash' : lit ? 'on' : 'off');
    }
    // EDIT blinks once a parameter has changed, as a reminder to store (manual v1 §3.2).
    this.keys.edit.set(editing ? (this.editDirty ? 'flash' : 'on') : 'off');
    this.keys.store.set(this.mode === 'store' ? 'flash' : 'off');
    this.keys.up.set('off');
    this.keys.down.set('off');
  }

  private renderLibrary(): void {
    if (this.initBtn) {
      this.initBtn.textContent = `CLEAR PROGRAM ${num(this.current)}`;
      this.labelBtn.textContent = `LABEL PROGRAM ${num(this.current)}`;
      this.labelBtn.disabled = this.mode === 'wait' || this.labelEditing !== null;
      this.initBtn.disabled = this.mode === 'wait' || (this.edit.isInit && !this.editDirty && !this.names[this.current]);
    }
    for (let i = 0; i < PROGRAMS; i++) {
      const p = i === this.current ? this.edit : this.bank.program(i);
      const stored = this.bank.program(i);
      const label = this.labelOf(i, stored);
      const init = p.isInit;
      const short = (id: ParamId) => {
        const d = PARAM_BY_ID[id], v = p.get(id);
        if (id === 'voicing') return VOICINGS[v] ?? `?${v}`;
        if (id === 'loop') return v ? 'In' : '';
        return d.text(v).replace(' dB', '');
      };
      const edited = i === this.current && this.editDirty;
      const cells = [num(i), label.text || (init ? '—' : ''), ...PANEL_ORDER.map((d) => short(d.id)), `${edited ? '✎' : ''}${this.programUnsent(i) ? '*' : ''}`];
      const row = this.libRows[i];
      const last = cells.length - 1;
      if (i !== this.labelEditing) row.replaceChildren(...cells.map((t, k) => h('span', {
        class: k === 0 ? 'n' : k === 1 ? `name${label.factory && label.text ? ' factory' : ''}` : k === last ? 'flags' : '',
        text: t,
      })));
      row.classList.toggle('sel', i === this.current);
      row.classList.toggle('blank', init);
      row.setAttribute('aria-selected', String(i === this.current));
    }
  }

  private renderMidi(): void {
    if (!this.statusEl) return;
    const c = this.midi.connected, out = this.midi.hasOutput, inp = !!this.midi.inputId;
    const waiting = !!this.waitAbort;
    this.btns.connect.textContent = c ? 'RESCAN' : 'CONNECT';
    this.inSel.disabled = !c;
    this.outSel.disabled = !c;
    this.btns.readCurrent.disabled = !inp || !out || (waiting && this.mode !== 'wait');
    this.btns.readAll.disabled = !inp || !out;
    this.btns.readAll.textContent = waiting ? 'CANCEL' : 'READ ALL';
    this.btns.readCurrent.textContent = waiting ? 'CANCEL' : 'READ CURRENT';
    this.btns.sendCurrent.disabled = !out || waiting;
    this.btns.sendAll.disabled = !out || waiting;
    this.liveBox.disabled = !out;
    if (!this.statusEl.textContent) {
      this.statusEl.textContent = Mp1Midi.supported
        ? 'Press CONNECT, pick the MP-1 ports and its MIDI channel, then READ ALL. On the MP-1, Memory Protect must be OFF (STORE, hold BANK, press 8).'
        : 'Web MIDI is unavailable in this browser — use Chrome, Firefox, Edge or Opera. You can still load and save .syx files.';
    }
  }
}
