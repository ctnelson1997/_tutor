/**
 * Which of its own methods each method of a library collection calls (#118).
 * A program's class that extends the collection may override them, and then
 * those calls run its code, as in Java: HashSet's addAll() calls add() for
 * each element, so a HashSet that counts in both counts twice, while
 * ArrayList's addAll() calls none. (Observed on JDK 21, by overriding every
 * method. A call of iterator() is followed in toString() only.)
 */

import { type JavaValue, isLibraryObject, javaBool, javaInt, javaNull, javaValueToBoolean, javaValueToNumber, mapContents } from '../types';
import { type StdlibContext, StdlibError } from './context';
import { elementsOf } from './util';

/** Calls a method of the object: the program's override, or the library's own. */
export type SelfCall = (method: string, ...args: JavaValue[]) => JavaValue;
type Run = (self: SelfCall, args: JavaValue[], ctx: StdlibContext) => JavaValue;

/** The same call by another name. */
const as = (method: string): Run => (self, args) => self(method, ...args);
/** The other call, then `true`. */
const trueAfter = (method: string): Run => (self, args) => { self(method, ...args); return javaBool(true); };
/** The other call, whose null means there is no such element. */
const orThrow = (method: string): Run => (self, args) => {
  const value = self(method, ...args);
  if (value.kind === 'null') throw new StdlibError('NoSuchElementException');
  return value;
};
/** The other call for each element of the argument: whether any changed the collection. */
const each = (method: string, all = false): Run => (self, args, ctx) => {
  const elements = elementsOf(args[0], ctx);
  if (!elements) throw new StdlibError('NullPointerException');
  let changed = false;
  for (const e of elements.slice()) changed = javaValueToBoolean(self(method, e)) || all || changed;
  return javaBool(changed);
};
const containsAll: Run = (self, args, ctx) => javaBool((elementsOf(args[0], ctx) ?? []).slice().every(e => javaValueToBoolean(self('contains', e))));
const isEmpty: Run = self => javaBool(javaValueToNumber(self('size')) === 0);
const byIndex: Run = (self, args) => javaBool(javaValueToNumber(self('indexOf', ...args)) >= 0);
/** AbstractSet.removeAll: the argument's elements each removed when the set has more, else (through its iterator) as the library does. */
const removeAll: Run = (self, args, ctx) => {
  const other = elementsOf(args[0], ctx);
  if (!other) throw new StdlibError('NullPointerException');
  if (javaValueToNumber(self('size')) <= other.length) return self('removeAll!', ...args);
  let changed = false;
  for (const e of other.slice()) changed = javaValueToBoolean(self('remove', e)) || changed;
  return javaBool(changed);
};
const emptyStack = () => new StdlibError('EmptyStackException');

const vector: Record<string, Run> = {
  'removeElement/1': (self, args) => {
    const i = self('indexOf', ...args);
    if (javaValueToNumber(i) < 0) return javaBool(false);
    self('removeElementAt', i);
    return javaBool(true);
  },
  'containsAll/1': containsAll,
  'clear/0': as('removeAllElements'),
  'add/2': (self, [i, e]) => self('insertElementAt', e, i),
};
const set: Record<string, Run> = { 'addAll/1': each('add'), 'containsAll/1': containsAll, 'removeAll/1': removeAll };

const SELF_CALLS: Record<string, Record<string, Run>> = {
  ArrayList: { 'contains/1': byIndex, 'containsAll/1': containsAll },
  LinkedList: {
    'addAll/1': (self, args) => self('addAll', self('size'), ...args),
    'contains/1': byIndex, 'containsAll/1': containsAll, 'isEmpty/0': isEmpty,
    'offer/1': as('add'), 'element/0': as('getFirst'), 'remove/0': as('removeFirst'), 'pop/0': as('removeFirst'), 'push/1': as('addFirst'),
    'offerFirst/1': trueAfter('addFirst'), 'offerLast/1': trueAfter('addLast'),
  },
  ArrayDeque: {
    'add/1': trueAfter('addLast'), 'addAll/1': each('addLast', true), 'remove/1': as('removeFirstOccurrence'), 'containsAll/1': containsAll,
    'offer/1': as('offerLast'), 'poll/0': as('pollFirst'), 'peek/0': as('peekFirst'), 'element/0': as('getFirst'), 'remove/0': as('removeFirst'), 'pop/0': as('removeFirst'),
    'offerFirst/1': trueAfter('addFirst'), 'offerLast/1': trueAfter('addLast'), 'push/1': as('addFirst'),
    'removeFirst/0': orThrow('pollFirst'), 'removeLast/0': orThrow('pollLast'),
  },
  PriorityQueue: {
    'add/1': as('offer'), 'addAll/1': each('add'), 'containsAll/1': containsAll, 'isEmpty/0': isEmpty, 'element/0': orThrow('peek'), 'remove/0': orThrow('poll'),
  },
  HashSet: set,
  LinkedHashSet: set,
  TreeSet: set,
  Vector: vector,
  Stack: {
    ...vector,
    'push/1': (self, args) => { self('addElement', ...args); return args[0]; },
    'pop/0': self => {
      const size = javaValueToNumber(self('size'));
      const top = self('peek');
      self('removeElementAt', javaInt(size - 1));
      return top;
    },
    'peek/0': self => {
      const size = javaValueToNumber(self('size'));
      if (size === 0) throw emptyStack();
      return self('elementAt', javaInt(size - 1));
    },
    'empty/0': isEmpty,
    'search/1': (self, args) => {
      const i = javaValueToNumber(self('lastIndexOf', ...args));
      return javaInt(i < 0 ? -1 : javaValueToNumber(self('size')) - i);
    },
  },
  TreeMap: {
    'isEmpty/0': isEmpty,
    'getOrDefault/2': (self, [key, other]) => {
      const value = self('get', key);
      return value.kind !== 'null' || javaValueToBoolean(self('containsKey', key)) ? value : other;
    },
    'putAll/1': (self, args, ctx) => {
      const other = args[0].kind === 'objectRef' ? ctx.heap.get(args[0].heapId) : undefined;
      const contents = isLibraryObject(other) ? mapContents(other, ctx.heap) : undefined;
      if (!contents) throw new StdlibError('NullPointerException');
      const { keys, values } = { keys: contents.keys.slice(), values: contents.values.slice() };
      keys.forEach((k, i) => self('put', k, values[i]));
      return javaNull();
    },
  },
};

/** How a method of a library class runs where the program's class overrides one it calls; undefined if it calls none. */
export function selfCalling(base: string, method: string, arity: number): Run | undefined {
  return SELF_CALLS[base]?.[`${method}/${arity}`];
}

/** The classes whose constructor from a collection (or map) adds its elements by this method of their own. */
export const FILLED_BY: Record<string, string> = {
  LinkedList: 'addAll', ArrayDeque: 'addAll', HashSet: 'addAll', LinkedHashSet: 'addAll', TreeSet: 'addAll', TreeMap: 'putAll',
};
