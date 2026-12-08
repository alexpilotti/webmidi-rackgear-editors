// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// TypeScript wrapper around the AssemblyScript/WebAssembly Switchblade SysEx
// codec (assembly/index.ts, format in docs/SYSEX_FORMAT.md).

import { modelByCode, SB8B, SBGL, type ModelSpec } from './model.ts';

interface CodecExports {
  memory: WebAssembly.Memory;
  inPtr(): number;
  outPtr(): number;
  capacity(): number;
  lastKind(): number;
  lastId(): number;
  lastAddress(): number;
  lastCount(): number;
  isSwitchblade(len: number): number;
  frame(id: number, n: number): number;
  readByte(id: number, a: number): number;
  readBlock(id: number, a: number, n: number): number;
  writeByte(id: number, a: number, v: number): number;
  writeBlock(id: number, a: number, n: number): number;
  parse(len: number): number;
  MAX_BLOCK: WebAssembly.Global;
}

export const MAX_BLOCK = 64;

/** Command bytes (host → unit). Only these are ever built by the editor. */
export const CMD = {
  exitRemote: 0x04,
  readByte: 0x09,
  writeByte: 0x0a,
  poll: 0x0c,
  readBlock: 0x10,
  writeBlock: 0x11,
  revision: 0x12,
} as const;

/** Reply letters (unit → host). */
export const REPLY = {
  poll: 0x4c, // L
  revision: 0x52, // R
  byte: 0x49, // I
  block: 0x50, // P
} as const;

/** Unit ID byte for a channel 0-15 (8B family: 0x20 | channel). */
export const unitId = (channel: number) => 0x20 | (channel & 0x0f);

const ERRORS: Record<number, string> = {
  [-1]: 'message too short',
  [-2]: 'not a Switchblade message (header F0 00 01 18 missing)',
  [-3]: 'missing F7 at end of message',
  [-4]: 'invalid data byte',
  [-6]: 'wrong length',
  [-7]: 'invalid address, count or value',
};

export interface Parsed {
  /** Unit ID byte. */
  id: number;
  /** Command byte (< 0x40: sent by a host, or echoed) or reply letter. */
  kind: number;
  /** Address of a 09 / 0A / 10 / 11 message, else -1. */
  address: number;
  /** Count of a 10 / 11 message, else -1. */
  count: number;
  data: Uint8Array;
}

export interface Codec {
  isSwitchblade(message: Uint8Array): boolean;
  /** Throws on a malformed message. */
  parse(message: Uint8Array): Parsed;
  /** A message with no data: poll, revision, exit remote… */
  command(id: number, body: number[]): Uint8Array;
  readByte(id: number, address: number): Uint8Array;
  readBlock(id: number, address: number, n: number): Uint8Array;
  writeByte(id: number, address: number, value: number): Uint8Array;
  writeBlock(id: number, address: number, data: Uint8Array): Uint8Array;
}

/** True for a message whose kind byte is a command, i.e. a host's message or an echo of one. */
export const isCommand = (p: Parsed) => p.kind < 0x40;

export function codecFromInstance(instance: WebAssembly.Instance): Codec {
  const x = instance.exports as unknown as CodecExports;
  if (x.MAX_BLOCK.value !== MAX_BLOCK) throw new Error('codec: wasm/TS size mismatch');
  const load = (data: Uint8Array | number[]) => {
    if (data.length > x.capacity()) throw new Error(`codec: input too large (${data.length} bytes)`);
    new Uint8Array(x.memory.buffer, x.inPtr(), data.length).set(data);
  };
  const out = (n: number, what: string) => {
    if (n < 0) throw new Error(`${what}: ${ERRORS[n] ?? `error ${n}`}`);
    return new Uint8Array(x.memory.buffer, x.outPtr(), n).slice();
  };

  return {
    isSwitchblade(m) {
      load(m.subarray(0, Math.min(m.length, 8)));
      return x.isSwitchblade(m.length) === 1;
    },
    parse(m) {
      load(m);
      const n = x.parse(m.length);
      const data = out(n, 'Switchblade message');
      return { id: x.lastId(), kind: x.lastKind(), address: x.lastAddress(), count: x.lastCount(), data };
    },
    command(id, body) {
      load(body);
      return out(x.frame(id, body.length), 'command');
    },
    readByte(id, a) {
      return out(x.readByte(id, a), 'read byte');
    },
    readBlock(id, a, n) {
      return out(x.readBlock(id, a, n), 'read block');
    },
    writeByte(id, a, v) {
      return out(x.writeByte(id, a, v), 'write byte');
    },
    writeBlock(id, a, data) {
      load(data);
      return out(x.writeBlock(id, a, data.length), 'write block');
    },
  };
}

export async function loadCodec(url: string): Promise<Codec> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ${url}: ${res.status}`);
  const { instance } = await WebAssembly.instantiate(await res.arrayBuffer(), {});
  return codecFromInstance(instance);
}

/** Split a byte stream (e.g. a .syx file) into individual F0..F7 messages. */
export function splitSysex(bytes: Uint8Array): Uint8Array[] {
  const msgs: Uint8Array[] = [];
  let start = -1;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0xf0) start = i;
    else if (bytes[i] === 0xf7 && start >= 0) {
      msgs.push(bytes.slice(start, i + 1));
      start = -1;
    }
  }
  return msgs;
}

/**
 * The model a file's memory belongs to: the poll reply in it (the test page's replies file),
 * else the addresses: only the GL has memory from its setup at 0xBBA0 on. Otherwise the 8B.
 */
export function fileModel(msgs: Parsed[]): ModelSpec {
  const poll = msgs.find((d) => d.kind === REPLY.poll && d.data.length);
  const m = poll ? modelByCode(poll.data[0]) : null;
  if (m?.supported) return m;
  const addrs = msgs.filter((d) => d.kind === CMD.writeBlock || d.kind === CMD.writeByte || d.kind === CMD.readBlock || d.kind === CMD.readByte).map((d) => d.address);
  return addrs.some((a) => a >= SBGL.setupBase) ? SBGL : SB8B;
}
