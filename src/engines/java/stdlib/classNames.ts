/**
 * The library's collection classes by what they are. A module that imports
 * nothing, as the stdlib's modules, which import each other, use these names
 * while they load.
 */

/** Class names that store their contents in a `__data__` backing array. */
export const LIST_LIKE = new Set([
  'ArrayList', 'LinkedList', 'Vector', 'Stack', 'ArrayDeque', 'PriorityQueue',
  'CopyOnWriteArrayList', 'ArrayBlockingQueue', 'LinkedBlockingQueue', 'ConcurrentLinkedQueue',
]);
export const SET_LIKE = new Set(['HashSet', 'LinkedHashSet', 'TreeSet', 'EnumSet']);
export const MAP_LIKE = new Set(['HashMap', 'LinkedHashMap', 'TreeMap', 'EnumMap', 'Hashtable', 'ConcurrentHashMap']);
/**
 * Views of another collection (#21): a map's keySet(), values() and
 * entrySet(), and a list's subList(). The collection they show is their
 * `__target__` field.
 */
export const VIEW_CLASSES = new Set(['KeySet', 'Values', 'EntrySet', 'SubList']);
