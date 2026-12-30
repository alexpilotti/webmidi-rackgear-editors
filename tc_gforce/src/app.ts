// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

import { joinMessages, splitSysex, type Codec } from './codec.ts';
import { loadFactory, type Factory } from './factory.ts';
import { GfMidi } from './midi.ts';
import { ClockMeter } from './clock.ts';
import {
  recallBankProgram, CARD_BANKS, MAX_BANK, cardIndex, romIndex, userIndex, Bank, BLOCKS, cleanName, NAME_CHAR, NAME_LEN, paramAt, paramsFor, PARAMS, PARAMS_AT, Preset, RECORD_SIZE, SLOTS,
  PIPE, ROUTED, ROUTING_AT, ROUTING_COLS, ROUTING_ROWS, routedBlock, type BlockId, type ParamDef,
} from './model.ts';
import { Billboard, GraphicLcd, h, Knob, NumberField, PanelKey } from './ui/components.ts';
import { ROM_BLOCKS, ROM_NAMES } from './rom.ts';
import { GCARD_BLOCKS, GCARD_NAMES } from './gcard.ts';
import { infoPage, LCD_H, LCD_W, menuPage, messageBox, paramPage, presetPage, routingPage, selectGrid, storePage, LETTERBOX, type GridCell, type ListRow } from './ui/screens.ts';
import { rememberSyxName, saveSyx } from './savefile.ts';

/** Panel modes (owner's manual: Recall, Store, Effects/Edit, Utility). */
type Mode = 'recall' | 'edit' | 'effects' | 'store' | 'utility' | 'io' | 'tempo' | 'receive' | 'send';

/** Two presses of the same block key closer than this are a double press. */
const DOUBLE_PRESS_MS = 350;
const pad3 = (n: number) => String(n).padStart(3, '0');
const presets = (n: number) => `${n} User preset${n === 1 ? '' : 's'}`;
const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
const toB64 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Gap between outgoing block messages: 137 bytes take ~44 ms at MIDI speed. */
/**
 * Gap between the blocks of a bank sent to the unit, in ms (a 137-byte block takes about 44 ms
 * at MIDI speed). 60 ms lost blocks on the user's unit over a network MIDI session; the slower
 * default is a guess. Chosen in SETTINGS….
 */
/** Shown when a typed, pasted or prompted name loses characters the unit's letterbox can't enter. */
const NAME_CHARS_NOTE = 'NAMES: A-Z 0-9 SPACE - + ONLY';
const SEND_GAPS = [15, 30, 60, 100, 150, 250, 400];
const SEND_GAP_DEFAULT = 100;
/** Give up on a dump when no block arrives for this long. */
const BLOCK_TIMEOUT_MS = 3000;
/**
 * How a preset is recalled with MIDI (owner's manual, I/O Setup → MIDI).
 * With bank selection the G-Force takes bank × Bank size + program change as a
 * preset index: ROM fills 0–299 (225 used), USER 1–100 is 300–399 and card
 * bank n starts at 400 + 100 × (n − 1). With Bank size 100 this gives the
 * manual's table (USER = bank 3, card banks 1–6 = banks 4–9).
 */
const PC_MODES = [
  { id: 'fine', label: 'Fine Adjust', title: 'G-Force: Bank selection Fine adjust (bank in CC 32)' },
  { id: 'coarse', label: 'Coarse Adjust', title: 'G-Force: Bank selection Coarse adjust (bank in CC 0)' },
  { id: 'pc', label: 'PC only', title: 'G-Force: Bank selection disabled, Mapping mode into the USER bank' },
  { id: 'off', label: 'Off', title: 'Selecting a preset sends nothing' },
] as const;
type PcMode = (typeof PC_MODES)[number]['id'];
/** Bank size on the unit: 1–128 (I/O Setup → MIDI). */
const BANK_SIZE_MAX = 128;
/** Block names in the unit's Edit page titles (photos: COMPRESS, FILTER, DELAY, CHORUS, REVERB). */
const BLOCK_LCD: Record<BlockId, string> = {
  gate: 'INPUT', compress: 'COMPRESS', filters: 'FILTER', pantrem: 'PAN+TREM', pitch: 'PITCH', delay: 'DELAY', drive: 'DRIVE', chorus: 'CHORUS', reverb: 'REVERB',
};

/** Banks as on the unit's Recall page: 0 = ROM, 1 = USER, 2–7 = CARD 1–6. */
const ROM = 0;
const USER = 1;
const bankLabel = (b: number) => (b === ROM ? 'ROM' : b === USER ? 'USER' : `CARD ${b - 1}`);
/** A TC G-Card is in the unit: card banks 1–3 hold its 245 presets (names from its manual). */
let gcard = false;
const bankTotal = () => 2 + (gcard ? GCARD_NAMES.length : CARD_BANKS);
const bankCount = (b: number) => (b === ROM ? ROM_NAMES.length : b === USER ? SLOTS
  : gcard ? GCARD_NAMES[b - 2]?.length ?? 0 : b === CARD_BANKS + 1 ? 99 : 100);
/** Name of preset n (0-based) of card bank b, when known. */
const cardName = (b: number, n: number) => (gcard ? GCARD_NAMES[b - 2]?.[n] ?? '' : '');

/** A row of a menu page (I/O Setup, Utility): values come from the editor. */
interface MenuItem {
  label: string;
  header?: boolean;
  value?: () => string;
  /** VALUE wheel on this row. */
  turn?: (delta: number) => void;
  /** ENTER on this row. */
  enter?: () => void;
}
const IO_TABS = ['MIDI', 'CONTROL', 'AUDIO'];
const UTIL_TABS = ['CONFIG', 'BILLBOARD'];
const UNIT = '--';
/** Tempo range of the unit (manual p.31). */
const BPM_MIN = 20;
const BPM_MAX = 300;
/**
 * The G-Force has no MIDI clock input (manual p.55). Its TEMPO control source
 * (I/O Setup → CONTROL → TEMPO) can be MIDI BASIC, MIDI CH 1–16 or OMNI, read
 * from pitch bend (seen on a real unit). The unit counts every pitch-bend
 * message as a tap (seen on a real unit: extra messages 5–30 ms apart gave
 * 300 BPM), so each tap is exactly one message. The value alternates between
 * full up and full down, so every tap is also a change.
 */
const BEND_UP = [0x7f, 0x7f];
const BEND_DOWN = [0x00, 0x00];
/** Taps per tempo send. */
const TEMPO_TAPS = 2;
/** Tempo channel: -1 = the Basic channel ("MIDI BASIC"), 0–15 = MIDI CH 1–16. */
const TEMPO_BASIC = -1;

interface Collect {
  id: number;
  count: number;
  msgs: Uint8Array[];
  timer: number;
}

/** localStorage key of the last .syx name loaded or saved. */
const FILE_KEY = 'gforce-filename';

export class App {
  // ---- data
  bank = new Bank();
  /** What the G-Force is believed to hold (last dump received, sent or loaded). */
  baseline = new Bank();
  hasData = false;
  current = 0;
  edit: Preset = this.bank.preset(0);

  // ---- panel state
  mode: Mode = 'recall';
  recallTarget = 0;
  /** Bank shown in the list and on the Recall page. */
  view = USER;
  /** Last preset selected in the list or recalled (kept across reloads). */
  unitSel: { bank: number; n: number } | null = null;
  /** The factory presets (ROM and G-Card), once loaded. */
  private factory: Factory | null = null;
  /** The edit buffer holds this ROM or card preset (recalled from its list), not User `current`. */
  editFrom: { bank: number; n: number } | null = null;
  storeTarget = 0;
  /** Store page: the field PARAMETER is on (0 = number, 1 = name), the name being typed, its cursor, the letterbox cell, CAP. */
  storeField = 0;
  storeName = '';
  storeCursor = 0;
  storeLetter = LETTERBOX.indexOf('DONE');
  storeCaps = true;
  cursor = PARAMS_AT;
  /** Effects display: grid cell under the cursor (column 0–7, row 0–3). */
  routeCursor = { c: 0, r: 0 };
  /** Effects display tab: EDIT (the cursor picks blocks) or ROUTING (any cell). */
  fxTab: 'edit' | 'routing' = 'edit';
  /** On the EDIT tab the cursor can also sit on the In or OUT bar, as on the unit. */
  fxSide: 'in' | 'out' | null = null;
  /** ROUTING tab: the grid code dialled with VALUE at the cursor, set by ENTER (null = none). */
  routeChoice: number | null = null;
  /** Recall page field under the cursor: 0 SELECT, 1 BANK, 2 PRESET. */
  recallField = 2;
  ioTab = 0;
  ioCursor = 1;
  utilTab = 0;
  utilCursor = -1;
  private lastPcMode: PcMode = 'fine';
  bpm = 120;
  /** Channel the unit's TEMPO source listens to: TEMPO_BASIC or 0–15. */
  tempoCh = TEMPO_BASIC;
  tempoCursor = 1;
  private tempoTimer = 0;
  private tempoBlink = 0;
  sysexId = 0;
  channel = 0;
  pcMode: PcMode = 'fine';
  bankSize = 100;
  private message: { text: string; until: number } | null = null;
  private collect: Collect | null = null;
  private receiveTimer = 0;
  private sendProgress = 0;
  private sendTotal = 0;

  // ---- ui
  readonly midi = new GfMidi();
  private lcd = new GraphicLcd(LCD_W, LCD_H);
  private billboard = new Billboard();
  private keys = {} as Record<string, PanelKey>;
  private indicators = {} as Record<'edited' | 'midi' | 'pedal' | 'overflow', HTMLElement>;
  private libRows: HTMLElement[] = [];
  private libList!: HTMLElement;
  private libTitle!: HTMLElement;
  private libHelp!: HTMLElement;
  private bankTabs: HTMLButtonElement[] = [];
  private statusEl!: HTMLElement;
  private logEl!: HTMLElement;
  private inSel!: HTMLSelectElement;
  private outSel!: HTMLSelectElement;
  private idSel!: HTMLSelectElement;
  private chSel!: HTMLSelectElement;
  private pcSel!: HTMLSelectElement;
  private sizeField!: NumberField;
  private bpmField!: NumberField;
  private tempoChSel!: HTMLSelectElement;
  private tempoInfo!: HTMLElement;
  private tempoDialog!: HTMLDialogElement;
  private settingsDialog!: HTMLDialogElement;
  private clockSel!: HTMLSelectElement;
  private clockBox!: HTMLInputElement;
  /** Follow MIDI clock received by the editor and send its tempo to the unit. */
  followClock = false;
  /** Recall page: VALUE (wheel or ↑/↓) recalls each preset at once, without ENTER (an editor option). */
  recallDirect = false;
  /** Gap between sent blocks, ms (SETTINGS… → SEND GAP). */
  sendGap = SEND_GAP_DEFAULT;
  private sendGapSel!: HTMLSelectElement;
  private directBox!: HTMLInputElement;
  private clock = new ClockMeter();
  private clockBpm: number | null = null;
  private lastClockAt = 0;
  private lastTempoSendAt = -Infinity;
  private lastSentBpm: number | null = null;
  private mapNote = h('div', { class: 'map-note', role: 'note' },
    h('b', { text: '⚠ G-Force: ' }), 'I/O Setup → MIDI → Mapping mode must be ', h('b', { text: 'EXTERNAL' }),
    ',', h('br'), 'with Bank selection and Bank size as set here.');
  private midiLeds = {} as Record<'in' | 'out', HTMLElement>;
  private btns: Record<string, HTMLButtonElement> = {};
  private fileInput!: HTMLInputElement;

  constructor(private root: HTMLElement, private codec: Codec) {
    this.restore();
    this.build();
    this.wireMidi();
    this.wireKeyboard();
    this.startTempoBlink();
    void this.autoConnect();
    loadFactory(codec).then((f) => {
      this.factory = f;
      // A ROM or card preset that was being edited when the page closed.
      if (this.editFrom && !this.factoryPreset(this.editFrom.bank, this.editFrom.n)) this.editFrom = null;
      this.render();
    }).catch((e: Error) => {
      this.editFrom = null;
      this.log(`Factory presets not loaded (${e.message}): ROM and card presets can only be recalled.`);
    });
    window.addEventListener('pagehide', () => this.persist());
    this.render();
  }

  // =========================================================================
  // Model helpers

  /** The edit buffer differs from what it was loaded from (User `current`, or the ROM / card preset). */
  get editDirty(): boolean {
    if (this.editFrom) {
      const f = this.factoryPreset(this.editFrom.bank, this.editFrom.n);
      return !!f && !this.edit.equals(f);
    }
    return !this.edit.equals(this.bank.preset(this.current));
  }

  /** User `current` has edits that are not stored. */
  get userDirty(): boolean {
    return !this.editFrom && this.editDirty;
  }

  /** The edit buffer holds a preset: a ROM or card one, a stored User one, or new edits. */
  get hasEdit(): boolean {
    return !!this.editFrom || this.bank.used(this.current) || this.editDirty;
  }

