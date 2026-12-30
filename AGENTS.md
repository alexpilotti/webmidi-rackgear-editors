# Rack unit editors — agent guide

This repository holds WebAssembly + TypeScript web apps that connect to MIDI
rack units. Each app lists all of the unit's patches and lets the user edit them.

- The UI must resemble the unit itself.
- Each app lives in its own folder with its own `package.json`, `README.md`,
  docs and tests.
- The repository root holds only repo-wide files:
  - `AGENTS.md`
  - `README.md`: the overview of all editors, plus the License and Trademarks
    sections
  - `LICENSE`
  - `.gitignore`
  - the `.claude/` tooling config
  - `.github/`: the GitHub Pages workflow (`workflows/pages.yml`) and the
    landing page (`pages/index.html`) that links to every editor
- A new unit adds a row to the root README's table, and gets its own README.
  It also needs an entry in the `matrix.app` list of
  `.github/workflows/pages.yml` and a card on `.github/pages/index.html`,
  including its brand in that page's footer.

| Folder | Unit | Dev port |
|---|---|---|
| `ada_mp1/` | ADA MP-1 MIDI programmable tube preamp | 5180 |
| `korg_a2/` | Korg A2 Performance Signal Processor | 5178 |
| `marshall_jmp1/` | Marshall JMP-1 valve MIDI pre-amp | 5179 |
| `soundsculpture_switchblade/` | Sound Sculpture Switchblade audio matrix | 5182 |
| `tc_gforce/` | TC Electronic G-Force guitar effects processor | 5181 |

`sysex_capture/` is not an editor: it is a standalone, receive-only page
(`index.html`, no build, no `package.json`) that records every SysEx message on
a MIDI input and saves them in one `.zip`, for users' bug reports and for
recording units that have no editor yet. The Pages workflow copies it in the
assemble step; it is not in `matrix.app`. It must never send MIDI.

## Shared conventions

All apps use the same stack and structure:

- **Stack:** AssemblyScript for the SysEx codec (`assembly/index.ts` →
  `public/*.wasm`, no imports, gitignored build output) and Vite + TypeScript
  for the UI. No app uses a UI framework.
- **Layout:** `src/codec.ts` loads the wasm; `src/midi.ts` is the Web MIDI
  transport; `src/app.ts` holds panel modes, MIDI flows, librarian and
  rendering; `src/ui/components.ts` holds knobs, keys and displays; all styling
  is in `src/style.css`.
- **Tests:** `tests/run.ts` uses no framework. Run with `npm test`
  (Node 22+, `--experimental-strip-types`).

Run these from the app's folder after changes:

```bash
npm test
```

```bash
npx tsc --noEmit
```

```bash
npm run build
```

Rules for all apps:

- **Unknown bytes are preserved.** Models edit bytes in place. Data sent back
  unedited must stay byte-identical.
- **Guesses are documented.** Anything not stated by the docs is listed under
  "Assumptions to verify on hardware" in the app's README.
- **No hardware tests yet.** Everything has been tested against simulated
  units, not hardware (the JMP-1, G-Force, MP-1 and Switchblade tests do use dumps
  recorded from real units, Switchblade `0A` writes work on the user's
  8B, and a G-Force User bank sent one block at a time, 60–150 ms apart, loads on the user's
  unit). Don't claim other hardware behaviour is verified.
- **Rack look.** The UI is a 19" rack: the unit's front panel, a value strip
  (not in the G-Force editor, whose LCD pages show the values, nor in the
  MP-1 and JMP-1 editors, where labels are typed in the list; the Switchblade
  editor has a patch matrix in its place, shown as a grid or as devices), a MIDI unit
  and lists.
  It is laid out at a fixed 1520px width and scaled with
  CSS `zoom`. Text uses the Helvetica font stack. Hardware LEDs keep their real
  colours.
