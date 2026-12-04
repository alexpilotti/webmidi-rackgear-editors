// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sound Sculpture Switchblade SysEx codec, compiled to WebAssembly with
// AssemblyScript. Format: see docs/SYSEX_FORMAT.md
//
//   F0 00 01 18 <id> <body…> F7
//
// <id> is 0x20 | (channel − 1) on the 8B family. Host → unit bodies start with
// a command byte (< 0x40); unit → host bodies start with an ASCII letter
// (`L`, `R`, `I`, `P`, …). Data travels as 4-bit nibbles, low or high nibble
// first depending on the message.
//
// Builders write a whole message into OUT and return its length.
// parse(): IN = whole message -> OUT = decoded data bytes; lastKind(),
// lastId(), lastAddress() and lastCount() describe it.

const CAP: i32 = 1024;
const IN: usize = memory.data(CAP);
const OUT: usize = memory.data(CAP);

export const HEADER_LEN: i32 = 5; // F0 00 01 18 id
export const MAX_BLOCK: i32 = 64;

export const CMD_READ_BYTE: i32 = 0x09;
export const CMD_WRITE_BYTE: i32 = 0x0a;
export const CMD_READ_BLOCK: i32 = 0x10;
export const CMD_WRITE_BLOCK: i32 = 0x11;

export const ERR_SHORT: i32 = -1;
export const ERR_HEADER: i32 = -2;
export const ERR_EOX: i32 = -3;
export const ERR_DATA: i32 = -4;
export const ERR_LENGTH: i32 = -6;
export const ERR_ARG: i32 = -7;

let kind: i32 = -1;
let unitId: i32 = -1;
let address: i32 = -1;
let count: i32 = -1;

export function inPtr(): usize {
  return IN;
}
export function outPtr(): usize {
  return OUT;
}
export function capacity(): i32 {
  return CAP;
}
/** Byte after the unit ID: a command (< 0x40, host → unit) or a reply letter. */
export function lastKind(): i32 {
  return kind;
}
export function lastId(): i32 {
  return unitId;
}
/** Address of the last 09 / 0A / 10 / 11 message parsed, else -1. */
export function lastAddress(): i32 {
  return address;
}
/** Byte count of the last 10 / 11 message parsed, else -1. */
export function lastCount(): i32 {
  return count;
}

