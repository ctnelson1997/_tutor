/**
 * Random programs that try the Java language rather than its library
 * (java-fuzz.ts), compared with JDK 21: what javac says of them, and what
 * they print. The kinds:
 *
 *   classes      hierarchies: initialization order, overloads, overrides, hidden fields, `super`, defaults, inner classes
 *   expressions  operators, conversions, conditionals, assignments and calls between values of every type
 *   generics     wildcards, bounded and generic methods, inference, raw types, lambdas and method references
 *
 *   npx tsx scripts/java-language-fuzz.ts                      # seed 1, every kind, under a minute
 *   npx tsx scripts/java-language-fuzz.ts 7 classes 200        # another seed, one kind, 200 programs
 *   npx tsx scripts/java-language-fuzz.ts 7 generics --reduce=9 # with the smallest program for each of the first 9 kinds of difference
 *   npx tsx scripts/java-language-fuzz.ts 7 --reduce=rejected   # or for the kinds whose names contain the text
 *
 * Every member and every statement of main is on a line of its own. A program
 * javac rejects has its listing compared; then the lines javac names go, and
 * what is left is tried again, so most programs run in the end, and what they
 * print is compared. The same seed gives the same programs. Exits 1 if
 * anything differs. A real difference belongs in the corpus or the snippets,
 * with an issue.
 *
 * Needs JDK 21 (JAVA_BIN).
 */
import { runJava } from '../src/engines/java/run';
import { comparableListing } from '../src/engines/java/__tests__/jdk/snippets';
import { checkJdk21, runJavaBatch } from './java-batch';

const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const [seedText = '1', kindList = 'classes,expressions,generics', countText = '60'] = args;
const kindNames = kindList.split(',');
const reduced = process.argv.find(a => a.startsWith('--reduce='))?.slice(9) ?? '0';
if (!/^\d+$/.test(seedText) || !/^\d+$/.test(countText) || kindNames.some(k => !['classes', 'expressions', 'generics'].includes(k))) {
  console.error('usage: java-language-fuzz.ts [seed] [classes,expressions,generics] [programs of each] [--reduce=<n or text>]');
  process.exit(1);
}

/** mulberry32: the same programs for the same seed. */
let state = Number(seedText) >>> 0;
function random(): number {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
}
const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)];
const chance = (p: number) => random() < p;
const upTo = (n: number) => Math.floor(random() * (n + 1));

interface Method { name: string; params: string[]; isStatic: boolean }
interface Type {
  name: string;
  isInterface: boolean;
  isAbstract: boolean;
  /** An inner class: made as `new Main().new C3(…)`. */
  isInner: boolean;
  superclass?: Type;
  interfaces: Type[];
  fields: { name: string; isStatic: boolean }[];
  constructors: string[][];
  methods: Method[];
}

const PARAMS = ['int', 'int', 'long', 'double', 'char', 'Object', 'String', 'Integer', 'Number', 'int...', 'Object...', 'short', 'boolean', 'Comparable<?>', 'CharSequence', 'Double'];
const VALUES = ['1', '2L', '3.5', `'c'`, '"s"', '(Object) "o"', 'Integer.valueOf(4)', '(short) 5', '(byte) 6', '7f', 'true', '(Number) 8', 'null', '(String) null', 'new int[]{9}', '(Object) 10', '11.0', `(char) 98`, 'Long.valueOf(12)'];
const NAMES = ['m', 'm', 'm', 'n', 'n', 'k'];
const FIELDS = ['f', 'g', 'h'];

/** A value for each parameter, usually of its own type. */
function argsFor(params: readonly string[], types: readonly Type[]): string {
  const of = (p: string): string => {
    if (chance(0.25)) return pick(VALUES);
    switch (p) {
      case 'int': return pick(['1', '(short) 5', `'c'`, 'Integer.valueOf(4)']);
      case 'long': return pick(['1', '2L']);
      case 'double': return pick(['1', '3.5', '2L']);
      case 'char': return `'c'`;
      case 'String': case 'CharSequence': case 'Comparable<?>': return '"s"';
      case 'Integer': return pick(['1', 'Integer.valueOf(4)']);
      case 'Number': return pick(['1', '2.5']);
      case 'short': return '(short) 5';
      case 'boolean': return 'true';
      case 'Double': return '3.5';
      case 'int...': return pick(['', '1', '1, 2', 'new int[]{9}']);
      case 'Object...': return pick(['', '1', '"a", 2', 'null']);
      default: return types.length && chance(0.3) ? make(pick(types), types) : pick(VALUES);
    }
  };
  return params.map(of).filter(Boolean).join(', ');
}

