// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// The device editor, after BladeEdit's "Hardware Assignments": step through
// the devices, name them, and tick the Switchblade jacks each one owns (the
// inputs it feeds, the outputs that feed it), and pick its box colour. The
// jack names and FINAL OUT (REMADJ) are the unit's setup and are edited here
// too; they go to the unit with WRITE. Devices are editor only: BACKUP… and
// RESTORE… keep them in a file.

import { DEFAULT_DEVICE_COLOR, DEVICE_COLORS, DEVICE_NAME_LEN, type DeviceSet } from '../devices.ts';
import { IO_NAME_LEN, type Setup } from '../model.ts';
import { h } from './components.ts';

export interface DeviceHost {
  ins: number;
  outs: number;
  set: DeviceSet;
  setup: Setup;
  /** True when a jack's name is not written to the unit yet. */
  unsent(out: boolean, j: number): boolean;
  /** Devices changed: save them and redraw. */
  devicesChanged(): void;
  /** The setup changed (names, FINAL OUT): redraw. */
  setupChanged(): void;
  /** Save the devices to a file the user names. */
  backup(): void;
  /** Replace the devices with a backup file's; resolves true when they were replaced. */
  restore(file: File): Promise<boolean>;
}

/** Open the editor on device `id` (or the first one). */
export function openDeviceDialog(root: HTMLElement, host: DeviceHost, id: string | null): void {
  const set = host.set, setup = host.setup;
  let cur = Math.max(0, set.devices.findIndex((d) => d.id === id));
  const dlg = h('dialog', { class: 'dv-dialog', 'aria-labelledby': 'dv-dialog-title' });
  const body = h('div', { class: 'dv-dlg-body' });

  const draw = () => {
    const d = set.devices[cur];
    const btn = (text: string, title: string, fn: () => void, disabled = false) => {
      const b = h('button', { class: 'rack-btn dv-dlg-btn', text, title }) as HTMLButtonElement;
      b.disabled = disabled;
      b.addEventListener('click', fn);
      return b;
    };
    const top = h('div', { class: 'dv-dlg-top' },
      btn('NEW DEVICE', 'Add a device', () => {
        cur = set.devices.length;
        set.add(`DEVICE ${cur + 1}`);
        host.devicesChanged();
        draw();
        body.querySelector<HTMLInputElement>('.dv-dlg-name')?.select();
      }),
      btn('DELETE DEVICE', 'Delete this device: its jacks show on their own again. No patch changes.', () => {
        if (!confirm(`Delete the device "${d.name.trim() || 'unnamed'}"? It goes from every preset's panel; its jacks show on their own again. No patch changes.`)) return;
        set.remove(d.id);
        cur = Math.max(0, Math.min(cur, set.devices.length - 1));
        host.devicesChanged();
        draw();
      }, !d),
      h('div', { class: 'dv-dlg-nav' },
        btn('◀', 'Previous device', () => { cur = (cur - 1 + set.devices.length) % set.devices.length; draw(); }, set.devices.length < 2),
        h('span', { class: 'silk', text: set.devices.length ? `${cur + 1} OF ${set.devices.length} DEVICES` : 'NO DEVICES' }),
        btn('▶', 'Next device', () => { cur = (cur + 1) % set.devices.length; draw(); }, set.devices.length < 2)));
    if (!d) {
      body.replaceChildren(top, h('p', { class: 'dv-dlg-note', text: 'No devices yet. NEW DEVICE makes one; then tick the corresponding Switchblade inputs and outputs.' }));
      return;
    }

    const name = h('input', { class: 'dv-dlg-name', maxlength: String(DEVICE_NAME_LEN), spellcheck: 'false', 'aria-label': 'Device name' }) as HTMLInputElement;
    name.value = d.name;
    name.addEventListener('input', () => { d.name = name.value.slice(0, DEVICE_NAME_LEN); host.devicesChanged(); });

    const jackName = (out: boolean, j: number) => {
      const i = h('input', { class: 'dv-dlg-jack', maxlength: String(IO_NAME_LEN), spellcheck: 'false', 'aria-label': `Name of ${out ? 'OUT' : 'IN'} ${j + 1}`, placeholder: `${out ? 'OUT' : 'IN'} ${j + 1}`, title: 'The unit\'s name for this jack (setup, sent with WRITE)' }) as HTMLInputElement;
      i.value = (out ? setup.outName(j) : setup.inName(j)).trimEnd();
      i.addEventListener('input', () => {
        i.value = i.value.replace(/[^\x20-\x7e]/g, '');
        if (out) setup.setOutName(j, i.value);
        else setup.setInName(j, i.value);
        unsentMark.textContent = host.unsent(out, j) ? '*' : '';
        host.setupChanged();
      });
      const unsentMark = h('em', { class: 'unsent', text: host.unsent(out, j) ? '*' : '', title: 'Name not written to the unit' });
      return h('span', { class: 'dv-dlg-jackcell' }, i, unsentMark);
    };
    const owner = (other: { name: string } | undefined) =>
      h('span', { class: 'dv-dlg-owner', text: other && other !== undefined ? `on ${other.name.trim() || '(no name)'}` : '' });
    const tick = (checked: boolean, label: string, title: string, fn: (on: boolean) => void) => {
      const c = h('input', { type: 'checkbox', 'aria-label': label, title }) as HTMLInputElement;
      c.checked = checked;
      c.addEventListener('change', () => fn(c.checked));
      return c;
    };

    const inRows = Array.from({ length: host.ins }, (_, j) => {
      const o = set.ownerOfIn(j);
      return h('div', { class: 'dv-dlg-row' },
        tick(o === d, `${d.name} feeds IN ${j + 1}`, `This device feeds Switchblade input ${j + 1} (a device output)`, (on) => { set.setToUnit(d, j, on); host.devicesChanged(); draw(); }),
        jackName(false, j), owner(o !== d ? o : undefined));
    });
    const outRows = Array.from({ length: host.outs }, (_, j) => {
      const o = set.ownerOfOut(j);
      return h('div', { class: 'dv-dlg-row' },
        tick(o === d, `OUT ${j + 1} feeds ${d.name}`, `Switchblade output ${j + 1} feeds this device (a device input)`, (on) => { set.setFromUnit(d, j, on); host.devicesChanged(); draw(); }),
        jackName(true, j),
        owner(o !== d ? o : undefined),
        h('span', { class: 'dv-dlg-finalcell' },
          tick(setup.remoteAdjust(j), `OUT ${j + 1} final out`, 'FINAL OUT: a final output (to an amplifier), adjusted by REMOTE ADJUST (REMADJ, setup, sent with WRITE)', (on) => { setup.setRemoteAdjust(j, on); host.setupChanged(); })));
    });

    // Box colour: the palette, plus any colour from the system picker.
    const current = d.color ?? DEFAULT_DEVICE_COLOR;
    const pick = (c: string) => { set.setColor(d, c); host.devicesChanged(); draw(); };
    const swatches = DEVICE_COLORS.map(({ name: n, color }) => {
      const b = h('button', { class: `dv-dlg-swatch${color === current ? ' on' : ''}`, title: `${n}${color === DEFAULT_DEVICE_COLOR ? ' (default)' : ''}`, 'aria-label': `Colour ${n}`, 'aria-pressed': String(color === current) });
      b.style.background = color;
      b.addEventListener('click', () => pick(color));
      return b;
    });
    const custom = DEVICE_COLORS.every((c) => c.color !== current);
    const picker = h('input', { type: 'color', class: `dv-dlg-picker${custom ? ' on' : ''}`, 'aria-label': 'Custom colour', title: 'Custom colour' }) as HTMLInputElement;
    picker.value = current;
    picker.addEventListener('input', () => { set.setColor(d, picker.value); host.devicesChanged(); });
    picker.addEventListener('change', () => draw());

    body.replaceChildren(top,
      h('div', { class: 'dv-dlg-fields' },
        h('label', { class: 'dv-dlg-field' }, h('span', { class: 'silk', text: 'DEVICE NAME' }), name),
        h('div', { class: 'dv-dlg-field', role: 'group', 'aria-label': 'Box colour' },
          h('span', { class: 'silk', text: 'COLOUR' }), ...swatches,
          h('span', { class: 'silk dv-dlg-custom', text: 'CUSTOM' }), picker)),
      h('div', { class: 'dv-dlg-cols' },
        h('div', { class: 'dv-dlg-col' },
          h('div', { class: 'dv-dlg-head', title: 'Switchblade inputs: tick the ones this device feeds (its outputs)' }, h('span', { class: 'silk', text: 'INPUTS' })),
          ...inRows),
        h('div', { class: 'dv-dlg-col' },
          h('div', { class: 'dv-dlg-head', title: 'Switchblade outputs: tick the ones that feed this device (its inputs). FINAL OUT marks the ones going to an amplifier.' }, h('span', { class: 'silk', text: 'OUTPUTS' }), h('span', { class: 'silk dv-dlg-final', text: 'FINAL OUT' })),
          ...outRows)),
      h('p', { class: 'dv-dlg-note', text: 'Devices and where they sit are kept in this browser only (the unit cannot store them): BACKUP… saves them to a file. Jack names and FINAL OUT are the unit\'s setup: they go to the unit with WRITE. A jack belongs to one device at most: ticking it here moves it.' }));
  };

  const close = h('button', { class: 'rack-btn dv-dlg-btn dv-dlg-close', text: 'CLOSE' });
  close.addEventListener('click', () => dlg.close());
  // The unit cannot hold the devices: keep a copy in a file.
  const backup = h('button', { class: 'rack-btn dv-dlg-btn', text: 'BACKUP…', title: 'Save the devices, their colours and where they sit on each preset to a file (the unit cannot store them)' });
  backup.addEventListener('click', () => host.backup());
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: '' }) as HTMLInputElement;
  const restore = h('button', { class: 'rack-btn dv-dlg-btn', text: 'RESTORE…', title: 'Replace the devices with the ones in a backup file' });
  restore.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    file.value = '';
    if (f && (await host.restore(f))) { cur = 0; draw(); }
  });
  dlg.addEventListener('close', () => dlg.remove());
  // Typing here is not for the panel's keys.
  dlg.addEventListener('keydown', (e) => { if (e.key !== 'Escape') e.stopPropagation(); });
  dlg.append(h('div', { class: 'midi-title', id: 'dv-dialog-title', text: 'DEVICES' }), body, h('div', { class: 'dv-dlg-foot' }, backup, restore, file, h('span', { class: 'dv-dlg-spacer' }), close));
  draw();
  root.append(dlg);
  dlg.showModal();
}
