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
  type JavaPrimitive,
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
import { defineClass, makeObject, objectOfClass } from './registry';
import { timSort } from './timsort';
import { callInstanceMethod, newBuiltin, libraryIterator, immutableList, immutableSet, immutableMap, valueOrPut, replaceValues } from './collections';

/** A long value (a bigint) as a bigint, whatever the function gave. */
const longOf = (v: JavaValue) => (v.kind === 'primitive' && typeof v.value === 'bigint' ? v.value : BigInt(Math.trunc(javaValueToNumber(v))));

type Kind = 'ref' | 'int' | 'long' | 'double';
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

const STREAM_CLASSES: Record<Kind, string> = { ref: 'Stream', int: 'IntStream', long: 'LongStream', double: 'DoubleStream' };
const KIND_OF: Record<string, Kind> = { Stream: 'ref', IntStream: 'int', LongStream: 'long', DoubleStream: 'double' };
/** The name of the function each kind of stream maps by. */
const APPLY: Record<Kind, string> = { ref: 'apply', int: 'applyAsInt', long: 'applyAsLong', double: 'applyAsDouble' };
const GET: Record<Kind, string> = { ref: 'get', int: 'getAsInt', long: 'getAsLong', double: 'getAsDouble' };
const pipelines = new WeakMap<JavaObject, { pipeline: Pipeline; used: boolean }>();