/** `new C2(…)` of a class that can be made, or of any (javac says what is wrong with that). */
function make(t: Type, types: readonly Type[], depth = 0): string {
  const made = t.isInterface || t.isAbstract ? pick(types.filter(x => !x.isInterface && !x.isAbstract).concat(t)) : t;
  const params = pick(made.constructors.length ? made.constructors : [[]]);
  const list = argsFor(params, depth ? [] : []);
  return `${made.isInner ? 'new Main().new' : 'new'} ${made.name}(${list})`;
}

function chain(t: Type): Type[] {
  return t.superclass ? [t, ...chain(t.superclass)] : [t];
}

// ── classes ──

function classes(): string[] {
  const types: Type[] = [];
  const out: string[] = ['public class Main {'];
  const say = (s: string) => `t(${JSON.stringify(s)})`;
  const count = 3 + upTo(4);
  for (let i = 0; i < count; i++) {
    const isInterface = i < 3 && chance(0.4);
    const outer = types.filter(t => !t.isInterface && !t.isInner);
    const interfaces = types.filter(t => t.isInterface);
    const t: Type = {
      name: `${isInterface ? 'I' : 'C'}${i}`, isInterface, isAbstract: !isInterface && chance(0.15), isInner: !isInterface && chance(0.15),
      superclass: !isInterface && outer.length && chance(0.75) ? pick(outer) : undefined,
      interfaces: interfaces.filter(() => chance(0.4)), fields: [], constructors: [], methods: [],
    };
    const ext = isInterface ? (t.interfaces.length ? ` extends ${t.interfaces.map(x => x.name).join(', ')}` : '')
      : `${t.superclass ? ` extends ${t.superclass.name}` : ''}${t.interfaces.length ? ` implements ${t.interfaces.map(x => x.name).join(', ')}` : ''}`;
    out.push(`  ${t.isInner ? '' : 'static '}${t.isAbstract ? 'abstract ' : ''}${isInterface ? 'interface' : 'class'} ${t.name}${ext} {`);
    const members: string[] = [];

    for (const f of FIELDS.filter(() => chance(isInterface ? 0.25 : 0.4))) {
      const isStatic = isInterface || (!t.isInner && chance(0.4));
      t.fields.push({ name: f, isStatic });
      const kind = pick(['int', 'String', 'Object', 'final int', 'long']);
      const value = kind === 'final int' ? pick(['7', `${say(`${t.name}.${f}`)}.length()`]) : /int|long/.test(kind) ? `${say(`${t.name}.${f}`)}.length()` : say(`${t.name}.${f}`);
      members.push(`${pick(['', '', 'private ', 'protected ', 'public ']).replace(/private |protected /, m => (isInterface ? '' : m))}${isStatic && !isInterface ? 'static ' : ''}${isInterface ? kind.replace('final ', '') : kind} ${f} = ${value};`);
    }
    if (!isInterface && !t.isInner && chance(0.6)) members.push(`static { ${say(`${t.name} static`)}; }`);
    if (!isInterface && chance(0.5)) members.push(`{ ${say(`${t.name} init`)}; }`);

    if (!isInterface) {
      for (let c = 0; c < upTo(3); c++) {
        const params = Array.from({ length: upTo(2) }, () => pick(PARAMS.filter(p => !p.includes('.'))));
        if (t.constructors.some(p => p.join() === params.join())) continue;
        t.constructors.push(params);
      }
      t.constructors.forEach((params, c) => {
        const supers = t.superclass?.constructors ?? [];
        const others = t.constructors.slice(c + 1);
        const first = others.length && chance(0.3) ? `this(${argsFor(pick(others), [])}); ` : supers.length && (chance(0.5) || !supers.some(p => !p.length)) ? `super(${argsFor(pick(supers), [])}); ` : '';
        const calls = chance(0.35) ? ` m(${argsFor([pick(PARAMS)], [])});` : '';
        members.push(`${pick(['', '', 'public ', 'protected ', 'private '])}${t.name}(${params.map((p, k) => `${p} a${k}`).join(', ')}) { ${first}${say(`${t.name}(${params.join()})`)};${calls} }`);
      });
    }

    for (let m = 0; m < 1 + upTo(4); m++) {
      const inherited = [...chain(t).slice(1), ...t.interfaces].flatMap(x => x.methods);
      const base = inherited.length && chance(0.5) ? pick(inherited) : { name: pick(NAMES), params: Array.from({ length: upTo(2) }, () => pick(PARAMS)), isStatic: chance(0.2) };
      // `...` only goes last
      const params = base.params.map((p, k) => (k < base.params.length - 1 ? p.replace('...', '[]') : p));
      const isStatic = chance(0.9) ? base.isStatic : !base.isStatic;
      if (t.methods.some(x => x.name === base.name && x.params.join() === params.join())) continue;
      const method: Method = { name: base.name, params, isStatic };
      t.methods.push(method);
      const signature = `${base.name}(${params.map((p, k) => `${p} a${k}`).join(', ')})`;
      const label = say(`${t.name}.${base.name}(${params.join()})`);
      const abstract = !isStatic && (isInterface ? chance(0.4) : t.isAbstract && chance(0.3));
      if (abstract) { members.push(`${isInterface ? '' : 'abstract '}${isInterface ? '' : 'public '}String ${signature};`); continue; }
      const parts = [label];
      if (!isStatic && chance(0.3)) parts.push(t.superclass && chance(0.8) ? `super.${base.name}(${params.map((_, k) => `a${k}`).join(', ')})` : t.interfaces.length ? `${pick(t.interfaces).name}.super.${base.name}(${params.map((_, k) => `a${k}`).join(', ')})` : 'this.getClass().getName()');
      if (chance(0.3) && t.fields.length) parts.push(pick(t.fields).name);
      if (chance(0.15)) parts.push(`${pick(NAMES)}(${argsFor([pick(PARAMS)], [])})`);
      if (chance(0.1) && t.superclass) parts.push(`super.${pick(FIELDS)}`);
      if (chance(0.1) && t.superclass) parts.push(`((${pick(chain(t)).name}) this).${pick(FIELDS)}`);
      if (chance(0.15) && params.length) parts.push(params[0].includes('.') || params[0].includes('[') ? 'a0.length' : 'a0');
      const access = isInterface ? (isStatic ? 'static ' : 'default ') : `${pick(['public ', 'public ', 'public ', '', 'protected ', 'private '])}${isStatic ? 'static ' : ''}${chance(0.08) ? 'final ' : ''}`;
      members.push(`${chance(0.1) ? '@Override ' : ''}${access}String ${signature} { return ${parts.join(' + ')}; }`);
    }
    // the order of members is the order of initialization
    for (let k = members.length - 1; k > 0; k--) { const j = upTo(k); [members[k], members[j]] = [members[j], members[k]]; }
    for (const m of members) out.push(`    ${m}`);
    out.push('  }');
    types.push(t);
  }

  out.push('  static int budget = 400;');
  out.push('  static String t(String s) { if (--budget < 0) throw new IllegalStateException("budget"); System.out.println("  " + s); return s; }');
  out.push('  static int line = 0;');
  out.push('  public static void main(String[] args) {');
  const variables: { name: string; type: Type }[] = [];
  const statement = (body: string) => out.push(`    System.out.println("#" + ++line); try { ${body} } catch (RuntimeException | ExceptionInInitializerError e) { System.out.println(e.getClass().getSimpleName()); }`);
  const made = types.filter(t => !t.isInterface);
  // a static member first, now and then: what does that initialize?
  for (const t of types.filter(() => chance(0.35))) statement(`System.out.println(${t.name}.${pick(FIELDS)});`);
  for (let v = 0; v < 3 + upTo(3) && made.length; v++) {
    const t = pick(made.filter(c => !c.isAbstract).concat(made));
    const seen = chance(0.5) ? t : pick([...chain(t), ...t.interfaces]);
    out.push(`    ${seen.name} v${v} = null;`);
    statement(`v${v} = ${make(t, types)}${chance(0.12) ? ` { ${`String ${pick(NAMES)}(int a0)`.replace('String', 'public String')} { return ${say('anonymous')}; } }` : ''};`);
    variables.push({ name: `v${v}`, type: seen });
  }
  for (let s = 0; s < 14 && variables.length; s++) {
    const v = pick(variables);
    const methods = [...chain(v.type), ...v.type.interfaces, ...chain(v.type).flatMap(x => x.interfaces)].flatMap(x => x.methods);
    const roll = random();
    if (roll < 0.6 && methods.length) { const m = pick(methods); statement(`System.out.println(${v.name}.${m.name}(${argsFor(m.params, types)}));`); }
    else if (roll < 0.75) statement(`System.out.println(${v.name}.${pick(FIELDS)});`);
    else if (roll < 0.85) { const t = pick(types); statement(`System.out.println(((${t.name}) ${v.name}).${chance(0.5) ? pick(FIELDS) : `${pick(NAMES)}(${argsFor([pick(PARAMS)], types)})`});`); }
    else if (roll < 0.93) statement(`System.out.println(${v.name} instanceof ${pick(types).name});`);
    else { const t = pick(types); statement(`System.out.println(${t.name}.${pick(NAMES)}(${argsFor([pick(PARAMS)], types)}));`); }
  }
  out.push('  }', '}');
  return out;
}

