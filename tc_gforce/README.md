# TC Electronic G-Force Editor

A browser editor and librarian for the **TC Electronic G-Force** guitar
effects processor. It talks to the unit over Web MIDI SysEx and draws a front
panel modelled on the real G-Force.

- **TypeScript + WebAssembly**: the dump codec (nibbles and checksums) is
  written in AssemblyScript (`assembly/index.ts`) and compiled to
  `public/gforcecodec.wasm`. The UI is plain TypeScript, built with Vite.
- **Lists all User presets**: RECEIVE BANK records the User bank that the
  G-Force sends with **Utility → User Bank to MIDI**. The list shows User 1–100
  with their names, and empty slots.
- **Edits them**: rename (double-click the preset in the list), copy to
  another slot (STORE), clear a slot, bypass blocks with their keys, and edit
  the decoded parameters on each
  block's Edit page, laid out like the unit's. Bytes not decoded yet are shown
  and edited raw on the LCD's PRESET DATA - RAW page.
- **Sends them back**: SEND BANK sends the whole User bank. The G-Force has no
  known way to receive a single preset or a parameter change, so there is no
  live editing.
- **.syx files**: load or save the whole User bank. You can also drop a file
  anywhere on the page. The files are the same format as the unit's dump.
  SAVE .SYX asks for a file name (Chrome, Edge and Opera open the system Save
  dialog; other browsers ask for a name and save it to the downloads folder)
  and offers the last name loaded or saved.
- **Follows the unit**: clicking a preset in the list sends a bank select and
  program change, so the G-Force recalls the same User preset.
- **Survives reloads**: the bank, including unsent edits, is kept in this
  browser's `localStorage` (`gforce-memory`). Nothing is sent to the G-Force on
  reload. The MIDI settings (ports, channel, SysEx ID, bank select, bank size)
  and the last bank and preset shown are kept in `gforce-editor`. Once the browser has granted MIDI access, the
  editor reconnects to the saved ports on load without pressing CONNECT.

The SysEx format isn't published by TC Electronic. It was worked out from
dumps of a real unit; see [docs/SYSEX_FORMAT.md](docs/SYSEX_FORMAT.md).

## Running

```bash
cd tc_gforce
npm install
npm run dev      # http://localhost:5173
npm test         # codec / bank tests against the real dumps (Node 22+)
npm run build    # static site in dist/
```

Web MIDI with SysEx needs Chrome, Firefox, Edge or Opera, served from `localhost` or HTTPS.

### G-Force setup

1. Connect MIDI OUT → G-Force MIDI IN and G-Force MIDI OUT → MIDI IN.
2. On the G-Force, check **I/O Setup → MIDI → Sysex device ID**.
3. In the editor, press **CONNECT**, pick the IN and OUT ports, set **CH** to
   the G-Force Basic channel and, under **SETTINGS…**, **SYSEX ID** to the
   same number.
4. To recall presets in every bank, set **Mapping mode: External** on the
   G-Force (I/O Setup → MIDI, manual p.22). In any other Mapping mode, the
   unit maps every program change into that one bank. Then set **BANK SEL**
   and **SIZE** (1–128) under **SETTINGS…** in the editor to the unit's **Bank selection** and
   **Bank size**:
   - The manual's table, for Bank size 100: bank 0–2 = ROM 1–100 / 101–200 /
     201–225, bank 3 = USER 1–100, banks 4–9 = card banks 1–6. Read as
     positions (bank × 100 + program), User 1 is position 300.
   - For any Bank size, the editor sends bank = position ÷ size and program =
     the remainder. With size 128, User 1 is bank 2, program change 45. Bank
     select stops at bank 127, so very small sizes can't reach the high banks;
     the editor says so.
   - **Coarse Adjust** sends the bank in CC 0 (and CC 32 = 0); **Fine
     Adjust** sends it in CC 32 (and CC 0 = 0).
   - **PC only**: Bank selection disabled; the unit recalls from its Mapping
     mode bank.
   - **Off**: clicking a preset sends nothing.

   The MIDI log shows the bank and program sent for each recall. While
   Fine or Coarse Adjust is selected, the Settings dialog shows a reminder
   that Mapping mode must be External.

