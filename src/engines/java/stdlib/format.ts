/**
 * Java `String.format` / `System.out.printf` (java.util.Formatter): %d %x %o,
 * %f %e %g %a, %s %c %b %h, %n and %%, with argument indexes (%1$s, %<s),
 * width, precision and flags. The date and time conversions (%tY) aren't
 * supported.
 *
 * A format string is read whole before anything is formatted, so a specifier
 * Java refuses (`%05s`, `%-d`, `%.2d`) throws first (#114); an argument it
 * can't format throws when its turn comes, which printf shows after what came
 * before it (`formatPieces`). Each exception has Java's class and message.
 *
 * The floating-point conversions round half up from the digits
 * Double.toString would print, as Java's Formatter does, so %.1f of 0.15 is
 * 0.2 (JavaScript's toFixed rounds the binary value and gives 0.1).
 */

import { type JavaValue, type JavaHeapEntry, isJavaArray, javaValueToString, javaValueToNumber, arrayClassName, qualifiedLibraryName } from '../types';
import { shortestDouble } from '../numeric';
import { StdlibError } from './context';
import { UnsupportedFeatureError } from '../errors';
import { bigDecimalValue, bigIntegerValue } from './bigNumbers';
import { type Decimal, abs, plainText, round, withScale } from './decimal';
import { hexString } from './numbers';

