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
