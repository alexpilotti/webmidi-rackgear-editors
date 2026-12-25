// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// The matrix's DEVICES view, after BladeEdit's: the devices wired to the
// Switchblade sit on a panel, each a box with its inputs (Switchblade
// outputs) on the left and its outputs (Switchblade inputs) on the right.
// Wire a device output to a device input to patch them; the gain is written
// on the cable. Drag a box to move it. The strip under the panel sets the
// selected cable's gains and controller.
//
// It holds no preset data: the App gives it the patches and the placed
// devices on every render and makes every change through the handlers, so
// the grid, the LCD and this view always agree.

import { cableCurve, NAME_H, PANEL_W, panelHeight, placeLabels, portPos, type Placed, type Pt } from '../devices.ts';
import { h } from './components.ts';

const SVG = 'http://www.w3.org/2000/svg';
const s = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};
const svgTitle = (text: string) => {
  const t = s('title');
  t.textContent = text;
  return t;
};

export interface PanelCable {
  slot: number;
  input: number;
  output: number;
  start: number;
  end: number;
  up: boolean;
}

export interface PanelState {
  ins: number;
  outs: number;
  devices: Placed[];
  /** One per crosspoint (the first slot holding it). */
  cables: PanelCable[];
  /** The crosspoint the LCD's patch menu is on, connected or not; null outside that menu. */
  sel: { input: number; output: number } | null;
  /** "IN 2 ECHO L" */
  jackLabel(out: boolean, j: number): string;
  /** Gain code → text ("−6dB", "OFF"). */
  gain(code: number): string;
  allJacks: boolean;
  busy: boolean;
}

export interface PanelHandlers {
  /** Select a crosspoint: the LCD's patch menu, cursor on field 2 (start), 3 (end) or 4 (controller). */
  select(input: number, output: number, field: number): void;
  connect(input: number, output: number): void;
  set(input: number, output: number, start: number, end: number, up: boolean, field: number): void;
  remove(input: number, output: number): void;
  /** A device (or loose jack) dropped at a new place. */
  moved(id: string, x: number, y: number): void;
  /** Open the device editor on a device; for a loose jack, on a new device that owns it. */
  edit(d: Placed): void;
  devices(): void;
  allJacks(on: boolean): void;
}

/** A port: a Switchblade input (a device output, `src`) or a Switchblade output (a device input). */
type Port = { src: boolean; j: number };

export class DevicePanel {
  readonly el: HTMLElement;
  private svg: SVGSVGElement;
  private cablesG = s('g');
  private devG = s('g');
  private labelsG = s('g');
  private temp = s('path', { class: 'dv-temp' });
  private st: PanelState | null = null;
  private on: PanelHandlers;
  private armed: Port | null = null;
  private drag: { port: Port; x: number; y: number; moved: boolean } | null = null;
  private move: { d: Placed; dx: number; dy: number; x0: number; y0: number; moved: boolean } | null = null;
  private hover: Port | null = null;
  private allBtn: HTMLButtonElement;
  private strip: ReturnType<DevicePanel['buildStrip']>;

  constructor(on: PanelHandlers) {
    this.on = on;
    this.svg = s('svg', { class: 'dv-svg', width: PANEL_W });
    this.svg.append(this.cablesG, this.temp, this.devG, this.labelsG);
    const devBtn = h('button', { class: 'rack-btn lib-btn', text: 'DEVICES…', title: 'Make devices from the Switchblade\'s jacks, name the jacks, set FINAL OUT and MIDI channels' });
    devBtn.addEventListener('click', () => this.on.devices());
    this.allBtn = h('button', { class: 'rack-btn lib-btn dv-all', text: 'ALL JACKS', title: 'Show every jack no device owns, not only the ones this preset uses' }) as HTMLButtonElement;
    this.allBtn.addEventListener('click', () => this.on.allJacks(!this.st?.allJacks));
    const bar = h('div', { class: 'dv-bar' },
      h('span', { class: 'dv-help', text: 'Wire a device output (right) to a device input (left) to patch them: drag, or click one port and then the other. Click a cable to set its gain. Drag a device to move it; double-click it to edit it.' }),
      this.allBtn, devBtn);
    this.strip = this.buildStrip();
    this.el = h('div', { class: 'dv' }, bar, h('div', { class: 'dv-field' }, this.svg), this.strip.hint, this.strip.body);
    this.wirePointer();
  }

