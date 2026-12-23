/**
 * The collection classes (#21): lists, queues, deques and stacks, sets and
 * maps, their views, Map.Entry and Iterator. Scanner and Random live in
 * scanner.ts and random.ts.
 *
 * Contents are fields, so they can be drawn: a list, set or queue keeps its
 * elements in a `__data__` array, a map its keys and values in parallel
 * `__keys__` / `__values__` arrays. Both are always in the order Java
 * iterates them, so printing, drawing and for-each just read them:
 *   ArrayList, LinkedList, Vector, Stack   by index
 *   ArrayDeque                             from head to tail
 *   PriorityQueue                          its binary heap, as java.util.PriorityQueue keeps it
 *   HashSet, HashMap                       bucket by bucket (hashing.ts)
 *   LinkedHashSet, LinkedHashMap           in insertion order (or access order)
 *   TreeSet, TreeMap                       sorted by their comparator, or naturally
 * What isn't drawn is the object's `state` (LibraryState in types.ts): the
 * modification count that makes iterators fail fast, the hash table, and a
 * restriction (List.of is immutable, Arrays.asList fixed-size).
 *
 * Views show another collection, their `__target__`: keySet() and values()
 * share the map's arrays, entrySet() holds Map.Entry objects that write
 * through to the map, and subList() is a range of its parent list. An
 * unmodifiable view (Collections.unmodifiableList, …) refers to its
 * collection as `__unmodifiable__` and refuses every change.
 * headSet()/tailSet()/subSet(), headMap()/tailMap()/subMap() and the
 * descending views are copies, which refuse changes (as an error) rather
 * than not writing them through.
 *
 * `newBuiltin` handles `new X(...)`. `callInstanceMethod` dispatches `x.m(...)`.
 * Both return `undefined` when the class or method isn't one they handle, so
 * the interpreter reports it.
 */

import {
  type JavaValue,
  type JavaObject,
  type JavaObjectRef,
  type IterationState,
  type HashTable,
  type TreeView,
  startReading,
  isJavaArray,
  libraryClass,
  collectionElements,
  mapContents,
  javaValueToNumber,
  javaValueToBoolean,
  javaValueToString,
  javaInt,
  javaLong,
  javaBool,
  javaString,
  javaNull,
} from '../types';
import { type StdlibContext, StdlibError } from './context';
import { type LibraryClass, defineClass, definedClass, makeObject } from './registry';
import {
  compareWith, compareValues, comparatorOf, isComparator, libraryComparator,
  lookUp,
  valuesEqual, backingArray, mapArrays, allocCollection, allocMap, builtinObject,
} from './util';
import { RECURSIVE_UPDATE, hashCodeOf, spreadHash, newConcurrentTable, newTable, hashFind, hashInsert, growForCompute, hashRemove, presize } from './hashing';
import { timSort } from './timsort';
import { isExceptionClass, newException, exceptionMethod } from './exceptions';
import { newScanner, scannerMethod, newStringTokenizer, tokenizerMethod } from './scanner';
import { newRandom, randomMethod } from './random';
import { LIST_LIKE, MAP_LIKE, SET_LIKE } from './classNames';
import { type TreePlace, type TreeShape, balancedTree, descend, insertNode, removeNode, treeSize } from './redBlack';
import { FUNCTION_CLASSES, applyFunction, functionalMethod, isOptionalClass, optionalMethod } from './functional';
import { isStreamClass, streamMethod, streamStatic, collectionStream, streamOf, newSpliterator } from './streams';

/** The collections' methods that take functions (#16). */
const FUNCTIONAL_METHODS = new Set(['forEach', 'removeIf', 'replaceAll', 'computeIfAbsent', 'computeIfPresent', 'compute', 'merge']);

export { scannerRemaining, tokenizerRemaining } from './scanner';

const ALL_BUILTIN = new Set<string>([
  ...LIST_LIKE, ...SET_LIKE, ...MAP_LIKE, 'Scanner', 'Random',
]);

export function isBuiltinCollection(className: string): boolean {
  return ALL_BUILTIN.has(className);
}

/** Methods that change a collection: an immutable one (List.of, an unmodifiable view, …) throws UnsupportedOperationException for each. */
const MUTATORS = new Set([
  'add', 'addAll', 'addFirst', 'addLast', 'offer', 'offerFirst', 'offerLast', 'push', 'pop',
  'poll', 'pollFirst', 'pollLast', 'remove', 'removeAll', 'retainAll', 'removeIf', 'removeFirst', 'removeLast',
  'removeFirstOccurrence', 'removeLastOccurrence', 'clear', 'set', 'sort', 'replaceAll',
  'put', 'putAll', 'putIfAbsent', 'replace', 'merge', 'compute', 'computeIfAbsent', 'computeIfPresent',
  'pollFirstEntry', 'pollLastEntry', 'setValue', 'putFirst', 'putLast',
]);

// ── Errors ──

const failure = (cls: string, message?: string) => new StdlibError(message === undefined ? cls : `${cls}: ${message}`);
const unsupported = (message?: string) => failure('UnsupportedOperationException', message);
const noSuchElement = () => failure('NoSuchElementException');
const nullPointer = (detail?: string) => failure('NullPointerException', detail);
const NULL_KEY_HASH = 'Cannot invoke "Object.hashCode()" because "key" is null';
const concurrentModification = () => failure('ConcurrentModificationException');

// ── Collections, their state and their views ──

/** A library collection (or view) being operated on. */
interface Coll {
  ref: JavaObjectRef;
  obj: JavaObject;
  cls: string;
  ctx: StdlibContext;
}

function collOf(value: JavaValue | undefined, ctx: StdlibContext): Coll | undefined {
  const obj = builtinObject(value, ctx);
  return obj ? { ref: value as JavaObjectRef, obj, cls: libraryClass(obj), ctx } : undefined;
}

/** A collection passed as an argument: null is a NullPointerException, as in Java. */
function collArg(value: JavaValue | undefined, ctx: StdlibContext): Coll {
  const c = collOf(value, ctx);
  if (!c) throw nullPointer();
  return c;
}

const stateOf = (obj: JavaObject) => (obj.state ??= {});

/** The collections whose iterators never fail, going on from where they are whatever changed (#118). */
const WEAKLY_CONSISTENT = new Set(['EnumMap', 'EnumSet', 'ConcurrentHashMap', 'CopyOnWriteArrayList', 'ArrayBlockingQueue', 'LinkedBlockingQueue', 'ConcurrentLinkedQueue']);
/** The queues several threads may use at a time, which refuse null. The first two have room for so many elements and no more. */
const CONCURRENT_QUEUES = new Set(['ArrayBlockingQueue', 'LinkedBlockingQueue', 'ConcurrentLinkedQueue']);

/** What an iterator goes through: the collection as it is now, or for an EnumSet as it was. */
const iterated = (c: Coll, it: IterationState): readonly JavaValue[] => it.snapshot ?? collectionElements(c.obj, c.ctx.heap) ?? [];

/** Count a structural change (Java's modCount++), so iterators over the collection fail fast. */
function modified(obj: JavaObject): void {
  if (WEAKLY_CONSISTENT.has(libraryClass(obj)) && libraryClass(obj) !== 'CopyOnWriteArrayList') return; // that one's subLists count
  const state = stateOf(obj);
  state.modCount = (state.modCount ?? 0) + 1;
}

const viewTarget = (obj: JavaObject, ctx: StdlibContext) => builtinObject(obj.fields.get('__target__') ?? obj.fields.get('__unmodifiable__') ?? obj.fields.get('__reversed__'), ctx);

/** The collection a view shows, through views of views; the collection itself if it isn't a view. */
function rootOf(obj: JavaObject, ctx: StdlibContext): JavaObject {
  for (let next = viewTarget(obj, ctx); next; next = viewTarget(obj, ctx)) obj = next;
  return obj;
}

/** The modification count that iterators over a collection or view check: its root collection's. */
const modCountOf = (obj: JavaObject, ctx: StdlibContext) => rootOf(obj, ctx).state?.modCount ?? 0;

/** Is this a TreeSet, or a TreeMap's keys, sorted by the elements' own order? What its stream knows of them (#115). */
function inNaturalOrder(c: Coll): boolean {
  const tree = c.cls === 'KeySet' ? rootOf(c.obj, c.ctx) : c.obj;
  return ['TreeSet', 'TreeMap'].includes(libraryClass(tree)) && !tree.fields.has('__cmp__') && !tree.fields.has('__reversed__');
}

/** The elements of a collection or view in iteration order: live, except a subList's (a copy). */
function elements(c: Coll): JavaValue[] {
  if (c.cls === 'SubList') checkSubList(c);
  return collectionElements(c.obj, c.ctx.heap) ?? [];
}

/** The `__data__` array of a collection that has one, to change it. */
function data(c: Coll): JavaValue[] {
  c.obj.state?.settle?.();
  return backingArray(c.ref, c.ctx)!.elements;
}

const sizeOf = (c: Coll) => (c.cls === 'SubList' ? listSize(c) : elements(c).length);

/** A value as String.valueOf prints it, with the elements' own toString(). */
const text = (value: JavaValue, ctx: StdlibContext) => (ctx.stringify ? ctx.stringify(value) : javaValueToString(value, ctx.heap));

/** `o.equals(e)` for each element, as contains() and indexOf() ask (null matches null). */
const indexOfValue = (els: JavaValue[], o: JavaValue, ctx: StdlibContext) =>
  els.findIndex(e => (o.kind === 'null' ? e.kind === 'null' : valuesEqual(o, e, ctx)));

/** Objects.equals(expected, actual), with expected's equals(). */
const sameValue = (actual: JavaValue, expected: JavaValue, ctx: StdlibContext) =>
  expected.kind === 'null' ? actual.kind === 'null' : valuesEqual(expected, actual, ctx);

/**
 * Refuse a change the collection doesn't allow: none for an immutable one
 * (List.of, Collections.emptyList, …), and none that changes its size for a
 * fixed-size one (Arrays.asList).
 */
function requireChangeable(c: Coll, changesSize: boolean, message?: string): void {
  const restriction = c.obj.state?.restriction;
  if (restriction === 'immutable' || (restriction === 'fixedSize' && changesSize)) throw unsupported(message);
}

function setComparator(c: Coll, cmp: JavaValue | undefined): void {
  if (cmp && cmp.kind !== 'null') c.obj.fields.set('__cmp__', cmp);
}

/** A copy standing in for a view (headSet(), descendingMap(), …), which refuses changes since they wouldn't reach the original. */
function copyForView(value: JavaValue, view: string, ctx: StdlibContext): JavaValue {
  stateOf(collOf(value, ctx)!.obj).snapshotOf = view;
  return value;
}

/**
 * Asking one of List.of's, Set.of's or Map.of's collections (or a view of
 * one) about null is a NullPointerException (`List.of(1).contains(null)`),
 * in the words of the class each is.
 */
function checkNullQuery(c: Coll, method: string): void {
  const of = rootOf(c.obj, c.ctx), { restriction, madeBy } = of.state ?? {};
  if (restriction !== 'immutable' || madeBy || of.fields.has('__unmodifiable__') || c.obj.fields.has('__unmodifiable__')) return;
  const cls = libraryClass(of);
  if (!MAP_LIKE.has(cls)) throw nullPointer(SET_LIKE.has(cls) && [1, 2].includes(sizeOf(c)) ? 'Cannot invoke "Object.equals(Object)" because "o" is null' : undefined);
  const n = mapContents(of, c.ctx.heap)!.keys.length;
  throw nullPointer(n === 1 ? 'Cannot invoke "Object.equals(Object)" because "o" is null' : n && method.startsWith('get') ? 'Cannot invoke "Object.hashCode()" because "pk" is null' : undefined);
}
const NULL_QUERIES = new Set(['contains', 'indexOf', 'lastIndexOf', 'get', 'getOrDefault', 'containsKey', 'containsValue']);

// ── Construction ──

export function newBuiltin(className: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  if (className === 'PriorityQueue') return newPriorityQueue(args, ctx);
  if (LIST_LIKE.has(className)) {
    if (args[0]?.kind === 'null') throw nullPointer();
    if (args[0]?.kind === 'primitive' && javaValueToNumber(args[0]) < 0 && className !== 'ArrayDeque') {
      throw CONCURRENT_QUEUES.has(className) ? failure('IllegalArgumentException') : failure('IllegalArgumentException', `Illegal Capacity: ${javaValueToNumber(args[0])}`);
    }
    const source = collOf(args[0], ctx);
    const array = args[0]?.kind === 'arrayRef' ? ctx.heap.get(args[0].heapId) : undefined; // new CopyOnWriteArrayList<>(array)
    const items = source ? elements(source).slice() : array && isJavaArray(array) ? [...array.elements] : [];
    if ((className === 'ArrayDeque' || CONCURRENT_QUEUES.has(className)) && items.some(e => e.kind === 'null')) throw nullPointer();
    if (className.endsWith('BlockingQueue') && args[0]?.kind === 'primitive' && javaValueToNumber(args[0]) === 0) throw failure('IllegalArgumentException');
    const list = allocCollection(className, items, 'Object', ctx);
    if (className === 'Vector' && args.length) stateOf(collOf(list, ctx)!.obj).capacity = source ? items.length : javaValueToNumber(args[0]);
    if (className.endsWith('BlockingQueue') && args.length && !source) stateOf(collOf(list, ctx)!.obj).capacity = javaValueToNumber(args[0]);
    return list;
  }
  if (SET_LIKE.has(className)) {
    if (args[0]?.kind === 'null') throw nullPointer();
    const source = collOf(args[0], ctx);
    const set = collOf(allocCollection(className, [], 'Object', ctx), ctx)!;
    if (className === 'TreeSet') {
      // new TreeSet<>(sortedSet) keeps its comparator.
      setComparator(set, args.find(a => isComparator(a, ctx)) ?? (source?.cls === 'TreeSet' ? comparatorOf(source.ref, ctx) : undefined));
    } else {
      // HashSet(Collection c) sizes its table for max(c.size(), 12) elements (JDK 19+).
      const requested = args[0]?.kind === 'primitive' ? javaValueToNumber(args[0])
        : source ? Math.ceil(Math.max(elements(source).length, 12) / 0.75) : undefined;
      if (requested !== undefined && requested < 0) throw failure('IllegalArgumentException', `Illegal initial capacity: ${requested}`);
      stateOf(set.obj).table = newTable(requested);
    }
    if (source) setAddAll(set, source);
    return set.ref;
  }
  if (MAP_LIKE.has(className)) {
    if (args[0]?.kind === 'null') throw nullPointer();
    const source = collOf(args[0], ctx);
    const map = collOf(allocMap(className, [], [], ctx), ctx)!;
    if (className === 'EnumMap') {
      // new EnumMap<>(Day.class), or a copy of a map of enum keys.
      if (source && source.cls !== 'EnumMap' && !Object.hasOwn(mapContents(source.obj, ctx.heap)?.keys ?? [], 0) && mapContents(source.obj, ctx.heap)) throw failure('IllegalArgumentException', 'Specified map is empty');
    } else if (className === 'ConcurrentHashMap') {
      const requested = args[0]?.kind === 'primitive' ? javaValueToNumber(args[0]) : undefined;
      if (requested !== undefined && requested < 0) throw failure('IllegalArgumentException');
      stateOf(map.obj).table = newConcurrentTable(requested, args[1] ? javaValueToNumber(args[1]) : undefined);
      if (source) stateOf(map.obj).table!.initialCapacity = 16;
    } else if (className === 'Hashtable') {
      const requested = args[0]?.kind === 'primitive' ? javaValueToNumber(args[0]) : source ? Math.max(2 * (mapContents(source.obj, ctx.heap)?.keys.length ?? 0), 11) : 11;
      if (requested < 0) throw failure('IllegalArgumentException', `Illegal Capacity: ${requested}`);
      stateOf(map.obj).table = { capacity: Math.max(requested, 1), initialCapacity: 0, hashes: [] };
    } else if (className === 'TreeMap') {
      setComparator(map, args.find(a => isComparator(a, ctx)) ?? (source?.cls === 'TreeMap' ? comparatorOf(source.ref, ctx) : undefined));
    } else {
      const requested = args[0]?.kind === 'primitive' ? javaValueToNumber(args[0]) : undefined;
      if (requested !== undefined && requested < 0) throw failure('IllegalArgumentException', `Illegal initial capacity: ${requested}`);
      stateOf(map.obj).table = newTable(requested);
      if (className === 'LinkedHashMap' && args[2] && javaValueToBoolean(args[2])) stateOf(map.obj).accessOrder = true;
    }
    // A copy constructor, new HashMap<>(other), sizes the table for the other map, then puts its entries.
    const contents = source ? mapContents(source.obj, ctx.heap) : undefined;
    if (contents) putAll(map, contents.keys.slice(), contents.values.slice(), source);
    return map.ref;
  }
  if (className === 'SimpleEntry' || className === 'SimpleImmutableEntry') {
    const from = args.length === 1 ? collArg(args[0], ctx) : undefined;
    const [key, value] = from ? [entryMethod(from, 'getKey', [])!, entryMethod(from, 'getValue', [])!] : args;
    return className === 'SimpleEntry' ? newEntry(key, value, undefined, ctx) : immutableEntry(key, value, ctx);
  }
  if (className === 'Scanner') return newScanner(args, ctx);
  if (className === 'StringTokenizer') return newStringTokenizer(args, ctx);
  if (className === 'Random') return newRandom(args, ctx);
  if (isExceptionClass(className)) return newException(className, args, ctx);
  return definedClass(className)?.create?.(args, ctx);
}

/** An immutable list: List.of, List.copyOf and a stream's toList(), or one `madeBy` Collections, whose index errors differ. */
export function immutableList(items: JavaValue[], ctx: StdlibContext, madeBy?: string): JavaValue {
  const list = allocCollection('ArrayList', items, 'Object', ctx);
  Object.assign(stateOf(collOf(list, ctx)!.obj), { restriction: 'immutable', madeBy });
  return list;
}

/** An immutable set (Set.of, Set.copyOf, Collections.emptySet, singleton). Set.of rejects duplicates. */
export function immutableSet(items: JavaValue[], rejectDuplicates: boolean, ctx: StdlibContext, madeBy?: string): JavaValue {
  const set = collOf(allocCollection('LinkedHashSet', [], 'Object', ctx), ctx)!;
  stateOf(set.obj).table = newTable();
  if (items.length <= (madeBy ? 1 : 2)) {
    // So few are compared, without a hash code (#165).
    const same = items.length === 2 && valuesEqual(items[0], items[1], ctx);
    if (same && rejectDuplicates) throw failure('IllegalArgumentException', `duplicate element: ${text(items[0], ctx)}`);
    data(set).push(...(same ? items.slice(1) : items));
  } else for (const e of items) {
    if (!setAdd(set, e) && rejectDuplicates) throw failure('IllegalArgumentException', `duplicate element: ${text(e, ctx)}`);
  }
  Object.assign(stateOf(set.obj), { restriction: 'immutable', madeBy });
  return set.ref;
}

