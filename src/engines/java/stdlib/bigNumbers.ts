/**
 * java.math (#118): BigInteger on JavaScript's bigint, BigDecimal on
 * decimal.ts, MathContext and RoundingMode. Written from the Javadoc and
 * compared with JDK 21 by scripts/java-fuzz.ts (`bigint`, `bigdec`).
 */

import {
  type JavaObject, type JavaObjectRef, type JavaPrimitive, type JavaPrimitiveType, type JavaValue,
  isJavaArray, javaBool, javaDouble, javaInt, javaLong, javaString, javaValueToNumber, javaValueToString,
} from '../types';
import { convertNumber, doubleToString, parseFloatingText } from '../numeric';
import { digitValue } from './characters';
import { type StdlibContext, StdlibError } from './context';
import {
  type Context, type Decimal, ROUNDING_MODES, type RoundingMode,
  abs, add, addRounded, compare, decimalText, divideExactly, divideRoundedTo, divideToInteger, divideToScale, exactDecimal,
  gcd, integerRoot, multiply, negate, plainText, power, powerRounded, precisionOf, remainder, round, squareRoot, stripZeros, withScale,
} from './decimal';
import { randomMethod } from './random';
import { defineClass, defineEnum, enumValue, makeObject, objectOfClass } from './registry';

const arithmetic = (message: string) => new StdlibError(`ArithmeticException: ${message}`);
const badNumber = (message = '') => new StdlibError(message ? `NumberFormatException: ${message}` : 'NumberFormatException');
const int = (v: JavaValue) => javaValueToNumber(v) | 0;
const primitive = (type: JavaPrimitiveType, n: bigint): JavaPrimitive => ({ kind: 'primitive', javaType: type, value: convertNumber(n, type as 'int') as number });

export const bigInteger = (n: bigint, ctx: StdlibContext): JavaObjectRef => makeObject('BigInteger', n, ctx);
export const bigDecimal = (d: Decimal, ctx: StdlibContext): JavaObjectRef => makeObject('BigDecimal', d, ctx);

/** A BigInteger's value, if the argument is one. */
export const bigIntegerValue = (v: JavaValue | undefined, ctx: Pick<StdlibContext, 'heap'>) => objectOfClass(v, 'BigInteger', ctx)?.native as bigint | undefined;
export const bigDecimalValue = (v: JavaValue | undefined, ctx: Pick<StdlibContext, 'heap'>) => objectOfClass(v, 'BigDecimal', ctx)?.native as Decimal | undefined;

const integer = (v: JavaValue, ctx: StdlibContext): bigint => {
  const n = bigIntegerValue(v, ctx);
  if (n === undefined) throw new StdlibError('NullPointerException: Cannot read field "signum" because "val" is null');
  return n;
};
const decimal = (v: JavaValue, ctx: StdlibContext): Decimal => {
  const d = bigDecimalValue(v, ctx);
  if (!d) throw new StdlibError('NullPointerException');
  return d;
};
const long = (v: JavaValue): bigint => (v.kind === 'primitive' && typeof v.value === 'bigint' ? v.value : BigInt(Math.trunc(javaValueToNumber(v))));

const byteArray = (v: JavaValue, ctx: StdlibContext): number[] => {
  const array = v.kind === 'arrayRef' ? ctx.heap.get(v.heapId) : undefined;
  if (!array || !isJavaArray(array)) throw new StdlibError('NullPointerException');
  return array.elements.map(b => javaValueToNumber(b) & 0xff);
};
const pair = (type: string, values: JavaValue[], ctx: StdlibContext): JavaValue => ({ kind: 'arrayRef', heapId: ctx.allocArray(type, values) });

// ── BigInteger ──

