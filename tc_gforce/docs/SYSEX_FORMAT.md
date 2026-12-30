# G-Force User bank dump format

TC Electronic never published the G-Force SysEx format. Everything here was
worked out from dumps of a real unit (`samples/`), sent with
**Utility → User Bank to MIDI**. Items marked *guess* are not confirmed yet.
`tests/run.ts` checks the confirmed items against the samples.

## Samples

| File | User bank contents |
|---|---|
| `gforce-user-bank-a.syx` | User 1 = "Mono Reverb" (copied from ROM), DECAY TIME 2.4 s |
| `gforce-user-bank-b.syx` | as A, renamed "TEST ABC" |
| `gforce-user-bank-c.syx` | as B, DECAY TIME 2.5 s |
| `gforce-user-bank-d.syx` | User 1 "Mono Reverb", User 2 "Tremendous Delay", User 5 "Rhythmic"; Users 3–4 empty |
| `gforce-rom-001-100.syx` | ROM 1–100 copied unedited to User 1–100 (see "Record map from ROM 1–225"). An earlier dump of ROM 1–50 alone was byte-identical to its User 1–50, unused-block bytes included |
| `gforce-rom-101-200.syx` | ROM 101–200 copied unedited to User 1–100. 16 names differ from the manual, 15 in spelling only; ROM 196 is "Delay Tap Tempo" on the unit and "Straight Delay" in the manual |
| `gforce-rom-201-225.syx` | ROM 201–225 copied unedited to User 1–25. 3 names differ in spelling; 223–224 are "Slow Noise Gate" and "Fast Noise Gate" on the unit, both "Noise Gate Slow" in the manual |
| `gforce-g-card-1.syx` | TC G-Card bank 1 (100 presets) copied unedited to User 1–100. 19 names differ from the card manual: its typos ("Rhyhmic", "Psycheledic"), names cut to 20 characters ("Subtle Jazz RevDelay", "Pedal Maj-Min"), case and punctuation |
| `gforce-g-card-2.syx` | G-Card bank 2 (100 presets) copied unedited to User 1–100. 5 names differ from the card manual ("Corrines" is "Corinnes" on the card, the rest case and punctuation) |
| `gforce-g-card-3.syx` | G-Card bank 3 (45 presets) copied unedited to User 1–45. All names as in the card manual |
| `gforce-edit-parameters-1.syx` | ROM 1–3 with every parameter moved one step, photographed on the unit: 1 Mono Reverb (Input, Compressor, Reverb, Output), 2 Mono Chorus (Chorus), 3 Mono Dyn Delay (Delay). Each changed byte is one parameter; see PARAMETERS.md |
| `gforce-edit-parameters-2.syx` | As edit-parameters-1, with ROM 1's Advanced Reverb set to distinct values (REVERB LEVEL 2 … DIFFUSE 9, ROOM TYPE SQUARE, ROOM SIZE BOX, LOW COLOR NOBASS, COLOR WARM), to place the bytes edit-parameters-1 moved together |
| `gforce-edit-parameters-3.syx` | As edit-parameters-2, with ROM 2's Chorus SPEED at the top (19.2 Hz) and TEMPO changed: only 0x23A (23 → 103) and 0x23B (1 → 11) differ. SPEED 103 = 19.2 Hz ends the LFO table. TEMPO 11 = 1/2. (photo: 0.66 Hz under the bar; 1/2 is byte 2) |
| `gforce-edit-parameters-4.syx` | User 1–8: ROM 2's Advanced Chorus, each with a different TEMPO, in order 1/2T, 1/4., 1/4T, 1/16., 1/8T, 1/16T, 1/32., 1/32T: bytes 13, 12, 14, 6, 15, 16, 8, 10 at 0x23B. With the photos, all 17 Tempo bytes are known. User 9 (added later): SPEED OFF, stored as FF (-1) at 0x23A |
| `gforce-routing-bypass-1.syx` | Made in the editor and sent to the unit: User 90 = ROM 1 with the REVERB key pressed (`0x26` 1 → 3), User 91 = ROM 1 with the GATE key pressed (`0x16` 3 → 1) |
| `gforce-routing-bypass-2.syx` | The same bank received back from the unit: byte-identical to `-1` |

