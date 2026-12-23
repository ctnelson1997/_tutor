/**
 * How the heap and values are drawn in a step (#9, #17): Java values as the
 * UI's RuntimeValues, heap objects (collections inline, library objects
 * without their internal fields), and the objects a step shows: those
 * reachable from its frames.
 */

import type { HeapObject, RuntimeValue, StackFrame } from '../../../types/snapshot';
import {
  type JavaValue,
  type JavaHeapEntry,
  type JavaArray,
  type JavaObject,
  isJavaArray,
  libraryClass,
  javaValueToString,
  javaString,
  javaNull,
  collectionElements,
  mapContents,
} from '../types';
import { stringLiteral, charLiteral } from '../literals';
import { primitiveText } from '../../../utils/valueDisplay';
import { SET_LIKE, definedClass, scannerRemaining, tokenizerRemaining } from '../stdlib';
import { type ThreadInfo, threadProperties } from '../stdlib/concurrent';

type Heap = Map<string, JavaHeapEntry>;

/** How much of an array or collection is drawn (#106), as JSTutor and PyTutor draw it: its first elements, or a map's first entries. */
const MAX_ELEMENTS = 100;
const MAX_ENTRIES = 50;

/** The last property of an array or collection drawn in part: how many more it has. */
function moreThan(shown: number, size: number): HeapObject['properties'] {
  return size > shown ? [{ key: '…', value: { type: 'empty', value: null, display: `… ${size - shown} more (${size} in all)` } }] : [];
}

/** The first elements of an array, list or set, by index. */
function firstElements(elements: readonly JavaValue[], heap: Heap): HeapObject['properties'] {
  const shown = elements.slice(0, MAX_ELEMENTS).map((e, i) => ({ key: String(i), value: javaToRuntime(e, heap) }));
  return [...shown, ...moreThan(MAX_ELEMENTS, elements.length)];
}

/**
 * What a library object's card is called. A collection that refuses changes
 * says so, as it looks like one that doesn't (#158): the JDK's own names
 * (`ImmutableCollections$ListN`) would say it less plainly.
 */
function cardName(obj: JavaObject): string {
  if (obj.className === 'MapEntry') return 'Map.Entry';
  if (obj.fields.has('__reversed__')) return 'reversed view';
  if (obj.fields.has('__unmodifiable__')) return 'unmodifiable view';
  switch (obj.state?.restriction) {
    case 'immutable': return 'immutable';
    case 'fixedSize': return 'Arrays.asList';
  }
  return obj.className;
}

const drawnStrings = new WeakMap<JavaValue, RuntimeValue>();
/** How much of a string a step shows: more than the page does when asked for it all. */
const MAX_TEXT = 100_000;

function drawString(text: string): RuntimeValue {
  if (text.length <= MAX_TEXT) {
    const display = stringLiteral(text);
    // Nothing escaped in a long one: the page writes the same literal from the value, which is posted once then.
    return text.length > 1000 && display.length === text.length + 2 ? { type: 'string', value: text } : { type: 'string', value: text, display };
  }
  const start = text.slice(0, MAX_TEXT);
  return { type: 'string', value: start, display: `${stringLiteral(start)} … (${text.length.toLocaleString('en-US')} characters in all)` };
}

/**
 * A value as a step shows it. Primitives and strings carry Java's own
 * rendering (`display`), so a char shows as 'B' (not like the String "B"),
 * a double as 5.0, a float as Java prints it (1.1, not 1.100000023841858),
 * a long exactly, and a string with its escapes ("a\nb").
 */
export function javaToRuntime(val: JavaValue, heap: Heap): RuntimeValue {
  switch (val.kind) {
    case 'primitive':
      switch (val.javaType) {
        case 'boolean': return { type: 'boolean', value: val.value as boolean };
        case 'char': {
          const code = val.value as number;
          return { type: 'string', value: String.fromCharCode(code), display: charLiteral(code) };
        }
        case 'long': return { type: 'bigint', value: String(val.value) }; // exact past 2^53
        case 'float': case 'double':
          return { type: 'number', value: val.value as number, display: javaValueToString(val, heap) };
        default: return { type: 'number', value: val.value as number };
      }
    case 'string': {
      // Drawn once (#154): a string never changes, and a long one is on every step.
      let shown = drawnStrings.get(val);
      if (!shown) drawnStrings.set(val, shown = drawString(val.value));
      return shown;
    }
    case 'null':
      return { type: 'null', value: null };
    case 'arrayRef':
    case 'objectRef':
      return { type: 'ref', heapId: val.heapId };
  }
}

