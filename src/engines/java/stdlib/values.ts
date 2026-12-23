/**
 * Small library classes (#118): StringJoiner, BitSet (#159), and
 * IntSummaryStatistics and its kin (a stream's summaryStatistics(),
 * Collectors.summarizingInt).
 */

import {
  type JavaObject, type JavaPrimitive, type JavaValue, isJavaArray,
  javaBool, javaDouble, javaInt, javaLong, javaNull, javaString, javaValueToBoolean, javaValueToNumber, javaValueToString,
} from '../types';
import { type StdlibContext, StdlibError } from './context';
import { javaFormat } from './format';
import { compensatedSum, streamOf } from './streams';
import { defineClass, makeObject, objectOfClass } from './registry';

// ── StringJoiner ──

const words = (v: JavaValue, ctx: Pick<StdlibContext, 'heap'> & Partial<StdlibContext>) => ctx.stringify?.(v) ?? javaValueToString(v, ctx.heap);
const part = (obj: JavaObject, name: string) => (obj.fields.get(name) as { value: string }).value;

interface Joined { parts: string[]; whenEmpty?: string }

function joined(obj: JavaObject): string {
  const { parts, whenEmpty } = obj.native as Joined;
  return parts.length === 0 && whenEmpty !== undefined ? whenEmpty : part(obj, 'prefix') + parts.join(part(obj, 'delimiter')) + part(obj, 'suffix');
}

defineClass('StringJoiner', {
  package: 'java.util',
  queries: new Set(['toString', 'length']),
  create(args, ctx) {
    const names = ['delimiter', 'prefix', 'suffix'];
    args.forEach((a, i) => { if (a.kind === 'null') throw new StdlibError(`NullPointerException: The ${names[i]} must not be null`); });
    return makeObject('StringJoiner', { parts: [] } satisfies Joined, ctx, names.map((n, i): [string, JavaValue] => [n, javaString(args[i] ? words(args[i], ctx) : '')]));
  },
  call({ ref, obj }, method, args, ctx) {
    const j = obj.native as Joined;
    switch (method) {
      case 'add': j.parts.push(words(args[0], ctx)); return ref;
      case 'setEmptyValue':
        if (args[0].kind === 'null') throw new StdlibError('NullPointerException: The empty value must not be null');
        j.whenEmpty = words(args[0], ctx);
        return ref;
      case 'merge': {
        const other = objectOfClass(args[0], 'StringJoiner', ctx);
        if (!other) throw new StdlibError('NullPointerException');
        const { parts } = other.native as Joined;
        if (parts.length) j.parts.push(parts.join(part(other, 'delimiter')));
        return ref;
      }
      case 'length': return javaInt(joined(obj).length);
    }
    return undefined;
  },
  text: joined,
  draw: obj => [['text', javaString(joined(obj))], ...['delimiter', 'prefix', 'suffix'].map((n): [string, JavaValue] => [n, obj.fields.get(n)!])],
});

// ── BitSet ──

/** Each bit as a byte, in room for whole words of 64: as many as it was made for (`sized`), until it needs more. */
interface Bits { bits: Uint8Array; sized?: boolean }

const bitsOf = (obj: JavaObject) => obj.native as Bits;
const roomForWords = (words: number) => new Uint8Array(words * 64);
const setBits = ({ bits }: Bits) => { const out: number[] = []; for (let i = bits.indexOf(1); i >= 0; i = bits.indexOf(1, i + 1)) out.push(i); return out; };

/** Room for the bits below `end`: as the JDK grows its words, to twice as many or as many as it takes. */
function growTo(b: Bits, end: number): void {
  if (end <= b.bits.length) return;
  const grown = roomForWords(Math.max(b.bits.length / 32, Math.ceil(end / 64)));
  grown.set(b.bits);
  Object.assign(b, { bits: grown, sized: false });
}

function bitIndex(v: JavaValue, name = 'bitIndex'): number {
  const i = javaValueToNumber(v);
  if (i < 0) throw new StdlibError(`IndexOutOfBoundsException: ${name} < 0: ${i}`);
  return i;
}

function bitRange(args: JavaValue[]): [from: number, to: number] {
  const from = bitIndex(args[0], 'fromIndex'), to = bitIndex(args[1], 'toIndex');
  if (from > to) throw new StdlibError(`IndexOutOfBoundsException: fromIndex: ${from} > toIndex: ${to}`);
  return [from, to];
}

/** The words up to the last bit set, as longs. */
function longWords({ bits }: Bits): bigint[] {
  const words = Array.from({ length: Math.ceil((bits.lastIndexOf(1) + 1) / 64) }, () => 0n);
  for (const i of setBits({ bits })) words[i >> 6] |= 1n << BigInt(i & 63);
  return words.map(w => BigInt.asIntN(64, w));
}

const bitSet = (b: Bits, ctx: StdlibContext) => makeObject('BitSet', b, ctx);
const bitText = (obj: JavaObject) => `{${setBits(bitsOf(obj)).join(', ')}}`;

