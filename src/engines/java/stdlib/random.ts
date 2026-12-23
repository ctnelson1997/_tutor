/** java.util.Random: Java's 48-bit LCG, so seeded sequences match real java.util.Random. */

import { type JavaValue, type JavaObject, isJavaArray, isJavaObject, javaValueToBoolean, javaValueToString, javaValueToNumber, javaInt, javaDouble, javaLong, javaFloat, javaBool, javaNull } from '../types';
import { type StdlibContext, StdlibError } from './context';
import { nextAfter, strictLog } from './numbers';
import { generatedStream } from './streams';

/** A long argument exactly (#75: a seed above 2^53 lost its low bits as a number). */
function longArg(v: JavaValue): bigint {
  return v.kind === 'primitive' && typeof v.value === 'bigint' ? v.value : BigInt(Math.trunc(javaValueToNumber(v)));
}

/** new Random() or new Random(seed). */
export function newRandom(args: JavaValue[], ctx: StdlibContext): JavaValue {
  const seed = args.length > 0 ? longArg(args[0]) : BigInt(Math.trunc(ctx.random() * 2 ** 48));
  const heapId = ctx.allocObject('Random', new Map<string, JavaValue>([['seed', scrambledSeed(seed)]]));
  return { kind: 'objectRef', heapId, className: 'Random' };
}

const RNG_MULT = 0x5DEECE66Dn;
const RNG_ADD = 0xBn;
const RNG_MASK = (1n << 48n) - 1n;

/**
 * The 48-bit state java.util.Random keeps in its `seed` field: the seed it is
 * given, scrambled (Random.setSeed). It fits a double exactly, so it is kept
 * as a long field of the Random object, and the drawing shows it change.
 */
function scrambledSeed(seed: bigint): JavaValue {
  return javaLong((seed ^ RNG_MULT) & RNG_MASK);
}

function rngNext(rng: JavaObject, bits: number): number {
  const state = rng.fields.get('seed');
  const s = ((state?.kind === 'primitive' && typeof state.value === 'bigint' ? state.value : 0n) * RNG_MULT + RNG_ADD) & RNG_MASK;
  rng.fields.set('seed', javaLong(s));
  // Top `bits` bits, interpreted as a signed 32-bit int.
  const shifted = s >> BigInt(48 - bits);
  return Number(BigInt.asIntN(32, shifted));
}

const numeric = (v: JavaValue) => (v as { value: number | bigint }).value;

/** nextLong(origin, bound), as the Javadoc of Random.longs gives it. */
function boundedLong(rng: JavaObject, from: bigint | undefined, bound: bigint): bigint {
  const origin = from ?? 0n;
  if (origin >= bound) throw new StdlibError(`IllegalArgumentException: bound must be ${from === undefined ? 'positive' : 'greater than origin'}`);
  const next = () => { const hi = BigInt(rngNext(rng, 32)); return BigInt.asIntN(64, (hi << 32n) + BigInt(rngNext(rng, 32))); };
  const n = BigInt.asIntN(64, bound - origin), m = BigInt.asIntN(64, n - 1n);
  let r = next();
  if ((n & m) === 0n) return (r & m) + origin;
  if (n > 0n) {
    for (let u = BigInt.asUintN(64, r) >> 1n; BigInt.asIntN(64, u + m - (r = u % n)) < 0n; u = BigInt.asUintN(64, next()) >> 1n);
    return r + origin;
  }
  while (r < origin || r >= bound) r = next();
  return r;
}

