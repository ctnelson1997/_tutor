/**
 * stdlib/numbers.ts (#75): the bit-level and exact methods of Math and the
 * wrappers, against JDK 21's results (numbersJdk.ts, bit for bit), and the
 * JDK's compensated sum of doubles (streams.ts).
 */
import { describe, expect, it } from 'vitest';
import {
  absExact,
  bitMethod,
  bitsToDouble,
  ceilDivision,
  clamp,
  copySign,
  decode,
  doubleBits,
  exact,
  floatBits,
  getExponent,
  hexString,
  hypot,
  ieeeRemainder,
  nextAfter,
  parseUnsigned,
  radixString,
  scalb,
  strictAcos,
  strictAsin,
  strictAtan,
  strictAtan2,
  strictCbrt,
  strictCosh,
  strictExp,
  strictExpm1,
  strictLog,
  strictLog1p,
  strictSinh,
  strictTanh,
  ulp,
  unsignedOp,
  unsignedString,
} from '../stdlib/numbers';
import { compensatedSum } from '../stdlib/streams';
import { runJava } from '../run';
import { JDK_GAUSSIAN, JDK_NUMBERS, JDK_STRICT } from './numbersJdk';

const double = (hex: string) => bitsToDouble(BigInt.asIntN(64, BigInt(`0x${hex}`)));
const bits = (d: number) => BigInt.asUintN(64, doubleBits(d)).toString(16);
const fbits = (f: number) => (floatBits(f) >>> 0).toString(16);
/** Equal bits, or both NaN (JavaScript doesn't keep a NaN's payload). */
const same = (got: string, want: string, isNaN: (s: string) => boolean) => got === want || (isNaN(got) && isNaN(want));
const doubleNaN = (s: string) => Number.isNaN(double(s));
const floatNaN = (s: string) => /^[0-9a-f]+$/.test(s) && Number.isNaN(new DataView(Uint32Array.of(parseInt(s, 16)).buffer).getFloat32(0, true));

describe('numbers.ts against JDK 21, bit for bit', () => {
  const rows = JDK_NUMBERS.map(r => r.split(' '));

  it(`agrees on all ${JDK_NUMBERS.length} recorded inputs`, () => {
    const mismatches: string[] = [];
    for (const [xs, ys, ns, ...want] of rows) {
      const x = double(xs), y = double(ys), n = Number(ns), fx = Math.fround(x);
      const got: [string, string, (s: string) => boolean][] = [
        ['StrictMath.exp', bits(strictExp(x)), doubleNaN],
        ['sinh', bits(strictSinh(x)), doubleNaN],
        ['cosh', bits(strictCosh(x)), doubleNaN],
        ['tanh', bits(strictTanh(x)), doubleNaN],
        ['cbrt', bits(strictCbrt(x)), doubleNaN],
        ['hypot', bits(hypot(x, y)), doubleNaN],
        ['ulp', bits(ulp(x, false)), doubleNaN],
        ['nextUp', bits(nextAfter(x, Infinity, false)), doubleNaN],
        ['nextDown', bits(nextAfter(x, -Infinity, false)), doubleNaN],
        ['getExponent', String(getExponent(x, false)), () => false],
        ['scalb', bits(scalb(x, n, false)), doubleNaN],
        ['IEEEremainder', bits(ieeeRemainder(x, y)), doubleNaN],
        ['copySign', bits(copySign(x, y, false)), doubleNaN],
        ['Double.toHexString', hexString(x, false), () => false],
        ['float ulp', fbits(ulp(fx, true)), floatNaN],
        ['float nextUp', fbits(nextAfter(fx, Infinity, true)), floatNaN],
        ['float nextAfter', fbits(nextAfter(fx, y, true)), floatNaN],
        ['float getExponent', String(getExponent(fx, true)), () => false],
        ['float scalb', fbits(scalb(fx, n, true)), floatNaN],
        ['Float.toHexString', hexString(fx, true), () => false],
      ];
      got.forEach(([name, g, isNaN], i) => {
        if (!same(g, want[i], isNaN)) mismatches.push(`${name}(${x}, ${y}, ${n}): JDK ${want[i]}, here ${g}`);
      });
    }
    expect(mismatches).toEqual([]);
  });

  it("differs from V8 where the JDK's fdlibm does (the reason for the ports)", () => {
    expect(strictExp(1)).toBe(2.7182818284590455);
    expect(Math.exp(1)).toBe(2.718281828459045);
    expect(strictCosh(1)).toBe(1.543080634815244);
    expect(Math.cosh(1)).toBe(1.5430806348152437);
    expect(strictCbrt(3.9315578589498124)).not.toBe(Math.cbrt(3.9315578589498124));
    expect(hypot(0.1, 0.7)).toBe(0.7071067811865475);
    expect(Math.hypot(0.1, 0.7)).toBe(0.7071067811865476);
  });

  it(`gives StrictMath's log, log1p, expm1, asin, acos, atan and atan2 on all ${JDK_STRICT.length} recorded inputs, without the browser's own`, () => {
    // Chrome 151's Math.log, log1p, expm1, asin, acos and atan differ from fdlibm for 1 to 2% of inputs; the ports never call them.
    const names = ['log', 'log1p', 'expm1', 'asin', 'acos', 'atan', 'atan2', 'exp', 'sinh', 'cosh', 'tanh'] as const;
    const saved = names.map(n => Math[n]);
    for (const n of names) (Math as unknown as Record<string, unknown>)[n] = () => { throw new Error(`Math.${n} called`); };
    const mismatches: string[] = [];
    try {
      for (const [xs, ys, ...want] of JDK_STRICT.map(r => r.split(' '))) {
        const x = double(xs), y = double(ys);
        const got: [string, number][] = [
          ['log', strictLog(x)], ['log1p', strictLog1p(x)], ['expm1', strictExpm1(x)], ['asin', strictAsin(x)],
          ['acos', strictAcos(x)], ['atan', strictAtan(x)], ['atan2', strictAtan2(y, x)],
        ];
        got.forEach(([name, g], i) => {
          if (!same(bits(g), want[i], doubleNaN)) mismatches.push(`${name}(${x}, ${y}): JDK ${want[i]}, here ${bits(g)}`);
        });
        // sinh, cosh and tanh build on the ported expm1, never the browser's.
        for (const f of [strictSinh, strictCosh, strictTanh]) f(x);
      }
    } finally {
      names.forEach((n, i) => ((Math as unknown as Record<string, unknown>)[n] = saved[i]));
    }
    expect(mismatches).toEqual([]);
  });

  it("gives new Random(42)'s nextGaussian()s as the JDK does (Random takes StrictMath.log)", () => {
    const reply = runJava(`import java.util.Random;
public class Main {
  public static void main(String[] args) {
    Random g = new Random(42);
    for (int i = 0; i < ${JDK_GAUSSIAN.length}; i++) System.out.println(Long.toHexString(Double.doubleToRawLongBits(g.nextGaussian())));
  }
}`);
    expect(reply.type === 'result' && reply.snapshots.at(-1)?.stdout).toEqual(JDK_GAUSSIAN);
  });
});

