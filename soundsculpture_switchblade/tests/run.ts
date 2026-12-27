// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// Minimal test runner: node --experimental-strip-types tests/run.ts
import { readFileSync } from 'node:fs';
import { CMD, codecFromInstance, fileModel, isCommand, REPLY, splitSysex, unitId } from '../src/codec.ts';
import { chunks, gainText, Memory, modelByCode, Preset, presetReads, runs, SB8B, SBGL } from '../src/model.ts';
import { bezierAt, cableCurve, DEFAULT_DEVICE_COLOR, DEVICE_COLORS, DeviceSet, isDark, overlaps, PANEL_W, panelHeight, placeLabels, portPos } from '../src/devices.ts';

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
const hex = (s: string) => Array.from(s.trim().split(/\s+/).map((x) => parseInt(x, 16)));
const arr = (b: Uint8Array) => Array.from(b);
const sample = (name: string) => new Uint8Array(readFileSync(new URL(`../docs/samples/${name}`, import.meta.url)));

const wasm = readFileSync(new URL('../public/sbcodec.wasm', import.meta.url));
const { instance } = await WebAssembly.instantiate(wasm, {});
const codec = codecFromInstance(instance);

// The real 8B (channel 1, revision 38): every request it answered, from docs/samples/switchblade-8b-read-log.txt.
test('requests match the ones the 8B answered', () => {
  eq(arr(codec.command(unitId(0), [CMD.poll])), hex('F0 00 01 18 20 0C F7'));
  eq(arr(codec.command(unitId(15), [CMD.poll])), hex('F0 00 01 18 2F 0C F7'), 'channel 16');
  eq(arr(codec.command(unitId(0), [CMD.revision])), hex('F0 00 01 18 20 12 F7'));
  eq(arr(codec.readBlock(unitId(0), 0x9d0f, 64)), hex('F0 00 01 18 20 10 00 00 04 00 09 0D 00 0F F7'), 'first setup block');
  eq(arr(codec.readBlock(unitId(0), 0x9fcf, 37)), hex('F0 00 01 18 20 10 00 00 02 05 09 0F 0C 0F F7'), 'last setup block');
  eq(arr(codec.readBlock(unitId(0), 0x8040, 35)), hex('F0 00 01 18 20 10 00 00 02 03 08 00 04 00 F7'), 'second half of preset 1');
});

test('read and write builders: nibble order per message (SYSEX_FORMAT.md)', () => {
  eq(arr(codec.readByte(0x22, 0x9d10)), hex('F0 00 01 18 22 09 00 01 0D 09 F7'), '09: address low nibble first');
  eq(arr(codec.writeByte(0x22, 0x8051, 0x4e)), hex('F0 00 01 18 22 0A 01 05 00 08 0E 04 F7'), '0A: address and data low first');
  eq(arr(codec.writeBlock(0x20, 0x8051, Uint8Array.from([0x4e, 0x4f]))),
    hex('F0 00 01 18 20 11 00 02 08 00 05 01 04 0E 04 0F F7'), '11: count, address and data high first');
  throws(() => codec.readBlock(0x20, 0x8000, 65), /invalid/);
  throws(() => codec.writeByte(0x20, 0x10000, 0), /invalid/);
});

test('builders and parser agree (round trip through the echo a unit sends back)', () => {
  const w = codec.parse(codec.writeBlock(0x21, 0x9d10, Uint8Array.from([1, 0x80, 0xff])));
  eq([w.kind, w.id, w.address, w.count, arr(w.data), isCommand(w)], [CMD.writeBlock, 0x21, 0x9d10, 3, [1, 0x80, 0xff], true]);
  const b = codec.parse(codec.writeByte(0x20, 0xabcd, 0xa5));
  eq([b.address, arr(b.data)], [0xabcd, [0xa5]]);
  const r = codec.parse(codec.readBlock(0x20, 0x8063, 64));
  eq([r.kind, r.address, r.count], [CMD.readBlock, 0x8063, 64]);
  const one = codec.parse(codec.readByte(0x20, 0x8001));
  eq([one.kind, one.address], [CMD.readByte, 0x8001]);
});

