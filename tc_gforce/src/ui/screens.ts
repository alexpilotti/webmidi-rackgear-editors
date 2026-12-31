// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// LCD screens, laid out like the G-Force's own (Recall: SELECT / BANK /
// PRESET boxes and the name; parameter pages: title box, PARAM tab, list with
// a cursor and a bar graph for the selected value).

import { GraphicLcd } from './components.ts';
import { NAME_LEN } from '../model.ts';

export const LCD_W = 240;
export const LCD_H = 100;

/** Big title in the top-left corner and the dotted rule under it. */
function title(lcd: GraphicLcd, text: string): void {
  lcd.text(2, 2, text, { scale: 2 });
  lcd.dotted(0, LCD_W - 1, 19);
}

/** The SELECT / BANK / PRESET layout of the Recall page. */
export function presetPage(lcd: GraphicLcd, o: {
  title: string;
  leftLabel: string;
  left: (lcd: GraphicLcd, x: number, y: number, w: number, h: number) => void;
  bank: string;
  /** Label of the third BANK row (the card bank shown). */
  cardLabel: string;
  /** Field under the cursor: 0 = left box (SELECT), 1 = BANK, 2 = PRESET. Its label is inverted. */
  focus: number;
  number: number;
  name: string;
}): void {
  lcd.clear();
  title(lcd, o.title);
  const label = (x: number, w: number, t: string, f: number) => (o.focus === f ? lcd.inverse(x, 22, w, t) : lcd.text(x + 2, 23, t));
  label(0, 92, o.leftLabel, 0);
  label(96, 41, 'BANK:', 1);
  label(140, 99, 'PRESET:', 2);

  // Left box (SELECT grid on Recall).
  o.left(lcd, 2, 33, 92, 46);

  // BANK column: the editor only holds the User bank.
  lcd.frame(98, 33, 39, 46);
  ['ROM', 'USER', o.cardLabel].forEach((b, i) => {
    const y = 34 + i * 15;
    if (b === o.bank) lcd.inverse(99, y + 2, 37, b);
    else lcd.text(101, y + 3, b);
  });

  // PRESET box with the big number.
  lcd.frame(140, 33, 99, 46);
  lcd.frame(141, 34, 97, 44);
  lcd.text(232, 42, String(o.number), { scale: 4, right: true });

  lcd.text(2, 84, o.name, { scale: 2 });
}

/**
 * SELECT grid of the Recall page, as on the unit: 3 × 3 cells, ALL (selected,
 * inverted) then the eight blocks at fixed places in block-code order
 * (CPR FIL / PAN PIT DLY / DRV CHO REV). `cells` holds the 8 block labels,
 * '' for a block the preset doesn't use.
 */
export function selectGrid(cells: string[]) {
  return (lcd: GraphicLcd, x: number, y: number, w: number, h: number): void => {
    lcd.frame(x, y, w, h);
    const cw = Math.floor(w / 3), ch = Math.floor(h / 3);
    for (let i = 1; i < 3; i++) {
      lcd.fill(x + i * cw, y, 1, h);
      lcd.fill(x, y + i * ch, w, 1);
    }
    ['ALL', ...cells].forEach((t, i) => {
      if (!t) return;
      const cx = x + (i % 3) * cw, cy = y + Math.floor(i / 3) * ch;
      if (i === 0) lcd.fill(cx + 1, cy + 1, cw - 1, ch - 1);
      lcd.text(cx + 1 + Math.round((cw - 1 - GraphicLcd.measure(t)) / 2), cy + Math.round((ch - 7) / 2), t, { on: i !== 0 });
    });
  };
}

/**
 * The Store page's letterbox, in VALUE order: CAP, space, A–Z, 1–9, 0, - and +,
 * then INS, DEL and DONE, as on the unit (photo).
 */
