/**
 * java.lang.String, StringBuilder/StringBuffer, the boxed primitives'
 * instance methods (Integer.compareTo, Double.intValue, …), `new String(…)`
 * and hashCode (#20). Each method function returns undefined for a method it
 * doesn't know, so the interpreter reports it.
 *
 * String identity: a method that leaves a string unchanged returns the same
 * string, as Java returns `this` (so `"hi".trim() == "hi"`); any other result
 * is a new string object (see javaString in ../types).
 */
import {
  type JavaValue,
  type JavaString,
  type JavaPrimitive,
  type JavaObject,
  type JavaObjectRef,
  isJavaObject,
  isJavaArray,
  javaValueToBoolean,
  javaValueToNumber,
  javaValueToString,
  javaInt,
  javaBool,
  javaChar,
  javaString,
  internedString,
  javaNull,
  identityHash,
} from '../types';
import { convertNumber, isNumericType, numericValue, compareFloating, type NumericType } from '../numeric';
import { type StdlibContext, StdlibError } from './context';
import { charArrayText } from './util';
import { javaRegex, javaReplacement, javaSplit, groupCount } from './regex';
import { javaFormat } from './format';
import { formatHooks } from './hashing';
import { charsStream, codePointsStream, streamOf } from './streams';
import { isJavaWhitespace, toLowerCaseChar, toUpperCaseChar } from './characters';
import { applyFunction, makeOptional } from './functional';
import { JavaRuntimeError } from '../errors';

// ── Shared ──

/** Java's String.hashCode: s[0]·31^(n-1) + … + s[n-1], in int arithmetic. */
export function stringHashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

/** String.compareTo: the difference of the first differing chars, else of the lengths. */
export function compareStrings(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return a.charCodeAt(i) - b.charCodeAt(i);
  }
  return a.length - b.length;
}

/** String.compareToIgnoreCase: chars compared after upper-casing, then lower-casing, as String.CASE_INSENSITIVE_ORDER does. */
export function compareIgnoringCase(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    let x = a[i], y = b[i];
    if (x === y) continue;
    x = x.toUpperCase(); y = y.toUpperCase();
    if (x === y) continue;
    x = x.toLowerCase(); y = y.toLowerCase();
    if (x !== y) return x.charCodeAt(0) - y.charCodeAt(0);
  }
  return a.length - b.length;
}

function indexError(index: number, length: number): StdlibError {
  return new StdlibError(`StringIndexOutOfBoundsException: Index ${index} out of bounds for length ${length}`);
}

function rangeError(begin: number, end: number, length: number): StdlibError {
  return new StdlibError(`StringIndexOutOfBoundsException: Range [${begin}, ${end}) out of bounds for length ${length}`);
}

/** The text of a CharSequence argument (a String or a StringBuilder), or of any value. */
function textOf(value: JavaValue | undefined, ctx: StdlibContext): string {
  if (!value) return '';
  return value.kind === 'string' ? value.value : javaValueToString(value, ctx.heap);
}

/** What String.valueOf(value) gives: a char[]'s characters, else the value's toString(). */
function valueText(value: JavaValue | undefined, ctx: StdlibContext): string {
  if (!value) return '';
  return charArrayText(value, ctx) ?? (ctx.stringify ? ctx.stringify(value) : javaValueToString(value, ctx.heap));
}

/** strip(), stripLeading(), stripTrailing(): the code points Character.isWhitespace calls whitespace removed (#66; not a non-breaking space). */
function stripJava(s: string, leading: boolean, trailing: boolean): string {
  const points = [...s];
  let start = 0, end = points.length;
  if (leading) while (start < end && isJavaWhitespace(points[start].codePointAt(0)!)) start++;
  if (trailing) while (end > start && isJavaWhitespace(points[end - 1].codePointAt(0)!)) end--;
  return points.slice(start, end).join('');
}

/**
 * The NullPointerException a String method throws for a null argument (#66),
 * with JDK 21's message, which names the parameter inside the JDK's code:
 * each method's messages by argument position.
 */
