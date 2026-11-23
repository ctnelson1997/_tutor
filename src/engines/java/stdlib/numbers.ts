/**
 * Math's and the wrappers' methods that work on a number's bits or need
 * exact integer arithmetic (#75), ported from JDK 21's sources: fdlibm's
 * hypot (Math.hypot is StrictMath's), ulp/nextUp/getExponent/scalb, IEEE
 * remainders, Double.toHexString and the bit views, the *Exact methods,
 * clamp, ceilDiv, and Integer's and Long's bit twiddling and unsigned
 * arithmetic. Each works on JavaScript numbers for int, float and double and
 * on bigints for long; `type` says which a value is.
 */

import { StdlibError } from './context';
import { doubleToString, floatToString, parseIntegerText } from '../numeric';

export type Width = 'int' | 'long';

const view = new DataView(new ArrayBuffer(8));

/** Double.doubleToRawLongBits. */
export function doubleBits(d: number): bigint {
  view.setFloat64(0, d);
  return view.getBigInt64(0);
}

/** Double.longBitsToDouble. */
export function bitsToDouble(bits: bigint): number {
  view.setBigInt64(0, BigInt.asIntN(64, bits));
  return view.getFloat64(0);
}

/** Float.floatToRawIntBits. */
export function floatBits(f: number): number {
  view.setFloat32(0, f);
  return view.getInt32(0);
}

/** Float.intBitsToFloat. */
export function bitsToFloat(bits: number): number {
  view.setInt32(0, bits);
  return view.getFloat32(0);
}

/** The high 32 bits of a double, as fdlibm's __HI reads them. */
function hi(d: number): number {
  view.setFloat64(0, d);
  return view.getInt32(0);
}

/** A double with these high 32 bits and low bits zero, as fdlibm's __HI(0.0, h) makes it. */
function withHi(h: number): number {
  view.setInt32(0, h);
  view.setInt32(4, 0);
  return view.getFloat64(0);
}

/** The low 32 bits of a double, unsigned, as fdlibm's __LO reads them. */
function lo(d: number): number {
  view.setFloat64(0, d);
  return view.getUint32(4);
}

/** A double with its high 32 bits replaced, as fdlibm's __HI(d, h) makes it. */
function setHi(d: number, h: number): number {
  view.setFloat64(0, d);
  view.setInt32(0, h);
  return view.getFloat64(0);
}

/** A hex float literal, 0x1.<mantissa>p<exponent> (JavaScript has none): FdLibm's constants exactly. */
const hexDouble = (mantissa: string, exponent: number, negative = false) =>
  bitsToDouble((negative ? 1n << 63n : 0n) | (BigInt(exponent + 1023) << 52n) | BigInt(`0x${mantissa.padEnd(13, '0')}`));

/** 0x1.00000_ffff_ffffp500, the threshold FdLibm.Hypot scales down from. */
const HYPOT_BIG = hexDouble('00000ffffffff', 500);

const EXP = {
  overflow: hexDouble('62e42fefa39ef', 9),
  underflow: hexDouble('74910d52d3051', 9, true),
  ln2Hi: [hexDouble('62e42fee', -1), hexDouble('62e42fee', -1, true)],
  ln2Lo: [hexDouble('a39ef35793c76', -33), hexDouble('a39ef35793c76', -33, true)],
  invLn2: hexDouble('71547652b82fe', 0),
  p: [hexDouble('555555555553e', -3), hexDouble('6c16c16bebd93', -9, true), hexDouble('1566aaf25de2c', -14), hexDouble('bbd41c5d26bf1', -20, true), hexDouble('6376972bea4d0', -25)],
};

/**
 * FdLibm.Exp, StrictMath.exp (#75): what Math.sinh, cosh and tanh build on in
 * the JDK. V8's Math.exp, like HotSpot's Math.exp intrinsic, rounds
 * otherwise (exp(1) is 2.718281828459045 there, 2.7182818284590455 here).
 */
