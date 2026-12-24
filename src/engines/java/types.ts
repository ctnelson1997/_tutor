/**
 * Java Runtime Type System
 *
 * Represents Java values during interpretation. Primitives are stored inline,
 * objects/arrays are stored on a heap and referenced by ID.
 */

import { floatToString, doubleToString } from './numeric';
import type { JavaPattern } from './stdlib/regex';
import type { TreeShape } from './stdlib/redBlack';
import { definedClass } from './stdlib/registry';
import { MAX_ARRAY_LENGTH, MAX_STRING_LENGTH, outOfMemory } from './errors';

export type JavaPrimitiveType = 'int' | 'double' | 'boolean' | 'char' | 'long' | 'float' | 'byte' | 'short';
export type JavaType = JavaPrimitiveType | 'String' | 'void' | 'null' | string; // string for class names

/**
 * A primitive value. A long is a bigint, a boolean a boolean, and every other
 * type a number within its range (a float rounded to single precision); see
 * numeric.ts.
 */
export interface JavaPrimitive {
  kind: 'primitive';
  javaType: JavaPrimitiveType;
  value: number | boolean | bigint;
  /**
   * A boxed value (an Integer, a Double, …): an object, so `==` on two boxes
   * compares identity. Integer.valueOf's cache makes small values shared.
   */
  boxed?: boolean;
}

export interface JavaString {
  kind: 'string';
  value: string;
}

export interface JavaNull {
  kind: 'null';
}

export interface JavaArrayRef {
  kind: 'arrayRef';
  heapId: string;
}

export interface JavaObjectRef {
  kind: 'objectRef';
  heapId: string;
  className: string;
}

export type JavaValue = JavaPrimitive | JavaString | JavaNull | JavaArrayRef | JavaObjectRef;

export interface JavaArray {
  elementType: JavaType;
  elements: JavaValue[];
  /** A library list's storage as well (Arrays.asList of the program's array): a write to it changes the list's drawing too (#98). */
  backsList?: true;
}

export interface JavaObject {
  className: string;
  fields: Map<string, JavaValue>;
  /**
   * Made by the standard library (a collection, Scanner, StringBuilder, a
   * library exception, …). How an object is drawn, printed and dispatched
   * depends on this, not on its class name, since a user class may be called
   * LinkedList or Stack too.
   */
  builtin?: boolean;
  /**
   * The library class a program's class extends (`class LRU extends
   * LinkedHashMap`, #118): the object is one of those too, with its contents
   * (`__data__`, …) and state beside the fields its own classes declare.
   */
  base?: string;
  /** A library collection's or iterator's state that isn't drawn (#21). */
  state?: LibraryState;
  /** An enum constant's name and position (#16), drawn as `Color.RED`. */
  enumConstant?: { name: string; ordinal: number; enumName: string };
  /**
   * A lambda's or method reference's function object (#16), drawn as its
   * source with what it captured (its fields). `run` is what calling it
   * needs, the evaluator's business.
   */
  lambda?: { text: string; run: unknown };
  /** A Throwable's own state (#64), apart from the fields its class declares (a field named `message` is the program's). */
  throwable?: ThrowableState;
  /** What a library object defined in stdlib/registry.ts keeps that isn't drawn (a BigInteger's bigint, a Matcher's match, #118). */
  native?: unknown;
  /** A Scanner's input and whether it is closed (#65); every Scanner on System.in shares one input. */
  scanner?: ScannerState;
}

/** What a Scanner reads (#65): its text, where it is in it, and whether it was closed (System.in, by any of its Scanners). */
export interface ScannerInput {
  text: string;
  pos: number;
  closed: boolean;
  /** The rest of a character's bytes, of which System.in.read() gave the first (#118). */
  bytes?: number[];
}

export interface ScannerState {
  input: ScannerInput;
  closed: boolean;
  /** The Java pattern useDelimiter() set (#75); whitespace when unset. */
  delimiter?: JavaPattern;
}