const NULL_ARGUMENT: Record<string, string[]> = {
  concat: ['Cannot invoke "String.isEmpty()" because "str" is null'],
  contains: ['Cannot invoke "java.lang.CharSequence.toString()" because "s" is null'],
  compareTo: ['Cannot read field "value" because "anotherString" is null'],
  compareToIgnoreCase: ['Cannot read field "value" because "s2" is null'],
  startsWith: ['Cannot invoke "String.length()" because "prefix" is null'],
  endsWith: ['Cannot invoke "String.length()" because "suffix" is null'],
  'indexOf/1': ['Cannot invoke "String.coder()" because "str" is null'],
  'indexOf/2': ['Cannot invoke "String.length()" because "tgtStr" is null'],
  lastIndexOf: ['Cannot read field "value" because "tgtStr" is null'],
  replace: ['Cannot invoke "java.lang.CharSequence.toString()" because "target" is null', 'Cannot invoke "java.lang.CharSequence.toString()" because "replacement" is null'],
  split: ['Cannot invoke "String.length()" because "regex" is null'],
  contentEquals: ['Cannot invoke "java.lang.CharSequence.length()" because "cs" is null'],
  matches: ['Cannot invoke "String.isEmpty()" because "this.pattern" is null'],
  replaceAll: ['Cannot invoke "String.isEmpty()" because "this.pattern" is null', 'Cannot invoke "String.length()" because "replacement" is null'],
  replaceFirst: ['Cannot invoke "String.isEmpty()" because "this.pattern" is null', 'replacement'],
};

/** String.indexOfNonWhitespace: the index of the first char Character.isWhitespace isn't, else the length. */
function firstNonWhitespace(s: string): number {
  let i = 0;
  while (i < s.length && isJavaWhitespace(s.charCodeAt(i))) i++;
  return i;
}

/** String.lastIndexOfNonWhitespace: the index after the last char Character.isWhitespace isn't, else 0. */
function endOfNonWhitespace(s: string): number {
  let i = s.length;
  while (i > 0 && isJavaWhitespace(s.charCodeAt(i - 1))) i--;
  return i;
}

/** String.lines(): split at \n, \r and \r\n, without an empty last line after a final line break. */
function linesOf(s: string): string[] {
  return s.split(/\r\n|\r|\n/).filter((l, i, all) => i < all.length - 1 || l !== '');
}

/** String.stripIndent (Java 15, #75): the indentation every non-blank line shares removed, trailing spaces too; a last line break keeps every line's indentation. */
function stripIndent(s: string): string {
  if (s === '') return '';
  const optOut = s.endsWith('\n') || s.endsWith('\r');
  const lines = linesOf(s);
  let outdent = Number.MAX_SAFE_INTEGER;
  if (optOut) outdent = 0;
  else {
    for (const line of lines) if (firstNonWhitespace(line) !== line.length) outdent = Math.min(outdent, firstNonWhitespace(line));
    const last = lines[lines.length - 1];
    if (endOfNonWhitespace(last) === 0) outdent = Math.min(outdent, last.length);
  }
  return lines.map(line => {
    const first = firstNonWhitespace(line), end = endOfNonWhitespace(line);
    return first > end ? '' : line.slice(Math.min(outdent, first), end);
  }).join('\n') + (optOut ? '\n' : '');
}

/** String.regionMatches (#75): false when either region runs outside its string; with ignoreCase, chars equal after upper-casing or after lower-casing that. */
function regionMatches(s: string, ignoreCase: boolean, offset: number, other: string, otherOffset: number, length: number): boolean {
  if (otherOffset < 0 || offset < 0 || offset > s.length - length || otherOffset > other.length - length) return false;
  for (let i = 0; i < length; i++) {
    const a = s.charCodeAt(offset + i), b = other.charCodeAt(otherOffset + i);
    if (a === b) continue;
    if (!ignoreCase) return false;
    const ua = toUpperCaseChar(a), ub = toUpperCaseChar(b);
    if (ua !== ub && toLowerCaseChar(ua) !== toLowerCaseChar(ub)) return false;
  }
  return true;
}

/** String.getBytes() in UTF-8 (#75), each byte signed; an unpaired surrogate is '?', as Java's encoder replaces it. */
function utf8Bytes(s: string): number[] {
  const out: number[] = [];
  for (const c of s) {
    const cp = c.codePointAt(0)!;
    const bytes = cp >= 0xd800 && cp <= 0xdfff ? [0x3f] : [...new TextEncoder().encode(c)];
    for (const b of bytes) out.push(b > 127 ? b - 256 : b);
  }
  return out;
}

/** Java's trim: chars up to the space (U+0020) removed from both ends. */
function trimJava(s: string): string {
  let start = 0, end = s.length;
  while (start < end && s.charCodeAt(start) <= 0x20) start++;
  while (end > start && s.charCodeAt(end - 1) <= 0x20) end--;
  return s.slice(start, end);
}

