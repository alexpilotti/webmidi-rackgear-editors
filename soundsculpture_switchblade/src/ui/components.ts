// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// Front-panel building blocks: the 2 × 16 character LCD, the panel switches
// and LEDs.

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<string, string>> = {},
  ...children: (Node | string | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

// ---------------------------------------------------------------------------
// Character LCD: rows × cols cells, one optional underscore cursor (the unit's
// cursor is an underscore under the selected item, manual p.4).

export class CharLcd {
  readonly el: HTMLElement;
  private cells: HTMLElement[][] = [];
  onCellClick: (row: number, col: number) => void = () => {};

  constructor(readonly rows = 2, readonly cols = 16) {
    const glass = h('div', { class: 'lcd-glass' });
    for (let r = 0; r < rows; r++) {
      const line = h('div', { class: 'lcd-row' });
      const cells: HTMLElement[] = [];
      for (let c = 0; c < cols; c++) {
        const cell = h('span', { class: 'lcd-cell' });
        cell.addEventListener('click', () => this.onCellClick(r, c));
        cells.push(cell);
        line.append(cell);
      }
      this.cells.push(cells);
      glass.append(line);
    }
    this.el = h('div', { class: 'lcd', role: 'img' }, glass);
  }

  /** Lines are padded or cut to the width; `cursor` underlines cells [row, from, to). */
  set(lines: string[], cursor: [number, number, number] | null = null): void {
    const text: string[] = [];
    for (let r = 0; r < this.rows; r++) {
      const t = (lines[r] ?? '').padEnd(this.cols).slice(0, this.cols);
      text.push(t);
      for (let c = 0; c < this.cols; c++) {
        const cell = this.cells[r][c];
        cell.textContent = t[c] === ' ' ? ' ' : t[c];
        cell.classList.toggle('cursor', !!cursor && cursor[0] === r && c >= cursor[1] && c < cursor[2]);
      }
    }
    this.el.setAttribute('aria-label', text.map((t) => t.trim()).join(' / '));
  }
}

// ---------------------------------------------------------------------------
// Panel switch: a square push button with its legend above.

export class PanelKey {
  readonly el: HTMLElement;
  readonly button: HTMLButtonElement;

  constructor(o: { legend: string; title: string; className?: string; onClick: () => void }) {
    this.button = h('button', { class: `pkey${o.className ? ` ${o.className}` : ''}`, title: o.title, 'aria-label': o.legend });
    this.button.addEventListener('click', o.onClick);
    this.el = h('div', { class: 'pkey-wrap' }, h('div', { class: 'silk pkey-legend', text: o.legend }), this.button);
  }

  /** Brief pressed look, for keyboard shortcuts. */
  flash(): void {
    this.button.classList.add('down');
    setTimeout(() => this.button.classList.remove('down'), 120);
  }
}

export function led(color: 'green' | 'red' | 'amber'): HTMLElement {
  return h('span', { class: `led ${color}` });
}