/** Lines of main, each printing its number first, so two runs can be compared line by line. */
const numbered = (body: string) => `    System.out.println("#" + ++line); try { ${body} } catch (RuntimeException e) { System.out.println(e.getClass().getSimpleName()); }`;

// ── expressions ──

const LOCALS: Record<string, string> = { b: 'byte', s: 'short', i: 'int', l: 'long', f: 'float', d: 'double', c: 'char', z: 'boolean', str: 'String', I: 'Integer', L: 'Long', D: 'Double', C: 'Character', Z: 'Boolean', o: 'Object', a: 'int[]', sa: 'String[]', n: 'Number', K: 'int', nul: 'Integer' };
const LITERALS = ['0', '1', '7', '-3', '100', '2L', '1.5', '2.5f', `'x'`, `'\\n'`, 'true', 'false', '"q"', '"12"', 'null', '1000', '0x10', '1e2', '300', '2147483647'];
const TYPES = ['int', 'long', 'double', 'byte', 'char', 'short', 'float', 'boolean', 'String', 'Integer', 'Object', 'Long', 'Double', 'Number', 'Character', 'Comparable<Integer>', 'int[]'];

function expression(depth = 0): string {
  const e = () => expression(depth + 1);
  if (depth > 2 || chance(0.25)) return chance(0.6) ? pick(Object.keys(LOCALS)) : pick(LITERALS);
  return pick<() => string>([
    () => `(${e()} ${pick(['+', '-', '*', '/', '%'])} ${e()})`, () => `(${e()} ${pick(['+', '+', '-', '*'])} ${e()})`,
    () => `(${e()} ${pick(['<', '>', '<=', '>=', '==', '!='])} ${e()})`, () => `(${e()} ${pick(['&&', '||', '&', '|', '^'])} ${e()})`,
    () => `(${e()} ${pick(['<<', '>>', '>>>'])} ${e()})`, () => `${pick(['-', '+', '~', '!'])}${e()}`, () => `(${pick(TYPES)}) (${e()})`,
    () => `(${pick(['z', 'i > 2', 'Z', '!z'])} ? ${e()} : ${e()})`, () => `(${pick(Object.keys(LOCALS))} ${pick(['=', '+=', '-=', '*=', '/=', '<<=', '&=', '|=', '^=', '%='])} ${e()})`,
    () => `${pick(Object.keys(LOCALS))}${pick(['++', '--'])}`, () => `${pick(['++', '--'])}${pick(Object.keys(LOCALS))}`,
    () => `Math.${pick(['max', 'min'])}(${e()}, ${e()})`, () => `Math.${pick(['abs', 'round', 'floor'])}(${e()})`, () => `String.valueOf(${e()})`, () => `str.${pick(['charAt', 'substring', 'indexOf', 'concat', 'equals'])}(${e()})`,
    () => `a[${e()}]`, () => `sa[${e()}]`, () => `kind(${e()})`, () => `kind(${e()}, ${e()})`, () => `(${e()} instanceof ${pick(['String', 'Integer', 'Number', 'Object', 'Character', 'Long'])})`,
    () => `switch (${pick(['i', 'c', 'str', 'I', 'b', 'C'])}) { case ${pick(['1', '3', `'c'`, '"s"'])} -> ${e()}; default -> ${e()}; }`, () => `${pick(['I', 'L', 'D', 'C', 'o', 'str', 'n', 'a'])}.${pick(['hashCode()', 'toString()', 'equals(1)', 'intValue()', 'length()', 'length', 'compareTo(5)', 'doubleValue()'])}`,
  ])();
}

