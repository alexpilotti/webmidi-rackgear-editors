// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// Front-panel building blocks: the INPUT jack, the (static) Output Level knob, membrane keys with LEDs
// and the 4-character red LED readout.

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
// Output Level knob: an analogue pot on the unit, not under MIDI control, so it is
// drawn flat and does not move: dark knob, blue cap with a white line, a ring of dots.

export function staticKnob(label: string): HTMLElement {
  const dots = h('div', { class: 'pot-dots' });
  for (let i = 0; i < 11; i++) {
    const a = -135 + i * 27;
    dots.append(h('span', { class: 'pot-dot', style: `transform: rotate(${a}deg) translateY(-28px)` }));
  }
  return h('div', { class: 'pot', role: 'img', 'aria-label': `${label} (set on the unit)`, title: `${label}: set on the unit itself` },
    dots, h('div', { class: 'pot-body' }, h('div', { class: 'pot-cap' }, h('div', { class: 'pot-mark' }))));
}

// ---------------------------------------------------------------------------
// INPUT jack, flat colours only, proportions from a close-up photo of the unit: a thick
// black bezel, a washer showing as a thin rim, a hex nut (flat top and bottom, corners
// almost at the washer's edge), a bright collar and the dark hole.

export function inputJack(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '-32 -32 64 64');
  svg.setAttribute('class', 'jack');
  svg.setAttribute('aria-hidden', 'true');
  const add = (tag: string, attrs: Record<string, string | number>) => {
    const e = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    svg.append(e);
  };
  const hex = [0, 60, 120, 180, 240, 300]
    .map((a) => `${(25.3 * Math.cos((a * Math.PI) / 180)).toFixed(2)},${(25.3 * Math.sin((a * Math.PI) / 180)).toFixed(2)}`)
    .join(' ');
  add('circle', { r: 31.5, class: 'jack-bezel' });
  add('circle', { r: 27.7, class: 'jack-bezel-in' });
  add('circle', { r: 26.7, class: 'jack-washer' });
  add('polygon', { points: hex, class: 'jack-nut' });
  add('circle', { r: 15.6, class: 'jack-collar' });
  add('circle', { r: 10.8, class: 'jack-hole' });
  add('circle', { r: 8, class: 'jack-deep' });
  return svg;
}

// ---------------------------------------------------------------------------
// Light-blue membrane key with a small LED (the MP-1 uses a Lexan membrane panel).

export class MembraneKey {
  readonly el: HTMLElement;
  readonly button: HTMLButtonElement;
  private led: HTMLElement;

  constructor(opts: { top?: string; bottom?: string; glyph?: string; className?: string; title: string; onClick: (e: MouseEvent) => void }) {
    this.led = h('span', { class: 'key-led' });
    this.button = h('button', { class: `mkey ${opts.className ?? ''}`, 'aria-label': opts.title, title: opts.title },
      opts.glyph ? h('span', { class: 'mkey-glyph', text: opts.glyph }) : this.led);
    this.button.addEventListener('click', opts.onClick);
    this.el = h('div', { class: 'mkey-wrap' },
      h('div', { class: 'mkey-top', text: opts.top ?? '' }), this.button, h('div', { class: 'mkey-bottom', text: opts.bottom ?? '' }));
  }

  set(state: 'off' | 'on' | 'flash'): void {
    this.led.classList.toggle('on', state === 'on');
    this.led.classList.toggle('flash', state === 'flash');
    this.button.setAttribute('aria-pressed', String(state !== 'off'));
  }
}

// ---------------------------------------------------------------------------
// 7-segment LED digits with decimal points.