/**
 * What Throwable keeps (#64): the detail message getMessage() returns, the
 * cause (`causeSet` once a constructor or initCause() gave one, even null,
 * as initCause() then refuses another) and the suppressed exceptions.
 */
export interface ThrowableState {
  message: JavaValue;
  cause: JavaValue;
  causeSet: boolean;
  suppressed: JavaValue[];
}

/**
 * What a library collection or iterator keeps besides its contents (#21). The
 * contents are fields (`__data__`, or `__keys__` and `__values__`) so they
 * can be drawn; this is what the drawing leaves out.
 */
export interface LibraryState {
  /**
   * Structural changes so far (adds and removes, as Java's modCount counts
   * them). An iterator remembers the count it expects, and a for-each loop
   * whose collection changed under it throws ConcurrentModificationException.
   */
  modCount?: number;
  /** A HashMap's or HashSet's table (and the linked variants'), see stdlib/hashing.ts. */
  table?: HashTable;
  /** The shape of a TreeMap's or TreeSet's tree (#165), see stdlib/redBlack.ts. */
  tree?: TreeShape;
  /** List.of, Collections.unmodifiableList, …: no change is allowed. Arrays.asList: no change of size. */
  restriction?: 'immutable' | 'fixedSize';
  /** new LinkedHashMap<>(n, f, true): get() and put() move the entry to the end. */
  accessOrder?: boolean;
  /**
   * A copy that stands in for a view (`headSet()`, `descendingMap()`, …):
   * changing it is an error, since the change wouldn't reach the original.
   */
  snapshotOf?: string;
  /** A headSet(), descendingMap(), … of a TreeSet or TreeMap (#117): what it shows of which tree. */
  view?: TreeView;
  /** Bring what such a view (or its keySet(), values() or entrySet()) shows up to date with its tree, before it is read. */
  settle?: () => void;
  /** The length of a Vector's array, which its messages name. */
  capacity?: number;
  /** What made an immutable collection or an entry, which decides its class (runtimeClass.ts) and its index errors' words: List.of and its kin unless given. */
  madeBy?: string;
  /** An Iterator's position, see stdlib/iteration.ts. */
  iteration?: IterationState;
  /** The iterators under way over a concurrent queue (#118), which its changes move along. */
  iterators?: IterationState[];
}

/**
 * A view of a sorted tree: its elements between two bounds (in the tree's
 * order; none is the tree's end), `reversed` or not. It has arrays of its
 * own, filled again from the tree whenever that changed since `seen` (its
 * modification count); `start` and `end` are the tree's indices they are
 * from. Going through a view looks for its bounds again (`due`), as Java's
 * does, changed or not (#165).
 */
export interface TreeView {
  /** The TreeSet or TreeMap itself, never another view. */
  tree: JavaObjectRef;
  due?: boolean;
  /** Its size(), as counted when the tree's modification count was `countedAt`. */
  count?: number;
  countedAt?: number;
  /** Has its descending view been made? */
  turned?: boolean;
  from?: { key: JavaValue; inclusive: boolean };
  to?: { key: JavaValue; inclusive: boolean };
  reversed?: boolean;
  start: number;
  end: number;
  seen?: number;
}

/**
 * A hash table as java.util.HashMap keeps it: `capacity` buckets (0 until
 * the first put, when it becomes `initialCapacity`, or 16), and each key's
 * spread hash, parallel to the keys.
 */
export interface HashTable {
  capacity: number;
  initialCapacity: number;
  hashes: number[];
  /** A ConcurrentHashMap's (#118). */
  concurrent?: boolean;
  /** What it held each time before it grew, which an iterator in the middle of a bucket goes on with. */
  past?: { capacity: number; keys: readonly JavaValue[]; hashes: readonly number[] }[];
  /** Its empty buckets that a key goes into once its function (computeIfAbsent's, compute's) has made its value. */
  reserved?: Set<number>;
}

