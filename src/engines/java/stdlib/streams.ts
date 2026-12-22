/**
 * Streams (#16): the subset intro courses use, evaluated lazily as Java
 * does. A stream is a source and a pipeline of stages; nothing runs until a
 * terminal operation pulls the elements through every stage one at a time,
 * so `filter` and `map` calls interleave as in Java, a short-circuiting
 * operation (`anyMatch`, `findFirst`, `limit`) stops early, and an infinite
 * `Stream.iterate` works with `limit`. A stream can be used once.
 *
 * Supported: stream() of a collection, Arrays.stream, Stream.of/empty/
 * iterate/generate, IntStream.range/rangeClosed/of/iterate, String.chars();
 * filter, map, mapToInt, mapToObj, mapToDouble, asDoubleStream, boxed,
 * flatMap, distinct, sorted, peek, limit, skip; forEach, count, sum,
 * average, min, max, reduce, collect, toList, toArray, anyMatch, allMatch,
 * noneMatch, findFirst, findAny; Collectors.toList, toSet, joining,
 * counting, summingInt, averagingInt, groupingBy, toMap. And #75's:
 * Stream.concat/ofNullable, takeWhile, dropWhile; Collectors.partitioningBy,
 * summingDouble/Long, averagingDouble/Long, toUnmodifiableList/Set/Map,
 * mapping, filtering, minBy, maxBy, collectingAndThen, toCollection. A
 * double stream's sum and average, and summingDouble and averagingDouble, add
 * with the JDK's Kahan compensation (`DoubleStream.of(0.1, 0.2, 0.3).sum()`
 * is 0.6, not 0.6000000000000001).
 */

import {
  type JavaValue,
  type JavaObject,
  isJavaObject,
  isJavaArray,
  javaBool,
  javaDouble,
  javaInt,
  javaLong,
  javaNull,
  javaString,
  javaValueToBoolean,
  javaValueToNumber,
  javaValueToString,
  collectionElements,
  mapContents,
} from '../types';
import { type StdlibContext, StdlibError } from './context';
import { allocCollection, compareWith, valuesEqual } from './util';
import { applyFunction, makeOptional } from './functional';
import { timSort } from './timsort';
import { callInstanceMethod, newBuiltin, immutableList, immutableSet, immutableMap, valueOrPut, replaceValues } from './collections';

/** A long value (a bigint) as a bigint, whatever the function gave. */
const longOf = (v: JavaValue) => (v.kind === 'primitive' && typeof v.value === 'bigint' ? v.value : BigInt(Math.trunc(javaValueToNumber(v))));

type Kind = 'ref' | 'int' | 'double';
type Stage = (source: Iterator<JavaValue>) => Iterator<JavaValue>;

interface Pipeline {
  kind: Kind;
  /** Called when a terminal operation runs: a stream reads its source then (late-binding). */
  source: () => Iterator<JavaValue>;
  stages: Stage[];
  names: string[];
  sourceRef?: JavaValue;
  /** How many elements come out, where that is known before any does (the JDK's SIZED, #115): count() then runs no stage. */
  size?: () => number;
  /** Do they come in their natural order (the JDK's SORTED)? sorted() then lets them through. */
  sorted?: boolean;
}

const STREAM_CLASSES: Record<Kind, string> = { ref: 'Stream', int: 'IntStream', double: 'DoubleStream' };
const pipelines = new WeakMap<JavaObject, { pipeline: Pipeline; used: boolean }>();

export function isStreamClass(name: string): boolean {
  return name === 'Stream' || name === 'IntStream' || name === 'DoubleStream';
}

/** A stream object, drawn with its source and its stages so far. */
function makeStream(pipeline: Pipeline, ctx: StdlibContext): JavaValue {
  const fields = new Map<string, JavaValue>();
  if (pipeline.sourceRef) fields.set('source', pipeline.sourceRef);
  fields.set('pipeline', javaString(pipeline.names.join(' → ')));
  const cls = STREAM_CLASSES[pipeline.kind];
  const heapId = ctx.allocObject(cls, fields);
  pipelines.set(ctx.heap.get(heapId) as JavaObject, { pipeline, used: false });
  return { kind: 'objectRef', heapId, className: cls };
}