// ── String ──

/** A method called on a String. */
export function stringMethod(s: JavaString, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const str = s.value;
  const int = (i: number) => javaValueToNumber(args[i]) | 0;
  /** The same string when the method leaves it unchanged (Java returns this), else a new one. */
  const result = (value: string) => (value === str ? s : javaString(value));
  /** A search argument: a String, or a char (or int code point) as indexOf('n') takes. */
  const needle = (v: JavaValue | undefined) => (v?.kind === 'primitive' ? String.fromCodePoint(javaValueToNumber(v)) : textOf(v, ctx));
  // A null argument where the JDK dereferences it: its NullPointerException, never "null" as text.
  const key = Object.hasOwn(NULL_ARGUMENT, `${method}/${args.length}`) ? `${method}/${args.length}` : method;
  const messages = Object.hasOwn(NULL_ARGUMENT, key) ? NULL_ARGUMENT[key] : undefined;
  if (messages) {
    const i = args.findIndex((a, k) => a.kind === 'null' && messages[k] !== undefined);
    if (i >= 0) throw new JavaRuntimeError('NullPointerException', messages[i], 0);
  }
  switch (method) {
    case 'length': return javaInt(str.length);
    case 'isEmpty': return javaBool(str.length === 0);
    case 'isBlank': return javaBool(stripJava(str, true, false) === '');
    case 'charAt': case 'codePointAt': {
      const i = int(0);
      if (i < 0 || i >= str.length) throw indexError(i, str.length);
      return method === 'charAt' ? javaChar(str.charCodeAt(i)) : javaInt(str.codePointAt(i)!);
    }
    case 'substring': case 'subSequence': {
      const begin = int(0), end = args.length > 1 ? int(1) : str.length;
      if (begin < 0 || end > str.length || begin > end) throw rangeError(begin, end, str.length);
      return result(str.slice(begin, end));
    }
    case 'indexOf': return javaInt(str.indexOf(needle(args[0]), args.length > 1 ? Math.max(0, int(1)) : 0));
    case 'lastIndexOf': {
      if (args.length < 2) return javaInt(str.lastIndexOf(needle(args[0])));
      return javaInt(int(1) < 0 ? -1 : str.lastIndexOf(needle(args[0]), int(1)));
    }
    case 'contains': return javaBool(str.includes(textOf(args[0], ctx)));
    case 'startsWith': {
      const offset = args.length > 1 ? int(1) : 0;
      return javaBool(offset >= 0 && offset <= str.length && str.startsWith(textOf(args[0], ctx), offset));
    }
    case 'endsWith': return javaBool(str.endsWith(textOf(args[0], ctx)));
    case 'equals': return javaBool(args[0]?.kind === 'string' && args[0].value === str);
    case 'equalsIgnoreCase': return javaBool(args[0]?.kind === 'string' && args[0].value.length === str.length && compareIgnoringCase(str, args[0].value) === 0);
    case 'contentEquals': return javaBool(textOf(args[0], ctx) === str);
    case 'compareTo': return javaInt(compareStrings(str, textOf(args[0], ctx)));
    case 'compareToIgnoreCase': return javaInt(compareIgnoringCase(str, textOf(args[0], ctx)));
    case 'toUpperCase': return result(str.toUpperCase());
    case 'toLowerCase': return result(str.toLowerCase());
    case 'trim': return result(trimJava(str));
    case 'strip': return result(stripJava(str, true, true));
    case 'stripLeading': return result(stripJava(str, true, false));
    case 'stripTrailing': return result(stripJava(str, false, true));
    case 'replace': {
      if (args[0]?.kind === 'primitive' && args[1]?.kind === 'primitive') {
        return result(str.split(String.fromCharCode(javaValueToNumber(args[0]))).join(String.fromCharCode(javaValueToNumber(args[1]))));
      }
      const target = textOf(args[0], ctx), replacement = textOf(args[1], ctx);
      // An empty target matches between every two chars, and at both ends.
      return result(target === '' ? replacement + [...str].join(replacement) + replacement : str.split(target).join(replacement));
    }
    case 'replaceAll': case 'replaceFirst': {
      const re = javaRegex(textOf(args[0], ctx), method === 'replaceAll' ? 'g' : '');
      const groups = groupCount(re);
      const build = javaReplacement(textOf(args[1], ctx), groups);
      return result(str.replace(re, (...m: unknown[]) => {
        const named = typeof m[m.length - 1] === 'object' ? m[m.length - 1] as Record<string, string> : undefined;
        return build(m.slice(0, groups + 1) as string[], named);
      }));
    }
    case 'matches': {
      // The whole string, whatever the pattern's flags: a lookbehind and a lookahead for no character, not ^ and $, which (?m) makes line anchors (#66).
      const re = javaRegex(textOf(args[0], ctx));
      return javaBool(new RegExp(`(?<![\\s\\S])(?:${re.source})(?![\\s\\S])`, re.flags).test(str));
    }
    case 'split': {
      const parts = javaSplit(str, textOf(args[0], ctx), args.length > 1 ? int(1) : 0);
      const elements = parts.length === 1 && parts[0] === str ? [s] : parts.map(p => javaString(p));
      return { kind: 'arrayRef', heapId: ctx.allocArray('String', elements) };
    }
    case 'concat': {
      const other = textOf(args[0], ctx);
      return other === '' ? s : javaString(str + other);
    }
    case 'repeat': {
      const count = int(0);
      if (count < 0) throw new StdlibError(`IllegalArgumentException: count is negative: ${count}`);
      return count === 1 ? s : count === 0 || str === '' ? internedString('') : javaString(str.repeat(count));
    }
    case 'toCharArray':
      // Every UTF-16 code unit (an emoji is two chars, #66).
      return { kind: 'arrayRef', heapId: ctx.allocArray('char', Array.from({ length: str.length }, (_, i) => javaChar(str.charCodeAt(i)))) };
    case 'hashCode': return javaInt(stringHashCode(str));
    case 'intern': return internedString(str);
    case 'toString': return s;
    case 'formatted': return javaString(javaFormat(str, args, ctx.heap, formatHooks(ctx)));
    case 'chars': return charsStream(str, ctx);
    case 'codePoints': return codePointsStream(str, ctx);
    case 'lines': return streamOf('ref', () => linesOf(str).map(l => javaString(l)), 'lines()', undefined, ctx, { sized: false });
    case 'regionMatches': {
      // (offset, other, otherOffset, length) or (ignoreCase, offset, other, otherOffset, length)
      const k = args.length === 5 ? 1 : 0;
      if (args[k + 1]?.kind === 'null') throw new JavaRuntimeError('NullPointerException', 'Cannot invoke "String.length()" because "other" is null', 0);
      return javaBool(regionMatches(str, k === 1 && javaValueToBoolean(args[0]), int(k), textOf(args[k + 1], ctx), int(k + 2), int(k + 3)));
    }
    case 'indent': {
      // Each line indented by n spaces, or up to -n leading whitespace removed; every line ends with \n (Java 12).
      if (str === '') return s;
      const n = int(0);
      return javaString(linesOf(str).map(line => (n > 0 ? ' '.repeat(n) + line : n < 0 ? line.slice(Math.min(-n, firstNonWhitespace(line))) : line)).join('\n') + '\n');
    }
    case 'stripIndent': return result(stripIndent(str));
    case 'codePointCount': {
      const begin = int(0), end = int(1);
      if (begin < 0 || begin > end || end > str.length) throw new StdlibError(`IndexOutOfBoundsException: Range [${begin}, ${end}) out of bounds for length ${str.length}`);
      return javaInt([...str.slice(begin, end)].length);
    }
    case 'codePointBefore': {
      const i = int(0) - 1;
      if (i < 0 || i >= str.length) throw indexError(i, str.length);
      const low = str.charCodeAt(i), high = i > 0 ? str.charCodeAt(i - 1) : 0;
      return javaInt(low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff ? str.codePointAt(i - 1)! : low);
    }
    case 'offsetByCodePoints': {
      // Character.offsetByCodePoints: a surrogate pair is one step.
      let i = int(0);
      const steps = int(1);
      if (i < 0 || i > str.length) throw new StdlibError('IndexOutOfBoundsException');
      const isHigh = (k: number) => str.charCodeAt(k) >= 0xd800 && str.charCodeAt(k) <= 0xdbff;
      const isLow = (k: number) => str.charCodeAt(k) >= 0xdc00 && str.charCodeAt(k) <= 0xdfff;
      for (let k = 0; k < Math.abs(steps); k++) {
        if (steps > 0) {
          if (i >= str.length) throw new StdlibError('IndexOutOfBoundsException');
          i += isHigh(i) && i + 1 < str.length && isLow(i + 1) ? 2 : 1;
        } else {
          if (i <= 0) throw new StdlibError('IndexOutOfBoundsException');
          i -= isLow(i - 1) && i - 2 >= 0 && isHigh(i - 2) ? 2 : 1;
        }
      }
      return javaInt(i);
    }
    case 'transform': return applyFunction(args[0], 'apply', [s], ctx);
    case 'describeConstable': return makeOptional('Optional', s, ctx);
    case 'getBytes':
      if (args.length > 0) return undefined; // a charset: not supported
      return { kind: 'arrayRef', heapId: ctx.allocArray('byte', utf8Bytes(str).map(b => numericValue('byte', b))) };
  }
  return undefined;
}