- **Trademarks.** Brand names are used only to identify the hardware.
  - Panels recreate the layout but never use official logo artwork: brand
    names are set in ordinary fonts.
  - Every editor page ends with a `footer.disclaimer` ("Unofficial editor ·
    not affiliated with or endorsed by …").
  - The root README has a Trademarks section. Add each new unit's brand to
    both places.
  - Claim only marks known to be registered, such as the brand name.
    Model numbers (A2, JMP-1) are not claimed; they are only "used to identify
    the hardware".
- **Simulating a unit.** `window.a2` / `window.jmp1` / `window.gforce` / `window.mp1` / `window.switchblade` expose the `App`. To test
  MIDI flows, replace `app.midi.output` with a fake whose `send()` replies
  through `app.midi.handle(bytes)`. For the JMP-1, also set `app.midi.input` so
  RECEIVE DUMP is enabled. Tests in the browser pane leave data in its
  `localStorage`; clear it afterwards.
- **Reconnecting.** Every app reconnects on page load with the same
  `autoConnect()` / `portsSummary()` pair in `src/app.ts`, called from
  the `App` constructor. It queries
  `navigator.permissions.query({ name: 'midi', sysex: true })` and connects
  only when the state is `granted`, then restores the saved ports through
  `refreshPorts()`. It never triggers the permission prompt; that only comes
  from CONNECT. Keep the code identical across apps (only the MIDI class name
  and the "pick the ports" message differ). A new app copies it, and a change
  to one copy goes to all of them.
- **Saving files.** Every SAVE button lets the user choose the file name,
  through `saveSyx()` in `src/savefile.ts`: the system Save dialog
  (`showSaveFilePicker`) where the browser has it, else a name prompt and a
  download. It offers the last name loaded or saved, kept under a
  `<app>-filename` localStorage key (`a2-`, `jmp1-`, `gforce-`, `mp1-`, `sb-`); the
  A2's SAVE PROG instead offers a name built from the program. Other files
  (the Switchblade's device backups, `.json`) pass a `FileKind`. `savefile.ts`
  is identical in every app: a new app copies it, and a change to one copy
  goes to all of them.
- **Dev server.** The browser pane's `preview_start` with `.claude/launch.json`
  has hung in this environment. Instead, start Vite from the shell in the
  background:
  `cd <app> && node node_modules/vite/bin/vite.js --port <port> --strictPort`
  Then open the URL with `preview_start` and a `url`.

---

## Korg A2 (`korg_a2/`)

The PDFs in `korg_a2/docs/` are the source of truth for the A2's SysEx
messages, parameters and chains. User docs, the protocol summary and the
unverified assumptions are in `korg_a2/README.md`.

| Path (in `korg_a2/`) | Role |
|---|---|
| `assembly/index.ts` | Korg 7-in-8 pack/unpack → `public/a2codec.wasm` |
| `src/sysex.ts` | SysEx builders and parsers (header `F0 42 3n 2D`) |
| `src/program.ts` | 64-byte program model (`Program`) |
| `src/effects.ts` | 44 effect groups, their parameters, and the 97 chains |
| `src/midi.ts` | `A2Midi`, request/reply via `waitFor` |
| `src/ui/components.ts` | `Knob`, `Lcd` (40×1), `SevenSeg` |

### Where the A2 docs are

The PDFs are mostly scans; `pdftotext` returns nothing for them, so use OCR
(`pdftoppm` + `tesseract`) or read the page images.

- `korg_a2/docs/Korg_A2.pdf`
  - pp.33–34: MIDI implementation, message formats, TABLE 1 (program layout)
  - pp.41–78: effect parameters, names and ranges
  - p.4: front panel drawing
  - p.9: LCD display format
- `korg_a2/docs/Korg-A2ProgramChainList.pdf`: the 97 chain diagrams.
- `korg_a2/docs/Korg-A2EffectParameterList.pdf`: the same parameters in Japanese.

### A2 rules

- **Encoding guesses live only in `src/effects.ts`.**
- **LCD colour:** the LCD and LCD-like screens use a blue backlight
  (`--lcd-bg`, `--lcd-bg-2`, `--lcd-ink`), not green.
- **Other colours:** red program display; green/amber meter.

---

## Marshall JMP-1 (`marshall_jmp1/`)

User docs are in `marshall_jmp1/README.md`.

| Path (in `marshall_jmp1/`) | Role |
|---|---|
| `assembly/index.ts` | Dump codec: header, 10 blocks, checksums ↔ 1280-byte stream → `public/jmp1codec.wasm` |
| `src/model.ts` | `Bank` (stream, mapping tables), `Patch` (10 bytes), handbook factory sounds |
| `src/midi.ts` | `JmpMidi`: raw SysEx listener, `waitForSysex`, program change |
| `src/ui/components.ts` | `Knob` (Data wheel), `LedKey` (round key + LED), `SevenSeg` (with decimal points) |
| `docs/JMP1_Handbook_EN.pdf` | Marshall handbook (Nov '98); has text, so `pdftotext` works |
| `docs/SYSEX_FORMAT.md` | The dump format, with disassembly evidence |

### JMP-1 rules

- **The format is reverse-engineered, not documented.** The handbook gives no
  byte layout. `docs/SYSEX_FORMAT.md` was recovered from the 2004 freeware
  JMP-Editor 0.9.03, by static analysis of its unpacked installer (never run).
  Keep that doc in sync with any format change.
- **Real dump:** `docs/samples/marshall-jmp1.syx` comes from a real unit, and
  the tests check against it.
  - Tones are value + 7 (`TONE_OFFSET`).
  - The mode byte is a set of relay bits: decode by bits and change only the
    bits you need. Don't use a lookup table.
- **No dump request exists.** The user must press PATCH + VOLUME on the unit.
  Sending a dump rewrites all memory (memory lock must be off). The unit
  accepts only SysEx and Program Change, so LIVE edits work by re-sending the
  whole dump plus a program change.
- **No patch names on the unit.** The UI calls them "labels (editor only)" and
  must keep saying so.
  - Labels, the editor memory and settings are kept in `localStorage`
    (`jmp1-names`, `jmp1-memory`, `jmp1-editor`).
  - `.syx` files carry labels as an extra `F0 7D "JMP1L"` message
    (`src/labels.ts`). This message is never sent to the unit.
- **Panel look.** Follow the handbook p.12 drawing:
  - brushed-gold rack face (`--chassis-*` variables, as on the real unit; the
    handbook drawing is monochrome), with Input/Phones jacks and Output Level
    on the left
  - a dark rounded inset holding the script logo, a 4-digit red display
    (Patch | Data), Patch/Store keys, the Data wheel, and two rows of seven
    round keys with red LEDs
  - Power on the right
- **Display codes:**
  - `In nn` / `to nn` / `ot nn` for MAP, where a decimal point marks 100–127
  - `Ch nn` / `Chon` for the MIDI channel
  - `--` while waiting for a dump, and `Er` on a bad dump

---

## TC Electronic G-Force (`tc_gforce/`)

User docs are in `tc_gforce/README.md`. Open work is its TODO section;
open format questions are under "Open questions" in `docs/SYSEX_FORMAT.md`.
Add new items there, and remove them when done.

| Path (in `tc_gforce/`) | Role |
|---|---|
| `assembly/index.ts` | Block codec: nibbles, checksum, header count → `public/gforcecodec.wasm` |
| `src/codec.ts` | Dump framing: header + 137-byte blocks ↔ byte stream |
| `src/model.ts` | `Bank` (magic, 100 stored flags, 614-byte records), `Preset`, decoded `PARAMS` |
| `src/midi.ts` | `GfMidi`: raw SysEx listener, paced sending with Web MIDI timestamps |
| `src/ui/components.ts` | `Knob` (Parameter/Value wheels), `PanelKey` (key + LED), `GraphicLcd` (dot framebuffer, 5×7 font), `Billboard` (14×5 LEDs) |
| `src/ui/screens.ts` | LCD pages drawn like the unit's: Recall, Store, parameter list, Utility, Routing |
| `src/rom.ts` | Names of the 225 ROM presets, from the manual's preset list |
| `src/gcard.ts` | Names of the 245 G-Card presets (card banks 1–3), from the G-Card manual's preset table, spelled as the unit stores them, and their blocks, from `docs/samples/gforce-g-card-*.syx` |
| `docs/388-tcelectronicGForceBrochure.pdf` | G-Card manual (software 1.13 changes, preset list); `pdftotext -layout` works |
| `src/factory.ts` | Loads the 225 ROM and 245 G-Card presets from `docs/samples/gforce-rom-*.syx` and `gforce-g-card-*.syx` (bundled as assets), so a recalled factory preset fills the edit buffer and STORE copies it into a User slot |
| `src/clock.ts` | `ClockMeter`: tempo from incoming MIDI clock, for FOLLOW MIDI CLOCK |
| `docs/G-Force_Manual_EN.pdf` | TC owner's manual (a ManualsLib copy); has text, so `pdftotext` works. Page numbers here are the printed ones (PDF page = printed + 2): front panel pp.8–9; Recall p.17; MIDI setup and bank select pp.21–22; the blocks pp.33–51; MIDI implementation chart p.55; preset list pp.57–61 |
| `docs/SYSEX_FORMAT.md` | The dump format, as recovered from real dumps |
| `docs/PARAMETERS.md` | Every block, sub-algorithm and parameter from the manual, with LCD names and offsets as they are found |
| `docs/samples/*.syx` | User bank dumps from a real unit; the tests check against them |

### G-Force rules

- **The format is reverse-engineered, not documented.** TC never published it.
  Every finding comes from diffing dumps in `docs/samples/` that differ by one
  known change. Keep `docs/SYSEX_FORMAT.md`, `PARAMS` in `src/model.ts` and
  the tests in sync, and add the sample pair for each new parameter.
- **Only the whole User bank moves over MIDI.** The unit sends it with
  Utility → User Bank to MIDI, and receives it after Utility → MIDI to User
  Bank is armed. No request, single-preset or parameter message is known, so
  there is no live editing.
- **Slots after the last stored one are not in the dump**; empty slots below
  it are 614 zero bytes. `Bank.stream()` rebuilds the dump and must stay
  byte-identical for unedited banks.
- **Undecoded bytes are edited raw** (the LCD's PRESET DATA - RAW page), never guessed at.
- **Use the local manual.** Read `docs/G-Force_Manual_EN.pdf` instead of
  fetching the manual online.
- **Panel look.** Follow the manual's front panel drawing (pp.8–9 of the
  printed manual): power, IN/OUT knobs, brand, card slot; the window with
  input meters, graphic LCD and LED dot-matrix billboard with EDITED / MIDI IN
  / PEDAL / OVERFLOW; EFFECTS CONTROL (BYPASS, TUNER, TEMPO and the nine block
  keys); CONTROL (RECALL, STORE, EFFECTS, MOD, I/O SETUP, UTILITY); arrows,
  EXIT, ENTER and the PARAMETER / VALUE wheels.
- **LCD.** A yellow-green graphic LCD with dark dots (`--lcd-*`), drawn dot by
  dot. Recall shows SELECT / BANK / PRESET boxes and the name in a big font;
  parameter pages show a framed title, a PARAM tab, a ▶ list and a bar graph.
  The billboard is a 14×5 grid of red LEDs showing the preset number.

---

## ADA MP-1 (`ada_mp1/`)

User docs are in `ada_mp1/README.md`. Software 2.x only (2.01 confirmed).

| Path (in `ada_mp1/`) | Role |
|---|---|
| `assembly/index.ts` | Frame `F0 0D ch cmd 01 … ck F7` and checksum → `public/mp1codec.wasm` |
| `src/model.ts` | `Program` (11 raw bytes), `Bank` (128), display tables, 69 factory presets |
| `src/midi.ts` | `Mp1Midi`: raw SysEx listener, request / reply via `waitForSysex` |
| `src/labels.ts` | Editor-only labels as an `F0 7D "MP1L"` message in `.syx` files |
| `src/ui/components.ts` | `inputJack` (bezel, washer, hex nut, collar), `staticKnob` (Output Level, fixed), `MembraneKey` (key + LED), `SevenSeg` (4-character readout) |
| `docs/ADA-MP1-manual-version-1.pdf` | v1 manual: SysEx tables and display values (§10), presets 1–29 (§6.0); has text |
| `docs/ADA-MP1-manual-version-2.pdf` | v2 manual: 2.x panel, hidden commands, 69 presets; has text |
| `docs/SYSEX_FORMAT.md` | The 2.01 format with its evidence |
| `docs/samples/` | `default_patches.syx` (all memories after a factory load, 70–128 cleared; the factory-preset reference), `mp1-current-sound.syx` (`08`→`09` reply) and the scan log |
| `tools/sysex-scan.html` | Standalone read-only scanner used to find the requests |

### MP-1 rules

- **The v1 manual's SysEx section is wrong for 2.x.** 2.01 answers `08`
  (current, address `7F`) with `09` and `0A` (all) with `0B`; Overdrive 1 is the
  first byte. Keep `docs/SYSEX_FORMAT.md` and the tests in sync.
- **Writes (`09` to `7F`, `0B`) are untested on hardware.** Memory Protect must
  be OFF (STORE, hold BANK, 8) for replies and loads.
- **Not in the SysEx data:** the MIDI map (PRGM / MEM), the MIDI channel and
  program names. The UI calls labels "editor only"; labels and settings are in
  `localStorage` (`mp1-names`, `mp1-memory`, `mp1-editor`).
- **Panel look.** From the user's photos of their 2.01 unit (not the later
  "MP-1 Classic"): black panel with white legends; four CLIP LEDs in a row
  (INPUT, OD 1, MASTER, EQ, slanted above), INPUT, OUTPUT LEVEL (blue cap);
  the red readout with CLEAN/DIST on its left, "MIDI PROGRAMMABLE TUBE
  PREAMP" above in white italics, and the brand + MP-1 (white) below; ▲▼ stacked;
  14 blue membrane keys with black LEDs: BANK, 0, 1, 2–9, MIDI CHNL, PRGM,
  MEM. A grey band over 2 … MEM carries the edit legends (OVER DRIVE 1 on 2 …
  EFFECTS LOOP on 9, CHORUS DEPTH on MIDI CHNL, RATE on PRGM, VOICING on MEM)
  and widens into a grey tile behind the blue EDIT key. "MIDI PRGM CHANGE"
  sits under PRGM and MEM. A red STORE key at the far right. No power key
  (it is on the rear). Every part is placed at its measured position on the
  photo (`.mp1 .face` children are absolutely positioned in `src/style.css`).
  OUTPUT LEVEL is not in the SysEx data: drawn flat and not editable.

---

## Sound Sculpture Switchblade (`soundsculpture_switchblade/`)

User docs are in `soundsculpture_switchblade/README.md`. The 8, 8B and GL
memory maps are known; the user owns an 8B (revision 38), and a GL and an 8F
were read once with the test page. The 8F and ET are detected by the poll and
refused until their maps are decoded.

| Path (in `soundsculpture_switchblade/`) | Role |
|---|---|
| `assembly/index.ts` | Framing `F0 00 01 18 id …`, nibble packing, request builders, reply parser → `public/sbcodec.wasm` |
| `src/model.ts` | `ModelSpec` per poll code (with its `SetupLayout`: 8B or GL offsets), `Memory` (presets + setup image), `Preset` (99 bytes, 32 patch slots), `Setup` (741 bytes on the 8B, 816 on the GL), gain table |
| `src/midi.ts` | `SbMidi`: raw SysEx listener, request / reply via `waitForSysex` |
| `src/ui/components.ts` | `CharLcd` (2 × 20), `PanelKey` (MODE, SELECT, DOWN, UP/DOIT), LEDs |
| `src/devices.ts` | `DeviceSet` (editor-only devices owning jacks, their places) and the DEVICES view's geometry; no DOM (tested) |
| `src/ui/devicepanel.ts` | `DevicePanel`: the DEVICES view (device boxes, SVG cables, gain strip); holds no preset data |
| `src/ui/devicedialog.ts` | The device editor (BladeEdit's Hardware Assignments): devices, their jacks and box colours, jack names, FINAL OUT; BACKUP… / RESTORE… of the devices to a `.json` file |
| `docs/Switchblade_8B_Manual.pdf` | Sound Sculpture's 8B manual: setup, menus, Preset Manager, remote commands; has text, so `pdftotext` works. Printed page numbers are cited (PDF page = printed + 1) |
| `docs/Switchblade_GL_Manual.pdf` | Sound Sculpture's GL manual (16 × 16, 4 relays, 75 or 125 presets); has text |
| `docs/Switchblade_8F_Manual.pdf` | Sound Sculpture's 8F manual (8 × 8, at most 16 connections, 2 relays); has text. It names a "Switchblade System Exclusive Command Set" document, not found yet |
| `docs/SYSEX_FORMAT.md` | The protocol and memory map, recovered from BladeEdit 4.04 by static analysis, with the 8B results |
| `docs/samples/` | The first read of the user's 8B (log, replies `.syx`, memory image `0x8000`–`0x9FF3`), and three reads that differ only in the relay types (S/P). The tests check the 8B reads, and the GL map against a made-up GL memory. The GL and 8F reads belong to their owner: never add them to the repository |
| `tools/sysex-test.html` | Standalone read-only test page (sends only `0C`, `12`, `09`, `10`, `04`). One button after CONNECT (READ AND SAVE) finds the ports and channel, picks the 8B, GL, 8F or ET map from the poll, reads from the first preset to the end of the setup, falls back to `09` when blocks get no answer, returns the unit to PLAY on preset 1 and saves everything in one `.zip`; the step-by-step tools are under Advanced |

### Switchblade rules

- **The format is reverse-engineered, not documented.** The manual documents
  only the remote commands. Everything else comes from static analysis of
  Sound Sculpture's BladeEdit 4.04 (never run); keep `docs/SYSEX_FORMAT.md`
  and the tests in sync with any change. BladeEdit is not in the repository.
- **Never send `3E` / `3F`** (firmware upload, magic `6C 2B 3C 4D`) or any
  command the editor does not need. The editor builds only `04`, `09`, `0A`,
  `0C`, `10`, `11`, `12` and program changes.
- **The unit echoes every message** before its reply. Replies are matched by
  their letter (`L`, `R`, `I`, `P`); echoes carry a command byte (< `0x40`).
- **Reads:** `10` blocks from revision 38, else `09` per byte. **Writes:**
  only the bytes that differ from what was last read, `11` in 24-byte blocks
  from revision 41, else `0A` per byte, each read back and checked. `0A`
  writes work on the user's 8B (revision 38); `11` writes are untested.
  WRITE stays disabled until the unit is read.
- **Files:** `.syx` files hold `11` block writes of the presets and setup. LOAD
  also accepts the test page's replies file (echoed `10` + `P`). LOAD picks
  the model from the file (`fileModel()` in `src/codec.ts`): its poll reply,
  else GL when it has addresses from the GL setup (`0xBBA0`), else 8B.
- **Matrix views.** GRID and DEVICES (after BladeEdit's screenshots:
  devices owning jacks, wired on a panel; BladeEdit was never run) are two
  views of the same preset. `DevicePanel` keeps no preset data: it gets the
  patches and the placed devices on every render and edits only through the
  App (`editPatch`, `connectPatch`, `setPatchGains`, `removePatch`), so the
  views, the LCD and the list always agree. A change to how patches are
  edited goes to both views. Devices and their places are editor only
  (`sb-devices`, keyed by poll code); a jack belongs to one device at most.
  Each preset has its own panel (`scenes` in `DeviceSet`, places per
  preset): a device is on it when the user dragged it there from the device
  list, or when the preset's patches use its jacks; jacks no device owns show
  as one-jack boxes when used (or with ALL JACKS). Either way every patch is
  visible. DEVICES is the default; the chosen view
  is `view` in `sb-editor`.
- **Two models in the app:** `unit` is the model that answered the poll;
  `spec` is the model of the memory held (`bank.spec`), which the panel,
  matrix (8 × 8 or 16 × 16), list (75 or 125) and menus follow. WRITE refuses
  when they differ. On the first start (no `sb-memory` saved) a dialog asks
  for the model. The GL has no RELAY TYPES menu (its byte isn't found).
- **Panel look.** From the user's photo of their 8B: black panel with gold
  legends (`--gold`); "BALANCED CONTINUOUS MATRIX ROUTING SYSTEM" in spaced
  italics along the top; the brand on the left in ordinary fonts (no logo
  artwork); the 2 × 20 yellow-green character LCD (`--lcd-*`) with an
  underscore cursor; square keys DOWN, UP/DOIT, SELECT with └CLEAR┘ under the
  first two, then MODE apart; the PLAY (green), PROG (red) and CONTINUOUS (amber)
  LEDs stacked; "Switchblade" slanted and the model number on the right. No
  power switch on the front. The LCD menus follow the manual's MODE order;
  their exact wording is a guess. When PROG and CONTINUOUS light is a guess.