function* fromArray(items: readonly JavaValue[]): Iterator<JavaValue> {
  yield* items;
}

/**
 * The JDK's compensated sum of doubles (Collectors.sumWithCompensation, then
 * computeFinalSum): Kahan summation, with the plain sum when the compensated
 * one is NaN only because of infinities.
 */
export function compensatedSum(values: number[]): number {
  let sum = 0, compensation = 0, simple = 0;
  for (const v of values) {
    const tmp = v - compensation;
    const velvel = sum + tmp; // Little wolf of rounding error
    compensation = (velvel - sum) - tmp;
    sum = velvel;
    simple += v;
  }
  const total = sum - compensation;
  return Number.isNaN(total) && Math.abs(simple) === Infinity ? simple : total;
}

/** A stream's pipeline taken by another stream (Stream.concat links it): used up now, its elements read when that one runs. */
function takePipeline(stream: JavaValue | undefined, ctx: StdlibContext): { run: () => Iterator<JavaValue>; size?: () => number } {
  if (stream?.kind !== 'objectRef') throw new StdlibError('NullPointerException');
  const obj = ctx.heap.get(stream.heapId);
  const entry = obj && isJavaObject(obj) ? pipelines.get(obj) : undefined;
  if (!entry) throw new StdlibError('NullPointerException');
  if (entry.used) throw new StdlibError('IllegalStateException: stream has already been operated upon or closed');
  entry.used = true;
  const run = () => {
    let it = entry.pipeline.source();
    for (const stage of entry.pipeline.stages) it = stage(it);
    return it;
  };
  return { run, size: entry.pipeline.size };
}

/** A stream over a fixed list of elements (Stream.of, Arrays.stream, …). */
export function streamOf(kind: Kind, items: () => readonly JavaValue[], name: string, sourceRef: JavaValue | undefined, ctx: StdlibContext, { sized = true, sorted = false } = {}): JavaValue {
  return makeStream({ kind, source: () => fromArray(items()), stages: [], names: [name], sourceRef, sorted, ...(sized ? { size: () => items().length } : {}) }, ctx);
}

/** Collection.stream(): its elements when the terminal operation runs; `sorted` for a TreeSet's or a TreeMap's keys in natural order. */
export function collectionStream(ref: JavaValue, ctx: StdlibContext, sorted = false): JavaValue {
  const obj = ctx.heap.get((ref as { heapId: string }).heapId) as JavaObject;
  return streamOf('ref', () => collectionElements(obj, ctx.heap) ?? [], 'stream()', ref, ctx, { sorted });
}

/** String.chars(): its UTF-16 code units, as ints (an emoji is two, #66). */
export function charsStream(text: string, ctx: StdlibContext): JavaValue {
  return streamOf('int', () => Array.from({ length: text.length }, (_, i) => javaInt(text.charCodeAt(i))), 'chars()', undefined, ctx);
}

/** String.codePoints(): its code points, as ints (an emoji is one). */
export function codePointsStream(text: string, ctx: StdlibContext): JavaValue {
  // The JDK knows how many there are only for a string of Latin-1 characters.
  return streamOf('int', () => Array.from(text, c => javaInt(c.codePointAt(0)!)), 'codePoints()', undefined, ctx, { sized: !/[^\0-\xff]/.test(text) });
}

function arrayItems(value: JavaValue, ctx: StdlibContext): JavaValue[] {
  if (value.kind !== 'arrayRef') throw new StdlibError('NullPointerException');
  const arr = ctx.heap.get(value.heapId);
  return arr && isJavaArray(arr) ? arr.elements : [];
}

