/**
 * Name resolution and static types (#13): what the binder decides about a
 * program, shown as S-expressions of the bound tree.
 *
 * - The rows of #13's table, as binding decisions: overloads chosen by type,
 *   constructors by type, varargs packed into an array, the type of `?:`,
 *   `Integer.toString(42)` as the library's static method, `==` on boxed
 *   Integers as identity, and `list.remove(Integer.valueOf(40))` as
 *   remove(Object). (#14 runs them.)
 * - Names classified as JLS §6.5 does; generics flowing through the
 *   library's signatures; conversions made explicit; constants folded.
 * - Programs javac rejects get javac's message; every valid corpus program
 *   binds without an error, and names only library methods the stubs lack
 *   dynamically.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseAst } from '../ast/convert';
import { bindProgram, library, type Diagnostic } from '../semantic/binder';
import { JDK_CLASSES, JDK_OVERLOADS } from '../semantic/jdkMembers';
import type * as B from '../semantic/bound';
import { typeName } from '../semantic/types';
import { examples } from '../examples';

/** A bound expression as an S-expression: types where they matter. */
function sx(e: B.BExpr): string {
  switch (e.kind) {
    case 'Const': return e.value === null ? 'null' : typeof e.value === 'string' ? JSON.stringify(e.value) : `${String(e.value)}:${typeName(e.type)}`;
    case 'Local': return e.local.name;
    case 'StaticField': return `${e.field.owner.name}.${e.field.name}`;
    case 'Field': return `(. ${sx(e.target)} ${e.field.name})`;
    case 'This': return 'this';
    case 'ArrayLength': return `(length ${sx(e.array)})`;
    case 'ArrayElement': return `([] ${sx(e.array)} ${sx(e.index)})`;
    case 'Call': return `(call ${e.method.owner.name}.${e.method.signature}${e.target ? ` ${sx(e.target)}` : ''}${e.args.map(a => ` ${sx(a)}`).join('')})`;
    case 'DynamicCall': return `(dynamic ${e.name})`;
    case 'New': return `(new ${typeName(e.type)}${e.ctor ? ` ${e.ctor.signature}` : ''}${e.args.map(a => ` ${sx(a)}`).join('')})`;
    case 'NewArray': return `(new-array ${typeName(e.type)}${e.dims.map(d => ` ${sx(d)}`).join('')})`;
    case 'ArrayLiteral': return `{${e.elements.map(sx).join(' ')}}:${typeName(e.type)}`;
    case 'Unary': return `(${e.op} ${sx(e.operand)})`;
    case 'IncDec': return `(${e.prefix ? `${e.op}pre` : `post${e.op}`} ${sx(e.target)})`;
    case 'Binary': return `(${e.op} ${sx(e.left)} ${sx(e.right)}):${typeName(e.type)}`;
    case 'Logical': return `(${e.op} ${sx(e.left)} ${sx(e.right)})`;
    case 'RefEquals': return `(ref${e.negate ? '!=' : '=='} ${sx(e.left)} ${sx(e.right)})`;
    case 'Concat': return `(concat ${sx(e.left)} ${sx(e.right)})`;
    case 'Assign': return `(= ${sx(e.target)} ${sx(e.value)})`;
    case 'CompoundAssign': return `(${e.op}=${e.concat ? 'concat' : ''} ${sx(e.target)} ${sx(e.value)})`;
    case 'Conditional': return `(? ${sx(e.cond)} ${sx(e.then)} ${sx(e.else)}):${typeName(e.type)}`;
    case 'Convert': return `(${e.conversion}:${typeName(e.type)} ${sx(e.expr)})`;
    case 'InstanceOf': return `(instanceof ${sx(e.expr)} ${typeName(e.target)}${e.binding ? ` ${e.binding.name}` : ''})`;
    case 'SwitchExpr': return `(switch ${sx(e.switch.selector)}):${typeName(e.type)}`;
    case 'OuterThis': return `${e.cls.name}.this`;
    case 'ClassLiteral': return `(class ${e.name})`;
    case 'Lambda': {
      const body = 'statements' in e.body ? '{…}' : sx(e.body as B.BExpr);
      const captures = e.captures.length ? ` captures:${e.captures.map(c => c.name).join(',')}` : '';
      return e.methodRef ? `(ref ${typeName(e.type)} ${body})` : `(lambda ${typeName(e.type)} (${e.params.map(p => `${p.name}:${typeName(p.type)}`).join(' ')})${captures} ${body})`;
    }
    case 'Unsupported': return `(unsupported ${e.construct})`;
  }
}

function bind(source: string): { program: B.BProgram; diagnostics: Diagnostic[] } {
  return bindProgram(parseAst(source));
}

