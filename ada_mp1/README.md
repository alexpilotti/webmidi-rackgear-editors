# ADA MP-1 Editor

A browser editor and librarian for the **ADA MP-1 MIDI programmable tube
preamp** with the **2.x software** (tested against 2.01 dumps). It talks to the
unit over Web MIDI SysEx and draws a front panel modelled on the MP-1 itself.

- **TypeScript + WebAssembly**: the SysEx codec (frame, checksum) is written in
  AssemblyScript (`assembly/index.ts`) and compiled to `public/mp1codec.wasm`.
  The UI is plain TypeScript, built with Vite.
- **Lists all programs**: 1–128, showing voicing, overdrives, master, the four
  EQ bands, effect loop and chorus.
- **Labels (editor only)**: the MP-1 stores no names. You can label programs in
  the list: double-click a row, press L, or use LABEL PROGRAM; Enter (or
  clicking away) keeps the label and Esc cancels. Labels are kept in the
  browser and saved inside `.syx` files from SAVE .SYX, but never sent to the
  unit. Unchanged factory presets show their factory name in grey.
- **Edits them**: the panel works like the unit. EDIT, then a parameter key and
  ▲▼; STORE, then BANK/▲▼ and a ones digit.
- **Reads and writes the unit**: read the current sound or all 128 memories,
  send a sound to the working register (LIVE does this after every edit), send
  all memories, and load or save `.syx` files. **FACTORY 1–69** loads the 69
  factory presets, as read from a unit after a factory load.

## Running

```bash
cd ada_mp1
npm install
npm run dev      # http://localhost:5173
npm test         # codec / model tests (Node 22+)
npm run build    # static site in dist/
```

Web MIDI with SysEx needs Chrome, Firefox, Edge or Opera, served from `localhost` or HTTPS.

## Using it with the MP-1

1. Connect MIDI OUT → MP-1 MIDI IN and MP-1 MIDI OUT → MIDI IN.
2. On the MP-1, set a single MIDI channel (MIDI CHNL, not ALL or OFF) and turn
   **Memory Protect OFF**: press STORE, then hold BANK and press 8. The display
   reads "Protect OFF". (Release BANK too early and the unit waits for a store
   location instead; press STORE to cancel.)
3. Press **CONNECT**, then pick the ports and the same channel under **CH**.
   Once the browser has granted MIDI access, reloading the page reconnects to
   the saved ports by itself.
4. **READ ALL** reads the 128 programs; **READ CURRENT** reads the sound being
   played into the edit buffer. The unit can also push them: STORE, hold BANK,
   press 5 (current) or 6 (all).
5. Edit, then STORE in the editor. A `*` marks programs that differ from what
   the MP-1 holds.
6. **SEND ALL** writes all 128 programs ("Loading" on the unit).
   **SEND CURRENT** sends the edit buffer to the working register: you hear it
   at once and can store it on the unit itself.
7. **SAVE .SYX** asks for a file name: Chrome, Edge and Opera open the system
   Save dialog (name and folder); other browsers ask for a name and save it to
   the downloads folder. The last name loaded or saved is offered next time.

The MP-1 ignores MIDI while EDIT, STORE, PRGM or MEM is active on its own panel.
Turn Memory Protect back ON when you are done.

## Panel

| Control | Play mode | Edit mode |
|---|---|---|
| BANK, 0–9 | BANK, then ▲▼ for 0–12, then a ones digit selects 1–128; a digit alone stays in the bank | 2–9: OVER DRIVE 1, OVER DRIVE 2, MASTER GAIN, BASS, MID, TREBLE, PRESENCE, EFFECTS LOOP (BANK, 0 and 1 do nothing) |
| ▲ ▼ | next / previous program | change the selected value |
| EDIT | enter edit mode ("Edit") | leave it, abandoning unstored edits |
| STORE | choose a location (BANK/▲▼, then a ones digit); STORE again cancels | same, storing the edit |
| MIDI CHNL | ▲▼ picks the unit's channel 1–16; press again to keep it | CHORUS DEPTH |
| PRGM | MIDI program change mapping: done on the unit, not in the SysEx data | CHORUS RATE |
| MEM | as PRGM | VOICING |

The selected parameter's LED blinks; EDIT blinks once something changed. DIST
and CLEAN light for the tube voicings; Solid State reads "S.S.". Changing the
voicing resets Master Gain to 0, as the unit does. CLIP LEDs, INPUT and
OUTPUT LEVEL are decoration: the output level is not in the SysEx data,
so the knob does not turn.

Keyboard: ←/→ = ▼/▲, ↑/↓ move through the list (or change a value in edit
mode), B and 0–9 = BANK and the digit keys, C = MIDI CHNL, P = PRGM,
M = MEM, E = EDIT, S = STORE, L = label the program, Enter = store to the
shown location, Esc = cancel, Delete = clear the program. The panel's
readout shows the selected value; the list shows every program's values.

## Protocol

See [`docs/SYSEX_FORMAT.md`](docs/SYSEX_FORMAT.md). In short:
`F0 0D ch cmd 01 payload ck F7`, checksum = two's complement of the sum,
11 raw bytes per program. `tools/sysex-scan.html` is the read-only page used to
find the requests; the replies it recorded are in `docs/samples/`.

## Assumptions to verify on hardware

Reads were tested on a real unit (2.01). Everything else is tested against a
simulated unit only.

- **Writing**: `09` with address `7F` loads the working register and `0B`
  rewrites all memories, with the same frame and checksum as the replies. Not
  yet sent to a unit.
- **Program change**: the editor sends program change *n − 1* for program *n*
  and follows program changes from the unit on its channel. This assumes the
  factory one-to-one MIDI map.
- **Panel**: drawn from photos of a 2.01 unit, including which key carries
  which edit function. Colours are approximate. In edit mode BANK, 0 and 1
  are ignored by the editor; what the unit does with them is not known.
- **EQ dB values**: from the v1 table (bass/treble ±16 dB). The v2 manual says
  ±18 dB but gives no table.
- **Chorus rate**: shown as the raw 0–100 value (0 = off); the manual only
  says .1 Hz to 10 Hz.
- **Readout spellings** ("Edit", "tUBE", "S.S.", "In", "Out", "0db", "LoAdEd")
  follow the manuals where they give them; others are guesses.

## Files

| Path | Role |
|---|---|
| `assembly/index.ts` | SysEx frame + checksum codec → `public/mp1codec.wasm` |
| `src/codec.ts` | wasm loader, command constants, `.syx` splitting |
| `src/model.ts` | `Program` (11 bytes), `Bank` (128), display tables, factory presets |
| `src/labels.ts` | editor-only labels as an `F0 7D "MP1L"` message in `.syx` files |
| `src/midi.ts` | `Mp1Midi`: Web MIDI, request / reply |
| `src/savefile.ts` | SAVE .SYX with a chosen name (shared by all editors) |
| `src/app.ts` | panel modes, MIDI flows, librarian, rendering |
| `src/ui/components.ts` | INPUT jack, static Output Level knob, membrane keys, LED readout |
| `docs/ADA-MP1-manual-version-1.pdf`, `-version-2.pdf` | owner's manuals (v1: SysEx tables, presets 1–29; v2: 2.x features, 69 presets) |
| `docs/samples/` | `default_patches.syx`: all memories read after a factory load (programs 70–128 cleared to empty); `mp1-current-sound.syx`: a current-sound reply; `mp1-scan-log.txt`: the scanner's log of the first replies |