/** The streams' statics: Stream.of/empty/iterate/generate, IntStream.range/rangeClosed/of/iterate, DoubleStream.of, Arrays.stream, Collectors.*. */
export function streamStatic(className: string, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const infinite = (kind: Kind, name: string, next: () => JavaValue) => makeStream({
    kind, stages: [], names: [name],
    source: function* () { for (;;) yield next(); },
  }, ctx);
  switch (`${className}.${method}`) {
    case 'Stream.of': {
      const items = args.length === 1 && args[0].kind === 'arrayRef' ? arrayItems(args[0], ctx) : args;
      return streamOf('ref', () => items, 'Stream.of(…)', undefined, ctx);
    }
    case 'Stream.empty': return streamOf('ref', () => [], 'Stream.empty()', undefined, ctx);
    case 'IntStream.of': case 'DoubleStream.of': {
      const items = args.length === 1 && args[0].kind === 'arrayRef' ? arrayItems(args[0], ctx) : args;
      return streamOf(className === 'IntStream' ? 'int' : 'double', () => items, `${className}.of(…)`, undefined, ctx);
    }
    case 'IntStream.range': case 'IntStream.rangeClosed': {
      const from = javaValueToNumber(args[0]), to = javaValueToNumber(args[1]) + (method === 'rangeClosed' ? 1 : 0);
      return makeStream({
        kind: 'int', stages: [], names: [`IntStream.${method}(${from}, ${javaValueToNumber(args[1])})`],
        source: function* () { for (let i = from; i < to; i++) yield javaInt(i); },
        size: () => Math.max(to - from, 0), sorted: true,
      }, ctx);
    }
    case 'Stream.iterate': case 'IntStream.iterate': {
      let current = args[0];
      let first = true;
      const fn = method === 'iterate' && className === 'IntStream' ? 'applyAsInt' : 'apply';
      if (args.length === 3) {
        // iterate(seed, hasNext, next) (#71): while hasNext holds, like a for loop.
        return makeStream({
          kind: className === 'IntStream' ? 'int' : 'ref', stages: [], names: [`${className}.iterate(…)`],
          source: function* () {
            for (let v = args[0]; javaValueToBoolean(applyFunction(args[1], 'test', [v], ctx)); v = applyFunction(args[2], fn, [v], ctx)) yield v;
          },
        }, ctx);
      }
      return infinite(className === 'IntStream' ? 'int' : 'ref', `${className}.iterate(…)`, () => {
        if (!first) current = applyFunction(args[1], fn, [current], ctx);
        first = false;
        return current;
      });
    }
    case 'Stream.generate': return infinite('ref', 'Stream.generate(…)', () => applyFunction(args[0], 'get', [], ctx));
    case 'Stream.ofNullable': return streamOf('ref', () => (args[0].kind === 'null' ? [] : [args[0]]), 'Stream.ofNullable(…)', undefined, ctx);
    case 'Stream.concat': case 'IntStream.concat': case 'DoubleStream.concat': {
      // Both streams are used up by concat; their elements are read when the new one runs.
      const first = takePipeline(args[0], ctx), second = takePipeline(args[1], ctx);
      const kind: Kind = className === 'IntStream' ? 'int' : className === 'DoubleStream' ? 'double' : 'ref';
      return makeStream({
        kind, stages: [], names: [`${className}.concat(…)`],
        source: function* () {
          for (const part of [first, second]) {
            const it = part.run();
            for (let r = it.next(); !r.done; r = it.next()) yield r.value;
          }
        },
        ...(first.size && second.size ? { size: () => first.size!() + second.size!() } : {}),
      }, ctx);
    }
    case 'Arrays.stream': {
      const arr = args[0].kind === 'arrayRef' ? ctx.heap.get(args[0].heapId) : undefined;
      const type = arr && isJavaArray(arr) ? arr.elementType : 'Object';
      const kind: Kind = type === 'int' ? 'int' : type === 'double' ? 'double' : 'ref';
      if (args.length === 3) {
        // Arrays.stream(a, from, to) (#71): the elements in the range, checked as Spliterators.checkFromToBounds does.
        const length = arrayItems(args[0], ctx).length;
        const from = javaValueToNumber(args[1]) | 0, to = javaValueToNumber(args[2]) | 0;
        if (from < 0 || from > to || to > length) throw new StdlibError(`ArrayIndexOutOfBoundsException: origin(${from}) > fence(${to})`);
        return streamOf(kind, () => arrayItems(args[0], ctx).slice(from, to), 'Arrays.stream(…)', args[0], ctx);
      }
      return streamOf(kind, () => arrayItems(args[0], ctx), 'Arrays.stream(…)', args[0], ctx);
    }
  }
  if (className === 'Collectors') return collector(method, args, ctx);
  return undefined;
}