test('replies from the 8B parse: L 03, R 26, P blocks', () => {
  const l = codec.parse(Uint8Array.from(hex('F0 00 01 18 20 4C 03 F7')));
  eq([l.kind, l.id, arr(l.data), modelByCode(l.data[0])?.name], [REPLY.poll, 0x20, [3], 'Switchblade 8B']);
  eq(arr(codec.parse(Uint8Array.from(hex('F0 00 01 18 20 52 26 F7'))).data), [38]);
  const p = codec.parse(Uint8Array.from(hex('F0 00 01 18 20 50 00 00 04 09 04 0E 03 01 F7')));
  eq([p.kind, arr(p.data), isCommand(p)], [REPLY.block, [0x00, 0x49, 0x4e, 0x31], false]);
  eq(arr(codec.parse(Uint8Array.from(hex('F0 00 01 18 20 49 0E 04 F7'))).data), [0x4e], 'I: low nibble first');
});

test('parser rejects malformed messages', () => {
  throws(() => codec.parse(Uint8Array.from(hex('F0 00 01 19 20 4C 03 F7'))), /not a Switchblade/);
  throws(() => codec.parse(Uint8Array.from(hex('F0 00 01 18 20 50 01 F7'))), /wrong length/);
  throws(() => codec.parse(Uint8Array.from(hex('F0 00 01 18 20 50 01 10 F7'))), /invalid data/);
  throws(() => codec.parse(Uint8Array.from(hex('F0 00 01 18 20 4C 03 00'))), /missing F7/);
  throws(() => codec.parse(Uint8Array.from(hex('F0 00 01 18 20 11 00 02 08 00 05 01 04 0E F7'))), /wrong length/);
});

// The memory image read from the user's 8B (0x8000-0x9FF3; 0x9D01-0x9D0E not read).
const image = sample('switchblade-8b-8000-9ff3.bin');
const real = new Memory(SB8B, image);

test('8B image: setup names, channels and controllers', () => {
  const s = real.setup;
  eq([s.inName(0), s.inName(1), s.inName(2)], ['IN1     ', 'IN2     ', '        ']);
  eq([s.outName(0), s.outName(1)], ['OUT1    ', 'OUT2    ']);
  eq(Array.from({ length: 8 }, (_, o) => s.outChannel(o)), Array(8).fill(null));
  eq([s.ccDown, s.ccUp, s.remoteAdjust(0)], [7, 0, false]);
});

test('8B image: presets 2-75 are the empty factory presets', () => {
  for (let k = 1; k < 75; k++) {
    const p = real.preset(k);
    eq([p.name, p.patches().length, p.sweepType, p.sweepTime, p.relayByte, p.programChange(0)], [`NOT NAMED ${String(k + 1).padStart(2, '0')}`, 0, 0, 1, 0, null], `preset ${k + 1}`);
    const fresh = new Uint8Array(99);
    Preset.fill(fresh, SB8B.blankName(k));
    eq(arr(p.data), arr(fresh), `preset ${k + 1} bytes = Preset.fill`);
  }
});

test('8B image: preset 1 ("NONAME") decodes as stored, extra slots kept', () => {
  const p = real.preset(0);
  eq(p.name, 'NONAME      ');
  const pats = p.patches();
  eq(pats.length, 29);
  eq(pats[0], { slot: 1, input: 15, output: 15, start: 15, end: 15, up: false });
  eq(pats[15], { slot: 18, input: 0, output: 2, start: 0, end: 2, up: false });
  eq([p.find(0, 2), p.find(15, 15), p.find(0, 0)], [18, 1, -1]);
});

test('unedited memory: no diff, and a .syx of 11 writes rebuilds it byte for byte', () => {
  const m = real.clone();
  eq(m.diff(real), []);
  const id = unitId(0);
  const parts: number[] = [];
  for (const r of m.regions()) for (const c of chunks(r, 64)) parts.push(...codec.writeBlock(id, c.address, m.image.slice(c.address - m.start, c.address - m.start + c.length)));
  const back = new Memory();
  back.image.fill(0x55);
  for (const msg of splitSysex(Uint8Array.from(parts))) {
    const d = codec.parse(msg);
    back.put(d.address, d.data);
  }
  eq(back.diff(real), []);
  eq(back.image[0x1d01], 0x55, 'the 14-byte gap is not in the file');
});

