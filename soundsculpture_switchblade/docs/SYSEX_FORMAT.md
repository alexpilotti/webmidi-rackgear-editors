# Sound Sculpture Switchblade SysEx format

The Switchblade 8B owner's manual (document OM8B0905, pp.18–20, "Sequencer
Control") documents only the **remote** commands: clear matrix, enter/delete
patch, exit remote, anti-zippering and relays. It says nothing about reading or
writing presets, names or setup, and the BACKUP SAVE dump has no published
layout.

Everything else below was recovered by static analysis of Sound Sculpture's
own editor, **BladeEdit 4.04** (`BladeEdit404Setup.msi`, 2023 build, a native
32-bit Delphi program). The installer was unpacked without being run (OLE
streams → CAB → `BladeEdit.exe`), the code section was disassembled with
Capstone, and Delphi's published method names (`PollClick`, `Upload1Click`,
`MidiInput1MidiInput`, …) were used as landmarks. Each finding cites the
virtual address (VA) it comes from.

BladeEdit is a reliable witness of what the units accept, but the readings
of the code are ours. Reads and `0A` byte writes have since been checked on a
real 8B (see "Results from a real 8B").

## Models

BladeEdit handles six models. Its internal model code (global `0x7D77AC`) and
the byte the unit returns to a poll:

| Model | BladeEdit code | Poll reply byte | Source |
|---|---|---|---|
| Switchblade 8B | 1 | `03` | `DevSel8BClick` `0x403D6F`; reply `0x41C10B` |
| Switchblade 8 | 2 | `02` | `0x403E1F`; `0x41C096` |
| Switchblade 16 | 3 | — | `0x403F7F` |
| Switchblade SS | 4 | — | `0x403ECF` |
| Switchblade GL | 5 | `05` (and `01` → code 0, older GL) | `0x41BF96`–`0x41BFC5` |
| Switchblade 8F | 6 | `06` | `0x40402F`; `0x41C005` |
| Switchblade ET | 11 | `0B` | `0x403CBF`; `0x41C054` |
| (code 7) | 7 | `07` | `0x41C13F` |

The 8, 8B and GL share one preset layout (the "8B family" below); the GL's setup has the same fields at other offsets.
The 8F and ET use larger presets and their own setup maps; they are sketched
at the end.

## Framing

Host → unit (sender `0x41E524`):

```
F0 00 01 18 id  body…  F7
```

- **Manufacturer ID:** `00 01 18`.
- **Unit ID:** `0x20 | (channel − 1)` (`0x41E5A8`–`0x41E5AF`). The
  Switchblade 16 alone uses `channel − 1` without the `0x20`
  (`0x41E56D`–`0x41E583`). With no channel set BladeEdit sends `0x30`
  (`0x10` for the 16).
- **Pacing:** BladeEdit sends long messages in 61-byte pieces 20 ms apart
  (`0x41E601`, `0x41E770`).

Unit → host replies use the same header. The byte after the unit ID is an
ASCII letter naming the reply (dispatcher `0x41AD50`):

```
F0 00 01 18 id  letter  data…  F7
```

The low nibble of the reply's unit ID is the unit's channel − 1 (`0x41BFD8`).

### Nibble encodings

Data travels as 4-bit nibbles. The order differs between messages:

| Where | Order |
|---|---|
| Addresses in `09` / `0A` | 4 nibbles, **low first** (`0x435E4B`–`0x435E86`) |
| Data byte in `0A` | 2 nibbles, **low first** (`0x430A5C`–`0x430A91`) |
| Counts and addresses in `10` / `11` | **high first** (`0x435DB4`–`0x435DEF`, `0x430817`–`0x43085E`) |
| Data in `11` | 2 nibbles per byte, **high first** (`0x4308C0`–`0x4308F7`) |
| Data in an `I` reply | **low first** (`0x41B4D1`–`0x41B505`) |
| Data in a `P` reply | **high first** (`0x41B618`–`0x41B64F`) |

## Commands (host → unit)