/** main's statements in a program (`members` go in the class Main). */
function mainOf(body: string, members = '', extra = ''): B.BStmt[] {
  const { program, diagnostics } = bind(`import java.util.*;\npublic class Main {\n${members}\n  public static void main(String[] args) {\n${body}\n  }\n}\n${extra}`);
  expect(diagnostics.map(d => d.message)).toEqual([]);
  const main = program.classes[0].methods.find(m => m.symbol.name === 'main')!;
  return main.body!.statements;
}

/** The expression statements and initializers of main, as S-expressions. */
function shapes(body: string, members = '', extra = ''): string[] {
  return mainOf(body, members, extra).flatMap(s => {
    if (s.kind === 'ExprStmt') return [sx(s.expr)];
    if (s.kind === 'LocalDecl') return s.declarators.map(d => `${d.local.name}:${typeName(d.local.type)} = ${d.init ? sx(d.init) : '?'}`);
    return [];
  });
}


/** The type of the last initializer in main, before its conversion to the variable's type. */
function initType(body: string, members = ''): string {
  const last = mainOf(body, members).at(-1)!;
  let init = last.kind === 'LocalDecl' ? last.declarators[0].init! : undefined;
  while (init?.kind === 'Convert') init = init.expr;
  return typeName(init!.type);
}