export function randomMethod(ref: JavaValue, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  if (ref.kind !== 'objectRef') return undefined;
  const rng = ctx.heap.get(ref.heapId);
  if (!rng || !isJavaObject(rng)) return undefined;
  switch (method) {
    case 'nextInt': {
      if (args.length === 0) return javaInt(rngNext(rng, 32));
      if (args.length === 2) {
        // RandomGenerator.nextInt(origin, bound) (Java 17+, #71): RandomSupport.boundedNextInt over nextInt().
        const origin = javaValueToNumber(args[0]) | 0, bound = javaValueToNumber(args[1]) | 0;
        if (origin >= bound) throw new StdlibError('IllegalArgumentException: bound must be greater than origin');
        let r = rngNext(rng, 32);
        const n = (bound - origin) | 0, m = (n - 1) | 0;
        if ((n & m) === 0) return javaInt(((r & m) + origin) | 0);
        if (n > 0) {
          for (let u = r >>> 1; ((u + m - (r = u % n)) | 0) < 0; u = rngNext(rng, 32) >>> 1);
          return javaInt((r + origin) | 0);
        }
        while (r < origin || r >= bound) r = rngNext(rng, 32);
        return javaInt(r);
      }
      const bound = javaValueToNumber(args[0]) | 0;
      if (bound <= 0) throw new StdlibError('IllegalArgumentException: bound must be positive');
      if ((bound & -bound) === bound) { // power of two
        return javaInt(Number((BigInt(bound) * BigInt(rngNext(rng, 31))) >> 31n));
      }
      let bits: number, val: number;
      do {
        bits = rngNext(rng, 31);
        val = bits % bound;
      } while (((bits - val + (bound - 1)) | 0) < 0);
      return javaInt(val);
    }
    case 'nextLong': {
      if (args.length > 0) return javaLong(boundedLong(rng, args.length === 2 ? longArg(args[0]) : undefined, longArg(args[args.length - 1])));
      const hi = BigInt(rngNext(rng, 32));
      const lo = BigInt(rngNext(rng, 32));
      // ((long) next(32) << 32) + next(32), in long arithmetic.
      return javaLong(BigInt.asIntN(64, (hi << 32n) + lo));
    }
    case 'nextGaussian': {
      if (args.length === 2) {
        const [mean, stddev] = args.map(javaValueToNumber);
        if (stddev < 0) throw new StdlibError('IllegalArgumentException: standard deviation must be non-negative');
        return javaDouble(mean + stddev * javaValueToNumber(randomMethod(ref, 'nextGaussian', [], ctx)!));
      }
      // Random's own (#75): the polar method, two values a time, the second kept for the next call (hidden fields).
      if (rng.fields.get('__haveNextNextGaussian__')?.kind === 'primitive' && javaValueToBoolean(rng.fields.get('__haveNextNextGaussian__')!)) {
        rng.fields.set('__haveNextNextGaussian__', javaBool(false));
        return rng.fields.get('__nextNextGaussian__')!;
      }
      const nextDouble = () => (rngNext(rng, 26) * 2 ** 27 + rngNext(rng, 27)) / 2 ** 53;
      let v1: number, v2: number, s: number;
      do {
        v1 = 2 * nextDouble() - 1;
        v2 = 2 * nextDouble() - 1;
        s = v1 * v1 + v2 * v2;
      } while (s >= 1 || s === 0);
      // StrictMath.log, as Random has it: fdlibm's, not the browser's (#75).
      const multiplier = Math.sqrt(-2 * strictLog(s) / s);
      rng.fields.set('__nextNextGaussian__', javaDouble(v2 * multiplier));
      rng.fields.set('__haveNextNextGaussian__', javaBool(true));
      return javaDouble(v1 * multiplier);
    }
    case 'nextBoolean': return javaBool(rngNext(rng, 1) !== 0);
    case 'nextDouble': {
      if (args.length > 0) {
        const origin = args.length === 2 ? javaValueToNumber(args[0]) : 0, bound = javaValueToNumber(args[args.length - 1]);
        if (args.length === 1 && !(bound > 0 && bound < Infinity)) throw new StdlibError('IllegalArgumentException: bound must be finite and positive');
        if (!(origin < bound && bound - origin < Infinity)) throw new StdlibError('IllegalArgumentException: bound must be greater than origin');
        const r = javaValueToNumber(randomMethod(ref, 'nextDouble', [], ctx)!) * (bound - origin) + origin;
        return javaDouble(r >= bound ? nextAfter(bound, -Infinity, false) : r);
      }
      const hi = rngNext(rng, 26);
      const lo = rngNext(rng, 27);
      return javaDouble((hi * 2 ** 27 + lo) / 2 ** 53);
    }
    case 'nextFloat': return javaFloat(rngNext(rng, 24) / 2 ** 24);
    case 'nextBytes': {
      // Four bytes of each int, the lowest first.
      const bytes = args[0].kind === 'arrayRef' ? ctx.heap.get(args[0].heapId) : undefined;
      if (!bytes || !isJavaArray(bytes)) throw new StdlibError('NullPointerException');
      for (let i = 0; i < bytes.elements.length;) {
        for (let r = rngNext(rng, 32), n = Math.min(bytes.elements.length - i, 4); n > 0; n--, r >>= 8) bytes.elements[i++] = { kind: 'primitive', javaType: 'byte', value: (r << 24) >> 24 };
      }
      return javaNull();
    }
    // Streams of random numbers (#118): each drawn when the stream asks for it.
    case 'ints': case 'longs': case 'doubles': {
      const sized = args.length % 2 === 1, bounds = args.slice(sized ? 1 : 0);
      const size = sized ? javaValueToNumber(args[0]) : undefined;
      if (size !== undefined && size < 0) throw new StdlibError('IllegalArgumentException: size must be non-negative');
      if (bounds.length && !(numeric(bounds[0]) < numeric(bounds[1]))) throw new StdlibError('IllegalArgumentException: bound must be greater than origin');
      const [kind, one] = { ints: ['int', 'nextInt'], longs: ['long', 'nextLong'], doubles: ['double', 'nextDouble'] }[method] as ['int' | 'long' | 'double', string];
      return generatedStream(kind, `random.${method}(${args.map(a => javaValueToString(a, ctx.heap)).join(', ')})`, size, ref, () => randomMethod(ref, one, bounds, ctx)!, ctx);
    }
    case 'setSeed':
      rng.fields.set('seed', scrambledSeed(longArg(args[0])));
      rng.fields.set('__haveNextNextGaussian__', javaBool(false));
      return javaNull();
  }
  return undefined;
}