/** An immutable map (Map.of, Map.copyOf, Collections.emptyMap, singletonMap). Map.of rejects duplicate keys. */
export function immutableMap(keys: JavaValue[], values: JavaValue[], rejectDuplicates: boolean, ctx: StdlibContext, madeBy?: string): JavaValue {
  const map = collOf(allocMap('LinkedHashMap', [], [], ctx), ctx)!;
  stateOf(map.obj).table = newTable();
  if (keys.length === 1) { keysOf(map).push(keys[0]); valuesOf(map).push(values[0]); }
  else keys.forEach((k, i) => {
    if (rejectDuplicates && mapFind(map, k) >= 0) throw failure('IllegalArgumentException', `duplicate key: ${text(k, ctx)}`);
    mapPut(map, k, values[i]);
  });
  Object.assign(stateOf(map.obj), { restriction: 'immutable', madeBy });
  return map.ref;
}

/**
 * Arrays.asList: a fixed-size list. Given an array of objects it is a view of
 * that array: both are the same storage, so a change to either shows in the other.
 */
export function fixedSizeList(array: JavaValue, ctx: StdlibContext): JavaValue {
  const backing = array.kind === 'arrayRef' ? ctx.heap.get(array.heapId) : undefined;
  if (backing && isJavaArray(backing)) backing.backsList = true;
  const heapId = ctx.allocObject('ArrayList', new Map<string, JavaValue>([['__data__', array]]));
  const list: JavaValue = { kind: 'objectRef', heapId, className: 'ArrayList' };
  stateOf(collOf(list, ctx)!.obj).restriction = 'fixedSize';
  return list;
}

/** An EnumSet (#118): its constants in their order, and (not drawn) all those its enum has. */
export function enumSet(items: readonly JavaValue[], universe: readonly JavaValue[], ctx: StdlibContext): JavaValue {
  const set = collOf(allocCollection('EnumSet', [], 'Object', ctx), ctx)!;
  set.obj.native = universe;
  for (const e of items) setAdd(set, e);
  return set.ref;
}

/** An unmodifiable view (Collections.unmodifiableList, …): reads go to the collection, changes are refused. */
export function unmodifiableView(value: JavaValue, ctx: StdlibContext, madeBy?: string): JavaValue {
  const target = collArg(value, ctx);
  const heapId = ctx.allocObject(target.cls, new Map<string, JavaValue>([['__unmodifiable__', target.ref]]));
  const view: JavaValue = { kind: 'objectRef', heapId, className: target.cls };
  Object.assign(stateOf(collOf(view, ctx)!.obj), { restriction: 'immutable', madeBy });
  return view;
}

// ── Dispatch ──

export function callInstanceMethod(
  ref: JavaValue,
  method: string,
  args: JavaValue[],
  ctx: StdlibContext,
): JavaValue | undefined {
  if (ref.kind !== 'objectRef') return undefined;
  const self = builtinObject(ref, ctx);
  const cls = self ? libraryClass(self) : ref.className;
  const defined = self && definedClass(cls);
  if (defined) return defined.call?.({ ref, obj: self }, method, args, ctx) ?? definedMethod(defined, ref, self, method, args, ctx);
  if (cls === 'Scanner') return scannerMethod(ref, method, args, ctx);
  if (cls === 'StringTokenizer') return tokenizerMethod(ref, method, args, ctx);
  if (cls === 'Random') return randomMethod(ref, method, args, ctx);
  if (cls === 'Comparator') return functionalMethod(ref, method, args, ctx) ?? comparatorMethod(ref, method, args, ctx);
  // The library's own function objects (Function.identity(), f.andThen(g), …), streams and Optionals (#16).
  if (FUNCTION_CLASSES.has(cls)) {
    if (method.startsWith('apply') || method === 'test' || method === 'accept') return applyFunction(ref, method, args, ctx);
    return functionalMethod(ref, method, args, ctx);
  }
  if (isStreamClass(cls)) return streamMethod(ref, method, args, ctx);
  if (isOptionalClass(cls)) {
    // Optional.stream() (Java 9, #75): its value, or nothing.
    if (method === 'stream' && cls === 'Optional') {
      const value = builtinObject(ref, ctx)?.fields.get('value');
      return streamOf('ref', () => (value === undefined ? [] : [value]), 'Optional.stream()', ref, ctx);
    }
    if (method === 'stream') {
      const value = builtinObject(ref, ctx)?.fields.get('value');
      const kind = cls.slice('Optional'.length);
      return streamStatic(`${kind}Stream`, value ? 'of' : 'empty', value ? [value] : [], ctx);
    }
    return optionalMethod(ref, method, args, ctx);
  }
  if (isExceptionClass(cls)) return exceptionMethod(ref, method, ctx);
  const c = collOf(ref, ctx);
  if (!c) return undefined;
  if (cls === 'Iterator') return iteratorMethod(c, method, args);
  if (cls === 'ListIterator') return listIteratorMethod(c, method, args) ?? iteratorMethod(c, method, args);
  const state = c.obj.state;
  if (MUTATORS.has(method)) {
    if (state?.restriction === 'immutable') {
      const unchanged = changesNothing(c, method, args);
      if (unchanged) return unchanged;
      throw unsupported();
    }
    if (state?.snapshotOf) throw new StdlibError(`Changing the result of ${state.snapshotOf} isn't supported in JavaTutor yet, since it is a copy here, not a view`);
  }
  if (args[0]?.kind === 'null' && NULL_QUERIES.has(method)) checkNullQuery(c, method);
  const viewed = viewOf(c);
  if (viewed) {
    const asked = viewMethod(viewed, c, method, args);
    if (asked) return asked;
    startReading(c.obj, ctx.heap);
    if (method === 'toString') return javaString(text(ref, ctx));
  }
  if (c.obj.fields.has('__reversed__')) return reversedMethod(c, method, args);
  if (method === 'clone' && args.length === 0 && CLONEABLE.has(cls) && c.obj.fields.size > 0 && !state?.restriction && !state?.view) return cloneOf(c);
  if (cls === 'MapEntry') return entryMethod(c, method, args);
  if ((method === 'stream' || method === 'parallelStream') && args.length === 0 && collectionElements(c.obj, ctx.heap)) return collectionStream(ref, ctx, inNaturalOrder(c));
  if (method === 'spliterator' && args.length === 0 && collectionElements(c.obj, ctx.heap)) {
    let it: ReturnType<typeof forEachIterator>, given = 0;
    return newSpliterator({
      next: () => { it ??= forEachIterator(ref, ctx)!; if (!it.hasNext()) return undefined; given++; return it.next(); },
      left: () => collectionElements(c.obj, ctx.heap)!.length - given,
    }, ctx);
  }
  if (FUNCTIONAL_METHODS.has(method)) {
    const r = collectionFunctional(ref, method, args, mapContents(c.obj, ctx.heap) !== undefined, ctx);
    if (r) return r;
  }
  if (c.obj.fields.has('__unmodifiable__')) return unmodifiableMethod(c, method, args);
  switch (cls) {
    case 'KeySet': case 'Values': case 'EntrySet': return mapViewMethod(c, method, args);
    case 'SubList': return listMethod(c, method, args);
    case 'PriorityQueue': return priorityQueueMethod(c, method, args);
    case 'ArrayDeque': return dequeMethod(c, method, args) ?? collectionMethod(c, method, args);
    case 'LinkedList': return dequeMethod(c, method, args) ?? listMethod(c, method, args);
    case 'ArrayBlockingQueue': case 'LinkedBlockingQueue': case 'ConcurrentLinkedQueue': return queueMethod(c, method, args);
    case 'CopyOnWriteArrayList': {
      if (method !== 'addIfAbsent' && method !== 'addAllAbsent') break;
      const before = data(c).length;
      for (const e of method === 'addIfAbsent' ? args : elements(collArg(args[0], ctx)).slice()) if (indexOfValue(data(c), e, ctx) < 0) data(c).push(e);
      return method === 'addIfAbsent' ? javaBool(data(c).length > before) : javaInt(data(c).length - before);
    }
    case 'Stack': return stackMethod(c, method, args) ?? listMethod(c, method, args);
  }
  if (LIST_LIKE.has(cls)) return listMethod(c, method, args);
  if (SET_LIKE.has(cls)) return setMethod(c, method, args);
  if (MAP_LIKE.has(cls)) return mapMethod(c, method, args);
  return undefined;
}

/**
 * A change that Collections.emptyList(), singletonList(), nCopies() and
 * their sets and maps are asked for and that changes nothing: unlike
 * List.of's, whose every such method refuses, they have AbstractCollection's,
 * which refuse only once there is something to change (#159). Undefined for
 * one they refuse.
 */
function changesNothing(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const { ctx } = c, { madeBy } = c.obj.state!;
  if (!madeBy || !/^(empty|singleton|nCopies)/.test(madeBy)) return undefined;
  const map = mapContents(c.obj, ctx.heap);
  const es = map ? map.keys : elements(c);
  const none = es.length === 0;
  const isEmpty = (v: JavaValue) => { const o = collArg(v, ctx); return (mapContents(o.obj, ctx.heap)?.keys ?? elements(o)).length === 0; };
  if (map) {
    switch (method) {
      case 'remove': return args.length === 1 && mapFind(c, args[0]) < 0 ? javaNull() : undefined;
      case 'putAll': return isEmpty(args[0]) ? javaNull() : undefined;
      case 'clear': case 'replaceAll': return none ? javaNull() : undefined;
    }
    return undefined;
  }
  switch (method) {
    case 'addAll': return isEmpty(args.at(-1)!) ? javaBool(false) : undefined;
    case 'remove': return !isIndexArgument(args[0]) && !es.some(e => valuesEqual(args[0], e, ctx)) ? javaBool(false) : undefined;
    case 'removeAll': case 'retainAll': return es.every(e => javaValueToBoolean(callInstanceMethod(args[0], 'contains', [e], ctx)!) === (method === 'retainAll')) ? javaBool(false) : undefined;
    case 'removeIf': return none || (madeBy === 'nCopies' && es.every(e => !javaValueToBoolean(applyFunction(args[0], 'test', [e], ctx)))) ? javaBool(false) : undefined;
    case 'sort': return none || madeBy === 'singletonList' ? javaNull() : undefined;
    case 'clear': case 'replaceAll': return none ? javaNull() : undefined;
    case 'removeFirst': case 'removeLast': if (none) throw noSuchElement();
  }
  return undefined;
}

/** What every object of a class from registry.ts has, from how it prints and compares. */
function definedMethod(cls: LibraryClass, ref: JavaObjectRef, obj: JavaObject, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  switch (`${method}/${args.length}`) {
    case 'toString/0': return cls.text ? javaString(cls.text(obj, ctx, ref)) : undefined;
    case 'equals/1': return javaBool(valuesEqual(ref, args[0], ctx));
    case 'hashCode/0': return cls.hash ? javaInt(cls.hash(obj, ctx)) : undefined;
    case 'compareTo/1': return cls.compare ? javaInt(compareValues(ref, args[0], ctx)) : undefined;
  }
  return undefined;
}

/** The collection classes with a public clone(). */
const CLONEABLE = new Set(['ArrayList', 'LinkedList', 'Vector', 'Stack', 'ArrayDeque', 'CopyOnWriteArrayList', ...SET_LIKE, ...[...MAP_LIKE].filter(m => m !== 'ConcurrentHashMap')]);

/** clone(): another collection of the class with the same elements (a shallow copy), order and comparator. */
function cloneOf(c: Coll): JavaValue {
  const { ctx } = c;
  const map = mapContents(c.obj, ctx.heap);
  const tree = isTree(c.cls);
  if (!map && !SET_LIKE.has(c.cls)) return newBuiltin(c.cls, [c.ref], ctx)!;
  if (tree && !isEnumKeyed(c.cls)) return newBuiltin(c.cls, [c.ref], ctx)!; // a copy of its tree, comparing nothing
  const copy = collOf(c.cls === 'EnumSet' ? allocCollection('EnumSet', [], 'Object', ctx) : newBuiltin(c.cls, tree ? [comparatorOf(c.ref, ctx) ?? javaNull()].filter(x => x.kind !== 'null') : [], ctx), ctx)!;
  if (c.obj.state?.accessOrder) stateOf(copy.obj).accessOrder = true;
  if (c.obj.native) copy.obj.native = c.obj.native;
  if (c.cls === 'Hashtable') {
    // The buckets as they are.
    keysOf(copy).push(...map!.keys);
    valuesOf(copy).push(...map!.values);
    copy.obj.state!.table = { ...c.obj.state!.table!, hashes: [...c.obj.state!.table!.hashes] };
    return copy.ref;
  }
  if (map) putAll(copy, map.keys.slice(), map.values.slice());
  else {
    const els = elements(c).slice();
    // HashSet.clone() copies its map, whose table is sized as putMapEntries sizes it.
    if (!tree) presize(tableOf(copy), [data(copy)], els.length, bucketOrdered(c.cls));
    for (const e of els) setAdd(copy, e);
  }
  return copy.ref;
}

/** Methods of a library comparator such as Collections.reverseOrder(). */
function comparatorMethod(ref: JavaValue, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  if (method === 'compare') return javaInt(compareWith(ref, args[0], args[1], ctx));
  if (method === 'reversed') return libraryComparator('reverse', ref, ctx);
  return undefined;
}

// ── What every collection has ──

/** Whether a collection contains a value, as its contains() decides: a hash or tree lookup for sets (and a map's keys), equals() for the rest. */
function containsValue(c: Coll, v: JavaValue): boolean {
  if (v.kind === 'null') checkNullQuery(c, 'contains');
  if (c.obj.fields.has('__unmodifiable__')) return containsValue(collOf(c.obj.fields.get('__unmodifiable__'), c.ctx)!, v);
  if (c.obj.fields.has('__reversed__')) return containsValue(collOf(c.obj.fields.get('__reversed__'), c.ctx)!, v);
  if (SET_LIKE.has(c.cls)) return setFind(c, v) >= 0;
  if (c.cls === 'KeySet') return mapFind(parentOf(c), v) >= 0;
  if (c.cls === 'EntrySet') return entryIndex(parentOf(c), v) >= 0;
  return indexOfValue(elements(c), v, c.ctx) >= 0;
}

// How equals() asks the other map for each of its keys, and its own set for each of the other's elements.
lookUp.key = (map, key, ctx) => {
  const c = collOf(map, ctx)!, inner = c.obj.fields.get('__unmodifiable__') ?? c.obj.fields.get('__reversed__');
  if (inner) return lookUp.key(inner, key, ctx);
  const i = mapFind(c, key);
  return i < 0 ? undefined : valuesOf(c)[i];
};
lookUp.element = (set, element, ctx) => containsValue(collOf(set, ctx)!, element);

/** Add to any collection, for addAll(): true if it changed. */
function addValue(c: Coll, v: JavaValue): boolean {
  if (SET_LIKE.has(c.cls)) return setAdd(c, v);
  if (c.cls === 'PriorityQueue') { priorityQueueOffer(c, v); return true; }
  if (c.cls === 'ArrayDeque') { if (v.kind === 'null') throw nullPointer(); data(c).push(v); modified(c.obj); return true; }
  if (CONCURRENT_QUEUES.has(c.cls)) return javaValueToBoolean(queueMethod(c, 'add', [v])!);
  if (isNewKeySet(c)) return mapPut(parentOf(c), v, javaBool(true)).kind === 'null';
  if (c.cls === 'KeySet' || c.cls === 'Values' || c.cls === 'EntrySet') throw unsupported();
  requireChangeable(c, true);
  listInsert(c, listSize(c), v);
  return true;
}

/**
 * Remove the element at an iteration index, for Iterator.remove(),
 * removeAll() and retainAll(). A PriorityQueue returns an element it had to
 * move before that index (see its iterator).
 */
function removeAtIndex(c: Coll, i: number): JavaValue | undefined {
  if (c.obj.fields.has('__unmodifiable__')) throw unsupported();
  switch (c.cls) {
    case 'PriorityQueue': return priorityQueueRemoveAt(c, i);
    case 'ArrayDeque': data(c).splice(i, 1); modified(c.obj); return undefined;
    case 'ArrayBlockingQueue': case 'LinkedBlockingQueue': case 'ConcurrentLinkedQueue': queueRemoveAt(c, i); return undefined;
    case 'KeySet': case 'Values': mapRemoveAt(parentOf(c), i); return undefined;
    case 'EntrySet': {
      const map = parentOf(c);
      const key = entryField(data(c)[i], 'key', c.ctx), at = keysOf(map).indexOf(key), j = at >= 0 ? at : mapFind(map, key);
      if (j >= 0) mapRemoveAt(map, j);
      data(c).splice(i, 1);
      return undefined;
    }
  }
  if (SET_LIKE.has(c.cls)) { setRemoveAt(c, i); return undefined; }
  requireChangeable(c, true, 'remove');
  listRemoveAt(c, i);
  return undefined;
}

function clearAll(c: Coll): void {
  if (c.obj.fields.has('__unmodifiable__')) throw unsupported();
  if (c.cls === 'KeySet' || c.cls === 'Values' || c.cls === 'EntrySet') {
    mapClear(parentOf(c));
    if (c.cls === 'EntrySet') data(c).length = 0;
    return;
  }
  if (c.cls === 'SubList') {
    requireChangeable(c, listSize(c) > 0);
    for (let i = listSize(c) - 1; i >= 0; i--) listRemoveAt(c, i);
    return;
  }
  requireChangeable(c, data(c).length > 0);
  if (c.obj.state?.view) {
    for (let i = data(c).length - 1; i >= 0; i--) setRemoveAt(c, i);
    return;
  }
  data(c).length = 0;
  if (c.obj.state?.table) c.obj.state.table.hashes.length = 0; // a HashSet keeps its capacity
  modified(c.obj);
}

/** The classes whose bulk removals test every element before they remove one (their bulkRemove or removeIf); the others remove as they go, as AbstractCollection does. */
const TESTS_FIRST = new Set(['ArrayList', 'Vector', 'Stack', 'ArrayDeque', 'PriorityQueue', 'CopyOnWriteArrayList']);

/**
 * Remove the elements a test picks (removeIf, removeAll, retainAll): true if
 * any were. The test may be the program's code (#104): what it sees of the
 * collection, and what is gone if it throws, is what the class's own method
 * leaves, and a change it makes is a ConcurrentModificationException.
 */
function removeWhere(c: Coll, test: (e: JavaValue) => boolean): boolean {
  if (!TESTS_FIRST.has(libraryClass(rootOf(c.obj, c.ctx)))) {
    const it = startIteration(c);
    let removed = false;
    while (hasNext(c, it)) {
      if (!test(next(c, it))) continue;
      removeCurrent(c, it);
      removed = true;
    }
    return removed;
  }
  // PriorityQueue.bulkRemove counts as a change even when nothing goes.
  if (c.cls === 'PriorityQueue') modified(c.obj);
  const before = modCountOf(c.obj, c.ctx);
  const els = elements(c).slice();
  const doomed = els.map(test);
  if (modCountOf(c.obj, c.ctx) !== before) throw concurrentModification();
  if (!doomed.includes(true)) return false;
  if (c.cls === 'PriorityQueue') {
    // The others keep their order in the array, which is then made a heap again.
    data(c).splice(0, els.length, ...els.filter((_, i) => !doomed[i]));
    heapify(c);
    return true;
  }
  for (let i = els.length - 1; i >= 0; i--) if (doomed[i]) removeAtIndex(c, i);
  return true;
}