test('the test page\'s replies file reloads through its echoed requests', () => {
  const msgs = splitSysex(sample('switchblade-8b-replies.syx'));
  const mem = new Memory();
  let pending = -1, stored = 0;
  for (const m of msgs) {
    const d = codec.parse(m);
    if (d.kind === CMD.readBlock) pending = d.address;
    else if (d.kind === REPLY.block && pending >= 0) {
      stored += mem.put(pending, d.data);
      pending = -1;
    }
  }
  eq(stored, 75 * 99 + 741);
  eq(mem.diff(real), []);
});

test('patch edits change only the bytes they own', () => {
  const m = new Memory();
  const p = m.preset(4);
  eq(p.setPatch(0, 1, 15, 15, false), true);
  eq(arr(p.data.subarray(0, 2)), [0xff, 0x10], 'IN 1 → OUT 2 at 0 dB in slot 1');
  p.setPatch(1, 0, 1, 15, true); // −48 → 0 dB on ▲
  eq([arr(p.data.subarray(2, 4)), p.data[0x5f]], [[0xf1, 0x01], 0x02]);
  p.setPatch(0, 1, 11, 11, false);
  eq(p.data[0], 0xbb, 'same crosspoint reuses its slot');
  p.setPatch(0, 1, 0, 0, false);
  eq([arr(p.data.subarray(0, 2)), p.find(0, 1)], [[0, 0], -1]);
  eq(p.setPatch(3, 3, 15, 15, false) && p.find(3, 3), 0, 'freed slot is reused');
  eq(m.diff(new Memory()).map((a) => a - m.presetAddress(4)), [0, 1, 2, 3, 0x5f], 'only slot bytes and the ▲ bits differ');
  for (let s = 0; s < 32; s++) p.setPatch(s % 8, Math.floor(s / 8) + 4, 15, 15, false);
  eq(p.setPatch(7, 7, 15, 15, false), false, 'a 33rd patch does not fit');
});

test('names, program changes, relays and sweep', () => {
  const m = real.clone();
  const p = m.preset(2);
  p.name = 'CLEAN Ü TOOLONGNAME';
  eq(p.name, 'CLEAN   TOOL');
  p.setProgramChange(1, 4);
  p.setRelay(1, true);
  p.sweepType = 2;
  p.sweepTime = 0;
  eq([p.programChange(1), p.relayByte, p.sweepType, p.sweepTime], [4, 2, 2, 1]);
  m.setup.setOutChannel(1, 3);
  m.setup.setOutName(1, 'AMP LEFT+');
  eq([m.setup.outChannel(1), m.setup.outName(1)], [3, 'AMP LEFT']);
  const base = m.presetAddress(2);
  // 'N' at name offset 4 is the same in both names.
  eq(m.diff(real).filter((a) => a < 0x9d0f).map((a) => a - base), [0x40, 0x42, 0x51, 0x52, 0x53, 0x54, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x5b, 0x5c, 0x5e]);
});

test('read plans: BladeEdit\'s 64 + 35 per preset and 11 × 64 + 37 for the setup', () => {
  eq(presetReads(real, 0).map((r) => [r.address, r.length]), [[0x8000, 64], [0x8040, 35]]);
  const setup = chunks(real.regions()[1], 64);
  eq([setup.length, setup[10].length, setup[11].length, setup[11].address], [12, 64, 37, 0x9fcf]);
  eq(runs([0x8000, 0x8001, 0x8002, 0x8010, 0x9d0f], 2), [{ address: 0x8000, length: 2 }, { address: 0x8002, length: 1 }, { address: 0x8010, length: 1 }, { address: 0x9d0f, length: 1 }]);
});

