// Copyright (C) 2026 Alessandro Pilotti
// SPDX-License-Identifier: AGPL-3.0-or-later

// Saving .syx files under a name the user chooses. This file is identical in
// every editor (see AGENTS.md): change one copy, change them all.

type Picker = (options: unknown) => Promise<FileSystemFileHandle>;

/** Last name loaded or saved under `key`, or '' if none. */
export function lastSyxName(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

/** Remember a file name (loaded or saved), so the next save offers it. */
export function rememberSyxName(key: string, name: string): void {
  try {
    localStorage.setItem(key, name);
  } catch { /* storage unavailable */ }
}

/**
 * Save `blob` under a name the user chooses. Chrome, Edge and Opera open the
 * system Save dialog (name and folder); other browsers ask for a name and save
 * to the downloads folder. Offers the name last remembered under `key`, else
 * `fallback`; with `key` null it always offers `fallback` and remembers
 * nothing. Resolves to a status message, or null if the user cancelled.
 */
export async function saveSyx(blob: Blob, key: string | null, fallback: string): Promise<string | null> {
  const suggested = (key && lastSyxName(key)) || fallback;
  const picker = (window as unknown as { showSaveFilePicker?: Picker }).showSaveFilePicker;
  if (picker) {
    let handle: FileSystemFileHandle | null = null;
    try {
      handle = await picker({
        suggestedName: suggested,
        types: [{ description: 'SysEx file', accept: { 'application/octet-stream': ['.syx'] } }],
      });
    } catch (e) {
      const name = (e as Error).name;
      if (name === 'AbortError') return null;
      // Blocked (e.g. inside a cross-origin frame): fall back to asking for a name.
      if (name !== 'SecurityError' && name !== 'NotAllowedError') throw e;
    }
    if (handle) {
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
      if (key) rememberSyxName(key, handle.name);
      return `Saved ${handle.name}.`;
    }
  }

  const typed = prompt('Save as:', suggested);
  if (typed === null) return null;
  let name = typed.trim().replace(/[\\/:*?"<>|]/g, '_') || suggested;
  if (!/\.syx$/i.test(name)) name += '.syx';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  if (key) rememberSyxName(key, name);
  return `Saved ${name} to your downloads.`;
}