function expressions(): string[] {
  const out = ['public class Main {', '  static int line = 0;'];
  for (const p of ['int', 'long', 'double', 'Object', 'Integer', 'char', 'String', 'Object...'].filter(() => chance(0.6))) out.push(`  static String kind(${p} x) { return "${p}"; }`);
  for (const [p, q] of [['int', 'long'], ['long', 'int'], ['double', 'double'], ['Object', 'Object'], ['Integer', 'int']].filter(() => chance(0.5))) out.push(`  static String kind(${p} x, ${q} y) { return "${p},${q}"; }`);
  out.push('  public static void main(String[] args) {');
  out.push(`    byte b = 1; short s = 2; int i = 3; long l = 4L; float f = 1.5f; double d = 2.5; char c = 'c'; boolean z = true; String str = "s"; Integer I = 5; Long L = 6L; Double D = 7.5; Character C = 'C'; Boolean Z = false; Object o = "obj"; int[] a = {1, 2, 3}; String[] sa = {"x", "y"}; Number n = 8; final int K = 10; Integer nul = null;`);
  for (let k = 0; k < 24; k++) {
    const roll = random();
    if (roll < 0.6) out.push(numbered(`System.out.println(${expression(upTo(2))});`));
    else if (roll < 0.8) out.push(numbered(`${pick(TYPES)} v = ${expression(1 + upTo(1))}; System.out.println(v);`));
    else if (roll < 0.9) out.push(numbered(`${pick(Object.keys(LOCALS))} ${pick(['=', '+=', '-=', '*=', '>>=', '|='])} ${expression(1)};`));
    else out.push(numbered(`if (${expression(1)}) System.out.println("yes"); else System.out.println("no");`));
  }
  out.push('    System.out.println(b + " " + s + " " + i + " " + l + " " + f + " " + d + " " + c + " " + z + " " + str + " " + I + " " + L + " " + D + " " + C + " " + Z + " " + o + " " + a.length + " " + n);');
  out.push('  }', '}');
  return out;
}

