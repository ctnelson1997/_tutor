/**
 * Decimal arithmetic (#118): numbers as an unscaled integer and a scale,
 * rounded in java.math.RoundingMode's ways. What BigDecimal, DecimalFormat
 * and String.format compute with.
 */

import { StdlibError } from './context';

/** `unscaled` × 10^-`scale`. */
export interface Decimal {
  unscaled: bigint;
  scale: number;
}

export const ROUNDING_MODES = ['UP', 'DOWN', 'CEILING', 'FLOOR', 'HALF_UP', 'HALF_DOWN', 'HALF_EVEN', 'UNNECESSARY'] as const;
export type RoundingMode = typeof ROUNDING_MODES[number];

/** How many digits a result keeps (0: all) and how it is rounded, as java.math.MathContext. */
export interface Context {
  precision: number;
  mode: RoundingMode;
}

const arithmetic = (message: string) => new StdlibError(`ArithmeticException: ${message}`);

export const abs = (n: bigint) => (n < 0n ? -n : n);
export const power10 = (n: number) => 10n ** BigInt(n);
/** How many decimal digits a number has; one for zero. */
export const digitCount = (n: bigint) => abs(n).toString().length;
export const precisionOf = (d: Decimal) => digitCount(d.unscaled);

/** n / d as an integer, rounded. */
export function divideRounded(n: bigint, d: bigint, mode: RoundingMode): bigint {
  const q = n / d, rest = n % d;
  if (rest === 0n) return q;
  const negative = (n < 0n) !== (d < 0n);
  const twice = abs(rest) * 2n, whole = abs(d);
  const half = twice === whole ? 0 : twice > whole ? 1 : -1;
  let away: boolean;
  switch (mode) {
    case 'UP': away = true; break;
    case 'DOWN': away = false; break;
    case 'CEILING': away = !negative; break;
    case 'FLOOR': away = negative; break;
    case 'HALF_UP': away = half >= 0; break;
    case 'HALF_DOWN': away = half > 0; break;
    case 'HALF_EVEN': away = half > 0 || (half === 0 && q % 2n !== 0n); break;
    case 'UNNECESSARY': throw arithmetic('Rounding necessary');
  }
  return away ? q + (negative ? -1n : 1n) : q;
}

/** The number with another scale, rounded where that drops digits. */
export function withScale(d: Decimal, scale: number, mode: RoundingMode = 'UNNECESSARY'): Decimal {
  if (scale === d.scale) return d;
  return { unscaled: scale > d.scale ? d.unscaled * power10(scale - d.scale) : divideRounded(d.unscaled, power10(d.scale - scale), mode), scale };
}

/** Rounded to the context's number of digits, if it has more. */
export function round(d: Decimal, { precision, mode }: Context): Decimal {
  let out = d;
  // 9.99 to two digits is 10, which has three and is cut to 1.0E+1.
  while (precision > 0 && precisionOf(out) > precision) out = withScale(out, out.scale - (precisionOf(out) - precision), mode);
  return out;
}

/** Without trailing zeros, but none that would bring the scale below `preferred`. */
export function stripZeros(d: Decimal, preferred = -Infinity): Decimal {
  let { unscaled, scale } = d;
  if (unscaled === 0n) return { unscaled, scale: Math.max(Math.min(scale, 0), preferred) };
  while (scale > preferred && unscaled % 10n === 0n) {
    unscaled /= 10n;
    scale--;
  }
  return { unscaled, scale };
}

/** Both unscaled, at the larger of the two scales. */
function aligned(a: Decimal, b: Decimal): [bigint, bigint, number] {
  const scale = Math.max(a.scale, b.scale);
  return [withScale(a, scale).unscaled, withScale(b, scale).unscaled, scale];
}

