/**
 * Collections as java.util has them (#21): HashMap's table and iteration
 * order, how collections, views and iterators are drawn, iterators that fail
 * fast, and Object's equals/hashCode/toString. Program outputs were checked
 * against JDK 21; the corpus case extra/collections-behavior covers the rest
 * of the behavior against its JDK golden.
 */
import { describe, it, expect } from 'vitest';
import { parseJava } from '../parser';
import { JavaInterpreter } from '../interpreter';
import { hashCodeOf, newTable, hashInsert, growForCompute, presize, tableSizeFor } from '../stdlib/hashing';
import { newBuiltin, callInstanceMethod } from '../stdlib/collections';
import type { StdlibContext } from '../stdlib/context';
import { type JavaValue, type JavaHeapEntry, javaInt, javaLong, javaDouble, javaChar, javaBool, javaString, javaNull, javaValueToString } from '../types';
import type { ExecutionSnapshot, HeapObject, PrimitiveValue, RuntimeValue } from '../../../types/snapshot';
import { primitiveText } from '../../../utils/valueDisplay';

function run(source: string) {
  const result = new JavaInterpreter().execute(parseJava(source));
  return { ...result, last: result.snapshots.at(-1)!, stdout: result.snapshots.at(-1)?.stdout ?? [] };
}

function runClean(source: string) {
  const result = run(source);
  expect(result.error, 'interpreter error').toBeUndefined();
  return result;
}

const program = (body: string, members = '') => `import java.util.*;
public class Main {
${members}
  public static void main(String[] args) {
    ${body}
  }
}`;

function variable(snapshot: ExecutionSnapshot, name: string): RuntimeValue | undefined {
  for (const frame of snapshot.callStack) {
    const found = frame.variables.find(v => v.name === name);
    if (found) return found.value;
  }
  return undefined;
}

const target = (snapshot: ExecutionSnapshot, value: RuntimeValue | undefined): HeapObject | undefined =>
  value?.type === 'ref' ? snapshot.heap.find(h => h.id === value.heapId) : undefined;

/** The object a variable refers to, drawn as `label objectType [entries]`, with primitives and strings as their values. */
function drawn(snapshot: ExecutionSnapshot, name: string): string {
  const obj = target(snapshot, variable(snapshot, name))!;
  const show = (v: RuntimeValue) => (v.type === 'ref' ? `#${v.heapId}` : String(v.value));
  const entries = obj.properties.map(p => (obj.objectType === 'map' ? `${p.key}=${show(p.value)}` : show(p.value)));
  return `${obj.label} ${obj.objectType} [${entries.join(', ')}]`;
}

function makeCtx(): StdlibContext {
  const heap = new Map<string, JavaHeapEntry>();
  let next = 1;
  return {
    heap,
    allocArray: (elementType, elements) => { const id = String(next++); heap.set(id, { elementType, elements }); return id; },
    allocObject: (className, fields) => { const id = String(next++); heap.set(id, { className, fields, builtin: true }); return id; },
    random: () => 0.5,
    stdin: '',
    writeStdout: () => {},
    invokeUserMethod: () => undefined,
  };
}