/** removeAll(other). A set larger than `other` removes each of its elements by its own lookup (AbstractSet.removeAll), so by its comparator if it has one. */
function removeAll(c: Coll, other: Coll): boolean {
  if ((SET_LIKE.has(c.cls) || c.cls === 'KeySet' || c.cls === 'EntrySet') && sizeOf(c) > sizeOf(other)) {
    let removed = false;
    for (const e of elements(other).slice()) removed = javaValueToBoolean(callInstanceMethod(c.ref, 'remove', [e], c.ctx) ?? javaBool(false)) || removed;
    return removed;
  }
  return removeWhere(c, e => containsValue(other, e));
}

/** toArray() is an Object[]; toArray(T[] a) fills a if it is big enough (a null after the last), else a new T[]. */
function toArray(c: Coll, target: JavaValue | undefined): JavaValue {
  const els = elements(c).slice();
  // toArray(String[]::new) (#71): the generator makes an empty array of the type, then toArray(T[]) does the rest, as Collection's default does.
  if (target && target.kind === 'objectRef') target = applyFunction(target, 'apply', [javaInt(0)], c.ctx);
  const arr = target?.kind === 'arrayRef' ? c.ctx.heap.get(target.heapId) : undefined;
  if (target && arr && isJavaArray(arr)) {
    if (arr.elements.length < els.length) return { kind: 'arrayRef', heapId: c.ctx.allocArray(arr.elementType, els) };
    els.forEach((e, i) => { arr.elements[i] = e; });
    if (arr.elements.length > els.length) arr.elements[els.length] = javaNull();
    return target;
  }
  return { kind: 'arrayRef', heapId: c.ctx.allocArray('Object', els) };
}

/** Methods every collection has (java.util.Collection's), for what a class's own methods don't cover. */
function collectionMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const { ctx } = c;
  switch (method) {
    case 'size': return javaInt(sizeOf(c));
    case 'isEmpty': return javaBool(sizeOf(c) === 0);
    case 'contains': return javaBool(containsValue(c, args[0]));
    case 'containsAll': return javaBool(elements(collArg(args[0], ctx)).every(e => containsValue(c, e)));
    case 'addAll': {
      let changed = false;
      for (const e of elements(collArg(args[0], ctx)).slice()) changed = addValue(c, e) || changed;
      return javaBool(changed);
    }
    case 'removeAll': return javaBool(removeAll(c, collArg(args[0], ctx)));
    case 'retainAll': { const other = collArg(args[0], ctx); return javaBool(removeWhere(c, e => !containsValue(other, e))); }
    case 'clear': clearAll(c); return javaNull();
    case 'iterator': return makeIterator(c);
    case 'toArray': return toArray(c, args[0]);
    case 'toString': return javaString(text(c.ref, ctx));
    case 'equals': return javaBool(valuesEqual(c.ref, args[0], ctx));
    case 'hashCode': return javaInt(hashCodeOf(c.ref, ctx));
  }
  return undefined;
}

// ── Lists: ArrayList, LinkedList, Vector, Stack, and subList() ──

const fieldInt = (obj: JavaObject, name: string) => javaValueToNumber(obj.fields.get(name)!);
const parentOf = (c: Coll) => collOf(c.obj.fields.get('__target__'), c.ctx)!;

/** A subList is invalid once its parent changed size other than through it (ConcurrentModificationException). */
function checkSubList(c: Coll): void {
  if ((c.obj.state?.modCount ?? 0) !== modCountOf(c.obj, c.ctx)) throw concurrentModification();
}

/** After a change made through a subList: its new size, and the parent's count it expects now. */
function subListChanged(c: Coll, delta: number): void {
  c.obj.fields.set('__size__', javaInt(fieldInt(c.obj, '__size__') + delta));
  stateOf(c.obj).modCount = modCountOf(c.obj, c.ctx);
}

function listSize(c: Coll): number {
  if (c.cls !== 'SubList') return data(c).length;
  checkSubList(c);
  return fieldInt(c.obj, '__size__');
}

function listGet(c: Coll, i: number): JavaValue {
  if (c.cls !== 'SubList') return data(c)[i];
  checkSubList(c);
  return listGet(parentOf(c), fieldInt(c.obj, '__offset__') + i);
}

function listSet(c: Coll, i: number, v: JavaValue): void {
  if (c.cls !== 'SubList') {
    // Arrays.asList writes through to its array, which holds only its element type (#67).
    const array = backingArray(c.ref, c.ctx)!;
    const refused = c.ctx.storeCheck?.(v, array.elementType);
    if (refused !== undefined) throw new StdlibError(`ArrayStoreException: ${refused}`);
    if (c.cls === 'CopyOnWriteArrayList' && array.elements[i] !== v) modified(c.obj); // another array, which its subLists notice
    array.elements[i] = v;
    return;
  }
  checkSubList(c);
  listSet(parentOf(c), fieldInt(c.obj, '__offset__') + i, v);
}

function listInsert(c: Coll, i: number, v: JavaValue): void {
  if (c.cls === 'Vector' || c.cls === 'Stack') roomFor(c, data(c).length + 1);
  if (c.cls !== 'SubList') { data(c).splice(i, 0, v); modified(c.obj); return; }
  checkSubList(c);
  listInsert(parentOf(c), fieldInt(c.obj, '__offset__') + i, v);
  subListChanged(c, 1);
}

function listRemoveAt(c: Coll, i: number): JavaValue {
  if (c.cls !== 'SubList') { const [removed] = data(c).splice(i, 1); modified(c.obj); return removed; }
  checkSubList(c);
  const removed = listRemoveAt(parentOf(c), fieldInt(c.obj, '__offset__') + i);
  subListChanged(c, -1);
  return removed;
}

/** A Vector's capacity once it holds `size` elements: it starts at 10 (or as asked), and doubles. */
function roomFor(c: Coll, size: number): number {
  const state = stateOf(c.obj);
  let capacity = state.capacity ?? 10;
  if (size > capacity) capacity = Math.max(2 * capacity, size);
  return (state.capacity = capacity);
}

/** The exception for a bad index, with the message each class gives. */
function indexError(c: Coll, i: number, n: number, adding: boolean): StdlibError {
  if (c.cls === 'LinkedList') return failure('IndexOutOfBoundsException', `Index: ${i}, Size: ${n}`);
  if (c.cls === 'Vector' || c.cls === 'Stack') {
    // A negative index gets as far as the array, whose length is the capacity.
    return failure('ArrayIndexOutOfBoundsException', adding ? (i > n ? `${i} > ${n}` : `arraycopy: source index ${i} out of bounds for object array[${roomFor(c, n + 1)}]`)
      : i >= 0 ? `Array index out of range: ${i}` : `Index ${i} out of bounds for length ${roomFor(c, n)}`);
  }
  if (adding) return failure('IndexOutOfBoundsException', `Index: ${i}, Size: ${n}`);
  const { restriction, madeBy } = c.obj.state ?? {};
  if (restriction === 'immutable' && c.cls !== 'SubList') {
    if (madeBy === 'emptyList') return failure('IndexOutOfBoundsException', `Index: ${i}`);
    if (madeBy === 'singletonList') return failure('IndexOutOfBoundsException', `Index: ${i}, Size: 1`);
    // List.of keeps one or two elements in fields, more in an array.
    if (!madeBy && (n === 1 || n === 2)) return failure('IndexOutOfBoundsException', `Index: ${i} Size: ${n}`);
  }
  // Arrays.asList, a longer List.of, a stream's toList() and a CopyOnWriteArrayList index their array directly.
  const direct = c.cls === 'CopyOnWriteArrayList' || (restriction !== undefined && c.cls !== 'SubList' && (!madeBy || madeBy === 'toList'));
  return failure(direct ? 'ArrayIndexOutOfBoundsException' : 'IndexOutOfBoundsException', `Index ${i} out of bounds for length ${n}`);
}

/**
 * remove(int) or remove(Object)? An int, short, byte or char argument is an
 * index (char widens to int); a boxed value (remove(Integer.valueOf(40))) or
 * anything else, an element.
 */
const isIndexArgument = (v: JavaValue | undefined) =>
  v?.kind === 'primitive' && !v.boxed && (v.javaType === 'int' || v.javaType === 'short' || v.javaType === 'byte' || v.javaType === 'char');

function newSubList(parent: Coll, from: number, to: number): JavaValue {
  const { ctx } = parent;
  const heapId = ctx.allocObject('SubList', new Map<string, JavaValue>([
    ['__target__', parent.ref],
    ['__offset__', javaInt(from)],
    ['__size__', javaInt(to - from)],
  ]));
  const sub = collOf({ kind: 'objectRef', heapId, className: 'SubList' }, ctx)!;
  sub.obj.state = { modCount: modCountOf(parent.obj, ctx), restriction: parent.obj.state?.restriction };
  return sub.ref;
}

/** Sort a list (List.sort, Collections.sort) with Java's TimSort (#69). ArrayList and Vector count it as a change. */
/** list.sort(): an array's list sorts its own elements, which a comparator that prints the list sees move (#158); another sorts a copy, and sets each. */
function sortList(c: Coll, cmp: JavaValue | undefined): void {
  if ((c.cls === 'ArrayList' || c.cls === 'Vector' || c.cls === 'Stack') && !c.obj.fields.has('__reversed__')) {
    const es = data(c), before = c.obj.state?.modCount;
    timSort(es, 0, es.length, (a, b) => compareWith(cmp, a, b, c.ctx));
    if (c.obj.state?.modCount !== before) throw failure('ConcurrentModificationException');
    modified(c.obj);
    return;
  }
  const sorted = elements(c).slice();
  timSort(sorted, 0, sorted.length, (a, b) => compareWith(cmp, a, b, c.ctx));
  sorted.forEach((e, i) => listSet(c, i, e));
}

function listMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const { ctx } = c;
  const index = (v: JavaValue) => javaValueToNumber(v) | 0;
  const checkIndex = (i: number) => { const n = listSize(c); if (i < 0 || i >= n) throw indexError(c, i, n, false); return i; };
  /** As Vector's own methods, older than List's, check an index. */
  const checkElement = (i: number, removing = false) => {
    const n = listSize(c);
    if (i >= n) throw failure('ArrayIndexOutOfBoundsException', `${i} >= ${n}`);
    if (i < 0 && removing) throw failure('ArrayIndexOutOfBoundsException', `Array index out of range: ${i}`);
    return checkIndex(i);
  };
  const checkPosition = (i: number) => { const n = listSize(c); if (i < 0 || i > n) throw indexError(c, i, n, true); return i; };
  switch (method) {
    case 'elementAt': return listGet(c, checkElement(index(args[0])));
    case 'get': return listGet(c, checkIndex(index(args[0])));
    case 'set': {
      requireChangeable(c, false);
      const i = checkIndex(index(args[0]));
      const old = listGet(c, i);
      listSet(c, i, args[1]);
      return old;
    }
    case 'setElementAt': requireChangeable(c, false); listSet(c, checkElement(index(args[1])), args[0]); return javaNull();
    case 'add': case 'addElement':
      requireChangeable(c, true);
      if (args.length === 2) { listInsert(c, checkPosition(index(args[0])), args[1]); return javaNull(); }
      listInsert(c, listSize(c), args[0]);
      return method === 'add' ? javaBool(true) : javaNull();
    case 'insertElementAt': requireChangeable(c, true); listInsert(c, checkPosition(index(args[1])), args[0]); return javaNull();
    case 'addFirst': requireChangeable(c, true); listInsert(c, 0, args[0]); return javaNull();
    case 'addLast': requireChangeable(c, true); listInsert(c, listSize(c), args[0]); return javaNull();
    case 'addAll': {
      // (Arrays.asList's adds each element there is, and refuses the first.)
      requireChangeable(c, sizeOf(collArg(args[args.length - 1], ctx)) > 0);
      const vector = c.cls === 'Vector' || c.cls === 'Stack', first = index(args[0]);
      if (args.length === 2 && vector && (first < 0 || first > listSize(c))) throw failure('ArrayIndexOutOfBoundsException', `Array index out of range: ${first}`);
      const at = args.length === 2 ? checkPosition(first) : listSize(c);
      const items = elements(collArg(args[args.length - 1], ctx)).slice();
      if (vector) roomFor(c, listSize(c) + items.length);
      items.forEach((e, k) => listInsert(c, at + k, e));
      return javaBool(items.length > 0);
    }
    case 'remove': case 'removeElementAt': case 'removeElement':
      if (method === 'removeElementAt' || (method === 'remove' && isIndexArgument(args[0]))) {
        requireChangeable(c, true);
        const removed = listRemoveAt(c, method === 'remove' ? checkIndex(index(args[0])) : checkElement(index(args[0]), true));
        return method === 'remove' ? removed : javaNull();
      } else {
        const i = indexOfValue(elements(c), args[0], ctx);
        if (i < 0) return javaBool(false);
        requireChangeable(c, true, 'remove');
        listRemoveAt(c, i);
        return javaBool(true);
      }
    case 'removeFirst': case 'removeLast': {
      requireChangeable(c, true);
      const n = listSize(c);
      if (n === 0) throw noSuchElement();
      return listRemoveAt(c, method === 'removeFirst' ? 0 : n - 1);
    }
    case 'getFirst': case 'getLast': case 'firstElement': case 'lastElement': {
      const n = listSize(c);
      if (n === 0) throw noSuchElement();
      return listGet(c, method === 'getFirst' || method === 'firstElement' ? 0 : n - 1);
    }
    case 'indexOf': return javaInt(indexOfValue(elements(c), args[0], ctx));
    case 'lastIndexOf': {
      const els = elements(c);
      for (let i = els.length - 1; i >= 0; i--) if (sameValue(els[i], args[0], ctx)) return javaInt(i);
      return javaInt(-1);
    }
    case 'removeAllElements': clearAll(c); return javaNull();
    case 'listIterator':
      if (c.cls === 'SubList') checkSubList(c);
      return makeListIterator(c, args.length ? checkCursor(c, index(args[0])) : 0);
    case 'elements': return enumeration(() => elements(c), 'Vector Enumeration', ctx);
    case 'copyInto': {
      const into = args[0].kind === 'arrayRef' ? ctx.heap.get(args[0].heapId) : undefined;
      if (!into || !isJavaArray(into)) throw nullPointer();
      const els = elements(c);
      if (into.elements.length < els.length) throw failure('ArrayIndexOutOfBoundsException', `arraycopy: last destination index ${els.length} out of bounds for object array[${into.elements.length}]`);
      els.forEach((e, i) => { into.elements[i] = e; });
      return javaNull();
    }
    case 'setSize': {
      const n = index(args[0]);
      if (n < 0) throw failure('ArrayIndexOutOfBoundsException', `Array index out of range: ${n}`);
      while (listSize(c) > n) listRemoveAt(c, listSize(c) - 1);
      while (listSize(c) < n) listInsert(c, listSize(c), javaNull());
      return javaNull();
    }
    case 'subList': {
      const from = index(args[0]), to = index(args[1]), n = listSize(c);
      if (c.cls === 'CopyOnWriteArrayList' && (from < 0 || to > n || from > to)) throw failure('IndexOutOfBoundsException');
      if (from < 0) throw failure('IndexOutOfBoundsException', `fromIndex = ${from}`);
      if (to > n) throw failure('IndexOutOfBoundsException', `toIndex = ${to}`);
      if (from > to) throw failure('IllegalArgumentException', `fromIndex(${from}) > toIndex(${to})`);
      return newSubList(c, from, to);
    }
    case 'sort': requireChangeable(c, false); sortList(c, args[0]); return javaNull();
    case 'capacity': return c.cls === 'Vector' || c.cls === 'Stack' ? javaInt(roomFor(c, listSize(c))) : undefined;
    case 'ensureCapacity':
      if (c.cls === 'Vector' || c.cls === 'Stack') roomFor(c, index(args[0]));
      return javaNull();
    case 'trimToSize':
      if (c.cls === 'Vector' || c.cls === 'Stack') stateOf(c.obj).capacity = listSize(c);
      return javaNull();
    case 'reversed': return reversedView(c);
  }
  return collectionMethod(c, method, args);
}

/** Collections.swap: l.set(i, l.set(j, l.get(i))), so a bad index is the list's own error (#117). */
export function swapElements(list: JavaValue, i: number, j: number, ctx: StdlibContext): void {
  const call = (method: string, ...args: JavaValue[]) => callInstanceMethod(list, method, args, ctx)!;
  const first = call('get', javaInt(i));
  call('set', javaInt(i), call('set', javaInt(j), first));
}

// ── Stack, and the deque methods of ArrayDeque and LinkedList ──

function stackMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const el = data(c);
  switch (method) {
    case 'push': el.push(args[0]); modified(c.obj); return args[0];
    case 'pop': case 'peek': {
      if (!el.length) throw failure('EmptyStackException');
      if (method === 'peek') return el[el.length - 1];
      const top = el.pop()!;
      modified(c.obj);
      return top;
    }
    case 'empty': return javaBool(el.length === 0);
    case 'search': {
      // 1-based distance from the top, or -1.
      for (let i = el.length - 1; i >= 0; i--) if (sameValue(el[i], args[0], c.ctx)) return javaInt(el.length - i);
      return javaInt(-1);
    }
  }
  return undefined;
}

/** Deque and Queue methods (ArrayDeque and LinkedList). ArrayDeque refuses null elements. */
function dequeMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const el = data(c);
  const isArrayDeque = c.cls === 'ArrayDeque';
  const element = (v: JavaValue) => { if (isArrayDeque && v.kind === 'null') throw nullPointer(); return v; };
  const take = (front: boolean, required: boolean): JavaValue => {
    if (!el.length) { if (required) throw noSuchElement(); return javaNull(); }
    const v = front ? el.shift()! : el.pop()!;
    modified(c.obj);
    return v;
  };
  const look = (front: boolean, required: boolean): JavaValue => {
    if (!el.length) { if (required) throw noSuchElement(); return javaNull(); }
    return front ? el[0] : el[el.length - 1];
  };
  const removeOccurrence = (last: boolean): JavaValue => {
    let i = -1;
    if (last) { for (let k = el.length - 1; k >= 0 && i < 0; k--) if (sameValue(el[k], args[0], c.ctx)) i = k; }
    else i = indexOfValue(el, args[0], c.ctx);
    if (i < 0) return javaBool(false);
    el.splice(i, 1);
    modified(c.obj);
    return javaBool(true);
  };
  switch (method) {
    case 'addFirst': case 'offerFirst': case 'push':
      el.unshift(element(args[0])); modified(c.obj);
      return method === 'offerFirst' ? javaBool(true) : javaNull();
    case 'addLast': case 'offerLast': case 'offer':
      el.push(element(args[0])); modified(c.obj);
      return method === 'addLast' ? javaNull() : javaBool(true);
    case 'add':
      if (!isArrayDeque) return undefined; // LinkedList.add(i, x) is the List's
      el.push(element(args[0])); modified(c.obj);
      return javaBool(true);
    case 'remove':
      if (args.length === 0) return take(true, true);
      return isArrayDeque ? removeOccurrence(false) : undefined; // LinkedList.remove(i) / remove(o) are the List's
    case 'pop': case 'removeFirst': return take(true, true);
    case 'removeLast': return take(false, true);
    case 'poll': case 'pollFirst': return take(true, false);
    case 'pollLast': return take(false, false);
    case 'peek': case 'peekFirst': return look(true, false);
    case 'peekLast': return look(false, false);
    case 'element': case 'getFirst': return look(true, true);
    case 'getLast': return look(false, true);
    case 'reversed': return reversedView(c);
    case 'removeFirstOccurrence': return removeOccurrence(false);
    case 'removeLastOccurrence': return removeOccurrence(true);
    case 'descendingIterator': return makeIterator(c, true);
  }
  return undefined;
}