test('relay types: setup byte 0 (reads of a real 8B set to 1S 2S, 1P 2S, 1P 2P)', () => {
  const load = (name: string) => {
    const m = new Memory();
    for (const msg of splitSysex(sample(name))) { const d = codec.parse(msg); m.put(d.address, d.data); }
    return m;
  };
  const ss = load('switchblade-8b-relays-1s-2s.syx'), ps = load('switchblade-8b-relays-1p-2s.syx'), pp = load('switchblade-8b-relays-1p-2p.syx');
  const types = (m: Memory) => [0, 1].map((i) => (m.setup.relayPulse(i) ? 'P' : 'S')).join('');
  eq([types(ss), types(ps), types(pp)], ['SS', 'PS', 'PP']);
  // Between 1P 2S and 1P 2P only byte 0 changes. (The first visit to the menu also set byte 282 to 03.)
  eq(pp.diff(ps), [0x9d0f]);
  eq(ps.diff(ss), [0x9d0f, 0x9d0f + 282]);
  // Editing the type touches only its own bit.
  const m = ss.clone();
  m.setup.setRelayPulse(0, true);
  m.setup.setRelayPulse(1, true);
  eq(m.diff(pp).filter((a) => a !== 0x9d0f + 282), []);
  m.setup.setRelayPulse(0, false);
  eq(m.setup.data[0], 0x02);
});

// A made-up GL memory: raw bytes written at the GL setup offsets (from BladeEdit), then read back
// through the model. Made-up names; no real unit's data.
const glBase = 0xbba0;
const gl = new Memory(SBGL);
{
  const raw = (off: number, bytes: number[]) => gl.put(glBase + off, Uint8Array.from(bytes));
  const text = (s: string) => Array.from(s.padEnd(8, ' '), (c) => c.charCodeAt(0));
  for (let i = 0; i < 16; i++) raw(0x70 + 8 * i, text(`SRC ${i + 1}`));
  for (let o = 0; o < 16; o++) raw(0xf0 + 8 * o, text(`DST ${o + 1}`));
  raw(0x170, Array.from({ length: 16 }, (_, o) => (o === 2 ? 0x04 : o === 15 ? 0x0f : 0xff)));
  raw(0x185, [11, 12, 0x01, 0x80]);
  const p = gl.preset(99);
  p.name = 'TEST CHAIN';
  p.setPatch(0, 6, 15, 15, false);
  p.setPatch(6, 10, 15, 15, false);
  p.setPatch(15, 15, 11, 15, true);
  p.setRelay(3, true);
}

test('GL: poll code 05 is a supported 16 × 16 with 4 relays and 125 presets', () => {
  eq(modelByCode(0x05), SBGL);
  eq([SBGL.ins, SBGL.outs, SBGL.relays, SBGL.presets, SBGL.supported], [16, 16, 4, 125, true]);
  eq(gl.image.length, 0xbba0 + 816 - 0x8000, 'image 0x8000-0xBECF');
  eq(modelByCode(0x01)?.supported, false, 'older GL (01) stays unsupported');
});

test('GL: setup names, channels and controllers at the GL offsets', () => {
  const s = gl.setup;
  eq(Array.from({ length: 16 }, (_, i) => s.inName(i).trimEnd()), Array.from({ length: 16 }, (_, i) => `SRC ${i + 1}`));
  eq(Array.from({ length: 16 }, (_, o) => s.outName(o).trimEnd()), Array.from({ length: 16 }, (_, o) => `DST ${o + 1}`));
  eq([s.outChannel(0), s.outChannel(2), s.outChannel(15)], [null, 4, 15]);
  eq([s.ccDown, s.ccUp, s.remoteAdjust(0), s.remoteAdjust(1), s.remoteAdjust(15)], [11, 12, true, false, true]);
  eq([s.hasRelayTypes, s.relayPulse(0)], [false, false], 'relay types not found on the GL yet');
});

test('GL: presets use the 8B layout with 16 jacks', () => {
  const p = gl.preset(99);
  eq(p.name, 'TEST CHAIN  ');
  const io = (x: { input: number; output: number; start: number; end: number }) => [x.input + 1, x.output + 1, x.start, x.end];
  eq(p.patches().map(io), [[1, 7, 15, 15], [7, 11, 15, 15], [16, 16, 11, 15]]);
  eq([p.relay(3), p.relayByte], [true, 8]);
  eq(gl.diff(new Memory(SBGL)).filter((a) => a < glBase).every((a) => a >= 0x8000 + 99 * 99 && a < 0x8000 + 100 * 99), true, 'only preset 100 changed');
  eq([gl.preset(0).name, gl.preset(124).name], ['NO NAME 001 ', 'NO NAME 125 ']);
});