describe('hashCode', () => {
  it("is Java's for strings, boxes, collections and entries", () => {
    const ctx = makeCtx();
    expect(hashCodeOf(javaString('hello'), ctx)).toBe(99162322);
    expect(hashCodeOf(javaInt(-5), ctx)).toBe(-5);
    expect(hashCodeOf(javaChar(97), ctx)).toBe(97);
    expect(hashCodeOf(javaLong(5000000000n), ctx)).toBe(705032705); // (int)(v ^ (v >>> 32))
    expect(hashCodeOf(javaBool(true), ctx)).toBe(1231);
    expect(hashCodeOf(javaDouble(1.5), ctx)).toBe(1073217536);
    expect(hashCodeOf(javaNull(), ctx)).toBe(0);
    const list = newBuiltin('ArrayList', [], ctx)!;
    callInstanceMethod(list, 'add', [javaInt(1)], ctx);
    callInstanceMethod(list, 'add', [javaInt(2)], ctx);
    expect(hashCodeOf(list, ctx)).toBe(994); // 31 * (31 * 1 + 1) + 2
    const set = newBuiltin('HashSet', [list], ctx)!;
    expect(hashCodeOf(set, ctx)).toBe(3); // the sum
    const map = newBuiltin('HashMap', [], ctx)!;
    callInstanceMethod(map, 'put', [javaString('k'), javaString('v')], ctx);
    expect(hashCodeOf(map, ctx)).toBe(107 ^ 118);
  });

  it("uses a user class's hashCode(), else the identity hash", () => {
    const ctx = makeCtx();
    ctx.heap.set('u1', { className: 'Point', fields: new Map() });
    ctx.heap.set('u2', { className: 'Plain', fields: new Map() });
    ctx.invokeUserMethod = (ref, name) => (ref.kind === 'objectRef' && ref.className === 'Point' && name === 'hashCode' ? javaInt(42) : undefined);
    expect(hashCodeOf({ kind: 'objectRef', heapId: 'u1', className: 'Point' }, ctx)).toBe(42);
    const identity = hashCodeOf({ kind: 'objectRef', heapId: 'u2', className: 'Plain' }, ctx);
    expect(identity).toBeGreaterThan(0);
  });
});

describe("HashMap's table", () => {
  /** Insert keys whose hashes are the given numbers (into `keys`), and return them in iteration order. */
  function order(hashes: number[], bucketOrder = true, table = newTable(), keys: JavaValue[] = []): number[] {
    for (const h of hashes) hashInsert(table, [keys], [javaInt(h)], h, bucketOrder);
    return keys.map(k => (k as { value: number }).value);
  }

  it('iterates bucket by bucket, in insertion order within a bucket', () => {
    expect(order([17, 1, 33, 2])).toEqual([17, 1, 33, 2]); // 17, 1 and 33 share bucket 1 of 16
    expect(order([5, 3, 4])).toEqual([3, 4, 5]);
  });

  it('doubles past 0.75 of its capacity, keeping each new bucket in insertion order', () => {
    const table = newTable();
    const keys = order([32, 0, 16, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], true, table);
    expect(table.capacity).toBe(32);
    expect(keys).toEqual([32, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 16]);
  });

  it('doubles instead of making a tree when a bucket reaches 9 keys in a table smaller than 64', () => {
    const table = newTable(), keys: JavaValue[] = [];
    order([0, 16, 32, 48, 64, 80, 96, 112], true, table, keys);
    expect(table.capacity).toBe(16);
    order([128], true, table, keys);
    expect(table.capacity).toBe(32);
  });

  it("keeps a LinkedHashMap's insertion order", () => {
    expect(order([5, 3, 4], false)).toEqual([5, 3, 4]);
  });

  it('puts a key as compute, computeIfAbsent and merge do (#68): at the head of its bucket, growing the table first', () => {
    const computed = (hashes: number[], table = newTable(), keys: JavaValue[] = []) => {
      for (const h of hashes) {
        growForCompute(table, [keys], true);
        hashInsert(table, [keys], [javaInt(h)], h, true, true);
      }
      return keys.map(k => (k as { value: number }).value);
    };
    // "Aa" and "BB" share a hash: merge puts BB before Aa, put after it.
    expect(computed([17, 1, 33])).toEqual([33, 1, 17]);
    expect(order([17, 1, 33])).toEqual([17, 1, 33]);
    // The 13th key fits a table of 16 (it grows only when the next one comes); putVal grows right after it.
    const table = newTable(), keys: JavaValue[] = [];
    computed([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], table, keys);
    expect(table.capacity).toBe(16);
    // The next call grows it even if its key is already there (#134).
    growForCompute(table, [keys], true);
    expect(table.capacity).toBe(32);
    growForCompute(table, [keys], true);
    expect(table.capacity).toBe(32);
    // A bucket of 8 keys in a small table grows it (putVal waits for 9).
    const bin = newTable(), binKeys: JavaValue[] = [];
    computed([0, 16, 32, 48, 64, 80, 96], bin, binKeys);
    expect(bin.capacity).toBe(16);
    computed([112], bin, binKeys);
    expect(bin.capacity).toBe(32);
  });

  it("merges a word count, shuffles from a seeded Random and replaces values in place as JDK 21 does (#68)", () => {
    const result = new JavaInterpreter().execute(parseJava(`import java.util.*;
public class Main {
  public static void main(String[] args) {
    Map<String, Integer> counts = new HashMap<>();
    for (String w : "Aa BB Aa".split(" ")) counts.merge(w, 1, Integer::sum);
    List<Integer> list = new ArrayList<>(List.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10));
    Random rnd = new Random(42);
    Collections.shuffle(list, rnd);
    Map<String, Integer> lru = new LinkedHashMap<>(16, 0.75f, true);
    lru.put("a", 1); lru.put("b", 2); lru.put("c", 3);
    lru.get("a");
    lru.replaceAll((k, v) -> v * 10);
    System.out.println(counts + " " + list + " " + rnd.nextInt(100) + " " + lru);
  }
}`));
    expect(result.error).toBeUndefined();
    expect(result.snapshots.at(-1)!.stdout).toEqual(['{BB=1, Aa=2} [5, 7, 3, 2, 8, 10, 9, 6, 4, 1] 93 {b=20, c=30, a=10}']);
  });

  it('sizes a table for the entries of a copy, as HashMap.putMapEntries does', () => {
    expect(tableSizeFor(0)).toBe(1);
    expect(tableSizeFor(17)).toBe(32);
    const fresh = newTable();
    presize(fresh, [], 12, true);
    expect(fresh.initialCapacity).toBe(16); // ceil(12 / 0.75)
    presize(fresh, [], 13, true);
    expect(fresh.initialCapacity).toBe(32);
    const used = newTable(), keys: JavaValue[] = [];
    order([1], true, used, keys);
    presize(used, [keys], 25, true);
    expect(used.capacity).toBe(64);
  });
});