**Tempo:** the G-Force has no MIDI clock input (MIDI implementation chart,
p.55), but its TEMPO control can be driven by MIDI pitch bend. On the unit,
**I/O Setup → CONTROL → TEMPO** offers NONE, PEDAL, MIDI BASIC, MIDI CH 1–16
and OMNI, each read from PITCH BEND (seen on a real unit; there is no Learn).
Set it up once:
1. On the G-Force: **I/O Setup**, ► to **CONTROL**, cursor on **TEMPO**, and
   VALUE to **MIDI BASIC** (or a MIDI CH).
2. In the editor, open **TEMPO…** (MIDI unit, or ENTER on TEMPO SETTINGS
   on the Tempo page) and set **SOURCE** to the same setting. MIDI BASIC uses the channel set as CH in the MIDI unit.

The Tempo dialog shows these steps too. From then on, changing **BPM** (20–300)
in the Tempo dialog or on the Tempo page sends the tempo as two taps,
60000 ÷ BPM ms apart. The unit counts every pitch-bend message as a tap (seen
on a real unit), so each tap is a single message, alternating full up and full
down.

**Following MIDI clock:** tick **FOLLOW MIDI CLOCK** in the Tempo dialog and
choose the input that receives the clock (a DAW, a drum machine…; "same as
MIDI IN" uses the G-Force port). The editor measures the tempo over the last
two beats (24 ticks per beat) and sends it, rounded to whole BPM, whenever it
changes. A new tempo waits until the previous one has been sent (one beat), so
the taps never overlap. While it follows, the BPM field is locked. When the clock stops, the dialog shows
"waiting for MIDI clock…". The G-Force itself still can't take MIDI clock:
the editor converts it.

**Banks:** the tabs above the list switch between **ROM**, **USER** and
**CARD 1–6**, like the BANK field on the unit's Recall page. Clicking a preset
in any bank recalls it on the G-Force.
- **USER**: the presets from the dump, which you can edit.
- **ROM**: the 225 factory presets, with names from the manual's preset list
  (`src/rom.ts`). The editor holds their full settings, from dumps of a real
  unit with each one copied to the User bank (`docs/samples/gforce-rom-*.syx`,
  loaded by `src/factory.ts`). Clicking one also loads it into the editor:
  its Effects and Edit pages show it (labelled ROM n), you can edit it, and
  **STORE** copies it into a User slot, starting on the first empty one, as
  on the unit. That is how to make a User preset from a factory one. The ROM
  itself never changes.
- **CARD 1–6**: presets 1–100 (card bank 6: 1–99), by number only. The
  editor can't read what is on the card. Card presets need Fine or Coarse
  bank select.
- **G-CARD**: with TC's G-Card in the unit, turn this on. CARD 1–3 then show
  the card's 245 preset names (100, 100 and 45) from the preset table of its
  manual (`src/gcard.ts`), and CARD 4–6 are hidden. The names are spelled
  as the unit stores them, and the Recall page's SELECT grid shows each
  preset's blocks, from dumps of the three card banks
  (`docs/samples/gforce-g-card-*.syx`). As with ROM presets, the editor holds
  their full settings: clicking one loads it into the editor (labelled
  C1-076 and so on), and STORE copies it into a User slot. The setting is
  kept.

**Getting the bank:** press **RECEIVE BANK**, then on the G-Force go to
**Utility → User Bank to MIDI** and press **Enter** twice. A full bank can take
up to a minute. The billboard shows the progress in percent. If the dump
stops early, record it with the
[SysEx Capture](https://alexpilotti.github.io/webmidi-rackgear-editors/sysex_capture/)
page and attach its `.zip` to an issue.

**Sending the bank:** first save a `.syx` backup of what the unit holds. On the
G-Force go to **Utility → MIDI to User Bank** and press **Enter** twice, so it
waits for data. Then press **SEND BANK**. This replaces **all** User presets.
A faulty transfer can leave the User bank empty, so keep the backup.
Sending a full bank takes about 1½ minutes at the default **SEND GAP** of
100 ms (SETTINGS…); keep the editor's tab in front meanwhile. If the G-Force
shows MIDI TO MEM ERROR, or stays on WAIT… after the editor has finished,
choose a longer gap and send again.

## Using the panel

| Control | What it does |
|---|---|
| RECALL | as on the unit (manual p.17): PARAMETER moves the cursor between SELECT, BANK and PRESET (its label is inverted); VALUE changes that field (BANK switches ROM / USER / CARD 1–6, PRESET previews); ENTER recalls on the G-Force (a User preset is also loaded into the edit buffer). The SELECT grid shows ALL and the blocks the preset uses, at the unit's fixed places (CPR FIL / PAN PIT DLY / DRV CHO REV): from the data for User presets, from the ROM dumps for ROM presets (all 225), blank for card presets. SELECT stays on ALL: partial recall is on the unit only. The red billboard keeps the number of the preset recalled until ENTER recalls another, as on the unit. Option: tick **RECALL WITHOUT ENTER** in SETTINGS… and VALUE (wheel or ↑/↓) recalls each preset at once |
| STORE | the Store page, drawn like the unit's: the STORE / DELETE tabs, ▶USER nn (◂EMPTY▸ for an empty slot), the name and the letterbox. As on the unit, PARAMETER moves ▶ between the preset number and the name. On the number, VALUE chooses the target slot and ENTER stores the edit buffer there (asking before it replaces a stored preset). On the name, VALUE moves through the letterbox and ENTER writes the letter at the underlined character (CAP switches lower case, INS inserts a space, DEL deletes, ◄ ► move along the name); DONE stores with the new name. The computer keyboard works too: type to replace the name (or press ← → or Tab to move to the name and edit it; typed characters are inserted), ← → move along the name, Backspace (the Mac delete key) and Delete work like DEL (delete the character at the cursor), Home / End jump, Enter stores. Copy, cut and paste (⌘C / ⌘X / ⌘V, or Ctrl) work on the name: copy takes the whole name, cut empties it, paste replaces the name from the number field or inserts at the cursor on the name, keeping only the characters a name can hold. Names hold only what the letterbox offers (A–Z, a–z, 0–9, space, `-`, `+`); other characters are refused with NAMES: A-Z 0-9 SPACE - + ONLY |
| EFFECTS | the Effects display, drawn like the unit's: "Eff." with the MIX / EDIT / ROUTING / LAYOUT tabs, the In and OUT bars and the edited User preset's block diagram (CPR, FIL, PAN, PIT, DLY, DRV, CHO, REV boxes, as named on the unit, wired through the 8 × 4 routing grid). A bypassed block is drawn as the unit draws it: open at the bottom, the wire rising into a line over its name and dropping back down. While the Noise Gate is on, the In bar shows the unit's G wedge at its foot. The unit's speaker wedge at the foot of the OUT bar shows the global Speaker Filters, which are not in the dump, so the editor does not draw it. ◄ ► switch EDIT and ROUTING (MIX and LAYOUT are on the unit only). On EDIT, PARAMETER moves the cursor from In, block to block, to OUT, as on the unit; on ROUTING, over every cell. ENTER on In opens the unit's Input page: the Noise Gate (GATE: MODE, THRESHOLD, MAX DAMPING, REL.RATE, with the gate's in/out curve beside them) and GENERAL: LEVEL, with a level bar. ENTER on OUT says the Output section is set on the unit only. ENTER on a block opens its Edit page, laid out like the unit's: the title (e.g. REVERB - ADVANCED), the decoded parameters under the unit's section headings (for the Advanced Reverb: MASTER SECTION, ROOM SETTINGS, DECAY SETTINGS, GLOBAL), and a bar with the value under it. PARAMETER moves through the parameters, VALUE changes them, and EXIT goes back to the diagram. A block with nothing decoded yet opens on its raw bytes (PRESET DATA - RAW). On ROUTING, as on the unit, every empty cell is marked with four corner brackets, VALUE dials the cell under the cursor (empty, pipeline, or a block not already in the grid; drawn with a dotted frame until set) and ENTER sets it; a double press of a block key inserts that block at the cursor. A block's settings are kept when it is inserted, as on the unit. An empty column between blocks breaks the chain and mutes the preset on the unit; it is drawn as the unit draws it, with no wire across it. STORE and send the bank as for any edit |
| GATE … REVERB | as on the unit (manual pp.9, 19–20): a **single press bypasses** the block or brings it back (only its state byte's bypass bit changes, as when the key is pressed on the unit; STORE and send the bank for the unit to hear it). As on the unit, no message is shown: the LED and the Effects display show the change. A block that is not in the preset's routing is left alone, and the LCD says it is not in the preset. The key's green LED is lit while the block is heard: in the routing and not bypassed. A **double press** (within 350 ms) leaves the bypass as it was and steps through that block's decoded parameters (on ROUTING it inserts the block at the cursor): its own first, then GLOBAL (MIX LEVEL, IN LEVEL, OUT LEVEL where the block has them, MUTE MODE). GATE: MODE, THRESHOLD, MAX DAMPING, REL.RATE, LEVEL. COMPRESS: THRESHOLD, RATIO, KNEE MODE, RELEASE, IN and OUT LEVEL. Some depend on the sub-algorithm and appear only there: DELAY One-tap TIME, TEMPO, FEEDBACK, PAN, LOCUT, HICUT; PITCH Fixed 1 Voice PITCH; PAN+TREM Simple Tremolo and Simple Panner SPEED, TEMPO (and the Tremolo's DEPTH); DELAY Dual LINE 1/2 TIME and TEMPO; PITCH Dual Detune VOICE1/2 DELAY; CHORUS Classic and Advanced SPEED, TEMPO, DEPTH, and Advanced's DELAY, GOLDEN RATIO, PHASE REVERSE, CURVE, PHASE; COMPRESS KNEE MODE and RELEASE only in Advanced; REVERB Advanced: all fifteen of its page (ROOM TYPE … DIFFUSE, with DECAY TIME). |
| I/O SETUP | MIDI, CONTROL and AUDIO pages (◄ ►), as on the unit. The MIDI page shows and edits the editor's settings (Basic channel, Program change, Bank selection, Bank size, SysEx ID), which must match the unit's; Mapping mode must be External on the unit. CONTROL and AUDIO are listed but set on the unit only |
| UTILITY | CONFIG and BILLBOARD pages (◄ ►), as on the unit. In CONFIG, USER BANK TO MIDI (the editor receives) and MIDI TO USER BANK (the editor sends) run with ENTER; the other items are on the unit only. Tuner MIDI Out must be Off on the unit for dumps (manual p.29) |
| ◄ ► | switch the pages of Effects (EDIT, ROUTING), I/O Setup and Utility; elsewhere they step like PARAMETER |
| EXIT | back to RECALL; cancels a receive |
| TEMPO | Tempo page, after the unit's (manual p.31): VALUE dials 20–300 BPM, which is sent to the G-Force; the TEMPO source channel is set here too. The key's LED blinks at the tempo |
| BYPASS, TUNER, MOD | on the unit only |

Double-click a User preset in the list to rename it; STORE writes the name.
The EDITED LED lights while the edit buffer differs from the stored preset.
In the preset list, the filled row is the preset
recalled (or being edited); an outlined row is the one the Recall page
previews or STORE targets, which ENTER acts on.

Keyboard shortcuts: `R` recall, `S` store, `E` effects, `U` utility, `I` I/O setup, `T` tempo, `Enter`,
`Esc` exit, ↑/↓ and ←/→ turn the wheels, `Delete` clears the selected slot. On the Store page
the keys type the name instead (see STORE above).

## Confirmed on hardware

These were guesses at first and are now confirmed on the user's unit.

- **Preset recall**: confirmed on a real unit with Mapping mode External and
  Bank size 100, with both Coarse and Fine, for ROM and User presets, and
  with Bank sizes 128, 99 and 10 for ROM (including those above 128, in the
  second bank), User and card presets: the unit computes bank × size +
  program and reads it as the table position, as the editor assumes. Card
  presets also recall at Bank size 100. Sizes below 8 can't reach every
  preset (the bank would pass 127); the editor says so instead of sending.
- **Routing edits**: the editor writes what the unit wrote for the same
  edits in `docs/samples/gforce-routing-*.syx` (the cell and bit 0 of the
  block's state byte; an inserted block loses bypass), and the tests check
  that. On the user's unit a bank with three routings made in the editor
  loaded, its Routing display showed them as sent, and they played as
  expected:
  - a Delay added after the Reverb (CPR → REV → DLY): the Delay is heard;
  - a Reverb moved past an empty column (CPR, empty, REV): **no sound at
    all**. The unit lets you build such a gap itself (routing-2, User 91)
    and draws it as a break: a short stub after CPR, one before REV, nothing
    across the empty column. The editor draws it the same way. No ROM or
    card preset has a gap;
  - a pipeline beside the Reverb (drawn as a parallel path to OUT): a
    shorter reverb, as the dry path mixes in.

  A pipeline put in the empty column on the unit (CPR, pipe, REV) brings
  the sound back: a pipe alone in a column carries the signal across, as
  the editor draws it. The unit's VALUE wheel offers the pipeline on an
  empty cell, as the editor's does.

  The bank came back from the unit byte for byte as sent
  (`gforce-routing-3-sent.syx` → `-back.syx`), except the pipe stored on
  the unit in 92: one byte, the cell, which is what the editor writes for
  the same edit. Routing edits are confirmed on the unit.
- **Names**: only the characters of the unit's letterbox are accepted: A–Z,
  0–9, space, `-` and `+`, and lowercase (its CAP key), as photographed on
  the Store page. Every ROM and G-Card name fits. Other characters are
  dropped when typed, pasted or entered by double-click, with a message.
  Received names are kept as they are.
- **Stored flags**: the 100 bytes after the magic are "slot stored" flags.
  STORE sets the flag to 1 and CLEAR sets it to 0. The flags the editor set
  came back unchanged (routing-3), and a User preset cleared in the editor
  (89) was cleared on the unit after SEND BANK and came back empty.
- **Preset number**: bytes 0–1 of a record are 224 + the User number, and
  STORE writes it when it copies a preset to another slot. Banks with
  copies made this way load on the unit and recall: User 91–93 (routing-3,
  which came back byte for byte, including 92 after the unit stored it
  again) and User 1 copied to User 20, which the unit recalled and sent
  back.
- **Block bypass and the key LEDs**: a block key flips bit 1 of the block's
  state byte; the Noise Gate's is `0x16`. In `gforce-routing-bypass-1.syx`
  User 90 is ROM 1 with REVERB bypassed and User 91 is ROM 1 with GATE
  brought back, both made in the editor. The unit loaded the bank, sent it
  back byte for byte (`-2.syx`), and its key LEDs matched the editor's on all
  nine keys (photos): 90 lit only COMPRESS, 91 lit GATE, COMPRESS and REVERB.
  A key's LED is lit while its block is heard: in the routing and not
  bypassed. Blocks out of the routing stay dark whether bypassed (PITCH,
  DELAY: state 2) or not (FILTERS, CHORUS: state 0).

## Assumptions to verify on hardware

Everything has been tested against the dumps in `docs/samples/` (four User banks A–D; all 225 ROM presets copied to the User bank in three dumps, which check the ROM names, routings and modifier links; routings built on the unit, `gforce-routing-1.syx` and `-2.syx`; and a bank made in the editor, sent to the unit and received back, `gforce-routing-3-sent.syx` and `-back.syx`; block bypass made in the editor, sent and received back, `gforce-routing-bypass-1.syx` and `-2.syx`) and a
simulated unit. The G-Force has received banks from the editor (see "Confirmed on hardware" and 1).

1. **Receiving a dump**: works on the user's unit with the editor handing
   each block to MIDI only when it is due (SEND GAP in SETTINGS…; 15–400 ms;
   a block takes about 44 ms at MIDI speed), over a network MIDI session:
   banks loaded at 150 and 60 ms. At 30 ms a bank loaded once but the send
   sometimes fails, and at 15 ms it failed, so the unit needs time between
   blocks; both are still offered, marked "may fail". The default is 100 ms, to leave some margin
   for other interfaces. 30 ms is shorter than a block takes on a 5-pin MIDI
   cable, so there the blocks would go out back to back; that is untested. The first
   sends, with every block queued at once 60 ms apart, failed: one ended in
   MIDI TO MEM ERROR (the unit then clears all User presets), one with the
   unit waiting for blocks that never came. So what matters is handing each
   block over when it is due, not the gap itself. Other MIDI interfaces are
   untested. Keep the tab in front while sending: a background
   tab slows the send down.
2. **SysEx ID**: the byte after `00 20 1F` is taken as the I/O Setup SysEx ID.
   Only ID 0 has been seen. Incoming dumps with another ID are ignored.
3. **Block count and index**: the count is taken as two 7-bit bytes, and the
   block index as wrapping at 128. Both are only seen with small values.
4. **DECAY TIME**: the byte at record offset `0x253` is DECAY TIME in 0.1 s
   steps, assumed in the range 0.1–20 s. It was found on the "Mono Reverb"
   preset. Presets with another reverb algorithm or routing may use another
   offset.
5. **Tempo**: the unit takes every pitch-bend message on its TEMPO source as
   a tap (seen on a real unit: extra messages 5–30 ms apart gave 300 BPM). Two
   taps are sent per tempo, exactly 60000 ÷ BPM ms apart. The unit's reading
   can be off by about 1 BPM (seen: 200 BPM showed 199). Shortening the gap
   by 1 ms overshot to 204, so its tap timer is coarse; no correction is
   applied.
6. **Panel look**: the colours and the Recall and parameter screens follow
   photos of a real unit (yellow-green LCD, red billboard LEDs, red and green key LEDs, a green EDITED LED,
   green meters). The LCD resolution (240 × 100 dots here), the fonts and the
   Utility and Routing screens are approximations; the Store page follows a
   photo of the unit's. The SELECT grid's
   fixed block places come from one photo (ROM 7: CPR FIL / PIT / REV) and
   the block-code order; PAN, DLY, DRV and CHO's places are inferred.
7. **Routing and sub-algorithms**: found by comparing ROM 1–225
   (`docs/samples/gforce-rom-*.syx`, all 225 presets) with the
   manual's preset list, not by single-change dumps (see "Record map from ROM
   1–225" in `docs/SYSEX_FORMAT.md`). The grid at `0x28` (8 columns × 4 rows,
   column by column) and its block codes fit all 225 presets, and the unit's Effects
   display matches them for ROM 1–7 and 9 (photos), which also show every
   block code with its box name. Only the grid is confirmed; the per-block
   bytes are not. Four sub-algorithm names were read off the unit's LCD:
   Reverb 1 ADVANCED (ROM 1), Filters 2 WAH-WAH (ROM 7), Delay 4 ONE-TAP
   (ROM 3) and Compressor 1 ADVANCED (ROM 203). These show the bytes do *not*
   follow the manual's order. Every other name is a guess from the preset
   descriptions and is shown with a trailing `?` (for example `DETUNE?`). An
   unknown value shows as `SUB n`.
8. **Compressor parameters**: THRESHOLD, RATIO, KNEE MODE, RELEASE, IN LEVEL
   and OUT LEVEL match photos of ROM 203's Edit page, but only Ratio step 12 (16:1) is seen;
   the other steps follow the usual TC series and show with a `?`. The
   editing ranges (Threshold, In and Out Level −40 … 0 dB, Release 0 … 100
   dB/s) are not in the manual.
9. **GLOBAL parameters**: every effect block keeps Mix Level, In Level, Out
   Level and Mute Mode right after its sub-algorithm byte. Photos confirm
   Filters Mix (ROM 7), Compressor In and Out Level (ROM 203) and all four
   in the Reverb (ROM 1); for the
   other blocks the layout is inferred from all 225 ROM presets. Mute Mode
   values 3–4 appear only in Delay, Pitch and Reverb, as the manual says;
   a photo of ROM 1's Reverb confirms 3 = FX IN and the order of the unit's
   list (0 Mix 0%, 1 FX Out, 2 Output, 3 FX In, 4 Input). The editor leaves
   out Mix for the Compressor (its page has none) and Out Level for Pan+Trem
   and Chorus (always 0). The level ranges (−40 … 0 dB) are not in the
   manual.
10. **Single-step edits**: `docs/samples/gforce-edit-parameters-1.syx` is ROM 1–3 with
   every parameter moved one step and photographed, so each changed byte is
   one parameter. The Noise Gate, the One-tap Delay's Time, Feedback and Pan,
   the Advanced Chorus's Depth, Delay, Golden Ratio, Phase Reverse, Curve and
   Phase, and the whole Advanced Reverb come from it (with
   `gforce-edit-parameters-2.syx`, which gave the Reverb distinct values). These
   bytes mean other things in other sub-algorithms, so the editor shows them
   only in the sub-algorithm they were seen in. Value names beyond the ones
   seen (Curve, Room Size, the colors, Ratio) show with a `?`; all 17 Tempo
   values are placed (photos and the edit-parameters-3/3-3 dumps). LFO Speed (Chorus, Pan+Trem, Phaser) uses the
   unit's whole table, 104 steps from 0.050 to 19.2 Hz, read from a video of
   the SPEED values, plus OFF below them, stored as FF (-1). The Delay cut filters
   use 10 Hz × 1600^(n/100) (10 Hz … 16 kHz) with three significant digits,
   which reproduces all sixteen steps photographed. The Output page is global and not in the dump.
   16-bit values (Delay Time, Pitch) are stored high byte first: that
   reading gives the One-tap's 0–1480 ms and the Pitch's ±1200 cents across
   all presets, and photos of ROM 3 and ROM 11 match it.
11. **Photos of single presets**: later Edit
   pages were read from photos of ROM and G-Card presets against their
   dumps. Card 1-76 placed the Phaser (Speed, Tempo, Depth, Order), the
   Advanced Tremolo's Curve, Fixed 2 Voice and the Stereo Delay, and showed
   the Chorus Curve and Phase bytes were swapped. The Stereo Delay's Tempo byte `0x1E4` is
   confirmed by ROM 196 (1/4).
   Card 1-83 placed the Formant (vowels Start/Thru/End, Resonance,
   Age/Sex), the Quad-tap's four times, the Simple Reverb (Type, Decay, Pre
   Delay, Level, Color) and showed the Chorus Delay is 16-bit (`0x242`).
   Nine vowels are named (HEAT, HIT, HAD, BUT, FATHER, ALL, BOOT, FOOT,
   BIRD, HEAD: all ten, from cards 1-83, 1-78 and ROMs 157, 176). The Simple Reverb types
   follow the manual's list, which the ROM preset names fit; ROOM, CLUB,
   CHURCH, CATHEDRAL, GRAND HALL, FAST and SLOW DECAY, PLATE and
   SPRING, HALL: all ten are seen. The Quad-tap's per-tap Tempo
   bytes `0x1EA`–`0x1ED` are inferred.
   Card 1-89 placed the Advanced Flanger (Feedback, Cross Feed) and the
   Surround Panner (Curve SINE = 2, Pulse Width), confirming one LFO curve
   table. The Advanced Tremolo's Pulse Width at `0x1AC` is inferred from it.
   Card 2-1 placed the Resonance filter (Type, Locut/Hicut Fr., Lo/Hi
   Reson.) and Intelligent 2 Voice (Key, Scale, Mode, Voice 1/2), and showed
   Ratio 15 as INFINITE:1. Card 1-97 later showed Lo Reson. is `0x188` and
   Hicut Fr. `0x189`, with sweeps 20 Hz × 250^(n/100) and 150 Hz × 100^(n/100)
   (cards 2-2 and ROM 173 then showed 182 Hz, 3.77 kHz, 492 Hz and 9.04
   kHz, as predicted). Guesses: Key/Scale/Mode bytes
   (all 0 on the photo; card 1-36 "E Dorian" fits Key 4, Scale 1), the
   scale names after Ionian (mode order) and Voice values other than 8.
12. **■ on linked parameters**: as on the unit, the Edit page puts ■ before
   a value that a modifier link moves (photos of cards 2-1, 2-12, 2-40, 2-89,
   ROMs 66, 157, 176). Only parameters whose link ID is known get it: every
   block's Mix, In and Out Level, One-tap PAN (5416), Phaser SPEED/DEPTH,
   Resonance LOCUT/HICUT FR. and Formant AGE/SEX/RESONANCE. 5416 also
   appears in Stereo, Dual and Quad-tap presets, where it may mean another
   parameter.
13. **Dual Two-tap**: cards 2-45 and ROM 157 place both DELAY LINE pages
   (Time 1/2, Tempo 1/2, Feedback 1), line by line; Feedback 2 and the
   rest of each line aren't placed yet.
14. **Storing a factory preset**: STORE after a ROM or card recall starts on
   the first empty User slot. One photo shows the unit doing that (ROM 17 →
   USER 1 ◂EMPTY▸, with User 1 empty); whether it picks the first empty slot
   or something else, such as the last slot stored, is a guess.
15. **The Input page's gate curve**: drawn to match nine photos of the unit
   (SOFT and HARD; THRESHOLD 0, -30 and -60 dB; MAX DAMPING 0, 31 and 90 dB):
   axes from -80 to 0 dB, 1:1 above the threshold, then about 3 dB (SOFT) or
   7 dB (HARD) of damping per dB below it, up to Max Damping. The slopes were
   measured on photos taken at an angle, so they are approximate. A selected
   OUT bar is drawn like the selected In bar, a guess.

Bytes the editor doesn't understand are kept exactly as received. A received
bank that is sent back unedited is byte-identical.

## TODO

Open features and checks for the editor. Questions about the dump format
(undecoded bytes, the SysEx ID) are under "Open questions" in
`docs/SYSEX_FORMAT.md`.

- **I/O SETUP → Control page** (manual p.23), drawn like the unit's, for
  sending live MIDI to the unit. Each function's source is set on the unit
  (Pedal, MIDI basic, MIDI Omni or MIDI 1–16, then Pitch bend, Aftertouch,
  Note-on-key, Controller 0–127 or Prg. Change). These settings are global
  and not in the dump, so the editor keeps its own copy, which must match
  the unit's. Functions:
  - **Main Vol.**: the master Out Level, the only Out section setting with
    MIDI control. The mapping of controller values to dB is not documented.
  - **Effect Bypass**: the nine block bypasses, so a block key bypasses on
    the unit at once, not only in the stored preset.
  - **Bypass** (overall) and **Tuner**, for the BYPASS and TUNER keys.
  - **Tempo**: already used by the TEMPO page; it would move here.
  - **Ext. 1–8**: the modifier inputs, for live control of linked
    parameters.
  - **Board factory defaults** (ADA MXC, Roland FC-200 and others): their
    assignments, if the manual or the unit gives them.
- **Out section**: Speaker Filters, Locut, Hicut and the Out Level have no
  known SysEx and are not in the dump, so OUT can be selected but not edited.
  Its page could open if a message for them is ever found.
- **MIX tab**: Mix and In Level of every block on one page (both decoded);
  the meters can't be shown, and the layout needs a photo.
- **LAYOUT tab**: move, insert and delete whole columns and rows. Check on
  the unit what happens with a full grid, and whether deleting a column
  with blocks in it un-routes them.
- **Store DELETE tab**: the Store page's Delete, as CLEAR does now.
- **MOD page**: show the modifier links (decoded at `0x76`) as the unit
  does; editing needs more target parameter IDs.
- **Assumption 14**: the manual's Quick Store (p.24) states that an edited
  factory preset goes to the first empty User slot; move it out of the
  assumptions.

## Decoding more parameters

Each parameter needs two dumps that differ by one known change. Take a dump,
change one parameter of one User preset by one step on the unit, store it, and
take a second dump. Note the block, the parameter and both values. Add the
files to `docs/samples/`, the offset to `PARAMS` in `src/model.ts`, the
finding to `docs/SYSEX_FORMAT.md` and a test to `tests/run.ts`.

## Layout

```
assembly/index.ts      AssemblyScript block codec  → public/gforcecodec.wasm
src/codec.ts           wasm loader / wrapper, dump framing
src/model.ts           User bank and 614-byte preset model, decoded parameters
src/midi.ts            Web MIDI transport
src/savefile.ts        SAVE .SYX with a chosen name (shared by all editors)
src/app.ts             panel logic, modes, librarian
src/ui/components.ts   wheels, keys, pixel LCD and 5×7 font, LED billboard
src/ui/screens.ts      LCD pages: Recall, Store, parameter list, Utility, Routing
src/rom.ts             names of the 225 ROM presets (from the manual)
src/gcard.ts           names and blocks of the 245 G-Card presets (from dumps)
src/clock.ts           tempo from incoming MIDI clock
docs/G-Force_Manual_EN.pdf  TC Electronic owner's manual
docs/388-tcelectronicGForceBrochure.pdf  G-Card manual and preset list
docs/SYSEX_FORMAT.md   the dump format, as recovered
docs/samples/          User bank dumps from a real G-Force
tests/run.ts           tests
```

## License

Copyright (C) 2026 Alessandro Pilotti

`AGPL-3.0-or-later`, see the repository [LICENSE](../LICENSE).
The owner's manual and the G-Card manual in `docs/` belong to TC Electronic. It is included for
reference only and is not covered by the license.

TC Electronic is a trademark of MUSIC Tribe Global Brands Ltd. This editor is
unofficial and not affiliated with or endorsed by TC Electronic or MUSIC Tribe;
see [Trademarks](../README.md#trademarks).