// ── The concurrent queues (#118). What waits (put, take) is eval/threads.ts's ──

/** The iterators under way over a queue, which its changes move along. */
const walkers = (c: Coll): IterationState[] => (stateOf(c.obj).iterators ??= []);

function queueRemoveAt(c: Coll, i: number): JavaValue {
  for (const it of walkers(c)) {
    if (i < it.cursor) it.cursor--;
    if (i === it.lastRet) it.lastRet = -2;
    else if (i < it.lastRet) it.lastRet--;
  }
  const [removed] = data(c).splice(i, 1);
  // An ArrayBlockingQueue that has become empty ends its iterators, but for what they have settled on.
  if (c.cls === 'ArrayBlockingQueue' && !data(c).length) for (const it of walkers(c)) [it.nextExists, it.lastRet] = [false, it.lastRet >= 0 ? -2 : it.lastRet];
  return removed;
}

/** Has a queue room for another element, or an element to give? */
export function queueHas(what: 'room' | 'element', ref: JavaValue, ctx: StdlibContext): boolean {
  const c = collArg(ref, ctx);
  return what === 'element' ? data(c).length > 0 : data(c).length < (c.obj.state?.capacity ?? Infinity);
}

function queueMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const { ctx } = c, els = data(c), blocking = c.cls !== 'ConcurrentLinkedQueue';
  const required = <T>(v: T | undefined): T => { if (v === undefined) throw noSuchElement(); return v; };
  switch (`${method}/${args.length}`) {
    case 'add/1': case 'offer/1': case 'put/1': {
      if (args[0].kind === 'null') throw nullPointer();
      const room = queueHas('room', c.ref, ctx);
      if (!room && method === 'add') throw failure('IllegalStateException', 'Queue full');
      if (room) els.push(args[0]);
      return method === 'put' ? javaNull() : javaBool(room);
    }
    case 'poll/0': case 'take/0': return els.length ? queueRemoveAt(c, 0) : javaNull();
    case 'peek/0': return els[0] ?? javaNull();
    case 'element/0': return required(els[0]);
    case 'remove/0': required(els[0]); return queueRemoveAt(c, 0);
    case 'remove/1': {
      const i = args[0].kind === 'null' ? -1 : indexOfValue(els, args[0], ctx);
      if (i >= 0) queueRemoveAt(c, i);
      return javaBool(i >= 0);
    }
    case 'addAll/1': if (args[0].kind === 'objectRef' && args[0].heapId === c.ref.heapId) throw failure('IllegalArgumentException'); break;
    case 'clear/0': while (els.length) queueRemoveAt(c, 0); return javaNull();
    case 'remainingCapacity/0': return blocking ? javaInt((c.obj.state?.capacity ?? 0x7fffffff) - els.length) : undefined;
    case 'drainTo/1': case 'drainTo/2': {
      if (!blocking) return undefined;
      const into = collArg(args[0], ctx);
      if (into.obj === c.obj) throw failure('IllegalArgumentException');
      const n = Math.max(0, Math.min(els.length, args[1] ? javaValueToNumber(args[1]) : Infinity));
      for (let i = 0; i < n; i++) callInstanceMethod(into.ref, 'add', [queueRemoveAt(c, 0)], ctx);
      return javaInt(n);
    }
  }
  return collectionMethod(c, method, args);
}

// ── PriorityQueue: a binary heap, as java.util.PriorityQueue keeps it ──

function newPriorityQueue(args: JavaValue[], ctx: StdlibContext): JavaValue {
  if (args[0]?.kind === 'null') throw nullPointer();
  const cmp = args.find(a => isComparator(a, ctx));
  const source = cmp ? undefined : collOf(args[0], ctx);
  const pq = collOf(allocCollection('PriorityQueue', [], 'Object', ctx), ctx)!;
  setComparator(pq, cmp);
  if (source) {
    const items = elements(source).slice();
    if (items.some(e => e.kind === 'null')) throw nullPointer();
    data(pq).push(...items);
    // Another PriorityQueue's heap, or a TreeSet's sorted order, is already a heap; anything else is heapified.
    if (source.cls === 'PriorityQueue' || source.cls === 'TreeSet') setComparator(pq, comparatorOf(source.ref, ctx));
    else heapify(pq);
  }
  return pq.ref;
}

function siftUp(c: Coll, k: number, x: JavaValue): void {
  const es = data(c), cmp = comparatorOf(c.ref, c.ctx);
  while (k > 0) {
    const parent = (k - 1) >>> 1;
    const e = es[parent];
    if (compareWith(cmp, x, e, c.ctx) >= 0) break;
    es[k] = e;
    k = parent;
  }
  es[k] = x;
}

function siftDown(c: Coll, k: number, x: JavaValue, n: number): void {
  const es = data(c), cmp = comparatorOf(c.ref, c.ctx);
  const half = n >>> 1;
  while (k < half) {
    let child = 2 * k + 1;
    let smaller = es[child];
    const right = child + 1;
    if (right < n && compareWith(cmp, smaller, es[right], c.ctx) > 0) smaller = es[(child = right)];
    if (compareWith(cmp, x, smaller, c.ctx) <= 0) break;
    es[k] = smaller;
    k = child;
  }
  es[k] = x;
}

function heapify(c: Coll): void {
  const es = data(c), n = es.length;
  for (let i = (n >>> 1) - 1; i >= 0; i--) siftDown(c, i, es[i], n);
}

function priorityQueueOffer(c: Coll, v: JavaValue): void {
  if (v.kind === 'null') throw nullPointer();
  modified(c.obj);
  // As siftUp, but the queue is a longer one only once the element's place is found (#158): what goes in the new place waits.
  const es = data(c), cmp = comparatorOf(c.ref, c.ctx), n = es.length;
  let added: JavaValue = v;
  let k = n;
  while (k > 0) {
    const parent = (k - 1) >>> 1, e = es[parent];
    if (compareWith(cmp, v, e, c.ctx) >= 0) break;
    if (k === n) added = e;
    else es[k] = e;
    k = parent;
  }
  if (k !== n) es[k] = v;
  es.push(added);
}

function priorityQueuePoll(c: Coll): JavaValue | undefined {
  const es = data(c);
  if (!es.length) return undefined;
  modified(c.obj);
  const result = es[0];
  const last = es.pop()!;
  if (es.length > 0) siftDown(c, 0, last, es.length);
  return result;
}

/** PriorityQueue.removeAt: returns the last element if it had to move up, before index i. */
function priorityQueueRemoveAt(c: Coll, i: number): JavaValue | undefined {
  const es = data(c);
  modified(c.obj);
  const s = es.length - 1;
  if (s === i) { es.pop(); return undefined; }
  const moved = es.pop()!;
  siftDown(c, i, moved, s);
  if (es[i] === moved) {
    siftUp(c, i, moved);
    if (es[i] !== moved) return moved;
  }
  return undefined;
}

function priorityQueueMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const es = data(c);
  switch (method) {
    case 'add': case 'offer': priorityQueueOffer(c, args[0]); return javaBool(true);
    case 'poll': return priorityQueuePoll(c) ?? javaNull();
    case 'remove': {
      if (args.length === 0) { const head = priorityQueuePoll(c); if (!head) throw noSuchElement(); return head; }
      const i = args[0].kind === 'null' ? -1 : indexOfValue(es, args[0], c.ctx);
      if (i < 0) return javaBool(false);
      priorityQueueRemoveAt(c, i);
      return javaBool(true);
    }
    case 'peek': return es[0] ?? javaNull();
    case 'element': if (!es.length) throw noSuchElement(); return es[0];
    case 'comparator': return comparatorOf(c.ref, c.ctx) ?? javaNull();
  }
  return collectionMethod(c, method, args);
}

// ── Sets: HashSet, LinkedHashSet (hashing.ts) and TreeSet ──

/** Is it kept sorted? EnumMap and EnumSet are, by their constants' order. */
const isTree = (cls: string) => cls === 'TreeSet' || cls === 'TreeMap' || cls === 'EnumMap' || cls === 'EnumSet';
const isEnumKeyed = (cls: string) => cls === 'EnumMap' || cls === 'EnumSet';
const bucketOrdered = (cls: string) => cls === 'HashSet' || cls === 'HashMap' || cls === 'ConcurrentHashMap';
/** A hash set's or map's table. Contents that came without one (none should) are hashed where they are. */
function tableOf(c: Coll): HashTable {
  const state = stateOf(c.obj);
  const keys = MAP_LIKE.has(c.cls) ? keysOf(c) : data(c);
  if (state.table?.hashes.length !== keys.length) {
    state.table = newTable(Math.max(16, Math.ceil(keys.length / 0.75)));
    state.table.capacity = state.table.initialCapacity;
    state.table.hashes = keys.map(k => spreadHash(k, c.ctx));
  }
  return state.table;
}

/** Natural ordering has no place for null (NullPointerException); a comparator decides for itself. */
function requireOrderable(cmp: JavaValue | undefined, key: JavaValue, message?: string): void {
  if (!cmp && key.kind === 'null') throw failure('NullPointerException', message);
}

/** Where TreeMap compares a null key without checking it first, the JVM's words name its own parameter. */
const NULL_KEY = 'Cannot invoke "java.lang.Comparable.compareTo(Object)" because "k1" is null';

/** The shape of a tree with these keys (#165). One filled without it (a copy, a tree cleared) is as full as it can be, as the JDK builds one from sorted keys. */
function shapeOf(c: Coll, keys: JavaValue[]): TreeShape {
  const state = stateOf(c.obj);
  return state.tree && treeSize(state.tree) === keys.length ? state.tree : (state.tree = balancedTree(keys.length));
}

/** Where a key is, or goes, in a tree: it is compared with each element on the way down (key first), as TreeMap does. */
function placeInTree(c: Coll, keys: JavaValue[], key: JavaValue, past?: 'after' | 'before', message?: string): TreePlace {
  if (isEnumKeyed(c.cls)) {
    const at = ordinalOf(key, c.ctx), i = keys.findIndex(k => ordinalOf(k, c.ctx) >= at);
    return { index: i < 0 ? keys.length : i, found: i >= 0 && ordinalOf(keys[i], c.ctx) === at && refersTo(keys[i], key), onLeft: false };
  }
  const cmp = comparatorOf(c.ref, c.ctx);
  requireOrderable(cmp, key, message);
  return descend(shapeOf(c, keys), i => compareWith(cmp, key, keys[i], c.ctx), past);
}

/** Put a key (and its value) in the place found for it. */
function insertInTree(c: Coll, arrays: JavaValue[][], place: TreePlace, items: JavaValue[]): void {
  if (!isEnumKeyed(c.cls)) insertNode(shapeOf(c, arrays[0]), place);
  arrays.forEach((a, i) => a.splice(place.index, 0, items[i]));
}

function removeFromTree(c: Coll, arrays: JavaValue[][], index: number): void {
  if (!isEnumKeyed(c.cls)) removeNode(shapeOf(c, arrays[0]), index);
  for (const a of arrays) a.splice(index, 1);
}

/** An enum constant's position; -1 for null and anything else, which no EnumMap or EnumSet holds. */
function ordinalOf(value: JavaValue, ctx: StdlibContext): number {
  const obj = value.kind === 'objectRef' ? ctx.heap.get(value.heapId) as JavaObject | undefined : undefined;
  return obj?.enumConstant?.ordinal ?? -1;
}

const refersTo = (a: JavaValue, b: JavaValue) => a.kind === 'objectRef' && b.kind === 'objectRef' && a.heapId === b.heapId;

/** Before a tree's first key, TreeMap.put compares the key with itself, so a key that can't be ordered fails at once. */
function checkFirstTreeKey(c: Coll, key: JavaValue): void {
  if (isEnumKeyed(c.cls)) return;
  const cmp = comparatorOf(c.ref, c.ctx);
  requireOrderable(cmp, key, NULL_KEY);
  compareWith(cmp, key, key, c.ctx);
}

/** `removing`: remove() asks a key for its hash code even before there is a table to look in, contains() and get() don't. */
function setFind(c: Coll, v: JavaValue, removing = false): number {
  if (c.obj.state?.view) return findInView(c, v);
  const els = data(c);
  if (isTree(c.cls)) { const place = placeInTree(c, els, v); return place.found ? place.index : -1; }
  if (isSmallAndImmutable(c, els.length, 2)) return valuesEqual(v, els[0], c.ctx) ? 0 : els.length > 1 && valuesEqual(els[1], v, c.ctx) ? 1 : -1;
  if (!removing && !tableOf(c).capacity) return -1;
  return hashFind(tableOf(c), els, v, spreadHash(v, c.ctx), c.ctx);
}

function setAdd(c: Coll, v: JavaValue): boolean {
  if (c.obj.state?.view) {
    const tree = treeOf(c);
    if (tree.cls === 'TreeMap') throw unsupported(); // a map's keys
    requireInView(c, v);
    return setAdd(tree, v);
  }
  const els = data(c);
  if (isEnumKeyed(c.cls) && v.kind === 'null') throw nullPointer('Cannot invoke "java.lang.Enum.getClass()" because "e" is null');
  if (isTree(c.cls)) {
    if (els.length === 0) checkFirstTreeKey(c, v);
    const place = placeInTree(c, els, v);
    if (place.found) return false;
    insertInTree(c, [els], place, [v]);
  } else {
    const hash = spreadHash(v, c.ctx);
    if (hashFind(tableOf(c), els, v, hash, c.ctx) >= 0) return false;
    hashInsert(tableOf(c), [els], [v], hash, bucketOrdered(c.cls));
  }
  modified(c.obj);
  return true;
}

function setRemoveAt(c: Coll, i: number): void {
  if (c.obj.state?.view) {
    const tree = treeOf(c), at = treeIndex(c, i);
    if (tree.cls === 'TreeMap') mapRemoveAt(tree, at);
    else setRemoveAt(tree, at);
    goneFromView(c, tree);
    return;
  }
  const els = data(c);
  if (isTree(c.cls)) removeFromTree(c, [els], i);
  else hashRemove(tableOf(c), [els], i);
  modified(c.obj);
}

function setMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  switch (method) {
    case 'add': return javaBool(setAdd(c, args[0]));
    case 'remove': {
      const i = setFind(c, args[0], true);
      if (i < 0) return javaBool(false);
      setRemoveAt(c, i);
      return javaBool(true);
    }
  }
  if (c.cls === 'TreeSet') {
    const result = navigableSetMethod(c, c, data(c), method, args, i => setRemoveAt(c, i));
    if (result !== undefined) return result;
  }
  if (c.cls === 'LinkedHashSet') {
    const result = sequencedSetMethod(c, method, args);
    if (result !== undefined) return result;
  }
  return collectionMethod(c, method, args);
}

/**
 * Move the element (or entry) at index i of an insertion-ordered set or map
 * to its front or end, its hash with it: addFirst/addLast of a
 * LinkedHashSet, putFirst/putLast of a LinkedHashMap (#75).
 */
function moveTo(c: Coll, arrays: JavaValue[][], i: number, front: boolean): void {
  const hashes = tableOf(c).hashes;
  const last = arrays[0].length - 1;
  if (i === (front ? 0 : last)) return;
  for (const a of [...arrays, hashes] as unknown[][]) {
    const [moved] = a.splice(i, 1);
    if (front) a.unshift(moved);
    else a.push(moved);
  }
  modified(c.obj);
}

/** A LinkedHashSet's SequencedSet methods (Java 21, #75): getFirst/getLast, removeFirst/removeLast, addFirst/addLast (moving an element already there), reversed(). */
function sequencedSetMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const els = data(c);
  switch (method) {
    case 'getFirst': case 'getLast':
      if (!els.length) throw noSuchElement();
      return els[method === 'getFirst' ? 0 : els.length - 1];
    case 'removeFirst': case 'removeLast': {
      if (!els.length) throw noSuchElement();
      const i = method === 'removeFirst' ? 0 : els.length - 1;
      const v = els[i];
      setRemoveAt(c, i);
      return v;
    }
    case 'addFirst': case 'addLast': {
      const found = setFind(c, args[0]);
      if (found < 0) setAdd(c, args[0]);
      moveTo(c, [els], found < 0 ? els.length - 1 : found, method === 'addFirst');
      return javaNull();
    }
    case 'reversed': return reversedView(c);
  }
  return undefined;
}

/** A LinkedHashMap's SequencedMap methods (Java 21, #75): the first and last entries (snapshots), polling them, putFirst/putLast, reversed(). */
function sequencedMapMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const ks = keysOf(c), vs = valuesOf(c);
  const entryAt = (i: number) => (i >= 0 && i < ks.length ? immutableEntry(ks[i], vs[i], c.ctx) : javaNull());
  switch (method) {
    case 'firstEntry': return entryAt(0);
    case 'lastEntry': return entryAt(ks.length - 1);
    case 'pollFirstEntry': case 'pollLastEntry': {
      if (!ks.length) return javaNull();
      const i = method === 'pollFirstEntry' ? 0 : ks.length - 1;
      const entry = entryAt(i);
      mapRemoveAt(c, i);
      return entry;
    }
    case 'putFirst': case 'putLast': {
      // As put, then the entry moved to the front or the end, whether it was new or not.
      const old = mapPut(c, args[0], args[1]);
      moveTo(c, [ks, vs], mapFind(c, args[0]), method === 'putFirst');
      return old;
    }
    case 'reversed': return reversedView(c);
  }
  return undefined;
}

// ── reversed() views (#75) ──

/**
 * `reversed()` of a list, a deque, a LinkedHashSet or a LinkedHashMap (Java
 * 21's sequenced collections): a view of the collection backwards, always
 * current (collectionElements and mapContents read it reversed). Reading
 * works as on the collection; changing the collection through it isn't
 * supported, and says so. A TreeSet's and TreeMap's are their descending
 * views (copies, as descendingSet() and descendingMap() are).
 */