describe('drawing collections', () => {
  it("draws a HashMap and a HashSet in Java's iteration order", () => {
    const { last } = runClean(program(`Map<String, Integer> m = new HashMap<>();
    m.put("banana", 3); m.put("apple", 1); m.put("cherry", 7); m.put("date", 2);
    Set<Integer> s = new HashSet<>(List.of(42, 7, 19, 3, 100));`));
    expect(drawn(last, 'm')).toBe('HashMap map ["banana"=3, "date"=2, "apple"=1, "cherry"=7]');
    expect(drawn(last, 's')).toBe('HashSet set [19, 3, 100, 7, 42]');
  });

  it('draws a PriorityQueue as its heap array', () => {
    const { last } = runClean(program(`PriorityQueue<Integer> pq = new PriorityQueue<>();
    pq.add(5); pq.add(1); pq.add(4); pq.add(2); pq.add(3);`));
    expect(drawn(last, 'pq')).toBe('PriorityQueue list [1, 2, 4, 5, 3]');
  });

  it("draws keySet(), values() and subList() views with what they show now, and an unmodifiable view with its list's contents", () => {
    const { last } = runClean(program(`Map<String, Integer> m = new TreeMap<>();
    Set<String> keys = m.keySet();
    Collection<Integer> vals = m.values();
    m.put("b", 2); m.put("a", 1);
    List<Integer> xs = new ArrayList<>(List.of(1, 2, 3, 4));
    List<Integer> mid = xs.subList(1, 3);
    List<Integer> ro = Collections.unmodifiableList(xs);
    xs.set(1, 20);`));
    expect(drawn(last, 'keys')).toBe('KeySet set [a, b]');
    expect(drawn(last, 'vals')).toBe('Values list [1, 2]');
    expect(drawn(last, 'mid')).toBe('SubList list [20, 3]');
    expect(drawn(last, 'ro')).toBe('unmodifiable view list [1, 20, 3, 4]');
  });

  it('draws the entries of entrySet() with the values setValue() gave them', () => {
    const { last } = runClean(program(`Map<String, Integer> m = new HashMap<>(Map.of("x", 1));
    Set<Map.Entry<String, Integer>> entries = m.entrySet();
    for (Map.Entry<String, Integer> e : entries) e.setValue(5);`));
    const set = target(last, variable(last, 'entries'))!;
    expect(set.objectType).toBe('set');
    const entry = target(last, set.properties[0].value)!;
    expect(entry.label).toBe('Map.Entry');
    expect(entry.properties.map(p => `${p.key}=${(p.value as { value: unknown }).value}`)).toEqual(['key=x', 'value=5']);
    expect(last.stdout).toEqual([]);
  });

  it("draws an Iterator's collection and cursor, which goes back after remove()", () => {
    const { snapshots } = runClean(program(`List<Integer> xs = new ArrayList<>(List.of(1, 2, 3));
    Iterator<Integer> it = xs.iterator();
    it.next();
    it.next();
    it.remove();
    int done = 1;`));
    const cursorAt = (line: number) => {
      const step = snapshots.find(s => s.line === line)!; // a line's step shows the state before it runs
      const iterator = target(step, variable(step, 'it'))!;
      return iterator.properties.map(p => (p.key === 'cursor' ? `cursor=${(p.value as { value: number }).value}` : p.key));
    };
    expect(cursorAt(9)).toEqual(['collection', 'cursor=2']); // after the second next()
    expect(cursorAt(10)).toEqual(['collection', 'cursor=1']); // after remove()
  });
});