describe("#13's table, as binding decisions", () => {
  it('chooses overloads by argument type, not count', () => {
    const calls = shapes('describe(5); describe("hi"); describe(2.5); describe(\'c\'); describe(5L);',
      '  static void describe(int x) {}\n  static void describe(String s) {}\n  static void describe(double d) {}');
    expect(calls).toEqual([
      '(call Main.describe(int) 5:int)',
      '(call Main.describe(String) "hi")',
      '(call Main.describe(double) 2.5:double)',
      "(call Main.describe(int) 99:int)", // 'c' widens to int, the most specific
      '(call Main.describe(double) 5:double)', // a long widens to double, not int
    ]);
  });

  it("passes a value whose type it doesn't know as an Object, never through a cast to another overload's type (#108)", () => {
    expect(shapes('System.out.println("a".translateEscapes());')).toEqual(['(call PrintStream.println(Object) System.out (checkcast:Object (dynamic translateEscapes)))']);
  });

  it('chooses constructors by argument type', () => {
    const [f, c] = shapes('Temp f = new Temp("F"); Temp c = new Temp(21.5);', '', `class Temp {
  Temp(double degrees) {}
  Temp(String unit) {}
}`);
    expect(f).toBe('f:Temp = (new Temp Temp(String) "F")');
    expect(c).toBe('c:Temp = (new Temp Temp(double) 21.5:double)');
  });

  it('packs variable-arity arguments into an array, even none', () => {
    const calls = shapes('sum(1, 2, 3); sum(); sum(new int[] {4});', '  static int sum(int... nums) { return 0; }');
    expect(calls).toEqual([
      '(call Main.sum(int...) {1:int 2:int 3:int}:int[])',
      '(call Main.sum(int...) {}:int[])',
      '(call Main.sum(int...) {4:int}:int[])', // an array is passed as the array
    ]);
  });

  it('types a conditional by both its operands: t ? 1 : 2.0 is a double', () => {
    const [x] = shapes('boolean t = args.length == 0; Object x = t ? 1 : 2.0;').slice(1);
    expect(x).toBe('x:Object = (widen:Object (box:Double (? t 1:double 2:double):double))');
  });

  it('types a conditional of two boxes as a numeric one (JLS §15.25, #76): Integer and Double make a double', () => {
    const [x, y, z, w] = shapes('Object x = true ? Integer.valueOf(1) : Double.valueOf(2.0); Integer i = 5; Long l = 7L; Object y = false ? i : l; Character c = \'a\'; Object z = true ? c : i; Integer j = true ? i : i;').filter(t => /^[xyzw]:|^j:/.test(t));
    expect(x).toBe('x:Object = (widen:Object (box:Double (? true:boolean (widen:double (unbox:int (call Integer.valueOf(int) 1:int))) (unbox:double (call Double.valueOf(double) 2:double))):double))');
    expect(y).toBe('y:Object = (widen:Object (box:Long (? false:boolean (widen:long (unbox:int i)) (unbox:long l)):long))');
    expect(z).toBe('z:Object = (widen:Object (box:Integer (? true:boolean (widen:int (unbox:char c)) (unbox:int i)):int))');
    expect(w).toBe('j:Integer = (? true:boolean i i):Integer'); // the same box: a reference conditional, no unboxing
  });

  it('types two classes by what they share, an interface too (JLS §4.10.4, #103), and a conditional by its target', () => {
    const members = 'interface Shape { double area(); } interface Named { } static class Dog implements Shape, Named { public double area() { return 1; } } static class Cat implements Named, Shape { public double area() { return 2; } } record Circle(double r) implements Shape { public double area() { return r; } } record Square(double s) implements Shape { public double area() { return s; } }';
    const type = (e: string) => initType(`boolean t = args.length > 0; var v = ${e};`, members);
    expect(type('t ? new Dog() : new Circle(1)')).toBe('Shape');
    // Record & Shape, Shape & Named: a type with the members of each part.
    expect(type('t ? new Circle(1) : new Square(1)')).toMatch(/^INT#\d+$/);
    expect(type('(t ? new Circle(1) : new Square(1)).area()')).toBe('double');
    expect(type('List.of(new Dog(), new Cat())')).toMatch(/^List<INT#\d+>$/);
    expect(type('t ? new ArrayList<Integer>() : new LinkedList<Integer>()')).toBe('List<Integer>');
    expect(type('List.of(List.of(1), List.of("a"))')).toMatch(/^List<List<\? extends .+>>$/);
    expect(type('List.of(new int[1], new int[2])')).toBe('List<int[]>');
    expect(initType('Named n = args.length > 0 ? new Dog() : new Cat();', members)).toBe('Named');
  });

  it("infers a generic call's type arguments from its target too (JLS §18.5.2, #103), and binds one again as an argument", () => {
    expect(initType('List<Object> l = List.of("a", "b");')).toBe('List<Object>');
    expect(initType('Collection<? extends Number> l = List.of(1);')).toBe('List<Integer>');
    expect(initType('Map<String, List<Object>> m = Map.of("a", List.of(1));')).toBe('Map<String,List<Object>>');
    expect(initType('List<Object> l = args.length > 0 ? List.of("a") : List.of();')).toBe('List<Object>');
    // A target that contradicts the arguments is dropped, and the assignment reports it.
    const { diagnostics } = bind('import java.util.*; class M { public static void main(String[] a) { List<Integer> l = List.of("a"); } }');
    expect(diagnostics.map(d => d.kind)).toEqual(['error']);
  });

  it("types a switch expression by its target in an assignment context, else by its values (JLS §15.28.1, #76)", () => {
    const [, poly, standalone] = shapes('int k = 2; Object poly = switch (k) { case 2 -> Integer.valueOf(3); default -> Double.valueOf(2.5); }; var standalone = switch (k) { case 2 -> Integer.valueOf(3); default -> Double.valueOf(2.5); };');
    expect(poly).toBe('poly:Object = (switch k):Object');
    expect(standalone).toBe('standalone:double = (switch k):double');
  });

  it('folds a final instance field with a constant initializer, named by its simple name (JLS §15.29, #76)', () => {
    const { program, diagnostics } = bind(`public class Main {
  final int fixed = 7;
  final String label = "item" + fixed;
  int f() { switch (7) { case fixed: return 1; default: return 0; } }
  boolean g() { return this.fixed == 7; }
  public static void main(String[] args) {}
}`);
    expect(diagnostics.map(d => d.message)).toEqual([]);
    const label = program.classes[0].instanceInit.find(i => i.kind === 'field' && i.field.name === 'label');
    expect(label?.kind === 'field' && sx(label.value)).toBe('"item7"');
    // `this.fixed` isn't a constant expression, though the evaluator reads it as 7 as javac inlines it.
    const g = program.classes[0].methods.find(m => m.symbol.name === 'g')!;
    expect(g.body!.statements[0].kind === 'Return' && sx((g.body!.statements[0] as B.BReturn).value!)).toBe('(== (. this fixed) 7:int):boolean');
  });

  it("sees an inner class of a generic class through its enclosing instance's type (#76)", () => {
    const shown = shapes('Ring<String> r = new Ring<>(); Ring<String>.Cursor c = r.new Cursor(1); String s = c.next(); var d = r.new Cursor(0); String t = d.next(); String u = r.cursor().next();',
      '  static class Ring<T> {\n    class Cursor { Cursor(int at) {} T next() { return null; } }\n    Cursor cursor() { return new Cursor(0); }\n  }');
    expect(shown.slice(1)).toEqual([
      'c:Ring<String>.Cursor = (new Ring<String>.Cursor Cursor(int) 1:int)',
      's:String = (checkcast:String (call Cursor.next() c))',
      'd:Ring<String>.Cursor = (new Ring<String>.Cursor Cursor(int) 0:int)',
      't:String = (checkcast:String (call Cursor.next() d))',
      'u:String = (checkcast:String (call Cursor.next() (call Ring.cursor() r)))',
    ]);
  });

  it('finds the class of `mid.new Inner()` among the members of mid\'s type, an inner class of an inner class (#76)', () => {
    const shown = shapes('Main outer = new Main(); Main.Mid mid = outer.new Mid(); Main.Mid.Inner in = mid.new Inner(); int s = in.sum();',
      '  int base = 1;\n  class Mid {\n    class Inner { int sum() { return base; } }\n  }');
    expect(shown[2]).toBe('in:Inner = (new Inner Inner())');
    expect(shown[3]).toBe('s:int = (call Inner.sum() in)');
  });

  it('calls the library\'s static Integer.toString(int) even in a class with an instance toString()', () => {
    const [s] = shapes('String s = Integer.toString(42);', '  public String toString() { return "M"; }');
    expect(s).toBe('s:String = (call Integer.toString(int) 42:int)');
  });

  it('compares boxed Integers by identity, after boxing their values', () => {
    const [c, , eq, num] = shapes('Integer c = 1000, d = 1000; boolean same = c == d; boolean value = c == 1000;');
    expect(c).toBe('c:Integer = (box:Integer 1000:int)');
    expect(eq).toBe('same:boolean = (ref== c d)');
    expect(num).toBe('value:boolean = (== (unbox:int c) 1000:int):boolean');
  });

  it('removes by value for list.remove(Integer.valueOf(40)), by index for remove(1)', () => {
    const [, byValue, byIndex] = shapes('List<Integer> nums = new ArrayList<>(); nums.remove(Integer.valueOf(40)); nums.remove(1);');
    expect(byValue).toBe('(call Collection.remove(Object) nums (widen:Object (call Integer.valueOf(int) 40:int)))');
    expect(byIndex).toBe('(call List.remove(int) nums 1:int)');
  });
});

describe('names (JLS §6.5)', () => {
  it('finds locals before fields, fields through this, and statics of other classes', () => {
    const calls = shapes('Counter c = new Counter(); c.bump(); int n = Counter.created; Counter.created++;', '', `class Counter {
  static int created;
  int count;
  void bump() { count++; int count = 5; count--; }
}`);
    expect(calls.slice(2)).toEqual(['n:int = Counter.created', '(post++ Counter.created)']);
    const { program } = bind(`class Counter { int count; void bump() { count++; int count = 5; count--; } public static void main(String[] a) {} }`);
    const body = program.classes[0].methods.find(m => m.symbol.name === 'bump')!.body!.statements;
    expect(sx((body[0] as B.BExprStmt).expr)).toBe('(post++ (. this count))');
    expect(sx((body[2] as B.BExprStmt).expr)).toBe('(post-- count)');
  });

  it('reads dotted names left to right: variables, fields, types, packages', () => {
    const calls = shapes('double pi = Math.PI; String a = java.util.Arrays.toString(args); int len = args.length; System.out.println(len);');
    expect(calls).toEqual([
      'pi:double = Math.PI',
      'a:String = (call Arrays.toString(Object) args)',
      'len:int = (length args)',
      '(call PrintStream.println(int) System.out len)',
    ]);
  });

  it('reports a name that is nothing, as javac does', () => {
    const { diagnostics } = bind('class M { public static void main(String[] a) { int x = y + 1; } }');
    expect(diagnostics.map(d => d.message.split('\n'))).toEqual([['cannot find symbol', '  symbol:   variable y', '  location: class M']]);
  });
});

describe('generics through the library\'s signatures', () => {
  it('gives element types to gets, iteration and map entries', () => {
    const calls = shapes(`List<Student> xs = new ArrayList<>();
    String n = xs.get(0).name;
    Map<String, List<Integer>> m = new HashMap<>();
    int first = m.get("a").get(0);
    for (Map.Entry<String, List<Integer>> e : m.entrySet()) { String k = e.getKey(); }`, '', 'class Student { String name; }');
    expect(calls[0]).toBe('xs:List<Student> = (widen:List<Student> (new ArrayList<Student> ArrayList()))');
    expect(calls[1]).toBe('n:String = (. (checkcast:Student (call List.get(int) xs 0:int)) name)');
    expect(calls[3]).toBe('first:int = (unbox:int (checkcast:Integer (call List.get(int) (checkcast:List<Integer> (call Map.get(Object) m (widen:Object "a"))) 0:int)))');
  });

  it('casts what a type variable stood for only where that is needed (#156)', () => {
    const shown = shapes(`List<Integer> li = new ArrayList<>();
    Object o = li.get(0);
    Number n = li.get(0);
    String s = "" + li.get(0);
    Box<String> b = new Box<>();
    String t = b.v + b.v.length();`, '', 'class Box<T> { T v; }');
    expect(shown[1]).toBe('o:Object = (widen:Object (call List.get(int) li 0:int))');
    expect(shown[2]).toBe('n:Number = (widen:Number (checkcast:Number (call List.get(int) li 0:int)))');
    expect(shown[3]).toBe('s:String = (concat "" (call List.get(int) li 0:int))');
    expect(shown[5]).toBe('t:String = (concat (checkcast:String (. b v)) (call String.length() (checkcast:String (. b v))))');
  });

  it('captures wildcards where a value is used, and not in what `var` makes of one (#149)', () => {
    const shown = shapes(`List<? extends Number> l = List.of(1, 2.5);
    Number n = l.get(0);
    var v = l.get(0);
    var m = l;
    l = new ArrayList<Integer>();
    Map<String, ? extends List<? super Integer>> all = new HashMap<>();
    var lists = all.values();
    Class<?> c = "a".getClass();
    boolean same = c == Integer.class;`);
    expect(shown[1]).toBe('n:Number = (widen:Number (checkcast:CAP (call List.get(int) l 0:int)))');
    expect(shown.map(s => s.split(' = ')[0])).toEqual([
      'l:List<? extends Number>', 'n:Number', 'v:Number', 'm:List<? extends Number>', expect.stringContaining('l'),
      'all:Map<String,? extends List<? super Integer>>', 'lists:Collection<? extends List<? super Integer>>', 'c:Class<?>', 'same:boolean',
    ]);
    const errors = (body: string) => bind(`import java.util.*;\nclass M { static void f(List<? extends Number> l, List<? super Integer> s) { ${body} } }`).diagnostics.map(d => d.message.split('\n')[0]);
    expect(errors('l.add(null); s.add(1); s.add(null); Object o = s.get(0); Collections.swap(l, 0, 0); l.contains("s"); Collections.reverse(s);')).toEqual([]);
    expect(errors('l.add(1); s.add(2.5); Integer i = s.get(0);')).toEqual([
      'incompatible types: int cannot be converted to CAP#1', 'incompatible types: double cannot be converted to CAP#1', 'incompatible types: CAP#1 cannot be converted to Integer',
    ]);
  });

  it('infers generic methods\' type arguments, and a diamond\'s from its arguments', () => {
    const calls = shapes(`List<Integer> a = Arrays.asList(3, 1, 2);
    int best = Collections.max(a);
    var copy = new ArrayList<>(a);
    List<String> none = Collections.emptyList();
    Comparator<String> desc = Comparator.<String>naturalOrder().reversed();`);
    expect(calls[0]).toBe('a:List<Integer> = (call Arrays.asList(T...) {(box:Integer 3:int) (box:Integer 1:int) (box:Integer 2:int)}:Integer[])');
    expect(calls[1]).toBe('best:int = (unbox:int (checkcast:Integer (call Collections.max(Collection<? extends T>) (widen:Collection<? extends Integer> a))))');
    expect(calls[2]).toMatch(/^copy:ArrayList<Integer> = \(new ArrayList<Integer> ArrayList\(Collection<\? extends E>\)/);
    expect(calls[3]).toBe('none:List<String> = (call Collections.emptyList())');
    expect(calls[4]).toBe('desc:Comparator<String> = (call Comparator.reversed() (call Comparator.naturalOrder()))');
  });
});

describe('conversions and constants', () => {
  it('makes widening, narrowing, boxing and unboxing explicit, and folds constants', () => {
    const calls = shapes(`int i = 7;
    double d = 5;
    long x = i * 2;
    byte b = 10;
    char c = 'a' + 1;
    Character ch = 'x';
    Integer boxed = i;
    int back = boxed;
    final int K = 3;
    int k = K * 2;
    String hi = "h" + "i" + 1 + 'c';
    int div = 1 / 0;`);
    expect(calls).toEqual([
      'i:int = 7:int',
      'd:double = 5:double',
      'x:long = (widen:long (* i 2:int):int)',
      'b:byte = 10:byte',
      'c:char = 98:char',
      'ch:Character = (box:Character 120:char)',
      'boxed:Integer = (box:Integer i)',
      'back:int = (unbox:int boxed)',
      'K:int = 3:int',
      'k:int = 6:int',
      'hi:String = "hi1c"',
      'div:int = (/ 1:int 0:int):int', // throws when run, so not folded
    ]);
  });

  it('keeps compound assignment\'s narrowing and string concatenation for the evaluator', () => {
    const calls = shapes('byte b = 1; b += 300; String s = "x"; s += 1; s += \'c\';');
    expect(calls.slice(1, 2)).toEqual(['(+= b 300:int)']);
    expect(calls.slice(3)).toEqual(['(+=concat s 1:int)', "(+=concat s 99:char)"]);
  });
});

describe('what javac rejects', () => {
  const firstLine = (source: string) => bind(source).diagnostics.map(d => d.message.split('\n')[0]);
  it.each([
    ['int x = "hello";', 'incompatible types: String cannot be converted to int'],
    ['double d = 3.7; int n = d;', 'incompatible types: possible lossy conversion from double to int'],
    ['int n = "5" - 1;', "bad operand types for binary operator '-'"],
    ['Integer i = 5L;', 'incompatible types: long cannot be converted to Integer'],
  ])('%s', (body, message) => {
    expect(firstLine(`class M { public static void main(String[] a) { ${body} } }`)).toEqual([message]);
  });

  it("tries a method reference's first parameter as the receiver only when it is an object (JLS §15.13.1, #112)", () => {
    const errors = (body: string) => bind(`import java.util.function.*; class M { public static void main(String[] x) { ${body} } }`).diagnostics.map(d => d.message.split('\n')[1]?.trim());
    expect(errors('IntFunction<String> f = Integer::toString; IntFunction<String> g = Character::toString; ToIntFunction<Integer> h = Integer::intValue;')).toEqual([]);
    expect(errors('Function<Integer, String> f = Integer::toString;')).toEqual(['reference to toString is ambiguous']);
  });

  it('accepts what javac accepts (#70): yield of a variable, a diamond with comparingInt, comparingByValue() as an argument, while-pattern scoping, Void', () => {
    const errors = (body: string, members = '') => firstLine(`import java.util.*;\nimport java.util.function.*;\nclass M {\n${members}\n  public static void main(String[] a) {\n${body}\n  }\n}`);
    expect(errors('int n = 2; String s = switch (n) { case 1 -> "one"; default -> { String t = "few"; yield t; } };')).toEqual([]);
    expect(errors('int c = switch ("b") { case "b": { int v = 2; yield v; } default: yield 0; };')).toEqual([]);
    expect(errors('PriorityQueue<int[]> pq = new PriorityQueue<>(Comparator.comparingInt(x -> x[1]));')).toEqual([]);
    expect(errors('Map<String, Integer> m = new HashMap<>(); List<Map.Entry<String, Integer>> es = new ArrayList<>(m.entrySet());\n es.sort(Map.Entry.comparingByValue()); String k = Collections.max(m.entrySet(), Map.Entry.comparingByKey()).getKey();')).toEqual([]);
    expect(errors('Object o = "s"; while (!(o instanceof Integer i)) { o = 1; } int twice = i * 2;')).toEqual([]);
    expect(errors('Function<String, Void> f = s -> null; Void v = f.apply("x");')).toEqual([]);
    // With a break out of the loop, the pattern variable isn't in scope after it (javac's error too).
    expect(errors('Object o = "s"; while (!(o instanceof Integer i)) { if (o == null) break; o = 1; } int twice = i * 2;')).toEqual(['cannot find symbol']);
    // A break inside a switch or a nested loop doesn't leave the while.
    expect(errors('Object o = "s"; while (!(o instanceof Integer i)) { for (;;) break; switch (1) { case 1: break; } o = 1; } int twice = i * 2;')).toEqual([]);
  });

  it("keeps #72's checks to what javac rejects: valid programs bind with no error", () => {
    const errors = (source: string) => bind(source).diagnostics.filter(d => d.kind === 'error').map(d => d.message.split('\n')[0]);
    // A pattern's name again in an else branch, where the first isn't in scope.
    expect(errors('class M { static void f(Object o) { if (o instanceof String s) {} else if (o instanceof Integer s) {} } public static void main(String[] a) {} }')).toEqual([]);
    // Every enum constant, or a default, covers a switch expression; a sealed interface's patterns do too.
    expect(errors(`class M {
  enum C { R, G }
  sealed interface S permits A, B {}
  record A() implements S {}
  record B() implements S {}
  static int f(C c, S s, Object o, char ch) {
    int x = switch (c) { case R -> 1; case G -> 2; };
    int y = switch (s) { case A a -> 1; case B b -> 2; };
    int z = switch (o) { case String t -> 1; case Object other -> 2; };
    switch (ch) { case 'A': case 66: break; }
    return x + y + z;
  }
  public static void main(String[] a) {}
}`)).toEqual([]);
    // Overloads, a public override, static hiding static, an interface's static method beside a class's instance method.
    expect(errors(`class M {
  static class P { public String toString() { return "p"; } static void s() {} void f(int x) {} void f(long x) {} }
  static class Q extends P { static void s() {} }
  interface I { static void m() {} }
  static class R implements I { void m() {} }
  public static void main(String[] a) {}
}`)).toEqual([]);
    // Real JDK classes, those JavaTutor lacks too, and packages it has none of.
    expect(errors(`import java.util.Map.Entry;
import java.util.function.*;
import java.text.DecimalFormat;
import javax.swing.JFrame;
import java.util.concurrent.atomic.AtomicInteger;
class M { public static void main(String[] a) {} }`)).toEqual([]);
  });

  it("rejects a type argument outside its bound: sorting objects that aren't Comparable (#62)", () => {
    const program = (cls: string, call: string) => firstLine(`import java.util.*;
class S${cls} { public int compareTo(S o) { return 0; } }
class M { public static void main(String[] a) { List<S> list = new ArrayList<>(); ${call}; } }`);
    expect(program('', 'Collections.sort(list)')).toEqual(['no suitable method found for sort(List<S>)']);
    expect(program('', 'Collections.max(list)')).toEqual(['no suitable method found for max(List<S>)']);
    expect(program(' implements Comparable<S>', 'Collections.sort(list); Collections.max(list)')).toEqual([]);
    expect(program('', 'Collections.sort(list, (x, y) -> 0)')).toEqual([]);
  });

  it('reports a call with the wrong arguments as javac does', () => {
    const lines = bind('class M { static int add(int a, int b) { return a + b; } public static void main(String[] x) { add(1); } }').diagnostics[0].message.split('\n');
    expect(lines).toEqual(['method add in class M cannot be applied to given types;', '  required: int,int', '  found:    int', '  reason: actual and formal argument lists differ in length']);
  });
});

describe('constructs JavaTutor can\'t run yet', () => {
  describe("tells JavaTutor's gaps from the program's mistakes (#109)", () => {
    const imports = [...Object.keys(JDK_CLASSES), 'java.nio.channels'].map(pkg => `import ${pkg}.*;`).join(' ');
    const errors = (source: string) => bind(source).diagnostics.filter(d => d.kind === 'error').map(d => d.message.split('\n').map(l => l.trim()).join(' '));

    it('takes every public class of the packages courses use, supported or not', () => {
      const declared = Object.entries(JDK_CLASSES).flatMap(([pkg, names]) => names.split(' ').map((name, i) => `${pkg}.${name} v${pkg.replace(/\./g, '_')}${i};`));
      expect(declared.length).toBeGreaterThan(1000);
      expect(errors(`class M { ${declared.join(' ')} }`)).toEqual([]);
      const byImport = JDK_CLASSES['java.util'].split(' ').concat(JDK_CLASSES['java.util.function'].split(' ')).map((name, i) => `${name} v${i};`);
      expect(errors(`import java.util.*; import java.util.function.*; class M { ${byImport.join(' ')} }`)).toEqual([]);
    });

    it('takes every public constructor of the classes it has', () => {
      const wrong: string[] = [];
      for (const [pkg, classes] of library().packages) {
        for (const cls of classes.values()) {
          if (cls.isAbstract) continue;
          for (const signature of (JDK_OVERLOADS[`${pkg}.${cls.name}`] ?? '').split(' ').filter(s => s.startsWith('new('))) {
            const params = signature.slice(4, -1).split(',').filter(Boolean);
            const source = `${imports} class M { void m(${params.map((p, i) => `${p} a${i}`).join(', ')}) throws Exception { Object o = new ${cls.name}(${params.map((_, i) => `a${i}`).join(', ')}); } }`;
            for (const e of errors(source)) wrong.push(`${pkg}.${cls.name} ${signature}: ${e}`);
          }
        }
      }
      expect(wrong).toEqual([]);
    });

    it('needs an import for a class it lacks, as javac does, and names one the JDK lacks a mistake', () => {
      expect(errors('class M { LocalDate d; }')).toEqual(['cannot find symbol symbol:   class LocalDate location: class M']);
      expect(errors('import java.time.LocalDate; class M { LocalDate d; Object o = LocalDate.now(); }')).toEqual([]);
      expect(errors('import java.util.*; class M { Object o = new Strin("a"); }')).toEqual(['cannot find symbol symbol:   class Strin location: class M']);
      expect(errors('import java.util.*; class M { java.util.Lst<String> l; Map.Entri e; }')).toEqual([
        'cannot find symbol symbol:   class Lst location: package java.util', 'cannot find symbol symbol:   class Entri location: interface Map',
      ]);
      // Exceptions have the JDK's constructors, not all of Throwable's.
      expect(errors('class M { Object o = new ArithmeticException("a", new Exception()); }')).toEqual(['no suitable constructor found for ArithmeticException(String,Exception)']);
    });
  });

  it('rejects unsupported declarations before anything runs, with the old messages', () => {
    const messages = (s: string) => bind(s).diagnostics.filter(d => d.kind === 'unsupported').map(d => d.message);
    expect(messages('enum E { A } class M { public static void main(String[] a) {} }')).toEqual([]);
    expect(messages('@interface Tag {} class M { public static void main(String[] a) {} }')).toEqual(["Annotation types (@interface) aren't supported in JavaTutor yet"]);
    expect(messages('class A {} class B extends A { public static void main(String[] a) {} }')).toEqual([]);
    expect(messages('class N extends java.util.ArrayList<String> { public static void main(String[] a) {} }')).toEqual([]);
    expect(messages('class N extends java.util.TimerTask { public void run() {} public static void main(String[] a) {} }')).toEqual(["Inheritance (class N extends TimerTask) isn't supported in JavaTutor yet"]);
    expect(messages('class E extends RuntimeException { public static void main(String[] a) {} }')).toEqual([]);
  });

  it('leaves unsupported expressions for when they are reached', () => {
    const calls = shapes('Object t = new java.util.Timer(); Object o = new java.util.StringTokenizer("a") {};');
    expect(calls).toEqual(['t:Object = (unsupported The Timer class)', 'o:Object = (unsupported Anonymous subclasses of library classes (StringTokenizer))']);
  });
});

// ── The corpus ──

const ROOT = join(__dirname, 'jdk', 'cases');
const known = JSON.parse(readFileSync(join(__dirname, 'jdk', 'known-failures.json'), 'utf8')) as { output: Record<string, { issues: number[] }> };

function corpus(): [string, string][] {
  const out: [string, string][] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.java')) out.push([relative(ROOT, p).replace(/\\/g, '/').replace(/\.java$/, ''), readFileSync(p, 'utf8')]);
    }
  };
  walk(ROOT);
  for (const e of examples) out.push([`examples/${e.slug}`, e.code]);
  return out.filter(([id, source]) => {
    if (!id.startsWith('compile-errors/')) return true;
    try { parseAst(source); return true; } catch { return false; }
  });
}

/** Every DynamicCall in a bound program. */
function dynamicCalls(x: unknown, found: string[] = [], seen = new WeakSet<object>()): string[] {
  if (!x || typeof x !== 'object' || seen.has(x)) return found;
  seen.add(x);
  const n = x as { kind?: string; name?: string; owner?: { name: string; isLibrary: boolean } };
  if (n.kind === 'DynamicCall') found.push(`${n.owner?.name ?? '?'}.${n.name}`);
  for (const [k, v] of Object.entries(x)) {
    if (['symbol', 'method', 'field', 'cls', 'local', 'ctor', 'type', 'owner', 'binding', 'elementSource', 'target'].includes(k) && v && typeof v === 'object' && !('kind' in v)) continue;
    if (Array.isArray(v)) v.forEach(i => dynamicCalls(i, found, seen));
    else dynamicCalls(v, found, seen);
  }
  return found;
}

/** Library methods that are dynamic for now: they take lambdas or are streams (#16), or clone/getClass (#15). */
const EXPECTED_DYNAMIC = /\.(stream|forEach|computeIfAbsent|merge|filter|map|mapToInt|collect|sum|count|chars|clone|getClass|getSimpleName|add)$/;

describe('the corpus', () => {
  const cases = corpus();

  // Known failures (known-failures.json) that are the binder's: valid programs it rejects, or a method the stubs lack.
  const BINDER_ISSUES = [103, 108, 109, 112];
  const waits = ([id]: [string, string]) => !id.startsWith('compile-errors/') && BINDER_ISSUES.includes(known.output[id]?.issues[0]);

  const bindsAsJavac = (id: string, source: string) => {
    const { diagnostics } = bind(source);
    const issues = known.output[id]?.issues ?? [];
    const errors = diagnostics.filter(d => d.kind === 'error').map(d => d.message.split('\n')[0]);
    const unsupported = diagnostics.filter(d => d.kind === 'unsupported');
    if (id.startsWith('compile-errors/')) {
      // javac rejects these; the binder reports what needs only types (#23 does flow analysis).
      return;
    }
    expect(errors).toEqual([]);
    // A declaration JavaTutor rejects is one whose case waits on inheritance or enums/records (#15, #16).
    if (unsupported.length) expect(issues.some(i => i === 15 || i === 16)).toBe(true);
    for (const call of dynamicCalls(bind(source).program)) expect(call).toMatch(EXPECTED_DYNAMIC);
  };
  it.each(cases.filter(c => !waits(c)))('%s binds as javac would', bindsAsJavac);
  it.fails.each(cases.filter(waits))('%s binds as javac would (a known failure)', bindsAsJavac);

  it('reports javac\'s error for the compile-error cases that need only types', () => {
    const errors = (id: string) => bind(cases.find(([c]) => c === id)![1]).diagnostics.map(d => d.message.split('\n')[0]);
    expect(errors('compile-errors/ce-lossy-conversion')).toEqual(['incompatible types: possible lossy conversion from double to int']);
    expect(errors('compile-errors/ce-string-minus')).toEqual(["bad operand types for binary operator '-'"]);
    expect(errors('compile-errors/ce-type-mismatch')).toEqual(['incompatible types: String cannot be converted to int']);
    expect(errors('compile-errors/ce-undeclared-var-late')).toEqual(['cannot find symbol']);
    expect(errors('compile-errors/ce-wrong-arg-count')).toEqual(['method add in class Main cannot be applied to given types;']);
  });
});

