# Sound Sculpture Switchblade Editor

A browser editor and librarian for the **Sound Sculpture Switchblade**
MIDI-programmable audio matrix. It talks to the unit over Web MIDI SysEx and
draws a front panel modelled on the unit, with a patch matrix under it
(a grid, or the devices wired to the unit, as in BladeEdit).

- **TypeScript + WebAssembly**: the SysEx codec (framing, nibble packing,
  requests and replies) is written in AssemblyScript (`assembly/index.ts`) and
  compiled to `public/sbcodec.wasm`. The UI is plain TypeScript, built with
  Vite.
- **Models**: the **Switchblade 8 and 8B** (75 presets, 8 inputs × 8
  outputs, 2 relays) and the **Switchblade GL** (125 presets, 16 × 16, 4
  relays). FIND UNIT also recognises the 8F and ET by their poll reply, but
  their memory maps are not decoded yet, so the editor refuses to read them.
  The panel, matrix, list and menus follow the model of the memory the editor
  holds: the one picked on the first start (the editor asks: 8B or GL, the
  models read on real units), then the unit
  read last or the file loaded last.
- **Lists all presets**: 1–75 (8B) or 1–125 (GL), with name, number of
  patches, autosweep, relays and program changes.
- **Edits them**: the patch matrix (start and end gain, ▲/▼ controller), the
  name, the MIDI OUT program changes, the control outputs (relays) and the
  autosweep. The setup's input and output names, output MIDI channels,
  remote-adjust flags and controller numbers are edited too.
- **Reads and writes the unit**: reads the setup and every preset, or one
  preset. WRITE sends only the bytes that differ from what was read, and reads
  each one back to check it. LOAD / SAVE .SYX keep the presets and setup in a
  file.

## Running

```bash
cd soundsculpture_switchblade
npm install
npm run dev      # http://localhost:5173
npm test         # codec / model tests (Node 22+)
npm run build    # static site in dist/
```

Web MIDI with SysEx needs Chrome, Firefox, Edge or Opera, served from `localhost` or HTTPS.

## Using it with the Switchblade

1. Connect MIDI OUT → Switchblade MIDI IN and Switchblade MIDI OUT/THRU → MIDI IN.
2. Put the unit in **PLAY** mode (green PLAY LED). It answers SysEx only in
   PLAY or REMOTE (manual p.18).
3. Press **CONNECT** and pick the ports. Reloading the page later reconnects
   to the saved ports by itself.
4. **FIND UNIT** polls the channel set in **CH** first, then the other MIDI
   channels from 1 to 16, sets **CH** to the first that answers and asks the firmware revision (shown under MIDI). If the unit is
   another model than the memory the editor holds (an 8B after loading a GL
   file, say), the editor switches to a blank memory of the unit's model. It
   asks first when the memory it holds isn't blank.
5. **READ ALL** reads the setup and every preset (75 on the 8B, 125 on the GL; about 10 s on firmware
   with block reads). **READ PRESET** reads the selected one.
6. Edit. A `*` marks presets that differ from the unit; `SETUP *` marks a
   changed setup.
7. **WRITE** writes the changed bytes and checks each one. It is disabled until
   the unit has been read, so the editor knows what the unit holds.
8. **PLAY ON UNIT** sends EXIT REMOTE: the unit returns to PLAY on the
   selected preset.
9. **SAVE .SYX** asks for a file name: Chrome, Edge and Opera open the system
   Save dialog (name and folder); other browsers ask for a name and save it to
   the downloads folder. The last name loaded or saved is offered next time.

Selecting a preset in the list sends a program change to the unit once it has
been found. A program change from the unit on its channel selects the preset
in the editor.

## Panel

| Control | What it does |
|---|---|
| MODE (Tab) | PLAY → PROGRAMMING SELECT (PRSET, SETUP, PRSTMNGR) → the group's menus → PLAY |
| SELECT (Enter) | moves the cursor (underscore) to the next item |
| DOWN / UP/DOIT (↓ / ↑) | change the item under the cursor; in PLAY, select the preset. Gains wrap around: DOWN goes OFF → 0 → −3 dB …, UP goes … −3 → 0 dB → OFF |
| DOWN + UP/DOIT (Delete) | the menu's clear (CLEAR on the panel): name, all patches, MIDI OUT burst; under PRSET, the whole preset |

The keys are in the unit's order: DOWN, UP/DOIT, SELECT, then MODE. The three
LEDs show:

- **PLAY** (green): play mode.
- **PROG** (red): lit in the programming menus.
- **CONTINUOUS** (amber): lit when the selected preset has continuous control:
  a patch with a gain range, or autosweep.

The LCD has 2 rows of 20 characters, and the cursor is an underscore under the
first character of the selected item, as on the unit. Clicking an item on the
LCD moves the cursor to it. Typed characters go into
names, and ← / → move along them.

Menus:

- **PRSET**: NAME (12 characters) · PATCH (source, destination, start gain,
  end gain, ▲/▼ when the gains differ) · MIDI OUT (only outputs with a MIDI
  channel; program 1–128 or OFF) · CONTROL OUTPUTS (relays 1 and 2, + = on)
  · AUTOSWEEP (OFF, SMOOTH SWEEP, MULTI PAN, ONE SHOT, and the time code).
- **SETUP**: I/O DEF (input and output names, output MIDI channel, REMADJ)
  · CONTROLLER (▼ and ▲ controller numbers) · RELAY TYPES (`1S  2P`: S steady
  state or P pulse; DOWN or UP/DOIT switches the one under the cursor).
- **PRSTMNGR**: not decoded yet; use the unit.

The **matrix** shows every crosspoint of the selected preset. Click a gain
to edit it on the LCD (the start gain, or the end gain of a range), then
change it with DOWN / UP/DOIT or ↓ / ↑. Double-click the ▼ / ▲ badge (Space on
the keyboard while the patch is on the LCD) to switch a range between the two
controllers. A fixed gain shows ▲ ▼ on hover: double-click one to turn
the patch into a range on that controller. A single click only moves the LCD cursor, so a stray click
changes nothing. Ranges are marked by a bar on the cell's left edge. The legend above the grid sets each controller's CC number
(setup: one number per arrow for the whole unit, as on SETUP → CONTROLLER),
counts the cells that follow it, highlights them on hover, and warns when
the preset's autosweep is on, since ▲ ranges then follow the sweep. The mouse wheel doesn't change gains, so scrolling
the page can't change them by mistake. A range shows as `start→end` with its controller
(on the GL's 16 columns without "dB"). A preset holds at
most 32 patches. Slots the grid cannot show (a second slot for the same
crosspoint, or a jack the model does not have) are listed under it and kept
as they are.

**GRID / DEVICES** over the matrix switches between the grid and a panel
of devices, after BladeEdit's. Both show and edit the same preset. DEVICES
is the default, and the editor remembers the last view picked.

- **Devices** are the gear wired to the Switchblade: a guitar, an echo, an
  amp. **CONFIGURE…** (or a double-click on a device) opens the device editor,
  after BladeEdit's Hardware Assignments. NEW DEVICE, a name, and ticks for
  the Switchblade inputs the device feeds (its outputs) and the outputs that
  feed it (its inputs). A jack belongs to one device at most. COLOUR picks
  the box colour: the editor's green (the default), a palette that fits the
  panel, or CUSTOM for any colour. The same window names the jacks and sets
  FINAL OUT (REMADJ) of each output: those are the unit's setup and go to it
  with WRITE. Output MIDI channels are set on the LCD (SETUP → I/O DEF).
- **BACKUP… and RESTORE…** in the device editor: the unit cannot store
  devices, so they live only in this browser. BACKUP… saves them (with their
  colours and where they sit on each preset) to a `.json` file you name;
  RESTORE… replaces the devices with a backup's, after asking (and warning
  when the backup was made for another model).
- **Each preset has its own panel.** A preset's panel holds the devices
  whose jacks its patches use, so every patch shows. Other devices are not
  on it until you drag them in from the **device list** on the right of the
  panel (or double-click them there). Drag a device back to the list to take
  it off this preset; a device with cables stays. Where each device sits is
  kept per preset. On a preset where a device has no place yet, the editor
  places it: a device the preset's patches wire goes in a column after the
  devices that feed it, level with what feeds it, so cables cross as little
  as possible (a loop's return still runs back); any other device takes the
  place it last had. Either way it moves to the nearest spot clear of the
  other boxes. Once you move a device it stays where you put it. COPY and
  PASTE carry the panel to the pasted preset.
- On the panel a device is a box with its inputs on the left and its outputs
  on the right, each labelled with the jack's name (or IN n / OUT n while
  the jack has none; FINAL OUT outputs have a red port; a * marks a name not written to
  the unit yet). Drag a box to move it. Jacks no device owns show as
  one-jack boxes with the jack's name inside, dashed until a cable uses them. **ALL JACKS** (on by default)
  shows all of them; turn it off to show only those the preset uses. To give one to a device, tick it in the device
  editor.