/**
 * The text that names a map's entry (#113), different for any two different
 * keys: an object key's heap id, else the key as a Java literal, a long as
 * `1L`, a float as `1.0f`, a byte or short with its cast.
 */
function keyText(key: JavaValue, shown: RuntimeValue): string {
  if (shown.type === 'ref') return `#${shown.heapId}`;
  const text = primitiveText(shown);
  if (key.kind !== 'primitive') return text;
  switch (key.javaType) {
    case 'long': return `${text}L`;
    case 'float': return `${text}f`;
    case 'byte': case 'short': return `(${key.javaType}) ${text}`;
    default: return text;
  }
}

/**
 * A map's entries, each with its key drawn as the value it is (#113): an
 * object an arrow to its card, a string in quotes. In a map whose keys are of
 * several number types, each shows its own (`1` and `1L` are two keys).
 */
function mapEntries(allKeys: readonly JavaValue[], values: readonly JavaValue[], heap: Heap): HeapObject['properties'] {
  const keys = allKeys.slice(0, MAX_ENTRIES);
  const mixed = new Set(keys.flatMap(k => (k.kind === 'primitive' ? [k.javaType] : []))).size > 1;
  const entries = keys.map((k, i) => {
    let keyValue = javaToRuntime(k, heap);
    const key = keyText(k, keyValue);
    if (mixed && k.kind === 'primitive' && keyValue.type !== 'ref') keyValue = { ...keyValue, display: key };
    return { key, keyValue, value: javaToRuntime(values[i] ?? javaNull(), heap) };
  });
  return [...entries, ...moreThan(MAX_ENTRIES, allKeys.length)];
}