export function isStreamClass(name: string): boolean {
  return Object.hasOwn(KIND_OF, name);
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

// ── Spliterator (#151): what gives StreamSupport.stream() the elements of a program's Iterable ──

interface Remaining {
  /** The next element; undefined when there is none. */
  next(): JavaValue | undefined;
  /** How many are left, where that is known. */
  left?(): number;
}

/** An Iterable's spliterator(), over an iterator it was given. */
export const newSpliterator = (remaining: Remaining, ctx: StdlibContext): JavaValue => makeObject('Spliterator', remaining, ctx);

defineClass('Spliterator', {
  package: 'java.util',
  call({ obj }, method, args, ctx) {
    const { next, left } = obj.native as Remaining;
    switch (method) {
      case 'tryAdvance': case 'forEachRemaining': {
        if (args[0].kind === 'null') throw new StdlibError('NullPointerException');
        let any = false;
        for (let v = next(); v !== undefined; v = next()) {
          any = true;
          applyFunction(args[0], 'accept', [v], ctx);
          if (method === 'tryAdvance') break;
        }
        return method === 'tryAdvance' ? javaBool(any) : javaNull();
      }
      case 'estimateSize': return javaLong(left ? BigInt(left()) : 2n ** 63n - 1n);
    }
    return undefined;
  },
});

defineClass('StreamSupport', {
  package: 'java.util.stream',
  statics: {
    stream([elements], ctx) {
      const { next, left } = (objectOfClass(elements, 'Spliterator', ctx)?.native ?? {}) as Partial<Remaining>;
      if (!next) throw new StdlibError('NullPointerException');
      const source = function* () { for (let v = next(); v !== undefined; v = next()) yield v; };
      return makeStream({ kind: 'ref', source, stages: [], names: ['StreamSupport.stream(…)'], sourceRef: elements, ...(left ? { size: left } : {}) }, ctx);
    },
  },
});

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
  if (className === 'Collectors') return collector(method, args, ctx);
  if (`${className}.${method}` === 'Arrays.stream') return arrayStream(args, ctx);
  const kind = KIND_OF[className];
  const infinite = (next: () => JavaValue) => makeStream({
    kind, stages: [], names: [`${className}.${method}(…)`],
    source: function* () { for (;;) yield next(); },
  }, ctx);
  switch (method) {
    case 'of': {
      const items = args.length === 1 && args[0].kind === 'arrayRef' ? arrayItems(args[0], ctx) : args;
      return streamOf(kind, () => items, `${className}.of(…)`, undefined, ctx);
    }
    case 'empty': return streamOf(kind, () => [], `${className}.empty()`, undefined, ctx);
    case 'range': case 'rangeClosed': {
      const name = `${className}.${method}(${args.map(a => String((a as JavaPrimitive).value)).join(', ')})`;
      if (kind === 'long') {
        const from = longOf(args[0]), to = longOf(args[1]) + (method === 'rangeClosed' ? 1n : 0n);
        return makeStream({
          kind, stages: [], names: [name],
          source: function* () { for (let i = from; i < to; i++) yield javaLong(i); },
          size: () => Math.max(Number(to - from), 0), sorted: true,
        }, ctx);
      }
      const from = javaValueToNumber(args[0]), to = javaValueToNumber(args[1]) + (method === 'rangeClosed' ? 1 : 0);
      return makeStream({
        kind, stages: [], names: [name],
        source: function* () { for (let i = from; i < to; i++) yield javaInt(i); },
        size: () => Math.max(to - from, 0), sorted: true,
      }, ctx);
    }
    case 'iterate': {
      const fn = APPLY[kind];
      if (args.length === 3) {
        // iterate(seed, hasNext, next) (#71): while hasNext holds, like a for loop.
        return makeStream({
          kind, stages: [], names: [`${className}.iterate(…)`],
          source: function* () {
            for (let v = args[0]; javaValueToBoolean(applyFunction(args[1], 'test', [v], ctx)); v = applyFunction(args[2], fn, [v], ctx)) yield v;
          },
        }, ctx);
      }
      let current = args[0];
      let first = true;
      return infinite(() => {
        if (!first) current = applyFunction(args[1], fn, [current], ctx);
        first = false;
        return current;
      });
    }
    case 'generate': return infinite(() => applyFunction(args[0], GET[kind], [], ctx));
    case 'ofNullable': return streamOf('ref', () => (args[0].kind === 'null' ? [] : [args[0]]), 'Stream.ofNullable(…)', undefined, ctx);
    case 'concat': {
      // Both streams are used up by concat; their elements are read when the new one runs.
      const first = takePipeline(args[0], ctx), second = takePipeline(args[1], ctx);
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
  }
  return undefined;
}

/** Arrays.stream(a), or of the elements in a range (#71). */
function arrayStream(args: JavaValue[], ctx: StdlibContext): JavaValue {
  const arr = args[0].kind === 'arrayRef' ? ctx.heap.get(args[0].heapId) : undefined;
  const type = arr && isJavaArray(arr) ? arr.elementType : 'Object';
  const kind: Kind = type === 'int' || type === 'long' || type === 'double' ? type : 'ref';
  if (args.length < 3) return streamOf(kind, () => arrayItems(args[0], ctx), 'Arrays.stream(…)', args[0], ctx);
  // Checked as Spliterators.checkFromToBounds does.
  const length = arrayItems(args[0], ctx).length;
  const from = javaValueToNumber(args[1]) | 0, to = javaValueToNumber(args[2]) | 0;
  if (from < 0 || from > to || to > length) throw new StdlibError(`ArrayIndexOutOfBoundsException: origin(${from}) > fence(${to})`);
  return streamOf(kind, () => arrayItems(args[0], ctx).slice(from, to), 'Arrays.stream(…)', args[0], ctx);
}

/** Random.ints() and doubles() (#118): each number drawn as the stream asks for it, `size` of them or without end. */
export function generatedStream(kind: Kind, name: string, size: number | undefined, sourceRef: JavaValue, next: () => JavaValue | undefined, ctx: StdlibContext): JavaValue {
  return makeStream({
    kind, stages: [], names: [name], sourceRef,
    source: function* () {
      for (let i = 0; size === undefined || i < size; i++) {
        const value = next();
        if (value === undefined) return;
        yield value;
      }
    },
    ...(size === undefined ? {} : { size: () => size }),
  }, ctx);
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
    // #118's.
    summarizingInt: ['mapper'], summarizingLong: ['mapper'], summarizingDouble: ['mapper'],
    reducing: args.length === 1 ? ['operator'] : args.length === 2 ? ['identity', 'operator'] : ['identity', 'mapper', 'operator'],
    teeing: ['first', 'second', 'merger'], flatMapping: ['mapper', 'downstream'],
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
  const f = args[0];
  switch (method) {
    case 'filter':
      return then('filter', function* (src) { for (let r = src.next(); !r.done; r = src.next()) if (javaValueToBoolean(applyFunction(f, 'test', [r.value], ctx))) yield r.value; }, p.kind, { sorted: !!p.sorted });
    case 'map':
      return then('map', function* (src) { for (let r = src.next(); !r.done; r = src.next()) yield applyFunction(f, APPLY[p.kind], [r.value], ctx); }, p.kind, { size: same, sorted: false });
    case 'mapToLong': case 'asLongStream':
      return then(method, function* (src) { for (let r = src.next(); !r.done; r = src.next()) yield javaLong(longOf(method === 'mapToLong' ? applyFunction(f, 'applyAsLong', [r.value], ctx) : r.value)); }, 'long', { size: same, sorted: method === 'asLongStream' && !!p.sorted });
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
    // A sequential stream is all there is here, so these change nothing a program sees (#118).
    case 'parallel': case 'sequential': case 'unordered': case 'onClose': return ref;
    case 'isParallel': return javaBool(false);
    case 'close': entry.used = true; return javaNull();
    case 'flatMap': case 'flatMapToInt': case 'flatMapToLong': case 'flatMapToDouble':
      return then(method, function* (src) {
        for (let r = src.next(); !r.done; r = src.next()) {
          const inner = applyFunction(f, 'apply', [r.value], ctx);
          if (inner.kind !== 'null') yield* drain(inner, ctx);
        }
      }, method === 'flatMap' ? p.kind : KIND_OF[`${method.slice('flatMapTo'.length)}Stream`], { sorted: false });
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
  const optional = (v: JavaValue | undefined) => makeOptional(p.kind === 'int' ? 'OptionalInt' : p.kind === 'long' ? 'OptionalLong' : p.kind === 'double' ? 'OptionalDouble' : 'Optional', v, ctx);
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
      if (p.kind === 'long') return javaLong(all().reduce((s, v) => BigInt.asIntN(64, s + longOf(v)), 0n));
      return javaInt(all().reduce((s, v) => (s + javaValueToNumber(v)) | 0, 0));
    case 'average': {
      const items = all();
      const total = p.kind === 'double' ? compensatedSum(items.map(v => javaValueToNumber(v)))
        : Number(items.reduce((s, v) => BigInt.asIntN(64, s + longOf(v)), 0n));
      return makeOptional('OptionalDouble', items.length ? javaDouble(total / items.length) : undefined, ctx);
    }
    case 'min': case 'max': {
      const sign = method === 'min' ? 1 : -1;
      const cmp = (a: JavaValue, b: JavaValue) => (p.kind === 'ref' ? compareWith(f, a, b, ctx) : comparePrimitives(a, b));
      // As reduce((a, b) -> cmp(a, b) <= 0 ? a : b) asks: the best so far first.
      let best: JavaValue | undefined;
      const it = run();
      // (A double stream's is Math.min or max of them, so NaN if one is, #159.)
      const isNaN = (v: JavaValue | undefined) => p.kind === 'double' && v !== undefined && Number.isNaN(javaValueToNumber(v));
      for (let r = it.next(); !r.done; r = it.next()) if (best === undefined || (!isNaN(best) && (isNaN(r.value) || sign * cmp(best, r.value) > 0))) best = r.value;
      if (best?.kind === 'null') throw new StdlibError('NullPointerException');
      return optional(best);
    }
    case 'summaryStatistics': {
      const stats = newBuiltin(`${p.kind === 'int' ? 'Int' : p.kind === 'long' ? 'Long' : 'Double'}SummaryStatistics`, [], ctx)!;
      for (const v of all()) callInstanceMethod(stats, 'accept', [v], ctx);
      return stats;
    }
    case 'iterator': {
      const it = run();
      return libraryIterator(it, ctx);
    }
    case 'reduce': {
      const op = args.length >= 2 ? args[1] : args[0];
      const name = APPLY[p.kind];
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
      return { kind: 'arrayRef', heapId: ctx.allocArray(p.kind === 'ref' ? 'Object' : p.kind, items) };
    }
    case 'collect': {
      const it = run();
      if (args.length === 3) {
        // collect(supplier, accumulator, combiner) (#118): a sequential stream never combines.
        const container = applyFunction(args[0], 'get', [], ctx);
        for (let r = it.next(); !r.done; r = it.next()) applyFunction(args[1], 'accept', [container, r.value], ctx);
        return container;
      }
      const into = accumulator(f, ctx);
      for (let r = it.next(); !r.done; r = it.next()) into.accept(r.value);
      return into.finish();
    }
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

/** Two numbers of a primitive stream, ordered as Integer.compare or Double.compare orders them. */
function comparePrimitives(a: JavaValue, b: JavaValue): number {
  const x = (a as JavaPrimitive).value as number | bigint, y = (b as JavaPrimitive).value as number | bigint;
  if (x < y) return -1;
  if (x > y) return 1;
  if (typeof x === 'bigint' || typeof y === 'bigint') return 0;
  // NaN is the greatest, and -0.0 less than 0.0.
  const rank = (v: number) => (Number.isNaN(v) ? 1 : Object.is(v, -0) ? -1 : 0);
  return rank(x) - rank(y);
}

/** A collector taking a stream's elements one by one, as they come (#118: they were all taken first). */
interface Accumulator { accept(v: JavaValue): void; finish(): JavaValue }

/** Apply a collector to elements all at hand. */
export function collect(collectorRef: JavaValue, items: readonly JavaValue[], ctx: StdlibContext): JavaValue {
  const into = accumulator(collectorRef, ctx);
  for (const v of items) into.accept(v);
  return into.finish();
}

const boxed = (v: JavaPrimitive): JavaValue => ({ ...v, boxed: true });

/** What a collector does with the elements: a list, a set, a joined string, a count, a sum or average, groups, or a map. */
function accumulator(collectorRef: JavaValue, ctx: StdlibContext): Accumulator {
  if (collectorRef.kind !== 'objectRef') throw new StdlibError('NullPointerException');
  const fields = (ctx.heap.get(collectorRef.heapId) as JavaObject).fields;
  const kind = javaValueToString(fields.get('kind') ?? javaNull(), ctx.heap);
  const add = (target: JavaValue, v: JavaValue) => void callInstanceMethod(target, 'add', [v], ctx);
  const apply = (name: string, args: JavaValue[], method = 'apply') => applyFunction(fields.get(name), method, args, ctx);
  const downstream = () => (fields.has('downstream') ? accumulator(fields.get('downstream')!, ctx) : listOf());
  const listOf = (): Accumulator => {
    const items: JavaValue[] = [];
    return { accept: v => void items.push(v), finish: () => allocCollection('ArrayList', items, 'Object', ctx) };
  };
  switch (kind) {
    case 'toList': return listOf();
    case 'toSet': {
      const set = newBuiltin('HashSet', [], ctx)!;
      return { accept: v => add(set, v), finish: () => set };
    }
    case 'joining': {
      const text = (n: string) => (fields.has(n) ? javaValueToString(fields.get(n)!, ctx.heap) : '');
      const parts: string[] = [];
      return { accept: v => void parts.push(ctx.stringify?.(v) ?? javaValueToString(v, ctx.heap)), finish: () => javaString(text('prefix') + parts.join(text('delimiter')) + text('suffix')) };
    }
    case 'counting': {
      let n = 0n;
      return { accept: () => void n++, finish: () => boxed(javaLong(n)) };
    }
    case 'summingInt': {
      let sum = 0;
      return { accept: v => { sum = (sum + javaValueToNumber(apply('mapper', [v], 'applyAsInt'))) | 0; }, finish: () => boxed(javaInt(sum)) };
    }
    case 'averagingInt': case 'summingLong': case 'averagingLong': {
      let sum = 0n, n = 0;
      const method = kind === 'averagingInt' ? 'applyAsInt' : 'applyAsLong';
      return {
        accept: v => { sum = BigInt.asIntN(64, sum + longOf(apply('mapper', [v], method))); n++; },
        finish: () => boxed(kind === 'summingLong' ? javaLong(sum) : javaDouble(n ? Number(sum) / n : 0)),
      };
    }
    case 'summingDouble': case 'averagingDouble': {
      // Compensated, as the JDK adds them (#75).
      const values: number[] = [];
      return {
        accept: v => void values.push(javaValueToNumber(apply('mapper', [v], 'applyAsDouble'))),
        finish: () => { const sum = compensatedSum(values); return boxed(javaDouble(kind === 'summingDouble' ? sum : values.length ? sum / values.length : 0)); },
      };
    }
    case 'summarizingInt': case 'summarizingLong': case 'summarizingDouble': {
      const type = kind.slice('summarizing'.length);
      const stats = newBuiltin(`${type}SummaryStatistics`, [], ctx)!;
      return { accept: v => void callInstanceMethod(stats, 'accept', [apply('mapper', [v], `applyAs${type}`)], ctx), finish: () => stats };
    }
    case 'partitioningBy': {
      // A map of false and true, in that order, that refuses changes (Collectors.Partition).
      const parts = [downstream(), downstream()];
      return {
        accept: v => parts[javaValueToBoolean(apply('predicate', [v], 'test')) ? 1 : 0].accept(v),
        finish: () => immutableMap([boxed(javaBool(false)), boxed(javaBool(true))], parts.map(p => p.finish()), false, ctx),
      };
    }
    case 'toUnmodifiableList': case 'toUnmodifiableSet': {
      const items: JavaValue[] = [];
      return {
        accept: v => void items.push(v),
        finish: () => {
          if (items.some(v => v.kind === 'null')) throw new StdlibError('NullPointerException');
          return kind === 'toUnmodifiableList' ? immutableList(items, ctx) : immutableSet(items, false, ctx);
        },
      };
    }
    case 'mapping': {
      const into = downstream();
      return { accept: v => into.accept(apply('mapper', [v])), finish: () => into.finish() };
    }
    case 'filtering': {
      const into = downstream();
      return { accept: v => { if (javaValueToBoolean(apply('predicate', [v], 'test'))) into.accept(v); }, finish: () => into.finish() };
    }
    case 'flatMapping': {
      const into = downstream();
      return {
        accept: v => {
          const inner = apply('mapper', [v]);
          if (inner.kind !== 'null') for (const e of drain(inner, ctx)) into.accept(e);
        },
        finish: () => into.finish(),
      };
    }
    case 'minBy': case 'maxBy': {
      // BinaryOperator.minBy/maxBy: of equal ones, the first.
      const sign = kind === 'minBy' ? 1 : -1;
      let best: JavaValue | undefined;
      return {
        accept: v => { if (best === undefined || sign * compareWith(fields.get('comparator'), best, v, ctx) > 0) best = v; },
        finish: () => makeOptional('Optional', best?.kind === 'null' ? undefined : best, ctx),
      };
    }
    case 'reducing': {
      let value = fields.get('identity');
      const has = value !== undefined;
      return {
        accept: v => {
          const next = fields.has('mapper') ? apply('mapper', [v]) : v;
          value = value === undefined ? next : apply('operator', [value, next]);
        },
        finish: () => (has ? value! : makeOptional('Optional', value, ctx)),
      };
    }
    case 'teeing': {
      const both = [accumulator(fields.get('first')!, ctx), accumulator(fields.get('second')!, ctx)];
      return { accept: v => both.forEach(b => b.accept(v)), finish: () => apply('merger', both.map(b => b.finish())) };
    }
    case 'collectingAndThen': {
      const into = downstream();
      return { accept: v => into.accept(v), finish: () => apply('finisher', [into.finish()]) };
    }
    case 'toCollection': {
      const target = apply('collectionFactory', [], 'get');
      return { accept: v => add(target, v), finish: () => target };
    }
    case 'groupingBy': {
      const map = fields.has('mapFactory') ? apply('mapFactory', [], 'get') : newBuiltin('HashMap', [], ctx)!;
      // Each element's key looked for, and put, by computeIfAbsent, as groupingBy's accumulator does (#68, #134); a key's value is its group's number until all are in.
      const groups: Accumulator[] = [];
      return {
        accept: v => {
          const key = apply('classifier', [v]);
          if (key.kind === 'null') throw new StdlibError('NullPointerException: element cannot be mapped to a null key');
          const group = valueOrPut(map, key, () => javaInt(groups.push(downstream()) - 1), ctx);
          groups[javaValueToNumber(group)].accept(v);
        },
        finish: () => {
          const results = groups.map(group => group.finish());
          replaceValues(map, group => results[javaValueToNumber(group)], ctx);
          return map;
        },
      };
    }
    case 'toMap': case 'toUnmodifiableMap': {
      const map = fields.has('mapFactory') ? apply('mapFactory', [], 'get') : newBuiltin('HashMap', [], ctx)!;
      const contents = () => mapContents(ctx.heap.get((map as { heapId: string }).heapId) as JavaObject, ctx.heap)!;
      return {
        accept: v => {
          const key = apply('keyMapper', [v]), value = apply('valueMapper', [v]);
          if (value.kind === 'null') throw new StdlibError('NullPointerException');
          // With a merge function, Map.merge puts each element (#71: a duplicate key merged, not an error).
          if (fields.has('mergeFunction')) {
            callInstanceMethod(map, 'merge', [key, value, fields.get('mergeFunction')!], ctx);
            return;
          }
          const i = contents().keys.findIndex(k => valuesEqual(k, key, ctx));
          if (i >= 0) {
            const show = (x: JavaValue) => ctx.stringify?.(x) ?? javaValueToString(x, ctx.heap);
            throw new StdlibError(`IllegalStateException: Duplicate key ${show(key)} (attempted merging values ${show(contents().values[i])} and ${show(value)})`);
          }
          callInstanceMethod(map, 'put', [key, value], ctx);
        },
        finish: () => {
          if (kind === 'toMap') return map;
          // As toMap collects them, then an immutable copy that refuses null keys.
          const { keys, values } = contents();
          if (keys.some(k => k.kind === 'null')) throw new StdlibError('NullPointerException');
          return immutableMap([...keys], [...values], false, ctx);
        },
      };
    }
  }
  throw new StdlibError(`The collector ${kind} isn't supported in JavaTutor yet`);
}