/** What follows a %: an argument index, flags (`<` is the previous argument again), width, precision, a t of the dates' conversions, and the conversion. */
const SPEC = /%(\d+\$)?([-#+ 0,(<]*)(\d+)?(\.\d+)?([tT])?([a-zA-Z%])/y;

export const BOXES: Record<string, string> = {
  int: 'Integer', long: 'Long', short: 'Short', byte: 'Byte', char: 'Character',
  float: 'Float', double: 'Double', boolean: 'Boolean',
};

/** How the formatter shows and names the program's values; by default, as the library does. */
export interface FormatHooks {
  /** A value as String.valueOf gives it, with a user class's own toString(). */
  stringify?(value: JavaValue): string;
  hashCode?(value: JavaValue): number;
  /** Its class, as an exception names it: `java.lang.Integer`, `Main$Point`. */
  className?(value: JavaValue): string;
}

interface Specifier {
  /** The argument it formats: 0 the next one, -1 the previous one again, else its number. */
  index: number;
  flags: string;
  width: number;
  precision: number;
  /** The conversion in lower case, with `upper` if it was in upper case. */
  conv: string;
  upper: boolean;
}

/** A specifier as Java's exceptions write it: `%-5d`, its flags in one order. */
const specText = (s: Specifier) =>
  `%${flagText(s.flags)}${s.index > 0 ? `${s.index}$` : ''}${s.width >= 0 ? s.width : ''}${s.precision >= 0 ? `.${s.precision}` : ''}${s.upper ? s.conv.toUpperCase() : s.conv}`;
/** `^` stands for a conversion in upper case, where Java shows it. */
const flagText = (flags: string) => [...'-#^+ 0,(<'].filter(c => flags.includes(c)).join('');

/** A width or precision; one past an int's range is refused as the least int. */
function size(text: string | undefined, exception: string): number {
  if (text === undefined) return -1;
  const n = Number(text);
  if (n > 0x7fffffff) throw new StdlibError(`${exception}: -2147483648`);
  return n;
}

const flagMismatch = (conv: string, flag: string) => new StdlibError(`FormatFlagsConversionMismatchException: Conversion = ${conv}, Flags = ${flag}`);

/** Java's checks of a specifier, in its order. */
function check(s: Specifier): void {
  const { conv, flags, width, precision } = s;
  const has = (c: string) => flags.includes(c);
  const refuse = (bad: string) => {
    const refused = flagText(flags).replace(/./g, c => (bad.includes(c) ? c : ''));
    if (refused) throw flagMismatch(conv, refused);
  };
  const needsWidth = (which: string) => {
    if (width < 0 && [...which].some(has)) throw new StdlibError(`MissingFormatWidthException: ${specText(s)}`);
  };
  const noPrecision = () => {
    if (precision >= 0) throw new StdlibError(`IllegalFormatPrecisionException: ${precision}`);
  };
  const badFlags = () => new StdlibError(`IllegalFormatFlagsException: Flags = '${flagText(s.upper ? `${flags}^` : flags)}'`);
  switch (conv) {
    case 's': case 'b': case 'h':
      if (conv !== 's') refuse('#');
      needsWidth('-');
      refuse('+ 0,(');
      break;
    case 'c':
      noPrecision();
      refuse('#+ 0,(');
      needsWidth('-');
      break;
    case 'n':
      noPrecision();
      if (width >= 0) throw new StdlibError(`IllegalFormatWidthException: ${width}`);
      if (flags) throw badFlags();
      break;
    case '%':
      noPrecision();
      if (flags && flags !== '-') throw badFlags();
      needsWidth('-');
      break;
    default:
      needsWidth('-0');
      if ((has('+') && has(' ')) || (has('-') && has('0'))) throw badFlags();
      if ('dox'.includes(conv)) {
        noPrecision();
        refuse(conv === 'd' ? '#' : ',');
      } else {
        refuse(conv === 'a' ? '(,' : conv === 'e' ? ',' : conv === 'g' ? '#' : '');
      }
  }
}

/** The text and specifiers of a format string. */
function parse(fmt: string): (string | Specifier)[] {
  const out: (string | Specifier)[] = [];
  for (let at = 0; at < fmt.length;) {
    const percent = fmt.indexOf('%', at);
    if (percent < 0) {
      out.push(fmt.slice(at));
      break;
    }
    if (percent > at) out.push(fmt.slice(at, percent));
    SPEC.lastIndex = percent;
    const m = SPEC.exec(fmt);
    const unknown = (c: string) => new StdlibError(`UnknownFormatConversionException: Conversion = '${c}'`);
    if (!m) throw unknown(fmt[percent + 1] ?? '%');
    at = SPEC.lastIndex;
    const [, index, flags, width, precision, dates, letter] = m;
    if (index && Number.parseInt(index, 10) === 0) throw new StdlibError('IllegalFormatArgumentIndexException: Illegal format argument index = 0');
    const twice = [...flags].find((c, i) => flags.indexOf(c) < i);
    if (twice) throw new StdlibError(`DuplicateFormatFlagsException: Flags = '${twice}'`);
    if (dates) throw new UnsupportedFeatureError(`The date and time format %${dates}${letter}`, 0, true);
    const conv = letter.toLowerCase();
    if (!'dxofegasbhcn%'.includes(conv) || (letter !== conv && !'xegasbhc'.includes(conv))) throw unknown(letter);
    const spec: Specifier = {
      index: flags.includes('<') ? -1 : index ? Number.parseInt(index, 10) : 0,
      flags, width: size(width, 'IllegalFormatWidthException'), precision: size(precision?.slice(1), 'IllegalFormatPrecisionException'), conv, upper: letter !== conv,
    };
    check(spec);
    out.push(spec);
  }
  return out;
}

function group(intDigits: string): string {
  // Insert thousands separators into a run of digits.
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** A double's shortest digits, as Double.toString has them. */
function shown(x: number): Decimal {
  if (x === 0) return { unscaled: 0n, scale: 0 };
  const { digits, exponent } = shortestDouble(x);
  return { unscaled: BigInt(digits), scale: digits.length - 1 - exponent };
}

/** `x` (not negative) with `precision` digits after the point, rounded half up. */
const fixed = (x: Decimal, precision: number) => plainText(withScale(x, precision, 'HALF_UP'));

/** `x` (not negative) rounded half up to `significant` digits: the digits, and the exponent of the first. */
function rounded(x: Decimal, significant: number): { digits: string; exponent: number } {
  // A BigDecimal's 0.00 has an exponent too: 0.000e-02.
  if (x.unscaled === 0n) return { digits: '0'.repeat(significant), exponent: -x.scale };
  // 9.995 to three digits is 10.0: one more digit, so the exponent goes up.
  const r = round(x, { precision: significant, mode: 'HALF_UP' });
  const digits = r.unscaled.toString();
  return { digits: digits.padEnd(significant, '0'), exponent: digits.length - 1 - r.scale };
}

/** `x` (not negative) in computerized scientific notation: `1.234560e+01`. */
function scientific(x: Decimal, precision: number): string {
  const { digits, exponent } = rounded(x, precision + 1);
  const mantissa = precision > 0 ? `${digits[0]}.${digits.slice(1)}` : digits;
  return `${mantissa}e${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
}

/** %g: decimal notation when the value, rounded to `precision` significant digits, is in [10^-4, 10^precision). */
function general(x: Decimal, precision: number): string {
  const p = precision === 0 ? 1 : precision;
  if (x.unscaled === 0n) return x.scale === 0 ? fixed(x, p - 1) : scientific(x, p - 1);
  const { exponent } = rounded(x, p);
  return exponent >= -4 && exponent < p ? fixed(x, p - 1 - exponent) : scientific(x, p - 1);
}

/** %a: `x` (finite, not negative) in hexadecimal, `1.4p1`, its digits after the point rounded half to even to `precision` (at least one), if given. */
function hexadecimal(x: number, precision: number): string {
  if (precision < 0 || precision >= 13 || x === 0) {
    const [digits, exponent] = hexString(x, false).slice(2).split('p');
    return `${digits.padEnd(precision + 2, '0')}p${exponent}`;
  }
  const places = Math.max(precision, 1);
  // A subnormal's digits are those of the same value scaled up into the normal range.
  const subnormal = x < 2 ** -1022;
  const [digits, power] = hexString(subnormal ? x * 2 ** 54 : x, false).slice(4).split('p');
  const all = BigInt(`0x1${digits.padEnd(13, '0')}`), unit = 16n ** BigInt(13 - places);
  let n = all / unit;
  const rest = (all % unit) * 2n;
  if (rest > unit || (rest === unit && n % 2n === 1n)) n++;
  let exponent = Number(power) - (subnormal ? 54 : 0);
  let text = n.toString(16);
  if (text.startsWith('2')) {
    text = `1${text.slice(1)}`;
    exponent++;
  }
  return `1.${text.slice(1)}p${exponent}`;
}

/** Format like String.format: `fmt` with each specifier's argument in its place. */
export function javaFormat(fmt: string, args: JavaValue[], heap: Map<string, JavaHeapEntry>, hooks: FormatHooks = {}): string {
  return [...formatPieces(fmt, args, heap, hooks)].join('');
}

/** What printf prints, piece by piece: what comes before an argument that can't be formatted is printed (#114). */
export function* formatPieces(fmt: string, args: JavaValue[], heap: Map<string, JavaHeapEntry>, hooks: FormatHooks = {}): Generator<string> {
  // One array of a reference type in the varargs position is the arguments
  // themselves (String.format(fmt, objects)); an int[] stays one argument. A null array is null for each.
  let missing: JavaValue | undefined;
  if (args.length === 1 && args[0].kind === 'arrayRef') {
    const array = heap.get(args[0].heapId);
    if (array && isJavaArray(array) && !(array.elementType in BOXES)) args = array.elements;
  } else if (args.length === 1 && args[0].kind === 'null') {
    missing = args[0];
  }
  let next = 0, last = -1;
  for (const piece of parse(fmt)) {
    if (typeof piece === 'string') {
      yield piece;
      continue;
    }
    if (piece.conv === 'n') yield '\n';
    else if (piece.conv === '%') yield justified(piece, '%');
    else {
      if (piece.index >= 0) last = piece.index > 0 ? piece.index - 1 : next++;
      const arg = last < 0 ? undefined : missing ?? args[last];
      if (!arg) throw new StdlibError(`MissingFormatArgumentException: Format specifier '${specText(piece)}'`);
      yield formatArgument(piece, arg, heap, hooks);
    }
  }
}

/** Text in upper case if the conversion is, padded to the width with spaces (on the right with the - flag). */
function justified({ upper, width, flags }: Specifier, text: string): string {
  const out = upper ? text.toUpperCase() : text;
  return flags.includes('-') ? out.padEnd(width) : out.padStart(width);
}

function formatArgument(s: Specifier, arg: JavaValue, heap: Map<string, JavaHeapEntry>, hooks: FormatHooks): string {
  const { conv, flags, width, precision } = s;
  const has = (c: string) => flags.includes(c);
  /** Text, cut to the precision. */
  const text = (t: string) => justified(s, precision >= 0 ? t.slice(0, precision) : t);
  /** A number: its sign (or parentheses), grouping and zero padding (after a hexadecimal's `0x`), then justified. */
  const number = (negative: boolean, digits: string, zeros = true) => {
    let body = digits;
    if (has(',')) {
      const dot = body.indexOf('.');
      body = dot < 0 ? group(body) : group(body.slice(0, dot)) + body.slice(dot);
    }
    const parens = negative && has('(');
    const prefix = parens ? '(' : negative ? '-' : has('+') ? '+' : has(' ') ? ' ' : '';
    const suffix = parens ? ')' : '';
    if (zeros && has('0')) {
      const base = body.startsWith('0x') ? '0x' : '';
      body = base + body.slice(base.length).padStart(width - prefix.length - base.length - suffix.length, '0');
    }
    return justified(s, prefix + body + suffix);
  };
  const className = (v: JavaValue): string => {
    if (hooks.className) return hooks.className(v);
    switch (v.kind) {
      case 'primitive': return `java.lang.${BOXES[v.javaType]}`;
      case 'string': return 'java.lang.String';
      case 'arrayRef': {
        const array = heap.get(v.heapId);
        return array && isJavaArray(array) ? arrayClassName(array.elementType) : '[Ljava.lang.Object;';
      }
      default: return v.kind === 'objectRef' ? qualifiedLibraryName(v.className) : 'java.lang.Object';
    }
  };
  const isOf = (types: string[]) => arg.kind === 'primitive' && types.includes(arg.javaType);
  const only = (...types: string[]) => {
    if (!isOf(types)) throw new StdlibError(`IllegalFormatConversionException: ${conv} != ${className(arg)}`);
  };

  const whole = bigIntegerValue(arg, { heap });
  if (conv === 'b') return text(arg.kind === 'null' ? 'false' : arg.kind === 'primitive' && typeof arg.value === 'boolean' ? String(arg.value) : 'true');
  if (arg.kind === 'null') return text('null');
  switch (conv) {
    case 'd': {
      if (whole === undefined) only('int', 'long', 'short', 'byte');
      const n = whole ?? BigInt((arg as { value: number | bigint }).value);
      return number(n < 0n, (n < 0n ? -n : n).toString());
    }
    case 'x': case 'o': {
      if (whole !== undefined) {
        // A BigInteger has a sign, not a width.
        const digits = (whole < 0n ? -whole : whole).toString(conv === 'x' ? 16 : 8);
        return number(whole < 0n, has('#') ? (conv === 'x' ? `0x${digits}` : `0${digits}`) : digits);
      }
      only('int', 'long', 'short', 'byte');
      const { value, javaType } = arg as { value: number | bigint; javaType: string };
      for (const c of '( +') if (has(c)) throw flagMismatch(conv, c);
      const bits = { byte: 8, short: 16, int: 32 }[javaType] ?? 64;
      const digits = BigInt.asUintN(bits, BigInt(value)).toString(conv === 'x' ? 16 : 8);
      return number(false, has('#') ? (conv === 'x' ? `0x${digits}` : `0${digits}`) : digits);
    }
    case 'f': case 'e': case 'g': case 'a': {
      const decimal = conv === 'a' ? undefined : bigDecimalValue(arg, { heap });
      if (!decimal) only('double', 'float');
      const x = decimal ? 0 : javaValueToNumber(arg);
      if (x !== x) return justified(s, 'NaN');
      const negative = decimal ? decimal.unscaled < 0n : x < 0 || Object.is(x, -0), p = precision < 0 ? 6 : precision;
      if (Math.abs(x) === Infinity) return number(negative, 'Infinity', false);
      if (conv === 'a') return number(negative, `0x${hexadecimal(Math.abs(x), precision)}`);
      const magnitude = decimal ? { unscaled: abs(decimal.unscaled), scale: decimal.scale } : shown(Math.abs(x));
      const digits = conv === 'f' ? fixed(magnitude, p) : conv === 'e' ? scientific(magnitude, p) : general(magnitude, p);
      // The # flag keeps the point of a number without decimals.
      return number(negative, has('#') && p === 0 ? digits.replace(/^\d+/, '$&.') : digits);
    }
    case 'c': {
      only('char', 'int', 'short', 'byte');
      const code = javaValueToNumber(arg);
      if (code < 0 || code > 0x10ffff) throw new StdlibError(`IllegalFormatCodePointException: Code point = 0x${(code >>> 0).toString(16)}`);
      return justified(s, String.fromCodePoint(code));
    }
    case 'h':
      return text(((hooks.hashCode?.(arg) ?? 0) >>> 0).toString(16));
    default: {
      if (has('#')) throw flagMismatch('s', '#');
      return text(hooks.stringify?.(arg) ?? javaValueToString(arg, heap));
    }
  }
}
