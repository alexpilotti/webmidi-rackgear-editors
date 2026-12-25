// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// The device editor, after BladeEdit's "Hardware Assignments": step through
// the devices, name them, and tick the Switchblade jacks each one owns (the
// inputs it feeds, the outputs that feed it). The jack names, FINAL OUT
// (REMADJ) and the output MIDI channels are the unit's setup and are edited
// here too; they go to the unit with WRITE. Devices are editor only.

import { DEVICE_NAME_LEN, type DeviceSet } from '../devices.ts';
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
  /** The setup changed (names, FINAL OUT, channels): redraw. */
  setupChanged(): void;
}

/** Open the editor on device `id` (or the first one); `create` makes a new device first, owning those jacks. */
export function openDeviceDialog(root: HTMLElement, host: DeviceHost, id: string | null, create?: { name: string; toUnit: number[]; fromUnit: number[] }): void {
  const set = host.set, setup = host.setup;
  if (create) {
    id = set.add(create.name, create.toUnit, create.fromUnit).id;
    host.devicesChanged();
  }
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
      body.replaceChildren(top, h('p', { class: 'dv-dlg-note', text: 'No devices yet. NEW DEVICE makes one; then tick the Switchblade inputs it feeds and the outputs that feed it.' }));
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
        h('b', { text: `IN ${j + 1}` }), jackName(false, j), owner(o !== d ? o : undefined));
    });
    const outRows = Array.from({ length: host.outs }, (_, j) => {
      const o = set.ownerOfOut(j);
      const ch = h('select', { class: 'dv-dlg-ch', 'aria-label': `MIDI channel of the device on OUT ${j + 1}`, title: 'MIDI channel of the device on this output (setup, sent with WRITE): its program changes are set per preset in MIDI OUT' }) as HTMLSelectElement;
      ch.append(h('option', { value: '', text: 'NOCH' }), ...Array.from({ length: 16 }, (_, k) => h('option', { value: String(k), text: `CH${String(k + 1).padStart(2, '0')}` })));
      const v = setup.outChannel(j);
      ch.value = v === null ? '' : String(v);
      ch.addEventListener('change', () => { setup.setOutChannel(j, ch.value === '' ? null : Number(ch.value)); host.setupChanged(); });
      return h('div', { class: 'dv-dlg-row' },
        tick(o === d, `OUT ${j + 1} feeds ${d.name}`, `Switchblade output ${j + 1} feeds this device (a device input)`, (on) => { set.setFromUnit(d, j, on); host.devicesChanged(); draw(); }),
        h('b', { text: `OUT ${j + 1}` }), jackName(true, j),
        tick(setup.remoteAdjust(j), `OUT ${j + 1} final out`, 'FINAL OUT: a final output (to an amplifier), adjusted by REMOTE ADJUST (REMADJ, setup, sent with WRITE)', (on) => { setup.setRemoteAdjust(j, on); host.setupChanged(); }),
        ch, owner(o !== d ? o : undefined));
    });

    body.replaceChildren(top,
      h('label', { class: 'dv-dlg-field' }, h('span', { class: 'silk', text: 'DEVICE NAME' }), name),
      h('div', { class: 'dv-dlg-cols' },
        h('div', { class: 'dv-dlg-col' },
          h('div', { class: 'dv-dlg-head' }, h('span', { class: 'silk', text: 'ITS OUTPUTS → SWITCHBLADE INPUTS' })),
          ...inRows),
        h('div', { class: 'dv-dlg-col' },
          h('div', { class: 'dv-dlg-head' }, h('span', { class: 'silk', text: 'ITS INPUTS ← SWITCHBLADE OUTPUTS' }), h('span', { class: 'silk dv-dlg-final', text: 'FINAL OUT · MIDI' })),
          ...outRows)),
      h('p', { class: 'dv-dlg-note', text: 'Devices and where they sit are kept in this browser only. Jack names, FINAL OUT and MIDI channels are the unit\'s setup: they go to the unit with WRITE. A jack belongs to one device at most: ticking it here moves it.' }));
  };

  const close = h('button', { class: 'rack-btn dv-dlg-btn dv-dlg-close', text: 'OK' });
  close.addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => dlg.remove());
  // Typing here is not for the panel's keys.
  dlg.addEventListener('keydown', (e) => { if (e.key !== 'Escape') e.stopPropagation(); });
  dlg.append(h('div', { class: 'midi-title', id: 'dv-dialog-title', text: 'DEVICES' }), body, h('div', { class: 'dv-dlg-foot' }, close));
  draw();
  root.append(dlg);
  dlg.showModal();
}