/** The chars `count` long from `offset` of a char[]'s text, for new String(chars, offset, count) and String.valueOf/copyValueOf (#66), with JDK 21's message for a range outside it. */
export function charRange(chars: string, offsetValue: JavaValue, countValue: JavaValue): string {
  const offset = javaValueToNumber(offsetValue) | 0, count = javaValueToNumber(countValue) | 0;
  if (offset < 0 || count < 0 || offset > chars.length - count) {
    throw new StdlibError(`StringIndexOutOfBoundsException: Range [${offset}, ${offset} + ${count}) out of bounds for length ${chars.length}`);
  }
  return chars.slice(offset, offset + count);
}

/** `new String(…)`: from nothing, a String (a copy: a new object), a char[] (optionally a range of it), or a StringBuilder. */
export function newString(args: JavaValue[], ctx: StdlibContext): JavaValue {
  if (args.length === 0) return javaString('');
  const array = args[0].kind === 'arrayRef' ? ctx.heap.get(args[0].heapId) : undefined;
  if (array && isJavaArray(array) && array.elementType === 'byte') {
    // UTF-8, as getBytes() writes it; what isn't is U+FFFD, as Java's decoder gives (#109).
    const [offset, count] = args.length >= 3 ? [javaValueToNumber(args[1]) | 0, javaValueToNumber(args[2]) | 0] : [0, array.elements.length];
    if (offset < 0 || count < 0 || offset > array.elements.length - count) {
      throw new StdlibError(`StringIndexOutOfBoundsException: Range [${offset}, ${offset} + ${count}) out of bounds for length ${array.elements.length}`);
    }
    return javaString(new TextDecoder('utf-8', { ignoreBOM: true }).decode(Uint8Array.from(array.elements.slice(offset, offset + count), b => javaValueToNumber(b) & 0xff)));
  }
  const chars = charArrayText(args[0], ctx);
  if (chars !== undefined && args.length >= 3) return javaString(charRange(chars, args[1], args[2]));
  if (args[0].kind === 'null') throw new JavaRuntimeError('NullPointerException', 'Cannot read field "value" because "original" is null', 0);
  return javaString(chars ?? textOf(args[0], ctx));
}