test('GL: a replies file (echoed 10 + P) reloads, and its L 05 reply marks it as GL memory', () => {
  const id = unitId(1);
  const nibbles = (d: Uint8Array) => Array.from(d).flatMap((b) => [b >> 4, b & 15]);
  const msgs: Uint8Array[] = [codec.command(id, [CMD.poll]), Uint8Array.from([0xf0, 0x00, 0x01, 0x18, id, 0x4c, 0x05, 0xf7])];
  for (const r of gl.regions()) for (const c of chunks(r, 64)) {
    msgs.push(codec.readBlock(id, c.address, c.length));
    msgs.push(Uint8Array.from([0xf0, 0x00, 0x01, 0x18, id, 0x50, ...nibbles(gl.image.slice(c.address - gl.start, c.address - gl.start + c.length)), 0xf7]));
  }
  const parsed = msgs.map((m) => codec.parse(m));
  eq(fileModel(parsed), SBGL, 'from the L 05 reply');
  const mem = new Memory(SBGL);
  let pending = -1, stored = 0;
  for (const d of parsed) {
    if (d.kind === CMD.readBlock) pending = d.address;
    else if (d.kind === REPLY.block && pending >= 0) {
      stored += mem.put(pending, d.data);
      pending = -1;
    }
  }
  eq(stored, 125 * 99 + 816);
  eq(mem.diff(gl), []);
});

test('GL: a saved .syx of 11 writes is recognised by its addresses and rebuilds the memory', () => {
  const id = unitId(1);
  const msgs: Uint8Array[] = [];
  for (const r of gl.regions()) for (const c of chunks(r, 64)) msgs.push(codec.writeBlock(id, c.address, gl.image.slice(c.address - gl.start, c.address - gl.start + c.length)));
  const parsed = msgs.map((m) => codec.parse(m));
  eq(fileModel(parsed), SBGL, 'setup writes from 0xBBA0');
  const back = new Memory(SBGL);
  for (const d of parsed) back.put(d.address, d.data);
  eq(back.diff(gl), []);
  // An 8B file is still read as 8B.
  const b8 = new Memory();
  const p8 = b8.regions().flatMap((r) => chunks(r, 64)).map((c) => codec.parse(codec.writeBlock(0x20, c.address, b8.image.slice(c.address - b8.start, c.address - b8.start + c.length))));
  eq(fileModel(p8), SB8B);
});

test('GL: edits use the GL offsets and keep the undecoded setup bytes', () => {
  const m = gl.clone();
  m.setup.setInName(15, 'VOX');
  m.setup.setOutChannel(15, 3);
  m.setup.setRemoteAdjust(14, true);
  m.setup.setRelayPulse(0, true); // no-op: location unknown
  const base = 0xbba0;
  eq(m.diff(gl), [...Array.from({ length: 8 }, (_, i) => base + 0x70 + 15 * 8 + i).filter((a) => m.byte(a) !== gl.byte(a)), base + 0x17f, base + 0x188]);
  const p = m.preset(2);
  p.setPatch(15, 15, 15, 15, false);
  p.setRelay(3, true);
  eq([p.find(15, 15), p.relay(3), p.relayByte], [0, true, 8]);
  const fresh = new Memory(SBGL);
  eq([fresh.preset(0).name, fresh.preset(124).name, fresh.setup.ccDown, fresh.setup.outChannel(15)], ['NO NAME 001 ', 'NO NAME 125 ', 7, null]);
});

test('gain table', () => {
  eq([0, 1, 2, 3, 11, 14, 15].map((c) => gainText(c)), ['OFF', '-48dB', '-42dB', '-36dB', '-12dB', '-3dB', '0dB']);
  eq(gainText(15, 6), '+6dB', '16 / SS read 6 dB higher');
});