A first capture with an empty User bank sent only the header message, with a
block count of `02` (its data blocks were not recorded).

## Messages

All messages start with `F0 00 20 1F` (TC Electronic) and the SysEx device ID
(`00` on the sampled unit; *guess:* the I/O Setup "Sysex device ID" setting).

**Header**, 9 bytes:

```
F0 00 20 1F id 10 nh nl F7
```

`nh nl` = number of data blocks that follow (`00 0C` = 12, `00 32` = 50).
*Guess:* a 14-bit count, high 7 bits first.

**Data block**, 137 bytes, sent once per block:

```
F0 00 20 1F id 11 ix  n0 n1 … n127  ck F7
```

- `ix`: block index, 0, 1, 2 … *Guess:* it wraps at 128 in long dumps.
- `n0 … n127`: 64 data bytes, each sent as two nibbles, **high nibble first**.
- `ck`: `(−sum of the 64 decoded bytes) & 0x7F`. Confirmed on every block of
  all four samples.

Decoding the blocks in order gives a byte stream of `64 × count` bytes.

## Byte stream

| Offset | Size | Meaning |
|---|---|---|
| `0x00` | 4 | magic `DD EE AA BB` |
| `0x04` | 100 | one byte per User slot: `01` = stored, `00` = empty |
| `0x68` | 614 × n | one record per slot, User 1 … the last stored slot |
| … | | zero padding to a multiple of 64 |

Empty slots below the last stored one are sent as 614 zero bytes. Slots after
the last stored one are not sent, so a bank with only User 1 stored is 12
blocks, and one with User 5 as the last stored slot is 50 blocks:
`0x68 + 5 × 614 = 3174` bytes, padded to 3200.

## Preset record (614 bytes)

| Offset | Size | Meaning |
|---|---|---|
| `0x000` | 2 | preset number, big-endian: `00 E1` = User 1, `00 E2` = User 2, `00 E5` = User 5. *Guess:* 224 + the User number (after the 225 ROM presets). |
| `0x002` | 20 | name, ASCII, padded with spaces |
| `0x016` | 592 | parameters; not decoded yet, except: |
| `0x253` | 1 | Reverb DECAY TIME in 0.1 s steps (`18` = 2.4 s, `19` = 2.5 s), on the "Mono Reverb" preset |

The name and DECAY TIME offsets come from diffing samples A–C: nothing else
changed. *Guess:* the DECAY TIME offset is the same in every preset. The
other presets may lay out their blocks differently.

The checklist of parameters still to find, and the method, is in
[PARAMETERS.md](PARAMETERS.md).

## Record map from ROM 1–225

`gforce-rom-001-100.syx`, `gforce-rom-101-200.syx` and
`gforce-rom-201-225.syx` hold all 225 ROM presets, copied unedited to the
User bank. The map below comes from
comparing those
100 records with the manual's preset list
(descriptions, Mono / Stereo / 3-Way, pedal column). Single-change pairs are
still needed to confirm it. The routing grid is the most certain part:
photos of the unit's Effects display for ROM 1–7 and 9 show exactly the
decoded routings (1 CPR → REV; 2 CPR → REV ∥ CHO; 3 CPR → REV ∥ DLY;
4 CPR → REV ∥ PIT ∥ DLY; 5 CPR → REV ∥ PIT; 6 PAN → REV;
7 PIT → CPR → FIL → REV; 9 CPR → DRV → REV). Every block code is now seen on
the unit, with its box name: 4 CPR, 5 FIL, 6 PAN, 7 PIT, 8 DLY, 9 DRV, 10 CHO,
11 REV.