const SEGMENTS: Record<string, string> = {
  '0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd',
  '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg', '-': 'g', ' ': '', _: 'd',
  A: 'abcefg', C: 'adef', E: 'adefg', F: 'aefg', H: 'bcefg', I: 'ef', L: 'def', P: 'abefg',
  S: 'afgcd', U: 'bcdef', b: 'cdefg', c: 'deg', d: 'bcdeg', h: 'cefg', n: 'ceg', o: 'cdeg',
  r: 'eg', t: 'defg', u: 'cde', y: 'bcdfg',
  B: 'cdefg', a: 'abcdeg', e: 'abdefg', g: 'abcdfg', i: 'c', l: 'ef', G: 'acdef', J: 'bcde', N: 'abcef', O: 'abcdef',
  R: 'eg', T: 'defg', Y: 'bcdfg', '=': 'dg', "'": 'f',
};

const SEG_PATHS: Record<string, string> = {
  a: 'M6,2 L26,2 L22,6 L10,6 Z',
  b: 'M27,3 L27,23 L23,21 L23,7 Z',
  c: 'M27,27 L27,47 L23,43 L23,29 Z',
  d: 'M6,48 L26,48 L22,44 L10,44 Z',
  e: 'M5,27 L5,47 L9,43 L9,29 Z',
  f: 'M5,3 L5,23 L9,21 L9,7 Z',
  g: 'M7,25 L10,22.5 L22,22.5 L25,25 L22,27.5 L10,27.5 Z',
};

export class SevenSeg {
  readonly el: HTMLElement;
  private digits: { segs: SVGElement[]; dp: SVGElement }[] = [];

  constructor(count: number) {
    this.el = h('div', { class: 'led7' });
    const ns = 'http://www.w3.org/2000/svg';
    for (let d = 0; d < count; d++) {
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 36 50');
      const segs: SVGElement[] = [];
      for (const k of 'abcdefg') {
        const p = document.createElementNS(ns, 'path');
        p.setAttribute('d', SEG_PATHS[k]);
        p.setAttribute('transform', 'skewX(-6) translate(3 0)');
        p.dataset.seg = k;
        svg.append(p);
        segs.push(p);
      }
      const dp = document.createElementNS(ns, 'circle');
      dp.setAttribute('cx', '31.5');
      dp.setAttribute('cy', '46.5');
      dp.setAttribute('r', '2.4');
      svg.append(dp);
      this.digits.push({ segs, dp });
      this.el.append(svg);
    }
  }

  /** Text of `count` characters; a '.' lights the decimal point of the preceding digit. */
  set(text: string): void {
    const chars: { c: string; dp: boolean }[] = [];
    for (const ch of text) {
      if (ch === '.' && chars.length) chars[chars.length - 1].dp = true;
      else chars.push({ c: ch, dp: false });
    }
    while (chars.length < this.digits.length) chars.unshift({ c: ' ', dp: false });
    const vis = chars.slice(-this.digits.length);
    this.digits.forEach(({ segs, dp }, i) => {
      const on = SEGMENTS[vis[i].c] ?? SEGMENTS[vis[i].c.toUpperCase()] ?? '';
      for (const s of segs) s.classList.toggle('on', on.includes(s.dataset.seg!));
      dp.classList.toggle('on', vis[i].dp);
    });
    const label = text.trim();
    // New digits while blinking: restart the cycle lit, so the value is readable while dialling.
    if (this.blinkTimer && label !== this.el.getAttribute('aria-label')) this.restartBlink();
    this.el.setAttribute('aria-label', label);
  }

  /**
   * Blink the whole display in phase from a single timer. (Per-segment CSS
   * animations start whenever a segment lights up, so newly lit segments
   * blinked out of step with the others.)
   */
  setBlink(on: boolean): void {
    if (on === !!this.blinkTimer) return;
    if (on) this.restartBlink();
    else {
      clearInterval(this.blinkTimer);
      this.blinkTimer = 0;
      this.el.classList.remove('dark');
    }
  }

  private blinkTimer = 0;

  private restartBlink(): void {
    clearInterval(this.blinkTimer);
    this.el.classList.remove('dark');
    this.blinkTimer = window.setInterval(() => this.el.classList.toggle('dark'), 350);
  }
}
