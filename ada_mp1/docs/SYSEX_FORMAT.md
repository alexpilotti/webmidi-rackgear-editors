# ADA MP-1 SysEx format (software 2.01)

What the editor relies on, and where each fact comes from. The v1 manual
(`ADA-MP1-manual-version-1.pdf`, §10) documents an older layout that software
2.01 does not answer; everything below was confirmed against a real MP-1 with
the 2.01 EPROM (`samples/`).

## Frame

```
F0 0D <ch> <cmd> 01 <payload…> <ck> F7
```

| Byte | Meaning |
|---|---|
| `0D` | ADA's manufacturer ID |
| `ch` | MIDI channel 0–15 (the unit was on channel 1 → `00`) |
| `cmd` | command (below) |
| `01` | always `01` in every message seen |
| `ck` | `(-(sum of every byte from 0D to the last payload byte)) & 0x7F` |

So the bytes from `0D` through `ck` add up to a multiple of 128. All four
messages below check out with this rule.

## Commands

| cmd | Direction | Payload | Total |
|---|---|---|---|
| `08` | → MP-1 | `7F` (working register) | 8 bytes: `F0 0D 00 08 01 7F 6B F7` |
| `09` | ← MP-1 | `7F` + 11 program bytes | 19 bytes |
| `0A` | → MP-1 | none | 7 bytes: `F0 0D 00 0A 01 68 F7` |
| `0B` | ← MP-1 | 128 × 11 program bytes | 1415 bytes |

- `08` (read current sound) is answered with `09`; `0A` (read all memories)
  with `0B`. Recorded in `samples/mp1-scan-log.txt` with the scanner page in
  `tools/sysex-scan.html`.
- The unit sends the same `09` / `0B` by itself for STORE + BANK + 5 / 6.
- The replies came only after Memory Protect was turned OFF (STORE, hold
  BANK, press 8).
- Sending `09` (to the working register) and `0B` (to all memories) back is
  how the manual describes loading ("Loading" on the display, Memory Protect
  OFF). **Not yet tried on the unit.**

## Program (11 bytes, raw values, no packing)

| Offset | Parameter | Range | Display |
|---|---|---|---|
| 0 | Overdrive 1 | 0–40 | 0–.9 (.1 steps), 1.0–5.0 (.2), 5.5–10.0 (.5) |
| 1 | Overdrive 2 | 0–40 | as Overdrive 1; compression in Solid State |
| 2 | Master Gain | 0–28 | 0–1.0 (.1 steps), 1.5–10.0 (.5) |
| 3 | Bass | 0–12 | −16 −12 −9 −6 −4 −2 0 2 4 6 9 12 16 dB |
| 4 | Mid | 0–12 | −12 … +12 dB in 2 dB steps |
| 5 | Treble | 0–12 | as Bass |
| 6 | Presence | 0–12 | as Mid |
| 7 | Effect loop | 0 out, non-zero in | |
| 8 | Chorus depth | 0–100 | |
| 9 | Chorus rate | 0 off, 1–100 | |
| 10 | Voicing | 0 S.S., 1 Dist, 2 Clean | |

Display tables: v1 manual §10.2. The v1 map lists Overdrive 2 first; in 2.01
Overdrive 1 comes first. Evidence: memory 1 "Marshall" is
`1E 1E 12 09 08 08 0C 00 00 00 01` and memory 2 "Notched grind" is
`1D 15 18 08 02 09 0C 00 15 00 02` (4.8 / 3.2 in the v1 preset table).

An empty memory reads `00 00 00 06 06 06 06 00 00 00 02` (some have voicing 0).

## Not in the SysEx data

- **MIDI map** (PRGM / MEM): no message for it is known.
- **MIDI channel, Memory Protect**: set on the panel only.
- **Program names**: the unit has none.