function reversedView(c: Coll): JavaValue {
  // reversed() of a reversed view is the collection itself.
  const target = c.obj.fields.get('__reversed__');
  if (target) return target;
  const heapId = c.ctx.allocObject(c.cls, new Map<string, JavaValue>([['__reversed__', c.ref]]));
  return { kind: 'objectRef', heapId, className: c.cls };
}

function reversedMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const { ctx } = c;
  const target = collOf(c.obj.fields.get('__reversed__'), ctx)!;
  if (method === 'reversed') return target.ref;
  if (MUTATORS.has(method)) throw new StdlibError("Changing a collection through its reversed() view isn't supported in JavaTutor yet");
  const map = mapContents(c.obj, ctx.heap);
  if (map) {
    // Copies stand in for the views of a reversed map's keys, values and entries.
    const setOf = (items: JavaValue[], view: string) => {
      const set = collOf(allocCollection('LinkedHashSet', [], 'Object', ctx), ctx)!;
      stateOf(set.obj).table = newTable();
      for (const e of items) setAdd(set, e);
      return copyForView(set.ref, view, ctx);
    };
    switch (method) {
      case 'firstEntry': return callInstanceMethod(target.ref, 'lastEntry', [], ctx);
      case 'lastEntry': return callInstanceMethod(target.ref, 'firstEntry', [], ctx);
      case 'size': return javaInt(map.keys.length);
      case 'isEmpty': return javaBool(map.keys.length === 0);
      case 'keySet': return setOf(map.keys, 'reversed().keySet()');
      case 'values': return copyForView(allocCollection('ArrayList', map.values.slice(), 'Object', ctx), 'reversed().values()', ctx);
      case 'entrySet': return setOf(map.keys.map((k, i) => immutableEntry(k, map.values[i], ctx)), 'reversed().entrySet()');
      case 'forEach': return collectionFunctional(c.ref, 'forEach', args, true, ctx);
      case 'toString': return javaString(text(c.ref, ctx));
      case 'equals': return javaBool(valuesEqual(c.ref, args[0], ctx));
      case 'hashCode': return javaInt(hashCodeOf(c.ref, ctx));
    }
    // get, getOrDefault, containsKey, containsValue: the same whichever way round.
    return callInstanceMethod(target.ref, method, args, ctx);
  }
  const els = elements(c);
  const n = els.length;
  const end = (first: boolean, required: boolean) => {
    if (!n) { if (required) throw noSuchElement(); return javaNull(); }
    return els[first ? 0 : n - 1];
  };
  switch (method) {
    case 'get': {
      const i = javaValueToNumber(args[0]) | 0;
      if (i < 0 || i >= n) throw failure('IndexOutOfBoundsException', `Index ${i} out of bounds for length ${n}`);
      return els[i];
    }
    case 'getFirst': case 'element': return end(true, true);
    case 'getLast': return end(false, true);
    case 'peek': case 'peekFirst': return end(true, false);
    case 'peekLast': return end(false, false);
    case 'indexOf': return javaInt(indexOfValue(els, args[0], ctx));
    case 'lastIndexOf':
      for (let i = n - 1; i >= 0; i--) if (sameValue(els[i], args[0], ctx)) return javaInt(i);
      return javaInt(-1);
    case 'stream': return collectionStream(c.ref, ctx, inNaturalOrder(c));
    case 'forEach': return collectionFunctional(c.ref, 'forEach', args, false, ctx);
    case 'subList': case 'descendingIterator': case 'listIterator': return undefined;
  }
  return collectionMethod(c, method, args);
}

/**
 * Where a key falls among a tree's sorted keys: the index of the least key
 * ≥ it (ceiling), > it (higher), or the greatest ≤ it (floor), < it (lower);
 * -1 if there is none.
 */
function neighbor(tree: Coll, keys: JavaValue[], key: JavaValue, which: string): number {
  if (!keys.length) return -1;
  const { index, found } = placeInTree(tree, keys, key, which === 'higher' ? 'after' : which === 'lower' ? 'before' : undefined, NULL_KEY);
  if (found) return index;
  return which === 'ceiling' || which === 'higher' ? (index < keys.length ? index : -1) : index - 1;
}

// ── Views of trees: headSet(), tailMap(), descendingSet(), … (#117) ──

/** The tree a view is of. */
const treeOf = (c: Coll) => collOf(c.obj.state!.view!.tree, c.ctx)!;
/** A tree's own keys, sorted. */
const treeKeys = (tree: Coll) => (tree.cls === 'TreeMap' ? keysOf(tree) : data(tree));

/** The view of a tree a collection is, or is the keys, values or entries of. */
function viewOf(c: Coll): Coll | undefined {
  if (c.obj.state?.view) return c;
  const map = c.cls === 'KeySet' || c.cls === 'Values' || c.cls === 'EntrySet' ? collOf(c.obj.fields.get('__target__'), c.ctx) : undefined;
  return map?.obj.state?.view ? map : undefined;
}

/** The index in its tree of a view's element. */
function treeIndex(c: Coll, i: number): number {
  c.obj.state!.settle!();
  const { start, end, reversed } = c.obj.state!.view!;
  return reversed ? end - 1 - i : start + i;
}

/** An element of a view was removed from its tree: the view's bounds are where they were, but for it. */
function goneFromView(c: Coll, tree: Coll): void {
  const view = c.obj.state!.view!;
  view.end--;
  view.seen = modCountOf(tree.obj, c.ctx);
}

// Each of the following compares what java.util.TreeMap's submaps do, and when (#165).

/** Is a key before a view's lower bound, or past its upper one? */
function isTooLow(c: Coll, key: JavaValue): boolean {
  const { from } = c.obj.state!.view!;
  if (!from) return false;
  const order = compareKeys(c, key, from.key);
  return order < 0 || (order === 0 && !from.inclusive);
}
function isTooHigh(c: Coll, key: JavaValue): boolean {
  const { to } = c.obj.state!.view!;
  if (!to) return false;
  const order = compareKeys(c, key, to.key);
  return order > 0 || (order === 0 && !to.inclusive);
}
function compareKeys(c: Coll, a: JavaValue, b: JavaValue): number {
  const tree = treeOf(c), cmp = comparatorOf(tree.ref, c.ctx);
  requireOrderable(cmp, a, NULL_KEY);
  return compareWith(cmp, a, b, c.ctx);
}

/** The tree's index of a view's least and greatest key, in the tree's order; -1 if it has none. */
function lowestInView(c: Coll): number {
  const { from } = c.obj.state!.view!, tree = treeOf(c), keys = treeKeys(tree);
  const i = from ? neighbor(tree, keys, from.key, from.inclusive ? 'ceiling' : 'higher') : keys.length ? 0 : -1;
  return i < 0 || isTooHigh(c, keys[i]) ? -1 : i;
}
function highestInView(c: Coll): number {
  const { to } = c.obj.state!.view!, tree = treeOf(c), keys = treeKeys(tree);
  const i = to ? neighbor(tree, keys, to.key, to.inclusive ? 'floor' : 'lower') : keys.length - 1;
  return i < 0 || isTooLow(c, keys[i]) ? -1 : i;
}

/** Where going through a view starts and ends, in the tree. */
function viewRange(c: Coll): [start: number, end: number] {
  const { from, to, reversed } = c.obj.state!.view!, tree = treeOf(c), keys = treeKeys(tree);
  if (reversed) {
    const last = highestInView(c);
    const before = from ? neighbor(tree, keys, from.key, from.inclusive ? 'lower' : 'floor') : -1;
    return last < 0 ? [0, 0] : [before + 1, last + 1];
  }
  const first = lowestInView(c);
  const past = to ? neighbor(tree, keys, to.key, to.inclusive ? 'higher' : 'ceiling') : -1;
  return first < 0 ? [0, 0] : [first, past < 0 ? keys.length : past];
}

/** A key's neighbor in a view, as `neighbor` in a tree: the tree's index. `which` is in the tree's order. */
function neighborInView(c: Coll, key: JavaValue, which: string): number {
  const tree = treeOf(c), keys = treeKeys(tree);
  const upwards = which === 'ceiling' || which === 'higher';
  if (upwards ? isTooLow(c, key) : isTooHigh(c, key)) return upwards ? lowestInView(c) : highestInView(c);
  const i = neighbor(tree, keys, key, which);
  return i < 0 || (upwards ? isTooHigh(c, keys[i]) : isTooLow(c, keys[i])) ? -1 : i;
}

/** The index in a view of a key it has, or -1. */
function findInView(c: Coll, key: JavaValue): number {
  const i = findThroughView(c, key);
  if (i < 0) return -1;
  c.obj.state!.settle!();
  const { start, end, reversed } = c.obj.state!.view!;
  return reversed ? end - 1 - i : i - start;
}
/** The index in its tree of a key a view has, or -1. */
function findThroughView(c: Coll, key: JavaValue): number {
  if (!isInView(c, key)) return -1;
  const tree = treeOf(c), place = placeInTree(tree, treeKeys(tree), key, undefined, NULL_KEY);
  return place.found ? place.index : -1;
}

const TURNED: Record<string, string> = { floor: 'ceiling', ceiling: 'floor', lower: 'higher', higher: 'lower' };

/**
 * What a view of a tree (or the set `asked` of its keys, values or entries)
 * does without going through its elements; undefined for the methods that do.
 */
function viewMethod(c: Coll, asked: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const { ctx } = c, view = c.obj.state!.view!, tree = treeOf(c), keys = treeKeys(tree);
  const isMap = asked.cls === 'TreeMap';
  if (asked.cls === 'Values' || asked.cls === 'EntrySet') {
    if (method !== 'size' && method !== 'isEmpty') return undefined;
  }
  const at = (i: number, required = false) => {
    if (i < 0) { if (required) throw noSuchElement(); return javaNull(); }
    return method.endsWith('Entry') ? immutableEntry(keys[i], valuesOf(tree)[i], ctx) : keys[i];
  };
  const remove = (i: number) => (tree.cls === 'TreeMap' ? mapRemoveAt(tree, i) : setRemoveAt(tree, i));
  const least = () => (view.reversed ? highestInView(c) : lowestInView(c));
  const greatest = () => (view.reversed ? lowestInView(c) : highestInView(c));
  const isEmpty = () => { if (!view.from && !view.to) return !keys.length; const i = lowestInView(c); return i < 0 || isTooHigh(c, keys[i]); };
  switch (method) {
    case 'size':
      if (!view.from && !view.to) return javaInt(keys.length);
      if (view.countedAt !== modCountOf(tree.obj, ctx)) {
        const [start, end] = viewRange(c);
        Object.assign(view, { count: end - start, countedAt: modCountOf(tree.obj, ctx) });
      }
      return javaInt(view.count!);
    case 'isEmpty': return javaBool(isEmpty());
    case 'first': case 'firstKey': case 'getFirst': return at(least(), true);
    case 'last': case 'lastKey': case 'getLast': return at(greatest(), true);
    case 'firstEntry': return at(least());
    case 'lastEntry': return at(greatest());
    case 'removeFirst': case 'removeLast':
    case 'pollFirst': case 'pollFirstEntry': case 'pollLast': case 'pollLastEntry': {
      if (method.startsWith('remove') && isEmpty()) throw noSuchElement();
      const i = /First/.test(method) ? least() : greatest(), polled = at(i);
      if (i >= 0) remove(i);
      return polled;
    }
    case 'floor': case 'lower': case 'ceiling': case 'higher': case 'floorKey': case 'lowerKey': case 'ceilingKey': case 'higherKey':
    case 'floorEntry': case 'lowerEntry': case 'ceilingEntry': case 'higherEntry': {
      const which = method.replace(/(Key|Entry)$/, '');
      return at(neighborInView(c, args[0], view.reversed ? TURNED[which] : which));
    }
    case 'contains': case 'containsKey': return javaBool(findThroughView(c, args[0]) >= 0);
    case 'get': case 'getOrDefault': {
      const i = findThroughView(c, args[0]);
      if (i >= 0) return valuesOf(tree)[i];
      if (method === 'get') return javaNull();
      return findThroughView(c, args[0]) >= 0 ? javaNull() : args[1];
    }
    case 'remove': {
      if (isMap && args.length !== 1) return undefined;
      if (asked.cls === 'KeySet') {
        // A TreeMap's key set asks the map for its size, before and after.
        const size = () => javaValueToNumber(viewMethod(c, c, 'size', [])!), before = size();
        viewMethod(c, c, 'remove', args);
        return javaBool(size() !== before);
      }
      const i = findThroughView(c, args[0]);
      if (i < 0) return isMap ? javaNull() : javaBool(false);
      const old = remove(i);
      return isMap ? old as JavaValue : javaBool(true);
    }
    case 'putIfAbsent': case 'merge': requireInView(c, args[0]); return callInstanceMethod(tree.ref, method, args, ctx);
    case 'computeIfPresent': return isInView(c, args[0]) ? callInstanceMethod(tree.ref, method, args, ctx) : javaNull();
    case 'compute': case 'computeIfAbsent': {
      if (isInView(c, args[0])) return callInstanceMethod(tree.ref, method, args, ctx);
      // (A function that gives null puts nothing out of range.)
      if (applyFunction(args[1], 'apply', method === 'compute' ? [args[0], javaNull()] : [args[0]], ctx).kind === 'null') return javaNull();
      throw failure('IllegalArgumentException', 'key out of range');
    }
    case 'headSet': case 'tailSet': case 'subSet': return rangeView(c, 'TreeSet', method, args);
    case 'headMap': case 'tailMap': case 'subMap': return rangeView(c, 'TreeMap', method, args);
    case 'descendingSet': case 'descendingMap': case 'descendingKeySet': case 'reversed': case 'descendingIterator': {
      const turned = treeView(tree, method === 'descendingMap' || (method === 'reversed' && isMap) ? 'TreeMap' : 'TreeSet', { from: view.from, to: view.to, reversed: !view.reversed });
      // (Made once for a view, and then its bounds are compared again.)
      if (!view.turned && (view.from || view.to)) compareKeys(c, (view.from ?? view.to)!.key, (view.to ?? view.from)!.key);
      view.turned = true;
      return method === 'descendingIterator' ? callInstanceMethod(turned, 'iterator', [], ctx) : turned;
    }
    case 'comparator': return comparatorOf(c.ref, ctx) ?? javaNull();
    case 'keySet': case 'navigableKeySet': return mapView(c, 'KeySet');
    case 'values': return mapView(c, 'Values');
    case 'entrySet': return mapView(c, 'EntrySet');
  }
  return undefined;
}

/**
 * A view of a TreeSet, a TreeMap or its keys: a TreeSet or TreeMap whose
 * arrays are filled from the tree again when it changed (`settle`), and whose
 * changes are made to the tree.
 */
function treeView(tree: Coll, cls: 'TreeSet' | 'TreeMap', shape: Pick<TreeView, 'from' | 'to' | 'reversed'>): JavaValue {
  tree = tree.obj.state?.view ? treeOf(tree) : tree;
  const { ctx } = tree;
  const ref = cls === 'TreeMap' ? allocMap(cls, [], [], ctx) : allocCollection(cls, [], 'Object', ctx);
  const c = collOf(ref, ctx)!;
  c.obj.fields.set('__target__', tree.ref);
  setComparator(c, shape.reversed ? reversedOrder(tree) : comparatorOf(tree.ref, ctx));
  Object.assign(stateOf(c.obj), { view: { tree: tree.ref, start: 0, end: 0, ...shape }, settle: () => settleView(c) });
  return ref;
}

/** Fill a view's arrays from its tree, looking for its bounds again if the tree's keys changed. */
function settleView(c: Coll): void {
  const { ctx } = c, view = c.obj.state!.view!, tree = treeOf(c);
  const map = tree.cls === 'TreeMap';
  const keys = map ? keysOf(tree) : data(tree);
  const own = c.cls === 'TreeMap' ? mapArrays(c.ref, ctx)! : undefined;
  const ownKeys = own ? own.keys.elements : backingArray(c.ref, ctx)!.elements;
  const changes = modCountOf(tree.obj, ctx);
  if (view.seen !== changes || (view.due && !ctx.drawing)) {
    if (ctx.drawing && !orderedByLibrary(comparatorOf(tree.ref, ctx), [keys[0], view.from?.key, view.to?.key], ctx)) {
      // A drawing can't ask the program's comparator what has come between the bounds: it shows what is left of what was.
      const left = new Set(keys);
      ownKeys.splice(0, ownKeys.length, ...ownKeys.filter(k => left.has(k)));
      if (own) own.values.elements.splice(0, own.values.elements.length, ...ownKeys.map(k => valuesOf(tree)[keys.indexOf(k)]));
      return;
    }
    [view.start, view.end] = viewRange(c);
    view.seen = changes;
    if (!ctx.drawing) view.due = false;
  }
  const fill = (target: JavaValue[], source: JavaValue[]) => {
    const shown = source.slice(view.start, view.end);
    target.splice(0, target.length, ...(view.reversed ? shown.reverse() : shown));
  };
  fill(ownKeys, keys);
  if (own) fill(own.values.elements, valuesOf(tree));
}

/** Can the library order these alone: numbers, strings and the like, by their own order or its reverse? */
function orderedByLibrary(cmp: JavaValue | undefined, keys: (JavaValue | undefined)[], ctx: StdlibContext): boolean {
  if (cmp) {
    const order = builtinObject(cmp, ctx)?.fields;
    if (!order || order.has('key')) return false;
    const base = order.get('base');
    if (base && base.kind !== 'null' && !orderedByLibrary(base, [], ctx)) return false;
  }
  return keys.every(k => !k || k.kind === 'primitive' || k.kind === 'string');
}

/** Is a key between a view's bounds? As a bound itself (`exclusive`), one may be the end that isn't in it. */
function isInView(c: Coll, key: JavaValue, exclusive = false): boolean {
  const view = c.obj.state?.view;
  if (!view) return true;
  requireOrderable(comparatorOf(treeOf(c).ref, c.ctx), key, NULL_KEY);
  if (exclusive) return (!view.from || compareKeys(c, key, view.from.key) >= 0) && (!view.to || compareKeys(c, view.to.key, key) >= 0);
  return !isTooLow(c, key) && !isTooHigh(c, key);
}

function requireInView(c: Coll, key: JavaValue): void {
  if (!isInView(c, key)) throw failure('IllegalArgumentException', 'key out of range');
}

/**
 * The view a headSet, tailSet or subSet (or headMap, tailMap, subMap) call
 * asks for: head(to[, inclusive=false]), tail(from[, inclusive=true]),
 * sub(from, to) or sub(from, fromInclusive, to, toInclusive).
 */
