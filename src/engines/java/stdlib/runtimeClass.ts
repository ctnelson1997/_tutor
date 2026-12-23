/**
 * The class a library object is when the program runs (#118), where that
 * isn't the one it is drawn as: List.of's lists aren't ArrayLists, nor a
 * keySet() a HashSet. What getClass(), instanceof and a cast's
 * ClassCastException go by.
 */

import type { JavaHeapEntry, JavaObject, JavaValue } from '../types';
import { isLibrarySubtype } from './hierarchy';

export interface RuntimeClass {
  /** Class.getName(). */
  name: string;
  /** Its superclass and interfaces, as far as JavaTutor knows them. */
  supertypes: readonly string[];
}

const jdk = (name: string, ...supertypes: string[]): RuntimeClass => ({ name: `java.util.${name}`, supertypes });

const objectAt = (value: JavaValue | undefined, heap: Map<string, JavaHeapEntry>) => (value?.kind === 'objectRef' ? heap.get(value.heapId) as JavaObject | undefined : undefined);

const size = (obj: JavaObject, field: string, heap: Map<string, JavaHeapEntry>): number => {
  const array = obj.fields.get(field);
  return array?.kind === 'arrayRef' ? (heap.get(array.heapId) as { elements: unknown[] }).elements.length : 0;
};

function listClass(obj: JavaObject, heap: Map<string, JavaHeapEntry>): RuntimeClass | undefined {
  const { restriction, madeBy } = obj.state ?? {};
  const viewed = objectAt(obj.fields.get('__unmodifiable__'), heap);
  if (viewed) {
    return isLibrarySubtype(viewed.className, 'RandomAccess')
      ? jdk('Collections$UnmodifiableRandomAccessList', 'List', 'RandomAccess', 'Serializable')
      : jdk('Collections$UnmodifiableList', 'List', 'Serializable');
  }
  if (restriction === 'fixedSize') return jdk('Arrays$ArrayList', 'AbstractList', 'RandomAccess', 'Serializable');
  if (restriction !== 'immutable') return undefined;
  switch (madeBy) {
    case 'emptyList': return jdk('Collections$EmptyList', 'AbstractList', 'RandomAccess', 'Serializable');
    case 'singletonList': return jdk('Collections$SingletonList', 'AbstractList', 'RandomAccess', 'Serializable');
    case 'nCopies': return jdk('Collections$CopiesList', 'AbstractList', 'RandomAccess', 'Serializable');
  }
  const small = madeBy !== 'toList' && [1, 2].includes(size(obj, '__data__', heap));
  return jdk(`ImmutableCollections$${small ? 'List12' : 'ListN'}`, 'AbstractCollection', 'List', 'RandomAccess', 'Serializable');
}

function setClass(className: string, obj: JavaObject, heap: Map<string, JavaHeapEntry>): RuntimeClass | undefined {
  const { restriction, madeBy } = obj.state ?? {};
  if (obj.fields.has('__unmodifiable__')) {
    return className === 'TreeSet' && madeBy !== 'unmodifiableSet'
      ? jdk('Collections$UnmodifiableSortedSet', 'SortedSet', 'Serializable')
      : jdk('Collections$UnmodifiableSet', 'Set', 'Serializable');
  }
  if (className === 'EnumSet') return jdk('RegularEnumSet', 'EnumSet');
  if (restriction !== 'immutable') return undefined;
  if (madeBy === 'emptySet') return jdk('Collections$EmptySet', 'AbstractSet', 'Serializable');
  if (madeBy === 'singleton') return jdk('Collections$SingletonSet', 'AbstractSet', 'Serializable');
  const small = [1, 2].includes(size(obj, '__data__', heap));
  return jdk(`ImmutableCollections$${small ? 'Set12' : 'SetN'}`, 'AbstractCollection', 'Set', 'Serializable');
}

function mapClass(className: string, obj: JavaObject, heap: Map<string, JavaHeapEntry>): RuntimeClass | undefined {
  const { restriction, madeBy, view } = obj.state ?? {};
  if (obj.fields.has('__unmodifiable__')) {
    return className === 'TreeMap' && madeBy !== 'unmodifiableMap'
      ? jdk('Collections$UnmodifiableSortedMap', 'SortedMap', 'Serializable')
      : jdk('Collections$UnmodifiableMap', 'Map', 'Serializable');
  }
  if (view) return jdk(view.reversed ? 'TreeMap$DescendingSubMap' : 'TreeMap$AscendingSubMap', 'AbstractMap', 'NavigableMap', 'Serializable');
  if (restriction !== 'immutable') return undefined;
  if (madeBy === 'emptyMap') return jdk('Collections$EmptyMap', 'AbstractMap', 'Serializable');
  if (madeBy === 'singletonMap') return jdk('Collections$SingletonMap', 'AbstractMap', 'Serializable');
  return jdk(`ImmutableCollections$${size(obj, '__keys__', heap) === 1 ? 'Map1' : 'MapN'}`, 'AbstractMap', 'Serializable');
}

const LINKED_VIEWS: Record<string, string> = { KeySet: 'LinkedKeySet', Values: 'LinkedValues', EntrySet: 'LinkedEntrySet' };
const ENTRIES: Record<string, string> = { LinkedHashMap: 'Entry', TreeMap: 'Entry', Hashtable: 'Entry', HashMap: 'Node' };

/** Undefined for an object whose class is its own. */
export function runtimeClass(className: string, obj: JavaObject, heap: Map<string, JavaHeapEntry>): RuntimeClass | undefined {
  switch (className) {
    case 'ArrayList': case 'LinkedList': return listClass(obj, heap);
    case 'HashSet': case 'LinkedHashSet': case 'TreeSet': case 'EnumSet': return setClass(className, obj, heap);
    case 'HashMap': case 'LinkedHashMap': case 'TreeMap': return mapClass(className, obj, heap);
    case 'KeySet': case 'Values': case 'EntrySet': {
      const map = objectAt(obj.fields.get('__target__'), heap)?.className ?? 'HashMap';
      const name = map === 'LinkedHashMap' ? LINKED_VIEWS[className] : map === 'ConcurrentHashMap' ? `${className}View` : className;
      const sorted = map === 'TreeMap' && className === 'KeySet' ? ['NavigableSet'] : [];
      return jdk(`${map === 'ConcurrentHashMap' ? 'concurrent.' : ''}${map}$${name}`, className === 'Values' ? 'AbstractCollection' : 'AbstractSet', ...sorted);
    }
    case 'SubList': {
      const list = objectAt(obj.fields.get('__target__'), heap);
      return list?.className === 'ArrayList' && !list.state?.restriction ? jdk('ArrayList$SubList', 'SubList') : jdk('AbstractList$SubList', 'AbstractList');
    }
    case 'MapEntry': {
      const map = objectAt(obj.fields.get('__map__'), heap)?.className;
      if (map) return jdk(`${map in ENTRIES ? map : 'HashMap'}$${ENTRIES[map] ?? 'Node'}`, 'Entry');
      if (obj.state?.madeBy === 'entry') return jdk('KeyValueHolder', 'Entry');
      return jdk(`AbstractMap$Simple${obj.state?.restriction === 'immutable' ? 'Immutable' : ''}Entry`, 'Entry');
    }
  }
  return undefined;
}

/** Is a library object an instance of `target`? */
export function isLibraryInstance(className: string, obj: JavaObject, target: string, heap: Map<string, JavaHeapEntry>): boolean {
  if (target === 'Object') return true;
  const own = runtimeClass(className, obj, heap);
  return own ? own.supertypes.some(t => isLibrarySubtype(t, target)) : isLibrarySubtype(className, target);
}