  /** ROM preset n, or G-Card bank b − 1 preset n (0-based), when the factory presets are loaded. */
  factoryPreset(b: number, n: number): Preset | null {
    if (!this.factory) return null;
    if (b === ROM) return this.factory.rom[n] ?? null;
    return gcard ? this.factory.card[b - 2]?.[n] ?? null : null;
  }

  /** What the edit buffer holds, for labels: U090, ROM 17 or C1-076. */
  editLabel(): string {
    const f = this.editFrom;
    if (!f) return `U${pad3(this.current + 1)}`;
    return f.bank === ROM ? `ROM ${f.n + 1}` : `C${f.bank - 1}-${pad3(f.n + 1)}`;
  }

  slotUnsent(i: number): boolean {
    return !this.bank.presetEquals(i, this.baseline);
  }

  get anyUnsent(): boolean {
    for (let i = 0; i < SLOTS; i++) if (this.slotUnsent(i)) return true;
    return false;
  }

  private get busy(): boolean {
    return this.mode === 'receive' || this.mode === 'send';
  }

  private loadEdit(): void {
    this.editFrom = null;
    this.edit = this.bank.preset(this.current);
    this.routeChoice = null;
  }

  private flash(text: string, ms = 2500): void {
    this.message = { text, until: Date.now() + ms };
    setTimeout(() => this.renderDisplay(), ms + 20);
    this.renderDisplay();
  }

  // =========================================================================
  // Front-panel actions

  /** VALUE wheel. */
  private turnValue(delta: number, fast: boolean): void {
    const step = fast ? delta * 10 : delta;
    switch (this.mode) {
      case 'recall': {
        if (this.recallField === 1) return this.showBank(this.view + delta);
        if (this.recallField === 0) return this.flash('PARTIAL RECALL: ON THE UNIT ONLY');
        const n = bankCount(this.view);
        this.recallTarget = (this.recallTarget + step + n * 10) % n;
        if (this.recallDirect) return this.recallAt(this.view, this.recallTarget);
        return this.render();
      }
      case 'store':
        // On the number VALUE picks the slot; on the name it moves through the letterbox, as on the unit.
        if (this.storeField === 0) this.storeTarget = (this.storeTarget + delta + SLOTS * 10) % SLOTS;
        else this.storeLetter = (this.storeLetter + step + LETTERBOX.length * 10) % LETTERBOX.length;
        return this.render();
      case 'edit': {
        if (!this.hasEdit) return this.flash('EMPTY PRESET - NOTHING TO EDIT');
        const p = paramAt(this.cursor, this.edit);
        if (p) this.edit.set(p, this.edit.get(p) + step);
        else this.edit.setByte(this.cursor, this.edit.byte(this.cursor) + step);
        return this.render();
      }
      case 'effects': {
        if (this.fxTab === 'edit') return this.turnParameter(delta, fast);
        // As on the unit: VALUE dials the cell (empty, pipe, the blocks not elsewhere), ENTER sets it.
        if (!this.hasEdit) return this.flash('EMPTY PRESET - NOTHING TO EDIT');
        const { c, r } = this.routeCursor;
        const here = this.edit.cell(c, r);
        const choices = this.edit.cellChoices(c, r);
        const k = choices.indexOf(this.routeChoice ?? here);
        const next = choices[((k < 0 ? 0 : k) + delta + choices.length * 10) % choices.length];
        this.routeChoice = next === here ? null : next;
        return this.render();
      }
      case 'utility':
      case 'io':
      case 'tempo': {
        const item = this.menuItems()[this.menuCursor()];
        if (item?.turn) {
          item.turn(fast ? delta * 10 : delta);
          return this.render();
        }
        if (item && !item.enter) this.flash(`${item.label}: SET ON THE G-FORCE`);
        return;
      }
      default:
    }
  }

  /** PARAMETER wheel. */
  private turnParameter(delta: number, fast: boolean): void {
    if (this.mode === 'edit') {
      // On a decoded parameter, PARAMETER moves through the block's parameters, as on the unit.
      const p = paramAt(this.cursor, this.edit);
      if (p) {
        const list = paramsFor(this.edit, p.block);
        const i = list.indexOf(p);
        this.cursor = list[Math.max(0, Math.min(list.length - 1, i + (fast ? delta * 4 : delta)))].offset;
        return this.render();
      }
      const span = RECORD_SIZE - PARAMS_AT;
      this.cursor = PARAMS_AT + ((this.cursor - PARAMS_AT + (fast ? delta * 16 : delta) + span * 10) % span);
      return this.render();
    }
    if (this.isMenu) return this.moveMenu(delta);
    if (this.mode === 'effects') {
      // Column by column, like the unit's cursor ("third position of the first column").
      // EDIT stops on blocks only; ROUTING on every cell.
      const n = ROUTING_COLS * ROUTING_ROWS;
      const at = (i: number) => ({ c: Math.floor(i / ROUTING_ROWS), r: i % ROUTING_ROWS });
      let i = this.routeCursor.c * ROUTING_ROWS + this.routeCursor.r;
      if (this.fxTab === 'routing') {
        i = (i + (fast ? delta * ROUTING_ROWS : delta) + n * 10) % n;
      } else {
        // EDIT stops on In, on every block, then on OUT, as on the unit (manual p.19).
        const stops = [-1, ...this.blockCells(), n];
        const here = this.fxSide === 'in' ? -1 : this.fxSide === 'out' ? n : i;
        const k = Math.max(0, stops.indexOf(here));
        const j = Math.max(0, Math.min(stops.length - 1, k + delta));
        this.fxSide = stops[j] === -1 ? 'in' : stops[j] === n ? 'out' : null;
        if (!this.fxSide) i = stops[j];
      }
      this.routeCursor = at(i);
      this.routeChoice = null;
      return this.render();
    }
    if (this.mode === 'recall') {
      this.recallField = Math.max(0, Math.min(2, this.recallField + delta));
      return this.render();
    }
    if (this.mode === 'store') {
      // As on the unit: PARAMETER moves between the preset number and the name line.
      this.storeField = Math.max(0, Math.min(1, this.storeField + delta));
      return this.render();
    }
  }

  pressRecall(): void {
    if (this.busy) return;
    this.mode = 'recall';
    this.recallTarget = this.selectedIn(this.view);
    this.render();
  }

  /** The preset highlighted in bank b: the edited User preset, or the last one recalled there. */
  private selectedIn(b: number): number {
    if (b === USER) return this.current;
    return this.unitSel?.bank === b ? this.unitSel.n : 0;
  }

  /** Switch the list and the Recall page to bank b (ROM, USER, CARD 1–6). */
  showBank(b: number): void {
    if (this.busy) return;
    this.view = (b + bankTotal()) % bankTotal();
    this.recallTarget = this.selectedIn(this.view);
    if (this.mode === 'store' || this.isMenu) this.mode = 'recall';
    this.render();
  }

  pressStore(): void {
    if (this.busy) return;
    if (this.mode === 'store') return this.pressEnter();
    this.mode = 'store';
    // A ROM or card preset is offered for the first empty User slot, as on the unit (photo: ROM 17 → USER 1 EMPTY).
    const empty = this.editFrom ? Array.from({ length: SLOTS }, (_, i) => i).find((i) => !this.bank.used(i)) : undefined;
    this.storeTarget = this.editFrom ? empty ?? this.current : this.current;
    this.storeField = 0;
    this.storeName = this.edit.name;
    this.storeCursor = 0;
    this.storeLetter = LETTERBOX.indexOf('DONE');
    this.render();
  }

  /** EFFECTS: the Effects display (block diagram), on the tab shown last. */
  pressEffects(): void {
    if (this.busy) return;
    this.mode = 'effects';
    this.routeChoice = null;
    if (this.fxTab === 'edit') this.snapToBlock();
    this.render();
  }

  private get isEffects(): boolean {
    return this.mode === 'edit' || this.mode === 'effects';
  }

  /** Grid cells (index = column × 4 + row) holding a block, in cursor order. */
  private blockCells(): number[] {
    const out: number[] = [];
    for (let i = 0; i < ROUTING_COLS * ROUTING_ROWS; i++) {
      if (routedBlock(this.edit.cell(Math.floor(i / ROUTING_ROWS), i % ROUTING_ROWS))) out.push(i);
    }
    return out;
  }

  /** On the EDIT tab the cursor sits on a block: move it to the next one if it doesn't. */
  private snapToBlock(): void {
    if (this.fxSide) return;
    const blocks = this.blockCells();
    const i = this.routeCursor.c * ROUTING_ROWS + this.routeCursor.r;
    if (!blocks.length) { this.fxSide = 'in'; return; }
    if (blocks.includes(i)) return;
    const j = blocks.find((b) => b >= i) ?? blocks[0];
    this.routeCursor = { c: Math.floor(j / ROUTING_ROWS), r: j % ROUTING_ROWS };
  }

  pressUtility(): void {
    if (this.busy) return;
    this.mode = 'utility';
    if (this.utilCursor < 0) this.utilCursor = this.utilItems().findIndex((r) => r.label === 'USER BANK TO MIDI');
    this.render();
  }

  pressIo(): void {
    if (this.busy) return;
    this.mode = 'io';
    this.render();
    if (this.ioTab === 0) this.flash('EDITOR SETTINGS: SET THE G-FORCE THE SAME', 2500);
  }

  /** ◄ ► keys: switch the pages of a display (I/O Setup, Utility); elsewhere they step like PARAMETER. */
  pressArrow(delta: number): void {
    if (this.mode === 'store' && this.storeField === 1) {
      // ◄ ► move the cursor along the name.
      this.storeCursor = Math.max(0, Math.min(NAME_LEN - 1, this.storeCursor + delta));
      return this.render();
    }
    if (this.mode === 'effects') {
      // EDIT ↔ ROUTING. MIX and LAYOUT are on the unit only.
      this.fxTab = this.fxTab === 'edit' ? 'routing' : 'edit';
      this.fxSide = null;
      this.routeChoice = null;
      if (this.fxTab === 'edit') this.snapToBlock();
      return this.render();
    }
    if (this.mode === 'io') {
      this.ioTab = (this.ioTab + delta + IO_TABS.length) % IO_TABS.length;
      this.ioCursor = this.firstItem(this.ioItems());
      return this.render();
    }
    if (this.mode === 'utility') {
      this.utilTab = (this.utilTab + delta + UTIL_TABS.length) % UTIL_TABS.length;
      this.utilCursor = this.firstItem(this.utilItems());
      return this.render();
    }
    this.turnParameter(delta, false);
  }

  // ---- menu pages (I/O Setup, Utility)

  private get isMenu(): boolean {
    return this.mode === 'io' || this.mode === 'utility' || this.mode === 'tempo';
  }

  private menuItems(): MenuItem[] {
    return this.mode === 'io' ? this.ioItems() : this.mode === 'tempo' ? this.tempoItems() : this.utilItems();
  }

  private menuCursor(): number {
    return this.mode === 'io' ? this.ioCursor : this.mode === 'tempo' ? this.tempoCursor : this.utilCursor;
  }

  private firstItem(items: MenuItem[]): number {
    return Math.max(0, items.findIndex((r) => !r.header));
  }

  /** PARAMETER on a menu page: move the cursor, skipping section headers. */
  private moveMenu(delta: number): void {
    const items = this.menuItems();
    let c = this.menuCursor();
    const step = Math.sign(delta);
    for (let k = 0; k < Math.abs(delta); k++) {
      let n = c + step;
      while (n >= 0 && n < items.length && items[n].header) n += step;
      if (n < 0 || n >= items.length) break;
      c = n;
    }
    if (this.mode === 'io') this.ioCursor = c;
    else if (this.mode === 'tempo') this.tempoCursor = c;
    else this.utilCursor = c;
    this.render();
  }

