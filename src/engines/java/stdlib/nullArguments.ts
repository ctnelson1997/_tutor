/**
 * What the library's methods do with a null they can't take: a
 * NullPointerException, whose message is the JVM's own and so names the
 * JDK's variables, as an uncaught one shows it to the student,
 *
 *     Cannot invoke "java.util.Collection.toArray()" because "c" is null
 *
 * Only the program's own calls are looked up here (eval/evaluator.ts), by
 * the class of the object at run time. String's methods have their messages
 * in strings.ts.
 */

/** Which argument may not be null, and what is said of it: `Collection.size() c` a call on it, `[] a` its length read, `.value s` its field, `` nothing. */
type Rule = readonly [argument: number, text: string];

const RULES = new Map<string, Rule>();
/** The same for several classes and methods. `text` may have two parts, `a|b`: for an empty collection, and for others. */
function rule(classes: string, methods: string, text: string, argument = 0): void {
  for (const c of classes.split(' ')) for (const m of methods.split(' ')) RULES.set(`${c}.${m}`, [argument, text]);
}

rule('ArrayList LinkedList Vector PriorityQueue', 'new(Collection)', 'Collection.toArray() c');
rule('ArrayDeque HashSet LinkedHashSet TreeSet', 'new(Collection)', 'Collection.size() c');
rule('CopyOnWriteArrayList', 'new(Collection) addAll', 'Collection.getClass() c');
rule('LinkedBlockingQueue ConcurrentLinkedQueue', 'new(Collection)', 'Collection.iterator() c');
rule('HashMap LinkedHashMap ConcurrentHashMap', 'new(Map) putAll', 'Map.size() m');
rule('TreeMap', 'new(Map) putAll', 'Map.size() map');
rule('Hashtable', 'new(Map)', 'Map.size() t');
rule('Hashtable', 'putAll', 'Map.entrySet() t');
rule('TreeSet', 'new(SortedSet)', 'SortedSet.comparator() s');

rule('ArrayList LinkedList Vector Stack', 'addAll/1', 'Collection.toArray() c');
rule('ArrayList LinkedList Vector Stack', 'addAll/2', 'Collection.toArray() c', 1);
rule('ArrayDeque SubList', 'addAll/1', 'Collection.size() c');
rule('SubList', 'addAll/2', 'Collection.size() c', 1);
rule('HashSet LinkedHashSet ConcurrentLinkedQueue', 'addAll', 'Collection.iterator() c');
rule('TreeSet', 'addAll', 'Collection.size() c|Collection.iterator() c');
rule('ArrayList LinkedList Vector Stack ArrayDeque PriorityQueue HashSet LinkedHashSet TreeSet', 'containsAll', 'Collection.iterator() c');
rule('ArrayList LinkedList Vector Stack ArrayDeque PriorityQueue HashSet LinkedHashSet TreeSet', 'toArray(Object[])', '[] a');
rule('Hashtable', 'containsValue contains', '');
rule('ArrayList LinkedList Vector Stack HashMap LinkedHashMap TreeMap Hashtable ConcurrentHashMap CopyOnWriteArrayList', 'replaceAll', '');
rule('Stream IntStream LongStream DoubleStream', 'map filter flatMap peek mapToInt mapToLong mapToDouble mapToObj takeWhile dropWhile', '');

rule('Arrays', 'sort parallelSort fill binarySearch mismatch', '[] a');
rule('Arrays', 'copyOf(Object[]) copyOfRange(Object[])', 'Object.getClass() original');
rule('Arrays', 'copyOf copyOfRange', '[] original');
rule('Arrays', 'setAll parallelPrefix stream/1', '[] array');
rule('Arrays', 'asList(Object[])', '');
rule('List Set', 'of(Object[])', '[] elements');
rule('Stream IntStream LongStream DoubleStream', 'of(Object[]) of(int[]) of(long[]) of(double[])', '[] array');
rule('String', 'valueOf(char[]) copyValueOf new(char[])', '[] value');
rule('StringBuilder StringBuffer', 'append(char[])', '[] str');
rule('StringBuilder StringBuffer', 'insert(int,char[])', '[] str', 1);
rule('StringBuilder StringBuffer', 'new(CharSequence)', 'java.lang.CharSequence.length() seq');
rule('StringBuilder StringBuffer', 'indexOf', 'String.length() tgtStr');
rule('StringBuilder StringBuffer', 'lastIndexOf', '.value tgtStr');
rule('StringBuilder StringBuffer', 'replace', 'String.length() str', 2);
rule('PrintStream', 'print(char[]) println(char[])', '[] cbuf');

rule('Collections', 'swap', 'List.get(int) l');
rule('Collections', 'fill rotate reverse shuffle binarySearch', 'List.size() list');
rule('Collections', 'sort', 'List.sort(java.util.Comparator) list');
rule('Collections', 'min max', 'Collection.iterator() coll');
rule('Collections', 'frequency', 'Collection.iterator() c');
rule('Collections', 'disjoint', 'Collection.size() c1');
rule('Collections', 'addAll', 'Collection.add(Object) c');
rule('Collections', 'unmodifiableList', 'List.getClass() list');
rule('Collections', 'unmodifiableSet', 'Set.getClass() s');
rule('Collections', 'unmodifiableMap', 'Map.getClass() m');
rule('Collections', 'unmodifiableCollection', 'Collection.getClass() c');
rule('Collections', 'synchronizedList synchronizedSet synchronizedMap', '');
rule('List Set', 'copyOf', 'Collection.isEmpty() coll');
rule('Map', 'copyOf', 'Map.isEmpty() map');

/**
 * The NullPointerException a call throws for one of its arguments, as a
 * StdlibError's text; undefined if it takes them. `params` are the chosen
 * overload's parameter types, erased, by simple name; an `Object[]` stands
 * for any array of objects.
 */
export function nullArgument(cls: string, method: string, params: readonly string[], isNull: (i: number) => boolean, isEmpty: () => boolean): string | undefined {
  const found = [`${cls}.${method}(${params.join(',')})`, `${cls}.${method}(${params[0]})`, `${cls}.${method}/${params.length}`, `${cls}.${method}`].map(key => RULES.get(key)).find(r => r);
  if (!found || !isNull(found[0])) return undefined;
  const parts = found[1].split('|');
  const [what, name] = (parts.length > 1 && !isEmpty() ? parts[1] : parts[0]).split(' ');
  if (!what) return 'NullPointerException';
  const did = what === '[]' ? 'read the array length' : what[0] === '.' ? `read field "${what.slice(1)}"` : `invoke "${/^(?:Object|String|java)\./.test(what) ? '' : 'java.util.'}${what}"`;
  return `NullPointerException: Cannot ${did} because "${name}" is null`;
}