export function compare(a: Decimal, b: Decimal): number {
  const [x, y] = aligned(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function add(a: Decimal, b: Decimal): Decimal {
  const [x, y, scale] = aligned(a, b);
  return { unscaled: x + y, scale };
}

export const negate = (d: Decimal): Decimal => ({ unscaled: -d.unscaled, scale: d.scale });
export const multiply = (a: Decimal, b: Decimal): Decimal => ({ unscaled: a.unscaled * b.unscaled, scale: a.scale + b.scale });

/** add(b, mc): where one is zero, the other rounded, with the scale the sum would have as far as the precision allows. */
export function addRounded(a: Decimal, b: Decimal, mc: Context): Decimal {
  if (mc.precision === 0) return add(a, b);
  const preferred = Math.max(a.scale, b.scale);
  if (a.unscaled === 0n || b.unscaled === 0n) {
    if (a.unscaled === 0n && b.unscaled === 0n) return { unscaled: 0n, scale: preferred };
    const result = round(a.unscaled === 0n ? b : a, mc);
    if (result.scale === preferred) return result;
    if (result.scale > preferred) return stripZeros(result, preferred);
    return withScale(result, Math.min(preferred, result.scale + mc.precision - precisionOf(result)));
  }
  return round(add(a, b), mc);
}

function requireDivisor(a: Decimal, b: Decimal): void {
  if (b.unscaled === 0n) throw arithmetic(a.unscaled === 0n ? 'Division undefined' : 'Division by zero');
}

/** divide(b, scale, mode). */
export function divideToScale(a: Decimal, b: Decimal, scale: number, mode: RoundingMode): Decimal {
  if (b.unscaled === 0n) throw arithmetic(a.unscaled === 0n ? 'Division undefined' : 'Division by zero');
  const shift = scale + b.scale - a.scale;
  return { unscaled: shift >= 0 ? divideRounded(a.unscaled * power10(shift), b.unscaled, mode) : divideRounded(a.unscaled, b.unscaled * power10(-shift), mode), scale };
}

/** divide(b): the exact quotient, with the scale a.scale - b.scale where that is enough. */
export function divideExactly(a: Decimal, b: Decimal): Decimal {
  requireDivisor(a, b);
  const preferred = a.scale - b.scale;
  if (a.unscaled === 0n) return { unscaled: 0n, scale: preferred };
  // In lowest terms, only a denominator of 2s and 5s has an end.
  const common = gcd(a.unscaled, b.unscaled);
  let d = abs(b.unscaled) / common, extra = 0;
  for (const p of [2n, 5n]) {
    let n = 0;
    while (d % p === 0n) { d /= p; n++; }
    extra = Math.max(extra, n);
  }
  if (d !== 1n) throw arithmetic('Non-terminating decimal expansion; no exact representable decimal result.');
  return { unscaled: a.unscaled * power10(extra) / b.unscaled, scale: preferred + extra };
}

/** divide(b, mc): rounded to the context's digits; an exact quotient without the zeros past the preferred scale. */
export function divideRoundedTo(a: Decimal, b: Decimal, mc: Context): Decimal {
  if (mc.precision === 0) return divideExactly(a, b);
  requireDivisor(a, b);
  const preferred = a.scale - b.scale;
  if (a.unscaled === 0n) return { unscaled: 0n, scale: preferred };
  // A scale at which the quotient has at least as many digits as wanted; then exactly as many.
  const enough = mc.precision + 3 + Math.max(0, digitCount(b.unscaled) - digitCount(a.unscaled));
  const n = a.unscaled * power10(enough);
  let drop = digitCount(n / b.unscaled) - mc.precision;
  let q = divideRounded(n, b.unscaled * power10(drop), mc.mode);
  if (digitCount(q) > mc.precision) { drop++; q /= 10n; }
  const result = { unscaled: q, scale: preferred + enough - drop };
  return q * b.unscaled * power10(drop) === n ? stripZeros(result, preferred) : result;
}

/** divideToIntegralValue(b): the quotient's integer part, with the scale a.scale - b.scale where its zeros allow. */
export function divideToInteger(a: Decimal, b: Decimal): Decimal {
  requireDivisor(a, b);
  const preferred = a.scale - b.scale;
  const [x, y] = aligned(a, b);
  const q = x / y;
  if (q === 0n) return { unscaled: 0n, scale: preferred };
  return preferred >= 0 ? withScale({ unscaled: q, scale: 0 }, preferred) : stripZeros({ unscaled: q, scale: 0 }, preferred);
}

export const remainder = (a: Decimal, b: Decimal): Decimal => add(a, negate(multiply(divideToInteger(a, b), b)));

/** pow(n, mc): ANSI X3.274's way, squaring and multiplying from the exponent's highest bit with a few digits more. */
export function powerRounded(d: Decimal, n: number, mc: Context): Decimal {
  if (mc.precision === 0) return power(d, n);
  const digits = String(Math.abs(n)).length;
  if (n < -999999999 || n > 999999999 || digits > mc.precision) throw arithmetic('Invalid operation');
  if (n === 0) return { unscaled: 1n, scale: 0 };
  const work: Context = { precision: mc.precision + digits + 1, mode: mc.mode };
  let result: Decimal = { unscaled: 1n, scale: 0 };
  for (const [i, bit] of [...Math.abs(n).toString(2)].entries()) {
    if (i > 0) result = round(multiply(result, result), work);
    if (bit === '1') result = round(multiply(result, d), work);
  }
  if (n < 0) result = divideRoundedTo({ unscaled: 1n, scale: 0 }, result, work);
  return round(result, mc);
}

export function power(d: Decimal, n: number): Decimal {
  if (n < 0 || n > 999999999) throw arithmetic('Invalid operation');
  return { unscaled: d.unscaled ** BigInt(n), scale: d.scale * n };
}

export function gcd(a: bigint, b: bigint): bigint {
  a = abs(a);
  b = abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
}

/** The integer square root, rounded down (Newton's method). */
export function integerRoot(n: bigint): bigint {
  if (n < 2n) return n;
  let x = 1n << BigInt((n.toString(2).length + 1) >> 1);
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

/** sqrt(mc): rounded to the context's digits; an exact root with the scale d.scale / 2 where its zeros allow. */
export function squareRoot(d: Decimal, mc: Context): Decimal {
  if (d.unscaled < 0n) throw arithmetic('Attempted square root of negative BigDecimal');
  const preferred = Math.trunc(d.scale / 2);
  if (d.unscaled === 0n) return { unscaled: 0n, scale: preferred };
  const stripped = stripZeros(d);
  const exact = stripped.scale % 2 === 0 ? integerRoot(stripped.unscaled) : integerRoot(stripped.unscaled * 10n);
  const exactScale = Math.ceil(stripped.scale / 2);
  const isExact = exact * exact === (stripped.scale % 2 === 0 ? stripped.unscaled : stripped.unscaled * 10n);
  const fitted = (root: Decimal) => (root.scale < preferred ? withScale(root, mc.precision ? Math.min(preferred, root.scale + mc.precision - precisionOf(root)) : preferred) : stripZeros(root, preferred));
  if (isExact && (mc.precision === 0 || digitCount(exact) <= mc.precision)) return fitted({ unscaled: exact, scale: exactScale });
  if (mc.precision === 0 || mc.mode === 'UNNECESSARY') throw arithmetic('Computed square root not exact.');
  // Two digits more than wanted, and a last one that says whether anything is left.
  const scale = mc.precision + 2 + Math.ceil(stripped.scale / 2) + 1;
  const root = integerRoot(stripped.unscaled * power10(2 * scale - stripped.scale));
  return stripZeros(round({ unscaled: root * 10n + 1n, scale: scale + 1 }, mc), preferred);
}

/** BigDecimal.toString(): plain where the exponent is small, else in scientific notation (`1.5E+10`), or engineering (`15E+9`). */
export function decimalText({ unscaled, scale }: Decimal, engineering = false): string {
  const digits = abs(unscaled).toString(), sign = unscaled < 0n ? '-' : '';
  const adjusted = digits.length - 1 - scale;
  if (scale === 0) return sign + digits;
  if (scale > 0 && adjusted >= -6) return sign + placed(digits, scale);
  let shown: string, exponent = adjusted;
  if (!engineering) {
    shown = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
  } else {
    let whole = ((adjusted % 3) + 3) % 3;
    exponent -= whole;
    whole++;
    if (unscaled === 0n) {
      // Zero: as many decimals as its exponent needs to be a multiple of three.
      shown = whole === 1 ? '0' : whole === 2 ? '0.00' : '0.0';
      if (whole > 1) exponent += 3;
    } else if (whole >= digits.length) {
      shown = digits.padEnd(whole, '0');
    } else {
      shown = `${digits.slice(0, whole)}.${digits.slice(whole)}`;
    }
  }
  return exponent === 0 ? sign + shown : `${sign}${shown}E${exponent > 0 ? '+' : ''}${exponent}`;
}

/** Digits with the point `scale` places from the end: `00.5` padded to `0.005`. */
function placed(digits: string, scale: number): string {
  const padded = digits.padStart(scale + 1, '0');
  return `${padded.slice(0, -scale)}.${padded.slice(-scale)}`;
}

export function plainText({ unscaled, scale }: Decimal): string {
  const digits = abs(unscaled).toString(), sign = unscaled < 0n ? '-' : '';
  if (scale === 0) return sign + digits;
  if (scale < 0) return unscaled === 0n ? '0' : sign + digits + '0'.repeat(-scale);
  return sign + placed(digits, scale);
}

/** A double's exact value: `new BigDecimal(0.1)` is 0.1000000000000000055511151231257827…. */
export function exactDecimal(x: number): Decimal {
  if (!Number.isFinite(x)) throw new StdlibError('NumberFormatException: Infinite or NaN');
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, x);
  const high = bits.getUint32(0), biased = (high >>> 20) & 0x7ff;
  let mantissa = (BigInt(high & 0xfffff) << 32n) | BigInt(bits.getUint32(4));
  if (biased > 0) mantissa |= 1n << 52n;
  if (mantissa === 0n) return { unscaled: 0n, scale: 0 };
  let exponent = (biased || 1) - 1075;
  while (mantissa % 2n === 0n) { mantissa /= 2n; exponent++; }
  if (x < 0) mantissa = -mantissa;
  // m / 2^k is m × 5^k / 10^k.
  return exponent >= 0 ? { unscaled: mantissa << BigInt(exponent), scale: 0 } : { unscaled: mantissa * 5n ** BigInt(-exponent), scale: -exponent };
}