test('devices: jacks belong to one device at most (DEVICES view)', () => {
  const set = new DeviceSet();
  const echo = set.add('echo', [1, 7], [7]);
  const amp = set.add('amp', [], [0, 1]);
  eq([echo.id, amp.id, set.ownerOfIn(7)?.name, set.ownerOfOut(1)?.name, set.ownerOfIn(0)], ['d1', 'd2', 'echo', 'amp', undefined]);
  set.setFromUnit(echo, 1, true);
  eq([echo.fromUnit, amp.fromUnit], [[1, 7], [0]], 'ticking a jack moves it');
  set.setToUnit(echo, 7, false);
  eq(echo.toUnit, [1]);
  const back = DeviceSet.parse(JSON.parse(JSON.stringify(set)));
  eq(back.devices, set.devices, 'stored and read back');
  eq(back.add('x').id, 'd3', 'new ids go on');
  set.remove('d1');
  eq(set.devices.map((d) => d.name), ['amp']);
  eq(DeviceSet.parse({ devices: [{ id: 'd1', name: 'n', toUnit: [0, 99, -1, 'x'] }] }).devices[0].toUnit, [0], 'bad jacks are dropped');
});

test('devices: box colours', () => {
  const set = new DeviceSet();
  const a = set.add('a'), b = set.add('b');
  eq([a.color, DEVICE_COLORS[0].color, DEFAULT_DEVICE_COLOR], [undefined, '#a8c43c', '#a8c43c'], 'no colour = the LCD green, first in the palette');
  set.setColor(a, '#62B6DC');
  set.setColor(b, '#123456');
  eq([a.color, b.color], ['#62b6dc', '#123456'], 'palette or custom, kept lower case');
  const back = DeviceSet.parse(JSON.parse(JSON.stringify(set)));
  eq(back.devices.map((d) => d.color), ['#62b6dc', '#123456'], 'stored and read back');
  set.setColor(a, DEFAULT_DEVICE_COLOR);
  set.setColor(b, 'red');
  eq([a.color, b.color, 'color' in a], [undefined, undefined, false], 'the default and bad values clear it');
  eq(DeviceSet.parse({ devices: [{ id: 'd1', name: 'n', color: 'url(x)' }] }).devices[0].color, undefined, 'bad stored colours are dropped');
  eq(new Set(DEVICE_COLORS.map((c) => c.color)).size, DEVICE_COLORS.length, 'no colour twice');
  eq(DEVICE_COLORS.filter((c) => isDark(c.color)).map((c) => c.name), [], 'the palette takes dark tags');
  eq([isDark('#123456'), isDark('#000000'), isDark('#ffffff')], [true, true, false], 'dark custom colours get light tags');
});

test('devices: what the panel draws', () => {
  const set = new DeviceSet();
  eq(set.allJacks, true, 'ALL JACKS is on by default');
  set.allJacks = false;
  set.add('echo', [1, 9], [7]);
  const name = (out: boolean, j: number) => `${out ? 'OUT' : 'IN'} ${j + 1}`;
  const used = { ins: new Set([0, 1]), outs: new Set([7, 3]) };
  const p = set.placed(0, 8, 8, used, name);
  eq(p.map((d) => [d.id, d.loose, d.toUnit, d.fromUnit]), [['d1', false, [1], [7]], ['in-0', true, [0], []], ['out-3', true, [], [3]]],
    'jacks the model lacks are left out; loose jacks only when used');
  set.allJacks = true;
  eq(set.placed(0, 8, 8, used, name).length, 1 + 7 + 7, 'ALL JACKS: every jack no device owns');
  const H = panelHeight(8);
  for (const d of set.placed(0, 8, 8, used, name)) {
    if (d.x < 0 || d.y < 0 || d.x + d.w > PANEL_W || d.y + d.h > H) throw new Error(`${d.id} off the panel`);
  }
  set.setPlace(0, 'd1', { x: -500, y: 9999 });
  const e = set.placed(0, 8, 8, used, name)[0];
  eq([e.x >= 0, e.y + e.h <= H], [true, true], 'a stored place is kept on the panel');
  eq([portPos(e, false, 0).x, portPos(e, true, 0).x], [e.x, e.x + e.w], 'inputs on the left, outputs on the right');
});

