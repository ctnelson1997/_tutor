/**
 * The app's keyboard shortcuts (#58): → and ← step through the run, and
 * Shift+Enter runs the code. Where the keystroke goes decides: in text
 * someone is typing (the stdin panel, a dialog's fields) the keys edit the
 * text, and only the code editor also runs on Shift+Enter. Ctrl+S (⌘S)
 * shares from anywhere on the page, where the page has a Share button (#126).
 */
export type Shortcut = 'run' | 'back' | 'forward';

/** Where a keystroke lands, as far as the shortcuts care. */
export type FocusKind = 'code-editor' | 'text-entry' | 'dialog' | 'other';

export interface KeyPress {
  key: string;
  shiftKey: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

/** What has the keyboard: the code editor, a field that takes text, an open dialog, or anything else. */
export function focusKind(target: EventTarget | null): FocusKind {
  const el = target as Element | null;
  if (!el || typeof el.closest !== 'function') return 'other';
  if (el.closest('.cm-editor')) return 'code-editor';
  if (el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return 'text-entry';
  if (el.closest('[role="dialog"]')) return 'dialog';
  return 'other';
}

/** The shortcut a key press is, where it lands; null leaves the key to the browser. */
export function shortcutFor(press: KeyPress, focus: FocusKind): Shortcut | null {
  // Ctrl, Alt and Meta combinations are the browser's and the editor's (Alt+← goes back)
  if (press.ctrlKey || press.altKey || press.metaKey) return null;
  const run = press.key === 'Enter' && press.shiftKey;
  if (focus === 'code-editor') return run ? 'run' : null;
  if (focus === 'text-entry' || focus === 'dialog') return null;
  if (run) return 'run';
  if (press.key === 'ArrowRight') return 'forward';
  if (press.key === 'ArrowLeft') return 'back';
  return null;
}

/** Whether a key press is Ctrl+S or ⌘S, with Caps Lock on or not (Ctrl+Shift+S is the browser's own). */
export function isShareShortcut(press: KeyPress): boolean {
  return press.key.toLowerCase() === 's' && !!(press.ctrlKey || press.metaKey) && !press.altKey && !press.shiftKey;
}