// ── StringBuilder / StringBuffer ──

/**
 * A StringBuilder's capacity (#75), kept in its hidden `__capacity__` field:
 * 16, the given capacity or the initial text's length + 16 when made
 * (`newStringBuilder`), then grown as AbstractStringBuilder grows it.
 */
function capacityOf(obj: JavaObject, length: number): number {
  const c = obj.fields.get('__capacity__');
  return c?.kind === 'primitive' ? Number(c.value) : length + 16;
}

/** AbstractStringBuilder.ensureCapacityInternal: when it must grow, to the larger of what is needed and twice the old capacity + 2. */
function ensureCapacity(obj: JavaObject, length: number, minimum: number): void {
  const old = capacityOf(obj, length);
  if (minimum > old) obj.fields.set('__capacity__', javaInt(old + Math.max(minimum - old, old + 2)));
}

/** `new StringBuilder(…)`: empty, of a capacity (a char is one: `new StringBuilder('a')` is empty, of capacity 97), or holding a text. */
export function newStringBuilder(cls: string, args: JavaValue[], ctx: StdlibContext): JavaValue {
  let text = '', capacity = 16;
  if (args[0]?.kind === 'primitive') {
    capacity = javaValueToNumber(args[0]) | 0;
    if (capacity < 0) throw new StdlibError(`NegativeArraySizeException: ${capacity}`);
  } else if (args[0]?.kind === 'null') {
    throw new JavaRuntimeError('NullPointerException', 'Cannot invoke "String.length()" because "str" is null', 0);
  } else if (args[0]) {
    text = textOf(args[0], ctx);
    capacity = text.length + 16;
  }
  const fields = new Map<string, JavaValue>([['value', javaString(text)], ['__capacity__', javaInt(capacity)]]);
  return { kind: 'objectRef', heapId: ctx.allocObject(cls, fields), className: cls };
}