/** A Collectors.* collector, drawn with what it does. */
function collector(method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const names: Record<string, string[]> = {
    toList: [], toSet: [], counting: [], joining: ['delimiter', 'prefix', 'suffix'], summingInt: ['mapper'], averagingInt: ['mapper'],
    // groupingBy(classifier, mapFactory, downstream) and toMap(…, mergeFunction, mapFactory) (#71).
    groupingBy: args.length === 3 ? ['classifier', 'mapFactory', 'downstream'] : ['classifier', 'downstream'],
    toMap: ['keyMapper', 'valueMapper', 'mergeFunction', 'mapFactory'],
    // #75's.
    summingLong: ['mapper'], averagingLong: ['mapper'], summingDouble: ['mapper'], averagingDouble: ['mapper'],
    partitioningBy: ['predicate', 'downstream'],
    toUnmodifiableList: [], toUnmodifiableSet: [], toUnmodifiableMap: ['keyMapper', 'valueMapper', 'mergeFunction'],
    mapping: ['mapper', 'downstream'], filtering: ['predicate', 'downstream'], minBy: ['comparator'], maxBy: ['comparator'],
    collectingAndThen: ['downstream', 'finisher'], toCollection: ['collectionFactory'],
  };
  if (!Object.hasOwn(names, method)) return undefined;
  const fields = new Map<string, JavaValue>([['kind', javaString(method)]]);
  names[method].forEach((n, i) => { if (args[i]) fields.set(n, args[i]); });
  return { kind: 'objectRef', heapId: ctx.allocObject('Collector', fields), className: 'Collector' };
}

// ── Stages and terminal operations ──

