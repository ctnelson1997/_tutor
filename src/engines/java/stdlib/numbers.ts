/**
 * Math's and the wrappers' methods that work on a number's bits or need
 * exact integer arithmetic (#75), ported from JDK 21's sources: fdlibm's
 * exp, expm1, log, log1p, sinh, cosh, tanh, cbrt, hypot, asin, acos, atan and
 * atan2 (StrictMath's, so every browser gives the JDK's bits; Math.hypot is
 * StrictMath's), ulp/nextUp/getExponent/scalb, IEEE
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

/** A double with its low 32 bits replaced, as fdlibm's __LO(d, l) makes it. */
function setLo(d: number, l: number): number {
  view.setFloat64(0, d);
  view.setInt32(4, l);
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

/** ln 2 in two parts, FdLibm's ln2_hi and ln2_lo: n·LN2_HI is exact for |n| < 2000. */
const LN2_HI = EXP.ln2Hi[0], LN2_LO = EXP.ln2Lo[0];

/** FdLibm.Expm1's scaled coefficients, Q1 to Q5. */
const EXPM1 = [hexDouble('11111111110f4', -5, true), hexDouble('a01a019fe5585', -10), hexDouble('4ce199eaadbb7', -14, true), hexDouble('0cfca86e65239', -18), hexDouble('afdb76e09c32d', -23, true)];

/**
 * FdLibm.Expm1, StrictMath.expm1 (#75), which Math.expm1 calls and the JDK's
 * sinh, cosh and tanh build on: e^x - 1, exact near 0.
 */
export function strictExpm1(x: number): number {
  let hx = hi(x);
  const negative = hx < 0;
  hx &= 0x7fffffff;
  if (hx >= 0x4043687a) { // |x| >= 56 ln2
    if (hx >= 0x40862e42) { // |x| >= 709.78...
      if (hx >= 0x7ff00000) return Number.isNaN(x) ? x + x : negative ? -1 : x;
      if (x > EXP.overflow) return Infinity;
    }
    if (negative) return -1; // x < -56 ln2: -1 to the last bit
  }
  let k = 0, c = 0;
  if (hx > 0x3fd62e42) { // |x| > 0.5 ln2
    let high: number, low: number;
    if (hx < 0x3ff0a2b2) { // and |x| < 1.5 ln2
      high = negative ? x + LN2_HI : x - LN2_HI;
      low = negative ? -LN2_LO : LN2_LO;
      k = negative ? -1 : 1;
    } else {
      k = Math.trunc(EXP.invLn2 * x + (negative ? -0.5 : 0.5));
      high = x - k * LN2_HI; // exact here
      low = k * LN2_LO;
    }
    x = high - low;
    c = (high - x) - low;
  } else if (hx < 0x3c900000) { // |x| < 2^-54
    return x;
  }
  // x is now in [-0.5 ln2, 0.5 ln2]
  const [q1, q2, q3, q4, q5] = EXPM1;
  const hfx = 0.5 * x;
  const hxs = x * hfx;
  const r1 = 1 + hxs * (q1 + hxs * (q2 + hxs * (q3 + hxs * (q4 + hxs * q5))));
  let t = 3 - r1 * hfx;
  let e = hxs * ((r1 - t) / (6 - x * t));
  if (k === 0) return x - (x * e - hxs); // c is 0
  e = x * (e - c) - c;
  e -= hxs;
  if (k === -1) return 0.5 * (x - e) - 0.5;
  if (k === 1) return x < -0.25 ? -2 * (e - (x + 0.5)) : 1 + 2 * (x - e);
  let y: number;
  if (k <= -2 || k > 56) { // exp(x) - 1 is enough
    y = 1 - (e - x);
    return setHi(y, (hi(y) + (k << 20)) | 0) - 1; // add k to y's exponent
  }
  if (k < 20) {
    t = withHi(0x3ff00000 - (0x200000 >> k)); // 1 - 2^-k
    y = t - (e - x);
  } else {
    t = withHi((0x3ff - k) << 20); // 2^-k
    y = x - (e + t);
    y += 1;
  }
  return setHi(y, (hi(y) + (k << 20)) | 0); // add k to y's exponent
}

/** FdLibm.Log's Lg1 to Lg7, which are also FdLibm.Log1p's Lp1 to Lp7. */
const LOG = [hexDouble('5555555555593', -1), hexDouble('999999997fa04', -2), hexDouble('2492494229359', -2), hexDouble('c71c51d8e78af', -3), hexDouble('7466496cb03de', -3), hexDouble('39a09d078c69f', -3), hexDouble('2f112df3e5244', -3)];

/**
 * FdLibm.Log, StrictMath.log (#75). Java's Math.log may be HotSpot's
 * intrinsic; StrictMath.log, and so this, is fdlibm's on every platform.
 */
export function strictLog(x: number): number {
  let hx = hi(x);
  let k = 0;
  if (hx < 0x00100000) { // x < 2^-1022
    if (((hx & 0x7fffffff) | lo(x)) === 0) return -Infinity; // log(±0)
    if (hx < 0) return NaN; // log of a negative number
    k -= 54;
    x *= 2 ** 54; // a subnormal x scaled up
    hx = hi(x);
  }
  if (hx >= 0x7ff00000) return x + x;
  k += (hx >> 20) - 1023;
  hx &= 0x000fffff;
  let i = (hx + 0x95f64) & 0x100000;
  x = setHi(x, hx | (i ^ 0x3ff00000)); // x or x/2 normalized
  k += i >> 20;
  const f = x - 1;
  if ((0x000fffff & (2 + hx)) < 3) { // |f| < 2^-20
    if (f === 0) return k === 0 ? 0 : k * LN2_HI + k * LN2_LO;
    const r = f * f * (0.5 - (1 / 3) * f); // fdlibm's 0.33333333333333333, 1/3 rounded
    return k === 0 ? f - r : k * LN2_HI - ((r - k * LN2_LO) - f);
  }
  const [lg1, lg2, lg3, lg4, lg5, lg6, lg7] = LOG;
  const s = f / (2 + f);
  const z = s * s;
  i = hx - 0x6147a;
  const w = z * z;
  const j = 0x6b851 - hx;
  const t1 = w * (lg2 + w * (lg4 + w * lg6));
  const t2 = z * (lg1 + w * (lg3 + w * (lg5 + w * lg7)));
  i |= j;
  const r = t2 + t1;
  if (i > 0) {
    const hfsq = 0.5 * f * f;
    return k === 0 ? f - (hfsq - s * (hfsq + r)) : k * LN2_HI - ((hfsq - (s * (hfsq + r) + k * LN2_LO)) - f);
  }
  return k === 0 ? f - s * (f - r) : k * LN2_HI - ((s * (f - r) - k * LN2_LO) - f);
}

/** FdLibm.Log1p, StrictMath.log1p (#75), which Math.log1p calls: ln(1 + x), exact near 0. */
export function strictLog1p(x: number): number {
  const hx = hi(x), ax = hx & 0x7fffffff;
  let k = 1, f = 0, c = 0, hu = 0;
  if (hx < 0x3fda827a) { // x < 0.41422
    if (ax >= 0x3ff00000) return x === -1 ? -Infinity : NaN; // x <= -1
    if (ax < 0x3e200000) return ax < 0x3c900000 ? x : x - x * x * 0.5; // |x| < 2^-29, then 2^-54
    if (hx > 0 || hx <= (0xbfd2bec3 | 0)) { // -0.2929 < x < 0.41422
      k = 0;
      f = x;
      hu = 1;
    }
  }
  if (hx >= 0x7ff00000) return x + x;
  if (k !== 0) {
    let u: number;
    if (hx < 0x43400000) {
      u = 1 + x;
      hu = hi(u);
      k = (hu >> 20) - 1023;
      c = k > 0 ? 1 - (u - x) : x - (u - 1); // the correction term
      c /= u;
    } else {
      u = x;
      hu = hi(u);
      k = (hu >> 20) - 1023;
      c = 0;
    }
    hu &= 0x000fffff;
    if (hu < 0x6a09e) {
      u = setHi(u, hu | 0x3ff00000); // u normalized
    } else {
      k += 1;
      u = setHi(u, hu | 0x3fe00000); // u/2 normalized
      hu = (0x00100000 - hu) >> 2;
    }
    f = u - 1;
  }
  const hfsq = 0.5 * f * f;
  if (hu === 0) { // |f| < 2^-20
    if (f === 0) {
      if (k === 0) return 0;
      c += k * LN2_LO;
      return k * LN2_HI + c;
    }
    const r = hfsq * (1 - (2 / 3) * f); // fdlibm's 0.66666666666666666, 2/3 rounded
    return k === 0 ? f - r : k * LN2_HI - ((r - (k * LN2_LO + c)) - f);
  }
  const [lp1, lp2, lp3, lp4, lp5, lp6, lp7] = LOG;
  const s = f / (2 + f);
  const z = s * s;
  const r = z * (lp1 + z * (lp2 + z * (lp3 + z * (lp4 + z * (lp5 + z * (lp6 + z * lp7))))));
  return k === 0 ? f - (hfsq - s * (hfsq + r)) : k * LN2_HI - ((hfsq - (s * (hfsq + r) + (k * LN2_LO + c))) - f);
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
    const t = strictExpm1(Math.abs(x));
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
    const t = strictExpm1(Math.abs(x));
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
      const t = strictExpm1(2 * Math.abs(x));
      z = 1 - 2 / (t + 2);
    } else {
      const t = strictExpm1(-2 * Math.abs(x));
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

/** π/2 and π/4 in two parts, FdLibm's pio2_hi and pio2_lo, pio4_hi and atan(1.0)lo. */
const PIO2_HI = hexDouble('921fb54442d18', 0), PIO2_LO = hexDouble('1a62633145c07', -54);
const PIO4_HI = hexDouble('921fb54442d18', -1), PIO4_LO = hexDouble('1a62633145c07', -55);

/** FdLibm.Asin's (and Acos's) pS0 to pS5 and qS1 to qS4. */
const ASIN = {
  p: [hexDouble('5555555555555', -3), hexDouble('4d61203eb6f7d', -2, true), hexDouble('9c1550e884455', -3), hexDouble('48228b5688f3b', -5, true), hexDouble('9efe07501b288', -11), hexDouble('23de10dfdf709', -15)],
  q: [hexDouble('33a271c8a2d4b', 1, true), hexDouble('02ae59c598ac8', 1), hexDouble('6066c1b8d0159', -1, true), hexDouble('3b8c5b12e9282', -4)],
};

/** R(t) = p/q, the rational approximation of (asin(x) - x) / x³ in t = x², as FdLibm.Asin and Acos compute it. */
function asinRatio(t: number): number {
  const [p0, p1, p2, p3, p4, p5] = ASIN.p, [q1, q2, q3, q4] = ASIN.q;
  const p = t * (p0 + t * (p1 + t * (p2 + t * (p3 + t * (p4 + t * p5)))));
  const q = 1 + t * (q1 + t * (q2 + t * (q3 + t * q4)));
  return p / q;
}

/** FdLibm.Asin (StrictMath.asin, which Math.asin calls, #75). */
export function strictAsin(x: number): number {
  const hx = hi(x), ix = hx & 0x7fffffff;
  if (ix >= 0x3ff00000) { // |x| >= 1
    if (((ix - 0x3ff00000) | lo(x)) === 0) return x * PIO2_HI + x * PIO2_LO; // asin(±1) = ±π/2
    return NaN; // |x| > 1
  }
  if (ix < 0x3fe00000) { // |x| < 0.5
    if (ix < 0x3e400000) return x; // |x| < 2^-27
    return x + x * asinRatio(x * x);
  }
  // 0.5 <= |x| < 1
  const t = (1 - Math.abs(x)) * 0.5;
  const s = Math.sqrt(t);
  let y: number;
  if (ix >= 0x3fef3333) { // |x| > 0.975
    y = PIO2_HI - (2 * (s + s * asinRatio(t)) - PIO2_LO);
  } else {
    const w = setLo(s, 0);
    const c = (t - w * w) / (s + w);
    const p = 2 * s * asinRatio(t) - (PIO2_LO - 2 * c);
    const q = PIO4_HI - 2 * w;
    y = PIO4_HI - (p - q);
  }
  return hx > 0 ? y : -y;
}

/** FdLibm.Acos (StrictMath.acos, which Math.acos calls, #75). */
export function strictAcos(x: number): number {
  const hx = hi(x), ix = hx & 0x7fffffff;
  if (ix >= 0x3ff00000) { // |x| >= 1
    if (((ix - 0x3ff00000) | lo(x)) === 0) return hx > 0 ? 0 : Math.PI + 2 * PIO2_LO; // acos(1) = 0, acos(-1) = π
    return NaN; // |x| > 1
  }
  if (ix < 0x3fe00000) { // |x| < 0.5
    if (ix <= 0x3c600000) return PIO2_HI + PIO2_LO; // |x| < 2^-57
    return PIO2_HI - (x - (PIO2_LO - x * asinRatio(x * x)));
  }
  if (hx < 0) { // x < -0.5
    const z = (1 + x) * 0.5;
    const s = Math.sqrt(z);
    const w = asinRatio(z) * s - PIO2_LO;
    return Math.PI - 2 * (s + w);
  }
  // x > 0.5
  const z = (1 - x) * 0.5;
  const s = Math.sqrt(z);
  const df = setLo(s, 0);
  const c = (z - df * df) / (s + df);
  const w = asinRatio(z) * s + c;
  return 2 * (df + w);
}

const ATAN = {
  hi: [hexDouble('dac670561bb4f', -2), PIO4_HI, hexDouble('f730bd281f69b', -1), PIO2_HI], // atan(0.5), atan(1), atan(1.5), atan(∞)
  lo: [hexDouble('a2b7f222f65e2', -56), PIO4_LO, hexDouble('007887af0cbbd', -56), PIO2_LO],
  t: [
    hexDouble('555555555550d', -2), hexDouble('999999998ebc4', -3, true), hexDouble('24924920083ff', -3), hexDouble('c71c6fe231671', -4, true),
    hexDouble('745cdc54c206e', -4), hexDouble('3b0f2af749a6d', -4, true), hexDouble('10d66a0d03d51', -4), hexDouble('dde2d52defd9a', -5, true),
    hexDouble('97b4b24760deb', -5), hexDouble('2b4442c6a6c2f', -5, true), hexDouble('0ad3ae322da11', -6),
  ],
};

/** FdLibm.Atan (StrictMath.atan, which Math.atan calls, #75). */
export function strictAtan(x: number): number {
  const hx = hi(x), ix = hx & 0x7fffffff;
  let id: number;
  if (ix >= 0x44100000) { // |x| >= 2^66
    if (Number.isNaN(x)) return x + x;
    return hx > 0 ? ATAN.hi[3] + ATAN.lo[3] : -ATAN.hi[3] - ATAN.lo[3];
  }
  if (ix < 0x3fdc0000) { // |x| < 0.4375
    if (ix < 0x3e200000) return x; // |x| < 2^-29
    id = -1;
  } else {
    x = Math.abs(x);
    if (ix < 0x3ff30000) { // |x| < 1.1875
      if (ix < 0x3fe60000) { // 7/16 <= |x| < 11/16
        id = 0;
        x = (2 * x - 1) / (2 + x);
      } else { // 11/16 <= |x| < 19/16
        id = 1;
        x = (x - 1) / (x + 1);
      }
    } else if (ix < 0x40038000) { // |x| < 2.4375
      id = 2;
      x = (x - 1.5) / (1 + 1.5 * x);
    } else { // 2.4375 <= |x| < 2^66
      id = 3;
      x = -1 / x;
    }
  }
  // The sum of t[i]·z^(i+1), its odd and even terms apart.
  const a = ATAN.t;
  const z = x * x;
  const w = z * z;
  const s1 = z * (a[0] + w * (a[2] + w * (a[4] + w * (a[6] + w * (a[8] + w * a[10])))));
  const s2 = w * (a[1] + w * (a[3] + w * (a[5] + w * (a[7] + w * a[9]))));
  if (id < 0) return x - x * (s1 + s2);
  const y = ATAN.hi[id] - ((x * (s1 + s2) - ATAN.lo[id]) - x);
  return hx < 0 ? -y : y;
}

/** FdLibm.Atan2's tiny and pi_lo (π - Math.PI). */
const TINY = 1e-300, PI_LO = hexDouble('1a62633145c07', -53);

/** FdLibm.Atan2 (StrictMath.atan2, #75): the angle of the point (x, y), in (-π, π]. */
export function strictAtan2(y: number, x: number): number {
  if (Number.isNaN(x) || Number.isNaN(y)) return x + y;
  const hx = hi(x), ix = hx & 0x7fffffff, lx = lo(x);
  const hy = hi(y), iy = hy & 0x7fffffff, ly = lo(y);
  if (((hx - 0x3ff00000) | lx) === 0) return strictAtan(y); // x = 1
  const m = ((hy >> 31) & 1) | ((hx >> 30) & 2); // 2·sign(x) + sign(y)
  if ((iy | ly) === 0) { // y = 0
    switch (m) {
      case 0: case 1: return y; // atan(±0, +anything) = ±0
      case 2: return Math.PI + TINY; // atan(+0, -anything) = π
      default: return -Math.PI - TINY; // atan(-0, -anything) = -π
    }
  }
  if ((ix | lx) === 0) return hy < 0 ? -PIO2_HI - TINY : PIO2_HI + TINY; // x = 0
  if (ix === 0x7ff00000) { // x = ±∞
    if (iy === 0x7ff00000) {
      switch (m) {
        case 0: return PIO4_HI + TINY; // atan(+∞, +∞)
        case 1: return -PIO4_HI - TINY; // atan(-∞, +∞)
        case 2: return 3 * PIO4_HI + TINY; // atan(+∞, -∞)
        default: return -3 * PIO4_HI - TINY; // atan(-∞, -∞)
      }
    }
    switch (m) {
      case 0: return 0; // atan(+finite, +∞)
      case 1: return -0; // atan(-finite, +∞)
      case 2: return Math.PI + TINY; // atan(+finite, -∞)
      default: return -Math.PI - TINY; // atan(-finite, -∞)
    }
  }
  if (iy === 0x7ff00000) return hy < 0 ? -PIO2_HI - TINY : PIO2_HI + TINY; // y = ±∞
  const k = (iy - ix) >> 20;
  let z: number;
  if (k > 60) z = PIO2_HI + 0.5 * PI_LO; // |y / x| > 2^60
  else if (hx < 0 && k < -60) z = 0; // |y| / x < -2^60
  else z = strictAtan(Math.abs(y / x));
  switch (m) {
    case 0: return z; // atan(+, +)
    case 1: return -z; // atan(-, +)
    case 2: return Math.PI - (z - PI_LO); // atan(+, -)
    default: return (z - PI_LO) - Math.PI; // atan(-, -)
  }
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