export function strictExp(x: number): number {
  let hx = hi(x);
  const xsb = (hx >> 31) & 1;
  hx &= 0x7fffffff;
  if (hx >= 0x40862e42) { // |x| >= 709.78...
    if (hx >= 0x7ff00000) return Number.isNaN(x) ? x + x : xsb === 0 ? x : 0;
    if (x > EXP.overflow) return Infinity;
    if (x < EXP.underflow) return 0;
  }
  let high = 0, low = 0, k = 0;
  if (hx > 0x3fd62e42) { // |x| > 0.5 ln2
    if (hx < 0x3ff0a2b2) { // and |x| < 1.5 ln2
      high = x - EXP.ln2Hi[xsb];
      low = EXP.ln2Lo[xsb];
      k = 1 - xsb - xsb;
    } else {
      k = Math.trunc(EXP.invLn2 * x + (xsb === 0 ? 0.5 : -0.5));
      high = x - k * EXP.ln2Hi[0]; // exact here
      low = k * EXP.ln2Lo[0];
    }
    x = high - low;
  } else if (hx < 0x3e300000) { // |x| < 2^-28
    return 1 + x;
  }
  const [p1, p2, p3, p4, p5] = EXP.p;
  const t = x * x;
  const c = x - t * (p1 + t * (p2 + t * (p3 + t * (p4 + t * p5))));
  if (k === 0) return 1 - ((x * c) / (c - 2) - x);
  const y = 1 - ((low - (x * c) / (2 - c)) - high);
  if (k >= -1021) return setHi(y, (hi(y) + (k << 20)) | 0); // add k to y's exponent
  return setHi(y, (hi(y) + ((k + 1000) << 20)) | 0) * 2 ** -1000;
}

const CBRT = {
  c: hexDouble('15f15f15f15f1', -1), // 19/35
  d: hexDouble('691de2532c834', -1, true), // -864/1225
  e: hexDouble('6a0ea0ea0ea0f', 0), // 99/70
  f: hexDouble('9b6db6db6db6e', 0), // 45/28
  g: hexDouble('6db6db6db6db7', -2), // 5/14
};

/** FdLibm.Cbrt, StrictMath.cbrt, which Math.cbrt calls (#75): V8's cube root is another algorithm, off in the last bit for about one value in ten. */
export function strictCbrt(x: number): number {
  if (x === 0 || !Number.isFinite(x)) return x; // signed zeros too
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  // A rough cube root to 5 bits.
  let t = x < 2 ** -1022
    ? setHi(2 ** 54 * x, Math.trunc(hi(2 ** 54 * x) / 3) + 696219795)
    : withHi(Math.trunc(hi(x) / 3) + 715094163);
  // To 23 bits.
  let r = t * t / x;
  let s = CBRT.c + r * t;
  t *= CBRT.g + CBRT.f / (s + CBRT.e + CBRT.d / s);
  // Chopped to 20 bits and made larger than the cube root.
  t = withHi(hi(t) + 1);
  // One Newton step to 53 bits.
  s = t * t;
  r = x / s;
  const w = t + t;
  r = (r - t) / (w + r);
  t = t + t * r;
  return sign * t;
}

/** Is |x| at most the largest x whose sinh and cosh don't overflow (FdLibm's 0x408633ce_8fb9f87d)? */
const belowOverflow = (ix: number, x: number) => ix < 0x408633ce || (ix === 0x408633ce && lo(x) <= 0x8fb9f87d);

/** FdLibm.Sinh (StrictMath.sinh, which Math.sinh calls). */
export function strictSinh(x: number): number {
  const jx = hi(x), ix = jx & 0x7fffffff;
  if (ix >= 0x7ff00000) return x + x;
  const h = jx < 0 ? -0.5 : 0.5;
  if (ix < 0x40360000) { // |x| < 22
    if (ix < 0x3e300000) return x; // |x| < 2^-28
    const t = Math.expm1(Math.abs(x));
    return ix < 0x3ff00000 ? h * (2 * t - t * t / (t + 1)) : h * (t + t / (t + 1));
  }
  if (ix < 0x40862e42) return h * strictExp(Math.abs(x));
  if (belowOverflow(ix, x)) {
    const w = strictExp(0.5 * Math.abs(x));
    const t = h * w;
    return t * w;
  }
  return x * 1e307;
}

