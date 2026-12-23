/**
 * java.text's DecimalFormat and NumberFormat (#118) for the US locale: the
 * pattern language of DecimalFormat's Javadoc, rounding (half to even unless
 * told otherwise) of a double's exact value, and parse().
 */

import { type JavaObject, type JavaObjectRef, type JavaValue, javaBool, javaDouble, javaInt, javaLong, javaNull, javaString, javaValueToBoolean, javaValueToNumber } from '../types';
import { shortestDouble } from '../numeric';
import { bigDecimalValue, bigIntegerValue, roundingMode } from './bigNumbers';
import { type StdlibContext, StdlibError } from './context';
import { type Decimal, ROUNDING_MODES, type RoundingMode, abs, digitCount, exactDecimal, stripZeros, withScale } from './decimal';
import { type LibraryClass, defineClass, enumValue, makeObject } from './registry';

/** What a pattern says. An affix is kept as written, with `¤` for the currency. */
interface Format {
  positive: [string, string];
  /** Undefined: a minus sign before the positive prefix. */
  negative?: [string, string];
  multiplier: number;
  minInteger: number;
  maxInteger: number;
  minFraction: number;
  maxFraction: number;
  /** Digits between commas; 0 for none. */
  grouping: number;
  /** `0.###E0`: at least this many exponent digits. */
  exponentDigits?: number;
  /** `#.`: the point shows without decimals too. */
  alwaysPoint: boolean;
  mode: RoundingMode;
  integerOnly?: boolean;
}

const MANY = 2147483647;
const bad = (message: string) => new StdlibError(`IllegalArgumentException: ${message}`);

/** One half of a pattern: `$#,##0.00` with its affixes, or the reason it is wrong. */
function parseHalf(pattern: string, start: number): { format: Omit<Format, 'mode' | 'negative'>; end: number } {
  const quoted = (message: string) => bad(`${message} "${pattern}"`);
  const affixes: [string, string] = ['', ''];
  let multiplier = 1, part = 0, quotes = false;
  let hashes = 0, zeros = 0, hashesAfter = 0, point = -1, grouping = -1, exponentDigits: number | undefined;
  let i = start;
  for (; i < pattern.length; i++) {
    const c = pattern[i];
    if (part === 0 || part === 2) {
      const side = part === 0 ? 0 : 1;
      if (quotes) {
        if (c === "'") {
          if (pattern[i + 1] === "'") { affixes[side] += "'"; i++; } else quotes = false;
        } else affixes[side] += c;
        continue;
      }
      if (c === "'") {
        if (pattern[i + 1] === "'") { affixes[side] += "'"; i++; } else quotes = true;
        continue;
      }
      if ('#0,.'.includes(c)) {
        if (part === 2) throw quoted(`Unquoted special character '${c}' in pattern`);
        part = 1;
        i--;
        continue;
      }
      if (c === ';') {
        if (part === 0) throw quoted("Unquoted special character ';' in pattern");
        break;
      }
      if (c === '%' || c === '\u2030') {
        if (multiplier !== 1) throw quoted('Too many percent/per mille characters in pattern');
        multiplier = c === '%' ? 100 : 1000;
      }
      affixes[side] += c;
      continue;
    }
    if (c === '#') {
      if (zeros > 0) hashesAfter++;
      else hashes++;
      if (grouping >= 0 && point < 0) grouping++;
    } else if (c === '0') {
      if (hashesAfter > 0) throw quoted("Unexpected '0' in pattern");
      zeros++;
      if (grouping >= 0 && point < 0) grouping++;
    } else if (c === ',') {
      grouping = 0;
    } else if (c === '.') {
      if (point >= 0) throw quoted('Multiple decimal separators in pattern');
      point = hashes + zeros + hashesAfter;
    } else if (c === 'E') {
      if (exponentDigits !== undefined) throw quoted('Multiple exponential symbols in pattern');
      exponentDigits = 0;
      while (pattern[i + 1] === '0') { exponentDigits++; i++; }
      if (hashes + zeros < 1 || exponentDigits < 1) throw quoted('Malformed exponential pattern');
      part = 2;
    } else {
      part = 2;
      i--;
    }
  }
  if (quotes) throw quoted('Malformed pattern');
  // `#.##` has a zero before the point all the same.
  if (zeros === 0 && hashes > 0 && point >= 0) {
    const n = point === 0 ? 1 : point;
    hashesAfter = hashes - n;
    hashes = n - 1;
    zeros = 1;
  }
  if ((point < 0 && hashesAfter > 0) || (point >= 0 && (point < hashes || point > hashes + zeros)) || grouping === 0) throw quoted('Malformed pattern');
  const digits = hashes + zeros + hashesAfter;
  const effective = point >= 0 ? point : digits;
  const minInteger = effective - hashes;
  return {
    format: {
      positive: affixes, multiplier, minInteger,
      maxInteger: exponentDigits !== undefined ? hashes + minInteger : MANY,
      maxFraction: point >= 0 ? digits - point : 0,
      minFraction: point >= 0 ? hashes + zeros - point : 0,
      grouping: Math.max(grouping, 0),
      ...(exponentDigits !== undefined ? { exponentDigits } : {}),
      alwaysPoint: point === 0 || point === digits,
    },
    end: i,
  };
}