- Wire a device output to a device input to patch them at 0 dB: drag from
  one port to the other, or click one and then the other. The gain is
  written on the cable (`start→end ▲/▼` for a range, green). Click a
  cable to select it: the LCD shows it in the patch menu, and DOWN /
  UP/DOIT (↓ / ↑) work as in the grid. A selected crosspoint with no cable
  shows as a dashed line when both its jacks are on the panel; selecting it
  (in the grid or on the LCD) does not bring them onto it.
- The strip under the panel has START and END faders (OFF … 0 dB, in the
  unit's steps), ▼ / ▲ for the controller, and REMOVE, which takes the
  cable out and returns the LCD to PLAY. END follows START until it is moved
  apart, as on the unit.
- Hovering a port lights its cables, and hovering ▼ / ▲ in the legend lights
  the cables each controller sweeps.
- Devices and where they sit are **editor only**: kept in this browser
  (`sb-devices`, one set per model), never sent to the unit or saved in
  `.syx` files. BladeEdit was studied, never run: this view follows its
  screenshots, not its code.

Click an **IN** row header or an **OUT** column header to type that jack's
name (8 characters) in place. The LCD follows on the I/O DEF menu while you
type. Enter or clicking away keeps the name, and Esc restores the old one.
Names are part of the setup: a `*` after a header's name, and `SETUP *`
over the list, mark names not yet written to the unit (once it has been
read) until you WRITE.

The **list** has NAME PRESET, COPY, PASTE and CLEAR PRESET. The Relays
column has a toggle per relay: double-click one to switch that relay of the
preset (green = on, contact closed). A single click just selects the preset. To name a preset,
double-click its row, press N, or use NAME PRESET. Then type in the row (12
characters); the LCD shows the PRESET NAME menu while you type. Enter or
clicking away keeps the name, and Esc restores the old one. Unlike the MP-1
and JMP-1 labels, this is the unit's own preset name: WRITE stores it in the
unit.

## Protocol

See [`docs/SYSEX_FORMAT.md`](docs/SYSEX_FORMAT.md). In short:
`F0 00 01 18 id body F7` with `id = 0x20 | channel`. The unit's memory is
read with `10` (64-byte blocks) or `09` (one byte) and written with `11` or
`0A`. Data travels as nibbles. Presets are 99 bytes at `0x8000 + 99·k`, and
the setup is 741 bytes at `0x9D0F` (8B) or 816 bytes at `0xBBA0` (GL). Sound Sculpture documents only the remote
commands. The rest was recovered from their BladeEdit 4.04 editor by static
analysis.

`.syx` files saved here hold `11` block writes of the presets and the setup,
64 bytes each. LOAD also takes the replies file saved by
`tools/sysex-test.html`.

`tools/sysex-test.html` is a standalone, read-only test page. It sends only a
poll, the revision request, reads and EXIT REMOTE. After CONNECT, one button,
READ AND SAVE, does everything: it finds the MIDI ports and the channel the
unit answers on, picks the memory map from the model (8, 8B, GL, 8F or ET),
reads everything from the first preset to the end of the setup, returns the
unit to PLAY on preset 1, and saves one `.zip` with the log, the replies and a
memory image named by model and address range. If the unit doesn't answer, the
`.zip` still holds the log. If the unit doesn't answer block reads, it goes on
a byte at a time. The step-by-step tools are under Advanced. It is published at
<https://alexpilotti.github.io/webmidi-rackgear-editors/soundsculpture_switchblade/tools/sysex-test.html>. It is meant for collecting
reads from the models the editor doesn't support yet. `docs/samples/` holds
what it read from the user's 8B. A GL and an 8F were also read with it; those
reads belong to their owner and are not in the repository.

## Assumptions to verify on hardware

Tested on a real 8B (revision 38): poll, revision, block reads, the setup
layout, empty presets, writing with `0A`, the relay types (setup byte 0)
and the relay states (preset byte `0x40`, bit 0 relay 1, bit 1 relay 2;
other bits are kept). Everything else is tested
against a simulated unit only.

- **Block writes**: `11` blocks are used from revision 41 (revision 38 writes
  with `0A` per byte, which works). Blocks are 24 bytes, so each message
  stays within the 61-byte pieces BladeEdit sends. Not yet sent to a unit.
- **Patch encoding**: the slot layout (gains in one byte, jacks in the next,
  ▲ bits at `0x5F`) and the gain table come from BladeEdit's code. The unit
  that was read held no real patches. Preset 1 on that unit (`NONAME`) holds
  filler bytes; what the unit does with it is unknown.
- **New patches take the first free slot**: the unit's own choice of slot
  is unknown.
- **Program changes**: `0xFF` = none. The MIDI OUT menu shows the stored value
  + 1. Selecting preset *n* sends program change *n − 1*.
- **Autosweep time** is shown as its raw code (1–255); the mapping to 250 ms …
  12.95 s is unknown.
- **Output MIDI channel** is written as channel − 1, with `0xFF` for none.
- **Setup bytes not decoded** (273–277, 282–704 and the Smart Insert
  tables) are kept as read. That includes the preset manager, BAL/CUT, the
  switch time and the unit's own channel. The relay types (byte 0) were
  found on a real 8B, and writing them works there; their menu is drawn as a
  photo of it shows.
- **Switchblade 8**: assumed to share the 8B's map. Only an 8B has been read.
- **Switchblade GL**: one GL (revision 38, 125 presets) was read with the test
  page, and its setup names, controllers and presets of patches decoded
  with this map (the read is not in the repository; the tests use a made-up
  GL memory). Nothing has been written to a GL yet. Assumed:
  - **125 presets.** The GL manual mentions GLs with 75; on those the editor
    would still list 125, and presets 76–125 would show whatever those bytes
    hold.
  - **Relay types (S / P) not found** in the GL's setup, so the editor has no
    RELAY TYPES menu for it: set them on the unit. The relay states use preset
    byte `0x40`, bits 0–3, as on the 8B.
  - **Setup offsets:** names from `0x70` (inputs) and `0xF0` (outputs),
    channels from `0x170`, controllers at `0x185` / `0x186`, remote-adjust
    flags at `0x187`–`0x188`. The rest (`0x00`–`0x6F` and from `0x189`) is
    kept as read.
  - **The GL's older firmware** (poll reply `01`) is still refused.
- **Panel**: drawn from a photo of an 8B. The PROGRAMMING SELECT and RELAY
  TYPES screens follow photos of the unit; the other menus' wording is a guess.
- **PROG and CONTINUOUS LEDs**: the manual doesn't describe them. The editor
  lights PROG in the programming menus and CONTINUOUS when the preset has a
  gain range or autosweep.
- **PLAY screen**: the photo shows the preset name, `-->` and the preset
  number on the top line, and `BNKnn` / `ITMnn` (the Preset Manager) below.
  The editor shows the number and name, then the autosweep and relays,
  because the Preset Manager isn't decoded yet.

## Files

| Path | Role |
|---|---|
| `assembly/index.ts` | framing, nibble packing, builders and parser → `public/sbcodec.wasm` |
| `src/codec.ts` | wasm loader, command and reply constants, `.syx` splitting |
| `src/model.ts` | `ModelSpec`, `Memory`, `Preset`, `Setup`, gain table |
| `src/midi.ts` | `SbMidi`: Web MIDI, request / reply |
| `src/savefile.ts` | SAVE .SYX with a chosen name (shared by all editors) |
| `src/app.ts` | LCD menus, MIDI flows, librarian, rendering |
| `src/ui/components.ts` | 2 × 20 character LCD, panel switches, LEDs |
| `docs/Switchblade_8B_Manual.pdf` | Sound Sculpture's 8B manual (document OM8B0905). Pages cited here are the printed ones: PDF page = printed + 1 |
| `docs/Switchblade_GL_Manual.pdf` | Sound Sculpture's GL manual (document OMGL0905): 16 × 16, 4 relays, 75 or 125 presets |
| `docs/Switchblade_8F_Manual.pdf` | Sound Sculpture's 8F manual (document OMSB8F_130615): 8 × 8, at most 16 connections, 2 relays |
| `docs/SYSEX_FORMAT.md` | protocol and memory map, with evidence |
| `docs/samples/` | reads of a real 8B: the first read (`switchblade-8b-read-log.txt`, `switchblade-8b-replies.syx`, `switchblade-8b-8000-9ff3.bin`), the relay type reads (`switchblade-8b-relays-1s-2s.syx`, `-1p-2s`, `-1p-2p`) |
| `tools/sysex-test.html` | read-only hardware test page for every model |
