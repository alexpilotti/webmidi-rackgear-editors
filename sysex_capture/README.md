# SysEx Capture

A standalone page that records every System Exclusive message a MIDI unit
sends and saves them in one `.zip`. It belongs to no editor and works with any
unit. Use it to:

- see exactly what a unit sends when a dump fails in an editor (for example a
  dump that stops early), and send the recording back with a bug report;
- record dumps from a unit that has no editor yet, as the first step of
  decoding its format.

It is **receive-only**: it never sends anything to the unit.

Online: <https://alexpilotti.github.io/webmidi-rackgear-editors/sysex_capture/>

## Using it

1. Open the page in Chrome, Edge or Opera (Firefox asks for a site permission
   add-on first). Press **CONNECT** and allow MIDI with System Exclusive.
2. Pick the **MIDI input** the unit's MIDI OUT is connected to, or **All
   inputs**.
3. Press **START**, then start the dump on the unit. Keep the tab in front.
4. When the unit has finished (**Last message** keeps counting up), press
   **STOP**, then **SAVE .ZIP**.

While it records, the page shows the message and byte counts, messages that
look broken, the longest gap between messages and how long ago the last one
arrived. **Also record other MIDI messages** keeps notes, controllers,
clock and the rest too; without it they are only counted.

## The .zip

| File | Contents |
|---|---|
| `sysex-capture-<date>.syx` | Every SysEx message in arrival order, as received. Loads in any editor or librarian. |
| `…-messages.txt` | One entry per message: number, time from START, gap from the previous one, input, length, all bytes in hex, and what looks wrong. |
| `…-summary.txt` | Browser, MIDI ports, counts, message lengths, headers (first 6 bytes), the longest gap, suspicious messages and the other messages by type. |
| `…-other.txt` | The other MIDI messages, only when that option is on. |

"Suspicious" means a message without `F7` at the end, with a status byte
(≥ `80`) inside it, or shorter than 4 bytes. The browser's Web MIDI layer hands
over whole SysEx messages; a message it cut or merged shows up here.

## Testing without hardware

`window.capture` exposes `start()`, `stop()`, `save()`, `summaryText()` and
`receive(port, { timeStamp, data })`, so a test can feed made-up messages.

## Files

The page is a single `index.html` with no build step and no dependencies. The
Pages workflow copies it to `/sysex_capture/`. To run it locally, serve the
folder (Web MIDI needs `localhost` or HTTPS):

```bash
cd sysex_capture && python3 -m http.server 5190 --bind 127.0.0.1
```

## License

AGPL-3.0-or-later, as the rest of the repository.