/** A stream's methods: a stage makes a new stream (this one is then used up), a terminal operation runs the pipeline. */
export function streamMethod(ref: JavaValue, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const obj = ctx.heap.get((ref as { heapId: string }).heapId);
  const entry = obj && isJavaObject(obj) ? pipelines.get(obj) : undefined;
  if (!entry) return undefined;
  const p = entry.pipeline;
  const consume = () => {
    if (entry.used) throw new StdlibError('IllegalStateException: stream has already been operated upon or closed');
    entry.used = true;
  };
  /**
   * The stream after a stage. `size` is what the stage makes of a known size
   * (nothing for one that drops or adds elements by what they are), and
   * `sorted` whether elements that came in order still do.
   */
  const then = (name: string, stage: Stage, kind: Kind = p.kind, { size, sorted }: { size?: (n: number) => number; sorted: boolean }) => {
    consume();
    const known = p.size;
    return makeStream({ ...p, kind, stages: [...p.stages, stage], names: [...p.names, name], size: known && size ? () => size(known()) : undefined, sorted }, ctx);
  };
  const same = (n: number) => n;
  const fnName = (ref: string, int: string, dbl: string) => (p.kind === 'int' ? int : p.kind === 'double' ? dbl : ref);
  const f = args[0];
  switch (method) {
    case 'filter':
      return then('filter', function* (src) { for (let r = src.next(); !r.done; r = src.next()) if (javaValueToBoolean(applyFunction(f, 'test', [r.value], ctx))) yield r.value; }, p.kind, { sorted: !!p.sorted });
    case 'map':
      return then('map', function* (src) { for (let r = src.next(); !r.done; r = src.next()) yield applyFunction(f, fnName('apply', 'applyAsInt', 'applyAsDouble'), [r.value], ctx); }, p.kind, { size: same, sorted: false });
    case 'mapToInt':
      return then('mapToInt', function* (src) { for (let r = src.next(); !r.done; r = src.next()) yield javaInt(javaValueToNumber(applyFunction(f, 'applyAsInt', [r.value], ctx))); }, 'int', { size: same, sorted: false });
    case 'mapToDouble':
      return then('mapToDouble', function* (src) { for (let r = src.next(); !r.done; r = src.next()) yield javaDouble(javaValueToNumber(applyFunction(f, 'applyAsDouble', [r.value], ctx))); }, 'double', { size: same, sorted: false });
    case 'mapToObj':
      return then('mapToObj', function* (src) { for (let r = src.next(); !r.done; r = src.next()) yield applyFunction(f, 'apply', [r.value], ctx); }, 'ref', { size: same, sorted: false });
    case 'asDoubleStream':
      return then('asDoubleStream', function* (src) { for (let r = src.next(); !r.done; r = src.next()) yield javaDouble(javaValueToNumber(r.value)); }, 'double', { size: same, sorted: !!p.sorted });
    case 'boxed':
      return then('boxed', function* (src) { for (let r = src.next(); !r.done; r = src.next()) yield r.value.kind === 'primitive' ? { ...r.value, boxed: true } : r.value; }, 'ref', { size: same, sorted: !!p.sorted });
    case 'flatMap':
      return then('flatMap', function* (src) {
        for (let r = src.next(); !r.done; r = src.next()) {
          const inner = applyFunction(f, 'apply', [r.value], ctx);
          if (inner.kind !== 'null') yield* drain(inner, ctx);
        }
      }, p.kind, { sorted: false });
    case 'peek':
      return then('peek', function* (src) { for (let r = src.next(); !r.done; r = src.next()) { applyFunction(f, 'accept', [r.value], ctx); yield r.value; } }, p.kind, { size: same, sorted: !!p.sorted });
    case 'distinct':
      return then('distinct', function* (src) {
        // Told apart as a HashSet does, so by hashCode() too; elements in order only from the one before.
        const seen = p.sorted ? undefined : newBuiltin('HashSet', [], ctx)!;
        let last: JavaValue | undefined;
        for (let r = src.next(); !r.done; r = src.next()) {
          const v = r.value;
          if (seen ? !javaValueToBoolean(callInstanceMethod(seen, 'add', [v], ctx)!) : last && valuesEqual(last, v, ctx)) continue;
          last = v;
          yield v;
        }
      }, p.kind, { sorted: !!p.sorted });
    case 'sorted':
      if (p.sorted && !f) return then('sorted', src => src, p.kind, { size: same, sorted: true });
      // It takes every element before it gives one, even to a limit(0), so it runs as the pipeline starts.
      return then('sorted', src => {
        const all: JavaValue[] = [];
        for (let r = src.next(); !r.done; r = src.next()) all.push(r.value);
        timSort(all, 0, all.length, (a, b) => compareWith(f, a, b, ctx));
        return fromArray(all);
      }, p.kind, { size: same, sorted: !f });
    case 'limit': {
      const n = javaValueToNumber(f);
      if (n < 0) throw new StdlibError(`IllegalArgumentException: ${n}`);
      return then(`limit(${n})`, function* (src) {
        for (let i = 0; i < n; i++) {
          const r = src.next();
          if (r.done) return;
          yield r.value;
        }
      }, p.kind, { size: known => Math.min(known, n), sorted: !!p.sorted });
    }
    case 'skip': {
      const n = javaValueToNumber(f);
      if (n < 0) throw new StdlibError(`IllegalArgumentException: ${n}`);
      return then(`skip(${n})`, function* (src) {
        let i = 0;
        for (let r = src.next(); !r.done; r = src.next()) if (i++ >= n) yield r.value;
      }, p.kind, { size: known => Math.max(known - n, 0), sorted: !!p.sorted });
    }
    // Java 9's (#75): the elements while the test holds, or those from where it first fails.
    case 'takeWhile':
      return then('takeWhile', function* (src) {
        for (let r = src.next(); !r.done; r = src.next()) {
          if (!javaValueToBoolean(applyFunction(f, 'test', [r.value], ctx))) return;
          yield r.value;
        }
      }, p.kind, { sorted: !!p.sorted });
    case 'dropWhile':
      return then('dropWhile', function* (src) {
        let dropping = true;
        for (let r = src.next(); !r.done; r = src.next()) {
          if (dropping && javaValueToBoolean(applyFunction(f, 'test', [r.value], ctx))) continue;
          dropping = false;
          yield r.value;
        }
      }, p.kind, { sorted: !!p.sorted });
  }
  // Terminal operations.
  const run = (): Iterator<JavaValue> => {
    consume();
    let it = p.source();
    for (const stage of p.stages) it = stage(it);
    return it;
  };
  const all = (): JavaValue[] => {
    const out: JavaValue[] = [];
    const it = run();
    for (let r = it.next(); !r.done; r = it.next()) out.push(r.value);
    return out;
  };
  const optional = (v: JavaValue | undefined) => makeOptional(p.kind === 'int' ? 'OptionalInt' : p.kind === 'double' ? 'OptionalDouble' : 'Optional', v, ctx);
  const number = (n: number) => (p.kind === 'int' ? javaInt(n | 0) : javaDouble(n));
  switch (method) {
    case 'forEach': case 'forEachOrdered': {
      const it = run();
      for (let r = it.next(); !r.done; r = it.next()) applyFunction(f, 'accept', [r.value], ctx);
      return javaNull();
    }
    case 'count': {
      // A size known from the source and the stages is the answer, and no stage runs: peek() prints nothing (#115).
      if (!p.size) return javaLong(BigInt(all().length));
      consume();
      return javaLong(BigInt(p.size()));
    }
    case 'sum':
      // A double stream's sum is compensated (#75).
      if (p.kind === 'double') return javaDouble(compensatedSum(all().map(v => javaValueToNumber(v))));
      return number(all().reduce((s, v) => (s + javaValueToNumber(v)) | 0, 0));
    case 'average': {
      const items = all();
      const values = items.map(v => javaValueToNumber(v));
      const total = p.kind === 'double' ? compensatedSum(values) : values.reduce((s, v) => s + v, 0);
      return makeOptional('OptionalDouble', items.length ? javaDouble(total / items.length) : undefined, ctx);
    }
    case 'min': case 'max': {
      const items = all();
      if (!items.length) return optional(undefined);
      const sign = method === 'min' ? 1 : -1;
      const cmp = (a: JavaValue, b: JavaValue) => (p.kind === 'ref' ? compareWith(f, a, b, ctx) : javaValueToNumber(a) - javaValueToNumber(b));
      return optional(items.reduce((best, v) => (sign * cmp(v, best) < 0 ? v : best)));
    }
    case 'reduce': {
      const op = args.length >= 2 ? args[1] : args[0];
      const name = fnName('apply', 'applyAsInt', 'applyAsDouble');
      const it = run();
      // reduce(identity, accumulator, combiner) (#71): a sequential stream never combines.
      if (args.length >= 2) {
        let acc = args[0];
        for (let r = it.next(); !r.done; r = it.next()) acc = applyFunction(op, name, [acc, r.value], ctx);
        return acc;
      }
      let acc: JavaValue | undefined;
      for (let r = it.next(); !r.done; r = it.next()) acc = acc === undefined ? r.value : applyFunction(op, name, [acc, r.value], ctx);
      return optional(acc);
    }
    case 'anyMatch': case 'allMatch': case 'noneMatch': {
      const it = run();
      for (let r = it.next(); !r.done; r = it.next()) {
        const t = javaValueToBoolean(applyFunction(f, 'test', [r.value], ctx));
        if (method === 'anyMatch' && t) return javaBool(true);
        if (method === 'allMatch' && !t) return javaBool(false);
        if (method === 'noneMatch' && t) return javaBool(false);
      }
      return javaBool(method !== 'anyMatch');
    }
    case 'findFirst': case 'findAny': {
      const r = run().next();
      return optional(r.done ? undefined : r.value);
    }
    case 'toList': return immutableList(all(), ctx, 'toList');
    case 'toArray': {
      const items = all();
      if (args.length === 1) {
        const array = applyFunction(f, 'apply', [javaInt(items.length)], ctx);
        arrayItems(array, ctx).splice(0, items.length, ...items);
        return array;
      }
      return { kind: 'arrayRef', heapId: ctx.allocArray(p.kind === 'int' ? 'int' : p.kind === 'double' ? 'double' : 'Object', items) };
    }
    case 'collect': return collect(f, all(), ctx);
  }
  return undefined;
}

