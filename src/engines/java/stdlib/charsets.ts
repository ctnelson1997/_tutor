/** Characters as bytes and back (#118): java.nio.charset's Charset and StandardCharsets, for getBytes(charset), new String(bytes, charset) and the readers and writers of streams. */

import { type JavaObject, type JavaValue, javaString } from '../types';
import { type StdlibContext, StdlibError } from './context';
import { defineClass, makeObject } from './registry';

/** Each charset's name, and its constant in StandardCharsets. */
const CHARSETS: Record<string, string> = { 'UTF-8': 'UTF_8', 'US-ASCII': 'US_ASCII', 'ISO-8859-1': 'ISO_8859_1', 'UTF-16': 'UTF_16', 'UTF-16BE': 'UTF_16BE', 'UTF-16LE': 'UTF_16LE' };
const ALIASES: Record<string, string> = { ASCII: 'US-ASCII', UTF8: 'UTF-8', LATIN1: 'ISO-8859-1', ISO8859_1: 'ISO-8859-1', UTF16: 'UTF-16' };

/** A Charset's name, given one or its name (in any case, or an alias); UTF-8 when none is given. */
export function charsetName(value: JavaValue | undefined, ctx: Pick<StdlibContext, 'heap'>, unsupported = 'UnsupportedEncodingException'): string {
  if (!value) return 'UTF-8';
  if (value.kind === 'objectRef') return ((ctx.heap.get(value.heapId) as JavaObject).fields.get('name') as { value: string }).value;
  if (value.kind !== 'string') throw new StdlibError('NullPointerException: charset');
  const asked = value.value.toUpperCase();
  const known = ALIASES[asked] ?? asked;
  if (!(known in CHARSETS)) throw new StdlibError(`${unsupported}: ${value.value}`);
  return known;
}

const utf16 = (s: string, little: boolean) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i)).flatMap(c => (little ? [c & 0xff, c >> 8] : [c >> 8, c & 0xff]));

/** Text as bytes (0 to 255); a character the charset lacks, or half of a surrogate pair, is `?`. */
export function encodeText(s: string, charset = 'UTF-8'): number[] {
  const whole = s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, charset.startsWith('UTF-16') ? '\ufffd' : '?');
  switch (charset) {
    case 'UTF-8': return [...new TextEncoder().encode(whole)];
    case 'UTF-16': return s === '' ? [] : [0xfe, 0xff, ...utf16(whole, false)];
    case 'UTF-16BE': return utf16(whole, false);
    case 'UTF-16LE': return utf16(whole, true);
  }
  const limit = charset === 'US-ASCII' ? 0x80 : 0x100;
  return [...whole].map(c => (c.codePointAt(0)! < limit ? c.codePointAt(0)! : 63));
}

export function decodeBytes(bytes: readonly number[], charset = 'UTF-8'): string {
  if (charset === 'UTF-8') return new TextDecoder('utf-8', { ignoreBOM: true }).decode(new Uint8Array(bytes));
  if (charset.startsWith('UTF-16')) {
    const little = charset === 'UTF-16LE' || (charset === 'UTF-16' && bytes[0] === 0xff && bytes[1] === 0xfe);
    const marked = charset === 'UTF-16' && (little || (bytes[0] === 0xfe && bytes[1] === 0xff));
    return new TextDecoder(little ? 'utf-16le' : 'utf-16be', { ignoreBOM: true }).decode(new Uint8Array(bytes.slice(marked ? 2 : 0)));
  }
  return bytes.map(b => (charset === 'US-ASCII' && b > 0x7f ? '\ufffd' : String.fromCharCode(b))).join('');
}

const charset = (name: string, ctx: StdlibContext) => makeObject('Charset', undefined, ctx, [['name', javaString(name)]]);
const nameOf = (obj: JavaObject) => (obj.fields.get('name') as { value: string }).value;

defineClass('Charset', {
  package: 'java.nio.charset',
  supertypes: ['Comparable'],
  immutable: true,
  statics: {
    defaultCharset: (_args, ctx) => charset('UTF-8', ctx),
    forName: (args, ctx) => charset(charsetName(args[0], ctx, 'UnsupportedCharsetException'), ctx),
  },
  call: ({ obj }, method) => (method === 'name' || method === 'displayName' ? obj.fields.get('name') : undefined),
  text: nameOf,
  equals: (a, b) => nameOf(a) === nameOf(b),
  compare: (a, b) => (nameOf(a) < nameOf(b) ? -1 : nameOf(a) > nameOf(b) ? 1 : 0),
});
defineClass('StandardCharsets', {
  package: 'java.nio.charset',
  constants: Object.fromEntries(Object.entries(CHARSETS).map(([name, field]) => [field, (ctx: StdlibContext) => charset(name, ctx)])),
});