describe('a class that extends a collection (#118)', () => {
  it('is drawn with its contents, then the fields its own classes declare', () => {
    const { last } = runClean(program(`Cache<String, Integer> c = new Cache<>(2);
    c.put("a", 1); c.put("b", 2); c.get("a"); c.put("c", 3);
    Team t = new Team(); t.add("Mia");
    List<Integer> anonymous = new ArrayList<>() {{ add(4); }};
    Tags tags = new Tags(); tags.add(9); tags.add(3);
    System.out.println(c);`, `  static class Cache<K, V> extends LinkedHashMap<K, V> {
    final int max;
    Cache(int max) { super(16, 0.75f, true); this.max = max; }
    @Override protected boolean removeEldestEntry(Map.Entry<K, V> e) { return size() > max; }
  }
  static class Team extends ArrayList<String> { String title = "T"; Team other; }
  static class Tags extends TreeSet<Integer> { int k = 1; }`));
    expect(last.stdout).toEqual(['{a=1, c=3}']);
    expect(drawn(last, 'c')).toBe('Cache map ["a"=1, "c"=3, .max=2]');
    expect(drawn(last, 't')).toBe('Team list [Mia, T, null]');
    expect(target(last, variable(last, 't'))!.properties.map(p => p.key)).toEqual(['0', '.title', '.other']);
    expect(drawn(last, 'anonymous')).toBe('Main$1 list [4]');
    expect(drawn(last, 'tags')).toBe('Tags set [3, 9, 1]');
  });

  it("shows the frame of removeEldestEntry with the map's eldest entry, and of an override the library calls", () => {
    const { snapshots } = runClean(program(`Loud s = new Loud(); s.addAll(List.of("x"));
    new LinkedHashMap<String, Integer>() { protected boolean removeEldestEntry(Map.Entry<String, Integer> eldest) { return false; } }.put("k", 1);`, `  static class Loud extends HashSet<String> {
    @Override public boolean add(String s) {
      return super.add(s);
    }
  }`));
    const frames = new Set(snapshots.map(s => s.callStack.map(f => f.name).join(' > ')));
    expect([...frames]).toEqual(['main', 'main > add', 'main > removeEldestEntry']);
    const step = snapshots.find(s => s.callStack.at(-1)!.name === 'removeEldestEntry')!;
    const eldest = target(step, step.callStack.at(-1)!.variables[0].value)!;
    expect(eldest.properties.map(p => p.key)).toEqual(['key', 'value']);
  });
});

