// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// The factory presets: all 225 ROM presets and the 245 G-Card presets, as the
// unit holds them. They come from dumps of a real unit, each preset copied into
// the User bank and sent with User Bank to MIDI (docs/samples/gforce-rom-*.syx,
// gforce-g-card-*.syx; the tests check them against the manuals' names).
// Recalling one loads it into the edit buffer, so STORE can copy it into a
// User slot, as on the unit.

import romA from '../docs/samples/gforce-rom-001-100.syx?url';
import romB from '../docs/samples/gforce-rom-101-200.syx?url';
import romC from '../docs/samples/gforce-rom-201-225.syx?url';
import card1 from '../docs/samples/gforce-g-card-1.syx?url';
import card2 from '../docs/samples/gforce-g-card-2.syx?url';
import card3 from '../docs/samples/gforce-g-card-3.syx?url';
import { splitSysex, type Codec } from './codec.ts';
import { Bank, factoryPresets, type Preset } from './model.ts';
import { ROM_NAMES } from './rom.ts';
import { GCARD_NAMES } from './gcard.ts';

/** Factory presets: `rom[n]` is ROM n + 1; `card[b][n]` is G-Card bank b + 1, preset n + 1. */
export interface Factory {
  rom: Preset[];
  card: Preset[][];
}

async function fetchBank(codec: Codec, url: string): Promise<Bank> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return new Bank(codec.decodeDump(splitSysex(new Uint8Array(await r.arrayBuffer()))).stream);
}

export async function loadFactory(codec: Codec): Promise<Factory> {
  const [a, b, c, k1, k2, k3] = await Promise.all([romA, romB, romC, card1, card2, card3].map((u) => fetchBank(codec, u)));
  return {
    rom: factoryPresets([a, b, c], ROM_NAMES.length),
    card: [k1, k2, k3].map((k, i) => factoryPresets([k], GCARD_NAMES[i].length)),
  };
}