  /**
   * I/O Setup, as on the unit (manual pp.21–22). The MIDI page shows and edits
   * the editor's own settings, which must match the unit's.
   */
  private ioItems(): MenuItem[] {
    const unit = (label: string): MenuItem => ({ label, value: () => UNIT });
    if (this.ioTab === 1) {
      return [
        unit('MAIN VOL'), unit('BYPASS'), unit('TUNER'),
        { label: 'TEMPO', value: () => `${this.tempoSourceLabel()} PITCH BEND`, turn: (d) => this.setTempoCh(Math.max(TEMPO_BASIC, Math.min(15, this.tempoCh + d))) },
        { label: 'MODIFIER INPUT', header: true },
        ...['EXT1', 'EXT2', 'EXT3', 'EXT4', 'EXT5', 'EXT6', 'EXT7', 'EXT8'].map(unit),
      ];
    }
    if (this.ioTab === 2) {
      return [{ label: 'AUDIO', header: true }, ...['SOURCE', 'INPUT', 'KILLDRY', 'IN LEVEL', 'OUT LEVEL', 'DIGITAL IN'].map(unit)];
    }
    const sel: Record<PcMode, string> = { pc: 'DISABLED', fine: 'FINE ADJUST', coarse: 'COARSE ADJUST', off: UNIT };
    const bankModes: PcMode[] = ['pc', 'fine', 'coarse'];
    return [
      { label: 'GLOBAL MIDI SETTINGS', header: true },
      { label: 'BASIC CHANNEL', value: () => String(this.channel + 1), turn: (d) => { this.channel = (this.channel + d + 160) % 16; this.syncMidiControls(); } },
      {
        label: 'PROGRAM CHANGE', value: () => (this.pcMode === 'off' ? 'DISABLED' : 'PRESET RECALL'),
        turn: () => {
          if (this.pcMode === 'off') this.pcMode = this.lastPcMode;
          else { this.lastPcMode = this.pcMode; this.pcMode = 'off'; }
          this.syncMidiControls();
        },
      },
      {
        label: 'BANK SELECTION', value: () => sel[this.pcMode],
        turn: (d) => {
          if (this.pcMode === 'off') return this.flash('PROGRAM CHANGE IS DISABLED');
          const i = bankModes.indexOf(this.pcMode);
          this.pcMode = bankModes[(i + Math.sign(d) + bankModes.length) % bankModes.length];
          this.syncMidiControls();
        },
      },
      { label: 'BANK SIZE', value: () => String(this.bankSize), turn: (d) => { this.bankSize = Math.max(1, Math.min(BANK_SIZE_MAX, this.bankSize + d)); this.syncMidiControls(); } },
      { label: 'SYSEX DEVICE ID', value: () => String(this.sysexId), turn: (d) => { this.sysexId = Math.max(0, Math.min(126, this.sysexId + d)); this.syncMidiControls(); } },
      { label: 'PROGRAM CHANGE MAPPING', header: true },
      { label: 'PROGRAM CHANGE OFFSET', value: () => '0' },
      { label: 'MAPPING MODE', value: () => (this.pcMode === 'fine' || this.pcMode === 'coarse' ? 'EXTERNAL' : UNIT), enter: () => this.flash('SET MAPPING MODE EXTERNAL ON THE G-FORCE', 4000) },
      { label: 'CUSTOM MAP', header: true },
      unit('MAP PRG. CHANGE NO.'), unit('INTO PRESET'), unit('RETRANSMIT TO MIDI OUT'), unit('RESET CUSTOM MAP'),
    ];
  }

  /** Utility, as on the unit (manual pp.28–30). Only the MIDI bank transfers run in the editor. */
  private utilItems(): MenuItem[] {
    const unit = (label: string): MenuItem => ({ label, value: () => UNIT });
    const head = (label: string): MenuItem => ({ label, header: true });
    if (this.utilTab === 1) {
      return [head('SCROLLING'), unit('SPEED'), head('ACTIVITY'), unit('PRESET CHANGE'), unit('ALWAYS SHOW TUNER'),
        unit('RUN MESSAGE'), unit('MESSAGE STRING'), unit('EDIT MESSAGE')];
    }
    return [
      head('USER INTERACTION'), unit('DISPLAY VIEWING ANGLE'), unit('PARAMETER DIAL DIRECTION'),
      head('PRESET CHANGE'), unit('EFFECT MUTING'), unit('EXTERN MODIFIER INPUT'),
      head('ENVIRONMENT'), unit('PEDAL TYPE'), unit('PEDAL CALIBRATION'), unit('PEDAL CURVE'),
      { label: 'TUNER MIDI OUT', value: () => 'OFF FOR DUMPS' },
      head('USER BANK PROTECT'), unit('PROTECT'), unit('PROTECT LO-LIMIT'), unit('PROTECT HI-LIMIT'),
      head('USER BANK BACKUP'), unit('USER BANK TO CARD'), unit('CARD TO USER BANK'),
      { label: 'USER BANK TO MIDI', value: () => 'PRESS ENTER', enter: () => this.receiveBank() },
      { label: 'MIDI TO USER BANK', value: () => 'PRESS ENTER', enter: () => void this.sendBank() },
    ];
  }

  pressTempo(): void {
    if (this.busy) return;
    this.mode = 'tempo';
    this.render();
  }

  /** Tempo page, after the unit's Tempo display (manual p.31): VALUE dials the BPM. */
  private tempoItems(): MenuItem[] {
    return [
      { label: 'GLOBAL TEMPO', header: true },
      {
        label: 'TEMPO', value: () => `${this.bpm} BPM${this.followClock ? ' (CLOCK)' : ''}`,
        turn: (d) => (this.followClock ? this.flash('FOLLOWING MIDI CLOCK') : this.setBpm(this.bpm + d)),
      },
      { label: 'TEMPO IN MS', value: () => `${Math.round(60000 / this.bpm)} MS` },
      { label: 'OVERRIDE PRESET TEMPO', value: () => UNIT },
      { label: 'MIDI', header: true },
      { label: 'TEMPO SOURCE', value: () => this.tempoSourceLabel(), turn: (d) => this.setTempoCh(Math.max(TEMPO_BASIC, Math.min(15, this.tempoCh + d))) },
      { label: 'SEND TEMPO NOW', value: () => 'PRESS ENTER', enter: () => this.sendTempo() },
      { label: 'TEMPO SETTINGS', value: () => 'PRESS ENTER', enter: () => this.openTempoDialog() },
    ];
  }

  /** Set the BPM (20–300) and send it shortly after the last change. */
  setBpm(v: number, from?: NumberField): void {
    this.bpm = Math.max(BPM_MIN, Math.min(BPM_MAX, Math.round(v)));
    if (from !== this.bpmField) this.bpmField.set(this.bpm);
    this.saveSettings();
    this.startTempoBlink();
    clearTimeout(this.tempoTimer);
    this.tempoTimer = window.setTimeout(() => this.sendTempo(), 400);
    this.render();
  }

  setTempoCh(v: number): void {
    this.tempoCh = v;
    this.tempoChSel.value = String(v);
    this.saveSettings();
    this.render();
  }

  /** The unit's TEMPO setting that matches the editor's channel. */
  private tempoSourceLabel(): string {
    return this.tempoCh === TEMPO_BASIC ? 'MIDI BASIC' : `MIDI CH ${this.tempoCh + 1}`;
  }

  private bendUp = false;

  /**
   * Send the tempo as taps on the unit's TEMPO channel, 60000 / BPM ms apart:
   * one pitch-bend message per tap, alternating full up / full down.
   * Scheduled with Web MIDI timestamps so the interval is exact.
   */
  sendTempo(): void {
    clearTimeout(this.tempoTimer);
    if (!this.midi.hasOutput) return this.flash('NO MIDI OUTPUT SELECTED');
    const ms = 60000 / this.bpm;
    const ch = this.tempoCh === TEMPO_BASIC ? this.channel : this.tempoCh;
    const bend = (v: number[], t: number) => this.midi.send([0xe0 | ch, v[0], v[1]], t);
    try {
      const t0 = performance.now() + 10;
      for (let i = 0; i < TEMPO_TAPS; i++) {
        this.bendUp = !this.bendUp;
        bend(this.bendUp ? BEND_UP : BEND_DOWN, t0 + i * ms);
      }
      this.lastTempoSendAt = performance.now();
      this.lastSentBpm = this.bpm;
      this.log(`→ Tempo ${this.bpm} BPM (${TEMPO_TAPS} pitch-bend taps on channel ${ch + 1}, ${Math.round(ms)} ms apart)`);
    } catch (e) {
      this.error(e as Error);
    }
  }

  /** The TEMPO key LED blinks at the tempo, as on the unit. */
  private startTempoBlink(): void {
    clearInterval(this.tempoBlink);
    const k = this.keys.tempo;
    if (!k) return;
    let on = false;
    this.tempoBlink = window.setInterval(() => { on = !on; k.set(on ? 'on' : 'off'); }, 60000 / this.bpm / 2);
  }

  /** After an LCD edit of the MIDI settings: update the MIDI unit controls and save. */
  private syncMidiControls(): void {
    this.chSel.value = String(this.channel);
    this.idSel.value = String(this.sysexId);
    this.pcSel.value = this.pcMode;
    this.pcSel.title = PC_MODES.find((m) => m.id === this.pcMode)!.title;
    this.sizeField.set(this.bankSize);
    this.saveSettings();
    this.renderMidi();
  }

  pressExit(): void {
    if (this.mode === 'receive') return this.cancelReceive();
    if (this.mode === 'send') return;
    // EXIT leaves the Edit parameter display back to the Effects display, as on the unit.
    if (this.mode === 'edit') {
      this.mode = 'effects';
      if (this.fxTab === 'edit' && paramAt(this.cursor, this.edit)?.block === 'gate') this.fxSide = 'in';
      return this.render();
    }
    this.mode = 'recall';
    this.recallTarget = this.selectedIn(this.view);
    this.render();
  }

  pressEnter(): void {
    switch (this.mode) {
      case 'recall':
        return this.recallAt(this.view, this.recallTarget);
      case 'store':
        return this.storeField === 1 ? this.typeLetter() : this.storeTo(this.storeTarget, this.storeName);
      case 'effects': {
        if (this.fxTab === 'routing' && this.routeChoice !== null) return this.setRouteCell(this.routeChoice);
        // In: the Noise Gate's page (the unit's Input page). OUT: the Output section, global and not in the dump.
        if (this.fxTab === 'edit' && this.fxSide === 'in') return this.jumpTo(paramsFor(this.edit, 'gate')[0].offset);
        if (this.fxTab === 'edit' && this.fxSide === 'out') return this.flash('OUTPUT (GLOBAL): SET ON THE G-FORCE');
        // ENTER on a block opens its Edit page: its decoded parameters, else its raw data.
        const b = routedBlock(this.edit.cell(this.routeCursor.c, this.routeCursor.r));
        if (!b) return this.flash('NO BLOCK HERE');
        const first = paramsFor(this.edit, b.block)[0];
        return this.jumpTo(first?.offset ?? b.subAt ?? ROUTING_AT + this.routeCursor.c * ROUTING_ROWS + this.routeCursor.r);
      }
      case 'utility':
      case 'io':
      case 'tempo': {
        const item = this.menuItems()[this.menuCursor()];
        if (item?.enter) return item.enter();
        if (item && !item.turn) this.flash(`${item.label}: SET ON THE G-FORCE`);
        return;
      }
      default:
    }
  }

  /** ROUTING tab: set the cursor cell, as ENTER does on the unit (only the grid and the block state bytes change). */
  private setRouteCell(code: number): void {
    const { c, r } = this.routeCursor;
    this.routeChoice = null;
    try {
      this.edit.setCell(c, r, code);
    } catch (e) {
      return this.flash((e as Error).message.toUpperCase());
    }
    this.render();
  }

  /** The last block key press, to tell a double press from a single one. */
  private lastBlockPress: { id: BlockId; at: number; was: boolean } | null = null;

  /**
   * A block key, as on the unit (manual pp.9, 19–20): a single press bypasses the block or brings it
   * back; a double press opens its Edit page, or inserts it at the cursor on the Routing display.
   * The single press acts at once, so a double press puts the bypass back as it was. A block that
   * is not in the routing is left alone: the press only says so.
   */
  pressBlock(id: BlockId, now = performance.now()): void {
    if (this.busy) return;
    const last = this.lastBlockPress;
    if (last && last.id === id && now - last.at < DOUBLE_PRESS_MS) {
      this.lastBlockPress = null;
      if (this.hasEdit) this.edit.setBlockBypassed(id, last.was);
      return this.openBlock(id);
    }
    this.lastBlockPress = { id, at: now, was: this.edit.blockBypassed(id) };
    if (!this.hasEdit) return this.flash('EMPTY PRESET - NOTHING TO BYPASS');
    const label = BLOCKS.find((b) => b.id === id)!.label;
    // A block that is not in the preset has nothing to bypass: its byte is left alone.
    if (!this.edit.blockRouted(id)) return this.flash(`${label} IS NOT IN THIS PRESET`);
    // No message, as on the unit: the key's LED and the Effects display show the change.
    this.edit.setBlockBypassed(id, !this.edit.blockBypassed(id));
    this.render();
  }

  /** A double press of a block key: its Edit page, or insert it on the Routing display. */
  private openBlock(id: BlockId): void {
    const label = BLOCKS.find((b) => b.id === id)!.label;
    if (this.mode === 'effects' && this.fxTab === 'routing' && id !== 'gate') {
      // On the unit, double-clicking a block key on the Routing display inserts the block at the cursor.
      if (!this.hasEdit) return this.flash('EMPTY PRESET - NOTHING TO EDIT');
      return this.setRouteCell(ROUTED.find((b) => b.block === id)!.code);
    }
    const params = paramsFor(this.edit, id);
    this.mode = 'edit';
    if (params.length) {
      const i = params.findIndex((p) => p.offset === this.cursor);
      this.cursor = params[(i + 1) % params.length].offset;
      this.render();
    } else {
      this.render();
      this.flash(`${label}: NOT DECODED YET - RAW BYTES ONLY`);
    }
  }

  /** Ask before the edit buffer is replaced while it holds edits that are not stored. */
  private confirmDiscard(): boolean {
    if (!this.editDirty) return true;
    const what = this.editFrom ? `${this.editLabel()} ${this.edit.name.trimEnd()}` : `User ${this.current + 1}`;
    return confirm(`${what} has edits that are not stored. Discard them?`);
  }

  private notInEditor(what: string): void {
    this.flash(`${what}: ON THE UNIT ONLY`);
  }