  /** Light the cables on the ▼ or ▲ controller (hover on the legend). */
  highlight(cls: 'hl-up' | 'hl-dn' | null): void {
    this.el.classList.remove('hl-up', 'hl-dn');
    if (cls) this.el.classList.add(cls);
  }

  render(st: PanelState): void {
    this.st = st;
    this.el.classList.toggle('busy', st.busy);
    this.allBtn.classList.toggle('on', st.allJacks);
    this.allBtn.setAttribute('aria-pressed', String(st.allJacks));
    this.draw();
    this.renderStrip(st);
  }

  /** Where each Switchblade jack is drawn: inputs at device outputs, outputs at device inputs. */
  private ports(): { src: Map<number, Pt>; dst: Map<number, Pt> } {
    const src = new Map<number, Pt>(), dst = new Map<number, Pt>();
    for (const d of this.st!.devices) {
      d.toUnit.forEach((j, k) => src.set(j, portPos(d, true, k)));
      d.fromUnit.forEach((j, k) => dst.set(j, portPos(d, false, k)));
    }
    return { src, dst };
  }

  private draw(): void {
    const st = this.st!;
    const H = panelHeight(Math.max(st.ins, st.outs));
    this.svg.setAttribute('height', String(H));
    this.svg.setAttribute('viewBox', `0 0 ${PANEL_W} ${H}`);
    const { src, dst } = this.ports();
    const isSel = (c: PanelCable) => !!st.sel && st.sel.input === c.input && st.sel.output === c.output;

    // Cables (all of them are drawn: a jack a preset uses is always on the panel).
    const cables = st.cables.filter((c) => src.has(c.input) && dst.has(c.output));
    const curves = cables.map((c) => cableCurve(src.get(c.input)!, dst.get(c.output)!));
    const texts = cables.map((c) => (c.start === c.end ? st.gain(c.start) : `${st.gain(c.start)}→${st.gain(c.end)} ${c.up ? '▲' : '▼'}`));
    const lw = (t: string) => 10 + 6.6 * t.length;
    const spots = placeLabels(curves, texts.map((t) => ({ w: lw(t), h: 16 })));
    this.cablesG.replaceChildren();
    this.labelsG.replaceChildren();
    cables.forEach((c, k) => {
      const [p0, p1, p2, p3] = curves[k];
      const d = `M${p0.x} ${p0.y}C${p1.x} ${p1.y} ${p2.x} ${p2.y} ${p3.x} ${p3.y}`;
      const range = c.start !== c.end;
      const cls = `dv-cable in-${c.input} out-${c.output}${range ? (c.up ? ' up' : ' dn') : ''}${isSel(c) ? ' sel' : ''}${c.start === 0 ? ' from-off' : ''}`;
      const title = `${st.jackLabel(false, c.input)} → ${st.jackLabel(true, c.output)}: ${st.gain(c.start)}${range ? ` → ${st.gain(c.end)}, ${c.up ? '▲' : '▼'} controller` : ''} (slot ${c.slot + 1}). Click to edit.`;
      const g = s('g', { class: cls });
      g.append(svgTitle(title), s('path', { class: 'hit', d }), s('path', { class: 'cord', d }));
      g.addEventListener('click', () => this.on.select(c.input, c.output, 2));
      this.cablesG.append(g);
      const p = spots[k], w = lw(texts[k]);
      const lab = s('g', { class: `dv-label in-${c.input} out-${c.output}${isSel(c) ? ' sel' : ''}${range ? (c.up ? ' up' : ' dn') : ''}`, transform: `translate(${p.x - w / 2} ${p.y - 8})` });
      const txt = s('text', { x: w / 2, y: 12, 'text-anchor': 'middle' });
      txt.textContent = texts[k];
      lab.append(s('rect', { width: w, height: 16, rx: 3 }), txt, svgTitle(title));
      lab.addEventListener('click', () => this.on.select(c.input, c.output, 2));
      this.labelsG.append(lab);
    });
    if (st.sel && !st.cables.some(isSel) && src.has(st.sel.input) && dst.has(st.sel.output)) {
      const [p0, p1, p2, p3] = cableCurve(src.get(st.sel.input)!, dst.get(st.sel.output)!);
      this.cablesG.append(s('path', { class: 'dv-ghost', d: `M${p0.x} ${p0.y}C${p1.x} ${p1.y} ${p2.x} ${p2.y} ${p3.x} ${p3.y}` }));
    }

    // Devices.
    this.devG.replaceChildren();
    for (const d of st.devices) {
      const g = s('g', { class: `dv-dev${d.loose ? ' loose' : ''}`, transform: `translate(${d.x} ${d.y})` });
      g.dataset.id = d.id;
      const name = s('text', { class: 'dv-name', x: 2, y: -4 });
      name.textContent = d.name.trim() || '(no name)';
      const jacks = [...d.fromUnit.map((j) => `OUT ${j + 1}`), ...d.toUnit.map((j) => `IN ${j + 1}`)].join(', ');
      g.append(
        svgTitle(d.loose
          ? `${d.name.trim()}: ${jacks}, owned by no device. Drag to move; double-click to make it a device.`
          : `${d.name.trim()}: ${jacks || 'no jacks'}. Drag to move; double-click to edit.`),
        name,
        s('rect', { class: 'dv-box', width: d.w, height: d.h, rx: 3 }),
        s('rect', { class: 'dv-shine', x: 1, y: 1, width: d.w - 2, height: Math.min(8, d.h / 3), rx: 2 }));
      const port = (src: boolean, j: number, k: number) => {
        const p = portPos(d, src, k);
        const pg = s('g', { class: `dv-port${src ? ' src' : ' dst'}`, transform: `translate(${p.x - d.x} ${p.y - d.y})` });
        pg.dataset.src = src ? '1' : '0';
        pg.dataset.j = String(j);
        const tag = s('text', { class: 'dv-tag', x: src ? -9 : 9, y: 3.5, 'text-anchor': src ? 'end' : 'start' });
        tag.textContent = `${src ? 'IN' : 'OUT'} ${j + 1}`;
        pg.append(svgTitle(`${st.jackLabel(!src, j)}: ${src ? 'device output → Switchblade input' : 'Switchblade output → device input'}. Drag to a port of the other kind to patch.`),
          tag, s('circle', { class: 'ring', r: 5.5 }));
        const armed = this.armed && this.armed.src === src && this.armed.j === j;
        const sel = st.sel && (src ? st.sel.input === j : st.sel.output === j);
        pg.classList.toggle('armed', !!armed);
        pg.classList.toggle('sel', !!sel);
        pg.addEventListener('pointerenter', () => this.setHover({ src, j }));
        pg.addEventListener('pointerleave', () => this.setHover(null));
        g.append(pg);
      };
      d.fromUnit.forEach((j, k) => port(false, j, k));
      d.toUnit.forEach((j, k) => port(true, j, k));
      this.devG.append(g);
    }
    this.applyHover();
  }