// ── generics ──

const ARGUMENTS = ['Integer', 'String', 'Number', 'Object', 'Double', 'Comparable<Integer>', '?', '? extends Number', '? super Integer', '? extends Comparable<Integer>', 'Integer', 'String', 'List<Integer>', 'Shape', 'Square', '? extends Shape', '? super Square'];
const ITEMS = ['1', '"s"', '2.5', 'null', 'new Square(3)', 'new Circle(2)', '(Number) 4', '(Object) "o"', `'c'`, 'new ArrayList<>(List.of(1))', 'List.of(5)', '7L'];
const LISTS = ['new ArrayList<>()', 'List.of(1, 2)', 'new ArrayList<>(List.of("a", "b"))', 'new LinkedList<>(List.of(1.5, 2))', 'List.of(new Square(1), new Circle(1))', 'Arrays.asList(1, "x")', 'new ArrayList<Integer>(List.of(3))', 'new ArrayList<Square>()', 'Stream.of(1, 2).toList()', 'Collections.emptyList()', 'List.of()', 'new ArrayList<Object>(List.of(1))', 'Stream.of("b", "a").sorted().collect(Collectors.toList())', 'new ArrayList(List.of(1))'];
const FUNCTIONS: Record<string, string[]> = {
  'Function<Integer, Integer>': ['x -> x + 1', 'x -> x.toString()', 'Integer::intValue', 'Math::abs', 'x -> { return x * 2; }', 'x -> null', 'Function.identity()'],
  'Function<String, Integer>': ['String::length', 's -> s.length()', 'Integer::parseInt', 'Integer::valueOf', 's -> s', 'String::isEmpty'],
  'Supplier<List<Integer>>': ['ArrayList::new', '() -> List.of(1)', '() -> new ArrayList<>()', 'LinkedList<Integer>::new', '() -> List.of("s")'],
  'BiFunction<Integer, Integer, Integer>': ['Integer::sum', 'Math::max', '(x, y) -> x * y', '(x, y) -> x + "" + y', 'Integer::compare', 'Integer::compareTo'],
  'Predicate<String>': ['String::isEmpty', 's -> s.length() > 1', '"a"::equals', 's -> s', 'Predicate.not(String::isEmpty)', 'Predicate.isEqual("a")'],
  'Comparator<String>': ['String::compareTo', 'Comparator.naturalOrder()', 'Comparator.comparing(String::length)', '(p, q) -> q.compareTo(p)', 'Comparator.comparing(String::length).thenComparing(Comparator.reverseOrder())', 'String.CASE_INSENSITIVE_ORDER', 'Comparator.comparing(s -> s.length())', 'Comparator.comparing(s -> s.length()).reversed()'],
  'UnaryOperator<String>': ['String::trim', 's -> s + s', 'String::toUpperCase', 'UnaryOperator.identity()', 'String::length'],
  'Consumer<Object>': ['System.out::println', 'x -> { }', 'x -> x.hashCode()', 'String::valueOf', 'x -> 5'],
};