defineClass('BitSet', {
  package: 'java.util',
  supertypes: ['Cloneable', 'Serializable'],
  queries: new Set(['get', 'nextSetBit', 'nextClearBit', 'previousSetBit', 'previousClearBit', 'length', 'size', 'cardinality', 'isEmpty', 'intersects', 'toLongArray', 'toByteArray', 'stream', 'clone', 'toString']),
  create(args, ctx) {
    const n = args.length ? javaValueToNumber(args[0]) : 64;
    if (n < 0) throw new StdlibError(`NegativeArraySizeException: nbits < 0: ${n}`);
    return bitSet({ bits: roomForWords(Math.ceil(n / 64)), sized: args.length > 0 }, ctx);
  },
  statics: {
    valueOf: (args: JavaValue[], ctx: StdlibContext) => {
      const array = args[0].kind === 'arrayRef' ? ctx.heap.get(args[0].heapId) : undefined;
      if (!array || !isJavaArray(array)) throw new StdlibError('NullPointerException');
      // Longs, or bytes: the lowest bits first.
      const width = array.elementType === 'long' ? 64 : 8;
      let last = array.elements.length - 1;
      while (last >= 0 && BigInt((array.elements[last] as JavaPrimitive).value) === 0n) last--;
      const bits = roomForWords(Math.ceil(((last + 1) * width) / 64));
      array.elements.slice(0, last + 1).forEach((e, k) => {
        const unit = BigInt.asUintN(width, BigInt((e as JavaPrimitive).value));
        for (let i = 0; i < width; i++) if ((unit >> BigInt(i)) & 1n) bits[k * width + i] = 1;
      });
      return bitSet({ bits }, ctx);
    },
  },
  call({ obj }, method, args, ctx) {
    const b = bitsOf(obj);
    const other = (): Uint8Array => {
      const o = objectOfClass(args[0], 'BitSet', ctx);
      if (!o) throw new StdlibError('NullPointerException');
      return bitsOf(o).bits;
    };
    const last = b.bits.lastIndexOf(1);
    switch (method) {
      case 'set': case 'clear': case 'flip': {
        if (args.length === 0) { b.bits.fill(0); return javaNull(); }
        const given = args.at(-1) as JavaPrimitive;
        const hasValue = given.javaType === 'boolean';
        const on = method === 'set' && !(hasValue && !javaValueToBoolean(given));
        const [from, to] = args.length - (hasValue ? 1 : 0) === 2 ? bitRange(args) : [bitIndex(args[0]), bitIndex(args[0]) + 1];
        if ((on || method === 'flip') && to > from) growTo(b, to);
        for (let i = from; i < Math.min(to, b.bits.length); i++) b.bits[i] = method === 'flip' ? 1 - b.bits[i] : on ? 1 : 0;
        return javaNull();
      }
      case 'get': {
        if (args.length === 1) return javaBool(b.bits[bitIndex(args[0])] === 1);
        const [from, to] = bitRange(args);
        const part = b.bits.slice(from, Math.min(to, last + 1));
        const bits = roomForWords(Math.ceil(part.length / 64));
        bits.set(part);
        return bitSet({ bits }, ctx);
      }
      case 'nextSetBit': return javaInt(b.bits.indexOf(1, bitIndex(args[0], 'fromIndex')));
      case 'nextClearBit': {
        const from = bitIndex(args[0], 'fromIndex'), found = b.bits.indexOf(0, from);
        return javaInt(found >= 0 ? found : Math.max(from, b.bits.length));
      }
      case 'previousSetBit': case 'previousClearBit': {
        const from = javaValueToNumber(args[0]);
        if (from < -1) throw new StdlibError(`IndexOutOfBoundsException: fromIndex < -1: ${from}`);
        if (from === -1) return javaInt(-1);
        if (method === 'previousClearBit' && from >= b.bits.length) return javaInt(from);
        return javaInt(b.bits.lastIndexOf(method === 'previousSetBit' ? 1 : 0, from));
      }
      case 'length': return javaInt(last + 1);
      case 'size': return javaInt(b.bits.length);
      case 'cardinality': return javaInt(setBits(b).length);
      case 'isEmpty': return javaBool(last < 0);
      case 'intersects': { const o = other(); return javaBool(setBits(b).some(i => o[i] === 1)); }
      case 'and': { const o = other(); for (let i = 0; i < b.bits.length; i++) if (o[i] !== 1) b.bits[i] = 0; return javaNull(); }
      case 'andNot': { const o = other(); for (let i = 0; i < b.bits.length; i++) if (o[i] === 1) b.bits[i] = 0; return javaNull(); }
      case 'or': case 'xor': {
        const o = other().slice();
        growTo(b, Math.ceil((o.lastIndexOf(1) + 1) / 64) * 64);
        for (let i = 0; i < b.bits.length; i++) if (o[i] === 1) b.bits[i] = method === 'or' ? 1 : 1 - b.bits[i];
        return javaNull();
      }
      case 'toLongArray': return { kind: 'arrayRef', heapId: ctx.allocArray('long', longWords(b).map(w => javaLong(w))) };
      case 'toByteArray': {
        const bytes = new Int8Array(Math.ceil((last + 1) / 8));
        for (const i of setBits(b)) bytes[i >> 3] |= 1 << (i & 7);
        return { kind: 'arrayRef', heapId: ctx.allocArray('byte', [...bytes].map(v => ({ kind: 'primitive', javaType: 'byte', value: v }))) };
      }
      case 'stream': return streamOf('int', () => setBits(b).map(i => javaInt(i)), 'stream()', undefined, ctx, { sorted: true });
      case 'clone':
        // Copying one leaves both with the words in use only, unless it was made for a number of bits.
        if (!b.sized) b.bits = b.bits.slice(0, Math.ceil((last + 1) / 64) * 64);
        return bitSet({ ...b, bits: b.bits.slice() }, ctx);
    }
    return undefined;
  },
  text: bitText,
  equals: (a, b) => bitText(a) === bitText(b),
  hash(obj) {
    let h = 1234n;
    longWords(bitsOf(obj)).forEach((w, i) => { h ^= BigInt.asIntN(64, w * BigInt(i + 1)); });
    return Number(BigInt.asIntN(32, (h >> 32n) ^ h));
  },
  draw: obj => [['set bits', javaString(bitText(obj))]],
});