/**
 * Where an iterator is. `cursor` (also a drawn field) is the index next()
 * returns; `lastRet` the index it last returned (-1 after remove()).
 * `expectedModCount` is the collection's count when the iterator last
 * changed it. A HashMap, LinkedHashMap or TreeMap iterator decides hasNext()
 * when it moves (`nextExists`), the others from the size at the time.
 * `descending` walks from the end; `forgetMeNot` holds what a
 * PriorityQueue iterator's remove() moved behind the cursor.
 */
export interface IterationState {
  cursor: number;
  lastRet: number;
  expectedModCount: number;
  nextExists?: boolean;
  descending?: boolean;
  forgetMeNot?: JavaValue[];
  lastRetElement?: JavaValue;
  /** For an EnumSet's iterator (#118): the elements it had when the iterator was made, which are the ones given. */
  snapshot?: readonly JavaValue[];
  /** For an iterator that never fails (EnumMap's, #118): the element it last gave, which it goes on from. */
  lastKey?: JavaValue;
  /**
   * For an iterator over a ConcurrentHashMap or a concurrent queue (#118),
   * which settles what it gives next as it moves on, whatever happens to the
   * collection meanwhile: that, undefined at the end.
   */
  ahead?: { value: JavaValue; key?: JavaValue; bucket: number; capacity: number; rest: readonly JavaValue[] };
  /** The size of the map's table when its iterator was made, which it walks the buckets of. */
  buckets?: number;
}

/** Is this heap entry a standard-library object (see JavaObject.builtin)? */
export function isBuiltinObject(entry: JavaHeapEntry | undefined): entry is JavaObject {
  return entry !== undefined && isJavaObject(entry) && entry.builtin === true;
}

/** Is this heap entry what the standard library works on: one of its objects, or a program's object whose class extends one of its classes? */
export function isLibraryObject(entry: JavaHeapEntry | undefined): entry is JavaObject {
  return entry !== undefined && isJavaObject(entry) && (entry.builtin === true || entry.base !== undefined);
}

/** The library class an object is of: its own, or the one its class extends. */
export const libraryClass = (obj: JavaObject): string => obj.base ?? obj.className;

export type JavaHeapEntry = JavaArray | JavaObject;

export function isJavaArray(entry: JavaHeapEntry): entry is JavaArray {
  return 'elements' in entry;
}

export function isJavaObject(entry: JavaHeapEntry): entry is JavaObject {
  return 'className' in entry && 'fields' in entry;
}

/** The collection an unmodifiable view (Collections.unmodifiableList, …) shows. */
function unmodifiableTarget(obj: JavaObject, heap: Map<string, JavaHeapEntry>): JavaObject | undefined {
  const target = obj.fields.get('__unmodifiable__');
  const entry = target?.kind === 'objectRef' ? heap.get(target.heapId) : undefined;
  return entry && isJavaObject(entry) ? entry : undefined;
}

/** A program is about to go through a collection from its start (a print, a loop, a stream): a view of a tree looks for its bounds anew. */
export function startReading(obj: JavaObject | undefined, heap: Map<string, JavaHeapEntry>): void {
  for (let at = obj; at; ) {
    if (at.state?.view) at.state.view.due = true;
    const target = at.fields.get('__target__') ?? at.fields.get('__unmodifiable__');
    const next = target?.kind === 'objectRef' ? heap.get(target.heapId) : undefined;
    at = next && isJavaObject(next) ? next : undefined;
  }
}

/**
 * The elements of a library list, set or queue, in iteration order: its
 * `__data__` array, an unmodifiable view's collection's, or for a subList()
 * view, its range of the parent list (a copy). Undefined for anything else.
 */