function rangeView(c: Coll, cls: 'TreeSet' | 'TreeMap', method: string, args: JavaValue[]): JavaValue {
  const { ctx } = c, view = c.obj.state?.view, tree = view ? treeOf(c) : c;
  const bound = (key: JavaValue, flag: JavaValue | undefined, dflt: boolean) => ({ key, inclusive: flag ? javaValueToBoolean(flag) : dflt });
  let from: TreeView['from'], to: TreeView['to'];
  if (method.startsWith('head')) to = bound(args[0], args[1], false);
  else if (method.startsWith('tail')) from = bound(args[0], args[1], true);
  else if (args.length === 4) { from = bound(args[0], args[1], true); to = bound(args[2], args[3], false); }
  else { from = bound(args[0], undefined, true); to = bound(args[1], undefined, false); }
  const cmp = comparatorOf(tree.ref, ctx);
  if (from && !isInView(c, from.key, !from.inclusive)) throw failure('IllegalArgumentException', 'fromKey out of range');
  if (to && !isInView(c, to.key, !to.inclusive)) throw failure('IllegalArgumentException', 'toKey out of range');
  // Its bounds in the tree's order, with those the view it is asked of has already.
  if (view?.reversed) [from, to] = [to, from];
  if (view) { from ??= view.from; to ??= view.to; }
  // Both compared with each other, one alone with itself: a key that can't be ordered fails here.
  const [low, high] = [from ?? to!, to ?? from!];
  requireOrderable(cmp, low.key, NULL_KEY);
  requireOrderable(cmp, high.key, NULL_KEY);
  if (compareWith(cmp, low.key, high.key, ctx) > 0) throw failure('IllegalArgumentException', 'fromKey > toKey');
  return treeView(tree, cls, { from, to, reversed: view?.reversed });
}

/** The reverse of a tree's ordering, for the descending views. */
const reversedOrder = (tree: Coll) => libraryComparator('reverse', comparatorOf(tree.ref, tree.ctx), tree.ctx);

/**
 * NavigableSet's methods, on the sorted keys of a TreeSet or of a TreeMap's
 * keySet(). `tree` holds the comparator, `owner` is the set the call was on.
 */
function navigableSetMethod(tree: Coll, owner: Coll, keys: JavaValue[], method: string, args: JavaValue[], removeAt: (i: number) => void): JavaValue | undefined {
  const { ctx } = tree;
  switch (method) {
    case 'first': if (!keys.length) throw noSuchElement(); return keys[0];
    case 'last': if (!keys.length) throw noSuchElement(); return keys[keys.length - 1];
    case 'pollFirst': case 'pollLast': {
      if (!keys.length) return javaNull();
      const i = method === 'pollFirst' ? 0 : keys.length - 1;
      const v = keys[i];
      removeAt(i);
      return v;
    }
    case 'floor': case 'lower': case 'ceiling': case 'higher': {
      const i = neighbor(tree, keys, args[0], method);
      return i >= 0 ? keys[i] : javaNull();
    }
    case 'headSet': case 'tailSet': case 'subSet': return rangeView(tree, 'TreeSet', method, args);
    case 'descendingSet': case 'reversed': return treeView(tree, 'TreeSet', { reversed: true });
    // SortedSet's sequenced methods (Java 21, #75); a sorted set can't put an element first or last.
    case 'getFirst': case 'getLast': if (!keys.length) throw noSuchElement(); return keys[method === 'getFirst' ? 0 : keys.length - 1];
    case 'removeFirst': case 'removeLast': {
      if (!keys.length) throw noSuchElement();
      const i = method === 'removeFirst' ? 0 : keys.length - 1;
      const v = keys[i];
      removeAt(i);
      return v;
    }
    case 'addFirst': case 'addLast': throw unsupported();
    case 'descendingIterator': return makeIterator(owner, true);
    case 'comparator': return comparatorOf(tree.ref, ctx) ?? javaNull();
  }
  return undefined;
}

// ── Maps: HashMap, LinkedHashMap (hashing.ts) and TreeMap ──

function keysOf(c: Coll): JavaValue[] {
  c.obj.state?.settle?.();
  return mapArrays(c.ref, c.ctx)!.keys.elements;
}

function valuesOf(c: Coll): JavaValue[] {
  c.obj.state?.settle?.();
  return mapArrays(c.ref, c.ctx)!.values.elements;
}

/** Give the entry at an index another value. */
function setValueAt(c: Coll, i: number, value: JavaValue): void {
  if (c.obj.state?.view) setValueAt(treeOf(c), treeIndex(c, i), value);
  else valuesOf(c)[i] = value;
}

function mapFind(c: Coll, key: JavaValue, removing = false): number {
  if (c.obj.state?.view) return findInView(c, key);
  if (isSmallAndImmutable(c, keysOf(c).length, 1)) return valuesEqual(key, keysOf(c)[0], c.ctx) ? 0 : -1;
  if (isTree(c.cls)) { const place = placeInTree(c, keysOf(c), key); return place.found ? place.index : -1; }
  if (c.cls === 'Hashtable') return hashtableFind(c, key);
  const table = tableOf(c);
  if (!removing && !table.capacity && !table.concurrent) return -1;
  return hashFind(table, keysOf(c), key, spreadHash(key, c.ctx), c.ctx);
}

/** put(key, value): the old value, or null; `compute` inserts a new key as HashMap's compute, computeIfAbsent and merge do (#68). */
function mapPut(c: Coll, key: JavaValue, value: JavaValue, compute = false): JavaValue {
  if (c.obj.state?.view) {
    requireInView(c, key);
    return mapPut(treeOf(c), key, value, compute);
  }
  if (isEnumKeyed(c.cls) && key.kind === 'null') throw nullPointer('Cannot invoke "Object.getClass()" because "key" is null');
  if (c.cls === 'Hashtable') return hashtablePut(c, key, value);
  if (c.cls === 'ConcurrentHashMap' && (key.kind === 'null' || value.kind === 'null')) throw nullPointer();
  const place = placeFor(c, key);
  if (place.index < 0) { place.put(value, compute); return javaNull(); }
  const vs = valuesOf(c), old = vs[place.index];
  vs[place.index] = value;
  accessed(c, place.index);
  return old;
}

/**
 * Where a key is in a map (-1 if it isn't), found once for a method that
 * then puts a value there (#165): merge() asks the key's hashCode(), equals()
 * or compareTo() once, however it ends. `put` adds the key, which must still
 * be new. `ifAbsent`: for putIfAbsent() and computeIfAbsent(), which a
 * ConcurrentHashMap begins with a look at the first key of the bucket.
 */
function placeFor(c: Coll, key: JavaValue, ifAbsent = false): { index: number; hash?: number; put(value: JavaValue, compute?: boolean): void } {
  const ks = keysOf(c), vs = valuesOf(c);
  const added = () => {
    modified(c.obj);
    if (c.cls === 'LinkedHashMap' && c.obj.base) dropEldest(c);
  };
  if (isTree(c.cls)) {
    if (ks.length === 0) return { index: -1, put: value => { checkFirstTreeKey(c, key); insertInTree(c, [ks, vs], { index: 0, found: false, onLeft: false }, [key, value]); added(); } };
    const place = placeInTree(c, ks, key);
    return { index: place.found ? place.index : -1, put: value => { insertInTree(c, [ks, vs], place, [key, value]); added(); } };
  }
  const hash = spreadHash(key, c.ctx);
  return {
    hash,
    index: hashFind(tableOf(c), ks, key, hash, c.ctx, ifAbsent),
    put: (value, compute) => { hashInsert(tableOf(c), [ks, vs], [key, value], hash, bucketOrdered(c.cls), compute); added(); },
  };
}

// Hashtable (#118): its buckets are walked from the last to the first, a new key goes to the head of its bucket, and the
// table (11 buckets at first) grows to twice its size and one before a new key when it is three quarters full.

const bucketOf = (hash: number, capacity: number) => (hash & 0x7fffffff) % capacity;

function hashtableFind(c: Coll, key: JavaValue): number {
  if (key.kind === 'null') throw nullPointer(NULL_KEY_HASH);
  const { hashes } = c.obj.state!.table!, hash = hashCodeOf(key, c.ctx);
  return keysOf(c).findIndex((k, i) => hashes[i] === hash && valuesEqual(k, key, c.ctx));
}

function hashtablePut(c: Coll, key: JavaValue, value: JavaValue): JavaValue {
  if (value.kind === 'null') throw nullPointer();
  const ks = keysOf(c), vs = valuesOf(c), table = c.obj.state!.table!;
  const i = hashtableFind(c, key);
  if (i >= 0) { const old = vs[i]; vs[i] = value; return old; }
  const insert = (k: JavaValue, v: JavaValue, hash: number) => {
    const bucket = bucketOf(hash, table.capacity);
    const at = table.hashes.findIndex(h => bucketOf(h, table.capacity) <= bucket);
    const place = at < 0 ? ks.length : at;
    ks.splice(place, 0, k);
    vs.splice(place, 0, v);
    table.hashes.splice(place, 0, hash);
  };
  if (ks.length >= Math.floor(table.capacity * 0.75)) {
    table.capacity = table.capacity * 2 + 1;
    const [oldKeys, oldValues, oldHashes] = [ks.splice(0), vs.splice(0), table.hashes.splice(0)];
    oldKeys.forEach((k, j) => insert(k, oldValues[j], oldHashes[j]));
  }
  insert(key, value, hashCodeOf(key, c.ctx));
  modified(c.obj);
  return javaNull();
}

/** After a new key goes into a LinkedHashMap, its eldest one goes if removeEldestEntry() says so, which a program's class may override (#118: an LRU cache). */
function dropEldest(c: Coll): void {
  const ks = keysOf(c), eldest = ks[0];
  const entry = newEntry(eldest, valuesOf(c)[0], c.ref, c.ctx);
  const drop = c.ctx.invokeUserMethod(c.ref, 'removeEldestEntry', [entry]);
  if (!drop || !javaValueToBoolean(drop)) return;
  // By its key: the method may have changed the map itself.
  const i = mapFind(c, eldest);
  if (i >= 0) mapRemoveAt(c, i);
}

/** Before a hash map's compute, computeIfAbsent or merge looks for its key (#134); a TreeMap has no table. */
function beforeCompute(c: Coll): void {
  if (!isTree(c.cls) && c.cls !== 'Hashtable') growForCompute(tableOf(c), [keysOf(c), valuesOf(c)], bucketOrdered(c.cls));
}

/**
 * The value of the function given to compute, computeIfAbsent,
 * computeIfPresent or merge. If it changed the map (a recursive memo:
 * `memo.computeIfAbsent(n, k -> fib(k - 1) + fib(k - 2))`), a
 * ConcurrentModificationException, as HashMap and TreeMap check.
 */
function computed(c: Coll, fn: JavaValue, args: JavaValue[], key: JavaValue, place?: { index: number; hash?: number }): JavaValue {
  if (c.cls === 'ConcurrentHashMap') return place && place.index >= 0 ? applyFunction(fn, 'apply', args, c.ctx) : concurrentlyComputed(c, fn, args, key, place?.hash);
  const before = modCountOf(c.obj, c.ctx);
  const value = applyFunction(fn, 'apply', args, c.ctx);
  if (modCountOf(c.obj, c.ctx) !== before) throw concurrentModification();
  return value;
}

/**
 * The same for a ConcurrentHashMap (#118), whose function may change the map,
 * but for the bucket its key goes into, and may not make its table grow while
 * that bucket is empty: an IllegalStateException, `Recursive update`.
 */
function concurrentlyComputed(c: Coll, fn: JavaValue, args: JavaValue[], key: JavaValue, newHash?: number): JavaValue {
  const table = tableOf(c), hash = newHash ?? spreadHash(key, c.ctx);
  if (newHash === undefined && mapFind(c, key) >= 0) return applyFunction(fn, 'apply', args, c.ctx);
  const bucket = () => hash & ((table.capacity || table.initialCapacity || 16) - 1);
  const inBucket = () => table.hashes.filter(h => (h & ((table.capacity || 16) - 1)) === bucket()).length;
  const reserved = (table.reserved ??= new Set()), b = bucket(), before = inBucket(), size = table.capacity;
  if (!before) {
    if (reserved.has(b)) throw new StdlibError(RECURSIVE_UPDATE);
    reserved.add(b);
  }
  try {
    const value = applyFunction(fn, 'apply', args, c.ctx);
    if (before && value.kind !== 'null' && size === table.capacity && inBucket() > before) throw new StdlibError(RECURSIVE_UPDATE);
    return value;
  } finally {
    if (!before) reserved.delete(b);
  }
}

/** Map.computeIfAbsent for the library's own code (Collectors.groupingBy, #68): the key's value, or the one `make` gives, put as computeIfAbsent puts it. */
export function valueOrPut(ref: JavaValue, key: JavaValue, make: () => JavaValue, ctx: StdlibContext): JavaValue {
  const c = collArg(ref, ctx);
  beforeCompute(c);
  if (placesOnce(c)) {
    const place = placeFor(c, key);
    if (place.index >= 0) return valuesOf(c)[place.index];
    const made = make();
    place.put(made, true);
    return made;
  }
  const i = mapFind(c, key);
  if (i >= 0) return valuesOf(c)[i];
  const value = make();
  mapPut(c, key, value, true);
  return value;
}

/** Each of a map's values replaced where it is, for the library's own code. */
export function replaceValues(ref: JavaValue, replace: (value: JavaValue) => JavaValue, ctx: StdlibContext): void {
  const map = collArg(ref, ctx);
  valuesOf(map).slice().forEach((v, i) => setValueAt(map, i, replace(v)));
}

/** In an access-ordered LinkedHashMap, using an entry moves it to the end (and counts as a change). */
function accessed(c: Coll, i: number): void {
  if (!c.obj.state?.accessOrder) return;
  const ks = keysOf(c), vs = valuesOf(c), hashes = tableOf(c).hashes;
  if (i === ks.length - 1) return;
  ks.push(ks.splice(i, 1)[0]);
  vs.push(vs.splice(i, 1)[0]);
  hashes.push(hashes.splice(i, 1)[0]);
  modified(c.obj);
}

/** Remove the entry at an index: its value. */
function mapRemoveAt(c: Coll, i: number): JavaValue {
  if (c.obj.state?.view) {
    const tree = treeOf(c), removed = mapRemoveAt(tree, treeIndex(c, i));
    goneFromView(c, tree);
    return removed;
  }
  const ks = keysOf(c), vs = valuesOf(c);
  const old = vs[i];
  if (isTree(c.cls)) removeFromTree(c, [ks, vs], i);
  else hashRemove(tableOf(c), [ks, vs], i);
  modified(c.obj);
  return old;
}

function mapClear(c: Coll): void {
  if (c.obj.state?.view) {
    for (let i = keysOf(c).length - 1; i >= 0; i--) mapRemoveAt(c, i);
    return;
  }
  keysOf(c).length = 0;
  valuesOf(c).length = 0;
  if (c.obj.state?.table) c.obj.state.table.hashes.length = 0; // the table keeps its capacity
  modified(c.obj);
}

/**
 * An empty tree filled from another with the same order: the keys are sorted
 * already, and none is compared (#165). False if it can't be.
 */
function fillFromSorted(c: Coll, source: Coll | undefined, arrays: JavaValue[][], items: readonly (readonly JavaValue[])[]): boolean {
  if (!source || !isTree(c.cls) || isEnumKeyed(c.cls) || c.obj.state?.view || arrays[0].length || !items[0].length) return false;
  if (!['TreeSet', 'TreeMap'].includes(source.cls) && !(source.cls === 'KeySet' && parentOf(source).cls === 'TreeMap')) return false;
  const orders = [c, source.cls === 'KeySet' ? parentOf(source) : source].map(x => comparatorOf(x.ref, c.ctx));
  if (orders[0] ? !orders[1] || !valuesEqual(orders[0], orders[1], c.ctx) : orders[1]) return false;
  arrays.forEach((a, i) => a.push(...items[i]));
  modified(c.obj);
  return true;
}

/** addAll, and new HashSet<>(c) and new TreeSet<>(c): each element in turn, but for a sorted set into an empty TreeSet. */
function setAddAll(c: Coll, source: Coll): boolean {
  const items = elements(source).slice();
  if (!c.obj.state?.view && fillFromSorted(c, source, [data(c)], [items])) return true;
  let changed = false;
  for (const e of items) if (setAdd(c, e)) changed = true;
  return changed;
}

/** putAll, and the copy constructors: a hash table is sized for the new entries first, as HashMap.putMapEntries does. */
function putAll(c: Coll, keys: JavaValue[], values: JavaValue[], source?: Coll): void {
  if (!c.obj.state?.view && source?.cls === 'TreeMap' && fillFromSorted(c, source, [keysOf(c), valuesOf(c)], [keys, values])) return;
  if (!isTree(c.cls) && c.cls !== 'Hashtable') presize(tableOf(c), [keysOf(c), valuesOf(c)], keys.length, bucketOrdered(c.cls));
  keys.forEach((k, i) => mapPut(c, k, values[i]));
}

/** One of Set.of's or Map.of's with so few elements that it asks each if it is the one, without a hash code (#165). */
function isSmallAndImmutable(c: Coll, size: number, most: number): boolean {
  const { restriction, madeBy } = c.obj.state ?? {};
  return restriction === 'immutable' && size > 0 && size <= (madeBy ? 1 : most) && !c.obj.fields.has('__unmodifiable__');
}

function mapMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const { ctx } = c;
  if (method === 'put' && c.obj.state?.view) return mapPut(c, args[0], args[1]);
  const vs = valuesOf(c);
  if (c.cls === 'ConcurrentHashMap') {
    const result = concurrentMapMethod(c, method, args);
    if (result) return result;
  }
  switch (method) {
    case 'put': return mapPut(c, args[0], args[1]);
    case 'get': case 'getOrDefault': {
      const i = mapFind(c, args[0]);
      if (i < 0 && method === 'getOrDefault' && c.cls === 'TreeMap') mapFind(c, args[0]); // Map's own getOrDefault: get(), then containsKey()
      if (i < 0) return method === 'get' ? javaNull() : args[1];
      const v = vs[i];
      accessed(c, i);
      return v;
    }
    case 'containsKey': return javaBool(mapFind(c, args[0]) >= 0);
    case 'containsValue': return javaBool(indexOfValue(vs, args[0], ctx) >= 0);
    case 'remove': {
      const i = mapFind(c, args[0], true);
      if (args.length === 2) {
        if (i < 0 || !sameValue(vs[i], args[1], ctx)) return javaBool(false);
        mapRemoveAt(c, i);
        return javaBool(true);
      }
      return i < 0 ? javaNull() : mapRemoveAt(c, i);
    }
    case 'putIfAbsent': {
      if (!placesOnce(c)) {
        const i = isTree(c.cls) && !vs.length ? -1 : mapFind(c, args[0]);
        if (i < 0 || vs[i].kind === 'null') return mapPut(c, args[0], args[1]);
        return vs[i];
      }
      const place = placeFor(c, args[0], true);
      if (place.index < 0) { place.put(args[1]); return javaNull(); }
      const v = vs[place.index];
      if (v.kind === 'null') vs[place.index] = args[1];
      accessed(c, place.index);
      return v;
    }
    case 'replace': {
      const i = mapFind(c, args[0]);
      if (args.length === 3) {
        if (i < 0 || !sameValue(vs[i], args[1], ctx)) return javaBool(false);
        setValueAt(c, i, args[2]);
        accessed(c, i);
        return javaBool(true);
      }
      if (i < 0) return javaNull();
      const old = vs[i];
      setValueAt(c, i, args[1]);
      accessed(c, i);
      return old;
    }
    case 'putAll': {
      const from = collArg(args[0], ctx), source = mapContents(from.obj, ctx.heap);
      if (source) putAll(c, source.keys.slice(), source.values.slice(), from);
      return javaNull();
    }
    case 'size': return javaInt(vs.length);
    case 'isEmpty': return javaBool(vs.length === 0);
    case 'clear': mapClear(c); return javaNull();
    case 'keySet': case 'navigableKeySet': return mapView(c, 'KeySet');
    case 'values': return mapView(c, 'Values');
    case 'entrySet': return mapView(c, 'EntrySet');
    case 'toString': return javaString(text(c.ref, ctx));
    case 'equals': return javaBool(valuesEqual(c.ref, args[0], ctx));
    case 'hashCode': return javaInt(hashCodeOf(c.ref, ctx));
  }
  if (c.cls === 'LinkedHashMap') return sequencedMapMethod(c, method, args);
  if (c.cls === 'Hashtable') {
    switch (method) {
      case 'keys': return enumeration(() => keysOf(c), 'Hashtable Enumerator', ctx);
      case 'elements': return enumeration(() => vs, 'Hashtable Enumerator', ctx);
      case 'contains': return javaBool(indexOfValue(vs, args[0], ctx) >= 0);
    }
  }
  return c.cls === 'TreeMap' ? treeMapMethod(c, method, args) : undefined;
}