/** The elements of another stream, for flatMap (which uses it up). */
function* drain(stream: JavaValue, ctx: StdlibContext): Generator<JavaValue> {
  const obj = ctx.heap.get((stream as { heapId: string }).heapId);
  const entry = obj && isJavaObject(obj) ? pipelines.get(obj) : undefined;
  if (!entry) return;
  if (entry.used) throw new StdlibError('IllegalStateException: stream has already been operated upon or closed');
  entry.used = true;
  let it = entry.pipeline.source();
  for (const stage of entry.pipeline.stages) it = stage(it);
  for (let r = it.next(); !r.done; r = it.next()) yield r.value;
}

/** Apply a collector to the elements: a list, a set, a joined string, a count, a sum or average, groups, or a map. */
function collect(collectorRef: JavaValue, items: JavaValue[], ctx: StdlibContext): JavaValue {
  if (collectorRef.kind !== 'objectRef') throw new StdlibError('NullPointerException');
  const fields = (ctx.heap.get(collectorRef.heapId) as JavaObject).fields;
  const kind = javaValueToString(fields.get('kind') ?? javaNull(), ctx.heap);
  const add = (target: JavaValue, v: JavaValue) => callInstanceMethod(target, 'add', [v], ctx);
  switch (kind) {
    case 'toList': return allocCollection('ArrayList', [...items], 'Object', ctx);
    case 'toSet': {
      const set = newBuiltin('HashSet', [], ctx)!;
      for (const v of items) add(set, v);
      return set;
    }
    case 'joining': {
      const text = (n: string) => (fields.has(n) ? javaValueToString(fields.get(n)!, ctx.heap) : '');
      return javaString(text('prefix') + items.map(v => javaValueToString(v, ctx.heap)).join(text('delimiter')) + text('suffix'));
    }
    case 'counting': return { ...javaLong(BigInt(items.length)), boxed: true };
    case 'summingInt': return { ...javaInt(items.reduce((s, v) => (s + javaValueToNumber(applyFunction(fields.get('mapper'), 'applyAsInt', [v], ctx))) | 0, 0)), boxed: true };
    case 'averagingInt': {
      const sum = items.reduce((s, v) => s + javaValueToNumber(applyFunction(fields.get('mapper'), 'applyAsInt', [v], ctx)), 0);
      return { ...javaDouble(items.length ? sum / items.length : 0), boxed: true };
    }
    case 'summingLong': case 'averagingLong': {
      const sum = items.reduce((s, v) => BigInt.asIntN(64, s + longOf(applyFunction(fields.get('mapper'), 'applyAsLong', [v], ctx))), 0n);
      if (kind === 'summingLong') return { ...javaLong(sum), boxed: true };
      return { ...javaDouble(items.length ? Number(sum) / items.length : 0), boxed: true };
    }
    case 'summingDouble': case 'averagingDouble': {
      // Compensated, as the JDK adds them (#75).
      const sum = compensatedSum(items.map(v => javaValueToNumber(applyFunction(fields.get('mapper'), 'applyAsDouble', [v], ctx))));
      return { ...javaDouble(kind === 'summingDouble' ? sum : items.length ? sum / items.length : 0), boxed: true };
    }
    case 'partitioningBy': {
      // A map of false and true, in that order, that refuses changes (Collectors.Partition).
      const parts: [JavaValue[], JavaValue[]] = [[], []];
      for (const v of items) parts[javaValueToBoolean(applyFunction(fields.get('predicate'), 'test', [v], ctx)) ? 1 : 0].push(v);
      const downstream = fields.get('downstream');
      const value = (group: JavaValue[]) => (downstream ? collect(downstream, group, ctx) : allocCollection('ArrayList', group, 'Object', ctx));
      return immutableMap([{ ...javaBool(false), boxed: true }, { ...javaBool(true), boxed: true }], [value(parts[0]), value(parts[1])], false, ctx);
    }
    case 'toUnmodifiableList': case 'toUnmodifiableSet': {
      if (items.some(v => v.kind === 'null')) throw new StdlibError('NullPointerException');
      return kind === 'toUnmodifiableList' ? immutableList([...items], ctx) : immutableSet([...items], false, ctx);
    }
    case 'toUnmodifiableMap': {
      // As toMap collects them, then an immutable copy that refuses null keys.
      const asToMap = new Map(fields);
      asToMap.set('kind', javaString('toMap'));
      const map = collect({ kind: 'objectRef', heapId: ctx.allocObject('Collector', asToMap), className: 'Collector' }, items, ctx);
      const contents = mapContents(ctx.heap.get((map as { heapId: string }).heapId) as JavaObject, ctx.heap)!;
      if (contents.keys.some(k => k.kind === 'null')) throw new StdlibError('NullPointerException');
      return immutableMap([...contents.keys], [...contents.values], false, ctx);
    }
    case 'mapping':
      return collect(fields.get('downstream')!, items.map(v => applyFunction(fields.get('mapper'), 'apply', [v], ctx)), ctx);
    case 'filtering':
      return collect(fields.get('downstream')!, items.filter(v => javaValueToBoolean(applyFunction(fields.get('predicate'), 'test', [v], ctx))), ctx);
    case 'minBy': case 'maxBy': {
      // BinaryOperator.minBy/maxBy: of equal ones, the first.
      const sign = kind === 'minBy' ? 1 : -1;
      const best = items.reduce<JavaValue | undefined>((b, v) => (b === undefined || sign * compareWith(fields.get('comparator'), v, b, ctx) < 0 ? v : b), undefined);
      if (best?.kind === 'null') throw new StdlibError('NullPointerException');
      return makeOptional('Optional', best, ctx);
    }
    case 'collectingAndThen':
      return applyFunction(fields.get('finisher'), 'apply', [collect(fields.get('downstream')!, items, ctx)], ctx);
    case 'toCollection': {
      const target = applyFunction(fields.get('collectionFactory'), 'get', [], ctx);
      for (const v of items) add(target, v);
      return target;
    }
    case 'groupingBy': {
      const map = fields.has('mapFactory') ? applyFunction(fields.get('mapFactory'), 'get', [], ctx) : newBuiltin('HashMap', [], ctx)!;
      // Each element's key looked for, and put, by computeIfAbsent, as groupingBy's accumulator does (#68, #134); a key's value is its group's number until all are in.
      const groups: JavaValue[][] = [];
      for (const v of items) {
        const key = applyFunction(fields.get('classifier'), 'apply', [v], ctx);
        if (key.kind === 'null') throw new StdlibError('NullPointerException: element cannot be mapped to a null key');
        const group = valueOrPut(map, key, () => javaInt(groups.push([]) - 1), ctx);
        groups[javaValueToNumber(group)].push(v);
      }
      const downstream = fields.get('downstream');
      const results = groups.map(group => (downstream ? collect(downstream, group, ctx) : allocCollection('ArrayList', group, 'Object', ctx)));
      replaceValues(map, group => results[javaValueToNumber(group)], ctx);
      return map;
    }
    case 'toMap': {
      const map = fields.has('mapFactory') ? applyFunction(fields.get('mapFactory'), 'get', [], ctx) : newBuiltin('HashMap', [], ctx)!;
      for (const v of items) {
        const key = applyFunction(fields.get('keyMapper'), 'apply', [v], ctx);
        const value = applyFunction(fields.get('valueMapper'), 'apply', [v], ctx);
        if (value.kind === 'null') throw new StdlibError('NullPointerException');
        // With a merge function, Map.merge puts each element (#71: a duplicate key merged, not an error).
        if (fields.has('mergeFunction')) {
          callInstanceMethod(map, 'merge', [key, value, fields.get('mergeFunction')!], ctx);
          continue;
        }
        const contents = mapContents(ctx.heap.get((map as { heapId: string }).heapId) as JavaObject, ctx.heap)!;
        const i = contents.keys.findIndex(k => valuesEqual(k, key, ctx));
        if (i >= 0) {
          const show = (x: JavaValue) => javaValueToString(x, ctx.heap);
          throw new StdlibError(`IllegalStateException: Duplicate key ${show(key)} (attempted merging values ${show(contents.values[i])} and ${show(value)})`);
        }
        callInstanceMethod(map, 'put', [key, value], ctx);
      }
      return map;
    }
  }
  throw new StdlibError(`The collector ${kind} isn't supported in JavaTutor yet`);
}