function generics(): string[] {
  const out = [
    'import java.util.*;', 'import java.util.function.*;', 'import java.util.stream.*;', 'public class Main {', '  static int line = 0;',
    '  interface Shape { default double area() { return 1; } }', '  record Square(int side) implements Shape, Comparable<Square> { public int compareTo(Square o) { return side - o.side; } }', '  record Circle(int r) implements Shape { }',
    '  static class Box<T> {', '    T value;', '    Box(T v) { value = v; }', '    T get() { return value; }', '    void set(T v) { value = v; }', '    <R> Box<R> map(Function<? super T, ? extends R> f) { return new Box<>(f.apply(value)); }', '    static <U> Box<U> of(U u) { return new Box<>(u); }', '    public String toString() { return "Box(" + value + ")"; }', '  }',
    '  static <T extends Comparable<T>> T top(List<T> l) { T best = l.get(0); for (T t : l) if (t.compareTo(best) > 0) best = t; return best; }',
    '  static <T extends Comparable<? super T>> T top2(Collection<? extends T> l) { return Collections.max(l); }',
    '  static double total(List<? extends Number> l) { double s = 0; for (Number n : l) s += n.doubleValue(); return s; }',
    '  static void fill(List<? super Integer> l) { l.add(42); }',
    '  static <T> void copy(List<? super T> to, List<? extends T> from) { for (T t : from) to.add(t); }',
    '  static <K, V> Map<V, K> flip(Map<K, V> m) { Map<V, K> r = new TreeMap<>(); m.forEach((k, v) -> r.put(v, k)); return r; }',
    '  static <T> T pick(T a, T b) { return b; }', '  static <T> List<T> twice(T t) { return List.of(t, t); }', '  static <A, B> B apply(A a, Function<A, B> f) { return f.apply(a); }',
    '  static int count(List<?> l) { return l.size(); }', '  public static void main(String[] args) {',
  ];
  const lists: string[] = [];
  const boxes: string[] = [];
  for (let k = 0; k < 5; k++) {
    const type = pick(ARGUMENTS);
    lists.push(`l${k}`);
    out.push(`    List<${type}> l${k} = ${pick(LISTS)};`);
    if (k < 3) { boxes.push(`b${k}`); out.push(`    Box<${pick(ARGUMENTS)}> b${k} = ${pick(['new Box<>', 'Box.of', 'new Box<Integer>'])}(${pick(ITEMS)});`); }
  }
  const l = () => pick(lists);
  const b = () => pick(boxes);
  const item = () => pick(ITEMS);
  const type = () => pick(ARGUMENTS.filter(t => !t.startsWith('?')));
  const functions = Object.keys(FUNCTIONS);
  for (let k = 0; k < 22; k++) {
    const f = pick(functions);
    out.push(numbered(pick<() => string>([
      () => `${l()}.add(${item()});`, () => `${l()}.set(0, ${item()});`, () => `${type()} v = ${l()}.get(0); System.out.println(v);`, () => `System.out.println(${l()});`,
      () => `for (${type()} v : ${l()}) System.out.println(v);`, () => `${l()}.addAll(${l()});`, () => `System.out.println(total(${l()}));`, () => `fill(${l()}); `, () => `copy(${l()}, ${l()});`,
      () => `System.out.println(top(${l()}));`, () => `System.out.println(top2(${l()}));`, () => `List<${pick(ARGUMENTS)}> v = ${pick([l(), 'twice(1)', 'twice("s")', `twice(${item()})`, l()])}; System.out.println(v);`,
      () => `${b()}.set(${item()});`, () => `${type()} v = ${b()}.get(); System.out.println(v);`, () => `${b()}.value = ${item()};`, () => `System.out.println(${b()}.map(x -> x + "!"));`, () => `Box<${pick(ARGUMENTS)}> v = ${b()}; System.out.println(v);`, () => `Box<${type()}> v = ${b()}.map(x -> 1); System.out.println(v);`,
      () => `${type()} v = pick(${item()}, ${item()}); System.out.println(v);`, () => `System.out.println(apply(${pick(['1', '"s"', '2.5'])}, ${pick(['x -> x + 1', 'String::valueOf', 'x -> x.toString()', 'Objects::hash', 'x -> List.of(x)'])}));`,
      () => `${f} v = ${pick(FUNCTIONS[f])}; System.out.println(v != null);`, () => `${f} v = ${pick(FUNCTIONS[f])}; System.out.println(v != null);`,
      () => `${l()}.sort(${pick(['null', 'Comparator.naturalOrder()', 'Comparator.reverseOrder()', '(p, q) -> 0', 'Comparator.comparing(Object::toString)'])});`,
      () => `System.out.println(${l()}.stream().map(${pick(['x -> x', 'Object::toString', 'String::valueOf', 'x -> 1', 'x -> x + "."'])}).${pick(['toList()', 'count()', 'collect(Collectors.toList())', 'findFirst()', 'reduce((p, q) -> q)', 'collect(Collectors.groupingBy(x -> 1, Collectors.counting()))', 'distinct().toList()', 'map(x -> x.hashCode() > 0).toList().size()'])});`,
      () => `System.out.println(flip(Map.of(1, "a", 2, "b")));`, () => `Map<${type()}, ${type()}> v = ${pick(['new HashMap<>()', 'Map.of(1, "a")', 'Map.of("k", 1)', 'new TreeMap<>(Map.of(1, 2))', 'flip(Map.of("x", 1))', 'Stream.of("a", "bb").collect(Collectors.toMap(x -> x, x -> x.length()))'])}; System.out.println(v);`,
      () => `System.out.println(count(${l()}) + ${l()}.indexOf(${item()}));`, () => `Object v = ${l()}; System.out.println(((List<${pick(['?', 'Integer', 'String'])}>) v).size());`, () => `var v = ${pick([`pick(${item()}, ${item()})`, `${l()}.get(0)`, `twice(${item()})`, `Box.of(${item()})`, `${b()}.get()`])}; System.out.println(v);`,
      () => `System.out.println(${l()} instanceof ${pick(['ArrayList', 'List<?>', 'Collection<?>', 'RandomAccess', 'LinkedList<?>'])});`,
    ])()));
  }
  out.push('  }', '}');
  return out;
}