/** What a ConcurrentHashMap does its own way (#118): null refused, and methods of its own. */
function concurrentMapMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const { ctx } = c, [key, value] = args;
  switch (method) {
    case 'get': case 'getOrDefault': case 'containsKey': if (key.kind === 'null') throw nullPointer(NULL_KEY_HASH); return undefined;
    case 'remove':
      if (key.kind === 'null') throw nullPointer(args.length === 1 ? NULL_KEY_HASH : undefined);
      return value?.kind === 'null' ? javaBool(false) : undefined;
    case 'put': case 'putIfAbsent': case 'replace': case 'containsValue': case 'contains':
      if (args.some(a => a.kind === 'null')) throw nullPointer();
      return method === 'contains' ? javaBool(indexOfValue(valuesOf(c), key, ctx) >= 0) : undefined;
    case 'mappingCount': return javaLong(BigInt(keysOf(c).length));
    case 'keys': case 'elements': {
      const view = collOf(mapView(c, method === 'keys' ? 'KeySet' : 'Values'), ctx)!, it = startIteration(view);
      return enumeration({ hasNext: () => hasNext(view, it), next: () => next(view, it) }, undefined, ctx);
    }
    case 'search': case 'reduce': case 'reduceKeys': case 'reduceValues': {
      let result: JavaValue = javaNull();
      const apply = (fn: JavaValue, ...a: JavaValue[]) => applyFunction(fn, 'apply', a, ctx);
      walkMap(c, (k, v) => {
        const each = method === 'reduceKeys' ? k : method === 'reduceValues' ? v : apply(args[1], k, v);
        result = result.kind === 'null' ? each : each.kind === 'null' ? result : apply(args[args.length - 1], result, each);
        return method === 'search' && result.kind !== 'null';
      });
      return result;
    }
  }
  return undefined;
}

/** Each entry of a ConcurrentHashMap, as its iterators find them, until `each` says to stop. */
function walkMap(c: Coll, each: (key: JavaValue, value: JavaValue) => boolean | void): void {
  const values = collOf(mapView(c, 'Values'), c.ctx)!, it = startIteration(values);
  while (it.ahead) {
    const { key } = it.ahead;
    if (each(key!, next(values, it))) return;
  }
}

/** NavigableMap's methods (TreeMap). Entries it returns are snapshots, whose setValue() is refused. */
function treeMapMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const { ctx } = c;
  const ks = keysOf(c), vs = valuesOf(c);
  const entryAt = (i: number) => (i >= 0 && i < ks.length ? immutableEntry(ks[i], vs[i], ctx) : javaNull());
  switch (method) {
    case 'firstKey': if (!ks.length) throw noSuchElement(); return ks[0];
    case 'lastKey': if (!ks.length) throw noSuchElement(); return ks[ks.length - 1];
    case 'firstEntry': return entryAt(0);
    case 'lastEntry': return entryAt(ks.length - 1);
    case 'pollFirstEntry': case 'pollLastEntry': {
      if (!ks.length) return javaNull();
      const i = method === 'pollFirstEntry' ? 0 : ks.length - 1;
      const entry = entryAt(i);
      mapRemoveAt(c, i);
      return entry;
    }
    case 'floorKey': case 'lowerKey': case 'ceilingKey': case 'higherKey': {
      const i = neighbor(c, ks, args[0], method.slice(0, -3));
      return i >= 0 ? ks[i] : javaNull();
    }
    case 'floorEntry': case 'lowerEntry': case 'ceilingEntry': case 'higherEntry':
      return entryAt(neighbor(c, ks, args[0], method.slice(0, -5)));
    case 'headMap': case 'tailMap': case 'subMap': return rangeView(c, 'TreeMap', method, args);
    case 'descendingMap': case 'reversed': return treeView(c, 'TreeMap', { reversed: true });
    case 'putFirst': case 'putLast': throw unsupported();
    case 'descendingKeySet': return treeView(c, 'TreeSet', { reversed: true });
    case 'comparator': return comparatorOf(c.ref, ctx) ?? javaNull();
  }
  return undefined;
}

// ── Map views: keySet(), values(), entrySet() ──

/**
 * A view of a map: keySet() and values() share the map's `__keys__` /
 * `__values__` array, so they are always current; entrySet() holds Map.Entry
 * objects, refreshed from the map whenever it is used.
 */
function mapView(map: Coll, cls: 'KeySet' | 'Values' | 'EntrySet'): JavaValue {
  const { ctx } = map;
  const shown = cls === 'EntrySet'
    ? { kind: 'arrayRef' as const, heapId: ctx.allocArray('Object', []) }
    : map.obj.fields.get(cls === 'KeySet' ? '__keys__' : '__values__')!;
  const heapId = ctx.allocObject(cls, new Map<string, JavaValue>([['__target__', map.ref], ['__data__', shown]]));
  const view = collOf({ kind: 'objectRef', heapId, className: cls }, ctx)!;
  // (A tree's view isn't gone through until its entries are.)
  const settle = map.obj.state?.settle;
  if (settle) stateOf(view.obj).settle = cls === 'EntrySet' ? () => { if (ctx.drawing) settle(); else refreshEntries(view); } : settle;
  else if (cls === 'EntrySet') refreshEntries(view);
  return view.ref;
}

const entryField = (entry: JavaValue, name: string, ctx: StdlibContext) => builtinObject(entry, ctx)!.fields.get(name)!;

/** A Map.Entry: `__map__` is the map it writes through to (none for a snapshot such as firstEntry()). */
function newEntry(key: JavaValue, value: JavaValue, map: JavaObjectRef | undefined, ctx: StdlibContext): JavaValue {
  const fields = new Map<string, JavaValue>([['key', key], ['value', value]]);
  if (map) fields.set('__map__', map);
  return { kind: 'objectRef', heapId: ctx.allocObject('MapEntry', fields), className: 'MapEntry' };
}

/** An entry that can't be changed: TreeMap.firstEntry() and the like, Map.entry(k, v). */
export function immutableEntry(key: JavaValue, value: JavaValue, ctx: StdlibContext, madeBy?: string): JavaValue {
  const entry = newEntry(key, value, undefined, ctx);
  Object.assign(stateOf(builtinObject(entry, ctx)!), { restriction: 'immutable', madeBy });
  return entry;
}

/** Bring an entrySet() up to date with its map, keeping the entry objects of keys still there. */
function refreshEntries(view: Coll): void {
  const map = parentOf(view);
  const ks = keysOf(map), vs = valuesOf(map);
  const entries = backingArray(view.ref, view.ctx)!.elements;
  const byKey = new Map(entries.map(e => [entryField(e, 'key', view.ctx), e]));
  const fresh = ks.map((k, i) => {
    const existing = byKey.get(k);
    if (!existing || (map.cls === 'ConcurrentHashMap' && entryField(existing, 'value', view.ctx) !== vs[i])) return newEntry(k, vs[i], map.ref, view.ctx);
    builtinObject(existing, view.ctx)!.fields.set('value', vs[i]);
    return existing;
  });
  entries.splice(0, entries.length, ...fresh);
}

/** The index of the key of an entry that the map holds with an equal value, or -1. */
function entryIndex(map: Coll, entry: JavaValue): number {
  const e = builtinObject(entry, map.ctx);
  if (e?.className !== 'MapEntry') return -1;
  const i = mapFind(map, e.fields.get('key')!);
  return i >= 0 && sameValue(valuesOf(map)[i], e.fields.get('value')!, map.ctx) ? i : -1;
}

/** ConcurrentHashMap.newKeySet() (#118): a set, the keys of a map of its own. */
export function newKeySet(ctx: StdlibContext): JavaValue {
  const set = mapView(collOf(newBuiltin('ConcurrentHashMap', [], ctx), ctx)!, 'KeySet');
  stateOf(collOf(set, ctx)!.obj).madeBy = 'newKeySet';
  return set;
}
const isNewKeySet = (c: Coll) => c.obj.state?.madeBy === 'newKeySet';

function mapViewMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const map = parentOf(c);
  if (c.cls === 'EntrySet') refreshEntries(c);
  switch (method) {
    case 'add': case 'addAll':
      if (isNewKeySet(c)) return method === 'add' ? javaBool(addValue(c, args[0])) : collectionMethod(c, method, args);
      throw unsupported();
    case 'remove': {
      if (map.cls === 'ConcurrentHashMap' && c.cls === 'KeySet' && args[0].kind === 'null') throw nullPointer(NULL_KEY_HASH);
      const i = c.cls === 'KeySet' ? mapFind(map, args[0], true)
        : c.cls === 'Values' ? indexOfValue(valuesOf(map), args[0], c.ctx)
        : entryIndex(map, args[0]);
      if (i < 0) return javaBool(false);
      mapRemoveAt(map, i);
      if (c.cls === 'EntrySet') refreshEntries(c);
      return javaBool(true);
    }
  }
  if (c.cls === 'KeySet' && map.cls === 'TreeMap') {
    const result = navigableSetMethod(map, c, keysOf(map), method, args, i => mapRemoveAt(map, i));
    if (result !== undefined) return result;
  }
  return collectionMethod(c, method, args);
}

// ── Map.Entry ──

function entryMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const { fields } = c.obj;
  const key = fields.get('key')!;
  // An entry of a map's entrySet() shows the map's current value.
  const map = collOf(fields.get('__map__'), c.ctx);
  const index = map ? keysOf(map).indexOf(key) : -1;
  const own = map?.cls === 'ConcurrentHashMap'; // its entries keep the value they were given with
  if (map && index >= 0 && !own) fields.set('value', valuesOf(map)[index]);
  if (own && method === 'setValue' && args[0].kind === 'null') throw nullPointer();
  switch (method) {
    case 'getKey': return key;
    case 'getValue': return fields.get('value')!;
    case 'setValue': {
      const old = fields.get('value')!;
      fields.set('value', args[0]);
      if (map && index >= 0) setValueAt(map, index, args[0]);
      return old;
    }
    case 'toString': return javaString(text(c.ref, c.ctx));
    case 'equals': return javaBool(valuesEqual(c.ref, args[0], c.ctx));
    case 'hashCode': return javaInt(hashCodeOf(c.ref, c.ctx));
  }
  return undefined;
}

// ── Unmodifiable views ──

/** Results of an unmodifiable collection's methods that are views themselves, so unmodifiable too. */
const VIEW_RESULTS = new Set([
  'keySet', 'values', 'entrySet', 'navigableKeySet', 'subList',
  'headSet', 'tailSet', 'subSet', 'descendingSet', 'headMap', 'tailMap', 'subMap', 'descendingMap', 'descendingKeySet',
]);

function unmodifiableMethod(c: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  // Changes were refused already (MUTATORS); everything else reads the collection.
  if (method === 'iterator') return makeIterator(c);
  const result = callInstanceMethod(c.obj.fields.get('__unmodifiable__')!, method, args, c.ctx);
  return result && VIEW_RESULTS.has(method) ? unmodifiableView(result, c.ctx) : result;
}

// ── Iterators and for-each ──

/**
 * How an iterator decides hasNext(): an ArrayList's (and Vector's, and a
 * subList's) compares its cursor with the size (`cursor != size`), a
 * LinkedList's, ArrayDeque's or PriorityQueue's checks `cursor < size`, and a
 * HashMap's, LinkedHashMap's or TreeMap's (and so their sets' and views')
 * found the next entry when it moved. The difference shows when a for-each
 * loop removes an element: removing the second-to-last element of an
 * ArrayList ends the loop without ConcurrentModificationException.
 */
function iterationStyle(c: Coll): 'index' | 'lessThan' | 'linked' {
  const root = libraryClass(rootOf(c.obj, c.ctx));
  if (SET_LIKE.has(root) || MAP_LIKE.has(root)) return 'linked';
  return root === 'LinkedList' || root === 'PriorityQueue' || root === 'ArrayDeque' ? 'lessThan' : 'index';
}

/** The ConcurrentHashMap a view shows, if it is one's. */
function concurrentMapOf(c: Coll): Coll | undefined {
  for (let at: Coll | undefined = c; at; at = collOf(at.obj.fields.get('__target__') ?? at.obj.fields.get('__unmodifiable__'), c.ctx)) {
    if (at.cls === 'ConcurrentHashMap') return at;
  }
  return undefined;
}

/**
 * An iterator over a ConcurrentHashMap (#118) settles on what it gives next as
 * it moves on: the next key of the bucket it is in, else the first of the next
 * bucket. It walks the buckets the table had when it was made: where the table
 * grew since, each is several.
 */
function lookAhead(c: Coll, map: Coll, it: IterationState): void {
  const keys = keysOf(map), { hashes, capacity } = tableOf(map), last = it.ahead;
  const base = it.buckets!;
  const bucket = (i: number) => hashes[i] & (capacity - 1);
  const settle = (i: number) => {
    if (c.cls === 'EntrySet') refreshEntries(c);
    const rest: JavaValue[] = [];
    for (let j = i + 1; j < keys.length && bucket(j) === bucket(i); j++) rest.push(keys[j]);
    it.ahead = { key: keys[i], value: elements(c)[i], bucket: bucket(i), capacity, rest };
  };
  it.ahead = undefined;
  if (!keys.length || !base) return;
  if (last) {
    // The rest of its bucket: as it is now if the key is still there, as it was if not, or before the table grew.
    const then = capacity === last.capacity ? { keys, hashes } : tableOf(map).past!.find(p => p.capacity === last.capacity)!;
    const at = then.keys.indexOf(last.key!);
    const rest = at < 0 ? last.rest : then.keys.filter((_, i) => i > at && (then.hashes[i] & (last.capacity - 1)) === last.bucket);
    const next = rest.map(k => keys.indexOf(k)).find(i => i >= 0);
    if (next !== undefined) {
      settle(next);
      it.ahead = { ...it.ahead!, bucket: last.bucket, capacity: last.capacity, rest: rest.slice(rest.indexOf(keys[next]) + 1) };
      return;
    }
  }
  // Then the buckets after that one, in the order of the table it walks: each bucket became two where the table grew, which
  // come one after the other, and so on for each of those.
  const place = (b: number, size: number) => {
    let at = b & (base - 1), width = 1;
    for (let bit = base; bit < size; bit *= 2) {
      width /= 2;
      if (b & bit) at += width;
    }
    return { at, end: at + width };
  };
  const seen = last ? place(last.bucket, last.capacity).end : 0;
  let best = -1, bestAt = Infinity;
  for (let i = 0; i < keys.length; i++) {
    const { at } = place(bucket(i), capacity);
    if (at >= seen && at < bestAt) [best, bestAt] = [i, at];
  }
  if (best >= 0) settle(best);
}

/** The same over a concurrent queue: the element after the one it has just settled on, which `cursor` is the place of. An ArrayBlockingQueue's settles one element earlier whether there is one. */
function lookAheadInQueue(c: Coll, it: IterationState): void {
  const els = data(c), value = c.cls === 'ArrayBlockingQueue' && it.nextExists === false ? undefined : els[it.cursor];
  it.ahead = value && { value, bucket: 0, capacity: 0, rest: [] };
  if (value) it.cursor++;
  it.nextExists = it.cursor < els.length;
}

function startIteration(c: Coll, descending = false): IterationState {
  const it = newIteration(c, descending), map = concurrentMapOf(c);
  if (map) {
    it.buckets = tableOf(map).capacity;
    lookAhead(c, map, it);
  } else if (CONCURRENT_QUEUES.has(c.cls)) {
    lookAheadInQueue(c, it);
    stateOf(c.obj).iterators = [...walkers(c).filter(other => other.ahead), it];
  } else if (libraryClass(rootOf(c.obj, c.ctx)) === 'CopyOnWriteArrayList') {
    it.snapshot = [...elements(c)];
  }
  return it;
}

function newIteration(c: Coll, descending: boolean): IterationState {
  if (c.cls === 'EntrySet') refreshEntries(c);
  return { cursor: 0, lastRet: -1, expectedModCount: modCountOf(c.obj, c.ctx), nextExists: elements(c).length > 0, descending, ...(c.cls === 'EnumSet' ? { snapshot: [...data(c)] } : {}) };
}

/** The position after the element last given, or where that was if it is gone. */
function after(it: IterationState, els: readonly JavaValue[]): number {
  const at = els.indexOf(it.lastKey!);
  return at >= 0 ? at + 1 : Math.min(it.lastRet < 0 ? it.cursor : it.lastRet, els.length);
}

function hasNext(c: Coll, it: IterationState): boolean {
  if (it.forgetMeNot?.length || it.ahead) return true;
  if (it.buckets !== undefined || CONCURRENT_QUEUES.has(c.cls)) return false;
  const style = iterationStyle(c);
  if (it.lastKey) return after(it, iterated(c, it)) < iterated(c, it).length;
  if (style === 'linked') return it.nextExists === true;
  const n = c.cls === 'SubList' && !it.snapshot ? fieldInt(c.obj, '__size__') : iterated(c, it).length;
  return style === 'index' ? it.cursor !== n : it.cursor < n;
}