/** FdLibm.Cosh (StrictMath.cosh, which Math.cosh calls). */
export function strictCosh(x: number): number {
  const ix = hi(x) & 0x7fffffff;
  if (ix >= 0x7ff00000) return x * x;
  if (ix < 0x3fd62e43) { // |x| < 0.5 ln2
    const t = Math.expm1(Math.abs(x));
    const w = 1 + t;
    return ix < 0x3c800000 ? w : 1 + (t * t) / (w + w);
  }
  if (ix < 0x40360000) { // |x| < 22
    const t = strictExp(Math.abs(x));
    return 0.5 * t + 0.5 / t;
  }
  if (ix < 0x40862e42) return 0.5 * strictExp(Math.abs(x));
  if (belowOverflow(ix, x)) {
    const w = strictExp(0.5 * Math.abs(x));
    const t = 0.5 * w;
    return t * w;
  }
  return Infinity;
}

/** FdLibm.Tanh (StrictMath.tanh, which Math.tanh calls). */
export function strictTanh(x: number): number {
  const jx = hi(x), ix = jx & 0x7fffffff;
  if (ix >= 0x7ff00000) return jx >= 0 ? 1 / x + 1 : 1 / x - 1;
  let z: number;
  if (ix < 0x40360000) { // |x| < 22
    if (ix < 0x3c800000) return x * (1 + x); // |x| < 2^-55
    if (ix >= 0x3ff00000) { // |x| >= 1
      const t = Math.expm1(2 * Math.abs(x));
      z = 1 - 2 / (t + 2);
    } else {
      const t = Math.expm1(-2 * Math.abs(x));
      z = -t / (t + 2);
    }
  } else {
    z = 1; // 1 - tiny
  }
  return jx >= 0 ? z : -z;
}

/** FdLibm.Hypot (StrictMath.hypot, which Math.hypot calls): sqrt(x² + y²) without overflow, to within an ulp. */
export function hypot(x: number, y: number): number {
  let a = Math.abs(x), b = Math.abs(y);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return a === Infinity || b === Infinity ? Infinity : a + b;
  if (b > a) [a, b] = [b, a];
  let ha = hi(a), hb = hi(b);
  if (ha - hb > 0x3c00000) return a + b; // a / b > 2^60
  let k = 0;
  if (a > HYPOT_BIG) { // a > ~2^500
    ha -= 0x25800000; hb -= 0x25800000;
    a *= 2 ** -600; b *= 2 ** -600;
    k += 600;
  }
  let t1: number, t2: number;
  if (b < 2 ** -500) {
    if (b < 2 ** -1022) { // b is subnormal or 0
      if (b === 0) return a;
      t1 = 2 ** 1022;
      b *= t1; a *= t1;
      k -= 1022;
    } else { // scale a and b by 2^600
      ha += 0x25800000; hb += 0x25800000;
      a *= 2 ** 600; b *= 2 ** 600;
      k -= 600;
    }
  }
  let w = a - b;
  if (w > b) {
    t1 = withHi(ha);
    t2 = a - t1;
    w = Math.sqrt(t1 * t1 - (b * (-b) - t2 * (a + t1)));
  } else {
    a = a + a;
    const y1 = withHi(hb);
    const y2 = b - y1;
    t1 = withHi(ha + 0x00100000);
    t2 = a - t1;
    w = Math.sqrt(t1 * y1 - (w * (-w) - (t1 * y2 + t2 * b)));
  }
  return k !== 0 ? 2 ** k * w : w;
}

/** fdlibm's e_remainder (Math.IEEEremainder): x - n·y for the integer n nearest x / y, ties to even. */
export function ieeeRemainder(x: number, p: number): number {
  if (Number.isNaN(x) || Number.isNaN(p) || !Number.isFinite(x) || p === 0) return NaN;
  if (!Number.isFinite(p)) return x;
  const negative = Object.is(x, -0) || x < 0;
  if (Math.abs(p) <= Number.MAX_VALUE / 2) x %= p + p; // now |x| < 2|p|
  if (Math.abs(x) === Math.abs(p)) return negative ? -0 : 0;
  x = Math.abs(x);
  p = Math.abs(p);
  if (p < 2 ** -1021) {
    if (x + x > p) {
      x -= p;
      if (x + x >= p) x -= p;
    }
  } else {
    const half = 0.5 * p;
    if (x > half) {
      x -= p;
      if (x >= half) x -= p;
    }
  }
  return negative ? -x : x;
}