const GENERATORS: Record<string, () => string[]> = { classes, expressions, generics };

interface Difference { key: string; text: string; source: string }

/** A listing's errors: each its line, its message, the source line with the caret, and the details. */
const errorsOf = (listing: string, source: string): string[] => comparableListing(listing, source).split(/^Main\.java:(?=\d+: (?:error|warning): )/m).slice(1).filter(e => /^\d+: error/.test(e)).map(e => e.replace(/^\d+ errors?$[\s\S]*/m, '').replace(/^Note: .*\n?/gm, '').trimEnd());

/** What an error is about, whatever the names and types in it. */
const general = (error: string): string => {
  const [first, ...rest] = error.replace(/^\d+: error: /, '').split('\n');
  const detail = rest.slice(2).find(l => l.trim())?.trim() ?? '';
  return `${first} | ${detail}`.replace(/\(.*?\)+/g, '()').replace(/\b(Main\.)?[CI]\d\b/g, 'T').replace(/\b[mnkfghva]\d*\b/g, 'x').replace(/\b(int|long|double|char|short|byte|boolean|float|Object|String|Integer|Number|CharSequence|Double|Long|Comparable<\?>)(\[\]|\.\.\.)?(?![\w])/g, 'X').slice(0, 130);
};

/** How the two differ; none if they agree. */
function compare(source: string, java: { javac: string; stdout?: string }): Difference[] {
  const differences: Difference[] = [];
  const reply = runJava(source);
  if (reply.type !== 'result') { differences.push({ key: 'engine', text: reply.message, source }); return differences; }
  if (java.stdout === undefined) {
    const mine = errorsOf(reply.error?.kind === 'compile' ? reply.error.stderr ?? '' : '', source);
    const theirs = errorsOf(java.javac, source);
    if (mine.length === theirs.length && mine.every((e, i) => e === theirs[i])) return [];
    const missing = theirs.filter(e => !mine.includes(e));
    const extra = mine.filter(e => !theirs.includes(e));
    const place = (e: string) => /^\d+/.exec(e)![0];
    if (!missing.length && !extra.length) differences.push({ key: 'javac: the order of the errors', text: `javac: ${theirs.map(place)}\n    tutor: ${mine.map(place)}`, source });
    for (const e of missing) {
      const other = extra.find(x => place(x) === place(e));
      if (other) extra.splice(extra.indexOf(other), 1);
      differences.push({ key: `javac: ${general(e)}`, text: `javac: ${e}\n    tutor: ${other ?? (mine.length ? '(not reported)' : `(${reply.error?.message ?? 'it ran'})`)}`, source });
    }
    for (const e of extra) differences.push({ key: `not in javac: ${general(e)}`, text: `tutor: ${e}`, source });
    return differences;
  }
  if (reply.error && reply.error.kind !== 'exception' && reply.error.kind !== 'limit') {
    differences.push({ key: `rejected ${(/error: (.*)/.exec(reply.error.stderr ?? '')?.[1] ?? reply.error.message).replace(/\b[CI]\d\b/g, 'T').slice(0, 60)}`, text: `runs in Java; tutor: ${(reply.error.stderr ?? reply.error.message).split('\n').slice(0, 7).join('\n      ')}`, source });
    return differences;
  }
  const mine = (reply.snapshots.at(-1)?.stdout ?? []).map(l => l.trimEnd().replace(/@[0-9a-f]+\b/g, '@'));
  const theirs = java.stdout.replace(/\n$/, '').split('\n').map(l => l.trimEnd().replace(/@[0-9a-f]+\b/g, '@'));
  const at = theirs.findIndex((l, i) => l !== mine[i]);
  if ((at < 0 && mine.length === theirs.length) || !java.stdout) return [];
  const mark = theirs.slice(0, at + 1).findLast(l => l.startsWith('#')) ?? '#?';
  const statement = source.split('\n').filter(l => l.includes('"#"'))[Number(mark.slice(1)) - 1]?.trim();
  differences.push({ key: 'output', text: `${mark} ${statement}\n    java:  ${JSON.stringify(theirs.slice(Math.max(0, at - 2), at + 3))}\n    tutor: ${JSON.stringify(mine.slice(Math.max(0, at - 2), at + 3))}`, source });
  return differences;
}