export function collectionElements(obj: JavaObject, heap: Map<string, JavaHeapEntry>): JavaValue[] | undefined {
  obj.state?.settle?.();
  const reversed = reversedTarget(obj, heap);
  if (reversed) return collectionElements(reversed, heap)?.slice().reverse();
  const data = obj.fields.get('__data__');
  if (data?.kind === 'arrayRef') {
    const arr = heap.get(data.heapId);
    return arr && isJavaArray(arr) ? arr.elements : undefined;
  }
  const target = unmodifiableTarget(obj, heap);
  if (target) return collectionElements(target, heap);
  const parent = obj.fields.get('__target__');
  if (obj.className === 'SubList' && parent?.kind === 'objectRef') {
    const p = heap.get(parent.heapId);
    const all = p && isJavaObject(p) ? collectionElements(p, heap) : undefined;
    const offset = Number((obj.fields.get('__offset__') as JavaPrimitive).value);
    return all?.slice(offset, offset + Number((obj.fields.get('__size__') as JavaPrimitive).value));
  }
  return undefined;
}

/** The collection a reversed() view (#75) shows backwards. */
function reversedTarget(obj: JavaObject, heap: Map<string, JavaHeapEntry>): JavaObject | undefined {
  const target = obj.fields.get('__reversed__');
  const entry = target?.kind === 'objectRef' ? heap.get(target.heapId) : undefined;
  return entry && isJavaObject(entry) ? entry : undefined;
}

/** A library map's keys and values, in iteration order (its `__keys__` and `__values__` arrays, or an unmodifiable view's map's, or a reversed() view's map's backwards). */
export function mapContents(obj: JavaObject, heap: Map<string, JavaHeapEntry>): { keys: JavaValue[]; values: JavaValue[] } | undefined {
  obj.state?.settle?.();
  const reversed = reversedTarget(obj, heap);
  if (reversed) {
    const contents = mapContents(reversed, heap);
    return contents && { keys: contents.keys.slice().reverse(), values: contents.values.slice().reverse() };
  }
  const k = obj.fields.get('__keys__'), v = obj.fields.get('__values__');
  if (k?.kind !== 'arrayRef' || v?.kind !== 'arrayRef') {
    const target = unmodifiableTarget(obj, heap);
    return target ? mapContents(target, heap) : undefined;
  }
  const keys = heap.get(k.heapId), values = heap.get(v.heapId);
  return keys && isJavaArray(keys) && values && isJavaArray(values) ? { keys: keys.elements, values: values.elements } : undefined;
}

/** A new array's elements: one default value in every place (values never change in place), so a big array costs its places only (#155). */
export function defaultElements(type: JavaType, length: number): JavaValue[] {
  if (length > 0x7ffffffd) throw outOfMemory('Requested array size exceeds VM limit');
  if (length > MAX_ARRAY_LENGTH) throw outOfMemory();
  return new Array<JavaValue>(length).fill(defaultValue(type));
}

export function defaultValue(type: JavaType): JavaValue {
  switch (type) {
    case 'int': case 'byte': case 'short':
      return { kind: 'primitive', javaType: type, value: 0 };
    case 'long':
      return { kind: 'primitive', javaType: 'long', value: 0n };
    case 'float': case 'double':
      return { kind: 'primitive', javaType: type, value: 0.0 };
    case 'boolean':
      return { kind: 'primitive', javaType: 'boolean', value: false };
    case 'char':
      return { kind: 'primitive', javaType: 'char', value: 0 };
    default:
      return { kind: 'null' };
  }
}

/** A value as a JS number, for contexts that need one (an index, a size). A long beyond 2^53 loses precision. */
export function javaValueToNumber(val: JavaValue): number {
  if (val.kind === 'primitive') return typeof val.value === 'boolean' ? (val.value ? 1 : 0) : Number(val.value);
  if (val.kind === 'string') return parseFloat(val.value) || 0;
  return 0;
}

export function javaValueToBoolean(val: JavaValue): boolean {
  if (val.kind === 'primitive') {
    if (val.javaType === 'boolean') return val.value as boolean;
    return typeof val.value === 'bigint' ? val.value !== 0n : val.value !== 0;
  }
  if (val.kind === 'null') return false;
  return true;
}

/**
 * A stable stand-in for System.identityHashCode, which Object.toString and an
 * array's toString print in hex (`[I@1b6d3586`). Java's is arbitrary, so any
 * value will do; this one depends only on the heap id, so a program prints
 * the same thing every run.
 */