/** Math.getExponent: the unbiased exponent (MAX + 1 for infinity and NaN, MIN - 1 for zero and subnormals). */
export function getExponent(d: number, float: boolean): number {
  if (float) return ((floatBits(d) >> 23) & 0xff) - 127;
  return Number((doubleBits(d) >> 52n) & 0x7ffn) - 1023;
}

/** Math.ulp: the distance to the next number of the type, away from zero. */
export function ulp(d: number, float: boolean): number {
  const exp = getExponent(d, float);
  const [max, min, width, minValue] = float ? [127, -126, 24, 1.4e-45] : [1023, -1022, 53, Number.MIN_VALUE];
  if (exp === max + 1) return Math.abs(d); // NaN or infinity
  if (exp === min - 1) return float ? Math.fround(minValue) : minValue; // zero or subnormal
  const e = exp - (width - 1);
  return e >= min ? 2 ** e : float ? Math.fround(2 ** e) : 2 ** e;
}

/** Math.nextAfter(start, direction), and so nextUp and nextDown, for a double or a float. */
export function nextAfter(start: number, direction: number, float: boolean): number {
  if (Number.isNaN(start) || Number.isNaN(direction)) return NaN;
  if (start === direction) return float ? Math.fround(direction) : direction;
  const up = direction > start;
  if (start === 0) return up ? (float ? Math.fround(1.4e-45) : Number.MIN_VALUE) : (float ? -Math.fround(1.4e-45) : -Number.MIN_VALUE);
  // Away from zero adds one to the bits; toward zero takes one away.
  const away = up === start > 0;
  if (float) return bitsToFloat(floatBits(start) + (away ? 1 : -1));
  return bitsToDouble(doubleBits(start) + (away ? 1n : -1n));
}

/** Math.copySign: the magnitude with the sign's sign bit. */
export function copySign(magnitude: number, sign: number, float: boolean): number {
  if (float) return bitsToFloat((floatBits(sign) & 0x80000000) | (floatBits(magnitude) & 0x7fffffff));
  const signBit = doubleBits(sign) & (1n << 63n);
  return bitsToDouble(signBit | (doubleBits(magnitude) & ((1n << 63n) - 1n)));
}

/** Math.scalb as the JDK does it: d·2^n rounded once, in steps of 2^±512. */
export function scalb(d: number, n: number, float: boolean): number {
  if (float) {
    const max = 127 + 126 + 24 + 1;
    return Math.fround(d * 2 ** Math.max(Math.min(n, max), -max));
  }
  const max = 1023 + 1022 + 53 + 1;
  const down = n < 0;
  n = down ? Math.max(n, -max) : Math.min(n, max);
  const t = (n >> 8) >>> 23;
  const adjust = ((n + t) & 511) - t;
  d *= 2 ** adjust;
  n -= adjust;
  while (n !== 0) {
    d *= down ? 2 ** -512 : 2 ** 512;
    n -= down ? -512 : 512;
  }
  return d;
}

/** Double.toHexString, and Float.toHexString through it (a float subnormal with float's exponent). */
export function hexString(d: number, float: boolean): string {
  if (!Number.isFinite(d)) return float ? floatToString(d) : doubleToString(d);
  if (float && Math.abs(d) < 2 ** -126 && d !== 0) return hexString(scalb(d, -1022 + 126, false), false).replace(/p-1022$/, 'p-126');
  let out = Object.is(copySign(1, d, false), -1) ? '-0x' : '0x';
  d = Math.abs(d);
  if (d === 0) return `${out}0.0p0`;
  const subnormal = d < 2 ** -1022;
  const significand = (doubleBits(d) & ((1n << 52n) - 1n)) | (1n << 60n);
  const digits = significand.toString(16).slice(3, 16);
  out += subnormal ? '0.' : '1.';
  out += digits === '0000000000000' ? '0' : digits.replace(/0{1,12}$/, '');
  return `${out}p${subnormal ? -1022 : getExponent(d, false)}`;
}

// ── Exact integer arithmetic ──

const INT_MIN = -(2 ** 31), INT_MAX = 2 ** 31 - 1;
const LONG_MIN = -(2n ** 63n), LONG_MAX = 2n ** 63n - 1n;