/** A method called on a library StringBuilder or StringBuffer, whose text is its `value` field. */
export function stringBuilderMethod(ref: JavaObjectRef, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const obj = ctx.heap.get(ref.heapId) as JavaObject | undefined;
  if (!obj || !isJavaObject(obj)) return undefined;
  const current = obj.fields.get('value');
  const text = current?.kind === 'string' ? current.value : '';
  const length = text.length;
  const set = (next: string) => {
    ensureCapacity(obj, length, next.length);
    obj.fields.set('value', javaString(next));
  };
  const int = (i: number) => javaValueToNumber(args[i]) | 0;
  const index = (i: number) => {
    if (i < 0 || i >= length) throw indexError(i, length);
    return i;
  };
  switch (method) {
    case 'append': {
      let added = valueText(args[0], ctx);
      if (args.length === 3) { // append(char[], offset, len) or append(CharSequence, start, end)
        added = charArrayText(args[0], ctx) !== undefined ? added.slice(int(1), int(1) + int(2)) : added.slice(int(1), int(2));
      }
      set(text + added);
      return ref; // for chaining: sb.append("a").append("b")
    }
    case 'insert': {
      const offset = int(0);
      if (offset < 0 || offset > length) throw rangeError(offset, length, length);
      set(text.slice(0, offset) + valueText(args[1], ctx) + text.slice(offset));
      return ref;
    }
    case 'toString': return javaString(text);
    case 'length': return javaInt(length);
    case 'isEmpty': return javaBool(length === 0);
    case 'capacity': return javaInt(capacityOf(obj, length));
    case 'ensureCapacity': ensureCapacity(obj, length, int(0)); return javaNull();
    case 'trimToSize': if (length < capacityOf(obj, length)) obj.fields.set('__capacity__', javaInt(length)); return javaNull();
    case 'appendCodePoint': {
      const cp = int(0);
      if (cp < 0 || cp > 0x10ffff) throw new StdlibError(`IllegalArgumentException: Not a valid Unicode code point: 0x${(cp >>> 0).toString(16).toUpperCase()}`);
      set(text + String.fromCodePoint(cp));
      return ref;
    }
    case 'repeat': {
      // repeat(codePoint, count) for a char or int, repeat(CharSequence, count) (Java 21).
      const count = int(1);
      if (count < 0) throw new StdlibError(`IllegalArgumentException: count is negative: ${count}`);
      const unit = args[0]?.kind === 'primitive' ? String.fromCodePoint(int(0)) : args[0]?.kind === 'null' ? 'null' : textOf(args[0], ctx);
      set(text + unit.repeat(count));
      return ref;
    }
    case 'codePointAt': return javaInt(text.codePointAt(index(int(0)))!);
    case 'charAt': return javaChar(text.charCodeAt(index(int(0))));
    case 'setCharAt': {
      const i = index(int(0));
      set(text.slice(0, i) + String.fromCharCode(javaValueToNumber(args[1])) + text.slice(i + 1));
      return javaNull();
    }
    case 'deleteCharAt': {
      const i = index(int(0));
      set(text.slice(0, i) + text.slice(i + 1));
      return ref;
    }
    case 'delete': case 'replace': {
      const start = int(0), end = Math.min(int(1), length);
      if (start < 0 || start > length || start > end) throw rangeError(start, int(1), length);
      set(text.slice(0, start) + (method === 'replace' ? textOf(args[2], ctx) : '') + text.slice(end));
      return ref;
    }
    case 'indexOf': return javaInt(text.indexOf(textOf(args[0], ctx), args.length > 1 ? Math.max(0, int(1)) : 0));
    case 'lastIndexOf': return javaInt(args.length > 1 ? (int(1) < 0 ? -1 : text.lastIndexOf(textOf(args[0], ctx), int(1))) : text.lastIndexOf(textOf(args[0], ctx)));
    case 'reverse': set([...text].reverse().join('')); return ref; // keeps surrogate pairs together, as Java does
    case 'setLength': {
      const n = int(0);
      if (n < 0) throw new StdlibError(`StringIndexOutOfBoundsException: String index out of range: ${n}`);
      set(n <= length ? text.slice(0, n) : text + '\0'.repeat(n - length));
      return javaNull();
    }
    case 'substring': case 'subSequence': {
      const begin = int(0), end = args.length > 1 ? int(1) : length;
      if (begin < 0 || end > length || begin > end) throw rangeError(begin, end, length);
      return javaString(text.slice(begin, end));
    }
    case 'equals': return javaBool(args[0]?.kind === 'objectRef' && args[0].heapId === ref.heapId); // identity, as Object.equals
    case 'hashCode': return javaInt(parseInt(identityHash(ref.heapId), 16) | 0);
    case 'compareTo': return javaInt(compareStrings(text, textOf(args[0], ctx)));
    case 'chars': return charsStream(text, ctx);
  }
  return undefined;
}