/** new BigInteger(text, radix), with Java's complaints. */
function parseInteger(text: string, radix: number): bigint {
  if (text === '') throw badNumber('Zero length BigInteger');
  if (radix < 2 || radix > 36) throw badNumber('Radix out of range');
  const sign = Math.max(text.lastIndexOf('-'), text.lastIndexOf('+'));
  if (sign > 0) throw badNumber('Illegal embedded sign character');
  const written = sign === 0 ? text.slice(1) : text;
  if (written === '') throw badNumber('Zero length BigInteger');
  const digits = written.replace(/^0+/, '');
  let n = 0n;
  // Java reads the digits a group at a time, and names the group it can't read.
  const group = [0, 0, 30, 19, 15, 13, 11, 11, 10, 9, 9, 8, 8, 8, 8, 7, 7, 7, 7, 7, 7, 7, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 5][radix];
  for (let at = 0, size = digits.length % group || group; at < digits.length; at += size, size = group) {
    const part = digits.slice(at, at + size);
    for (const c of part) {
      const d = digitValue(c.charCodeAt(0), radix);
      if (d < 0) throw badNumber(`For input string: "${part}"${radix === 10 ? '' : ` under radix ${radix}`}`);
      n = n * BigInt(radix) + BigInt(d);
    }
  }
  return text[0] === '-' ? -n : n;
}

/** How many bits its two's complement has, without the sign. */
const bitLength = (n: bigint) => (n === 0n || n === -1n ? 0 : (n < 0n ? -n - 1n : n).toString(2).length);
const bitCount = (n: bigint) => (n < 0n ? -n - 1n : n).toString(2).replace(/0/g, '').length;

function lowestBit(n: bigint): number {
  if (n === 0n) return -1;
  let i = 0;
  while (((n >> BigInt(i)) & 1n) === 0n) i++;
  return i;
}

const mod = (n: bigint, m: bigint) => ((n % m) + m) % m;

function modPow(base: bigint, exponent: bigint, m: bigint): bigint {
  if (m <= 0n) throw arithmetic('BigInteger: modulus not positive');
  if (exponent < 0n) return modPow(modInverse(base, m), -exponent, m);
  let result = mod(1n, m), square = mod(base, m);
  for (let e = exponent; e > 0n; e >>= 1n) {
    if (e & 1n) result = result * square % m;
    square = square * square % m;
  }
  return result;
}

function modInverse(n: bigint, m: bigint): bigint {
  if (m <= 0n) throw arithmetic('BigInteger: modulus not positive');
  if (m === 1n) return 0n;
  let [a, b, x, y] = [mod(n, m), m, 1n, 0n];
  while (b) [a, b, x, y] = [b, a % b, y, x - (a / b) * y];
  if (a !== 1n) throw arithmetic('BigInteger not invertible.');
  return mod(x, m);
}

/** Miller-Rabin with the first primes as witnesses: certain below 3.3 × 10^24, and never known to be wrong above it. */
export function isPrime(n: bigint): boolean {
  if (n < 2n) return false;
  const witnesses = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n, 41n];
  for (const p of witnesses) if (n % p === 0n) return n === p;
  let d = n - 1n, twos = 0;
  while (d % 2n === 0n) { d /= 2n; twos++; }
  return witnesses.every(w => {
    let x = modPow(w, d, n);
    if (x === 1n || x === n - 1n) return true;
    for (let i = 1; i < twos; i++) {
      x = x * x % n;
      if (x === n - 1n) return true;
    }
    return false;
  });
}

export function integerHash(n: bigint): number {
  let h = 0;
  const magnitude = abs(n), words = Math.ceil(magnitude.toString(16).length / 8);
  for (let i = words - 1; i >= 0 && magnitude; i--) h = (Math.imul(31, h) + Number(BigInt.asIntN(32, magnitude >> BigInt(32 * i)))) | 0;
  return n < 0n ? -h | 0 : h;
}