export function identityHash(heapId: string): string {
  // A positive 31-bit value, as Java's is, with eight hex digits.
  return (((Math.imul((Number(heapId) || heapId.length) + 1, 0x9e3779b1) >>> 1) | 0x10000000) >>> 0).toString(16);
}

const JAVA_LANG = new Set(['Object', 'String', 'Integer', 'Long', 'Short', 'Byte', 'Double', 'Float', 'Character', 'Boolean', 'Number', 'StringBuilder', 'StringBuffer', 'CharSequence', 'Comparable', 'Iterable']);
const JAVA_CONCURRENT = new Set(['ConcurrentHashMap', 'CopyOnWriteArrayList', 'ArrayBlockingQueue', 'LinkedBlockingQueue', 'ConcurrentLinkedQueue', 'ConcurrentMap', 'BlockingQueue']);
const JAVA_UTIL = new Set(['ArrayList', 'LinkedList', 'Vector', 'Stack', 'ArrayDeque', 'PriorityQueue', 'HashSet', 'LinkedHashSet', 'TreeSet', 'HashMap', 'LinkedHashMap', 'TreeMap', 'List', 'Set', 'Map', 'Queue', 'Deque', 'Collection', 'Scanner', 'Random', 'Iterator', 'Comparator', 'Hashtable', 'EnumMap', 'EnumSet', 'ListIterator', 'Optional', 'OptionalInt', 'OptionalLong', 'OptionalDouble', 'StringTokenizer', 'Locale', 'Collections', 'Arrays', 'Objects']);

/** A library class's full name, `java.lang.String`; any other name is returned as it is. */
export function qualifiedLibraryName(name: string): string {
  const defined = definedClass(name);
  return defined ? `${defined.package}.${name}` : JAVA_LANG.has(name) ? `java.lang.${name}` : JAVA_UTIL.has(name) ? `java.util.${name}` : JAVA_CONCURRENT.has(name) ? `java.util.concurrent.${name}` : name;
}

/**
 * A ClassCastException's message as HotSpot words it for `java Main` after
 * javac: each class with its module and loader, a program's class in the
 * unnamed module of loader 'app', a library class in java.base (#62).
 */
export function classCastMessage(from: string, fromProgram: boolean, to: string, toProgram = false): string {
  const place = (program: boolean) => (program ? "unnamed module of loader 'app'" : "module java.base of loader 'bootstrap'");
  const where = fromProgram === toProgram
    ? `${from} and ${to} are in ${place(fromProgram)}`
    : `${from} is in ${place(fromProgram)}; ${to} is in ${place(toProgram)}`;
  return `class ${from} cannot be cast to class ${to} (${where})`;
}

/** Each primitive type's wrapper class. */
export const BOXES: Record<string, string> = {
  int: 'Integer', long: 'Long', short: 'Short', byte: 'Byte', char: 'Character',
  float: 'Float', double: 'Double', boolean: 'Boolean',
};

const DESCRIPTORS: Record<string, string> = { int: 'I', long: 'J', double: 'D', float: 'F', char: 'C', byte: 'B', short: 'S', boolean: 'Z' };

/**
 * The name Class.getName() gives an array type, which its toString prints:
 * `[I`, `[[D`, `[Ljava.lang.String;`. `className` names an element class.
 */
export function arrayClassName(elementType: string, className: (name: string) => string = qualifiedLibraryName): string {
  if (elementType.endsWith('[]')) return '[' + arrayClassName(elementType.slice(0, -2), className);
  return DESCRIPTORS[elementType] ? `[${DESCRIPTORS[elementType]}` : `[L${className(elementType)};`;
}