// ── Boxed primitives ──

/** Java's hashCode for a boxed value: Integer's value, Long's halves xor'ed, Double's bits, Boolean's 1231/1237, … */
export function boxedHashCode(value: JavaPrimitive): number {
  switch (value.javaType) {
    case 'boolean': return value.value ? 1231 : 1237;
    case 'long': {
      const bits = BigInt.asUintN(64, value.value as bigint);
      return Number(BigInt.asIntN(32, bits ^ (bits >> 32n)));
    }
    case 'double': {
      const view = new DataView(new ArrayBuffer(8));
      const d = value.value as number;
      view.setFloat64(0, d !== d ? NaN : d); // doubleToLongBits: every NaN is the canonical one
      return (view.getInt32(0) ^ view.getInt32(4)) | 0;
    }
    case 'float': {
      const view = new DataView(new ArrayBuffer(4));
      const f = value.value as number;
      view.setFloat32(0, f !== f ? NaN : f);
      return view.getInt32(0);
    }
    default: return (value.value as number) | 0;
  }
}

/**
 * A method called on a boxed value (in JavaTutor a boxed value is its
 * primitive): xxxValue(), compareTo, equals, hashCode and toString, as
 * Integer, Double, Character and the other wrappers define them.
 */
export function boxedMethod(value: JavaPrimitive, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const type = value.javaType;
  const other = args[0];
  switch (method) {
    case 'intValue': case 'longValue': case 'doubleValue': case 'floatValue': case 'shortValue': case 'byteValue': {
      if (!isNumericType(type) || type === 'char') return undefined; // Character has no intValue()
      const target = method.slice(0, -'Value'.length) as NumericType;
      return numericValue(target, convertNumber(value.value as number | bigint, target));
    }
    case 'charValue': return type === 'char' ? value : undefined;
    // Double's and Float's (#75).
    case 'isNaN': return type === 'double' || type === 'float' ? javaBool(Number.isNaN(value.value as number)) : undefined;
    case 'isInfinite': return type === 'double' || type === 'float' ? javaBool(Math.abs(value.value as number) === Infinity) : undefined;
    case 'booleanValue': return type === 'boolean' ? value : undefined;
    case 'equals': {
      // Equal only to a boxed value of the same class: Integer(5).equals(5L) is false. Doubles compare by bits.
      if (other?.kind !== 'primitive' || other.javaType !== type) return javaBool(false);
      return javaBool(type === 'double' || type === 'float' ? Object.is(value.value, other.value) || (value.value !== value.value && other.value !== other.value) : value.value === other.value);
    }
    case 'compareTo': {
      if (other?.kind !== 'primitive') return undefined;
      if (type === 'boolean') return javaInt(value.value === other.value ? 0 : value.value ? 1 : -1);
      if (type === 'double' || type === 'float') return javaInt(compareFloating(value.value as number, javaValueToNumber(other)));
      // Character, Short and Byte return the difference; Integer and Long -1, 0 or 1.
      if (type === 'char' || type === 'short' || type === 'byte') return javaInt((value.value as number) - javaValueToNumber(other));
      const a = value.value as number | bigint, b = other.value as number | bigint;
      return javaInt(a < b ? -1 : a > b ? 1 : 0);
    }
    case 'hashCode': return javaInt(boxedHashCode(value));
    case 'toString': return javaString(javaValueToString(value, ctx.heap));
  }
  return undefined;
}