describe("a map's keys (#113)", () => {
  const pointMap = program(`Map<Point, String> names = new HashMap<>();
    names.put(new Point(3, 4), "home");`, '  static class Point { int x, y; Point(int x, int y) { this.x = x; this.y = y; } }');

  it('draws an object key as an arrow to its object, on the heap though only the map refers to it', () => {
    const { last } = runClean(pointMap);
    const key = target(last, variable(last, 'names'))!.properties[0].keyValue;
    expect(key).toMatchObject({ type: 'ref' });
    expect(target(last, key)!.properties.map(p => p.key)).toEqual(['x', 'y']);
  });

  it('tells apart keys that print alike, and shows them so', () => {
    const { last } = runClean(program(`Map<Object, Integer> m = new LinkedHashMap<>();
    m.put("1", 1); m.put(1, 2); m.put('1', 3); m.put(1L, 4); m.put(1.0, 5); m.put(null, 6); m.put("null", 7); m.put("", 8); m.put("a b\\n", 9); m.put(1.0f, 10); m.put((short) 1, 11);`));
    const { properties } = target(last, variable(last, 'm'))!;
    const shown = properties.map(p => primitiveText(p.keyValue as PrimitiveValue));
    expect(shown).toEqual(['"1"', '1', "'1'", '1L', '1.0', 'null', '"null"', '""', String.raw`"a b\n"`, '1.0f', '(short) 1']);
    expect(properties.map(p => p.key)).toEqual(shown);
  });

  it('shows a number as every other value is, in a map with keys of one number type', () => {
    const { last } = runClean(program('Map<Long, String> m = new TreeMap<>(); m.put(5L, "five");'));
    expect(target(last, variable(last, 'm'))!.properties[0]).toMatchObject({ key: '5L', keyValue: { type: 'bigint', value: '5' } });
  });

  it('shows a key changed after it was put, and draws the map again only when it changes', () => {
    const { snapshots, last } = runClean(program(`Map<Point, String> names = new HashMap<>();
    Point p = new Point(3, 4);
    names.put(p, "home");
    p.x = 9;
    names.size();`, '  static class Point { int x, y; Point(int x, int y) { this.x = x; this.y = y; } }'));
    const map = (s: typeof last) => target(s, variable(s, 'names'))!;
    expect(target(last, map(last).properties[0].keyValue)!.properties[0].value).toEqual({ type: 'number', value: 9 });
    expect(map(snapshots.at(-2)!)).toBe(map(last));
  });
});

describe('iterators that fail fast', () => {
  it('stop a for-each loop whose list changed with ConcurrentModificationException, at the loop', () => {
    const result = run(program(`List<String> xs = new ArrayList<>(List.of("a", "b", "c"));
    for (String x : xs) {
      if (x.equals("a")) xs.remove(x);
    }`));
    expect(result.error).toBe('Exception in thread "main" java.util.ConcurrentModificationException');
    expect(result.failure?.line).toBe(6);
  });

  it("walk a PriorityQueue the JDK's way when remove() moves an element behind the cursor, and descending iterators remove too", () => {
    const { stdout } = runClean(program(`PriorityQueue<Integer> pq = new PriorityQueue<>(List.of(1, 5, 2, 6, 7, 3, 4));
    Iterator<Integer> it = pq.iterator();
    StringBuilder seen = new StringBuilder();
    while (it.hasNext()) {
      int n = it.next();
      seen.append(n).append(' ');
      if (n == 6 || n == 4) it.remove();
    }
    System.out.println(seen + "| " + pq);
    LinkedList<String> ll = new LinkedList<>(List.of("a", "b", "c", "d"));
    Iterator<String> di = ll.descendingIterator();
    while (di.hasNext()) if (di.next().equals("c")) di.remove();
    System.out.println(ll);
    ArrayDeque<Integer> dq = new ArrayDeque<>(List.of(1, 2, 3, 4, 5));
    Iterator<Integer> qi = dq.descendingIterator();
    StringBuilder back = new StringBuilder();
    while (qi.hasNext()) { int v = qi.next(); back.append(v); if (v % 2 == 0) qi.remove(); }
    System.out.println(back + " " + dq);`));
    expect(stdout).toEqual(['1 5 2 6 7 3 4 | [1, 3, 2, 5, 7]', '[a, b, d]', '54321 [1, 3, 5]']);
  });
});

describe('views', () => {
  it('are Sets, Collections and Lists as in Java', () => {
    const { stdout } = runClean(program(`Map<String, Integer> m = new HashMap<>(Map.of("a", 1));
    Object keys = m.keySet(), vals = m.values(), entries = m.entrySet(), sub = new ArrayList<>(List.of(1, 2)).subList(0, 1);
    System.out.println((keys instanceof Set) + " " + (vals instanceof Collection) + " " + (vals instanceof Set) + " " + (entries instanceof Set) + " " + (sub instanceof List));
    Set<String> ks = (Set<String>) keys;
    System.out.println(ks.contains("a"));`));
    expect(stdout).toEqual(['true true false true true', 'true']);
  });
});