function integerMethod(n: bigint, method: string, args: JavaValue[], ctx: StdlibContext, ref: JavaObjectRef): JavaValue | undefined {
  const big = (v: bigint) => (v === n ? ref : bigInteger(v, ctx));
  const other = () => integer(args[0], ctx);
  const nonZero = () => {
    const d = other();
    if (d === 0n) throw arithmetic('BigInteger divide by zero');
    return d;
  };
  const bit = () => {
    const at = int(args[0]);
    if (at < 0) throw arithmetic('Negative bit address');
    return 1n << BigInt(at);
  };
  const exact = (type: JavaPrimitiveType, bits: number) => {
    if (bitLength(n) >= bits) throw arithmetic(`BigInteger out of ${type} range`);
    return primitive(type, n);
  };
  switch (method) {
    case 'add': return bigInteger(n + other(), ctx);
    case 'subtract': return bigInteger(n - other(), ctx);
    case 'multiply': return bigInteger(n * other(), ctx);
    case 'divide': return bigInteger(n / nonZero(), ctx);
    case 'remainder': return bigInteger(n % nonZero(), ctx);
    case 'divideAndRemainder': { const d = nonZero(); return pair('BigInteger', [bigInteger(n / d, ctx), bigInteger(n % d, ctx)], ctx); }
    case 'mod': {
      const m = other();
      if (m <= 0n) throw arithmetic('BigInteger: modulus not positive');
      return bigInteger(mod(n, m), ctx);
    }
    case 'pow': {
      const e = int(args[0]);
      if (e < 0) throw arithmetic('Negative exponent');
      return bigInteger(n ** BigInt(e), ctx);
    }
    case 'modPow': return bigInteger(modPow(n, other(), integer(args[1], ctx)), ctx);
    case 'modInverse': return bigInteger(modInverse(n, other()), ctx);
    case 'gcd': return bigInteger(gcd(n, other()), ctx);
    case 'abs': return big(abs(n));
    case 'negate': return bigInteger(-n, ctx);
    case 'signum': return javaInt(n > 0n ? 1 : n < 0n ? -1 : 0);
    case 'sqrt':
      if (n < 0n) throw arithmetic('Negative BigInteger');
      return bigInteger(integerRoot(n), ctx);
    case 'sqrtAndRemainder': {
      if (n < 0n) throw arithmetic('Negative BigInteger');
      const root = integerRoot(n);
      return pair('BigInteger', [bigInteger(root, ctx), bigInteger(n - root * root, ctx)], ctx);
    }
    case 'min': return n <= other() ? ref : args[0];
    case 'max': return n >= other() ? ref : args[0];
    case 'and': return bigInteger(n & other(), ctx);
    case 'or': return bigInteger(n | other(), ctx);
    case 'xor': return bigInteger(n ^ other(), ctx);
    case 'andNot': return bigInteger(n & ~other(), ctx);
    case 'not': return bigInteger(~n, ctx);
    case 'shiftLeft': case 'shiftRight': {
      const by = method === 'shiftLeft' ? int(args[0]) : -int(args[0]);
      return bigInteger(by >= 0 ? n << BigInt(by) : n >> BigInt(-by), ctx);
    }
    case 'testBit': return javaBool((n & bit()) !== 0n);
    case 'setBit': return bigInteger(n | bit(), ctx);
    case 'clearBit': return bigInteger(n & ~bit(), ctx);
    case 'flipBit': return bigInteger(n ^ bit(), ctx);
    case 'getLowestSetBit': return javaInt(lowestBit(n));
    case 'bitLength': return javaInt(bitLength(n));
    case 'bitCount': return javaInt(bitCount(n));
    case 'isProbablePrime': return javaBool(int(args[0]) <= 0 || isPrime(abs(n)));
    case 'nextProbablePrime': {
      if (n < 0n) throw arithmetic(`start < 0: ${n}`);
      let p = n + 1n;
      while (!isPrime(p)) p++;
      return bigInteger(p, ctx);
    }
    case 'toByteArray': {
      const length = Math.floor(bitLength(n) / 8) + 1;
      return pair('byte', Array.from({ length }, (_, i) => primitive('byte', (n >> BigInt(8 * (length - 1 - i))) & 0xffn)), ctx);
    }
    case 'toString': {
      const radix = int(args[0]);
      return javaString(n.toString(radix < 2 || radix > 36 ? 10 : radix));
    }
    case 'intValue': return primitive('int', BigInt.asIntN(32, n));
    case 'longValue': return javaLong(BigInt.asIntN(64, n));
    case 'shortValue': return primitive('short', BigInt.asIntN(16, n));
    case 'byteValue': return primitive('byte', BigInt.asIntN(8, n));
    case 'doubleValue': return javaDouble(Number(n));
    case 'floatValue': return { kind: 'primitive', javaType: 'float', value: parseFloatingText(n.toString(), 'float') };
    case 'intValueExact': return exact('int', 32);
    case 'longValueExact':
      if (bitLength(n) >= 64) throw arithmetic('BigInteger out of long range');
      return javaLong(n);
    case 'shortValueExact': return exact('short', 16);
    case 'byteValueExact': return exact('byte', 8);
  }
  return undefined;
}