function next(c: Coll, it: IterationState): JavaValue {
  // A subList of any list but an ArrayList asks where it is before the list itself does.
  if (c.cls === 'SubList' && parentOf(c).cls !== 'ArrayList' && !hasNext(c, it)) throw noSuchElement();
  const map = concurrentMapOf(c);
  if (map || CONCURRENT_QUEUES.has(c.cls)) {
    const { ahead } = it;
    if (!ahead) throw noSuchElement();
    it.lastRetElement = map ? ahead.key : ahead.value;
    if (map) { it.cursor++; lookAhead(c, map, it); }
    else { it.lastRet = it.cursor - 1; lookAheadInQueue(c, it); }
    return ahead.value;
  }
  if (!it.snapshot && modCountOf(c.obj, c.ctx) !== it.expectedModCount) throw concurrentModification();
  const els = iterated(c, it);
  const n = els.length;
  if (it.lastKey) {
    // On from the element last given, wherever that is now (one removed since left the cursor at the next).
    it.cursor = after(it, els);
    it.nextExists = it.cursor < n;
  }
  if ((iterationStyle(c) === 'linked' && !it.nextExists) || it.cursor >= n) {
    const moved = it.forgetMeNot?.shift();
    if (!moved) throw noSuchElement();
    it.lastRet = -1;
    it.lastRetElement = moved;
    return moved;
  }
  const value = els[it.descending ? n - 1 - it.cursor : it.cursor];
  if (isEnumKeyed(libraryClass(rootOf(c.obj, c.ctx)))) it.lastKey = value;
  it.lastRet = it.cursor;
  it.lastRetElement = undefined;
  it.cursor++;
  it.nextExists = it.cursor < n;
  return value;
}

/** Iterator.remove(): removes what next() returned, and the iteration goes on from the element after it. */
function removeCurrent(c: Coll, it: IterationState): void {
  if (c.cls === 'LinkedList' && modCountOf(c.obj, c.ctx) !== it.expectedModCount) throw concurrentModification();
  if (it.snapshot && c.cls !== 'EnumSet') throw unsupported();
  if (it.lastRet < 0 && !it.lastRetElement) throw failure('IllegalStateException');
  const map = concurrentMapOf(c);
  if (map || CONCURRENT_QUEUES.has(c.cls)) {
    if (map) { const i = mapFind(map, it.lastRetElement!); if (i >= 0) mapRemoveAt(map, i); }
    else if (it.lastRet >= 0) queueRemoveAt(c, it.lastRet);
    it.lastRet = -1;
    it.lastRetElement = undefined;
    return;
  }
  if (modCountOf(c.obj, c.ctx) !== it.expectedModCount) throw concurrentModification();
  if (it.lastRet < 0) {
    // A PriorityQueue element the iterator came back for (see priorityQueueRemoveAt).
    const es = data(c);
    const i = es.indexOf(it.lastRetElement!);
    if (i >= 0) priorityQueueRemoveAt(c, i);
    it.lastRetElement = undefined;
  } else if (it.lastKey) {
    // From an EnumMap or EnumSet, wherever it is now, if it still is.
    const i = elements(c).indexOf(it.lastKey);
    if (i >= 0) removeAtIndex(c, i);
    if (i >= 0 && !it.snapshot) it.cursor--;
    it.lastRet = -1;
  } else {
    const n = elements(c).length;
    const moved = removeAtIndex(c, it.descending ? n - 1 - it.lastRet : it.lastRet);
    if (moved) (it.forgetMeNot ??= []).push(moved);
    else it.cursor--;
    it.lastRet = -1;
  }
  it.expectedModCount = modCountOf(c.obj, c.ctx);
}

/**
 * An Iterator object: the collection it walks and its cursor are fields, so
 * the drawing shows where it is; the rest of its state isn't drawn.
 */
function makeIterator(c: Coll, descending = false): JavaValue {
  const iteration = startIteration(c, descending);
  const heapId = c.ctx.allocObject('Iterator', new Map<string, JavaValue>([
    ['collection', c.ref],
    ['cursor', javaInt(0)],
  ]));
  const it: JavaValue = { kind: 'objectRef', heapId, className: 'Iterator' };
  builtinObject(it, c.ctx)!.state = { iteration };
  return it;
}

/** An iterator over what a generator makes (Stream.iterator(), #118), each element made when it is asked for. */
export function libraryIterator(source: Iterator<JavaValue>, ctx: StdlibContext): JavaValue {
  const ref = makeObject('Iterator', { source, ahead: undefined } satisfies Generated, ctx);
  return ref;
}

interface Generated { source: Iterator<JavaValue>; ahead?: IteratorResult<JavaValue> }

/** Enumeration (Vector.elements(), Hashtable.keys(), #118): the elements as they are when each is asked for. */
export function enumeration(items: (() => readonly JavaValue[]) | { hasNext(): boolean; next(): JavaValue }, name: string | undefined, ctx: StdlibContext): JavaValue {
  return makeObject('Enumeration', { items, name, at: 0 }, ctx, [['next', javaInt(0)]]);
}

defineClass('Enumeration', {
  package: 'java.util',
  call({ obj, ref }, method, args, ctx) {
    const e = obj.native as { items: () => readonly JavaValue[]; name?: string; at: number };
    if (typeof e.items !== 'function' && method !== 'asIterator') {
      const walk = e.items as { hasNext(): boolean; next(): JavaValue };
      return /^has(MoreElements|Next)$/.test(method) ? javaBool(walk.hasNext()) : /^next(Element)?$/.test(method) ? walk.next() : undefined;
    }
    switch (method) {
      case 'hasMoreElements': case 'hasNext': return javaBool(e.at < e.items().length);
      case 'nextElement': case 'next': {
        const items = e.items();
        if (e.at >= items.length) throw failure('NoSuchElementException', e.name);
        obj.fields.set('next', javaInt(e.at + 1));
        return items[e.at++];
      }
      case 'asIterator': {
        const next = (name: string) => callInstanceMethod(ref, name, args, ctx)!;
        return libraryIterator((function* () { while (javaValueToBoolean(next('hasMoreElements'))) yield next('nextElement'); })(), ctx);
      }
    }
    return undefined;
  },
});

// ListIterator (#118): an iterator that also goes back, and sets and adds where it is.

/** listIterator(index)'s check, in each class's words. */
function checkCursor(c: Coll, i: number): number {
  const n = listSize(c);
  if (i >= 0 && i <= n) return i;
  // List.of's own words, and a Vector's, which don't say its size.
  const { restriction, madeBy } = c.obj.state ?? {};
  const size = c.cls === 'Vector' || c.cls === 'Stack' ? '' : restriction === 'immutable' && c.cls !== 'SubList' && (!madeBy || madeBy === 'toList') ? ` Size: ${n}` : `, Size: ${n}`;
  throw failure('IndexOutOfBoundsException', `Index: ${i}${size}`);
}

function makeListIterator(c: Coll, cursor: number): JavaValue {
  const iteration: IterationState = { ...startIteration(c), cursor };
  const heapId = c.ctx.allocObject('ListIterator', new Map<string, JavaValue>([['collection', c.ref], ['cursor', javaInt(cursor)]]));
  const it: JavaValue = { kind: 'objectRef', heapId, className: 'ListIterator' };
  builtinObject(it, c.ctx)!.state = { iteration };
  return it;
}

function listIteratorMethod(iterator: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  const it = iterator.obj.state!.iteration!;
  const c = collOf(iterator.obj.fields.get('collection'), iterator.ctx)!;
  const checkUnchanged = () => { if (!it.snapshot && modCountOf(c.obj, c.ctx) !== it.expectedModCount) throw concurrentModification(); };
  const lastReturned = () => { if (it.lastRet < 0) throw failure('IllegalStateException'); return it.lastRet; };
  const moved = <T>(value: T): T => {
    iterator.obj.fields.set('cursor', javaInt(it.cursor));
    return value;
  };
  const changed = (cursor: number) => {
    it.cursor = cursor;
    it.lastRet = -1;
    it.expectedModCount = modCountOf(c.obj, c.ctx);
    return moved(javaNull());
  };
  switch (method) {
    case 'hasPrevious': return javaBool(it.cursor > 0);
    case 'nextIndex': return javaInt(it.cursor);
    case 'previousIndex': return javaInt(it.cursor - 1);
    case 'previous': {
      // A subList of any list but an ArrayList asks where it is first.
      if (it.cursor <= 0 && c.cls === 'SubList' && parentOf(c).cls !== 'ArrayList') throw noSuchElement();
      checkUnchanged();
      if (it.cursor <= 0) {
        // Arrays.asList's is AbstractList's, which passes on what the list says.
        if (c.obj.state?.restriction === 'fixedSize') throw failure('NoSuchElementException', `java.lang.ArrayIndexOutOfBoundsException: Index -1 out of bounds for length ${listSize(c)}`);
        throw noSuchElement();
      }
      it.lastRet = --it.cursor;
      return moved(it.snapshot?.[it.cursor] ?? listGet(c, it.cursor));
    }
    case 'set': case 'add': case 'remove': {
      if (c.obj.fields.has('__unmodifiable__') || it.snapshot) throw unsupported();
      if (c.obj.state?.restriction === 'immutable') throw unsupported();
      if (method === 'set') {
        const i = lastReturned();
        checkUnchanged();
        listSet(c, i, args[0]);
        return javaNull();
      }
      if (method === 'add') {
        checkUnchanged();
        requireChangeable(c, true);
        listInsert(c, it.cursor, args[0]);
        return changed(it.cursor + 1);
      }
      if (libraryClass(rootOf(c.obj, c.ctx)) === 'LinkedList') checkUnchanged();
      const i = lastReturned();
      checkUnchanged();
      requireChangeable(c, true);
      listRemoveAt(c, i);
      return changed(i);
    }
  }
  return undefined;
}

function iteratorMethod(iterator: Coll, method: string, args: JavaValue[]): JavaValue | undefined {
  if (method === 'forEachRemaining') {
    while (javaValueToBoolean(iteratorMethod(iterator, 'hasNext', [])!)) applyFunction(args[0], 'accept', [iteratorMethod(iterator, 'next', [])!], iterator.ctx);
    return javaNull();
  }
  const generated = iterator.obj.native as Generated | undefined;
  if (generated) {
    if (method === 'remove') throw unsupported('remove');
    // nextInt() and its kin are a PrimitiveIterator's (IntStream.iterator()).
    if (method !== 'hasNext' && !/^next(Int|Long|Double)?$/.test(method)) return undefined;
    generated.ahead ??= generated.source.next();
    if (method === 'hasNext') return javaBool(!generated.ahead.done);
    if (generated.ahead.done) throw noSuchElement();
    const { value } = generated.ahead;
    generated.ahead = undefined;
    return value as JavaValue;
  }
  const it = iterator.obj.state?.iteration;
  const c = collOf(iterator.obj.fields.get('collection'), iterator.ctx);
  if (!it || !c) return undefined;
  switch (method) {
    case 'hasNext': return javaBool(hasNext(c, it));
    case 'next': {
      const value = next(c, it);
      iterator.obj.fields.set('cursor', javaInt(it.cursor));
      return value;
    }
    case 'remove':
      removeCurrent(c, it);
      iterator.obj.fields.set('cursor', javaInt(it.cursor));
      return javaNull();
  }
  return undefined;
}

/**
 * The iterator a for-each loop over a collection uses, so that changing the
 * collection inside the loop fails as it does in Java (#21). Undefined if the
 * value isn't an iterable library collection (a Map isn't).
 */
export function forEachIterator(ref: JavaValue, ctx: StdlibContext): { hasNext(): boolean; next(): JavaValue } | undefined {
  const c = collOf(ref, ctx);
  startReading(c?.obj, ctx.heap);
  if (!c || collectionElements(c.obj, ctx.heap) === undefined) return undefined;
  const it = startIteration(c);
  return { hasNext: () => hasNext(c, it), next: () => next(c, it) };
}

/** A collection's elements in iteration order (a copy); undefined if not iterable (e.g. a Map). */
export function getIterableElements(ref: JavaValue, ctx: StdlibContext): JavaValue[] | undefined {
  const obj = builtinObject(ref, ctx);
  return obj ? collectionElements(obj, ctx.heap)?.slice() : undefined;
}

// ── For the static methods (Collections.*) ──

/**
 * Rewrite a list's elements in place (Collections.reverse, shuffle, swap,
 * fill, rotate): each position is set(), so a fixed-size list allows it and
 * an immutable one doesn't.
 */
export function rewriteList(list: JavaValue, ctx: StdlibContext, rewrite: (els: JavaValue[]) => JavaValue[]): void {
  const c = collArg(list, ctx);
  requireChangeable(c, false);
  rewrite(elements(c).slice()).forEach((e, i) => listSet(c, i, e));
}

// ── The collections' methods that take functions ──

/** The maps whose compute(), merge() and putIfAbsent() look for a key once: java.util's own, not a class of the program's that may override get() or put(), nor a view. */
function placesOnce(c: Coll): boolean {
  return ['HashMap', 'LinkedHashMap', 'TreeMap', 'ConcurrentHashMap'].includes(c.cls) && !c.obj.base && !c.obj.state?.view && !c.obj.state?.restriction;
}

/**
 * computeIfAbsent, computeIfPresent, compute and merge as those classes do
 * them (#165): the key found once, the function called, and its value put
 * where the key was found, or the entry removed for a null.
 */
function computeInPlace(map: Coll, method: string, args: JavaValue[]): JavaValue {
  const [key, given] = args;
  if (method !== 'computeIfPresent') beforeCompute(map);
  if (method === 'computeIfPresent' && map.obj.state?.table && !map.obj.state.table.concurrent && !map.obj.state.table.capacity) return javaNull();
  const place = placeFor(map, key, method === 'computeIfAbsent'), found = place.index;
  const old = found >= 0 ? valuesOf(map)[found] : javaNull();
  const present = old.kind !== 'null';
  if (method === 'computeIfAbsent' && present) { accessed(map, found); return old; }
  if (method === 'computeIfPresent' && !present) return old;
  // (A ConcurrentHashMap's function may change the map, so its key is looked for by which object it is.)
  const known = found >= 0 ? keysOf(map)[found] : undefined;
  const value = method === 'merge' ? (present ? computed(map, args[2], [old, given], key, place) : given)
    : computed(map, given, method === 'computeIfAbsent' ? [key] : [key, old], key, place);
  const at = known && keysOf(map)[found] !== known ? keysOf(map).indexOf(known) : found;
  if (value.kind !== 'null') {
    if (at < 0) place.put(value, true);
    else { valuesOf(map)[at] = value; accessed(map, at); }
  } else if (at >= 0 && method !== 'computeIfAbsent') {
    // HashMap looks for the entry again to remove it.
    if (map.cls === 'HashMap' || map.cls === 'LinkedHashMap') hashFind(tableOf(map), keysOf(map), key, method === 'computeIfPresent' ? spreadHash(key, map.ctx) : tableOf(map).hashes[at], map.ctx);
    mapRemoveAt(map, at);
  }
  return value;
}

/**
 * forEach, removeIf and replaceAll of a collection, and forEach,
 * computeIfAbsent, computeIfPresent, compute, merge and replaceAll of a map,
 * as java.util defines them, through the collection's own methods (so
 * immutable collections refuse, and hashing and ordering apply).
 */
export function collectionFunctional(ref: JavaValue, method: string, args: JavaValue[], isMap: boolean, ctx: StdlibContext): JavaValue | undefined {
  const call = (name: string, a: JavaValue[]) => callInstanceMethod(ref, name, a, ctx) ?? javaNull();
  const obj = ctx.heap.get((ref as JavaObjectRef).heapId) as JavaObject;
  if (isMap) {
    const map = collArg(ref, ctx);
    if (map.cls === 'ConcurrentHashMap' && method !== 'forEach' && args.some(a => a.kind === 'null')) throw nullPointer();
    switch (method) {
      case 'forEach': {
        if (args[0]?.kind === 'null') throw nullPointer();
        if (map.cls === 'ConcurrentHashMap') {
          // Its forEach(parallelism, action) too; both walk the map as its iterators do.
          walkMap(map, (k, v) => { applyFunction(args[args.length - 1], 'accept', [k, v], ctx); });
          return javaNull();
        }
        const { keys, values } = mapContents(obj, ctx.heap)!;
        [...keys].forEach((k, i) => applyFunction(args[0], 'accept', [k, values[i]], ctx));
        return javaNull();
      }
      case 'computeIfAbsent': case 'computeIfPresent': case 'compute': case 'merge': {
        if (args.slice(1).some(a => a.kind === 'null')) throw nullPointer();
        if (placesOnce(map)) return computeInPlace(map, method, args);
      }
    }
    switch (method) {
      case 'computeIfAbsent': {
        beforeCompute(map);
        const old = isTree(map.cls) && !keysOf(map).length ? javaNull() : call('get', [args[0]]);
        if (old.kind !== 'null') return old;
        const value = computed(map, args[1], [args[0]], args[0]);
        if (value.kind !== 'null') mapPut(map, args[0], value, true);
        return value;
      }
      case 'computeIfPresent': {
        const old = isTree(map.cls) && !keysOf(map).length ? javaNull() : call('get', [args[0]]);
        if (old.kind === 'null') return javaNull();
        const value = computed(map, args[1], [args[0], old], args[0]);
        call(value.kind === 'null' ? 'remove' : 'put', value.kind === 'null' ? [args[0]] : [args[0], value]);
        return value;
      }
      case 'compute': {
        beforeCompute(map);
        const old = isTree(map.cls) && !keysOf(map).length ? javaNull() : call('get', [args[0]]);
        const value = computed(map, args[1], [args[0], old], args[0]);
        if (value.kind === 'null') {
          if (old.kind !== 'null' || javaValueToBoolean(call('containsKey', [args[0]]))) call('remove', [args[0]]);
        } else {
          mapPut(map, args[0], value, true);
        }
        return value;
      }
      case 'merge': {
        beforeCompute(map);
        const old = isTree(map.cls) && !keysOf(map).length ? javaNull() : call('get', [args[0]]);
        const value = old.kind === 'null' ? args[1] : computed(map, args[2], [old, args[1]], args[0]);
        if (value.kind === 'null') call('remove', [args[0]]);
        else mapPut(map, args[0], value, true);
        return value;
      }
      case 'replaceAll': {
        // Each value replaced where it is: no access reorders an access-ordered LinkedHashMap (#68); a change of the map's own is a ConcurrentModificationException.
        const before = modCountOf(obj, ctx);
        keysOf(map).slice().forEach((k, i) => setValueAt(map, i, applyFunction(args[0], 'apply', [k, valuesOf(map)[i]], ctx)));
        if (modCountOf(obj, ctx) !== before) throw failure('ConcurrentModificationException');
        return javaNull();
      }
    }
    return undefined;
  }
  switch (method) {
    case 'forEach': {
      if (args[0]?.kind === 'null') throw nullPointer();
      for (const e of [...(collectionElements(obj, ctx.heap) ?? [])]) applyFunction(args[0], 'accept', [e], ctx);
      return javaNull();
    }
    case 'removeIf': {
      if (args[0]?.kind === 'null') throw nullPointer();
      return javaBool(removeWhere(collOf(ref, ctx)!, e => javaValueToBoolean(applyFunction(args[0], 'test', [e], ctx))));
    }
    case 'replaceAll': {
      const elements = [...(collectionElements(obj, ctx.heap) ?? [])];
      elements.forEach((e, i) => call('set', [javaInt(i), applyFunction(args[0], 'apply', [e], ctx)]));
      return javaNull();
    }
  }
  return undefined;
}