describe('views of a TreeSet and a TreeMap (#117)', () => {
  it('show what the tree has now, and are drawn so', () => {
    const { snapshots } = runClean(program(`TreeSet<Integer> t = new TreeSet<>(List.of(5, 1, 9));
    SortedSet<Integer> h = t.headSet(6);
    NavigableSet<Integer> d = t.descendingSet();
    t.add(3);
    h.remove(5);
    int done = 0;`));
    const drawn = (name: string) => snapshots.map(s => {
      const v = s.callStack[0].variables.find(x => x.name === name)?.value;
      return v?.type === 'ref' ? s.heap.find(o => o.id === v.heapId)!.properties.map(p => (p.value as { value: unknown }).value).join() : '';
    }).filter((text, i, all) => text && text !== all[i - 1]);
    expect(drawn('h')).toEqual(['1,5', '1,3,5', '1,3']);
    expect(drawn('d')).toEqual(['9,5,1', '9,5,3,1', '9,3,1']);
  });

  it("don't ask the program's comparator while a step is drawn", () => {
    const { stdout } = runClean(program(`TreeSet<String> t = new TreeSet<>((a, b) -> { System.out.print("."); return a.compareTo(b); });
    t.addAll(List.of("a", "c"));
    SortedSet<String> h = t.headSet("d");
    System.out.println();
    t.add("b");
    System.out.println();
    int steps = 0;
    steps++;
    System.out.println(steps);
    System.out.println(h.size());`));
    expect(stdout.slice(1)).toEqual(['..', '1', expect.stringMatching(/^\.+3$/)]);
  });

  it('refuse a key outside their bounds', () => {
    const { stdout } = runClean(program(`TreeMap<Integer, String> tm = new TreeMap<>(Map.of(1, "a", 2, "b"));
    SortedMap<Integer, String> head = tm.headMap(2);
    head.put(0, "z");
    System.out.println(tm);
    try { head.put(2, "y"); } catch (IllegalArgumentException e) { System.out.println(e.getMessage()); }`));
    expect(stdout).toEqual(['{0=z, 1=a, 2=b}', 'key out of range']);
  });
});

describe('the collections of #118', () => {
  const DAYS = '  enum Day { MON, TUE, WED }';

  it('draw an EnumMap and an EnumSet with what they hold, in the order of the constants', () => {
    const { last } = runClean(program(`EnumMap<Day, Integer> hours = new EnumMap<>(Day.class);
    hours.put(Day.WED, 3);
    hours.put(Day.MON, 1);
    EnumSet<Day> rest = EnumSet.complementOf(EnumSet.of(Day.TUE));
    Day first = Day.MON, third = Day.WED;`, DAYS));
    const hours = target(last, variable(last, 'hours'))!, rest = target(last, variable(last, 'rest'))!;
    expect([hours.label, hours.objectType, rest.label, rest.objectType]).toEqual(['EnumMap', 'map', 'EnumSet', 'set']);
    expect(hours.properties.map(p => [p.keyValue, p.value])).toEqual([
      [variable(last, 'first'), expect.objectContaining({ value: 1 })],
      [variable(last, 'third'), expect.objectContaining({ value: 3 })],
    ]);
    expect(rest.properties.map(p => p.value)).toEqual([variable(last, 'first'), variable(last, 'third')]);
  });

  it('keep an EnumMap iterator going whatever changes, and an EnumSet one on what the set had', () => {
    const { stdout } = runClean(program(`EnumMap<Day, Integer> m = new EnumMap<>(Map.of(Day.MON, 1));
    for (Day d : m.keySet()) { System.out.print(d + " "); if (d == Day.MON) m.put(Day.WED, 3); m.remove(d); }
    System.out.println(m);
    EnumSet<Day> s = EnumSet.of(Day.MON);
    for (Day d : s) { System.out.print(d + " "); s.add(Day.WED); }
    System.out.println(s);`, DAYS));
    expect(stdout).toEqual(['MON WED {}', 'MON [MON, WED]']);
  });

  it('draw a ListIterator with its list and its place, going both ways', () => {
    const { snapshots, last } = runClean(program(`List<String> l = new ArrayList<>(List.of("a", "b"));
    ListIterator<String> it = l.listIterator(2);
    it.previous();
    it.add("x");`));
    const cursors = snapshots.map(s => target(s, variable(s, 'it'))).filter(o => o !== undefined).map(o => o.properties.find(p => p.key === 'cursor')!.value);
    expect(cursors.map(c => (c as PrimitiveValue).value)).toEqual([2, 1, 2]);
    expect(target(last, variable(last, 'it'))!.properties[0]).toEqual({ key: 'collection', value: variable(last, 'l') });
    expect(drawn(last, 'l')).toBe('ArrayList list [a, x, b]');
  });

  it('draw a Hashtable in the order it goes through its buckets, from the last', () => {
    const { last } = runClean(program('Hashtable<Integer, String> h = new Hashtable<>();\n    for (int i = 1; i <= 3; i++) h.put(i, "v" + i);\n    h.put(12, "w");'));
    expect(drawn(last, 'h')).toBe('Hashtable map [3=v3, 2=v2, 12=w, 1=v1]');
  });

  it('draw a StringJoiner with its text and summary statistics with their numbers', () => {
    const { last } = runClean(program(`StringJoiner j = new StringJoiner("-", "<", ">");
    j.add("a").add("b");
    IntSummaryStatistics s = new IntSummaryStatistics();
    s.accept(4);
    s.accept(8);`));
    expect(drawn(last, 'j')).toBe('StringJoiner object [<a-b>, -, <, >]');
    expect(drawn(last, 's')).toBe('IntSummaryStatistics object [2, 12, 4, 8, 6]');
  });
});