const native = <T>(obj: JavaObject) => obj.native as T;

defineClass('BigInteger', {
  package: 'java.math',
  supertypes: ['Number', 'Comparable'],
  immutable: true,
  value: true,
  create(args, ctx) {
    const [first] = args;
    if (first.kind === 'string') return bigInteger(parseInteger(first.value, args[1] ? int(args[1]) : 10), ctx);
    if (first.kind === 'arrayRef') {
      const bytes = byteArray(first, ctx);
      if (bytes.length === 0) throw badNumber('Zero length BigInteger');
      return bigInteger(BigInt.asIntN(8 * bytes.length, bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n)), ctx);
    }
    if (first.kind === 'null') throw new StdlibError('NullPointerException: Cannot invoke "String.length()" because "val" is null');
    if (args[1]?.kind === 'arrayRef') {
      const sign = int(first), magnitude = byteArray(args[1], ctx).reduce((n, b) => (n << 8n) | BigInt(b), 0n);
      if (sign < -1 || sign > 1) throw badNumber('Invalid signum value');
      if (sign === 0 && magnitude) throw badNumber('signum-magnitude mismatch');
      return bigInteger(sign < 0 ? -magnitude : magnitude, ctx);
    }
    // new BigInteger(bits, random): that many bits of the Random's bytes.
    const bits = int(first);
    if (bits < 0) throw new StdlibError('IllegalArgumentException: numBits must be non-negative');
    const count = Math.floor((bits + 7) / 8);
    const array = pair('byte', Array.from({ length: count }, () => primitive('byte', 0n)), ctx);
    if (count > 0) randomMethod(args[1], 'nextBytes', [array], ctx);
    return bigInteger(BigInt.asUintN(bits, byteArray(array, ctx).reduce((n, b) => (n << 8n) | BigInt(b), 0n)), ctx);
  },
  statics: { valueOf: (args: JavaValue[], ctx: StdlibContext) => bigInteger(long(args[0]), ctx) },
  constants: Object.fromEntries(([['ZERO', 0n], ['ONE', 1n], ['TWO', 2n], ['TEN', 10n]] as const).map(([name, n]) => [name, (ctx: StdlibContext) => bigInteger(n, ctx)])),
  call: ({ ref, obj }, method, args, ctx) => (method === 'toString' && args.length === 0 ? undefined : integerMethod(native<bigint>(obj), method, args, ctx, ref)),
  text: obj => native<bigint>(obj).toString(),
  equals: (a, b) => a.native === b.native,
  hash: obj => integerHash(native<bigint>(obj)),
  compare: (a, b) => (native<bigint>(a) < native<bigint>(b) ? -1 : native<bigint>(a) > native<bigint>(b) ? 1 : 0),
  nullCompared: 'Cannot read field "signum" because "val" is null',
});

// ── RoundingMode and MathContext ──

/** The mode an argument names: a RoundingMode, or one of BigDecimal's old numbers for them. */
export function roundingMode(v: JavaValue, ctx: StdlibContext): RoundingMode {
  if (v.kind === 'primitive') {
    const mode = ROUNDING_MODES[int(v)];
    if (!mode) throw new StdlibError('IllegalArgumentException: Invalid rounding mode');
    return mode;
  }
  const mode = objectOfClass(v, 'RoundingMode', ctx)?.enumConstant?.name;
  if (!mode) throw new StdlibError('NullPointerException');
  return mode as RoundingMode;
}

defineEnum('RoundingMode', ROUNDING_MODES, {
  package: 'java.math',
  statics: {
    // valueOf(int); valueOf(String) is every enum's.
    valueOf(args: JavaValue[], ctx: StdlibContext) {
      const mode = int(args[0]);
      if (!ROUNDING_MODES[mode]) throw new StdlibError('IllegalArgumentException: argument out of range');
      return enumValue('RoundingMode', mode, ctx);
    },
  },
});