| Body | Meaning | Reply | Source |
|---|---|---|---|
| `01` | Clear matrix | — | manual p.18 |
| `02 in out cc` | Enter patch (cc 0–15 log, 32–47 linear) | — | manual p.18 |
| `03 in out` | Delete patch | — | manual p.19 |
| `04 pp` | Exit remote to preset pp + 1 (BladeEdit's "Local") | — | manual p.19; `Local1Click` `0x43A22B` |
| `05 in out cc` | Enter patch with reverse slope | — | manual p.19 |
| `06` / `07` | Anti-zippering off / on | — | manual p.19–20 |
| `09 a0 a1 a2 a3` | **Read one byte** at address *a* | `I` | `0x435E41` |
| `0A a0 a1 a2 a3 d0 d1` | **Write one byte** | none; BladeEdit reads it back with `09` | `0x4309DB`–`0x430AA6` |
| `0C` | **Poll** | `L` | `0x43205F` |
| `0D rr` | Relays: bit 0 = relay 1, bit 1 = relay 2 | — | manual p.20; `0x43BEC5` |
| `10 n3 n2 n1 n0 a3 a2 a1 a0` | **Read n bytes** (n ≤ 64) at *a* | `P` | `0x435D4E`–`0x435E21` |
| `11 n1 n0 a3 a2 a1 a0 (h l)×n` | **Write n bytes** (n ≤ 64) | none; read back with `10` | `0x430817`–`0x4309AC` |
| `12` | **Revision** | `R` | `0x43323A` |

`0B`, `0E`, `0F`, `13`, `17`, `18`, `3E` and `3F` are also sent. They belong
to the 16, 8F, ET and firmware update paths, and are not used for the 8B
family. `3E`/`3F` (with the magic `6C 2B 3C 4D`, `0x4451A5`) look like
firmware upload and must never be sent by this editor.

BladeEdit waits 30 ms after a byte write before reading it back
(`0x430A9F`), and arms a 2 s reply timeout for every request (`0x7D0` into
the timer at `0x435E9F`).

## Replies (unit → host)

| Letter | Body | Meaning | Source |
|---|---|---|---|
| `L` (`4C`) | `mm` | Poll answer; `mm` = model (table above) | `0x41BF56` |
| `R` (`52`) | `vv …` | Revision. On the 8B family `vv` is the minor version: 38 (`0x26`) or later enables block reads, 41 (`0x29`) or later a newer write path. The 8F answers an ASCII digit at the 4th data byte | `0x41BACA`–`0x41BB1B`, `0x41BA09` |
| `I` (`49`) | `lo hi` | One byte, from `09` | `0x41B3A4`, `0x41B4C5` |
| `P` (`50`) | `(h l)×n` | n bytes, from `10` | `0x41B593`, `0x41B618` |
| `H` (`48`), `N` (`4E`) | — | Seen while BladeEdit steps through setup reads; treated as "carry on". Meaning unconfirmed | `0x41BECC`, `0x41BF0A` |
| `W` (`57`) | `vv` | Controller position (for the ▲/▼ display) | `0x41B1A6` |
| `V` (`56`) | — | ET only | `0x41B2D5` |
| `7F`, `7E`, `7D` | — | MIDI loop test echoes | `0x434E59` |

BladeEdit asks for the revision right after a poll. If the 8B family reports
less than 38, it reads everything a byte at a time with `09`.

## Memory map (8B family)

| Address | Size | Content | Source |
|---|---|---|---|
| `0x8000 + 99·k` | 99 bytes | Preset k + 1 | `0x435D84` (`imul 0x63`, `add 0x8000`) |
| `0x9D0F` | 741 bytes | Setup (8 / 8B) | `0x433CDF`; size `0x2E5` at `0x433D6E` |
| `0xBBA0` | 816 bytes | Setup (GL) | `0x433CD3`; size `0x330` at `0x433D62` |

With block reads, a preset is read as 64 + 35 bytes (`0x435D72`, `0x435D93`)
and the 8B setup as eleven 64-byte blocks and one of 37 (`0x4340D9`,
`0x4340EC`).

The 8B's 75 presets (manual p.19: "presets 1–75") end at `0x9D01`, 14 bytes
before the setup. BladeEdit also shows an "SB-8B(125)" variant; its map is not
known.

## Preset (99 bytes, 8B family)

From the decoder at `0x43784F` and the compare routine at `0x436122`.

| Offset | Content |
|---|---|
| `0x00`–`0x3F` | 32 patch slots × 2 bytes |
| `0x40` | Preset-wide byte, stored as-is (`0x438438`). The relay states: bit 0 relay 1, bit 1 relay 2, as in `0D`. Confirmed on a real 8B (see below) |
| `0x41`–`0x50` | Program change sent to the device on output 1–16 (`0x43859E`; the 8B uses the first 8). BladeEdit's "none" is `0xFF` (`0x438462`) |
| `0x51`–`0x5C` | Name, 12 ASCII characters, space padded (`0x43645E`–`0x4364BF`) |
| `0x5D` | Autosweep time; 0 is read as 1 (`0x43897C`–`0x4389A1`) |
| `0x5E` | Autosweep type 0–3: OFF, SMOOTH SWEEP, MULTI PAN, ONE SHOT; > 3 is read as 0 (`0x4389A8`–`0x4389CF`) |
| `0x5F`–`0x62` | Controller bits: bit *s* mod 8 of byte `0x5F + s/8` set = slot *s* on ▲, clear = ▼ (`0x4378E6`–`0x437950`) |

### Patch slot

| Byte | Low nibble | High nibble |
|---|---|---|
| `2s` | Start gain | End gain |
| `2s + 1` | Input jack (0 = IN 1) | Output jack (0 = OUT 1) |

- **Empty slot:** byte `2s` is 0 (`0x437854`).
- **Fixed gain:** start = end. The controller bit is then ignored
  (`0x4378CB`).
- **Gain codes** (table at `0x7D8028`, used by `0x4176BC`):

| Code | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| dB | OFF | −48 | −42 | −36 | −33 | −30 | −27 | −24 | −21 | −18 | −15 | −12 | −9 | −6 | −3 | 0 |

On the 16 and SS the same codes read 6 dB higher (`0x417752`). The 8F and ET
store `dB + 49` in a full byte (`0x41771D`).

## Setup (741 bytes, 8 / 8B)

From the parser at `0x4344B8`–`0x434BDD`. Offsets are from `0x9D0F`.

| Offset | Content |
|---|---|
| 0 | Relay types (SETUP → CONTROL OUTPUT CONFIGURATION): bit 0 relay 1, bit 1 relay 2; set = P (pulse), clear = S (steady). Not read by BladeEdit; found on a real 8B (see below) |
| 1–64 | Input names IN 1–8, 8 characters each (`0x434563`) |
| 65–128 | Reserved for inputs 9–16; skipped (`0x434612`) |
| 129–192 | Output names OUT 1–8 |
| 193–256 | Reserved for outputs 9–16 |
| 257–272 | MIDI channel of the device on output 1–16: `0xFF` = none, else channel − 1 in the low nibble (`0x434AF8`–`0x434B30`) |
| 278 | ▼ controller CC number (BladeEdit default 7, `0x405BF3`, `0x405C13`) |
| 279 | ▲ controller CC number (default 0) |
| 280–281 | Remote-adjust ("final output") flags, one bit per output, bit 0 first (`0x434B94`–`0x434BDB`) |
| 282–704 | Not read by BladeEdit. Presumably the Preset Manager (20 banks × 10 items), BAL/CUT, switch time and the unit's own channel. Byte 282 went `00` → `03` on the first visit to CONTROL OUTPUT CONFIGURATION and stayed there (perhaps the last SETUP menu shown, counted from 0) |
| 705–720 | Smart Insert, two nibbles per entry (`0x4348AA`) |
| 721–736 | Smart Insert CC numbers, 7 bits (`0x43490B`) |
| 737–740 | Smart Insert types, four 2-bit fields per byte (`0x434812`) |

## Setup (816 bytes, GL)

BladeEdit reads it with the same routine at other offsets. Offsets are from
`0xBBA0`; the names, channels and controllers were checked on a real GL's read
(see below).

| Offset | Content |
|---|---|
| `0x00`–`0x6F` | Not read by BladeEdit, not decoded. Kept as read |
| `0x6F` | Perhaps the relay types (on the 8B they sit just before the input names), not confirmed |
| `0x70`–`0xEF` | Input names IN 1–16, 8 characters each |
| `0xF0`–`0x16F` | Output names OUT 1–16 |
| `0x170`–`0x17F` | MIDI channel of the device on output 1–16 (`FF` = none) |
| `0x185` | ▼ controller CC number |
| `0x186` | ▲ controller CC number |
| `0x187`–`0x188` | Remote-adjust flags, one bit per output |
| `0x189`– | Not read by BladeEdit. Kept as read |

When BladeEdit writes names it sends zero bytes as spaces (`0x430895`).

## Reading and writing (BladeEdit's sequence)

1. **Poll** channels 1–16 with `0C`; note each `L` reply's model and channel.
2. **Revision:** `12` → `R`.
3. **Setup:** `10` block reads from the setup base (or `09` per byte on
   firmware < 6.38).
4. **Presets:** `10` reads of 64 + 35 bytes at `0x8000 + 99·k`.
5. **Writing** a preset: `11` blocks to the same addresses, each read back
   with `10` and compared. On older firmware, `0A` per byte with a `09`
   read-back.
6. **Leave:** `04 pp` returns the unit to PLAY at preset pp + 1.

The manual says the unit only answers SysEx in PLAY or REMOTE mode
(p.18). Memory Protect and similar locks are not mentioned.

## 8F and ET (sketch)

- **Presets:** 127 bytes (8F) at `127·k`, 199 bytes (ET) at `199·k`
  (`0x435B97`–`0x435C7F`). Patch slots are 4 bytes; 16 slots on the 8F, 32
  on the ET (`0x43737F`–`0x4373FA`). Names at `0x41` (8F) and `0x81` (ET).
- **Setup:** `0x3C43` (8F, 17 × 64 + 13 bytes) and `0xEC43` (ET, 14 × 64 + 53
  bytes) (`0x433C9B`, `0x433CB2`).

These need their own decoding before the editor can support them.

The 8F manual (`Switchblade_8F_Manual.pdf`, document OMSB8F_130615) agrees
with BladeEdit's 16 slots: "Maximum simultaneous connections 16" (p.27). It
also gives 8 × 8 jacks, 2 relays, 3 autosweep LFOs, 8 controllers per preset
and a USB port that takes the same commands as MIDI. It gives no preset count.
For the full command set it points to a separate Sound Sculpture document,
"Switchblade System Exclusive Command Set" (p.25), once on
soundsculpture.com/support/downloads.htm. That site is gone and no copy has
been found; it would replace much of the reverse engineering here.

## Results from a real 8B

`tools/sysex-test.html` is a standalone, read-only page. It sends only `0C`,
`12`, `09`, `10` and `04`, decodes the setup and presets with the layout
above, and saves the log, the raw replies and a memory image of
`0x8000`–`0x9FF3`. (It now also reads the GL, 8F and ET, using the maps
above for each model.) The user's 8B was read with it; the files are in
`samples/`:

- `switchblade-8b-read-log.txt`: the session log and the decoded view
- `switchblade-8b-replies.syx`: every message received
- `switchblade-8b-8000-9ff3.bin`: the memory image (the 14 bytes at
  `0x9D01`–`0x9D0E` were not read and are zero)

What it showed:

- **Poll:** only channel 1 answered, `L 03` (8B).
- **Revision:** `R 26`, i.e. 38. Block reads (`10`) work; the newer write
  path (≥ 41) is not available, so writes use the older path.
- **Echo:** every message sent comes back unchanged before the reply, on all
  16 channels, including channels the unit does not answer on. The unit's
  MIDI out (or the interface) echoes its input. An echo has a command byte
  (< `0x40`) where a reply has its letter, so readers must skip it.
- **Timing:** a `P` reply to a 64-byte `10` read arrives about 50 ms after
  the request; the setup and all 75 presets read in about 9 s, with no
  retries.
- **Setup layout confirmed:** byte 0 = `00`; input names at 1 (`IN1`,
  `IN2`, then blank), output names at 129 (`OUT1`, `OUT2`); output channels
  257–272 all `FF`; ▼ CC 7 at 278 and ▲ CC 0 at 279, as BladeEdit's
  defaults; remote-adjust bits 280–281 zero. Undecoded: 276 = `01`; 285–288
  `FF`; 289–306 `01` × 18; 714 onwards `FF`.
- **Preset layout confirmed** on presets 2–75: empty slots, byte `0x40`
  `00`, program changes `FF` × 16, name `NOT NAMED nn` at `0x51`, sweep time
  `01`, type `00`, ▲ bits zero.
- **Preset 1 is odd:** named `NONAME`, slot 0 empty, slots 1–15 `FF FF`
  (IN 16 → OUT 16, which an 8B doesn't have), slots 16–17 empty, slots 18–31
  `20 20`, byte `0x40` = `20`. It looks like spaces and `FF` fill written over
  the slot area, not a real patch. What the unit does on preset 1 is
  unknown.
- **Writes:** the editor's `0A` byte writes, each read back with `09`,
  work on this unit (reported by the user).
- **Relay types (S/P):** three reads, saved with the editor, of the unit set
  to `1S 2S`, `1P 2S` and `1P 2P` in CONTROL OUTPUT CONFIGURATION
  (`samples/switchblade-8b-relays-*.syx`). Setup byte 0 went `00` → `01` →
  `03`: one bit per relay, set for P. Byte 282 also went `00` → `03` on the
  first change only, and nothing else changed. On the unit the menu reads
  `RELAY TYPES` over `1P  2P` (user's photo); the manual calls it CONTROL
  OUTPUT CONFIGURATION. Writing byte 0 from the editor changes the types
  shown on the unit (checked by the user).
- **Relay states:** byte `0x40` of a preset holds them, bit 0 relay 1 and
  bit 1 relay 2. Relays switched in the editor's list and written with `0A`
  follow the preset in PLAY on the unit (checked by the user). The unit
  doesn't switch them in the programming menus.

## Results from a GL and an 8F

A GL and an 8F were polled and read once with the test page. The reads
belong to their owner and are not in the repository; only these findings
are kept.

- Both echo every message, like the 8B.
- The GL answers the poll with `05`, and the 8F with `06`: the codes in the
  table above.

**GL** (revision reply `26` = 38):

- Block reads (`10`) work. The image `0x8000`–`0xBECF` was read in seconds.
- **125 presets** of 99 bytes from `0x8000` (to `0xB056`); `0xB057`–`0xBB9F`
  holds only `00` and `FF`.
- **The 8B's preset layout holds**, with 16 jacks in the slot nibbles: the
  patches in the presets read made sense as the owner's rack. Empty presets
  are named `NO NAME nnn`, as on the 8B.
- **The setup** decodes at the offsets above (jack names, output channels,
  controllers).

**8F** (revision reply `32 2E 33 38`, ASCII "2.38", unlike the 8B's single
byte):

- **No answer to block reads** (`10`): `0x0000`–`0x408F` was read with `09`,
  a byte at a time (about 12 minutes). `09` replies come as `I lo hi` like
  the 8B's.
- **121 presets of 127 bytes from 0** (BladeEdit's map): the name is at
  `0x41`, 12 characters (empty ones are `NO NAME n`). `0x4E`–`0x58` read
  `64 00 xx 00 64 00 xx 00 64 00 xx` on every preset, then `FF` × 24 and
  zeros.
- **Patch slots look like 4 bytes** from `0x00`: `g1 g2 jj 00`, where `jj`
  is the output (high nibble) and input (low nibble), as on the 8B, and
  `g1 g2` probably hold the gains (the 8F stores dB + 49 per BladeEdit; `0x31`
  = 49 = 0 dB was seen). Not confirmed.
- The setup (1101 bytes at `0x3C43`) is not decoded.

## Open questions for hardware

- What does preset 1 (`NONAME`) do on the unit, and how does the front
  panel show it?
- Writes: `0A` per byte works on the 8B (revision 38); `11` block writes
  (revision 41 or later) have not been sent to a unit.
- Program change "none": `0xFF` on every empty preset; still to check
  against a preset with a program change set.
- Autosweep time code → milliseconds.
- GL: where the relay types (S / P) are (`0x6F`?), and whether GLs with 75
  presets use the same map.
- 8F: the slot layout (which byte is which gain), and a read where the
  presets are described.
- Setup bytes 276 and 282–704. Byte 282 = `03` after visiting CONTROL OUTPUT
  CONFIGURATION: what does it hold?
- Patch encoding on real patches: the user's unit holds none yet, so a few
  presets with known patches, gains, ▲/▼ and autosweep are needed.
- Is the BACKUP SAVE dump (SETUP → BACKUP FUNCTIONS) the same memory image,
  and how is it framed?
