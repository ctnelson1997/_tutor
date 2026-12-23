import type { PrimitiveValue } from '../types/snapshot';

const ESCAPES: Record<string, string> = { '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** Whether a character code is a control character (C0 or DEL), which shows as nothing or as a box. */
const isControl = (code: number) => code < 32 || code === 127;

/**
 * A string's text inside the double quotes a value is shown in (#57):
 * backslashes, quotes and control characters written as escapes, so
 * "a\nb", "a b" and "a\tb" can't look alike, nor `say "hi"` lose its quotes.
 * (The cells keep spaces as they are, so "a  b" and "a b" differ too.)
 */
export function escapeString(s: string): string {
  let out = '';
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const code = s.charCodeAt(i);
    if (ESCAPES[c] === undefined && !isControl(code)) continue;
    out += s.slice(from, i) + (ESCAPES[c] ?? '\\x' + code.toString(16).padStart(2, '0'));
    from = i + 1;
  }
  return from === 0 ? s : out + s.slice(from);
}

/**
 * The text a primitive value is shown as: the engine's own rendering when it
 * gave one (`display`, such as Java's `'B'` or `5.0`), else a rendering by
 * type, with strings in double quotes and escaped.
 */
export function primitiveText(value: PrimitiveValue): string {
  if (value.display !== undefined) return value.display;
  switch (value.type) {
    case 'string': return `"${escapeString(String(value.value))}"`;
    case 'null': return 'null';
    case 'undefined': return 'undefined';
    case 'empty': return 'empty';
    default: return String(value.value);
  }
}

/**
 * A property's name as a heap card shows it: as it is, unless it could look
 * like another (empty, spaces at either end, a control character in it),
 * then quoted and escaped as a string is (#57), as Node writes `{ '': 1 }`.
 */
export function propertyKeyText(key: string): string {
  let plain = key !== '' && key.trim() === key;
  for (let i = 0; plain && i < key.length; i++) if (isControl(key.charCodeAt(i))) plain = false;
  return plain ? key : `"${escapeString(key)}"`;
}

/** How much of a long text is shown (#130): all of one up to `most` characters, else its first `head` and last `tail`. */
export interface Cut {
  most: number;
  head: number;
  tail: number;
}

/** A value: its start, and enough of its end that a string being built shows what was added. */
export const VALUE_CUT: Cut = { most: 240, head: 160, tail: 40 };
/** A map's key, a property's name, a card's title: beside something else, or above it. */
export const NAME_CUT: Cut = { most: 60, head: 36, tail: 12 };
/** A value opened with a click: as much as a page draws without stalling. */
export const FULL_CUT: Cut = { most: 100_000, head: 90_000, tail: 5_000 };

/** The length of what is at `i` in a text: an escape (`\n`, `\x1b`, `\u0001`), both halves of an emoji, or one character. */
function unitAt(text: string, i: number): number {
  const c = text.charCodeAt(i);
  if (c === 0x5c) return text[i + 1] === 'x' ? 4 : text[i + 1] === 'u' ? 6 : 2;
  const pair = c >= 0xd800 && c < 0xdc00 && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00;
  return pair ? 2 : 1;
}

/** The parts of a text too long to show, and its length as the program sees it. */
export interface CutText {
  head: string;
  tail: string;
  length: number;
}

/**
 * The start and end of a text too long to show in full (#130), or null for
 * one that fits. A string's text is cut between its characters, never inside
 * an escape or an emoji, and its length is the string's own (`s.length`,
 * `s.length()`; `len(s)` with `codePoints`, which counts an emoji once),
 * without the quotes and with an escape as the one character it stands for.
 */
export function cutText(text: string, { most, head, tail }: Cut, codePoints = false): CutText | null {
  if (text.length <= most) return null;
  if (text[0] !== '"' || text[text.length - 1] !== '"') {
    return { head: text.slice(0, head), tail: text.slice(-tail), length: text.length };
  }
  const last = text.length - 1;
  let length = 0;
  let headEnd = 1;
  let tailStart = last;
  for (let i = 1; i < last;) {
    const next = i + unitAt(text, i);
    if (next <= head) headEnd = next;
    if (tailStart === last && i >= text.length - tail) tailStart = i;
    length += text.charCodeAt(i) !== 0x5c && !codePoints ? next - i : 1;
    i = next;
  }
  return { head: text.slice(0, headEnd), tail: text.slice(tailStart), length };
}