  /** Select a User preset in the editor and recall it on the G-Force. */
  selectPreset(i: number): void {
    if (this.busy) return;
    const next = (i + SLOTS) % SLOTS;
    if (next !== this.current || this.editFrom) {
      if (!this.confirmDiscard()) return;
      this.current = next;
      this.loadEdit();
    }
    this.view = USER;
    this.recallTarget = next;
    this.unitSel = { bank: USER, n: next };
    if (this.mode === 'store' || this.isMenu) this.mode = 'recall';
    this.recallOnUnit(next);
    this.render();
  }

  /** Recall preset n (0-based) of bank b; User presets are also loaded into the editor. */
  recallAt(b: number, n: number): void {
    if (b === USER) return this.selectPreset(n);
    if (this.busy) return;
    const p = Math.max(0, Math.min(bankCount(b) - 1, Math.round(n)));
    // Load it into the edit buffer, so it can be edited and stored into a User slot, as on the unit.
    const f = this.factoryPreset(b, p);
    if (f && (this.editFrom?.bank !== b || this.editFrom.n !== p)) {
      if (!this.confirmDiscard()) return;
      this.edit = f.clone();
      this.editFrom = { bank: b, n: p };
      this.routeChoice = null;
    }
    this.view = b;
    this.recallTarget = p;
    this.unitSel = { bank: b, n: p };
    if (this.mode === 'store' || this.isMenu) this.mode = 'recall';
    if (this.pcMode === 'off' || !this.midi.hasOutput) {
      this.render();
      return this.flash(this.midi.hasOutput ? 'RECALL IS OFF (BANK SEL)' : 'NO MIDI OUTPUT SELECTED');
    }
    if (b !== ROM && this.pcMode === 'pc') {
      this.render();
      return this.error(new Error('Card presets need bank select: set BANK SEL to Fine or Coarse, as on the G-Force.'));
    }
    const what = b === ROM ? `ROM ${p + 1} ${ROM_NAMES[p]}` : `Card bank ${b - 1} preset ${p + 1}${cardName(b, p) ? ` ${cardName(b, p)}` : ''}`;
    this.sendRecall(b === ROM ? romIndex(p) : cardIndex(b - 1, p), p, what);
    this.render();
  }

  /** Program change (with bank select) for User slot i, as set in PC_MODES. */
  recallOnUnit(i: number): void {
    if (this.pcMode === 'off' || !this.midi.hasOutput) return;
    this.sendRecall(userIndex(i), i, `User ${i + 1}`);
  }

  /**
   * `index` is the preset position used with bank select (Mapping mode
   * External, see model.ts); `plain` is the program number used with PC only
   * (Mapping mode into the bank being recalled).
   */
  private sendRecall(index: number, plain: number, what: string): void {
    const ch = this.channel;
    try {
      if (this.pcMode === 'pc') {
        this.midi.programChange(ch, plain);
        this.log(`→ ${what} (program ${plain + 1})`);
        return;
      }
      const bp = recallBankProgram(index, this.bankSize);
      if (!bp) {
        this.flash(`NOT REACHABLE WITH BANK SIZE ${this.bankSize}`, 4000);
        return this.error(new Error(`${what} can't be reached with Bank size ${this.bankSize}: it needs bank ${Math.floor(index / this.bankSize)}, and bank select stops at ${MAX_BANK}. Use a larger Bank size.`));
      }
      const { bank, program } = bp;
      // Both bank bytes are sent, so a value left over from earlier messages can't add up.
      this.midi.controlChange(ch, 0, this.pcMode === 'coarse' ? bank : 0);
      this.midi.controlChange(ch, 32, this.pcMode === 'fine' ? bank : 0);
      this.midi.programChange(ch, program);
      this.log(`→ ${what} (bank ${bank}, program ${program + 1})`);
    } catch (e) {
      this.error(e as Error);
    }
  }

  /**
   * Store page: typing on the computer keyboard edits the name directly (besides the letterbox).
   * Tab switches number and name. On the number, typing starts a new name; on the name a
   * character is inserted at the cursor, ← → move, Backspace and Delete delete the character at
   * the cursor (as the letterbox's DEL), Home and End jump, Enter
   * stores. Returns whether the key was used.
   */
  private storeKey(e: KeyboardEvent): boolean {
    const chars = [...this.storeName.padEnd(NAME_LEN, ' ').slice(0, NAME_LEN)];
    const i = this.storeCursor;
    const set = (cursor: number) => {
      this.storeName = chars.join('').trimEnd();
      this.storeCursor = Math.max(0, Math.min(NAME_LEN - 1, cursor));
      this.render();
      return true;
    };
    if (e.key.length === 1 && e.key >= ' ' && e.key <= '~') {
      if (!NAME_CHAR.test(e.key)) {
        this.flash(NAME_CHARS_NOTE);
        return true;
      }
      if (this.storeField === 0) {
        // Typing starts a new name, as most text fields do when everything is selected.
        this.storeField = 1;
        chars.fill(' ');
        chars[0] = e.key;
        return set(1);
      }
      // Inserted, as in a text field (the letterbox overwrites, as on the unit); the end falls off at 20.
      chars.splice(i, 0, e.key);
      chars.length = NAME_LEN;
      return set(i + 1);
    }
    if (e.key === 'Tab') {
      // Tab and Shift+Tab switch between the number and the name, like PARAMETER.
      this.storeField = e.shiftKey ? 0 : 1 - this.storeField;
      this.render();
      return true;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      // ← → move along the name, from the number field too.
      if (this.storeField === 0) {
        this.storeField = 1;
        return set(i);
      }
      return set(i + (e.key === 'ArrowLeft' ? -1 : 1));
    }
    // On the Store page Delete and Backspace only edit the name: never the Delete shortcut (clear slot).
    if (this.storeField !== 1) return e.key === 'Delete' || e.key === 'Backspace';
    switch (e.key) {
      case 'Backspace': // like the letterbox's DEL: deletes the character at the cursor
      case 'Delete':
        chars.splice(i, 1);
        chars.push(' ');
        return set(i);
      case 'Home':
        return set(0);
      case 'End':
        return set(this.storeName.length);
      case 'Enter':
        this.storeTo(this.storeTarget, this.storeName);
        return true;
      default:
        return false;
    }
  }

  /**
   * Store page: paste text into the name. Only the characters a name can hold are kept (line
   * breaks become spaces). From the number field the paste replaces the name; on the name it is
   * inserted at the cursor, as typing is, and the end falls off at 20 characters.
   */
  pasteName(text: string): void {
    const one = text.replace(/\s+/g, ' ');
    const add = [...cleanName(this.storeField === 0 ? one.trim() : one)];
    if (!add.join('').trim()) return this.flash('NOTHING TO PASTE');
    const dropped = [...one].some((c) => !NAME_CHAR.test(c));
    let chars: string[], at: number;
    if (this.storeField === 0) {
      this.storeField = 1;
      chars = [];
      at = 0;
    } else {
      chars = [...this.storeName.padEnd(NAME_LEN, ' ').slice(0, NAME_LEN)];
      at = this.storeCursor;
    }
    chars.splice(at, 0, ...add);
    chars.length = NAME_LEN;
    this.storeName = chars.map((c) => c ?? ' ').join('').trimEnd();
    this.storeCursor = Math.min(NAME_LEN - 1, at + add.length);
    if (dropped) this.flash(NAME_CHARS_NOTE);
    this.render();
  }

  /** Store page, name line: ENTER on a letterbox cell, as on the unit (manual p.18). */
  private typeLetter(): void {
    const t = LETTERBOX[this.storeLetter];
    const chars = [...this.storeName.padEnd(NAME_LEN, ' ').slice(0, NAME_LEN)];
    const i = this.storeCursor;
    if (t === 'DONE') return this.storeTo(this.storeTarget, this.storeName);
    if (t === 'CAP') this.storeCaps = !this.storeCaps;
    else if (t === 'INS') {
      chars.splice(i, 0, ' ');
      chars.length = NAME_LEN;
    } else if (t === 'DEL') {
      chars.splice(i, 1);
      chars.push(' ');
    } else {
      chars[i] = this.storeCaps ? t : t.toLowerCase();
      this.storeCursor = Math.min(NAME_LEN - 1, i + 1);
    }
    this.storeName = chars.join('').trimEnd();
    this.render();
  }

  storeTo(target: number, name?: string): void {
    if (!this.hasEdit) return this.flash('EMPTY PRESET - NOTHING TO STORE');
    if ((target !== this.current || this.editFrom) && this.bank.used(target)
      && !confirm(`Overwrite User ${target + 1} "${this.bank.preset(target).name}"?`)) return;
    if (name !== undefined && name.trim() && name !== this.edit.name) this.edit.name = name;
    this.bank.store(target, this.edit);
    this.current = target;
    this.recallTarget = target;
    this.loadEdit();
    this.mode = 'recall';
    this.status(`Stored in User ${target + 1}. Use SEND BANK to update the G-Force.`);
    this.render();
  }

  clearSlot(): void {
    if (this.busy) return;
    const i = this.current;
    if (this.editFrom || (!this.bank.used(i) && !this.editDirty)) return;
    if (!confirm(`Clear User ${i + 1} "${this.edit.name}"? The G-Force keeps its copy until you send the bank.`)) return;
    this.bank.clear(i);
    this.loadEdit();
    this.status(`User ${i + 1} cleared.`);
    this.render();
  }

  /** Rename the edited User preset (double-click its row); STORE writes the name into the bank. */
  renamePreset(): void {
    if (this.editFrom || !this.hasEdit) return;
    const name = prompt(`Name for U${pad3(this.current + 1)} (${NAME_LEN} characters). STORE writes it into the bank.`, this.edit.name.trimEnd());
    if (name === null) return;
    this.setName(cleanName(name));
    if ([...name].some((c) => !NAME_CHAR.test(c))) this.flash(NAME_CHARS_NOTE);
  }

  setName(name: string): void {
    this.edit.name = name;
    this.render();
  }

  // =========================================================================
  // MIDI

  private wireMidi(): void {
    this.midi.onPortsChanged = () => this.refreshPorts();
    this.midi.onActivity = (d) => this.blink(d);
    this.midi.onProgramChange = (p, ch) => this.log(`← program change ${p + 1} (ch ${ch + 1})`);
    this.midi.onClock = (t) => this.onClock(t);
    this.midi.onTransport = () => this.clock.reset();
    window.setInterval(() => this.clockWatch(), 500);
    this.midi.onSysex((m) => this.onSysex(m));
  }

  private onSysex(m: Uint8Array): void {
    if (this.codec.isHeader(m)) {
      if (m[4] !== this.sysexId) {
        return this.log(`← ignored a bank dump from SysEx ID ${m[4]} (the editor is set to ${this.sysexId})`);
      }
      let count: number;
      try {
        count = this.codec.headerCount(m);
      } catch (e) {
        return this.error(e as Error);
      }
      clearTimeout(this.receiveTimer);
      if (this.collect) clearTimeout(this.collect.timer);
      this.collect = { id: m[4], count, msgs: [m], timer: 0 };
      this.mode = 'receive';
      this.log(`← bank header: ${count} blocks`);
      this.armBlockTimer();
      if (count === 0) return this.finishReceive();
      return this.render();
    }
    if (this.codec.isBlock(m) && this.collect) {
      if (m[4] !== this.collect.id) return;
      this.collect.msgs.push(m);
      this.armBlockTimer();
      if (this.collect.msgs.length - 1 >= this.collect.count) return this.finishReceive();
      return this.renderDisplay();
    }
    if (m[1] === 0x00 && m[2] === 0x20 && m[3] === 0x1f) this.log(`← TC SysEx, type ${hex2(m[5] ?? 0)} (${m.length} bytes)`);
    else this.log(`← SysEx (${m.length} bytes, not from the G-Force)`);
  }

  private armBlockTimer(): void {
    if (!this.collect) return;
    clearTimeout(this.collect.timer);
    this.collect.timer = window.setTimeout(() => {
      const c = this.collect!;
      this.collect = null;
      this.mode = 'recall';
      this.render();
      this.error(new Error(`Bank dump stopped after ${c.msgs.length - 1} of ${c.count} blocks. Nothing was changed.`));
      this.flash('RECEIVE FAILED - DUMP INCOMPLETE', 4000);
    }, BLOCK_TIMEOUT_MS);
  }

  private finishReceive(): void {
    const c = this.collect!;
    clearTimeout(c.timer);
    this.collect = null;
    this.mode = 'recall';
    try {
      const dump = this.codec.decodeDump(c.msgs);
      const bank = new Bank(dump.stream);
      if (this.anyUnsent && !confirm('A User bank arrived from the G-Force. Replace the editor contents? Changes not sent to the unit will be lost.')) {
        this.status('Received bank discarded.');
        return this.render();
      }
      this.acceptBank(bank, true);
      this.status(`Bank received: ${presets(bank.usedCount)} (${c.count} blocks).`);
      this.flash('USER BANK RECEIVED');
    } catch (e) {
      this.error(e as Error);
      this.flash('RECEIVE FAILED', 4000);
    }
    this.render();
  }

