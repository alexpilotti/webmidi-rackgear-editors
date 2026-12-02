// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// TypeScript wrapper around the AssemblyScript/WebAssembly MP-1 SysEx codec
// (assembly/index.ts, format in docs/SYSEX_FORMAT.md).

interface CodecExports {
  memory: WebAssembly.Memory;
  inPtr(): number;
  outPtr(): number;
  capacity(): number;
  lastCommand(): number;
  lastChannel(): number;
  isMp1(len: number): number;
  decode(len: number): number;
  encode(cmd: number, ch: number, n: number): number;
  BANK_LEN: WebAssembly.Global;
  PROGRAM_LEN: WebAssembly.Global;
}

export const PROGRAM_LEN = 11;
export const PROGRAMS = 128;
export const BANK_LEN = PROGRAMS * PROGRAM_LEN; // 1408
/** Address byte of the working register (the sound being heard) in 08/09 messages. */
export const WORKING = 0x7f;

export const CMD = {
  requestCurrent: 0x08,
  current: 0x09,
  requestAll: 0x0a,
  all: 0x0b,
} as const;

export const CURRENT_MESSAGE_LEN = 7 + 1 + PROGRAM_LEN; // 19
export const ALL_MESSAGE_LEN = 7 + BANK_LEN; // 1415

const ERRORS: Record<number, string> = {
  [-1]: 'message too short',
  [-2]: 'not an ADA MP-1 message (header F0 0D ch cmd 01 missing)',
  [-3]: 'missing F7 at end of message',
  [-4]: 'invalid data byte',
  [-5]: 'checksum error',
  [-6]: 'wrong length',
  [-7]: 'invalid channel byte',
};

export interface Decoded {
  command: number;
  /** 0-15, as found in the message. */
  channel: number;
  payload: Uint8Array;
}

export interface Codec {
  /** Whole SysEx message -> command, channel and payload (throws on error). */
  decode(message: Uint8Array): Decoded;
  /** Payload -> whole SysEx message with header, checksum and F7. */
  encode(command: number, channel: number, payload: Uint8Array | number[]): Uint8Array;
  /** True for any F0 0D … message (ADA's manufacturer ID). */
  isMp1(message: Uint8Array): boolean;
}

export function codecFromInstance(instance: WebAssembly.Instance): Codec {
  const x = instance.exports as unknown as CodecExports;
  if (x.BANK_LEN.value !== BANK_LEN || x.PROGRAM_LEN.value !== PROGRAM_LEN) {
    throw new Error('codec: wasm/TS size mismatch');
  }
  const load = (data: Uint8Array | number[]) => {
    if (data.length > x.capacity()) throw new Error(`codec: input too large (${data.length} bytes)`);
    new Uint8Array(x.memory.buffer, x.inPtr(), data.length).set(data);
  };
  const out = (n: number) => new Uint8Array(x.memory.buffer, x.outPtr(), n).slice();
  const fail = (n: number, what: string): never => {
    throw new Error(`${what}: ${ERRORS[n] ?? `error ${n}`}`);
  };

  return {
    decode(message) {
      load(message);
      const n = x.decode(message.length);
      if (n < 0) {
        const cmd = x.lastCommand();
        fail(n, cmd >= 0 ? `MP-1 message ${cmd.toString(16).padStart(2, '0').toUpperCase()}` : 'MP-1 message');
      }
      return { command: x.lastCommand(), channel: x.lastChannel(), payload: out(n) };
    },
    encode(command, channel, payload) {
      load(payload);
      const n = x.encode(command, channel, payload.length);
      if (n < 0) fail(n, 'encode');
      return out(n);
    },
    isMp1(message) {
      load(message.subarray(0, Math.min(message.length, 8)));
      return x.isMp1(message.length) === 1;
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