// ── Summary statistics ──

interface Statistics { count: bigint; sum: bigint; values: number[]; min: number | bigint; max: number | bigint }

for (const [name, min, max] of [
  ['Int', 2147483647, -2147483648], ['Long', 2n ** 63n - 1n, -(2n ** 63n)], ['Double', Infinity, -Infinity],
] as [string, number | bigint, number | bigint][]) {
  const cls = `${name}SummaryStatistics`;
  const value = (n: number | bigint): JavaPrimitive => (name === 'Int' ? javaInt(Number(n)) : name === 'Long' ? javaLong(BigInt(n)) : javaDouble(Number(n)));
  const of = (obj: JavaObject) => obj.native as Statistics;
  const sum = (s: Statistics) => (name === 'Double' ? javaDouble(compensatedSum(s.values)) : javaLong(s.sum));
  const average = (s: Statistics) => (s.count === 0n ? 0 : name === 'Double' ? compensatedSum(s.values) / Number(s.count) : Number(s.sum) / Number(s.count));
  const accept = (s: Statistics, v: number | bigint) => {
    s.count++;
    if (name === 'Double') s.values.push(v as number);
    else s.sum = BigInt.asIntN(64, s.sum + BigInt(v));
    const pick = (f: (a: number, b: number) => number, a: number | bigint, b: number | bigint, bigger: boolean) => (name === 'Long' ? ((a > b) === bigger ? a : b) : f(a as number, b as number));
    s.min = pick(Math.min, s.min, v, false);
    s.max = pick(Math.max, s.max, v, true);
  };
  defineClass(cls, {
    package: 'java.util',
    supertypes: [`${name}Consumer`],
    queries: new Set(['getCount', 'getSum', 'getMin', 'getMax', 'getAverage', 'toString']),
    create: (_args, ctx) => makeObject(cls, { count: 0n, sum: 0n, values: [], min, max } satisfies Statistics, ctx),
    call({ obj }, method, args, ctx) {
      const s = of(obj);
      switch (method) {
        case 'accept': accept(s, name === 'Double' ? javaValueToNumber(args[0]) : (args[0] as JavaPrimitive).value as number | bigint); return javaNull();
        case 'combine': {
          const other = objectOfClass(args[0], cls, ctx);
          if (!other) throw new StdlibError('NullPointerException');
          const o = of(other);
          Object.assign(s, {
            count: s.count + o.count, sum: BigInt.asIntN(64, s.sum + o.sum), values: [...s.values, ...o.values],
            min: o.min < s.min ? o.min : s.min, max: o.max > s.max ? o.max : s.max,
          });
          return javaNull();
        }
        case 'getCount': return javaLong(s.count);
        case 'getSum': return sum(s);
        case 'getMin': return value(s.min);
        case 'getMax': return value(s.max);
        case 'getAverage': return javaDouble(average(s));
      }
      return undefined;
    },
    text(obj, ctx) {
      const s = of(obj), f = name === 'Double' ? '%f' : '%d';
      return javaFormat(`${cls}{count=%d, sum=${f}, min=${f}, average=%f, max=${f}}`, [javaLong(s.count), sum(s), value(s.min), javaDouble(average(s)), value(s.max)], ctx.heap);
    },
    draw: obj => { const s = of(obj); return [['count', javaLong(s.count)], ['sum', sum(s)], ['min', value(s.min)], ['max', value(s.max)], ['average', javaDouble(average(s))]]; },
  });
}