export function javaValueToString(val: JavaValue, heap: Map<string, JavaHeapEntry>): string {
  switch (val.kind) {
    case 'primitive':
      if (val.javaType === 'char') return String.fromCharCode(val.value as number);
      if (val.javaType === 'boolean') return val.value ? 'true' : 'false';
      if (val.javaType === 'float') return floatToString(val.value as number);
      if (val.javaType === 'double') return doubleToString(val.value as number);
      return String(val.value); // a long's bigint prints without an n
    case 'string':
      return val.value;
    case 'null':
      return 'null';
    case 'arrayRef': {
      // An array prints its identity, as Object.toString does: [I@1b6d3586.
      const arr = heap.get(val.heapId);
      return `${arr && isJavaArray(arr) ? arrayClassName(arr.elementType) : '[Ljava.lang.Object;'}@${identityHash(val.heapId)}`;
    }
    case 'objectRef': {
      const obj = heap.get(val.heapId);
      // Only library objects have these forms; a user class named LinkedList prints as LinkedList@id.
      if (isLibraryObject(obj)) {
        // StringBuilder / StringBuffer -> their accumulated text
        if (val.className === 'StringBuilder' || val.className === 'StringBuffer') {
          const v = obj.fields.get('value');
          if (v && v.kind === 'string') return v.value;
        }
        const text = definedClass(val.className)?.text;
        if (text) return text(obj, { heap }, val);
        if (obj.enumConstant) return obj.enumConstant.name;
        // Map.Entry -> key=value
        if (val.className === 'MapEntry') {
          const k = obj.fields.get('key'), v = obj.fields.get('value');
          if (k && v) return javaValueToString(k, heap) + '=' + javaValueToString(v, heap);
        }
        // Maps -> {k=v, ...}
        const map = mapContents(obj, heap);
        if (map) return '{' + map.keys.map((k, i) => javaValueToString(k, heap) + '=' + javaValueToString(map.values[i], heap)).join(', ') + '}';
        // Lists / sets / queues / stacks -> [a, b, c]
        const elements = collectionElements(obj, heap);
        if (elements) return '[' + elements.map(e => javaValueToString(e, heap)).join(', ') + ']';
      }
      return `${isBuiltinObject(obj) ? qualifiedLibraryName(val.className) : val.className}@${identityHash(val.heapId)}`;
    }
  }
}


/** Create a JavaValue for an int literal */
export function javaInt(n: number): JavaPrimitive {
  return { kind: 'primitive', javaType: 'int', value: n | 0 };
}

export function javaDouble(n: number): JavaPrimitive {
  return { kind: 'primitive', javaType: 'double', value: n };
}

export function javaLong(n: bigint): JavaPrimitive {
  return { kind: 'primitive', javaType: 'long', value: BigInt.asIntN(64, n) };
}

/** A float, rounded to single precision. */
export function javaFloat(n: number): JavaPrimitive {
  return { kind: 'primitive', javaType: 'float', value: Math.fround(n) };
}

export function javaBool(b: boolean): JavaPrimitive {
  return { kind: 'primitive', javaType: 'boolean', value: b };
}

export function javaChar(c: number): JavaPrimitive {
  return { kind: 'primitive', javaType: 'char', value: c };
}

/**
 * Strings the program creates while it runs. Each is a distinct object for
 * `==`, as in Java, where `new String("hi") == "hi"` and
 * `scanner.next() == "yes"` are false. Literals and constant expressions are
 * interned (not in this set): equal ones are the same object.
 */
const runtimeStrings = new WeakSet<JavaString>();

/** A string created at run time: a new object for `==` (see runtimeStrings). */
export function javaString(s: string): JavaString {
  if (s.length > MAX_STRING_LENGTH) throw outOfMemory();
  const str: JavaString = { kind: 'string', value: s };
  runtimeStrings.add(str);
  return str;
}

/** An interned string: a literal, a constant expression, or String.intern()'s result. */
export function internedString(s: string): JavaString {
  return { kind: 'string', value: s };
}

export const isInterned = (s: JavaString): boolean => !runtimeStrings.has(s);

/** `a == b` on two strings: the same object, or two interned strings with the same characters. */
export function sameString(a: JavaString, b: JavaString): boolean {
  return a === b || (a.value === b.value && !runtimeStrings.has(a) && !runtimeStrings.has(b));
}

export function javaNull(): JavaNull {
  return { kind: 'null' };
}
