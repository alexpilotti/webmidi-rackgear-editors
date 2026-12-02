// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// Minimal test runner: node --experimental-strip-types tests/run.ts
import { readFileSync } from 'node:fs';
import {
  ALL_MESSAGE_LEN, BANK_LEN, CMD, codecFromInstance, CURRENT_MESSAGE_LEN, splitSysex, WORKING,
} from '../src/codec.ts';
import {
  BASS_TREBLE_DB, Bank, FACTORY, factoryName, INIT, masterValue, MID_PRESENCE_DB, overdriveValue, PARAM_BY_ID, PARAMS, Program, PROGRAMS, VOICINGS,
} from '../src/model.ts';
import { decodeLabels, encodeLabels, isLabelMessage } from '../src/labels.ts';

let failures = 0;
const test = (name: string, fn: () => void) => {
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL  ${name}\n      ${(e as Error).message}`);
  }
};
const eq = (a: unknown, b: unknown, msg = '') => {
  const sa = JSON.stringify(a), sb = JSON.stringify(b);
  if (sa !== sb) throw new Error(`${msg} expected ${sb}, got ${sa}`);
};
const throws = (fn: () => void, re: RegExp) => {
  try { fn(); } catch (e) {
    if (re.test((e as Error).message)) return;
    throw new Error(`wrong error: ${(e as Error).message}`);
  }
  throw new Error('expected an error');
};
const hex = (s: string) => Uint8Array.from(s.trim().split(/\s+/).map((x) => parseInt(x, 16)));
const sample = (name: string) => new Uint8Array(readFileSync(new URL(`../docs/samples/${name}`, import.meta.url)));

const wasm = readFileSync(new URL('../public/mp1codec.wasm', import.meta.url));
const { instance } = await WebAssembly.instantiate(wasm, {});
const codec = codecFromInstance(instance);

test('read requests match the ones the unit answered (checksums 6B and 68)', () => {
  eq(Array.from(codec.encode(CMD.requestCurrent, 0, [WORKING])), Array.from(hex('F0 0D 00 08 01 7F 6B F7')));
  eq(Array.from(codec.encode(CMD.requestAll, 0, [])), Array.from(hex('F0 0D 00 0A 01 68 F7')));
  eq(Array.from(codec.encode(CMD.requestAll, 15, [])), Array.from(hex('F0 0D 0F 0A 01 59 F7')), 'channel 16');
});

test('checksum: header bytes after F0 + payload + checksum sum to a multiple of 128', () => {
  const m = codec.encode(CMD.current, 3, [WORKING, 1, 2, 3, 4, 5, 6, 7, 1, 99, 100, 2]);
  eq(m.length, CURRENT_MESSAGE_LEN);
  let s = 0;
  for (let i = 1; i < m.length - 1; i++) s += m[i];
  eq(s % 128, 0);
});

test('real "current sound" reply decodes (docs/samples/mp1-current-sound.syx)', () => {
  const file = sample('mp1-current-sound.syx');
  const d = codec.decode(file);
  eq([d.command, d.channel, d.payload.length, d.payload[0]], [CMD.current, 0, 12, WORKING]);
  const p = new Program(d.payload.subarray(1));
  // The unit was on program 5 "Saturated Notch".
  eq(PARAMS.map((q) => q.text(p.get(q.id))), ['10.0', '10.0', '6.0', '+2 dB', '-8 dB', '+9 dB', '+6 dB', 'Out', '100', 'Off', 'Clean']);
  eq(p.equals(FACTORY[4].program), true);
  eq(Array.from(codec.encode(d.command, d.channel, d.payload)), Array.from(file), 're-encoding is byte-identical');
});

test('factory load (docs/samples/default_patches.syx): 1-69 = factory presets, 70-128 empty', () => {
  const file = sample('default_patches.syx');
  eq(file.length, ALL_MESSAGE_LEN);
  const d = codec.decode(file);
  eq([d.command, d.channel, d.payload.length], [CMD.all, 0, BANK_LEN]);
  const bank = new Bank(d.payload);
  const show = (p: Program) => PARAMS.map((q) => q.text(p.get(q.id)));
  // Memory 1 "Marshall" against the v1 manual's preset table: 5.0 5.0 5.0, bass 6, mid 4, treble 4, presence 12, Dist.
  eq(show(bank.program(0)), ['5.0', '5.0', '5.0', '+6 dB', '+4 dB', '+4 dB', '+12 dB', 'Out', '0', 'Off', 'Dist']);
  // Memory 2 "Notched grind": 4.8 3.2 8.0, 4 8 6 12 (the table prints no minus signs), depth 21, Clean
  eq(show(bank.program(1)), ['4.8', '3.2', '8.0', '+4 dB', '-8 dB', '+6 dB', '+12 dB', 'Out', '21', 'Off', 'Clean']);
  // Memory 8 "Compressed Vibrato": 4.0 9.0 7.5, bass 0, mid 12, treble 6, presence 10, depth 38 (v1 table: 34), rate 90, S.S.
  eq(Array.from(bank.program(7).data), [25, 38, 23, 6, 12, 9, 11, 0, 38, 90, 0]);
  eq(show(bank.program(7)), ['4.0', '9.0', '7.5', '0 dB', '+12 dB', '+6 dB', '+10 dB', 'Out', '38', '90', 'S.S.']);
  eq(bank.program(7).equals(bank.program(4)), false, 'program 8 is not a copy of 5');
  eq(FACTORY.length, 69);
  for (let i = 0; i < PROGRAMS; i++) {
    const want = i < FACTORY.length ? FACTORY[i].program.data : Uint8Array.from(INIT);
    eq(Array.from(bank.program(i).data), Array.from(want), `program ${i + 1}`);
  }
  eq([factoryName(0, bank.program(0)), factoryName(7, bank.program(7)), factoryName(69, bank.program(69))], ['Marshall', 'Compressed Vibrato', '']);
  eq(Array.from(codec.encode(d.command, d.channel, bank.data)), Array.from(file), 're-encoding is byte-identical');
});

test('v1 manual preset table agrees with the factory values (dB as magnitudes: the table prints no minus signs)', () => {
  // [OD1, OD2, MASTER, |BASS|, |MID|, |TREBLE|, |PRES| dB, DEPTH, RATE, VOICING] from §6.0
  const v1: [number, number, number, number, number, number, number, number, number, string][] = [
    [5.0, 5.0, 5.0, 6, 4, 4, 12, 0, 0, 'Dist'], [4.8, 3.2, 8.0, 4, 8, 6, 12, 21, 0, 'Clean'],
    [6.0, 6.0, 7.0, 2, 2, 4, 6, 14, 12, 'Dist'], [10.0, 10.0, 6.0, 2, 8, 9, 6, 100, 0, 'Clean'],
    [4.0, 4.0, 9.5, 2, 0, 4, 4, 1, 1, 'S.S.'], [3.0, 3.0, 9.5, 6, 4, 2, 12, 100, 1, 'Clean'],
    [4.0, 9.0, 7.5, 0, 12, 6, 10, 38, 90, 'S.S.'], // 2.01 depth 38; the v1 table says 34
  ];
  const idx = [0, 1, 2, 4, 5, 6, 7];
  v1.forEach((row, k) => {
    const p = FACTORY[idx[k]].program;
    const got = [overdriveValue(p.get('od1')), overdriveValue(p.get('od2')), masterValue(p.get('master')),
      Math.abs(BASS_TREBLE_DB[p.get('bass')]), Math.abs(MID_PRESENCE_DB[p.get('mid')]),
      Math.abs(BASS_TREBLE_DB[p.get('treble')]), Math.abs(MID_PRESENCE_DB[p.get('presence')]),
      p.get('depth'), p.get('rate'), VOICINGS[p.get('voicing')]];
    eq(got, row, `program ${idx[k] + 1}`);
  });
});

test('decode rejects bad checksum, header, length and F7', () => {
  const m = sample('default_patches.syx');
  const bad = m.slice(); bad[100] ^= 1;
  throws(() => codec.decode(bad), /checksum error/);
  const hdr = m.slice(); hdr[1] = 0x0e;
  throws(() => codec.decode(hdr), /not an ADA MP-1 message/);
  throws(() => codec.decode(Uint8Array.from([...m.subarray(0, 100), 0x00, 0xf7])), /wrong length/);
  const eox = m.slice(); eox[eox.length - 1] = 0x00;
  throws(() => codec.decode(eox), /missing F7/);
  throws(() => codec.encode(CMD.all, 0, [1, 2, 3]), /wrong length/);
  throws(() => codec.encode(CMD.all, 16, new Uint8Array(BANK_LEN)), /invalid channel/);
});

test('display tables (manual v1 §10.2)', () => {
  const od = PARAM_BY_ID.od1, ms = PARAM_BY_ID.master;
  eq([0, 4, 9, 10, 11, 30, 31, 40].map((v) => od.led(v)), ['0', '.4', '.9', '1.0', '1.2', '5.0', '5.5', '10.0']);
  eq([0, 10, 11, 18, 28].map((v) => ms.text(v)), ['0.0', '1.0', '1.5', '5.0', '10.0']);
  eq([0, 6, 10, 12].map((v) => PARAM_BY_ID.bass.led(v)), ['-16', '0db', '9', '16']);
  eq([0, 6, 10, 12].map((v) => PARAM_BY_ID.presence.text(v)), ['-12 dB', '0 dB', '+8 dB', '+12 dB']);
  eq([0, 1, 2].map((v) => PARAM_BY_ID.voicing.led(v)), ['S.S.', 'tUBE', 'tUBE']);
  eq([PARAM_BY_ID.loop.text(0), PARAM_BY_ID.loop.text(1), PARAM_BY_ID.rate.text(0)], ['Out', 'In', 'Off']);
});

test('program byte order and clamping; out-of-range bytes are kept until edited', () => {
  const p = Program.init();
  eq(Array.from(p.data), INIT);
  p.set('od2', 99); p.set('voicing', 1); p.set('depth', -5);
  eq(Array.from(p.data), [0, 40, 0, 6, 6, 6, 6, 0, 0, 0, 1]);
  const b = new Bank();
  const raw = b.program(5); raw.data[7] = 5; b.setProgram(5, raw);
  eq([b.program(5).get('loop'), b.program(5).outOfRange('loop'), PARAM_BY_ID.loop.text(5)], [5, true, 'In']);
  eq(b.data[5 * 11 + 7], 5, 'memory 6 loop byte at offset 62');
});

test('editor-only labels: own SysEx message, round trip, not an MP-1 message', () => {
  const labels = Array.from({ length: PROGRAMS }, (_, i) => (i % 3 ? '' : `Program ${i + 1}`));
  labels[5] = 'Ünicode → stripped, and far too long for a label';
  const m = encodeLabels(labels);
  eq(Array.from(m.subarray(0, 7)), [0xf0, 0x7d, 0x4d, 0x50, 0x31, 0x4c, 0x01]);
  eq(m[m.length - 1], 0xf7);
  eq(m.every((b, i) => i === 0 || i === m.length - 1 || b < 0x80), true, '7-bit clean');
  eq([isLabelMessage(m), codec.isMp1(m)], [true, false]);
  const back = decodeLabels(m)!;
  eq([back[0], back[1], back[3], back[5]], ['Program 1', '', 'Program 4', 'nicode  stripped, and far to']);
  const file = Uint8Array.from([...codec.encode(CMD.all, 0, new Bank().data), ...m]);
  const parts = splitSysex(file);
  eq([parts.length, codec.isMp1(parts[0]), decodeLabels(parts[1])?.[126]], [2, true, 'Program 127']);
});

if (failures) {
  console.log(`\n${failures} test(s) failed`);
  process.exit(1);
}
console.log('\nall tests passed');