/** ArithmeticException: "integer overflow" or "long overflow", as the *Exact methods say. */
const overflow = (width: Width) => new StdlibError(`ArithmeticException: ${width === 'int' ? 'integer' : 'long'} overflow`);

/** An exact result in range for its width, or Java's overflow ArithmeticException. */
export function exact(value: bigint, width: Width): number | bigint {
  if (width === 'long') {
    if (value < LONG_MIN || value > LONG_MAX) throw overflow(width);
    return value;
  }
  if (value < BigInt(INT_MIN) || value > BigInt(INT_MAX)) throw overflow(width);
  return Number(value);
}

/** Math.absExact: the minimum value has no absolute value of its type. */
export function absExact(x: bigint, width: Width): number | bigint {
  if (x === (width === 'int' ? BigInt(INT_MIN) : LONG_MIN)) {
    throw new StdlibError(`ArithmeticException: Overflow to represent absolute value of ${width === 'int' ? 'Integer' : 'Long'}.MIN_VALUE`);
  }
  return exact(x < 0n ? -x : x, width);
}

const byZero = () => new StdlibError('ArithmeticException: / by zero');

/** Math.ceilDiv, ceilMod, floorDiv and floorMod's exact forms: division rounding up, and its remainder. */
export function ceilDivision(x: bigint, y: bigint, mod: boolean): bigint {
  if (y === 0n) throw byZero();
  const q = x / y, r = x % y;
  const adjust = (x < 0n) === (y < 0n) && r !== 0n;
  return mod ? (adjust ? r - y : r) : adjust ? q + 1n : q;
}

/** Math.clamp: the value kept within [min, max]; min > max is an IllegalArgumentException naming them. */
export function clamp(value: number | bigint, min: number | bigint, max: number | bigint, type: 'int' | 'long' | 'float' | 'double'): number | bigint {
  if (type === 'int' || type === 'long') {
    if (min > max) throw new StdlibError(`IllegalArgumentException: ${min} > ${max}`);
    return value < min ? min : value > max ? max : value;
  }
  const [v, lo, hi] = [value, min, max] as number[];
  if (!(lo < hi)) {
    if (Number.isNaN(lo)) throw new StdlibError('IllegalArgumentException: min is NaN');
    if (Number.isNaN(hi)) throw new StdlibError('IllegalArgumentException: max is NaN');
    // Double.compare: -0.0 below 0.0.
    if (lo > hi || (lo === 0 && hi === 0 && !Object.is(lo, -0) && Object.is(hi, -0))) {
      const show = type === 'float' ? floatToString : doubleToString;
      throw new StdlibError(`IllegalArgumentException: ${show(lo)} > ${show(hi)}`);
    }
  }
  return Math.min(hi, Math.max(v, lo));
}

// ── Bits of ints and longs ──

const bitsOf = (x: number | bigint, width: Width) => BigInt.asUintN(width === 'int' ? 32 : 64, BigInt(x));
const signed = (bits: bigint, width: Width): number | bigint => (width === 'int' ? Number(BigInt.asIntN(32, bits)) : BigInt.asIntN(64, bits));

/** Integer's and Long's bit methods: reverse, reverseBytes, highestOneBit, lowestOneBit, numberOf*Zeros, rotateLeft/Right, bitCount. */
export function bitMethod(method: string, x: number | bigint, n: number, width: Width): number | bigint | undefined {
  const size = width === 'int' ? 32 : 64;
  const bits = bitsOf(x, width);
  switch (method) {
    case 'reverse': {
      let r = 0n;
      for (let i = 0; i < size; i++) if ((bits >> BigInt(i)) & 1n) r |= 1n << BigInt(size - 1 - i);
      return signed(r, width);
    }
    case 'reverseBytes': {
      let r = 0n;
      for (let i = 0; i < size / 8; i++) r |= ((bits >> BigInt(8 * i)) & 0xffn) << BigInt(size - 8 - 8 * i);
      return signed(r, width);
    }
    case 'highestOneBit': return bits === 0n ? signed(0n, width) : signed(1n << BigInt(bits.toString(2).length - 1), width);
    case 'lowestOneBit': return signed(bits & -bits, width);
    case 'numberOfLeadingZeros': return bits === 0n ? size : size - bits.toString(2).length;
    case 'numberOfTrailingZeros': {
      if (bits === 0n) return size;
      let k = 0;
      while (((bits >> BigInt(k)) & 1n) === 0n) k++;
      return k;
    }
    case 'rotateLeft': case 'rotateRight': {
      // The distance is masked to the width, as << and >>> mask theirs.
      let d = ((n % size) + size) % size;
      if (method === 'rotateRight') d = (size - d) % size;
      const mask = (1n << BigInt(size)) - 1n;
      return signed(((bits << BigInt(d)) | (bits >> BigInt(size - d))) & mask, width);
    }
    case 'bitCount': return [...bits.toString(2)].filter(c => c === '1').length;
  }
  return undefined;
}