describe("Integer's and Long's bits and unsigned arithmetic (JDK 21's values)", () => {
  it('reverses, counts and rotates bits in the type', () => {
    expect([bitMethod('reverse', 1, 0, 'int'), bitMethod('reverse', 0x0f0f, 0, 'int'), bitMethod('reverseBytes', 0x01020304, 0, 'int')]).toEqual([-2147483648, -252706816, 67305985]);
    expect([bitMethod('highestOneBit', 100, 0, 'int'), bitMethod('lowestOneBit', 100, 0, 'int'), bitMethod('highestOneBit', -1, 0, 'int'), bitMethod('lowestOneBit', 0, 0, 'int')]).toEqual([64, 4, -2147483648, 0]);
    expect([bitMethod('numberOfTrailingZeros', 8, 0, 'int'), bitMethod('numberOfTrailingZeros', 0, 0, 'int'), bitMethod('numberOfLeadingZeros', 1, 0, 'int'), bitMethod('numberOfLeadingZeros', -1, 0, 'int')]).toEqual([3, 32, 31, 0]);
    expect([bitMethod('rotateLeft', 1, 33, 'int'), bitMethod('rotateLeft', -2147483648, 1, 'int'), bitMethod('rotateRight', 1, 1, 'int')]).toEqual([2, 1, -2147483648]);
    expect([bitMethod('numberOfLeadingZeros', 1n, 0, 'long'), bitMethod('reverse', 1n, 0, 'long'), bitMethod('rotateLeft', 1n, 65, 'long'), bitMethod('bitCount', -1n, 0, 'long')]).toEqual([63, -9223372036854775808n, 2n, 64]);
  });

  it('reads and writes unsigned values', () => {
    expect([unsignedString(-1, 10, 'int'), unsignedString(-1, 16, 'int'), unsignedString(-1n, 10, 'long'), unsignedString(-16, 2, 'int')]).toEqual(['4294967295', 'ffffffff', '18446744073709551615', '11111111111111111111111111110000']);
    expect([parseUnsigned('4294967295', 10, 'int'), parseUnsigned('ff', 16, 'int'), parseUnsigned('+12', 10, 'int'), parseUnsigned('18446744073709551615', 10, 'long')]).toEqual([-1, 255, 12, -1n]);
    expect(() => parseUnsigned('-1', 10, 'int')).toThrow('Illegal leading minus sign on unsigned string -1.');
    expect(() => parseUnsigned('4294967296', 10, 'int')).toThrow('String value 4294967296 exceeds range of unsigned int.');
    expect(() => parseUnsigned(null, 10, 'int')).toThrow('Cannot parse null string');
    expect([unsignedOp('compareUnsigned', -1, 1, 'int'), unsignedOp('divideUnsigned', -1, 2, 'int'), unsignedOp('remainderUnsigned', -1, 3, 'int'), unsignedOp('divideUnsigned', -1n, 2n, 'long')]).toEqual([1, 2147483647, 0, 9223372036854775807n]);
  });

  it('decodes hex, octal and signs, with parseInt\'s messages', () => {
    expect([decode('0x1F', 'int'), decode('-#10', 'int'), decode('010', 'int'), decode('+5', 'int'), decode('0', 'int'), decode('-0x80000000', 'int'), decode('#7fffffffffffffff', 'long')])
      .toEqual([31, -16, 8, 5, 0, -2147483648, 9223372036854775807n]);
    expect(() => decode('abc', 'int')).toThrow('For input string: "abc"');
    expect(() => decode('0x', 'int')).toThrow('For input string: "" under radix 16');
    expect(() => decode('--5', 'int')).toThrow('Sign character in wrong position');
    expect(() => decode('', 'int')).toThrow('Zero length string');
  });

  it('falls back to radix 10 outside 2 to 36', () => {
    expect([radixString(255, 37), radixString(255, 1), radixString(-255, 16), radixString(255n, 99), radixString(35, 36)]).toEqual(['255', '255', '-ff', '255', 'z']);
  });
});