describe("a library collection's class (#118)", () => {
  it.each([
    ['List.of(1, 2)', 'java.util.ImmutableCollections$List12', false],
    ['Stream.of(1).toList()', 'java.util.ImmutableCollections$ListN', false],
    ['Arrays.asList(1)', 'java.util.Arrays$ArrayList', false],
    ['Collections.emptyList()', 'java.util.Collections$EmptyList', false],
    ['Collections.unmodifiableList(new ArrayList<>())', 'java.util.Collections$UnmodifiableRandomAccessList', false],
    ['new ArrayList<>(List.of(1, 2)).subList(0, 1)', 'java.util.ArrayList$SubList', false],
    ['new LinkedHashMap<>().keySet()', 'java.util.LinkedHashMap$LinkedKeySet', false],
    ['new TreeMap<>().entrySet()', 'java.util.TreeMap$EntrySet', false],
    ['Map.of(1, 2, 3, 4)', 'java.util.ImmutableCollections$MapN', false],
    ['new ArrayList<>()', 'java.util.ArrayList', true],
  ])('of %s is %s', (expression, name, isArrayList) => {
    const { stdout } = runClean(`import java.util.stream.*;\n${program(`Object o = ${expression};\n    System.out.println(o.getClass().getName() + " " + (o instanceof ArrayList));`)}`);
    expect(stdout).toEqual([`${name} ${isArrayList}`]);
  });
});

describe("Object's methods", () => {
  it('give a class without its own equals, hashCode and toString the identity versions', () => {
    const { stdout } = runClean(program(`P a = new P(), b = new P();
    System.out.println(a.equals(b) + " " + a.equals(a));
    System.out.println(a.hashCode() == a.hashCode());
    System.out.println(a.toString().equals("Main$P@" + Integer.toHexString(a.hashCode())));
    Set<P> set = new HashSet<>();
    set.add(a); set.add(b); set.add(a);
    System.out.println(set.size());`, '  static class P {}'));
    expect(stdout).toEqual(['false true', 'true', 'true', '2']);
  });
});

describe('the library outside a program', () => {
  it('prints a HashMap made from a LinkedHashMap in hash order', () => {
    const ctx = makeCtx();
    const source = newBuiltin('LinkedHashMap', [], ctx)!;
    for (const k of ['banana', 'apple', 'cherry', 'date']) callInstanceMethod(source, 'put', [javaString(k), javaInt(k.length)], ctx);
    expect(javaValueToString(newBuiltin('HashMap', [source], ctx)!, ctx.heap)).toBe('{banana=6, date=4, apple=5, cherry=6}');
  });
});