const contextOf = (v: JavaValue, ctx: StdlibContext): Context => {
  const mc = objectOfClass(v, 'MathContext', ctx)?.native as Context | undefined;
  if (!mc) throw new StdlibError('NullPointerException');
  return mc;
};
const mathContext = (mc: Context, ctx: StdlibContext) => makeObject('MathContext', mc, ctx);

defineClass('MathContext', {
  package: 'java.math',
  immutable: true,
  value: true,
  create(args, ctx) {
    if (args[0].kind === 'string') {
      const m = /^precision=(\d+) roundingMode=(\w+)$/.exec(args[0].value);
      if (!m || !(ROUNDING_MODES as readonly string[]).includes(m[2])) throw new StdlibError('IllegalArgumentException: bad string format');
      return mathContext({ precision: Number(m[1]), mode: m[2] as RoundingMode }, ctx);
    }
    const precision = int(args[0]);
    if (precision < 0) throw new StdlibError('IllegalArgumentException: Digits < 0');
    return mathContext({ precision, mode: args[1] ? roundingMode(args[1], ctx) : 'HALF_UP' }, ctx);
  },
  constants: {
    UNLIMITED: ctx => mathContext({ precision: 0, mode: 'HALF_UP' }, ctx),
    DECIMAL32: ctx => mathContext({ precision: 7, mode: 'HALF_EVEN' }, ctx),
    DECIMAL64: ctx => mathContext({ precision: 16, mode: 'HALF_EVEN' }, ctx),
    DECIMAL128: ctx => mathContext({ precision: 34, mode: 'HALF_EVEN' }, ctx),
  },
  call({ obj }, method, _args, ctx) {
    const mc = native<Context>(obj);
    if (method === 'getPrecision') return javaInt(mc.precision);
    if (method === 'getRoundingMode') return enumValue('RoundingMode', ROUNDING_MODES.indexOf(mc.mode), ctx);
    return undefined;
  },
  text: obj => `precision=${native<Context>(obj).precision} roundingMode=${native<Context>(obj).mode}`,
  equals: (a, b) => native<Context>(a).precision === native<Context>(b).precision && native<Context>(a).mode === native<Context>(b).mode,
});

// ── BigDecimal ──

/** new BigDecimal(text), with Java's complaints. */
export function parseDecimal(text: string): Decimal {
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?)(\d+))?$/.exec(text);
  if (m && (m[2] || m[3])) {
    const [, sign, whole, fraction = '', exponentSign, exponent = ''] = m;
    if (exponent.replace(/^0+/, '').length > 10) throw badNumber('Too many nonzero exponent digits.');
    const scale = fraction.length - (exponentSign === '-' ? -1 : 1) * Number(exponent || 0);
    if (scale > 2147483647 || scale < -2147483648) throw badNumber('Scale out of range.');
    const n = BigInt(whole + fraction);
    return { unscaled: sign === '-' ? -n : n, scale };
  }
  // What Java stops at, reading from the left.
  let i = /^[+-]/.test(text) ? 1 : 0, dots = 0, digits = 0;
  if (text === '') throw badNumber();
  for (; i < text.length; i++) {
    const c = text[i];
    if (/\d/.test(c)) digits++;
    else if (c === '.') {
      if (++dots > 1) throw badNumber('Character array contains more than one decimal point.');
    } else if (c === 'e' || c === 'E') {
      const rest = text.slice(i + 1).replace(/^[+-]/, '');
      if (rest === '') throw badNumber();
      if (!/^\d/.test(rest) || /\D/.test(rest)) throw badNumber('Not a digit.');
      break;
    } else {
      throw badNumber(`Character ${c} is neither a decimal digit number, decimal point, nor "e" notation exponential mark.`);
    }
  }
  if (!digits) throw badNumber('No digits found.');
  throw badNumber();
}

/** `Double.toString`'s digits as a decimal: BigDecimal.valueOf(2.5) is 2.5, where new BigDecimal(0.1) has all of its digits. */
const shownDecimal = (v: JavaValue) => parseDecimal(doubleToString(javaValueToNumber(v)));

