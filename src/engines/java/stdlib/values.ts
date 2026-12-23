/**
 * Small library classes (#118): StringJoiner, and IntSummaryStatistics and
 * its kin (a stream's summaryStatistics(), Collectors.summarizingInt).
 */

import {
  type JavaObject, type JavaPrimitive, type JavaValue,
  javaDouble, javaInt, javaLong, javaNull, javaString, javaValueToNumber, javaValueToString,
} from '../types';
import { type StdlibContext, StdlibError } from './context';
import { javaFormat } from './format';
import { compensatedSum } from './streams';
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