function parsePattern(pattern: string): Format {
  if (pattern === '') {
    return { positive: ['', ''], multiplier: 1, minInteger: 0, maxInteger: MANY, minFraction: 0, maxFraction: MANY, grouping: 0, alwaysPoint: false, mode: 'HALF_EVEN' };
  }
  const { format, end } = parseHalf(pattern, 0);
  let negative: [string, string] | undefined;
  if (end < pattern.length) {
    // Only the affixes of the part for negative numbers count.
    const other = parseHalf(pattern, end + 1);
    if (other.end < pattern.length) throw bad(`Unquoted special character ';' in pattern "${pattern}"`);
    const [before, after] = other.format.positive;
    if (before !== format.positive[0] || after !== format.positive[1]) negative = [before, after];
  }
  return { ...format, negative, mode: 'HALF_EVEN' };
}

/** toPattern(): the pattern as DecimalFormat writes it back. */
function patternOf(f: Format): string {
  const affix = (s: string) => (/[#0,.;']/.test(s) ? `'${s.replace(/'/g, "''")}'` : s.replace(/'/g, "''"));
  const count = f.exponentDigits !== undefined ? f.maxInteger : (f.grouping ? Math.max(f.grouping, f.minInteger) : f.minInteger) + 1;
  let digits = '';
  for (let i = count; i > 0; i--) {
    if (i !== count && f.grouping && i % f.grouping === 0) digits += ',';
    digits += i <= f.minInteger ? '0' : '#';
  }
  if (f.maxFraction > 1e8) throw new StdlibError('OutOfMemoryError: Java heap space');
  if (f.maxFraction > 0 || f.alwaysPoint) digits += `.${'0'.repeat(f.minFraction)}${'#'.repeat(f.maxFraction - f.minFraction)}`;
  if (f.exponentDigits !== undefined) digits += `E${'0'.repeat(f.exponentDigits)}`;
  const [before, after] = f.positive.map(affix);
  return before + digits + after + (f.negative ? `;${affix(f.negative[0])}${digits}${affix(f.negative[1])}` : '');
}

const money = (s: string) => s.replace(/\u00a4\u00a4/g, 'USD').replace(/\u00a4/g, '$');

/** The value's digits as an exact decimal, and the ones a double shows when there is no need to round. */
interface Value { exact: Decimal; shown: Decimal; negative: boolean }

const shortest = (x: number): Decimal => {
  if (x === 0) return { unscaled: 0n, scale: 0 };
  const { digits, exponent } = shortestDouble(Math.abs(x));
  return { unscaled: BigInt(digits), scale: digits.length - 1 - exponent };
};

/** Rounded to `scale` decimals: a double's shortest digits where they are few enough, else its exact value. */
function roundTo({ exact, shown, negative }: Value, scale: number, mode: RoundingMode, fixed = false): Decimal {
  if (stripZeros(shown).scale <= scale) return shown;
  // A value with more zeros after the point than there are decimals is zero, even rounding up.
  if (fixed && shown.scale - digitCount(shown.unscaled) > scale) return { unscaled: 0n, scale: 0 };
  const signed = { unscaled: negative ? -exact.unscaled : exact.unscaled, scale: exact.scale };
  const { unscaled } = withScale(signed, scale, mode);
  return { unscaled: abs(unscaled), scale };
}

function digitsText(f: Format, value: Value): string {
  if (f.exponentDigits !== undefined) return exponential(f, value);
  const rounded = stripZeros(roundTo(value, f.maxFraction, f.mode, true));
  const plain = rounded.scale <= 0 ? rounded.unscaled * 10n ** BigInt(-rounded.scale) : rounded.unscaled;
  const all = plain.toString().padStart(Math.max(rounded.scale, 0) + 1, '0');
  const fraction = rounded.scale > 0 ? all.slice(-rounded.scale) : '';
  let whole = rounded.scale > 0 ? all.slice(0, -rounded.scale) : all;
  whole = whole.replace(/^0+/, '');
  if (whole.length > f.maxInteger) whole = whole.slice(whole.length - f.maxInteger);
  whole = whole.padStart(f.minInteger, '0');
  if (f.grouping) whole = whole.replace(new RegExp(`\\B(?=(\\d{${f.grouping}})+$)`, 'g'), ',');
  const decimals = fraction.padEnd(f.minFraction, '0');
  if (whole === '' && decimals === '') whole = '0';
  return whole + (decimals || f.alwaysPoint ? `.${decimals}` : '');
}

/** `1.234E3`: with more `#` than one before the point, the exponent is a multiple of their number. */
function exponential(f: Format, value: Value): string {
  const significant = f.maxInteger + f.maxFraction;
  const { exact } = value;
  const zero = exact.unscaled === 0n;
  let exponent = zero ? 0 : digitCount(value.shown.unscaled) - value.shown.scale;
  let rounded = zero || significant === 0 ? value.shown : roundTo(value, significant - exponent, f.mode);
  // 9.99 rounded up to 10.0 has one digit more before the point.
  if (!zero) exponent = digitCount(rounded.unscaled) - rounded.scale;
  rounded = stripZeros(rounded);
  const digits = zero ? '' : rounded.unscaled.toString();
  let least = f.minInteger;
  if (f.maxInteger > 1 && f.maxInteger > f.minInteger) {
    exponent = Math.floor((exponent - 1) / f.maxInteger) * f.maxInteger;
    least = 1;
  } else {
    exponent -= f.minInteger;
  }
  const shownDigits = f.minInteger + f.minFraction;
  const before = zero ? least : digitCount(rounded.unscaled) - rounded.scale - exponent;
  const total = Math.max(digits.length, shownDigits, before);
  const padded = digits.padEnd(total, '0');
  const fraction = padded.slice(before);
  const power = zero ? 0 : exponent;
  return `${padded.slice(0, before)}${fraction || f.alwaysPoint ? `.${fraction}` : ''}E${power < 0 ? '-' : ''}${String(Math.abs(power)).padStart(f.exponentDigits!, '0')}`;
}

function formatValue(f: Format, v: JavaValue, ctx: StdlibContext): string {
  let value: Value;
  const big = bigDecimalValue(v, ctx), whole = bigIntegerValue(v, ctx);
  const exactly = (d: Decimal): Value => {
    const m = { unscaled: abs(d.unscaled) * BigInt(f.multiplier), scale: d.scale };
    return { exact: m, shown: m, negative: d.unscaled < 0n };
  };
  if (big) value = exactly(big);
  else if (whole !== undefined) value = exactly({ unscaled: whole, scale: 0 });
  else if (v.kind !== 'primitive' || typeof v.value === 'boolean' || v.javaType === 'char') throw bad('Cannot format given Object as a Number');
  else if (v.javaType !== 'double' && v.javaType !== 'float') value = exactly({ unscaled: BigInt(v.value), scale: 0 });
  else {
    const x = javaValueToNumber(v) * f.multiplier;
    if (Number.isNaN(x)) return 'NaN';
    const negative = x < 0 || Object.is(x, -0);
    if (!Number.isFinite(x)) return affixed(f, negative, '\u221e');
    value = { exact: exactDecimal(Math.abs(x)), shown: shortest(x), negative };
  }
  return affixed(f, value.negative, digitsText(f, value));
}

function affixed(f: Format, negative: boolean, digits: string): string {
  const [before, after] = !negative ? f.positive : f.negative ?? [`-${f.positive[0]}`, f.positive[1]];
  return money(before) + digits + money(after);
}

/** parse(text): the number the text starts with, a Long where it is one, else a Double. */
function parseText(f: Format, text: string): JavaValue {
  const fail = () => { throw new StdlibError(`ParseException: Unparseable number: "${text}"`); };
  const affix = (negative: boolean) => (!negative ? f.positive : f.negative ?? [`-${f.positive[0]}`, f.positive[1]]).map(money);
  for (const negative of [false, true]) {
    const [before, after] = affix(negative);
    if (!text.startsWith(before)) continue;
    if (!negative && text.startsWith('NaN')) return javaDouble(NaN);
    if (text.startsWith('\u221e', before.length)) return javaDouble(negative ? -Infinity : Infinity);
    const m = (f.grouping ? /^(\d[\d,]*)?(\.\d*)?(?:E(-?\d+))?/ : /^(\d+)?(\.\d*)?(?:E(-?\d+))?/).exec(text.slice(before.length))!;
    const [all, whole = '', fraction = '', exponent = '0'] = m;
    if (!/\d/.test(all) || !text.slice(before.length + (f.integerOnly ? whole.length : all.length)).startsWith(after)) continue;
    // A whole number exactly, as far as a long goes.
    const n = BigInt(whole.replace(/,/g, '') || '0') * (negative ? -1n : 1n);
    if (f.multiplier === 1 && exponent === '0' && (f.integerOnly || !/[1-9]/.test(fraction)) && BigInt.asIntN(64, n) === n && !(negative && n === 0n)) return javaLong(n);
    const x = Number(`${whole.replace(/,/g, '') || '0'}${f.integerOnly ? '' : fraction}e${f.integerOnly ? 0 : exponent}`) / f.multiplier * (negative ? -1 : 1);
    return Number.isInteger(x) && Math.abs(x) < 2 ** 63 && !Object.is(x, -0) ? javaLong(BigInt(x)) : javaDouble(x);
  }
  return fail();
}

const formatOf = (obj: JavaObject) => obj.native as Format;
const make = (f: Format, ctx: StdlibContext) => makeObject('DecimalFormat', f, ctx);

function method(ref: JavaObjectRef, f: Format, name: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const count = () => Math.max(0, javaValueToNumber(args[0]) | 0);
  switch (name) {
    case 'format':
      if (args.length !== 1) return undefined;
      return javaString(formatValue(f, args[0], ctx));
    case 'parse':
      if (args[0].kind !== 'string' || args.length !== 1) return undefined;
      return parseText(f, args[0].value);
    case 'toPattern': return javaString(patternOf(f));
    case 'applyPattern': Object.assign(f, { negative: undefined, exponentDigits: undefined }, parsePattern((args[0] as { value: string }).value), { mode: f.mode }); return javaNull();
    case 'getRoundingMode': return enumValue('RoundingMode', ROUNDING_MODES.indexOf(f.mode), ctx);
    case 'setRoundingMode': f.mode = roundingMode(args[0], ctx); return javaNull();
    case 'setMinimumFractionDigits': f.minFraction = count(); f.maxFraction = Math.max(f.maxFraction, f.minFraction); return javaNull();
    case 'setMaximumFractionDigits': f.maxFraction = count(); f.minFraction = Math.min(f.minFraction, f.maxFraction); return javaNull();
    case 'setMinimumIntegerDigits': f.minInteger = count(); f.maxInteger = Math.max(f.maxInteger, f.minInteger); return javaNull();
    case 'setMaximumIntegerDigits': f.maxInteger = count(); f.minInteger = Math.min(f.minInteger, f.maxInteger); return javaNull();
    case 'getMinimumFractionDigits': return javaInt(f.minFraction);
    case 'getMaximumFractionDigits': return javaInt(f.maxFraction);
    case 'getMinimumIntegerDigits': return javaInt(f.minInteger);
    case 'getMaximumIntegerDigits': return javaInt(f.maxInteger);
    case 'setGroupingUsed': f.grouping = javaValueToBoolean(args[0]) ? f.grouping || 3 : 0; return javaNull();
    case 'isGroupingUsed': return javaBool(f.grouping > 0);
    case 'setGroupingSize': f.grouping = count(); return javaNull();
    case 'getGroupingSize': return javaInt(f.grouping);
    case 'setDecimalSeparatorAlwaysShown': f.alwaysPoint = javaValueToBoolean(args[0]); return javaNull();
    case 'setParseIntegerOnly': f.integerOnly = javaValueToBoolean(args[0]); return javaNull();
    case 'setPositivePrefix': f.positive[0] = (args[0] as { value: string }).value; return javaNull();
    case 'setPositiveSuffix': f.positive[1] = (args[0] as { value: string }).value; return javaNull();
    case 'setNegativePrefix': f.negative = [(args[0] as { value: string }).value, (f.negative ?? f.positive)[1]]; return javaNull();
    case 'setNegativeSuffix': f.negative = [f.negative?.[0] ?? `-${f.positive[0]}`, (args[0] as { value: string }).value]; return javaNull();
  }
  return void ref;
}

const factory = (pattern: string, more: Partial<Format> = {}) => (_args: JavaValue[], ctx: StdlibContext) => make({ ...parsePattern(pattern), ...more }, ctx);

const shared: LibraryClass = {
  package: 'java.text',
  queries: new Set(['format', 'parse', 'toPattern', 'getRoundingMode', 'isGroupingUsed']),
};

defineClass('NumberFormat', {
  ...shared,
  statics: {
    getInstance: factory('#,##0.###'),
    getNumberInstance: factory('#,##0.###'),
    getIntegerInstance: factory('#,##0', { integerOnly: true }),
    getPercentInstance: factory('#,##0%'),
    getCurrencyInstance: factory('\u00a4#,##0.00'),
  },
});

defineClass('DecimalFormat', {
  ...shared,
  supertypes: ['NumberFormat'],
  create(args, ctx) {
    if (args[0]?.kind === 'null') throw new StdlibError('NullPointerException');
    return make(parsePattern(args[0] ? (args[0] as { value: string }).value : '#,##0.###'), ctx);
  },
  call: ({ ref, obj }, name, args, ctx) => method(ref, formatOf(obj), name, args, ctx),
  equals: (a, b) => patternOf(formatOf(a)) === patternOf(formatOf(b)) && formatOf(a).mode === formatOf(b).mode,
  draw: obj => [['pattern', javaString(patternOf(formatOf(obj)))], ['rounding', javaString(formatOf(obj).mode)]],
});