function toInteger(d: Decimal, exact: boolean): bigint {
  return withScale(d, 0, exact ? 'UNNECESSARY' : 'DOWN').unscaled;
}

function decimalMethod(d: Decimal, method: string, args: JavaValue[], ctx: StdlibContext, ref: JavaObjectRef): JavaValue | undefined {
  const big = (v: Decimal) => (v === d ? ref : bigDecimal(v, ctx));
  const other = () => decimal(args[0], ctx);
  const mc = (i: number) => (args[i] ? contextOf(args[i], ctx) : undefined);
  const exactly = (bits: number) => {
    const n = toInteger(d, true);
    if (BigInt.asIntN(bits, n) !== n) throw arithmetic('Overflow');
    return n;
  };
  switch (method) {
    case 'add': { const c = mc(1); return bigDecimal(c ? addRounded(d, other(), c) : add(d, other()), ctx); }
    case 'subtract': { const c = mc(1); return bigDecimal(c ? addRounded(d, negate(other()), c) : add(d, negate(other())), ctx); }
    case 'multiply': { const c = mc(1), product = multiply(d, other()); return bigDecimal(c ? round(product, c) : product, ctx); }
    case 'divide': {
      const by = other();
      if (args.length === 1) return bigDecimal(divideExactly(d, by), ctx);
      if (args.length === 2 && args[1].kind === 'objectRef' && args[1].className === 'MathContext') return bigDecimal(divideRoundedTo(d, by, contextOf(args[1], ctx)), ctx);
      // divide(d, mode) keeps this number's scale.
      const mode = roundingMode(args[args.length - 1], ctx);
      if (by.unscaled === 0n) throw arithmetic('/ by zero');
      return bigDecimal(divideToScale(d, by, args.length === 3 ? int(args[1]) : d.scale, mode), ctx);
    }
    case 'divideToIntegralValue':
      if (args.length > 1) return undefined;
      return bigDecimal(divideToInteger(d, other()), ctx);
    case 'remainder':
      if (args.length > 1) return undefined;
      return bigDecimal(remainder(d, other()), ctx);
    case 'divideAndRemainder':
      if (args.length > 1) return undefined;
      return pair('BigDecimal', [bigDecimal(divideToInteger(d, other()), ctx), bigDecimal(remainder(d, other()), ctx)], ctx);
    case 'pow': { const c = mc(1); return bigDecimal(c ? powerRounded(d, int(args[0]), c) : power(d, int(args[0])), ctx); }
    case 'sqrt': return bigDecimal(squareRoot(d, mc(0)!), ctx);
    case 'abs': { const c = mc(0), v = d.unscaled < 0n ? negate(d) : d; return big(c ? round(v, c) : v); }
    case 'negate': { const c = mc(0), v = negate(d); return bigDecimal(c ? round(v, c) : v, ctx); }
    case 'plus': { const c = mc(0); return big(c ? round(d, c) : d); }
    case 'round': return big(round(d, mc(0)!));
    case 'signum': return javaInt(d.unscaled > 0n ? 1 : d.unscaled < 0n ? -1 : 0);
    case 'scale': return javaInt(d.scale);
    case 'precision': return javaInt(precisionOf(d));
    case 'unscaledValue': return bigInteger(d.unscaled, ctx);
    case 'setScale': return big(withScale(d, int(args[0]), args[1] ? roundingMode(args[1], ctx) : 'UNNECESSARY'));
    case 'movePointLeft': case 'movePointRight': {
      const n = method === 'movePointLeft' ? int(args[0]) : -int(args[0]);
      const moved = { unscaled: d.unscaled, scale: d.scale + n };
      return bigDecimal(moved.scale < 0 ? withScale(moved, 0) : moved, ctx);
    }
    case 'scaleByPowerOfTen': return bigDecimal({ unscaled: d.unscaled, scale: d.scale - int(args[0]) }, ctx);
    case 'stripTrailingZeros': return bigDecimal(d.unscaled === 0n ? { unscaled: 0n, scale: 0 } : stripZeros(d), ctx);
    case 'min': return compare(d, other()) <= 0 ? ref : args[0];
    case 'max': return compare(d, other()) >= 0 ? ref : args[0];
    case 'ulp': return bigDecimal({ unscaled: 1n, scale: d.scale }, ctx);
    case 'toPlainString': return javaString(plainText(d));
    case 'toEngineeringString': return javaString(decimalText(d, true));
    case 'toBigInteger': return bigInteger(toInteger(d, false), ctx);
    case 'toBigIntegerExact': return bigInteger(toInteger(d, true), ctx);
    case 'intValue': return primitive('int', BigInt.asIntN(32, toInteger(d, false)));
    case 'longValue': return javaLong(BigInt.asIntN(64, toInteger(d, false)));
    case 'shortValue': return primitive('short', BigInt.asIntN(16, toInteger(d, false)));
    case 'byteValue': return primitive('byte', BigInt.asIntN(8, toInteger(d, false)));
    case 'intValueExact': return primitive('int', exactly(32));
    case 'longValueExact': return javaLong(exactly(64));
    case 'shortValueExact': return primitive('short', exactly(16));
    case 'byteValueExact': return primitive('byte', exactly(8));
    case 'doubleValue': return javaDouble(Number(decimalText(d)));
    case 'floatValue': return { kind: 'primitive', javaType: 'float', value: parseFloatingText(decimalText(d), 'float') };
  }
  return undefined;
}

