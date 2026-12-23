/** java.util.concurrent.atomic (#118): a value in a box, each method one step however many threads there are. */

import { type JavaObject, type JavaValue, javaBool, javaInt, javaLong, javaNull, javaValueToNumber, javaValueToString } from '../types';
import { type NumericType, arithmetic, convertNumber, numericValue } from '../numeric';
import type { StdlibContext } from './context';
import { applyFunction } from './functional';
import { type LibraryClass, defineClass, makeObject } from './registry';

const QUERIES = new Set(['get', 'intValue', 'longValue', 'doubleValue', 'floatValue', 'sum', 'toString']);
const valueOf = (obj: JavaObject) => obj.fields.get('value')!;
const text: LibraryClass['text'] = (obj, ctx) => ctx.stringify?.(valueOf(obj)) ?? javaValueToString(valueOf(obj), ctx.heap);

/** The methods every one has; `same` is how compareAndSet compares. */
function common(obj: JavaObject, method: string, args: JavaValue[], same: (a: JavaValue, b: JavaValue) => boolean): JavaValue | undefined {
  const old = valueOf(obj);
  switch (method) {
    case 'get': return old;
    case 'set': case 'lazySet': obj.fields.set('value', args[0]); return javaNull();
    case 'getAndSet': obj.fields.set('value', args[0]); return old;
    case 'compareAndSet': case 'compareAndExchange': {
      const matched = same(old, args[0]);
      if (matched) obj.fields.set('value', args[1]);
      return method === 'compareAndExchange' ? old : javaBool(matched);
    }
  }
  return undefined;
}

const sameNumber = (a: JavaValue, b: JavaValue) => a.kind === 'primitive' && b.kind === 'primitive' && a.value === b.value;
/** A reference is compared by identity, as `==` does. */
function sameReference(a: JavaValue, b: JavaValue): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'objectRef' || a.kind === 'arrayRef') return a.heapId === (b as typeof a).heapId;
  return a.kind === 'null' || a === b || (a.kind === 'string' ? a.value === (b as typeof a).value : sameNumber(a, b));
}

for (const [name, type] of [['AtomicInteger', 'int'], ['AtomicLong', 'long']] as const) {
  const number = (v: JavaValue) => convertNumber((v as { value: number | bigint }).value, type);
  const made = (n: number | bigint) => (type === 'int' ? javaInt(n as number) : javaLong(n as bigint));
  defineClass(name, {
    package: 'java.util.concurrent.atomic',
    supertypes: ['Number'],
    queries: QUERIES,
    create: (args, ctx) => makeObject(name, undefined, ctx, [['value', args[0] ? made(number(args[0])) : made(convertNumber(0, type))]]),
    call({ obj }, method, args, ctx) {
      const r = common(obj, method, args.map((a, i) => (i < 2 && a.kind === 'primitive' ? made(number(a)) : a)), sameNumber);
      if (r) return r;
      const old = valueOf(obj);
      const change = (next: JavaValue, after: boolean) => {
        obj.fields.set('value', next);
        return after ? next : old;
      };
      const plus = (n: number | bigint) => made(arithmetic('+', number(old), convertNumber(n, type), type));
      const fn = type === 'int' ? 'applyAsInt' : 'applyAsLong';
      switch (method) {
        case 'incrementAndGet': return change(plus(1), true);
        case 'decrementAndGet': return change(plus(-1), true);
        case 'getAndIncrement': return change(plus(1), false);
        case 'getAndDecrement': return change(plus(-1), false);
        case 'addAndGet': return change(plus(number(args[0])), true);
        case 'getAndAdd': return change(plus(number(args[0])), false);
        case 'updateAndGet': case 'getAndUpdate': return change(applyFunction(args[0], fn, [old], ctx), method === 'updateAndGet');
        case 'accumulateAndGet': case 'getAndAccumulate': return change(applyFunction(args[1], fn, [old, args[0]], ctx), method === 'accumulateAndGet');
        case 'intValue': case 'longValue': case 'doubleValue': case 'floatValue': return numericValue(method.slice(0, -5) as NumericType, convertNumber(number(old), method.slice(0, -5) as NumericType));
      }
      return undefined;
    },
    text,
  });
}

defineClass('AtomicBoolean', {
  package: 'java.util.concurrent.atomic',
  queries: QUERIES,
  create: (args, ctx) => makeObject('AtomicBoolean', undefined, ctx, [['value', args[0] ?? javaBool(false)]]),
  call: ({ obj }, method, args) => common(obj, method, args, sameNumber),
  text,
});

defineClass('AtomicReference', {
  package: 'java.util.concurrent.atomic',
  queries: QUERIES,
  create: (args, ctx) => makeObject('AtomicReference', undefined, ctx, [['value', args[0] ?? javaNull()]]),
  call({ obj }, method, args, ctx: StdlibContext) {
    const r = common(obj, method, args, sameReference);
    if (r) return r;
    const old = valueOf(obj);
    const update = method === 'updateAndGet' || method === 'getAndUpdate', accumulate = method === 'accumulateAndGet' || method === 'getAndAccumulate';
    if (!update && !accumulate) return undefined;
    const next = update ? applyFunction(args[0], 'apply', [old], ctx) : applyFunction(args[1], 'apply', [old, args[0]], ctx);
    obj.fields.set('value', next);
    return method.endsWith('AndGet') ? next : old;
  },
  text,
});

defineClass('LongAdder', {
  package: 'java.util.concurrent.atomic',
  supertypes: ['Number'],
  queries: QUERIES,
  create: (_args, ctx) => makeObject('LongAdder', undefined, ctx, [['value', javaLong(0n)]]),
  call({ obj }, method, args) {
    const old = (valueOf(obj) as { value: bigint }).value;
    const set = (n: bigint) => { obj.fields.set('value', javaLong(BigInt.asIntN(64, n))); return javaNull(); };
    switch (method) {
      case 'add': return set(old + BigInt(javaValueToNumber(args[0])));
      case 'increment': return set(old + 1n);
      case 'decrement': return set(old - 1n);
      case 'reset': return set(0n);
      case 'sum': case 'longValue': return javaLong(old);
      case 'sumThenReset': set(0n); return javaLong(old);
      case 'intValue': return javaInt(Number(BigInt.asIntN(32, old)));
    }
    return undefined;
  },
  text,
});