  private acceptBank(bank: Bank, fromUnit: boolean): void {
    this.bank = bank;
    this.baseline = fromUnit ? bank.clone() : this.baseline;
    this.hasData = true;
    const first = Array.from({ length: SLOTS }, (_, i) => i).find((i) => bank.used(i)) ?? 0;
    this.current = bank.used(this.current) ? this.current : first;
    this.recallTarget = this.current;
    this.loadEdit();
  }

  async connect(): Promise<void> {
    try {
      await this.midi.connect();
      this.refreshPorts();
      this.status(this.portsSummary('connected') ?? 'MIDI ready. Pick the ports connected to the G-Force.');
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
    if (!GfMidi.supported || !navigator.permissions) return;
    try {
      const st = await navigator.permissions.query({ name: 'midi', sysex: true } as unknown as PermissionDescriptor);
      if (st.state !== 'granted') return;
      await this.midi.connect();
      this.refreshPorts();
      this.status(this.portsSummary('reconnected') ?? 'MIDI reconnected. Pick the ports connected to the G-Force.');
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
    const clockCur = this.clockSel.value;
    fill(this.clockSel, this.midi.inputs(), clockCur || null, s.clockIn);
    this.clockSel.options[0].text = 'same as MIDI IN';
    this.midi.selectInput(this.inSel.value || null);
    this.midi.selectClockInput(this.clockSel.value || null);
    this.midi.selectOutput(this.outSel.value || null);
    this.renderMidi();
  }

  /** Wait for a bank dump started on the unit (Utility → User Bank to MIDI). */
  receiveBank(): void {
    if (this.mode === 'receive') return this.cancelReceive();
    if (this.busy) return;
    this.mode = 'receive';
    this.status('Waiting… On the G-Force: Utility → User Bank to MIDI, then press Enter twice.');
    clearTimeout(this.receiveTimer);
    this.receiveTimer = window.setTimeout(() => {
      if (this.collect || this.mode !== 'receive') return;
      this.mode = 'recall';
      this.render();
      this.error(new Error('No bank dump arrived from the G-Force. Check the MIDI cables, ports and SysEx ID.'));
      this.flash('NO DUMP FROM THE G-FORCE - CHECK MIDI', 6000);
    }, 120000);
    this.render();
  }

  private cancelReceive(): void {
    clearTimeout(this.receiveTimer);
    if (this.collect) clearTimeout(this.collect.timer);
    this.collect = null;
    this.mode = 'recall';
    this.status('Receive cancelled.');
    this.render();
  }

  /** The bank as SysEx messages (header + blocks), with the edit buffer left out. */
  bankMessages(): Uint8Array[] {
    return this.codec.encodeDump(this.bank.stream(), this.sysexId);
  }

  async sendBank(): Promise<void> {
    if (this.busy) return;
    if (!this.midi.hasOutput) return this.error(new Error('No MIDI output selected.'));
    if (this.userDirty && !confirm(`User ${this.current + 1} has edits that are not stored, and they will not be sent. Send the bank anyway?`)) return;
    if (!confirm('Send the editor bank to the G-Force?\n\nFirst, on the G-Force: Utility → MIDI to User Bank, press Enter twice so it waits for data. Then press OK.\n\nThis replaces ALL User presets on the unit. Keep a saved .syx of the current bank as a backup.')) return;
    const msgs = this.bankMessages();
    this.mode = 'send';
    this.sendTotal = msgs.length;
    this.sendProgress = 0;
    this.render();
    try {
      this.status(`Sending ${msgs.length} messages, ${this.sendGap} ms apart: about ${Math.ceil((msgs.length * this.sendGap) / 1000)} s. Keep this tab in front.`);
      await this.midi.sendPaced(msgs, this.sendGap, (n) => {
        this.sendProgress = n;
        this.renderDisplay();
      });
      this.baseline = this.bank.clone();
      this.status(`Bank sent: ${presets(this.bank.usedCount)} in ${msgs.length - 1} blocks. Check the G-Force display for its result.`);
      this.flash('USER BANK SENT');
    } catch (e) {
      this.error(e as Error);
    }
    this.mode = 'recall';
    this.render();
  }

  // ---- files
  async loadFile(file: File): Promise<void> {
    if (this.busy) return;
    try {
      const msgs = splitSysex(new Uint8Array(await file.arrayBuffer()));
      const dump = this.codec.decodeDump(msgs);
      const bank = new Bank(dump.stream);
      if (this.anyUnsent && !confirm('Replace the editor contents with this file? Changes not sent to the unit will be lost.')) return;
      this.acceptBank(bank, false);
      rememberSyxName(FILE_KEY, file.name);
      this.status(`Loaded ${file.name}: ${presets(bank.usedCount)}. Use SEND BANK to transfer it to the G-Force.`);
      this.render();
    } catch (e) {
      this.error(e as Error);
    }
  }

  async saveFile(): Promise<void> {
    try {
      const blob = new Blob([joinMessages(this.bankMessages()) as BlobPart], { type: 'application/octet-stream' });
      const done = await saveSyx(blob, FILE_KEY, 'tc-gforce-user-bank.syx');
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
    for (const el of dir === 'in' ? [this.midiLeds.in, this.indicators.midi] : [this.midiLeds.out]) {
      el.classList.add('on');
      clearTimeout(Number(el.dataset.t));
      el.dataset.t = String(setTimeout(() => el.classList.remove('on'), 90));
    }
  }

  // =========================================================================
  // Persistence (this browser only)

  private settings(): {
    input?: string; output?: string; id?: number; channel?: number; pc?: string; bankSize?: number; bpm?: number; tempoCh?: number;
    followClock?: boolean; clockIn?: string; gcard?: boolean; direct?: boolean; sendGap?: number;
    view?: number; unitSel?: { bank: number; n: number } | null;
  } {
    try {
      return JSON.parse(localStorage.getItem('gforce-editor') ?? '{}');
    } catch {
      return {};
    }
  }

  private saveSettings(): void {
    try {
      // Port names are only known while connected; keep the saved ones otherwise.
      const old = this.settings();
      const port = (sel: HTMLSelectElement, saved?: string) => (this.midi.connected ? (sel.value ? sel.selectedOptions[0]?.text : undefined) : saved);
      localStorage.setItem('gforce-editor', JSON.stringify({
        input: port(this.inSel, old.input),
        output: port(this.outSel, old.output),
        view: this.view,
        unitSel: this.unitSel,
        id: this.sysexId,
        channel: this.channel,
        pc: this.pcMode,
        bankSize: this.bankSize,
        bpm: this.bpm,
        tempoCh: this.tempoCh,
        followClock: this.followClock,
        direct: this.recallDirect,
        sendGap: this.sendGap,
        gcard,
        clockIn: this.midi.connected ? (this.clockSel.value ? this.clockSel.selectedOptions[0]?.text : undefined) : old.clockIn,
      }));
    } catch { /* storage unavailable */ }
  }

  restoreMemory(): boolean {
    try {
      const m = JSON.parse(localStorage.getItem('gforce-memory') ?? 'null');
      if (m?.v !== 1) return false;
      const bank = new Bank(fromB64(m.bank));
      const baseline = new Bank(fromB64(m.baseline));
      const edit = fromB64(m.edit);
      if (edit.length !== RECORD_SIZE) return false;
      this.bank = bank;
      this.baseline = baseline;
      this.hasData = true;
      this.current = Math.max(0, Math.min(SLOTS - 1, Number(m.current) || 0));
      this.recallTarget = this.current;
      this.edit = new Preset(edit);
      const f = m.editFrom;
      if (f && Number.isInteger(f.bank) && Number.isInteger(f.n) && f.bank !== USER) this.editFrom = { bank: f.bank, n: f.n };
      return true;
    } catch {
      return false;
    }
  }

  private restore(): void {
    const id = Number(this.settings().id);
    this.sysexId = Number.isInteger(id) && id >= 0 && id <= 126 ? id : 0;
    const ch = Number(this.settings().channel);
    this.channel = Number.isInteger(ch) && ch >= 0 && ch <= 15 ? ch : 0;
    const pc = PC_MODES.find((m) => m.id === this.settings().pc);
    if (pc) this.pcMode = pc.id;
    const bs = Number(this.settings().bankSize);
    if (Number.isInteger(bs) && bs >= 1 && bs <= BANK_SIZE_MAX) this.bankSize = bs;
    const bpm = Number(this.settings().bpm);
    if (Number.isInteger(bpm) && bpm >= BPM_MIN && bpm <= BPM_MAX) this.bpm = bpm;
    const tc = Number(this.settings().tempoCh);
    if (Number.isInteger(tc) && tc >= TEMPO_BASIC && tc <= 15) this.tempoCh = tc;
    this.followClock = this.settings().followClock === true;
    this.recallDirect = this.settings().direct === true;
    const gap = Number(this.settings().sendGap);
    if (SEND_GAPS.includes(gap)) this.sendGap = gap;
    gcard = this.settings().gcard === true;
    this.restoreMemory();
    const v = Number(this.settings().view);
    if (Number.isInteger(v) && v >= 0 && v < bankTotal()) this.view = v;
    const u = this.settings().unitSel;
    if (u && Number.isInteger(u.bank) && u.bank >= 0 && u.bank < bankTotal() && Number.isInteger(u.n) && u.n >= 0 && u.n < bankCount(u.bank)) {
      this.unitSel = { bank: u.bank, n: u.n };
      if (u.bank === USER && !this.hasData) this.current = u.n;
    }
    this.recallTarget = this.selectedIn(this.view);
  }

  persist(): void {
    if (this.inSel) this.saveSettings();
    try {
      if (!this.hasData && !this.editDirty && !this.editFrom) return localStorage.removeItem('gforce-memory');
      localStorage.setItem('gforce-memory', JSON.stringify({
        v: 1, bank: toB64(this.bank.stream()), baseline: toB64(this.baseline.stream()), edit: toB64(this.edit.data), current: this.current, editFrom: this.editFrom,
      }));
    } catch { /* storage unavailable */ }
  }

  private persistTimer = 0;
  private persistSoon(): void {
    clearTimeout(this.persistTimer);
    this.persistTimer = window.setTimeout(() => this.persist(), 300);
  }

  // =========================================================================
  // DOM

  private build(): void {
    const scaler = h('div', { class: 'scaler' });
    scaler.append(this.buildPanel(), this.buildMidiUnit(), this.buildLibrary());
    this.tempoDialog = this.buildTempoDialog();
    this.settingsDialog = this.buildSettingsDialog();
    document.body.append(this.tempoDialog, this.settingsDialog);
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

  private key(id: string, label: string, fn: () => void, title?: string, led = true): HTMLElement {
    // As on the unit: the block keys and EXIT/ENTER are light grey, the rest black; block keys and EFFECTS have
    // green LEDs, the others red.
    const block = BLOCKS.some((b) => b.id === id);
    const className = [block || id === 'exit' || id === 'enter' ? 'grey' : '', block || id === 'effects' ? 'green' : ''].join(' ').trim();
    const k = new PanelKey(label, fn, { title, led, className });
    this.keys[id] = k;
    return k.button;
  }

  private buildPanel(): HTMLElement {
    // Left: power, input/output knobs, brand, memory card slot.
    const levelKnob = (label: string) => {
      const k = new Knob({ className: 'level', label: `${label} level (on the unit)`, onTurn: () => {} });
      return h('div', { class: 'level-wrap' }, k.el, h('div', { class: 'silk', text: label }));
    };
    const power = h('div', { class: 'power-key', title: 'Power (on the unit)' }, h('span', { class: 'key-led on' }), h('span', { text: 'POWER' }));
    const left = h('div', { class: 'gf-left' },
      h('div', { class: 'gf-left-top' }, power, levelKnob('IN'), levelKnob('OUT')),
      h('div', { class: 'brand' }, h('span', { class: 'brand-tc', text: 't.c. electronic' }), h('span', { class: 'brand-model', text: 'G-Force' })),
      h('div', { class: 'card-slot', title: 'PCMCIA memory card slot' }));

    // Display window: input meters, graphic LCD, billboard and indicators.
    const meterCol = (ch: string) => {
      const col = h('div', { class: 'meter-col' });
      for (let i = 0; i < 8; i++) col.append(h('i', { class: i < 2 ? 'hot' : '' }));
      col.append(h('span', { class: 'meter-ch', text: ch }));
      return col;
    };
    const scale = h('div', { class: 'meter-scale' }, ...['0', '-3', '-6', '-12', '-18', '-24', '-40', '-60'].map((t) => h('span', { text: t })));
    const meters = h('div', { class: 'meters', title: 'Input meters (on the unit)' }, meterCol('L'), meterCol('R'), scale);
    const ind = (id: keyof App['indicators'], label: string) => {
      // EDITED is green on the unit (photos); the others are red.
      const led = h('span', { class: id === 'edited' ? 'ind-led green' : 'ind-led' });
      this.indicators[id] = led;
      return h('span', { class: 'ind' }, led, h('span', { text: label }));
    };
    const gr = h('div', { class: 'gr-row' });
    for (let i = 0; i < 14; i++) gr.append(h('i'));
    const bill = h('div', { class: 'billboard-wrap' }, this.billboard.el,
      h('div', { class: 'ind-row' }, ind('edited', 'EDITED'), ind('midi', 'MIDI IN'), ind('pedal', 'PEDAL'), ind('overflow', 'OVERFLOW')),
      h('div', { class: 'gr-labels' }, h('span', { text: 'NOISE GATE' }), h('span', { text: 'GAIN REDUCTION' }), h('span', { text: 'COMPRESSION' })),
      gr);
    const window_ = h('div', { class: 'gf-window' }, meters, h('div', { class: 'lcd-wrap' }, this.lcd.el), bill);

    // Effects control: bypass/tuner/tempo + nine block keys.
    const fx = h('div', { class: 'key-group' }, h('div', { class: 'group-title', text: 'EFFECTS CONTROL' }),
      h('div', { class: 'fx-grid' },
        this.key('bypass', 'BYPASS', () => this.notInEditor('BYPASS'), 'Overall bypass (on the unit)'),
        ...BLOCKS.slice(0, 3).map((b) => this.key(b.id, b.label, () => this.pressBlock(b.id), `${b.label}: press to bypass · double-press to edit (on ROUTING: insert at the cursor)`)),
        this.key('tuner', 'TUNER', () => this.notInEditor('TUNER'), 'Tuner (on the unit)'),
        ...BLOCKS.slice(3, 6).map((b) => this.key(b.id, b.label, () => this.pressBlock(b.id), `${b.label}: press to bypass · double-press to edit (on ROUTING: insert at the cursor)`)),
        this.key('tempo', 'TEMPO', () => this.pressTempo(), 'Tempo page: VALUE dials the BPM, sent to the G-Force (T)'),
        ...BLOCKS.slice(6, 9).map((b) => this.key(b.id, b.label, () => this.pressBlock(b.id), `${b.label}: press to bypass · double-press to edit (on ROUTING: insert at the cursor)`))));

    const control = h('div', { class: 'key-group' }, h('div', { class: 'group-title', text: 'CONTROL' }),
      h('div', { class: 'ctl-grid' },
        this.key('recall', 'RECALL', () => this.pressRecall(), 'Recall: turn VALUE to choose a User preset, ENTER loads it (R)'),
        this.key('store', 'STORE', () => this.pressStore(), 'Store: VALUE chooses the slot, ENTER stores. PARAMETER moves to the name: VALUE picks a letter, ENTER writes it, ◄ ► move along the name, DONE stores. Or type the name on the computer keyboard and press Enter (S)'),
        this.key('effects', 'EFFECTS', () => this.pressEffects(), 'Effects: the block diagram. ◄ ► switch EDIT (PARAMETER picks a block, ENTER opens its Edit page) and ROUTING (any cell: VALUE dials empty, pipe or a block, ENTER sets it; a block key inserts that block). On the Edit page PARAMETER moves through the parameters, VALUE changes them, EXIT goes back (E)'),
        this.key('mod', 'MOD', () => this.notInEditor('MODIFIERS'), 'Modifiers (not decoded yet)'),
        this.key('io', 'I/O SETUP', () => this.pressIo(), 'I/O Setup: MIDI settings of the editor (◄ ► for CONTROL and AUDIO) (I)'),
        this.key('utility', 'UTILITY', () => this.pressUtility(), 'Utility: send or receive the User bank (U)')));

    const nav = h('div', { class: 'nav' },
      h('div', { class: 'nav-row' },
        h('div', { class: 'arrows' }, this.key('left', '◄', () => this.pressArrow(-1), 'Previous page (←)', false), this.key('right', '►', () => this.pressArrow(1), 'Next page (→)', false)),
        h('div', { class: 'exit-enter' }, this.key('exit', 'EXIT', () => this.pressExit(), 'Exit (Esc)', false), this.key('enter', 'ENTER', () => this.pressEnter(), 'Enter'))),
      h('div', { class: 'wheels' },
        h('div', { class: 'wheel-wrap' }, h('div', { class: 'silk', text: 'PARAMETER' }),
          new Knob({ className: 'wheel', label: 'Parameter wheel', onTurn: (d, f) => this.turnParameter(d, f) }).el),
        h('div', { class: 'wheel-wrap' }, h('div', { class: 'silk', text: 'VALUE' }),
          new Knob({ className: 'wheel', label: 'Value wheel', onTurn: (d, f) => this.turnValue(d, f) }).el)));

    return h('section', { class: 'unit gforce', 'aria-label': 'TC Electronic G-Force front panel' },
      this.ear(), h('div', { class: 'face' }, left, window_, fx, control, nav), this.ear());
  }

  /**
   * SELECT grid labels for preset t of bank b: the blocks it routes, from the
   * User preset's data, ROM_BLOCKS for ROM presets, or GCARD_BLOCKS for the
   * dumped G-Card banks when G-CARD is on. Blank when unknown.
   */
  private blockLabels(b: number, t: number): string[] {
    const mask = b === USER ? (this.bank.used(t) ? (t === this.current ? this.edit : this.bank.preset(t)).blockMask() : 0)
      : b === ROM ? ROM_BLOCKS[t] ?? 0
        : gcard ? GCARD_BLOCKS[b - 2]?.[t] ?? 0 : 0;
    return ROUTED.map((r, k) => (mask & (1 << k) ? r.short : ''));
  }

  /** Edit page title as on the unit: block and sub-algorithm, e.g. REVERB - ADVANCED. */
  private blockTitle(block: BlockId): string {
    const name = BLOCK_LCD[block];
    const r = ROUTED.find((x) => x.block === block);
    const sub = r ? this.edit.subAlgo(r) : '';
    return sub ? `${name} - ${sub}` : name;
  }

  /** The Effects cursor cell in words: position, block and sub-algorithm. */
  private cellText(): string {
    if (!this.hasEdit) return 'Empty preset';
    if (this.mode === 'effects' && this.fxTab === 'edit' && this.fxSide === 'in') return `In · Noise Gate${this.edit.blockBypassed('gate') ? ' · bypassed' : ''}`;
    if (this.mode === 'effects' && this.fxTab === 'edit' && this.fxSide === 'out') return 'OUT · Output (global, set on the G-Force)';
    const { c, r } = this.routeCursor;
    const v = this.edit.cell(c, r);
    const b = routedBlock(v);
    const where = `Col ${c + 1} row ${r + 1}`;
    if (b) {
      const name = BLOCKS.find((x) => x.id === b.block)!.label;
      return `${where} · ${name}${b.subs ? ` · ${this.edit.subAlgo(b)}` : ''}${this.edit.bypassed(v) ? ' · bypassed' : ''}${this.choiceText()}`;
    }
    return `${where} · ${v === PIPE ? 'pipeline' : v ? `code ${hex2(v)}h` : 'empty'}${this.choiceText()}`;
  }

  /** The ROUTING choice waiting for ENTER, in words. */
  private choiceText(): string {
    const k = this.routeChoice;
    if (this.mode !== 'effects' || this.fxTab !== 'routing' || k === null) return '';
    const b = routedBlock(k);
    return ` · ENTER sets ${b ? BLOCKS.find((x) => x.id === b.block)!.label : k === PIPE ? 'a pipeline' : 'empty'}`;
  }

  jumpTo(offset: number): void {
    if (this.busy) return;
    this.mode = 'edit';
    this.cursor = offset;
    this.render();
  }

  private buildMidiUnit(): HTMLElement {
    this.inSel = h('select', { 'aria-label': 'MIDI input' });
    this.outSel = h('select', { 'aria-label': 'MIDI output' });
    this.idSel = h('select', { 'aria-label': 'SysEx ID', title: 'The G-Force SysEx ID (I/O Setup → MIDI)' });
    for (let i = 0; i <= 126; i++) this.idSel.append(h('option', { value: String(i), text: String(i) }));
    this.idSel.value = String(this.sysexId);
    this.inSel.addEventListener('change', () => { this.midi.selectInput(this.inSel.value || null); this.saveSettings(); this.renderMidi(); });
    this.outSel.addEventListener('change', () => { this.midi.selectOutput(this.outSel.value || null); this.saveSettings(); this.renderMidi(); });
    this.idSel.addEventListener('change', () => { this.sysexId = Number(this.idSel.value); this.saveSettings(); });
    this.chSel = h('select', { 'aria-label': 'MIDI channel', title: 'The G-Force Basic channel (I/O Setup → MIDI)' });
    for (let i = 0; i < 16; i++) this.chSel.append(h('option', { value: String(i), text: String(i + 1) }));
    this.chSel.value = String(this.channel);
    this.chSel.addEventListener('change', () => { this.channel = Number(this.chSel.value); this.saveSettings(); });
    this.pcSel = h('select', { 'aria-label': 'Preset recall', title: 'What selecting a preset sends to the G-Force' });
    for (const m of PC_MODES) this.pcSel.append(h('option', { value: m.id, text: m.label, title: m.title }));
    this.pcSel.value = this.pcMode;
    this.pcSel.addEventListener('change', () => {
      this.pcMode = this.pcSel.value as PcMode;
      this.pcSel.title = PC_MODES.find((m) => m.id === this.pcMode)!.title;
      this.saveSettings();
      this.renderMidi();
    });
    this.pcSel.title = PC_MODES.find((m) => m.id === this.pcMode)!.title;
    this.sizeField = new NumberField({
      label: 'Bank size', min: 1, max: BANK_SIZE_MAX, value: this.bankSize,
      title: 'The G-Force Bank size, 1–128 (I/O Setup → MIDI). Needs Mapping mode External.',
      onChange: (v) => { this.bankSize = v; this.saveSettings(); },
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
        field('IN', this.inSel), field('OUT', this.outSel),
        field('CH', this.chSel)),
      h('div', { class: 'midi-actions' },
        btn('receive', 'RECEIVE BANK', () => this.receiveBank(), 'Wait for a User bank dump: on the G-Force, Utility → User Bank to MIDI'),
        btn('send', 'SEND BANK', () => void this.sendBank(), 'Send the User bank: on the G-Force, first arm Utility → MIDI to User Bank'),
        btn('load', 'LOAD .SYX', () => this.fileInput.click(), 'Load a G-Force User bank file'),
        btn('save', 'SAVE .SYX', () => void this.saveFile(), 'Save the editor bank as a .syx file (you choose the name)'),
        btn('settingsDlg', 'SETTINGS…', () => this.openSettingsDialog(), 'SysEx ID, bank selection and bank size: must match I/O Setup → MIDI on the G-Force'),
        btn('tempoDlg', 'TEMPO…', () => this.openTempoDialog(), 'Tempo to the G-Force: BPM, source, follow MIDI clock')),
      h('div', { class: 'midi-status' }, this.statusEl, this.logEl)), this.ear());
  }

  /** Tempo dialog: BPM, source and clock settings, and how to set up the G-Force for them. */
  private buildTempoDialog(): HTMLDialogElement {
    this.bpmField = new NumberField({
      label: 'Tempo BPM', min: BPM_MIN, max: BPM_MAX, value: this.bpm,
      title: 'Tempo in BPM (20–300). Sent to the G-Force a moment after each change.',
      onChange: (v) => this.setBpm(v, this.bpmField),
    });
    this.tempoChSel = h('select', { 'aria-label': 'Tempo channel', title: 'Must match TEMPO in I/O Setup → CONTROL on the G-Force' });
    this.tempoChSel.append(h('option', { value: String(TEMPO_BASIC), text: 'MIDI BASIC' }));
    for (let i = 0; i < 16; i++) this.tempoChSel.append(h('option', { value: String(i), text: `MIDI CH ${i + 1}` }));
    this.tempoChSel.value = String(this.tempoCh);
    this.tempoChSel.addEventListener('change', () => this.setTempoCh(Number(this.tempoChSel.value)));
    this.btns.tempo = h('button', { class: 'rack-btn', text: 'SEND', title: 'Send the tempo now' });
    this.btns.tempo.addEventListener('click', () => this.sendTempo());
    this.tempoInfo = h('div', { class: 'tempo-info' });
    const ctl = (label: string, el: HTMLElement, note: string) =>
      h('div', { class: 'tempo-ctl' }, h('div', { class: 'silk', text: label }), el, h('div', { class: 'tempo-note', text: note }));
    const steps = h('ol', { class: 'tempo-steps' },
      h('li', {}, 'On the G-Force: ', h('b', { text: 'I/O SETUP' }), ', ► to ', h('b', { text: 'CONTROL' }), ', cursor on ', h('b', { text: 'TEMPO' }), ', VALUE to ', h('b', { text: 'MIDI BASIC' }), ' (or ', h('b', { text: 'MIDI CH n' }), '). Its controller reads ', h('b', { text: 'PITCH BEND' }), '.'),
      h('li', {}, 'Here: set ', h('b', { text: 'SOURCE' }), ' to the same setting. MIDI BASIC uses the CH set in the MIDI unit.'),
      h('li', {}, 'Every ', h('b', { text: 'BPM' }), ' change is then sent as two TEMPO taps (one pitch-bend message each), one beat apart.'),
      h('li', {}, 'Optional: tick ', h('b', { text: 'FOLLOW MIDI CLOCK' }), ' and pick the input that receives clock. Its tempo is then sent whenever it changes.'));
    const close = h('button', { class: 'dlg-close', 'aria-label': 'Close', title: 'Close (Esc)', text: '✕' });
    const dlg = h('dialog', { class: 'tempo-dialog', 'aria-label': 'Tempo' },
      h('div', { class: 'dlg-head' },
        h('div', { class: 'midi-title', text: 'TEMPO' }), h('div', { class: 'silk', text: 'GLOBAL TEMPO VIA MIDI' }), this.tempoInfo, close),
      h('div', { class: 'dlg-ctls' },
        ctl('BPM', this.bpmField.el, '20–300'),
        ctl('SOURCE', this.tempoChSel, 'As TEMPO on the unit'),
        this.buildClockCtl(),
        h('div', { class: 'tempo-ctl' }, h('div', { class: 'silk', text: ' ' }), this.btns.tempo, h('div', { class: 'tempo-note', text: 'Send now' }))),
      h('div', { class: 'tempo-help' }, h('div', { class: 'silk', text: 'SETUP ON THE G-FORCE (ONCE)' }), steps,
        h('div', { class: 'tempo-note', text: 'The G-Force has no MIDI clock input (manual p.55); it takes the tempo as presses of its TEMPO control (p.31).' })));
    close.addEventListener('click', () => dlg.close());
    // Click on the backdrop closes it.
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    return dlg;
  }

  /** Settings dialog: SysEx ID, bank selection and bank size, which must match the G-Force's I/O Setup → MIDI. */
  private buildSettingsDialog(): HTMLDialogElement {
    const ctl = (label: string, el: HTMLElement, note: string) =>
      h('div', { class: 'tempo-ctl' }, h('div', { class: 'silk', text: label }), el, h('div', { class: 'tempo-note', text: note }));
    const close = h('button', { class: 'dlg-close', 'aria-label': 'Close', title: 'Close (Esc)', text: '✕' });
    const dlg = h('dialog', { class: 'tempo-dialog settings-dialog', 'aria-label': 'Settings' },
      h('div', { class: 'dlg-head' },
        h('div', { class: 'midi-title', text: 'SETTINGS' }), h('div', { class: 'silk', text: 'AS IN I/O SETUP → MIDI ON THE G-FORCE' }), close),
      h('div', { class: 'dlg-ctls' },
        ctl('SYSEX ID', this.idSel, '0–126, for dumps'),
        ctl('BANK SEL', this.pcSel, 'What choosing a preset sends'),
        ctl('SIZE', this.sizeField.el, 'Bank size, 1–128'),
        ctl('RECALL', this.buildDirectCtl(), 'Editor option'),
        ctl('SEND GAP', this.buildSendGapCtl(), 'Between blocks of SEND BANK.\nSet a higher value if the unit\nreports MIDI TO MEM ERROR')),
      this.mapNote);
    close.addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    return dlg;
  }

  private buildDirectCtl(): HTMLElement {
    this.directBox = h('input', { type: 'checkbox' });
    this.directBox.checked = this.recallDirect;
    this.directBox.addEventListener('change', () => { this.recallDirect = this.directBox.checked; this.saveSettings(); this.render(); });
    return h('label', { class: 'clock-check', title: 'On the Recall page, VALUE (wheel or ↑/↓) recalls each preset at once. The unit itself waits for ENTER.' },
      this.directBox, h('span', { text: 'WITHOUT ENTER' }));
  }

  private buildSendGapCtl(): HTMLElement {
    this.sendGapSel = h('select', { 'aria-label': 'Send gap', title: 'Time between the blocks of SEND BANK. If the G-Force stops with MIDI TO MEM ERROR or waits for more data, choose a longer gap.' });
    for (const g of SEND_GAPS) this.sendGapSel.append(h('option', { value: String(g), text: `${g} ms${g === SEND_GAP_DEFAULT ? ' (default)' : g < 60 ? ' (may fail)' : ''}` }));
    this.sendGapSel.value = String(this.sendGap);
    this.sendGapSel.addEventListener('change', () => { this.sendGap = Number(this.sendGapSel.value); this.saveSettings(); });
    return this.sendGapSel;
  }

  openSettingsDialog(): void {
    if (!this.settingsDialog.open) this.settingsDialog.showModal();
  }

  openTempoDialog(): void {
    if (!this.tempoDialog.open) this.tempoDialog.showModal();
  }

  private buildClockCtl(): HTMLElement {
    this.clockBox = h('input', { type: 'checkbox' });
    this.clockBox.checked = this.followClock;
    this.clockBox.addEventListener('change', () => this.setFollowClock(this.clockBox.checked));
    this.clockSel = h('select', { 'aria-label': 'MIDI clock input', title: 'Input that receives MIDI clock (a DAW, drum machine, …)' });
    this.clockSel.append(h('option', { value: '', text: 'same as MIDI IN' }));
    this.clockSel.addEventListener('change', () => {
      this.midi.selectClockInput(this.clockSel.value || null);
      this.clock.reset();
      this.saveSettings();
    });
    return h('div', { class: 'tempo-ctl' },
      h('label', { class: 'silk clock-check', title: 'Measure the tempo of incoming MIDI clock and send it to the G-Force' }, this.clockBox, ' FOLLOW MIDI CLOCK'),
      this.clockSel,
      h('div', { class: 'tempo-note', text: 'Clock input' }));
  }

  setFollowClock(on: boolean): void {
    this.followClock = on;
    this.clockBox.checked = on;
    this.clock.reset();
    this.clockBpm = null;
    this.lastSentBpm = null;
    this.saveSettings();
    this.renderTempoInfo();
  }

  /**
   * A MIDI clock tick. While following, the measured tempo (rounded to whole
   * BPM, 20–300) is sent to the unit when it changes, at most once per send
   * (a send takes one beat), so presses never overlap.
   */
  private onClock(time: number): void {
    this.lastClockAt = performance.now();
    const b = this.clock.tick(time);
    if (!this.followClock || b === null) return;
    const shown = this.clockBpm === null || Math.abs(b - this.clockBpm) >= 0.1;
    this.clockBpm = b;
    if (shown) this.renderTempoInfo();
    const target = Math.max(BPM_MIN, Math.min(BPM_MAX, Math.round(b)));
    const busyFor = (60000 / this.bpm) * (TEMPO_TAPS - 0.5);
    if (target === this.lastSentBpm || performance.now() - this.lastTempoSendAt < busyFor) return;
    this.bpm = target;
    this.bpmField.set(this.bpm);
    this.saveSettings();
    this.startTempoBlink();
    this.sendTempo();
    if (this.mode === 'tempo') this.renderDisplay();
  }

  /** Notice when the clock stops. */
  private clockWatch(): void {
    if (!this.followClock || this.clockBpm === null) return;
    if (performance.now() - this.lastClockAt > 1000) {
      this.clockBpm = null;
      this.clock.reset();
      this.renderTempoInfo();
    }
  }

  private renderTempoInfo(): void {
    if (!this.tempoInfo) return;
    this.bpmField.setDisabled(this.followClock);
    this.bpmField.el.title = this.followClock ? 'Set by the incoming MIDI clock (FOLLOW MIDI CLOCK is on)' : '';
    const beat = `${Math.round(60000 / this.bpm)} ms per beat`;
    if (!this.followClock) this.tempoInfo.textContent = beat;
    else this.tempoInfo.textContent = this.clockBpm === null ? 'waiting for MIDI clock…' : `clock ${this.clockBpm.toFixed(1)} BPM`;
    this.tempoInfo.classList.toggle('waiting', this.followClock && this.clockBpm === null);
  }

  private buildLibrary(): HTMLElement {
    this.libList = h('div', { class: 'lib-list', role: 'listbox', 'aria-label': 'Presets' });
    for (let i = 0; i < ROM_NAMES.length; i++) {
      const row = h('div', { class: 'lib-row', role: 'option' });
      row.addEventListener('click', () => this.recallAt(this.view, i));
      row.addEventListener('dblclick', () => { if (this.view === USER) this.renamePreset(); });
      this.libRows.push(row);
      this.libList.append(row);
    }
    const tabs = h('div', { class: 'bank-tabs', role: 'tablist', 'aria-label': 'Bank' });
    for (let b = 0; b < CARD_BANKS + 2; b++) {
      const t = h('button', { class: 'bank-tab', role: 'tab', text: bankLabel(b) });
      t.addEventListener('click', () => this.showBank(b));
      this.bankTabs.push(t);
      tabs.append(t);
    }
    this.btns.gcard = h('button', {
      class: 'bank-tab gcard-toggle', 'aria-pressed': 'false',
      title: 'A TC G-Card is in the unit: show its 245 preset names in CARD 1–3 (from the G-Card manual)', text: 'G-CARD',
    });
    this.btns.gcard.addEventListener('click', () => this.setGCard(!gcard));
    tabs.append(this.btns.gcard);
    this.libTitle = h('div', { class: 'midi-title' });
    this.libHelp = h('div', { class: 'silk' });
    this.btns.clear = h('button', { class: 'rack-btn', title: 'Empty the selected User slot (Delete key)' });
    this.btns.clear.addEventListener('click', () => this.clearSlot());
    return h('section', { class: 'unit library' }, this.ear(), h('div', { class: 'face' },
      h('div', { class: 'lib-head' }, this.libTitle, tabs, this.btns.clear),
      this.libHelp,
      this.libList), this.ear());
  }

  /** Show (or stop showing) the G-Card's preset names in the card banks. */
  setGCard(on: boolean): void {
    gcard = on;
    if (!on && this.editFrom && this.editFrom.bank !== ROM && (!this.editDirty || confirm(`${this.editLabel()} has edits that are not stored. Discard them?`))) this.loadEdit();
    if (this.view >= bankTotal()) this.view = USER;
    if (this.unitSel && (this.unitSel.bank >= bankTotal() || this.unitSel.n >= bankCount(this.unitSel.bank))) this.unitSel = null;
    this.recallTarget = Math.min(this.recallTarget, bankCount(this.view) - 1);
    this.saveSettings();
    this.render();
  }

  private wireKeyboard(): void {
    // Store page: the system copy, cut and paste work on the name (⌘C / ⌘X / ⌘V, Ctrl on Windows).
    const storeClip = (e: ClipboardEvent, cut: boolean) => {
      if (this.mode !== 'store' || !e.clipboardData) return;
      const t = e.target as HTMLElement;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName)) return;
      e.clipboardData.setData('text/plain', this.storeName);
      e.preventDefault();
      if (cut) {
        this.storeField = 1;
        this.storeName = '';
        this.storeCursor = 0;
        this.render();
      }
    };
    document.addEventListener('copy', (e) => storeClip(e, false));
    document.addEventListener('cut', (e) => storeClip(e, true));
    document.addEventListener('paste', (e) => {
      if (this.mode !== 'store' || !e.clipboardData) return;
      const t = e.target as HTMLElement;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName)) return;
      e.preventDefault();
      this.pasteName(e.clipboardData.getData('text/plain'));
    });
    document.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (this.tempoDialog.open || this.settingsDialog.open) return;
      if (t.classList?.contains('knob-body')) return;
      if (this.mode === 'store' && this.storeKey(e)) return e.preventDefault();
      const k = e.key.toLowerCase();
      const list = this.mode === 'recall' || this.mode === 'store';
      const menu = this.isMenu;
      if (e.key === 'ArrowUp') (menu ? this.moveMenu(-1) : list ? this.turnValue(-1, false) : this.turnValue(1, false));
      else if (e.key === 'ArrowDown') (menu ? this.moveMenu(1) : list ? this.turnValue(1, false) : this.turnValue(-1, false));
      else if (e.key === 'ArrowRight') this.pressArrow(1);
      else if (e.key === 'ArrowLeft') this.pressArrow(-1);
      else if (e.key === 'Enter') this.pressEnter();
      else if (e.key === 'Escape') this.pressExit();
      else if (k === 'r') this.pressRecall();
      else if (k === 's') this.pressStore();
      else if (k === 'e') this.pressEffects();
      else if (k === 'u') this.pressUtility();
      else if (k === 'i') this.pressIo();
      else if (k === 't') this.pressTempo();
      else if (e.key === 'Delete') this.clearSlot();
      else return;
      e.preventDefault();
    });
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

  private presetName(i: number): string {
    const p = i === this.current ? this.edit : this.bank.preset(i);
    if (i === this.current && this.editFrom) return this.bank.used(i) ? this.bank.preset(i).name : '';
    return this.bank.used(i) || (i === this.current && this.editDirty) ? p.name : '';
  }

  private renderDisplay(): void {
    const lcd = this.lcd;
    const nm = (i: number) => this.presetName(i) || '- empty -';
    // The billboard shows the preset the unit has recalled; on the Recall page, VALUE only previews (ENTER recalls).
    let bb = String((this.unitSel?.n ?? this.current) + 1);
    let label = '';
    switch (this.mode) {
      case 'recall':
        {
          const b = this.view, t = this.recallTarget;
          const name = b === USER ? nm(t) : b === ROM ? ROM_NAMES[t] : cardName(b, t) || '- on the card -';
          presetPage(lcd, {
            title: 'Recall', leftLabel: 'SELECT:', left: selectGrid(this.blockLabels(b, t)),
            bank: bankLabel(b), cardLabel: b > USER ? bankLabel(b) : 'CARD 1', focus: this.recallField, number: t + 1, name,
          });
          label = `Recall, ${bankLabel(b)} ${t + 1}: ${name}`;
        }
        break;
      case 'store':
        bb = String(this.storeTarget + 1);
        storePage(lcd, {
          number: this.storeTarget + 1, empty: !this.bank.used(this.storeTarget), name: this.storeName,
          field: this.storeField, nameCursor: this.storeCursor, letter: this.storeLetter, caps: this.storeCaps,
        });
        label = `Store ${this.storeName} into User ${this.storeTarget + 1}${this.bank.used(this.storeTarget) ? `, replacing ${this.presetName(this.storeTarget)}` : ' (empty)'}`;
        break;
      case 'edit': {
        const e = this.edit;
        const storedPreset = (this.editFrom && this.factoryPreset(this.editFrom.bank, this.editFrom.n)) || this.bank.preset(this.current);
        const p = paramAt(this.cursor, e);
        const v = e.byte(this.cursor);
        const stored = storedPreset.byte(this.cursor);
        // A decoded parameter shows its value (16-bit ones from both bytes); other bytes in hex.
        const fmt = (q: ParamDef | undefined, pr: Preset, off: number) => (q ? q.format(pr.get(q)) : `${hex2(pr.byte(off))}H`);
        // Upper case as on the LCD, but with the unit's dB, Hz and kHz.
        const lcdCase = (t: string) => t.toUpperCase().replace(/\bDB\b/g, 'dB').replace(/\bKHZ\b/g, 'kHz').replace(/\bHZ\b/g, 'Hz').replace(/DB\/S\b/g, 'dB/S');
        let rows: ListRow[];
        let cursor: number;
        if (p) {
          // The block's Edit page, as on the unit: its parameters under their section headings.
          rows = [];
          let section: string | undefined;
          cursor = 0;
          for (const q of paramsFor(e, p.block)) {
            const sec = q.section ?? 'GENERAL';
            if (sec !== section && sec) rows.push({ label: sec, header: true });
            section = sec;
            if (q === p) cursor = rows.length;
            rows.push({ label: q.label.toUpperCase(), value: (e.linked(q) ? '■' : '') + lcdCase(fmt(q, e, q.offset)) });
          }
        } else {
          rows = [{ label: `${this.editLabel()} ${e.name}`.toUpperCase(), header: true }];
          for (let off = PARAMS_AT; off < RECORD_SIZE; off++) {
            const q = paramAt(off, e);
            rows.push({ label: q ? q.label.toUpperCase() : `BYTE ${off}`, value: (q && e.linked(q) ? '■' : '') + lcdCase(fmt(q, e, off)) });
          }
          cursor = 1 + this.cursor - PARAMS_AT;
        }
        // The Noise Gate is the unit's Input page: big "Input" title, the gate curve beside GATE, a LEVEL bar.
        const input = p?.block === 'gate';
        const q = (id: string) => e.get(PARAMS.find((x) => x.id === id)!);
        paramPage(lcd, {
          big: input,
          gate: input && p.id !== 'gateLevel' ? { threshold: q('gateThreshold'), damping: q('gateDamping'), hard: q('gateMode') === 1 } : undefined,
          title: input ? 'Input' : p ? this.blockTitle(p.block) : 'PRESET DATA - RAW',
          tab: 'PARAM',
          rows,
          cursor,
          barLabel: p ? p.label.toUpperCase() : `BYTE ${this.cursor}`,
          bar: p ? (e.get(p) - p.min) / (p.max - p.min) : v / 255,
          // Under the bar: the value as the unit shows it there (WARM, 2.5 S), or what it was before editing.
          barNote: input ? undefined : (p ? e.get(p) !== storedPreset.get(p) : v !== stored) ? `WAS ${lcdCase(fmt(p, storedPreset, this.cursor))}`
            : p ? lcdCase(fmt(p, e, this.cursor)) : `${v}`,
        });
        label = `Edit ${p ? p.label : `byte ${this.cursor}`}: ${fmt(p, e, this.cursor)}`;
        break;
      }
      case 'effects': {
        const e = this.edit;
        const cells: GridCell[][] = [];
        for (let c = 0; c < ROUTING_COLS; c++) {
          const col: GridCell[] = [];
          for (let r = 0; r < ROUTING_ROWS; r++) {
            const v = e.cell(c, r);
            const pending = this.fxTab === 'routing' && this.routeChoice !== null && this.routeCursor.c === c && this.routeCursor.r === r;
            const shown = pending ? this.routeChoice! : v;
            const cell: GridCell = shown === 0 ? { kind: 'empty' } : shown === PIPE ? { kind: 'pipe' } : { kind: 'block', text: routedBlock(shown)?.short ?? hex2(shown), bypassed: !pending && !!routedBlock(shown) && e.bypassed(shown) };
            col.push(pending ? { ...cell, pending } : cell);
          }
          cells.push(col);
        }
        const { c, r } = this.routeCursor;
        const side = this.fxTab === 'edit' ? this.fxSide : null;
        const onBlock = !side && (this.fxTab === 'routing' || routedBlock(e.cell(c, r)));
        routingPage(lcd, { tabs: ['MIX', 'EDIT', 'ROUTING', 'LAYOUT'], tab: this.fxTab === 'edit' ? 1 : 2, cells, cursor: onBlock ? { c, r } : null, side, gate: e.blockActive('gate') });
        label = `Effects ${this.fxTab === 'edit' ? 'Edit' : 'Routing'} of ${this.editLabel()} ${e.name}: ${this.cellText()}`;
        break;
      }
      case 'utility':
      case 'io':
      case 'tempo': {
        const items = this.menuItems();
        const cur = this.menuCursor();
        const io = this.mode === 'io', tempo = this.mode === 'tempo';
        const title = io ? 'I/O Setup' : tempo ? 'Tempo' : 'Utility';
        menuPage(lcd, {
          title, tabs: io ? IO_TABS : tempo ? [] : UTIL_TABS, tab: io ? this.ioTab : tempo ? 0 : this.utilTab,
          rows: items.map((r) => ({ label: r.label, header: r.header, value: r.value?.() })), cursor: cur,
        });
        if (tempo) bb = String(this.bpm);
        const it = items[cur];
        label = `${title}: ${it?.label ?? ''} ${it?.value?.() ?? ''}`;
        break;
      }
      case 'receive': {
        const c = this.collect;
        const f = c ? (c.msgs.length - 1) / Math.max(1, c.count) : 0;
        bb = c ? String(Math.min(99, Math.floor(f * 100))) : '-';
        infoPage(lcd, {
          title: 'MIDI Receive',
          lines: [c ? `BLOCK ${c.msgs.length - 1} OF ${c.count}` : 'WAITING FOR THE G-FORCE...', '', 'ON THE G-FORCE: UTILITY, USER BANK', 'TO MIDI, ENTER TWICE.  EXIT CANCELS'],
          progress: c ? f : undefined,
        });
        label = 'Receiving the User bank';
        break;
      }
      case 'send': {
        const f = this.sendProgress / Math.max(1, this.sendTotal);
        bb = String(Math.min(99, Math.floor(f * 100)));
        infoPage(lcd, {
          title: 'MIDI Send',
          lines: [`MESSAGE ${this.sendProgress} OF ${this.sendTotal}`, '', 'DO NOT TOUCH THE G-FORCE UNTIL', 'IT REPORTS THE RESULT.'],
          progress: f,
        });
        label = 'Sending the User bank';
        break;
      }
    }
    if (this.message && Date.now() < this.message.until) {
      messageBox(lcd, this.message.text);
      label += ` — ${this.message.text}`;
    } else this.message = null;
    lcd.flush(label);
    this.billboard.set(bb);
    this.indicators.edited.classList.toggle('on', this.editDirty);
  }

  private renderKeys(): void {
    const set = (id: string, s: 'off' | 'on' | 'flash') => this.keys[id]?.set(s);
    set('recall', this.mode === 'recall' ? 'on' : 'off');
    set('store', this.mode === 'store' ? 'flash' : 'off');
    set('effects', this.isEffects ? 'on' : 'off');
    set('utility', this.mode === 'utility' || this.busy ? 'on' : 'off');
    set('io', this.mode === 'io' ? 'on' : 'off');
    set('enter', this.mode === 'store' || (this.mode === 'utility' && !!this.menuItems()[this.utilCursor]?.enter) || (this.mode === 'recall' && (this.view !== USER || this.recallTarget !== this.current)) ? 'flash' : 'off');
    // Block key LEDs: lit while the block is heard (in the routing and not bypassed).
    for (const b of BLOCKS) set(b.id, this.hasEdit && this.edit.blockActive(b.id) ? 'on' : 'off');
  }

  private renderLibrary(): void {
    const b = this.view, count = bankCount(b);
    this.bankTabs.forEach((t, k) => {
      t.hidden = k >= bankTotal();
      t.classList.toggle('sel', k === b);
      t.setAttribute('aria-selected', String(k === b));
    });
    this.btns.gcard.classList.toggle('sel', gcard);
    this.btns.gcard.setAttribute('aria-pressed', String(gcard));
    this.libTitle.textContent = `${bankLabel(b)} BANK`;
    this.libHelp.textContent = b === USER
      ? 'User 1–100 · click to recall on the unit and edit · double-click to rename · ✎ = edited, not stored · * = not sent to the G-Force'
      : b === ROM
        ? 'Factory presets 1–225 · click to recall on the unit and load into the editor · STORE copies it into a User slot, as on the unit'
        : gcard
          ? `G-Card bank ${b - 1}, presets 1–${count} · click to recall on the unit and load into the editor · STORE copies it into a User slot, as on the unit`
          : `Card bank ${b - 1}, presets 1–${count} · click to recall on the unit · the editor can't read card contents · G-CARD shows the TC G-Card's names`;
    this.btns.clear.hidden = b !== USER;
    this.btns.clear.textContent = `CLEAR USER ${this.current + 1}`;
    this.btns.clear.disabled = this.busy || !!this.editFrom || (!this.bank.used(this.current) && !this.editDirty);
    const rows = b === ROM ? 45 : 25;
    this.libList.style.gridTemplateRows = `repeat(${rows}, auto)`;
    this.libList.style.gridTemplateColumns = `repeat(${Math.ceil(count / rows)}, 1fr)`;
    this.libList.classList.toggle('readonly', b !== USER);
    const sel = b === USER ? this.current : this.unitSel?.bank === b ? this.unitSel.n : -1;
    // The preset the Recall page previews (or Store targets), which ENTER acts on.
    const cue = this.mode === 'recall' ? this.recallTarget : this.mode === 'store' && b === USER ? this.storeTarget : -1;
    this.libRows.forEach((row, i) => {
      row.hidden = i >= count;
      if (i >= count) return;
      let name = '', flags = '';
      if (b === USER) {
        name = this.presetName(i);
        flags = `${i === this.current && this.userDirty ? '✎' : ''}${this.slotUnsent(i) ? '*' : ''}`;
      } else if (b === ROM) name = ROM_NAMES[i];
      else name = cardName(b, i);
      row.replaceChildren(
        h('span', { class: 'n', text: pad3(i + 1) }),
        h('span', { class: 'name', text: name || (b === USER ? '—' : '') }),
        h('span', { class: 'flags', text: flags }));
      row.classList.toggle('sel', i === sel);
      row.classList.toggle('cue', i === cue && i !== sel);
      row.classList.toggle('blank', b === USER && !name);
      row.setAttribute('aria-selected', String(i === sel));
    });
    if (cue >= 0 && cue !== this.lastCue) this.libRows[cue]?.scrollIntoView({ block: 'nearest' });
    this.lastCue = cue;
  }

  /** Last list row cued, so the list scrolls only when the cue moves. */
  private lastCue = -1;

  private renderMidi(): void {
    if (!this.statusEl) return;
    const c = this.midi.connected, out = this.midi.hasOutput, inp = !!this.midi.inputId;
    this.btns.connect.textContent = c ? 'RESCAN' : 'CONNECT';
    this.inSel.disabled = !c;
    this.outSel.disabled = !c;
    this.btns.receive.disabled = !inp || this.mode === 'send';
    this.btns.receive.textContent = this.mode === 'receive' ? 'CANCEL' : 'RECEIVE BANK';
    this.btns.send.disabled = !out || this.busy;
    this.btns.load.disabled = this.busy;
    this.btns.tempo.disabled = !out;
    this.renderTempoInfo();
    this.mapNote.hidden = this.pcMode !== 'fine' && this.pcMode !== 'coarse';
    if (!this.statusEl.textContent) {
      this.statusEl.textContent = GfMidi.supported
        ? 'Press CONNECT and pick the G-Force ports, then RECEIVE BANK and start User Bank to MIDI on the unit.'
        : 'Web MIDI is unavailable in this browser — use Chrome, Firefox, Edge or Opera. You can still load and save .syx files.';
    }
    if (this.hasData && this.statusEl.textContent.startsWith('Press CONNECT')) {
      this.statusEl.textContent = 'Bank restored from this browser. It may differ from the G-Force: use RECEIVE BANK to refresh it.';
    }
  }
}