/** True when IN starts with F0 00 01 18 (Sound Sculpture's manufacturer ID). */
export function isSwitchblade(len: i32): i32 {
  if (len < 4) return 0;
  return load<u8>(IN) == 0xf0 && load<u8>(IN + 1) == 0x00 && load<u8>(IN + 2) == 0x01 && load<u8>(IN + 3) == 0x18 ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Builders

let w: i32 = 0;
function begin(id: i32, cmd: i32): void {
  store<u8>(OUT, 0xf0);
  store<u8>(OUT + 1, 0x00);
  store<u8>(OUT + 2, 0x01);
  store<u8>(OUT + 3, 0x18);
  store<u8>(OUT + 4, <u8>(id & 0x7f));
  store<u8>(OUT + 5, <u8>cmd);
  w = 6;
}
function put(b: i32): void {
  store<u8>(OUT + <usize>w, <u8>(b & 0x7f));
  w++;
}
function end(): i32 {
  store<u8>(OUT + <usize>w, 0xf7);
  return w + 1;
}
function okAddress(a: i32): bool {
  return a >= 0 && a <= 0xffff;
}

/** Any body (IN, n bytes) framed for unit `id`. */
export function frame(id: i32, n: i32): i32 {
  if (n < 1 || n + HEADER_LEN + 1 > CAP) return ERR_LENGTH;
  begin(id, load<u8>(IN));
  for (let i: i32 = 1; i < n; i++) put(load<u8>(IN + <usize>i));
  return end();
}

/** 09 a0 a1 a2 a3: read one byte (address nibbles low first). Reply `I`. */
export function readByte(id: i32, a: i32): i32 {
  if (!okAddress(a)) return ERR_ARG;
  begin(id, CMD_READ_BYTE);
  for (let s: i32 = 0; s < 16; s += 4) put((a >> s) & 0xf);
  return end();
}

/** 10 n3 n2 n1 n0 a3 a2 a1 a0: read n ≤ 64 bytes (high nibble first). Reply `P`. */
export function readBlock(id: i32, a: i32, n: i32): i32 {
  if (!okAddress(a) || n < 1 || n > MAX_BLOCK) return ERR_ARG;
  begin(id, CMD_READ_BLOCK);
  for (let s: i32 = 12; s >= 0; s -= 4) put((n >> s) & 0xf);
  for (let s: i32 = 12; s >= 0; s -= 4) put((a >> s) & 0xf);
  return end();
}

/** 0A a0 a1 a2 a3 d0 d1: write one byte (all nibbles low first). No reply. */
export function writeByte(id: i32, a: i32, v: i32): i32 {
  if (!okAddress(a) || v < 0 || v > 0xff) return ERR_ARG;
  begin(id, CMD_WRITE_BYTE);
  for (let s: i32 = 0; s < 16; s += 4) put((a >> s) & 0xf);
  put(v & 0xf);
  put(v >> 4);
  return end();
}

/** 11 n1 n0 a3 a2 a1 a0 (h l)×n: write the n ≤ 64 bytes in IN (high nibble first). No reply. */
export function writeBlock(id: i32, a: i32, n: i32): i32 {
  if (!okAddress(a) || n < 1 || n > MAX_BLOCK) return ERR_ARG;
  begin(id, CMD_WRITE_BLOCK);
  put(n >> 4);
  put(n & 0xf);
  for (let s: i32 = 12; s >= 0; s -= 4) put((a >> s) & 0xf);
  for (let i: i32 = 0; i < n; i++) {
    const v = <i32>load<u8>(IN + <usize>i);
    put(v >> 4);
    put(v & 0xf);
  }
  return end();
}

// ---------------------------------------------------------------------------
// Parser

function nib(i: i32): i32 {
  return <i32>load<u8>(IN + <usize>i);
}
/** n nibbles from position i, high first; -1 when one is not a nibble. */
function hiFirst(i: i32, n: i32): i32 {
  let v: i32 = 0;
  for (let k: i32 = 0; k < n; k++) {
    const d = nib(i + k);
    if (d > 0xf) return -1;
    v = (v << 4) | d;
  }
  return v;
}
function loFirst(i: i32, n: i32): i32 {
  let v: i32 = 0;
  for (let k: i32 = n - 1; k >= 0; k--) {
    const d = nib(i + k);
    if (d > 0xf) return -1;
    v = (v << 4) | d;
  }
  return v;
}

/**
 * Parse a whole message. Returns the number of data bytes written to OUT:
 *  - `P` reply: the bytes (pairs, high nibble first)
 *  - `I` reply: one byte (low nibble first)
 *  - 0A: the byte written; 11: the bytes written; 09 / 10: none
 *  - anything else: the raw body after the kind byte
 */
export function parse(len: i32): i32 {
  kind = -1;
  unitId = -1;
  address = -1;
  count = -1;
  if (len < HEADER_LEN + 2) return ERR_SHORT;
  if (!isSwitchblade(len)) return ERR_HEADER;
  if (load<u8>(IN + <usize>(len - 1)) != 0xf7) return ERR_EOX;
  for (let i: i32 = 1; i < len - 1; i++) {
    if (load<u8>(IN + <usize>i) & 0x80) return ERR_DATA;
  }
  unitId = nib(4);
  kind = nib(5);
  const body = 6;
  const n = len - 1 - body; // bytes between the kind byte and F7

  if (kind == 0x50) { // 'P'
    if (n & 1) return ERR_LENGTH;
    for (let i: i32 = 0; i < n / 2; i++) {
      const v = hiFirst(body + 2 * i, 2);
      if (v < 0) return ERR_DATA;
      store<u8>(OUT + <usize>i, <u8>v);
    }
    return n / 2;
  }
  if (kind == 0x49) { // 'I'
    if (n != 2) return ERR_LENGTH;
    const v = loFirst(body, 2);
    if (v < 0) return ERR_DATA;
    store<u8>(OUT, <u8>v);
    return 1;
  }
  if (kind == CMD_READ_BYTE) {
    if (n != 4) return ERR_LENGTH;
    address = loFirst(body, 4);
    return address < 0 ? ERR_DATA : 0;
  }
  if (kind == CMD_WRITE_BYTE) {
    if (n != 6) return ERR_LENGTH;
    address = loFirst(body, 4);
    const v = loFirst(body + 4, 2);
    if (address < 0 || v < 0) return ERR_DATA;
    store<u8>(OUT, <u8>v);
    return 1;
  }
  if (kind == CMD_READ_BLOCK) {
    if (n != 8) return ERR_LENGTH;
    count = hiFirst(body, 4);
    address = hiFirst(body + 4, 4);
    return count < 0 || address < 0 ? ERR_DATA : 0;
  }
  if (kind == CMD_WRITE_BLOCK) {
    if (n < 6) return ERR_LENGTH;
    count = hiFirst(body, 2);
    address = hiFirst(body + 2, 4);
    if (count < 0 || address < 0) return ERR_DATA;
    if (n != 6 + 2 * count) return ERR_LENGTH;
    for (let i: i32 = 0; i < count; i++) {
      const v = hiFirst(body + 6 + 2 * i, 2);
      if (v < 0) return ERR_DATA;
      store<u8>(OUT + <usize>i, <u8>v);
    }
    return count;
  }
  memory.copy(OUT, IN + <usize>body, <usize>n);
  return n;
}