export const LETTERBOX = ['CAP', ' ', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890-+', 'INS', 'DEL', 'DONE'];

/**
 * The Store page, as on the unit (photo): "Store" with the STORE / DELETE tabs,
 * "USER nn" with ◂EMPTY▸ for an empty slot, the name in the big font, and the
 * letterbox. ▶ marks the field PARAMETER is on (0 = number, 1 = name); on the
 * name an underline marks the character ENTER writes. The letterbox cell VALUE
 * is on is inverted; CAP off shows the letters in lower case.
 */
export function storePage(lcd: GraphicLcd, o: {
  number: number; empty: boolean; name: string; field: number; nameCursor: number; letter: number; caps: boolean;
}): void {
  lcd.clear();
  tabbedTitle(lcd, 'Store', ['STORE', 'DELETE'], 0);
  lcd.text(0, o.field === 0 ? 25 : 41, '▶');
  const w = lcd.text(8, 21, `USER ${String(o.number).padStart(3, ' ')}`, { scale: 2 });
  if (o.empty) lcd.text(8 + w + 6, 25, '◂EMPTY▸');
  // All 20 characters fit, as on the unit (photo of ROM 17, Stereo Harmony C-maj): its big font
  // is set tighter than USER's, so the name is drawn one dot closer per character (11-dot pitch).
  const pitch = 11;
  [...o.name.slice(0, NAME_LEN)].forEach((c, i) => lcd.text(8 + i * pitch, 37, c, { scale: 2 }));
  if (o.field === 1) lcd.fill(8 + o.nameCursor * pitch, 51, 10, 1);

  // Letterbox: CAP column, then 15 cells × 3 rows; INS, DEL and DONE take two cells each.
  const x0 = 12, y0 = 54, cw = 15, ch = 15;
  const sel = LETTERBOX[o.letter];
  lcd.frame(0, y0, x0 + 1, ch * 3 + 1);
  if (sel === 'CAP') lcd.fill(2, y0 + 2, x0 - 3, ch * 3 - 3);
  ['C', 'A', 'P'].forEach((t, i) => lcd.text(4, y0 + 2 + i * 10, t, { on: sel !== 'CAP' }));
  if (o.caps) lcd.fill(3, y0 + 34, 7, 3, sel !== 'CAP');
  const rows: string[][] = [
    [' ', ...'ABCDEFGHIJKLMN'],
    [...'OPQRSTUVWXYZ123'],
    [...'4567890-+', 'INS', 'DEL', 'DONE'],
  ];
  rows.forEach((row, r) => {
    let x = x0;
    row.forEach((t) => {
      const span = t.length > 1 ? 2 : 1;
      const y = y0 + r * ch, cwSpan = cw * span;
      const shown = t.length === 1 && !o.caps ? t.toLowerCase() : t;
      lcd.frame(x, y, cwSpan + 1, ch + 1);
      const tx = x + Math.round((cwSpan + 1 - GraphicLcd.measure(shown)) / 2);
      if (t === sel) {
        lcd.fill(x + 2, y + 2, cwSpan - 3, ch - 3);
        lcd.text(tx, y + 4, shown, { on: false });
      } else lcd.text(tx, y + 4, shown);
      x += cwSpan;
    });
  });
}

export interface ListRow {
  label: string;
  value?: string;
  header?: boolean;
}

/** Parameter page: title box, tab, scrolling list with ▶ cursor, bar graph on the right. */
export function paramPage(lcd: GraphicLcd, o: {
  title: string;
  tab: string;
  rows: ListRow[];
  cursor: number;
  barLabel: string;
  bar: number | null;
  barNote?: string;
  /** The unit's Input page style: a big title, no frame and no tab (photos of the In section). */
  big?: boolean;
  /** In place of the bar: the Noise Gate's in/out curve, as the unit's Input page draws it. */
  gate?: GateCurve;
}): void {
  lcd.clear();
  if (o.big) {
    lcd.text(2, 2, o.title, { scale: 2 });
    lcd.dotted(0, LCD_W - 1, 18);
  } else {
    lcd.frame(0, 0, 168, 14);
    lcd.frame(1, 1, 166, 12);
    lcd.text(4, 4, o.title.slice(0, 27));
    lcd.fill(172, 0, 68, 14);
    lcd.text(206, 4, o.tab, { on: false, right: false, scale: 1 });
    lcd.dotted(0, LCD_W - 1, 17);
  }

  // The unit's Input page (big title) shows six rows, a little apart; other Edit pages seven.
  const visible = o.big ? 6 : 7, rowH = o.big ? 12 : 11, rowTop = o.big ? 23 : 21;
  const top = Math.max(0, Math.min(o.rows.length - visible, o.cursor - 3));
  // Scrollbar
  lcd.frame(0, 20, 5, 79);
  const thumb = Math.max(6, Math.round((77 * visible) / Math.max(visible, o.rows.length)));
  const pos = o.rows.length > visible ? Math.round(((77 - thumb) * top) / (o.rows.length - visible)) : 0;
  lcd.fill(1, 21 + pos, 3, thumb);

  for (let r = 0; r < visible; r++) {
    const row = o.rows[top + r];
    if (!row) break;
    const y = rowTop + r * rowH;
    if (row.header) {
      lcd.inverse(14, y - 1, 140, row.label.slice(0, 22));
      continue;
    }
    if (top + r === o.cursor) lcd.text(8, y, '▶');
    // The value takes what it needs (up to 11 characters, e.g. -1200 CENT, plus ■ when a modifier moves it).
    const value = (row.value ?? '').slice(0, row.value?.startsWith('■') ? 12 : 11);
    const room = Math.floor((154 - 15 - GraphicLcd.measure(value) - 6) / 6);
    lcd.text(15, y, row.label.slice(0, Math.max(6, room)));
    if (value) lcd.text(154, y, value, { right: true });
  }

  if (o.gate) return gateCurve(lcd, o.gate);
  // Bar graph for the selected value.
  const words = o.barLabel.split(' ');
  const lines: string[] = [];
  for (const w of words) {
    const last = lines[lines.length - 1];
    if (last !== undefined && (last + ' ' + w).length <= 13) lines[lines.length - 1] = `${last} ${w}`;
    else lines.push(w);
  }
  lines.slice(0, 2).forEach((l, i) => lcd.text(LCD_W - 2, 21 + i * 9, l, { right: true }));
  const bx = 196, by = 40, bw = 16, bh = 46; // leaves a line under the bar for the value
  for (let t = 0; t < 5; t++) lcd.fill(bx - 6, by + Math.round((t * (bh - 1)) / 4), 3, 1);
  lcd.frame(bx, by, bw, bh);
  if (o.bar !== null) {
    const f = Math.max(0, Math.min(1, o.bar));
    const hgt = Math.round(f * (bh - 4));
    lcd.fill(bx + 2, by + bh - 2 - hgt, bw - 4, hgt);
  }
  if (o.barNote) lcd.text(LCD_W - 2, 91, o.barNote.slice(0, 12), { right: true });
}

export interface GateCurve {
  /** Threshold in dB (−60 … 0). */
  threshold: number;
  /** Max Damping in dB. */
  damping: number;
  hard: boolean;
}

/**
 * The Noise Gate's in/out curve, as on the unit's Input page. Read off nine photos of the unit
 * (SOFT and HARD; THRESHOLD 0, -30, -60 dB; MAX DAMPING 0, 31, 90 dB): dotted In and OUT axes
 * from -80 to 0 dB, a 1:1 line down to the threshold, below it a steep drop (about 3 dB of
 * damping per dB SOFT, 7 HARD) until Max Damping is reached, then a 1:1 line again.
 */
function gateCurve(lcd: GraphicLcd, g: GateCurve): void {
  // Nearly square, as on the unit: 0 dB out is the title's dotted rule.
  const x0 = 161, x1 = 237, y0 = 18, y1 = 88, range = 80;
  const Y = (db: number) => y1 - Math.round(((Math.max(-range, db) + range) / range) * (y1 - y0));
  for (let y = y0 + 9; y <= y1; y += 2) lcd.fill(x0, y, 1, 1);
  for (let x = x0; x <= x1; x += 2) lcd.fill(x, y1, 1, 1);
  lcd.fill(x0, y0 + 3, 3, 3);
  lcd.text(x0 + 5, y0 + 2, 'OUT');
  lcd.fill(x1 - 2, y1 - 3, 3, 3);
  lcd.text(x1 - 4, y1 - 11, 'IN', { right: true });
  const k = g.hard ? 7 : 3;
  const out = (inDb: number) => inDb - Math.min(g.damping, Math.max(0, k * (g.threshold - inDb)));
  let prev: number | null = null;
  for (let x = x0 + 1; x <= x1; x++) {
    const inDb = ((x - x0) / (x1 - x0)) * range - range;
    const y = Y(out(inDb));
    if (y < y1) {
      const a = prev === null || prev >= y1 ? y : Math.min(prev, y), b = prev === null || prev >= y1 ? y : Math.max(prev, y);
      lcd.fill(x, a, 1, Math.min(b, y1 - 1) - a + 1);
    }
    prev = y;
  }
}

/** Big title, a few lines of text, and an optional progress bar. */
export function infoPage(lcd: GraphicLcd, o: { title: string; lines: string[]; progress?: number; select?: number }): void {
  lcd.clear();
  title(lcd, o.title);
  o.lines.slice(0, 6).forEach((l, i) => {
    const y = 24 + i * 11;
    if (o.select === i) {
      lcd.text(2, y, '▶');
      lcd.inverse(10, y - 1, 228, l.slice(0, 37));
    } else lcd.text(10, y, l.slice(0, 38));
  });
  if (o.progress !== undefined) {
    lcd.frame(2, 86, 236, 11);
    lcd.fill(4, 88, Math.round(232 * Math.max(0, Math.min(1, o.progress))), 7);
  }
}

/** A message box over the current page. */
export function messageBox(lcd: GraphicLcd, text: string): void {
  const words = text.split(' ');
  const lines: string[] = [];
  for (const w of words) {
    const last = lines[lines.length - 1];
    if (last !== undefined && (last + ' ' + w).length <= 34) lines[lines.length - 1] = `${last} ${w}`;
    else lines.push(w);
  }
  const shown = lines.slice(0, 3);
  const h = 10 + shown.length * 10;
  const y = Math.round((LCD_H - h) / 2);
  lcd.fill(12, y, 216, h);
  lcd.frame(14, y + 2, 212, h - 4, false);
  shown.forEach((l, i) => lcd.text(Math.round(120 - GraphicLcd.measure(l) / 2), y + 6 + i * 10, l, { on: false }));
}

/** Big title, page tabs top right (the current one inverted) and a dotted rule. */
function tabbedTitle(lcd: GraphicLcd, text: string, tabs: string[], tab: number): void {
  lcd.text(2, 2, text, { scale: 2 });
  let x = LCD_W;
  for (let i = tabs.length - 1; i >= 0; i--) {
    // Each tab is a box with a shadow on its right and bottom edges, like the blocks (photo of
    // the unit's Effects display); the current one is filled, its name cut out.
    const w = GraphicLcd.measure(tabs[i]) + 6;
    x -= w + 1;
    if (i === tab) lcd.fill(x, 1, w, 12);
    else lcd.frame(x, 1, w, 12);
    lcd.fill(x + w, 2, 1, 12);
    lcd.fill(x + 1, 13, w, 1);
    lcd.text(x + 3, 4, tabs[i], { on: i !== tab });
    x -= 2;
  }
  lcd.dotted(0, LCD_W - 1, 18);
}

/**
 * A routing grid cell: a block's short name, the pipeline icon, or empty.
 * `pending`: dialled with VALUE on the Routing tab, not set until ENTER (drawn with a dotted frame). */
export type GridCell = ({ kind: 'block'; text: string; bypassed?: boolean } | { kind: 'pipe' } | { kind: 'empty' }) & { pending?: boolean };

/**
 * The Effects display, as on the unit: "Eff." with the MIX / EDIT / ROUTING /
 * LAYOUT tabs, an In bar on the left and an OUT bar on the right, and the
 * 8 × 4 routing grid between them. Blocks are double-framed boxes (bypassed ones open at the
 * bottom, as on the unit); wires run
 * from In to the first column, through a vertical bus into each parallel
 * block, and from the last column's blocks to OUT. Pipeline cells are wires;
 * empty cells are blank (on the ROUTING tab, four corner brackets), and an empty
 * column between blocks is drawn as a gap. The cell under the cursor is inverted.
 */
export function routingPage(lcd: GraphicLcd, o: {
  tabs: string[]; tab: number;
  /** cells[column][row] */
  cells: GridCell[][];
  cursor: { c: number; r: number } | null;
  /** The Noise Gate is on (not bypassed): the In bar shows its G wedge, as on the unit. */
  gate?: boolean;
  /** The cursor on the In or OUT bar (EDIT tab), drawn inverted. */
  side?: 'in' | 'out' | null;
}): void {
  lcd.clear();
  tabbedTitle(lcd, 'Eff.', o.tabs, o.tab);
  // In and OUT bars, full height, with vertical labels.
  const barTop = 21, barH = LCD_H - barTop - 1;
  // Each bar has a shadow on its right and bottom edges, like the blocks (photo of the unit's
  // In bar); the OUT bar sits one dot in from the edge so its shadow fits.
  const outX = LCD_W - 11;
  for (const x of [0, outX]) {
    lcd.frame(x, barTop, 10, barH);
    lcd.fill(x + 10, barTop + 1, 1, barH);
    lcd.fill(x + 1, barTop + barH, 10, 1);
  }
  // The selected bar is filled, its letters cut out (photo of the unit with In selected; OUT assumed alike).
  if (o.side === 'in') lcd.fill(1, barTop + 1, 8, barH - 2);
  if (o.side === 'out') lcd.fill(outX + 1, barTop + 1, 8, barH - 2);
  ['I', 'N'].forEach((ch, i) => lcd.text(3, barTop + 3 + i * 8, ch, { on: o.side !== 'in' }));
  ['O', 'U', 'T'].forEach((ch, i) => lcd.text(outX + 3, barTop + 3 + i * 8, ch, { on: o.side !== 'out' }));
  // The G wedge at the foot of the In bar while the Noise Gate is on (photos of the unit): a
  // solid block under a slope, with a G cut out of it. (The OUT bar's speaker wedge shows the
  // global Speaker Filters, which are not in the dump, so it is not drawn.)
  if (o.gate) {
    // With the In bar selected the whole bar is filled and only the G is cut out (photo).
    // The slope is a staircase one dot per row, growing from the left (photo of the unit).
    const w = 8, solid = 10, yb = barTop + barH - 2, top = yb - solid + 1;
    if (o.side !== 'in') {
      lcd.fill(1, top, w, solid);
      for (let i = 1; i < w; i++) lcd.fill(1, top - (w - i), i, 1);
    }
    lcd.text(3, top + 2, 'G', { on: false });
  }

  const pitch = 27, x0 = 12, bw = 20, bh = 13, rowH = 19, y0 = 22;
  const bx = (c: number) => x0 + c * pitch + 5; // block left edge
  const bus = (c: number) => bx(c) - 3;
  const ym = (r: number) => y0 + r * rowH + 6;
  const hline = (xa: number, xb: number, y: number) => { if (xb > xa) lcd.fill(xa, y, xb - xa, 1); };

  const used = o.cells.map((col) => col.map((cell, r) => (cell.kind === 'empty' ? -1 : r)).filter((r) => r >= 0));
  const cols = used.map((rows, c) => (rows.length ? c : -1)).filter((c) => c >= 0);

  // Wires. An empty column before the last used one breaks the chain, and the unit shows it
  // (photo of CPR, empty, REV): the blocks before it end in a short stub, the ones after it
  // start with one, and nothing crosses it. That preset is silent on the unit.
  // The wires stop two dots short of the In and OUT bars, as on the unit (photo).
  const stub = 3, barGap = 2;
  let src: { x: number; rows: number[] } | null = { x: 11 + barGap, rows: [0] };
  for (let c = 0; c <= Math.max(-1, ...cols); c++) {
    const rows = used[c];
    if (!rows.length) {
      if (src) for (const r of src.rows) hline(src.x, src.x + stub, ym(r));
      src = null;
      continue;
    }
    const all = [...rows, ...(src?.rows ?? [])];
    if (src) for (const r of src.rows) hline(src.x, bus(c) + 1, ym(r));
    if (src || rows.length > 1) lcd.fill(bus(c), ym(Math.min(...all)), 1, ym(Math.max(...all)) - ym(Math.min(...all)) + 1);
    for (const r of rows) hline(src || rows.length > 1 ? bus(c) : bx(c) - stub, bx(c), ym(r));
    src = { x: bx(c) + bw + 1, rows };
  }
  if (src) for (const r of src.rows) hline(src.x, outX - barGap, ym(r));

  // Cells.
  const slots = o.tabs[o.tab] === 'ROUTING';
  o.cells.forEach((col, c) => col.forEach((cell, r) => {
    const x = bx(c), y = y0 + r * rowH;
    const sel = o.cursor?.c === c && o.cursor?.r === r;
    if (cell.kind === 'block' && cell.bypassed) {
      // A bypassed block, as on the unit (photo of a bypassed REV; the manual: "with no bottom
      // line"): the wire rises into a line over the name and drops back down, with no bottom
      // line, no shadow and nothing below the wire.
      lcd.fill(x, y, bw + 1, bh + 1, false);
      lcd.fill(x, y, bw + 1, 1);
      lcd.fill(x, y, 1, ym(r) - y + 1);
      lcd.fill(x + bw, y, 1, ym(r) - y + 1);
      if (sel) lcd.fill(x + 1, y + 1, bw - 1, bh - 2);
      lcd.text(x + Math.round((bw - GraphicLcd.measure(cell.text)) / 2), y + 3, cell.text, { on: !sel });
    } else if (cell.kind === 'block') {
      lcd.fill(x, y, bw + 1, bh + 1, false);
      lcd.frame(x, y, bw, bh);
      lcd.fill(x + bw, y + 1, 1, bh); // shadow edge, as on the unit
      lcd.fill(x + 1, y + bh, bw, 1);
      if (sel) lcd.fill(x + 1, y + 1, bw - 2, bh - 2);
      lcd.text(x + Math.round((bw - GraphicLcd.measure(cell.text)) / 2), y + 3, cell.text, { on: !sel });
    } else if (cell.kind === 'pipe') {
      hline(x - 1, x + bw + 1, ym(r));
      if (sel) lcd.frame(x, y, bw, bh);
    } else if (sel) {
      lcd.frame(x, y, bw, bh);
    } else if (slots && !cell.pending) {
      // On the ROUTING tab the unit marks every empty cell with four corner brackets.
      const a = 3, xr = x + bw - 1, yb = y + bh - 1;
      lcd.fill(x, y, a, 1); lcd.fill(x, y, 1, a);
      lcd.fill(xr - a + 1, y, a, 1); lcd.fill(xr, y, 1, a);
      lcd.fill(x, yb, a, 1); lcd.fill(x, yb - a + 1, 1, a);
      lcd.fill(xr - a + 1, yb, a, 1); lcd.fill(xr, yb - a + 1, 1, a);
    }
    if (cell.pending) {
      // Dotted frame two dots outside the cell: the choice waits for ENTER.
      lcd.fill(x, y, bw + 1, bh + 1, false);
      if (cell.kind === 'block') {
        lcd.frame(x, y, bw, bh);
        lcd.text(x + Math.round((bw - GraphicLcd.measure(cell.text)) / 2), y + 3, cell.text);
      } else if (cell.kind === 'pipe') hline(x - 1, x + bw + 1, ym(r));
      for (let i = 0; i < bw + 4; i += 2) { lcd.fill(x - 2 + i, y - 2, 1, 1); lcd.fill(x - 2 + i, y + bh + 1, 1, 1); }
      for (let j = 0; j < bh + 4; j += 2) { lcd.fill(x - 2, y - 2 + j, 1, 1); lcd.fill(x + bw + 2, y - 2 + j, 1, 1); }
    }
  }));
}

export interface MenuRow {
  label: string;
  value?: string;
  header?: boolean;
}

/**
 * List page with a big title and page tabs, as on the unit's I/O Setup and
 * Utility displays: tabs top right (the current one inverted), a dotted
 * rule, a scrolling list with ▶ cursor, inverted section headers and values
 * on the right.
 */
export function menuPage(lcd: GraphicLcd, o: { title: string; tabs: string[]; tab: number; rows: MenuRow[]; cursor: number }): void {
  lcd.clear();
  tabbedTitle(lcd, o.title, o.tabs, o.tab);

  const visible = 7;
  const top = Math.max(0, Math.min(o.rows.length - visible, o.cursor - 3));
  lcd.frame(0, 21, 5, 78);
  const thumb = Math.max(6, Math.round((76 * visible) / Math.max(visible, o.rows.length)));
  const pos = o.rows.length > visible ? Math.round(((76 - thumb) * top) / (o.rows.length - visible)) : 0;
  lcd.fill(1, 22 + pos, 3, thumb);
  for (let r = 0; r < visible; r++) {
    const row = o.rows[top + r];
    if (!row) break;
    const y = 22 + r * 11;
    if (row.header) {
      lcd.inverse(14, y - 1, 225, row.label.slice(0, 37));
      continue;
    }
    if (top + r === o.cursor) lcd.text(8, y, '▶');
    const value = row.value ?? '';
    const room = Math.floor((LCD_W - 2 - 15 - GraphicLcd.measure(value) - 6) / 6);
    lcd.text(15, y, row.label.slice(0, Math.max(4, room)));
    if (value) lcd.text(LCD_W - 2, y, value.slice(0, 16), { right: true });
  }
}