describe("Math's exact arithmetic, clamp and ceilDiv (JDK 21's values)", () => {
  it('gives the exact result or the overflow', () => {
    expect([exact(5n, 'int'), exact(-2n, 'long')]).toEqual([5, -2n]);
    expect(() => exact(2n ** 31n, 'int')).toThrow('ArithmeticException: integer overflow');
    expect(() => exact(2n ** 63n, 'long')).toThrow('ArithmeticException: long overflow');
    expect(absExact(-3n, 'int')).toBe(3);
    expect(() => absExact(-(2n ** 31n), 'int')).toThrow('Overflow to represent absolute value of Integer.MIN_VALUE');
    expect(() => absExact(-(2n ** 63n), 'long')).toThrow('Overflow to represent absolute value of Long.MIN_VALUE');
  });

  it('clamps with the messages for a bad range', () => {
    expect([clamp(15n, 0n, 10n, 'int'), clamp(-5n, 0n, 10n, 'int'), clamp(2.5, 0, 1, 'double'), clamp(7n, 1n, 5n, 'long')]).toEqual([10n, 0n, 1, 5n]);
    expect(Object.is(clamp(-0, 0, 1, 'double'), 0)).toBe(true);
    expect(clamp(NaN, 0, 1, 'double')).toBeNaN();
    expect(() => clamp(5n, 3n, 1n, 'int')).toThrow('3 > 1');
    expect(() => clamp(1, NaN, 2, 'double')).toThrow('min is NaN');
    expect(() => clamp(1, 0, -0, 'double')).toThrow('0.0 > -0.0');
  });

  it('divides rounding up', () => {
    expect([ceilDivision(7n, 2n, false), ceilDivision(-7n, 2n, false), ceilDivision(7n, 2n, true), ceilDivision(-7n, 2n, true)]).toEqual([4n, -3n, -1n, -1n]);
    expect(() => ceilDivision(1n, 0n, false)).toThrow('/ by zero');
  });
});

describe('compensatedSum (#75)', () => {
  it('adds doubles as DoubleStream.sum does', () => {
    expect(compensatedSum([0.1, 0.2, 0.3])).toBe(0.6);
    expect(0.1 + 0.2 + 0.3).toBe(0.6000000000000001);
    expect(compensatedSum(Array(10).fill(0.1))).toBe(1);
    expect(compensatedSum([1e16, 1, 1])).toBe(1.0000000000000002e16);
    expect(compensatedSum([1e100, 1, -1e100])).toBe(0);
    expect(compensatedSum([NaN, 1])).toBeNaN();
    expect(compensatedSum([Infinity, 1])).toBe(Infinity);
    expect(compensatedSum([])).toBe(0);
  });
});