/** An array, one drawn in part labeled with its length, as `new` has it: `boolean[10001]`, `int[200][]`. */
export function serializeArray(id: string, entry: JavaArray, heap: Heap): HeapObject {
  const n = entry.elements.length;
  const label = n > MAX_ELEMENTS ? entry.elementType.replace(/^[^[]*/, type => `${type}[${n}]`) : `${entry.elementType}[]`;
  return { id, objectType: 'array', label, properties: firstElements(entry.elements, heap) };
}

/**
 * Render a heap object for a step. Library collections show their contents
 * inline (list/set/map objectTypes, views and unmodifiable collections what
 * they show); StringBuilder shows its text; a Scanner shows the input it has
 * left; other library objects hide their internal `__`-prefixed fields. An
 * instance of a user class shows its fields as declared, even when the class
 * is called LinkedList or Stack.
 */
export function serializeObject(id: string, entry: JavaObject, heap: Heap): HeapObject {
  const cls = entry.className;
  const fields = () => [...throwableProperties(entry, heap), ...Array.from(entry.fields.entries()).map(([k, v]) => ({ key: k, value: javaToRuntime(v, heap) }))];
  // A lambda or method reference: its source, with the values it captured.
  if (entry.lambda) return { id, objectType: 'function', label: entry.lambda.text, properties: fields() };
  // An enum constant is labeled with its name.
  if (entry.enumConstant) return { id, objectType: 'object', label: `${entry.enumConstant.enumName}.${entry.enumConstant.name}`, properties: fields() };
  if (!entry.builtin && !entry.base) return { id, objectType: 'object', label: cls, properties: fields() };
  // A program's Thread: its name and state, then the fields its own classes declare; one of the same name keeps it.
  if (entry.base === 'Thread') {
    const own = fields();
    const drawn = threadProperties(entry.native as ThreadInfo).map(([key, v]) => ({ key: own.some(p => p.key === key) ? `Thread.${key}` : key, value: javaToRuntime(v, heap) }));
    return { id, objectType: 'object', label: cls, properties: [...drawn, ...own] };
  }
  const kind = libraryClass(entry);
  // A program's class that extends a collection (#118): its contents, then the fields its own classes declare, as `.name`.
  const own = entry.base ? fields().filter(p => !p.key.startsWith('__')).map(p => ({ ...p, key: `.${p.key}` })) : [];
  // One drawn in part is labeled with its size.
  const name = entry.base ? cls : cardName(entry);
  const sized = (size: number, max: number) => (size > max ? `${name}, size ${size}` : name);
  const map = mapContents(entry, heap);
  if (map) {
    return { id, objectType: 'map', label: sized(map.keys.length, MAX_ENTRIES), properties: [...mapEntries(map.keys, map.values, heap), ...own] };
  }
  const elements = collectionElements(entry, heap);
  if (elements) {
    return {
      id, objectType: SET_LIKE.has(kind) || kind === 'KeySet' || kind === 'EntrySet' ? 'set' : 'list', label: sized(elements.length, MAX_ELEMENTS),
      properties: [...firstElements(elements, heap), ...own],
    };
  }
  const defined = definedClass(cls), draw = defined?.draw;
  const label = defined?.label?.(entry) ?? cardName(entry);
  // System.out is its name.
  if (defined?.label && !draw && label !== cls) return { id, objectType: 'value', label, properties: [] };
  if (defined?.value) return { id, objectType: 'value', label: `${cls} ${defined.text!(entry, { heap }, { kind: 'objectRef', heapId: id, className: cls })}`, properties: [] };
  if (draw) return { id, objectType: 'object', label, properties: draw(entry).map(([key, v]) => ({ key, value: javaToRuntime(v, heap) })) };
  if (cls === 'StringBuilder' || cls === 'StringBuffer') {
    return { id, objectType: 'object', label: cls, properties: [{ key: 'value', value: javaToRuntime(entry.fields.get('value') ?? javaNull(), heap) }] };
  }
  if (cls === 'StringTokenizer') {
    return { id, objectType: 'object', label: cls, properties: [{ key: 'remaining', value: javaToRuntime(javaString(tokenizerRemaining(entry)), heap) }] };
  }
  if (cls === 'Scanner') {
    // The input still to be read; a string shows its escapes, so the line break nextInt() leaves is visible as \n.
    return { id, objectType: 'object', label: cls, properties: [{ key: 'remaining', value: javaToRuntime(javaString(scannerRemaining(entry)), heap) }] };
  }
  return {
    id, objectType: 'object', label,
    properties: [
      ...throwableProperties(entry, heap),
      ...Array.from(entry.fields.entries()).filter(([k]) => !k.startsWith('__')).map(([k, v]) => ({ key: k, value: javaToRuntime(v, heap) })),
    ],
  };
}

/**
 * A Throwable's own state, drawn before its class's fields (#64): its
 * `message`, its `cause` and its suppressed exceptions when it has them.
 * A field of the program's class with one of those names keeps it, and
 * Throwable's is drawn as `Throwable.message`, as a hidden field is.
 */
function throwableProperties(entry: JavaObject, heap: Heap): HeapObject['properties'] {
  const t = entry.throwable;
  if (!t) return [];
  const key = (name: string) => (entry.fields.has(name) ? `Throwable.${name}` : name);
  const out = [{ key: key('message'), value: javaToRuntime(t.message, heap) }];
  if (t.cause.kind !== 'null') out.push({ key: key('cause'), value: javaToRuntime(t.cause, heap) });
  t.suppressed.forEach((s, i) => out.push({ key: `suppressed[${i}]`, value: javaToRuntime(s, heap) }));
  return out;
}

/**
 * The heap objects a step shows: those reachable from its frames' variables
 * and `this`, in the order they were created. An object nothing refers to any
 * more is left out, as it is garbage in Java. The walk follows the references
 * the drawing shows, so a collection's backing array isn't drawn.
 */
export function reachableHeap(callStack: StackFrame[], heap: Heap, draw: (id: string, entry: JavaHeapEntry) => HeapObject = (id, entry) => drawEntry(id, entry, heap)): HeapObject[] {
  const drawn = new Map<string, HeapObject>();
  const pending: HeapObject[] = [];
  const reach = (value: RuntimeValue | undefined) => {
    if (value?.type !== 'ref' || drawn.has(value.heapId)) return;
    const entry = heap.get(value.heapId);
    if (!entry) return;
    const obj = draw(value.heapId, entry);
    drawn.set(value.heapId, obj);
    pending.push(obj);
  };
  for (const frame of callStack) {
    for (const v of frame.variables) reach(v.value);
    reach(frame.thisArg);
  }
  while (pending.length > 0) {
    for (const p of pending.pop()!.properties) {
      reach(p?.value);
      reach(p?.keyValue);
    }
  }
  // The heap holds its objects in creation order (ids count up, and none is removed): walking it beats sorting once a step shows a good part of it.
  if (drawn.size * 8 < heap.size) return [...drawn.values()].sort((a, b) => Number(a.id) - Number(b.id));
  const objects: HeapObject[] = [];
  for (const id of heap.keys()) {
    const obj = drawn.get(id);
    if (obj) objects.push(obj);
  }
  return objects;
}

function drawEntry(id: string, entry: JavaHeapEntry, heap: Heap): HeapObject {
  return isJavaArray(entry) ? serializeArray(id, entry, heap) : serializeObject(id, entry, heap);
}

/**
 * The heap as the steps draw it, each object drawn again only when what it
 * shows has changed (#73): an array when one of its elements is another
 * value, an object of the program's class when one of its fields is, a
 * library collection when one of its elements (or a map's keys and values)
 * is. Java values are never changed in place, so a field that holds the same
 * value object shows the same thing. Other library objects (a Scanner, a
 * StringBuilder) and throwables are drawn at every step. Of a big array or
 * collection only what is drawn (and its size) is compared, so a write past
 * that costs nothing (#106: a sieve to 10,000). `remember` keeps the
 * version the snapshot sharer settled on, so an unchanged object is the very
 * object the step before showed, and sharing it costs nothing.
 */
export class HeapDrawing {
  private readonly heap: Heap;
  private readonly cache = new Map<string, { size: number; shows: JavaValue[]; drawn: HeapObject }>();
  /** The last step's heap: the evaluator's heap version and the frames' references it was drawn for, the ids of its objects, and where each is in it (#98). */
  private last?: { version: number; roots: string[]; ids: ReadonlySet<string>; objects: HeapObject[]; index?: Map<string, number> };
  /**
   * The objects reachable from each object a frame referred to (`of`), and
   * the unions of several (`unions`, keyed by their roots), found while the
   * heap version was `version`: no reference between objects has changed
   * since, so they are still what they were (#98).
   */
  private readonly closures = { version: -1, of: new Map<string, ReadonlySet<string>>(), unions: new Map<string, ReadonlySet<string>>() };
  /** The objects drawn for the step being recorded (a walk draws them, and then they are put in order). */
  private readonly drawnNow = new Map<string, HeapObject>();

  constructor(heap: Heap) {
    this.heap = heap;
  }

  /**
   * The heap objects a step shows, those reachable from its frames (see
   * reachableHeap), without walking the live heap at every step (#98: 3,000
   * objects and 5,000 steps took 2.5 s, walking them all at each). While no
   * reference between objects changes (the evaluator's `version`), what an
   * object reaches stays the same: a step whose frames refer to the same
   * objects shows the last step's, the ones `written` since (a number or a
   * string stored in a field or an element) drawn again; one whose frames
   * refer to others (a loop's variable moving along a list, a call's
   * parameters) reaches what those objects reach, found once (`closures`),
   * and a variable referring to an object another one reaches adds nothing.
   * A step then costs what its frames hold and what it changed.
   */
  reachable(callStack: StackFrame[], version: number, written: ReadonlySet<string>): HeapObject[] {
    const roots: string[] = [];
    for (const frame of callStack) {
      for (const v of frame.variables) if (v.value.type === 'ref') roots.push(v.value.heapId);
      if (frame.thisArg?.type === 'ref') roots.push(frame.thisArg.heapId);
    }
    const last = this.last;
    if (last && last.version === version && sameIds(last.roots, roots)) return this.rewritten(last, written);
    this.drawnNow.clear();
    const ids = this.reachableIds(roots, version);
    if (last && last.version === version && sameSet(last.ids, ids)) {
      last.roots = roots;
      return this.rewritten(last, written);
    }
    // In creation order: the heap holds its objects so (ids count up, and none is removed); walking it beats sorting once a step shows a good part of it.
    const order = ids.size * 8 < this.heap.size ? [...ids].sort((a, b) => (Number(a) || 0) - (Number(b) || 0)) : [...this.heap.keys()].filter(id => ids.has(id));
    const objects = order.map(id => this.drawnNow.get(id) ?? this.draw(id, this.heap.get(id)!));
    this.drawnNow.clear();
    this.last = { version, roots, ids, objects };
    return objects;
  }

  /** The last step's objects, those written since drawn again. */
  private rewritten(last: NonNullable<HeapDrawing['last']>, written: ReadonlySet<string>): HeapObject[] {
    if (written.size === 0) return last.objects;
    const index = (last.index ??= new Map(last.objects.map((o, i) => [o.id, i])));
    let objects = last.objects;
    for (const id of written) {
      const i = index.get(id);
      if (i === undefined) continue; // not shown: garbage
      const drawn = this.draw(id, this.heap.get(id)!);
      if (drawn === objects[i]) continue;
      if (objects === last.objects) objects = objects.slice();
      objects[i] = drawn;
    }
    return objects;
  }

  /**
   * The ids of the objects reachable from `roots` at heap version `version`:
   * the union of what each root reaches, a root another one reaches (the
   * list's element, the next node) adding nothing, so the roots whose
   * objects were found at this version are taken first.
   */
  private reachableIds(roots: readonly string[], version: number): ReadonlySet<string> {
    const c = this.closures;
    if (c.version !== version) {
      c.version = version;
      c.of.clear();
      c.unions.clear();
    }
    const unique = [...new Set(roots)].filter(id => this.heap.has(id));
    const known = unique.filter(id => c.of.has(id));
    const sets: ReadonlySet<string>[] = [];
    const used: string[] = [];
    for (const id of known.length === 0 ? unique : [...known, ...unique.filter(r => !c.of.has(r))]) {
      if (sets.some(s => s.has(id))) continue;
      let set = c.of.get(id);
      if (!set) c.of.set(id, (set = this.walk(id)));
      sets.push(set);
      used.push(id);
    }
    if (sets.length === 1) return sets[0];
    const key = used.join(' ');
    let union = c.unions.get(key);
    if (!union) {
      const all = new Set<string>();
      for (const s of sets) for (const id of s) all.add(id);
      c.unions.set(key, (union = all));
    }
    return union;
  }

  /** The ids of the objects reachable from one, following the references each is drawn with. */
  private walk(root: string): Set<string> {
    const ids = new Set([root]);
    const pending = [root];
    while (pending.length > 0) {
      const id = pending.pop()!;
      let drawn = this.drawnNow.get(id);
      if (!drawn) this.drawnNow.set(id, (drawn = this.draw(id, this.heap.get(id)!)));
      const reach = (v: RuntimeValue | undefined) => {
        if (v?.type !== 'ref' || ids.has(v.heapId) || !this.heap.has(v.heapId)) return;
        ids.add(v.heapId);
        pending.push(v.heapId);
      };
      for (const p of drawn.properties) {
        reach(p?.value);
        reach(p?.keyValue);
      }
    }
    return ids;
  }

  /** Keep the objects a step was recorded with, as the sharer gave them back. */
  remember(objects: HeapObject[]): void {
    for (const obj of objects) {
      const cached = this.cache.get(obj.id);
      if (cached) cached.drawn = obj;
    }
    if (this.last) this.last.objects = objects;
  }

  private draw(id: string, entry: JavaHeapEntry): HeapObject {
    const cached = this.cache.get(id);
    if (cached && this.unchanged(cached, entry)) return cached.drawn;
    const drawn = drawEntry(id, entry, this.heap);
    const now = this.shown(entry);
    if (now) this.cache.set(id, { size: now.lists[0].length, shows: now.lists.flatMap(list => list.slice(0, now.max)), drawn });
    return drawn;
  }

  /** Does the object show the values it showed (compared without copying them)? */
  private unchanged(cached: { size: number; shows: JavaValue[] }, entry: JavaHeapEntry): boolean {
    const { size, shows } = cached;
    if (!isJavaArray(entry) && !entry.builtin && !entry.base && !entry.throwable) {
      if (entry.fields.size !== size) return false;
      let i = 0;
      for (const value of entry.fields.values()) if (value !== shows[i++]) return false;
      return true;
    }
    const now = this.shown(entry);
    if (!now || now.lists[0].length !== size) return false;
    const n = Math.min(size, now.max);
    return now.lists.every((list, k) => {
      for (let i = 0; i < n; i++) if (list[i] !== shows[k * n + i]) return false;
      return true;
    });
  }

  /** The values an object's drawing depends on alone, the first `max` of each list (live lists: copied when kept), or undefined to draw it every time. */
  private shown(entry: JavaHeapEntry): { lists: readonly (readonly JavaValue[])[]; max: number } | undefined {
    if (isJavaArray(entry)) return { lists: [entry.elements], max: MAX_ELEMENTS };
    if (entry.throwable || entry.base) return undefined;
    if (!entry.builtin) return { lists: [Array.from(entry.fields.values())], max: Infinity };
    const map = mapContents(entry, this.heap);
    if (map) return { lists: [map.keys, map.values], max: MAX_ENTRIES };
    const elements = collectionElements(entry, this.heap);
    return elements && { lists: [elements], max: MAX_ELEMENTS };
  }
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const id of b) if (!a.has(id)) return false;
  return true;
}
