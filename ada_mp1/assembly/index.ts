// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// ADA MP-1 (software 2.01) SysEx codec, compiled to WebAssembly with
// AssemblyScript. Format: see docs/SYSEX_FORMAT.md
//
//   F0 0D <channel> <command> 01 <payload…> <checksum> F7
//
// checksum = (-(sum of every byte after F0 up to the last payload byte)) & 0x7F,
// so all those bytes plus the checksum add up to a multiple of 128.
//
// decode(): IN = whole SysEx message -> OUT = payload, lastCommand()/lastChannel()
// encode(): IN = payload             -> OUT = whole SysEx message

const CAP: i32 = 4096;
const IN: usize = memory.data(CAP);
const OUT: usize = memory.data(CAP);

export const MANUFACTURER: i32 = 0x0d;
export const FORMAT: i32 = 0x01;
export const HEADER_LEN: i32 = 5; // F0 0D ch cmd 01
export const FRAME_LEN: i32 = HEADER_LEN + 2; // + checksum + F7

export const PROGRAM_LEN: i32 = 11;
export const PROGRAMS: i32 = 128;
export const BANK_LEN: i32 = PROGRAMS * PROGRAM_LEN; // 1408

export const CMD_REQUEST_CURRENT: i32 = 0x08;
export const CMD_CURRENT: i32 = 0x09;
export const CMD_REQUEST_ALL: i32 = 0x0a;
export const CMD_ALL: i32 = 0x0b;

// Error codes returned by decode() / encode() (negative).
export const ERR_SHORT: i32 = -1;
export const ERR_HEADER: i32 = -2;
export const ERR_EOX: i32 = -3;
export const ERR_DATA: i32 = -4;
export const ERR_CHECKSUM: i32 = -5;
export const ERR_LENGTH: i32 = -6;
export const ERR_CHANNEL: i32 = -7;

let command: i32 = -1;
let channel: i32 = -1;

export function inPtr(): usize {
  return IN;
}
export function outPtr(): usize {
  return OUT;
}
export function capacity(): i32 {
  return CAP;
}
/** Command byte of the last message decode() accepted (or got as far as the header). */
export function lastCommand(): i32 {
  return command;
}
/** Channel byte (0-15) of the last message decode() looked at. */
export function lastChannel(): i32 {
  return channel;
}

/** (-(sum of `len` bytes at ptr)) & 0x7F */
export function checksum(ptr: usize, len: i32): i32 {
  let s: i32 = 0;
  for (let i: i32 = 0; i < len; i++) s += <i32>load<u8>(ptr + <usize>i);
  return -s & 0x7f;
}

/** Payload length a command must carry, or -1 when any length is accepted. */
export function payloadLength(cmd: i32): i32 {
  if (cmd == CMD_CURRENT) return 1 + PROGRAM_LEN; // address (7F = working register) + program
  if (cmd == CMD_ALL) return BANK_LEN;
  if (cmd == CMD_REQUEST_CURRENT) return 1; // address
  if (cmd == CMD_REQUEST_ALL) return 0;
  return -1;
}

/** True when IN starts with F0 0D, i.e. the message is addressed to/from an ADA unit. */
export function isMp1(len: i32): i32 {
  if (len < 2) return 0;
  return load<u8>(IN) == 0xf0 && load<u8>(IN + 1) == <u8>MANUFACTURER ? 1 : 0;
}

export function decode(len: i32): i32 {
  command = -1;
  channel = -1;
  if (len < FRAME_LEN) return ERR_SHORT;
  if (!isMp1(len)) return ERR_HEADER;
  channel = <i32>load<u8>(IN + 2);
  command = <i32>load<u8>(IN + 3);
  if (channel > 0x0f) return ERR_CHANNEL;
  if (command > 0x7f || <i32>load<u8>(IN + 4) != FORMAT) return ERR_HEADER;
  if (load<u8>(IN + <usize>(len - 1)) != 0xf7) return ERR_EOX;
  const n = len - FRAME_LEN;
  const want = payloadLength(command);
  if (want >= 0 && n != want) return ERR_LENGTH;
  for (let i: i32 = 1; i < len - 1; i++) {
    if (load<u8>(IN + <usize>i) & 0x80) return ERR_DATA;
  }
  if (<i32>load<u8>(IN + <usize>(len - 2)) != checksum(IN + 1, len - 3)) return ERR_CHECKSUM;
  memory.copy(OUT, IN + <usize>HEADER_LEN, <usize>n);
  return n;
}

/** Frame the `n`-byte payload in IN as command `cmd` on channel `ch`. Returns the message length. */
export function encode(cmd: i32, ch: i32, n: i32): i32 {
  if (ch < 0 || ch > 0x0f) return ERR_CHANNEL;
  if (cmd < 0 || cmd > 0x7f) return ERR_HEADER;
  const want = payloadLength(cmd);
  if (n < 0 || n + FRAME_LEN > CAP || (want >= 0 && n != want)) return ERR_LENGTH;
  store<u8>(OUT, 0xf0);
  store<u8>(OUT + 1, <u8>MANUFACTURER);
  store<u8>(OUT + 2, <u8>ch);
  store<u8>(OUT + 3, <u8>cmd);
  store<u8>(OUT + 4, <u8>FORMAT);
  for (let i: i32 = 0; i < n; i++) {
    store<u8>(OUT + <usize>(HEADER_LEN + i), load<u8>(IN + <usize>i) & 0x7f);
  }
  store<u8>(OUT + <usize>(HEADER_LEN + n), <u8>checksum(OUT + 1, HEADER_LEN - 1 + n));
  store<u8>(OUT + <usize>(HEADER_LEN + n + 1), 0xf7);
  return n + FRAME_LEN;
}