test('devices: each preset has its own panel', () => {
  const set = new DeviceSet();
  set.allJacks = false;
  const amp = set.add('amp', [], [6]), echo = set.add('echo', [5], [4]), tuner = set.add('tuner', [], [7]);
  const name = (out: boolean, j: number) => `${out ? 'OUT' : 'IN'} ${j + 1}`;
  const none = { ins: new Set<number>(), outs: new Set<number>() };
  const ids = (k: number, used = none) => set.placed(k, 8, 8, used, name).map((d) => d.id);
  eq(ids(0), [], 'a preset with no patches starts empty: no device is on it by default');
  eq(ids(0, { ins: new Set([5]), outs: new Set([6]) }), [amp.id, echo.id], 'a device whose jacks the preset patches is on it already');
  set.setPlace(0, tuner.id, { x: 400, y: 100 });
  eq([ids(0), ids(1)], [[tuner.id], []], 'a device dragged onto one preset is on that one only');
  set.setPlace(1, tuner.id, { x: 700, y: 60 });
  const at = (k: number) => { const d = set.placed(k, 8, 8, none, name)[0]; return [d.x, d.y]; };
  eq([at(0), at(1)], [[400, 100], [700, 60]], 'its place is kept per preset');
  eq(set.placed(2, 8, 8, { ins: new Set(), outs: new Set([7]) }, name)[0].x, 700, 'a preset with no place for it uses its last place');
  set.takeOff(0, tuner.id);
  eq([ids(0), set.onPanel(0, tuner.id), set.onPanel(1, tuner.id)], [[], false, true], 'taken off one preset only');
  set.copyScene(1, 3);
  eq(ids(3), [tuner.id], 'a pasted preset takes the panel with it');
  const back = DeviceSet.parse(JSON.parse(JSON.stringify(set)));
  eq([back.scenes, back.pos], [set.scenes, set.pos], 'stored and read back');
  set.remove(tuner.id);
  eq([ids(1), ids(3), set.pos[tuner.id]], [[], [], undefined], 'a deleted device leaves every panel');
  eq(Object.keys(DeviceSet.parse({ scenes: { 2: { d1: { x: 1, y: 2 } }, x: {}, 3: { d2: { x: 'a', y: 1 } } } }).scenes), ['2', '3'], 'bad stored panels are dropped');
});

test('devices: backup and restore', () => {
  const set = new DeviceSet();
  const a = set.add('MP-1', [3, 4], [2, 3]);
  set.setColor(a, '#62b6dc');
  set.add('EL34', [], [6, 7]);
  set.setPlace(4, a.id, { x: 120, y: 60 });
  set.allJacks = false;
  const text = set.backup(0x38, 'Switchblade 8B');
  const r = DeviceSet.restore(text);
  if (typeof r === 'string') throw new Error(r);
  eq([r.code, r.model], [0x38, 'Switchblade 8B']);
  eq(JSON.stringify(r.set.toJSON()), JSON.stringify(set.toJSON()), 'everything comes back');
  const into = new DeviceSet();
  into.assign(r.set);
  eq(into.add('NEW').id, 'd3', 'new devices keep counting after the restored ones');
  eq(typeof DeviceSet.restore('{"devices": []}'), 'string', 'other JSON is refused');
  eq(typeof DeviceSet.restore('F0 00'), 'string', 'non-JSON is refused');
});

test('devices: placed by default without overlapping', () => {
  const set = new DeviceSet();
  set.allJacks = false;
  for (let i = 0; i < 6; i++) set.add(`dev ${i}`, [i], [i]);
  const name = (out: boolean, j: number) => `${out ? 'OUT' : 'IN'} ${j + 1}`;
  const all = { ins: new Set([0, 1, 2, 3, 4, 5, 6, 7]), outs: new Set([0, 1, 2, 3, 4, 5, 6, 7]) };
  // Every device used: all where they last were, which is the same spot for all of them.
  for (const d of set.devices) set.pos[d.id] = { x: 500, y: 100 };
  const check = (p: ReturnType<typeof set.placed>, msg: string) => {
    for (let a = 0; a < p.length; a++) for (let b = a + 1; b < p.length; b++) {
      if (overlaps(p[a], p[b])) throw new Error(`${msg}: ${p[a].id} overlaps ${p[b].id}`);
    }
  };
  const p = set.placed(0, 8, 8, all, name);
  eq(p.filter((d) => !d.loose).length, 6);
  check(p, 'devices and loose jacks');
  eq([p[0].x, p[0].y], [500, 100], 'the first keeps its place; the others move to the nearest free spot');
  // A device the user put somewhere stays there; the others avoid it.
  set.setPlace(0, 'd3', { x: 500, y: 100 });
  const q = set.placed(0, 8, 8, all, name);
  eq([q[2].x, q[2].y], [500, 100], 'a place the user chose is kept');
  check(q, 'around a chosen place');
  // A device about to be put on the panel (double-click in the list) gets a free spot too.
  const one = set.placed(1, 8, 8, { ins: new Set([0]), outs: new Set() }, name, 'd2');
  eq(one.map((d) => d.id), ['d1', 'd2']);
  check(one, 'extra device');
});