| Offset | Size | Meaning | Evidence |
|---|---|---|---|
| `0x016` | 2 | `03 00` in 220 of 225 ROM presets; `01 00` in 92, 175, 176 and both Noise Gate presets (223, 224), and in 10 of G-Card bank 1, mostly fuzz presets (1-70 FuzzFadeIn, 1-71 FuzzWahPedal, 1-72 Fuzz Funn, 1-94). **The Noise Gate's state byte**, at `0x18 + 2·(3 − 4)` (as a block with grid code 3 would have it): bit 1 set = bypassed (225 Empty Routing has 3). Confirmed: with it cleared in the editor (routing-bypass, User 91) the unit's GATE LED lights; with it set (User 90) it stays dark | single-block Noise Gate presets |
| `0x018` | 8 × 2 | **block state**, one per block at `0x18 + 2·(code − 4)` (Comp … Reverb), second byte always 0. **Bit 0 = the block is in the routing grid**: true in every preset of every dump. **Bit 1 = bypassed**: pressing the Reverb key of ROM 1 set 1 → 3 and nothing else (routing-2, User 90). Unrouted blocks keep it too (ROM 1's Delay is 2); inserting a block clears it (2 → 1) | routing samples 1 and 2, all dumps |
| `0x028` | 32 | **routing grid**, 8 columns × 4 rows, column by column: cell = `0x28 + 4·column + row` | see below |
| `0x048` | 10 | **In section / Noise Gate** (edit-parameters-1): `0x48` MODE (0 Soft, 1 Hard), `0x49` THRESHOLD dB signed, `0x4A` MAX DAMPING dB, `0x4B` REL.RATE dB/s, `0x4D` LEVEL dB signed. `0x4C` (0/1) unknown; `0x4E` = 100, 75 in some presets | edit-parameters-1, 223 vs 224 |
| `0x076` | 200 | **modifier matrix**: 20 links of 10 bytes (the manual's maximum is 20), see below. Unused links are zeros | every pedal preset has links |
| `0x140` | ~38 | *Guess:* global or In/Out section; mostly constant | |
| `0x166` | 20 | **Compressor**; `0x166` = sub-algorithm (0 Simple, **1 = ADVANCED**, photo of ROM 203). Confirmed by that photo: `0x172` = **THRESHOLD** dB, signed (−17 = `EF`), `0x173` = **RATIO** step (12 = 16:1), `0x174` = **RELEASE** dB/s (18), `0x175` = **KNEE MODE** (0 Soft, 1 Hard), `0x168` = **IN LEVEL** dB, signed (0), `0x169` = **OUT LEVEL** dB, signed (−5 = `FB`). 202 Soft Compressor has knee 0; 204 Limiter has ratio 15, *guess:* ∞ | ROM 203 photo; 202–204 |
| `0x17A` | 34 | **Filters**; `0x17A` = sub-algorithm: **2 = WAH-WAH** (photo, ROM 7); from the preset list 0 Parametric EQ (38 Go Direct "EQ"), 1 Resonance (173 "Resonance Filter"), 3 Formant (140 "Stepped Formant Filter", the talk-box presets), 4 Phaser (every Phaser preset). Not the manual's order. `0x17B` = MIX LEVEL % (35, photo), `0x187` = Wah FREQ ×100 (45 = 0.45, photo) | ROM 7 photo, preset list |
| `0x19C` | 22 | **Pan+Trem**; `0x19C` = sub-algorithm: **2 = SIMPLE PANNER** (photo, ROM 146); from the preset list 3 Surround Panner (195 Surround Panner, 15 Wide Panner, the rotary presets), 1 in all three single-block Tremolos (191–193), 0 in 6 Mono Tremolo. Simple Panner: `0x1A8` SPEED step (44 = 0.640 Hz), `0x1A9` TEMPO (0 = IGNORED) | ROM 146 photo, single-block presets |
| `0x1B2` | 36 | **Pitch**; `0x1B2` = sub-algorithm: 0 Intelligent (Harmony presets), 1 one voice (11/25 "lower octave", 33 "octave up"), 2 two voices, 3 Detune (all Doubler presets) | |
| `0x1D6` | ~50 | **Delay**; `0x1D6` = sub-algorithm: **4 = ONE-TAP** (photo, ROM 3; also 198 Tape Delay); from the preset list 1 Dual (197 "Two Delays" L 500 / R 400 ms, 199 Ping-Pong), 2 Dual Two-tap (29 Slap+Slow), 3 Quad-tap (200 "4 Tap Delay", 147 Expandelay "first four repeats"), 0 likely Stereo (196, one 500 ms Delay). One-tap (edit-parameters-1 confirms each): `0x1E2` TIME, 16-bit high byte first, ms; `0x1EA` TEMPO; `0x1EE` FEEDBACK %; `0x1F6` PAN signed (R1 = 1); `0x1FA` LOCUT step; `0x1FE` HICUT step. The fields come in fours, one per Quad-tap tap: times at `0x1E2`, `0x1E4`, `0x1E6`, `0x1E8` (310, 300, 350, 400 ms on ROM 3), tempos from `0x1EA`, feedbacks from `0x1EE`, levels from `0x1F2`, pans from `0x1F6`, locuts from `0x1FA`, hicuts from `0x1FE` | ROM 3 photo, preset list |
| `0x208` | ~38 | **Drive** (no sub-algorithms); 220–222 Drive 1–3 differ in `0x20B` (signed, −14 / −12 / −16), `0x214`, `0x215`, `0x216` and `0x218`, which also vary only in presets that route the Drive | 220–222 |
| `0x22E` | 24 | **Chorus/Flanger**; `0x22E` = sub-algorithm: 1 in the straight Chorus presets (186, 187, 190 Vibrato), 3 in the Flanger presets (188, 189, 44, the flanging presets). *Guess:* manual order (0 Classic Chorus, 1 Advanced Chorus, 2 Classic Flanger, 3 Advanced Flanger) | preset list |
| `0x246` | 32 | **Reverb**; `0x246` = sub-algorithm, 1 = Advanced (photo of Mono Reverb). 0 only in the six single-block Reverbs 180–185 where the Reverb is routed, *guess:* Simple. Advanced: `0x253` DECAY TIME, `0x254` DECAY LEVEL, `0x255` HIGH COLOR, `0x256` HIGH FACTOR, `0x257` LOW COLOR, `0x258` LOW FACTOR, `0x259` DECAY START, `0x25A` DIFFUSE, `0x25B` ROOM TYPE, `0x25C` ROOM SIZE, `0x25D` ROOM LEVEL, `0x25E` COLOR, `0x25F` COL.FACTOR, `0x260` PRE DELAY, `0x261` REVERB LEVEL | edit-parameters-1, edit-parameters-2 |

**Block start.** Each block's data opens with the same six bytes (the unit's
GLOBAL section): +0 sub-algorithm, +1 Mix Level, +2 In Level, +3 Out Level
(signed dB; always 0 in Pan+Trem and Chorus), +4 Mute Mode (3–4 only in
Delay, Pitch and Reverb), +5 = 0. Photos confirm +1 (Filters, Reverb), +2
and +3 (Compressor, Reverb) and +4 (Reverb FX IN = 3, with the unit's list
of the five modes: 0 Mix 0%, 1 FX Out, 2 Output, 3 FX In, 4 Input); the
rest fit all 225 ROM presets.

**Routing grid.** Each cell holds a block ID, 0 for an empty cell, 1 for the
pipeline icon:

| ID | 1 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
|---|---|---|---|---|---|---|---|---|---|
| Block | pipe | Compressor | Filters | Pan+Trem | Pitch | Delay | Drive | Chorus | Reverb |

For example, ROM 4 Mono Harmony is `4 | 11/7/8`: the Compressor, then Reverb,
Pitch and Delay in parallel. All the 3-Way presets put their blocks in
parallel in column 1. 38 Go Direct ("EQ & Compression") is `-/4 | -/5`. IDs 2
and 3 are not used here. *Guess:* they are the In and Out sections. The
Noise Gate never appears in the grid.

**Modifier links** (`0x76 + 10·k`, k = 0–19), as found in ROM 1–225:

| Byte | Meaning | Evidence |
|---|---|---|
| 0, 1, 2 | Link Low / Mid / High input, 0–100 (mostly `0 50 100`, a straight line) | manual p.25 link page |
| 3 | Slope, signed (`FC` = −4 … `15` = 21) | 0 on straight links |
| 4 | Glide time (mostly 10) | |
| 5 | source: **1–4 = Ext 1–4** (1 is the pedal: 51 of the 53 presets marked X use it; 174 Jam with Loop, "Ext. 1 controls the looping, Ext. 2 controls the adding", uses 1 and 2; 173 links 1, 2, 3, 4 to four Delay taps), **10 = ENV** (the G-Card manual's "Env >" presets; Dyn Delays, Touchwahs; 121 "Envelope controlled crossfade between Reverb and Delay" links 10 to both Mixes, 5000 and 8000; 165 and 167 speed a panner up or down with the signal), **13, 14 = LFO 1, 15, 16 = LFO 2**, likely each LFO's two outputs ("LFO1 >" in the G-Card manual is 13; 164 War of the Worlds moves its two pitch voices with 13 and 15; 171 Who's Next's autowah uses 15). **11 = ADSR 1** (G-Card 1-5 Rhythmic: "ASDR1 assigned to control Pitch" links 11 to Pitch). *Guess:* 5–8 Ext 5–8 (5 appears on the G-Card); 12 ADSR 2; 9 the Pitch detector | pedal column, descriptions |
| 6 | target block, as a routing grid code (0 = none) | equals the ID's thousands + 3 |
| 7 | 0 in all 225 | |
| 8–9 | **target parameter ID**, 16-bit big-endian; 0 = no target | see below |

Parameter IDs are `1000 × (block code − 3) + n`, so 0xxx the In section,
1xxx Compressor, 2xxx Filters, 3xxx Pan+Trem, 4xxx Pitch, 5xxx Delay, 6xxx
Drive, 7xxx Chorus, 8xxx Reverb. This holds for all 183 links with a target
in ROM 1–225 and all links in G-Card bank 1. The G-Card's descriptions name
several targets: 1001 is "Cpr Adv. In level" (1-96), 915 is the In section's
In Level ("Ext1 > In level", 1-75; its block byte is 0, as the In section has
no place in the routing grid). `n` = 0, 1, 2 are shared by every
sub-algorithm and are Mix, In Level and Out Level. The G-Card confirms 0 and
1: "Ext1 > Delay Mix" links 5000 (1-43), "Mix level of Pitch" 4000 (1-6),
"Ext1 > Delay In level" 5001 (1-79, 80, 84). From the ROM: 5002 is the Delay Out
Level, which the manual's ducking example connects to ENV (p.19) and both Dyn
Delays use; 5001 is what 10 Mono Pedal Delay's pedal moves ("pedal feeds the
Delay input"); 8002 is what 36 Pedal Reverb's pedal moves ("controls the level
of the Reverb"); 121's crossfade moves 5000 and 8000, the two Mixes.

**On the LCD** a linked parameter shows ■ before its value, and the value is
the stored one: card 2-12 links Ext 1 (source 1) to 5001 and its
Delay page shows "IN LEVEL ■ -15 dB", the stored byte; card 2-40 links 5000
and shows "MIX LEVEL ■16 %"; card 2-89 links LFO 1 (13) to 5416 and its
One-tap Delay page shows "PAN ■0", so 5416 is the One-tap's Pan (it is also
linked in Stereo, Dual and Quad-tap presets, maybe a different parameter there). ROM 66 links 2500 and 2502 and shows
■ on its Phaser SPEED and DEPTH (the first and third rows of the page). The editor reads the targets (`Preset.linkTargets()`) and draws
the same ■ on its Edit page for parameters with a known ID: Mix, In and Out
Level of every block (n = 0, 1, 2), the One-tap PAN (5416), the Phaser SPEED
and DEPTH (2500, 2502), the Resonance LOCUT FR. and HICUT FR. (2201, 2203: the
bytes 0x187 and 0x189, so these IDs count bytes from 0x186, as the Phaser's)
and the Formant AGE/SEX and RESONANCE (2413, 2415; 2414 is Sweep).

From 100 up, the hundreds digit is a parameter group. For Filters, Pan+Trem
and Chorus it is **sub-algorithm byte + 1** in every link: Filters 1
Resonance 2201/2203, 2 Wah-Wah 2300, 3 Formant 2413/2414, 4 Phaser 2500/2502;
Pan+Trem 1 3200/3202, 2 3300, 3 3400; Chorus 1 7200/7202, 2 7300/7302, 3
7400/7402. Delay follows it for 1 Dual (52xx) and 2 Dual Two-tap (53xx), but
3 Quad-tap and 4 One-tap share 54xx. Pitch uses 41xx for sub-algorithms 0–2
(the shifters) and 42xx for 3 (Detune). Exceptions to the pedal rule: 84
Crunch Phasecomp and 111 Wes M Jazz Lead are marked X in the manual but have
no Ext 1 link with a target. Many links name a block but have ID 0.

**Parameter IDs named in the manuals.** The G-Card manual's descriptions
often say what the pedal, the envelope or an LFO controls, and those
presets link exactly one matching ID:

| ID | Parameter | Description (G-Card bank-preset) |
|---|---|---|
| 0915 | In section: In Level | "Ext1 > In level" (1-75) |
| 1001 | Compressor In Level | "Ext1 > Cpr Adv. In level" (1-96) |
| 2000 | Filters Mix | "Pedal > Fil Phaser Mix" (3-13) |
| 2203 | Resonance hi cut frequency | "Ext 1 > Fil Res hi cut freq" (2-18) |
| 2300 | Wah-Wah frequency | "Env > Wah Wah Filter Freq" (3-6, 3-10, 3-21) |
| 2413, 2414, 2415 | Formant Age/Sex, Sweep, Resonance (2414 = Sweep: 2-97 and 3-40 link only it; ROMs 157/176 show ■ on AGE/SEX) | "Formant Resonance, Sweep & Age/Sex" (3-1); "Formant Age/Sex, Sweep" (1-71, 2-66); "Env > Formant Sweep" (2-97, 3-40) |
| 2500 | Phaser Speed | "Pedal > Filter Phaser Speed" (3-11, 3-14) |
| 3400 | Surround Panner Speed | "Pedal > Surround Pan speed" (1-56) |
| 4000 | Pitch Mix | "Ext 1 > Pit 2Voice Mix Level" (3-32), "Mix level of Pitch" (1-6) |
| 4150, 4151 | Pitch Voice 1, Voice 2 | "Ext1 > Pitch Voice1 & Voice2" (1-7) |
| 4154 | Pitch 2 Voice Level 1 | "Ext 1 > Pit 2Voice Lvl 1" (2-10) |
| 5000 | Delay Mix | "Ext1 > Delay Mix" (1-43), "Ext 1 > Dly Quad Mix Lvl" (2-16) |
| 5001 | Delay In Level | "Ext1 > Delay In level" (1-79, 80, 84) |
| 5002 | Delay Out Level | "Env > Stereo Delay Out Level" (3-18); the owner's manual's ducking example |
| 5416 | Delay 1 Pan (Quad/One-tap) | "LFO1 > Delay 1 Pan" (3-12) |
| 7000 | Chorus/Flanger Mix | "Ext 1 > Cho Fl mix lvl" (2-24) |
| 7402 | Advanced Flanger depth | "Env > flanger depth" (3-43) |
| 8001 | Reverb In Level | "Ext 1 > Rev Adv In Level" (2-82) |

"Env" is source 10 and "LFO1" source 13 in these presets. Presets marked X
in the card manual all have an Ext 1 link, except 2-98, 2-99, 3-8 and 3-10.

**Values.** Most parameters are single bytes, signed where needed (`FE` =
−2, `CE` = −50, as in pan pairs `32 CE` = +50 / −50). 16-bit values are
stored **high byte first**: the One-tap Delay TIME at `0x1E2` (`01 36` = 310
ms; One-tap presets span 0–1480 ms, the manual's range) and the Fixed 1
Voice PITCH at `0x1C6` (`FB 50` = −1200 cents, signed; presets span ±1200).
Read low byte first, the Delay times come out wrong (ROM 3's fourth tap
would be 144 ms instead of 400). The Filters bytes at `0x18A`, `0x18E`,
`0x192`, `0x196` look like 16-bit frequencies too; their pairing isn't
confirmed.

**Unused blocks are not reliable.** ROM 1 here and User 1 of samples A–D are
both "Mono Reverb" copied from ROM. They differ in six bytes, `0x1EE`–`0x1F3`
(`1F 1F 63 63 64 64` here, zeros there). Those bytes are inside the Delay
block, which that preset does not route. So bytes of a block that is not in
the routing can't be decoded from this dump. Decode each block from presets
that use it.

## Routing edits on the unit

`samples/gforce-routing-1.syx` holds User 90–99, built on the unit by
changing only the routing (Effects → Routing), then stored:

| User | Start from | Routing change | Grid |
|---|---|---|---|
| 90, 91 | ROM 225 Empty Routing | none (stored twice) | empty |
| 92 | ROM 225 | Reverb inserted | C1R3 REV |
| 93 | ROM 225 | Reverb inserted | C1R1 REV |
| 94 | ROM 225 | Delay inserted | C1R1 DLY |
| 95 | ROM 225 | Delay, Reverb inserted | C1R1 DLY, C1R2 REV (parallel) |
| 96 | ROM 225 | Reverb, Delay inserted | C1R3 REV, C2R3 DLY (series) |
| 97 | ROM 225 | Reverb inserted, then removed | empty |
| 98 | ROM 1 Mono Reverb | Delay inserted | C1R1 CPR, C1R2 DLY, C2R1 REV |
| 99 | ROM 1 Mono Reverb | Reverb replaced by Chorus | C1R1 CPR, C2R1 CHO |

90–95 were named on the unit; 95–99 are named by their number. Findings:

1. **A routing change writes only the grid and the block state bytes.**
   Inserting a block sets its cell and bit 0 of its state byte
   (`0x18 + 2·(code − 4)`); removing clears both; replacing does both. 97
   (inserted, then removed) matches 90.
2. **The unit does not reset a block's parameters when it is inserted.** The
   inserted Reverb and Delay keep the values the record already held (ROM
   225's; ROM 1's for 98). So an editor that inserts a block must give it
   sensible values itself, or keep the record's.
3. **Leftover bytes change on every store.** 90 and 91 are the same unedited
   preset, yet differ in `0x178`–`0x179`, `0x1AE`–`0x1B1`, `0x1EE`–`0x207`,
   `0x21C`–`0x22D`, `0x240`–`0x245` and `0x258`–`0x261`. Every such byte belongs
   to a parameter of a sub-algorithm the preset does not use (or to no known
   parameter), so the unit doesn't read them. This explains "Unused blocks
   are not reliable" above.
4. **No pipe cells were written** for these layouts: a parallel pair sits in
   one column, a series chain in consecutive columns of the same row. Pipes
   (code 1; 135 of the ROM and card presets have them): see finding 6.

`samples/gforce-routing-2.syx` is the second round, User 90–94 (91 is
named "90" by mistake):

| User | Start from | Change | Grid after | Bytes changed |
|---|---|---|---|---|
| 90 | ROM 1 Mono Reverb | Reverb key pressed (bypass) | unchanged | `0x26` 1 → 3 |
| 91 | ROM 225 | Reverb at C1R1, Delay at C3R1 | C1R1 REV, C3R1 DLY | states, the two cells |
| 92 | ROM 225 | Reverb C1R1, Delay C1R2, Chorus C2R1 | REV ∥ DLY → CHO | states (Chorus 2 → 1), the three cells |
| 93 | ROM 11 Mono Pedal Pitch | Pitch removed | its cell empty, pipes kept | `0x1E` 1 → 0, `0x2C` 7 → 0 |
| 94 | ROM 4 Mono Harmony | Pitch removed | CPR → REV ∥ DLY, row 2 empty | `0x1E` 1 → 0, `0x2D` 7 → 0 |

5. **Bypass is bit 1 of the state byte**, and pressing a block key changes
   nothing else.
6. **The unit never writes pipe cells by itself.** It left the empty column
   C2 between REV and DLY (91) and kept ROM 11's pipes when the Pitch beside
   them went (93). Pipes are only what the user puts there.
7. **Removing a block leaves modifier links alone.** ROM 11's link 0 targets
   the Pitch (byte 6 = 7) and is unchanged after the Pitch is removed (93).
   Empty Routing itself holds six links, one targeting the Delay (code 8),
   with no block routed.

8. **An empty column mutes the preset.** A bank made in the editor
   (routing-3, not in the samples) held ROM 1 as User 90 and three edits of
   it; the unit loaded it, displayed each grid as sent, and played:

   | User | Grid | Heard |
   |---|---|---|
   | 90 | CPR → REV | as ROM 1 |
   | 91 | CPR → REV → DLY | the Delay (ROM 1's own settings: 400 ms, 25 % mix) |
   | 92 | CPR, empty, REV | **nothing** |
   | 93 | CPR → REV, pipe at C2R2 | a shorter reverb: the pipe is a dry path beside the Reverb |

   The unit accepts such a grid, builds one itself (routing-2, User 91), and
   draws it as a break: a short stub after the blocks before the gap, one
   before the blocks after it, and no wire across it. No ROM or card preset has an empty
   column before a used one.

   A pipe put in the empty column on the unit (CPR, pipe at C2R1, REV)
   brings the sound back: a pipe alone in a column carries the signal, and
   VALUE on the unit's Routing display offers the pipe on an empty cell.

9. **The unit sends editor-made grids back unchanged.** After the pipe went
   into 92 on the unit and 92 was stored, the bank was received again
   (`samples/gforce-routing-3-back.syx`; what was sent is
   `samples/gforce-routing-3-sent.syx`). Every slot, the flags and the magic
   came back byte for byte as sent, except User 92's `0x2C` (C2R1) 0 → 1:
   inserting a pipe writes only its cell (a pipe has no state byte), and
   this store left the leftover bytes alone.
10. **Bypass edits made in the editor come back unchanged.** The editor's
    block keys flip bit 1 of the state byte only: in
    `samples/gforce-routing-bypass-1.syx` User 90 is ROM 1 with REVERB
    pressed (`0x26` 1 → 3) and User 91 is ROM 1 with GATE pressed (`0x16`
    3 → 1, the gate's state byte). The unit loaded the bank and sent it back
    (`-2.syx`) byte for byte, so it keeps both bytes as written.
11. **The block key LEDs show which blocks are heard.** Photos of User 90 and
    91 after that load: 90 lit only COMPRESS (REVERB bypassed, GATE
    bypassed as in ROM 1), 91 lit GATE, COMPRESS and REVERB. Every block out
    of the routing was dark, whether its state was 2 (PITCH, DELAY) or 0
    (FILTERS, PAN+TREM, DRIVE, CHORUS): an LED is lit when bit 0 is set (in
    the routing; for the gate, always) and bit 1 is clear.

## Open questions

- The meaning of the other 591 parameter bytes. Each needs a dump pair that
  differs by one known change, like B → C.
- Whether the record layout depends on the routing or the blocks in use.
- Whether the G-Force accepts a dump with a different SysEx ID, and what it
  answers after **MIDI to User Bank** (no reply has been seen yet).