/** The smallest program that still differs in the same way: lines, and whole types, go as long as the difference stays. */
function reduce(found: readonly Difference[]): string[] {
  let sources = found.map(d => d.source.trimEnd().split('\n'));
  for (let round = 0; round < 6; round++) {
    const tries: { which: number; drop: Set<number> }[] = [];
    sources.forEach((lines, which) => {
      lines.forEach((l, k) => {
        if (/^ {4}\S/.test(l)) tries.push({ which, drop: new Set([k]) });
        else if (/^ {2}\S.*\{$/.test(l) && !l.includes(' main(')) { let e = k; while (lines[e] !== '  }') e++; tries.push({ which, drop: new Set(Array.from({ length: e - k + 1 }, (_, i) => k + i)) }); }
      });
    });
    const without = (t: { which: number; drop: Set<number> }) => `${sources[t.which].filter((_, k) => !t.drop.has(k)).join('\n')}\n`;
    const keeps = (list: typeof tries) => { const sourcesOf = list.map(without); const java = runJavaBatch(sourcesOf.map(source => ({ source }))); return list.filter((t, i) => !/symbol: +class /.test(java[i].javac) && compare(sourcesOf[i], java[i]).some(d => d.key === found[t.which].key)); };
    const good = keeps(tries);
    if (!good.length) break;
    // what can go one by one may go together: all of it, else half, else one
    const next = [...sources];
    const pending = new Map(sources.map((_, which) => [which, good.filter(t => t.which === which)] as const).filter(([, list]) => list.length));
    while (pending.size) {
      const together = [...pending].map(([which, list]) => ({ which, drop: new Set(list.flatMap(t => [...t.drop])) }));
      const ok = new Set(keeps(together).map(t => t.which));
      for (const t of together) {
        if (ok.has(t.which)) { next[t.which] = sources[t.which].filter((_, k) => !t.drop.has(k)); pending.delete(t.which); continue; }
        const list = pending.get(t.which)!;
        if (list.length === 1) pending.delete(t.which);
        else pending.set(t.which, list.slice(0, Math.ceil(list.length / 2)));
      }
    }
    sources = next;
  }
  return sources.map(l => l.join('\n'));
}

checkJdk21();
const differences: Difference[] = [];
let ran = 0;
let rejected = 0;
let round = kindNames.flatMap(k => Array.from({ length: Number(countText) }, GENERATORS[k]));
for (let r = 0; r < 4 && round.length; r++) {
  const sources = round.map(lines => `${lines.join('\n')}\n`);
  const results = runJavaBatch(sources.map(source => ({ source })));
  results.forEach((java, i) => { differences.push(...compare(sources[i], java)); if (java.stdout === undefined) rejected++; else ran++; });
  // without the lines javac names, what is left may run
  round = round.flatMap((lines, i) => {
    if (results[i].stdout !== undefined) return [];
    const bad = new Set([...results[i].javac.matchAll(/^Main\.java:(\d+): error/gm)].map(m => Number(m[1]) - 1));
    const header = [...bad].some(k => /^( {2})?\S.*\{$|^\s*\}$/.test(lines[k]) && !/^ {4}/.test(lines[k]));
    return header ? [] : [lines.filter((_, k) => !bad.has(k))];
  });
}

const kinds = new Map<string, Difference[]>();
for (const d of differences) kinds.set(d.key, [...(kinds.get(d.key) ?? []), d]);
const groups = [...kinds].sort((a, b) => b[1].length - a[1].length).map(([key, list]) => ({ key, count: list.length, smallest: list.reduce((a, b) => (b.source.length < a.source.length ? b : a)) }));
const toReduce = /^\d+$/.test(reduced) ? groups.slice(0, Number(reduced)) : groups.filter(g => g.key.includes(reduced));
const smallestPrograms = reduce(toReduce.map(g => g.smallest));
const programs = groups.map(g => smallestPrograms[toReduce.indexOf(g)]);
groups.forEach(({ key, count, smallest }, i) => {
  console.log(`[${key}] ${count}\n    ${programs[i] === undefined ? smallest.text : `${programs[i].replace(/\n/g, '\n    ')}`}`);
  if (programs[i] !== undefined) for (const d of compare(`${programs[i]}\n`, runJavaBatch([{ source: `${programs[i]}\n` }])[0])) if (d.key === key) console.log(`    ${d.text}`);
});
console.log(`== seed ${seedText}: ${ran} programs ran and ${rejected} were rejected; ${differences.length} differ ==`);
process.exit(differences.length ? 1 : 0);