test('devices: laid out along the signal flow, without crossing cables', () => {
  const set = new DeviceSet();
  // Two chains, added out of order: IN 1 → PRE A → AMP A, IN 3 → PRE B → AMP B.
  set.add('AMP B', [], [3]);
  set.add('PRE A', [1], [0]);
  set.add('AMP A', [], [1]);
  set.add('PRE B', [3], [2]);
  const name = (out: boolean, j: number) => `${out ? 'OUT' : 'IN'} ${j + 1}`;
  const links = [0, 1, 2, 3].map((j) => ({ input: j, output: j }));
  const p = set.placed(0, 8, 8, { ins: new Set([0, 1, 2, 3]), outs: new Set([0, 1, 2, 3]), links }, name);
  const by = (n: string) => p.find((d) => d.name === n)!;
  const [preA, preB, ampA, ampB] = [by('PRE A'), by('PRE B'), by('AMP A'), by('AMP B')];
  eq(preA.x === preB.x && ampA.x === ampB.x && preA.x < ampA.x, true, 'a column per step of the chain');
  eq(preA.y < preB.y && ampA.y < ampB.y, true, 'the chains keep the order of their inputs');
  // No two cables (as straight lines between their ports) cross.
  const port = (j: number, out: boolean) => {
    const d = p.find((x) => (out ? x.fromUnit : x.toUnit).includes(j))!;
    return portPos(d, !out, (out ? d.fromUnit : d.toUnit).indexOf(j));
  };
  const seg = links.map((l) => [port(l.input, false), port(l.output, true)]);
  const side = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  for (let i = 0; i < seg.length; i++) for (let j = i + 1; j < seg.length; j++) {
    const [a, b] = seg[i], [c, d] = seg[j];
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) throw new Error(`cables ${i} and ${j} cross`);
  }
  for (let a = 0; a < p.length; a++) for (let b = a + 1; b < p.length; b++) eq(overlaps(p[a], p[b]), false, `${p[a].id} / ${p[b].id}`);
  // A place the user chose wins over the layout.
  set.setPlace(0, preA.id, { x: 300, y: 200 });
  const q = set.placed(0, 8, 8, { ins: new Set([0, 1, 2, 3]), outs: new Set([0, 1, 2, 3]), links }, name);
  eq([q.find((d) => d.name === 'PRE A')!.x, q.find((d) => d.name === 'PRE A')!.y], [300, 200]);
});

test('devices: cables and labels', () => {
  const c = cableCurve({ x: 100, y: 50 }, { x: 600, y: 200 });
  eq([bezierAt(c, 0), bezierAt(c, 1)], [{ x: 100, y: 50 }, { x: 600, y: 200 }], 'a cable runs port to port');
  const x1 = cableCurve({ x: 100, y: 50 }, { x: 600, y: 200 }), x2 = cableCurve({ x: 100, y: 200 }, { x: 600, y: 50 });
  const box = { w: 60, h: 16 };
  const [p1, p2] = placeLabels([x1, x2], [box, box]);
  eq(p1, bezierAt(x1, 0.5), 'the first label keeps the middle');
  eq(Math.abs(p1.x - p2.x) * 2 >= 2 * box.w + 4 || Math.abs(p1.y - p2.y) * 2 >= 2 * box.h + 2, true, 'labels do not overlap');
});

if (failures) {
  console.log(`\n${failures} test(s) failed`);
  process.exit(1);
}
console.log('\nall tests passed');