  private setHover(p: Port | null): void {
    this.hover = p;
    this.applyHover();
  }
  private applyHover(): void {
    const p = this.hover;
    this.el.classList.toggle('hl-port', !!p);
    const cls = p ? `${p.src ? 'in' : 'out'}-${p.j}` : '';
    for (const g of this.el.querySelectorAll<SVGGElement>('.dv-cable, .dv-label')) g.classList.toggle('hl', !!p && g.classList.contains(cls));
  }

  // -------------------------------------------------------------- pointer

  /** Pointer position in the panel's own units (the rack is scaled with CSS zoom). */
  private point(e: MouseEvent): Pt {
    const r = this.svg.getBoundingClientRect();
    const H = Number(this.svg.getAttribute('height'));
    return { x: (e.clientX - r.left) * (PANEL_W / r.width), y: (e.clientY - r.top) * (H / r.height) };
  }

  /** The port nearest a point, of the given kind, within reach. */
  private portAt(p: Pt, src: boolean): Port | null {
    const { src: a, dst: b } = this.ports();
    let best: Port | null = null, dist = 16;
    for (const [j, q] of src ? a : b) {
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < dist) { dist = d; best = { src, j }; }
    }
    return best;
  }

  private tempTo(from: Port, p: Pt): void {
    const { src, dst } = this.ports();
    const a = (from.src ? src : dst).get(from.j);
    if (!a) return;
    const [p0, p1, p2, p3] = from.src ? cableCurve(a, p) : cableCurve(p, a);
    this.temp.setAttribute('d', `M${p0.x} ${p0.y}C${p1.x} ${p1.y} ${p2.x} ${p2.y} ${p3.x} ${p3.y}`);
  }
  private clearTemp(): void {
    this.temp.setAttribute('d', '');
  }

  private patch(a: Port, b: Port): void {
    this.armed = null;
    this.clearTemp();
    this.on.connect(a.src ? a.j : b.j, a.src ? b.j : a.j);
  }

  private wirePointer(): void {
    this.svg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.st?.busy) return;
      const t = e.target as Element;
      const portEl = t.closest<SVGGElement>('.dv-port');
      const p = this.point(e);
      if (portEl) {
        e.preventDefault();
        this.drag = { port: { src: portEl.dataset.src === '1', j: Number(portEl.dataset.j) }, x: p.x, y: p.y, moved: false };
        this.svg.setPointerCapture(e.pointerId);
        return;
      }
      const devEl = t.closest<SVGGElement>('.dv-dev');
      const d = devEl && this.st!.devices.find((x) => x.id === devEl.dataset.id);
      if (d) {
        e.preventDefault();
        this.move = { d, dx: p.x - d.x, dy: p.y - d.y, x0: p.x, y0: p.y, moved: false };
        this.svg.setPointerCapture(e.pointerId);
      }
    });
    this.svg.addEventListener('pointermove', (e) => {
      const p = this.point(e);
      if (this.move) {
        const m = this.move;
        if (!m.moved && Math.hypot(p.x - m.x0, p.y - m.y0) < 4) return;
        m.moved = true;
        const H = Number(this.svg.getAttribute('height'));
        m.d.x = Math.round(Math.max(4, Math.min(PANEL_W - m.d.w - 4, p.x - m.dx)));
        m.d.y = Math.round(Math.max(NAME_H + 2, Math.min(H - m.d.h - 4, p.y - m.dy)));
        this.draw();
      } else if (this.drag) {
        if (Math.hypot(p.x - this.drag.x, p.y - this.drag.y) > 5) this.drag.moved = true;
        if (this.drag.moved) this.tempTo(this.drag.port, p);
      } else if (this.armed) this.tempTo(this.armed, p);
    });
    this.svg.addEventListener('pointerup', (e) => {
      if (this.move) {
        const m = this.move;
        this.move = null;
        if (m.moved) this.on.moved(m.d.id, m.d.x, m.d.y);
        return;
      }
      const d = this.drag;
      if (!d) return;
      this.drag = null;
      if (d.moved) {
        this.clearTemp();
        const to = this.portAt(this.point(e), !d.port.src);
        if (to) this.patch(d.port, to);
        else if (this.armed) this.draw();
        return;
      }
      // A click: arm the port, or patch the armed one to it.
      const a = this.armed;
      if (a && a.src !== d.port.src) return this.patch(a, d.port);
      this.armed = a && a.src === d.port.src && a.j === d.port.j ? null : d.port;
      if (!this.armed) this.clearTemp();
      this.draw();
    });
    this.svg.addEventListener('pointercancel', () => {
      this.drag = null;
      this.move = null;
      this.clearTemp();
    });
    // Double-click a device to edit it. Found by position: pointer capture sends the click to the panel.
    this.svg.addEventListener('dblclick', (e) => {
      const p = this.point(e);
      if (this.portAt(p, true) || this.portAt(p, false)) return;
      const d = [...this.st!.devices].reverse().find((x) => p.x >= x.x && p.x <= x.x + x.w && p.y >= x.y - NAME_H && p.y <= x.y + x.h);
      if (d) this.on.edit(d);
    });
    // A click on the empty panel drops an armed port. (Pointer capture sends the click to the panel itself.)
    this.svg.addEventListener('click', (e) => {
      if (!this.armed) return;
      const p = this.point(e);
      if (this.portAt(p, true) || this.portAt(p, false)) return;
      this.armed = null;
      this.clearTemp();
      this.draw();
    });
  }

  // -------------------------------------------------------------- the strip

  private buildStrip() {
    const fader = (label: string, title: string) => {
      const input = h('input', { type: 'range', min: '0', max: '15', step: '1', class: 'dv-fader', title, 'aria-label': label }) as HTMLInputElement;
      const value = h('span', { class: 'dv-val' });
      return { input, value, el: h('label', { class: 'dv-ctl' }, h('span', { class: 'silk', text: label }), input, value) };
    };
    const st = fader('START', 'Start gain: the fixed gain, or the gain with the controller all the way up');
    const en = fader('END', 'End gain: the gain with the controller all the way down. Set it apart from the start to sweep this patch with a controller');
    const btn = (text: string, title: string) => h('button', { class: 'rack-btn dv-btn', text, title }) as HTMLButtonElement;
    const dn = btn('▼', 'Sweep this patch with the ▼ controller (a fixed gain becomes a range)');
    const up = btn('▲', 'Sweep this patch with the ▲ controller (a fixed gain becomes a range)');
    const remove = btn('REMOVE', 'Remove this cable: both gains OFF');
    const title = h('div', { class: 'dv-title' });
    const body = h('div', { class: 'dv-strip' }, title, st.el, en.el,
      h('div', { class: 'dv-ctl' }, h('span', { class: 'silk', text: 'CONTROLLER' }), dn, up), remove);
    const hint = h('div', { class: 'dv-hint', text: 'No cable selected.' });
    const cur = () => {
      const sel = this.st?.sel;
      if (!sel) return null;
      const c = this.st!.cables.find((x) => x.input === sel.input && x.output === sel.output);
      return { i: sel.input, o: sel.output, start: c?.start ?? 0, end: c?.end ?? 0, up: c?.up ?? false };
    };
    st.input.addEventListener('input', () => {
      const c = cur();
      if (!c) return;
      const v = Number(st.input.value);
      // The end gain tracks the start gain until it is set apart, as on the unit (manual p.14).
      this.on.set(c.i, c.o, v, c.start === c.end ? v : c.end, c.up, 2);
    });
    en.input.addEventListener('input', () => {
      const c = cur();
      if (c) this.on.set(c.i, c.o, c.start, Number(en.input.value), c.up, 3);
    });
    const ctl = (want: boolean) => {
      const c = cur();
      if (!c) return;
      // A fixed gain becomes a range down to OFF (or up to 0 dB from OFF), as the grid's ▼ ▲ do.
      if (c.start === c.end) this.on.set(c.i, c.o, c.start, c.start === 0 ? 15 : 0, want, 4);
      else this.on.set(c.i, c.o, c.start, c.end, want, 4);
    };
    dn.addEventListener('click', () => ctl(false));
    up.addEventListener('click', () => ctl(true));
    remove.addEventListener('click', () => {
      const c = cur();
      if (c) this.on.remove(c.i, c.o);
    });
    return { title, start: st.input, end: en.input, startV: st.value, endV: en.value, dn, up, remove, body, hint };
  }

  private renderStrip(st: PanelState): void {
    const x = this.strip, sel = st.sel;
    x.body.hidden = !sel;
    x.hint.hidden = !!sel;
    if (!sel) return;
    const c = st.cables.find((k) => k.input === sel.input && k.output === sel.output);
    x.title.textContent = `${st.jackLabel(false, sel.input)} → ${st.jackLabel(true, sel.output)}${c ? ` · slot ${c.slot + 1}` : ' · not connected'}`;
    const start = c?.start ?? 0, end = c?.end ?? 0, range = !!c && start !== end;
    if (x.start.value !== String(start)) x.start.value = String(start);
    if (x.end.value !== String(end)) x.end.value = String(end);
    x.startV.textContent = st.gain(start);
    x.endV.textContent = range ? st.gain(end) : '= START';
    x.dn.classList.toggle('on', range && !c!.up);
    x.up.classList.toggle('on', range && c!.up);
    x.dn.setAttribute('aria-pressed', String(range && !c!.up));
    x.up.setAttribute('aria-pressed', String(range && c!.up));
    x.remove.disabled = !c;
  }
}