defineClass('BigDecimal', {
  package: 'java.math',
  supertypes: ['Number', 'Comparable'],
  immutable: true,
  value: true,
  create(args, ctx) {
    const [first, second] = args;
    let d: Decimal;
    if (first.kind === 'null') throw new StdlibError('NullPointerException');
    if (first.kind === 'string') d = parseDecimal(first.value);
    else if (first.kind === 'arrayRef') d = parseDecimal(charsText(first, ctx));
    else if (first.kind === 'objectRef') {
      d = { unscaled: integer(first, ctx), scale: second?.kind === 'primitive' ? int(second) : 0 };
      if (second?.kind === 'primitive') return bigDecimal(args[2] ? round(d, contextOf(args[2], ctx)) : d, ctx);
    } else d = first.javaType === 'double' || first.javaType === 'float' ? exactDecimal(javaValueToNumber(first)) : { unscaled: long(first), scale: 0 };
    return bigDecimal(second ? round(d, contextOf(second, ctx)) : d, ctx);
  },
  statics: {
    valueOf(args: JavaValue[], ctx: StdlibContext) {
      const [v, scale] = args;
      if (v.kind === 'primitive' && (v.javaType === 'double' || v.javaType === 'float')) return bigDecimal(shownDecimal(v), ctx);
      return bigDecimal({ unscaled: long(v), scale: scale ? int(scale) : 0 }, ctx);
    },
  },
  constants: {
    ...Object.fromEntries(([['ZERO', 0n], ['ONE', 1n], ['TWO', 2n], ['TEN', 10n]] as const).map(([name, n]) => [name, (ctx: StdlibContext) => bigDecimal({ unscaled: n, scale: 0 }, ctx)])),
    ...Object.fromEntries(ROUNDING_MODES.map((mode, i) => [`ROUND_${mode}`, () => javaInt(i)])),
  },
  call: ({ ref, obj }, method, args, ctx) => decimalMethod(native<Decimal>(obj), method, args, ctx, ref),
  text: obj => decimalText(native<Decimal>(obj)),
  // 2.0 isn't equal to 2.00, though compareTo says they are the same.
  equals: (a, b) => native<Decimal>(a).unscaled === native<Decimal>(b).unscaled && native<Decimal>(a).scale === native<Decimal>(b).scale,
  hash: obj => (Math.imul(31, integerHash(native<Decimal>(obj).unscaled)) + native<Decimal>(obj).scale) | 0,
  compare: (a, b) => compare(native<Decimal>(a), native<Decimal>(b)),
});

/** A char[]'s text. */
function charsText(v: JavaValue, ctx: StdlibContext): string {
  const array = v.kind === 'arrayRef' ? ctx.heap.get(v.heapId) : undefined;
  return array && isJavaArray(array) ? array.elements.map(c => javaValueToString(c, ctx.heap)).join('') : '';
}