/** Long.toString(i, radix) and Integer's: a radix outside 2 to 36 is 10. */
export function radixString(x: number | bigint, radix: number): string {
  return x.toString(radix < 2 || radix > 36 ? 10 : radix);
}

/** Integer.toUnsignedString / Long.toUnsignedString: the bits read as an unsigned number. */
export function unsignedString(x: number | bigint, radix: number, width: Width): string {
  return radixString(bitsOf(x, width), radix);
}

/** Integer.compareUnsigned, divideUnsigned and remainderUnsigned (and Long's). */
export function unsignedOp(method: string, x: number | bigint, y: number | bigint, width: Width): number | bigint | undefined {
  const a = bitsOf(x, width), b = bitsOf(y, width);
  switch (method) {
    case 'compareUnsigned': return a < b ? -1 : a > b ? 1 : 0;
    case 'divideUnsigned': if (b === 0n) throw byZero(); return signed(a / b, width);
    case 'remainderUnsigned': if (b === 0n) throw byZero(); return signed(a % b, width);
  }
  return undefined;
}

/** NumberFormatException.forInputString's message. */
const forInputString = (s: string, radix: number) => `NumberFormatException: For input string: "${s}"${radix === 10 ? '' : ` under radix ${radix}`}`;

/** Integer.parseUnsignedInt / Long.parseUnsignedLong, with their messages. */
export function parseUnsigned(s: string | null, radix: number, width: Width): number | bigint {
  if (s === null) throw new StdlibError('NumberFormatException: Cannot parse null string');
  if (s.length === 0) throw new StdlibError(forInputString(s, radix));
  if (s[0] === '-') throw new StdlibError(`NumberFormatException: Illegal leading minus sign on unsigned string ${s}.`);
  if (radix < 2) throw new StdlibError(`NumberFormatException: radix ${radix} less than Character.MIN_RADIX`);
  if (radix > 36) throw new StdlibError(`NumberFormatException: radix ${radix} greater than Character.MAX_RADIX`);
  const digits = s[0] === '+' ? s.slice(1) : s;
  let value = 0n;
  for (const c of digits) {
    const d = parseInt(c, 36);
    if (!/[0-9a-z]/i.test(c) || d >= radix) throw new StdlibError(forInputString(s, radix));
    value = value * BigInt(radix) + BigInt(d);
  }
  if (digits.length === 0) throw new StdlibError(forInputString(s, radix));
  if (value >> BigInt(width === 'int' ? 32 : 64)) {
    throw new StdlibError(`NumberFormatException: String value ${s} exceeds range of unsigned ${width}.`);
  }
  return signed(value, width);
}

/** Integer.decode / Long.decode: a sign, then 0x, 0X or # for hex, 0 for octal, else decimal. */
export function decode(s: string, width: Width): number | bigint {
  if (s.length === 0) throw new StdlibError('NumberFormatException: Zero length string');
  let index = 0, radix = 10;
  const negative = s[0] === '-';
  if (s[0] === '-' || s[0] === '+') index++;
  if (s.startsWith('0x', index) || s.startsWith('0X', index)) { index += 2; radix = 16; }
  else if (s.startsWith('#', index)) { index++; radix = 16; }
  else if (s.startsWith('0', index) && s.length > 1 + index) { index++; radix = 8; }
  if (s.startsWith('-', index) || s.startsWith('+', index)) throw new StdlibError('NumberFormatException: Sign character in wrong position');
  // parseInt of the digits with the sign, whose message a bad one gets (the minimum value parses only with its sign).
  return parseIntegerText((negative ? '-' : '') + s.slice(index), radix, width);
}
