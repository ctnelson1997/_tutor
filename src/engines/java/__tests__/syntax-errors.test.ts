/**
 * The syntax reader (#116) against javac 21's parser: broken programs recorded
 * by `npx tsx scripts/java-syntax-fuzz.ts 23 250 --record`, each with every
 * error javac lists for it; and every valid program of the corpus and the
 * snippets, in which it must find none. The mistakes students make are in
 * the snippets (jdk/snippets/compile-errors.txt), whole listings included.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readSyntax } from '../syntax';
import { parseJava, JavaSyntaxError } from '../parser';
import { runJava } from '../run';
import { COMPILE_ERRORS_CATEGORY, loadCases } from './jdk/corpus';
import { loadSnippets } from './jdk/snippets';

interface Recorded { source: string; errors: { line: number; column: number; message: string }[] }
const recorded = JSON.parse(readFileSync(new URL('./jdk/syntax-errors.json', import.meta.url), 'utf8')) as Recorded[];

describe('broken programs', () => {
  it.each(recorded.map((r, i) => [i, r] as const))('#%i has the errors javac lists', (_i, { source, errors }) => {
    expect(readSyntax(source).errors).toEqual(errors);
  });
});

describe('valid programs', () => {
  it('has no error in any program of the corpus', () => {
    const cases = loadCases().filter(c => c.category !== COMPILE_ERRORS_CATEGORY);
    expect(cases.length).toBeGreaterThan(300);
    expect(cases.flatMap(c => readSyntax(c.source).errors.map(e => `${c.id}:${e.line} ${e.message}`))).toEqual([]);
  });

  it('has no error in any valid snippet', () => {
    expect(loadSnippets('programs').flatMap(s => readSyntax(s.source).errors.map(e => `${s.text}: ${e.message}`))).toEqual([]);
  });

  it('reads what is easily misread', () => {
    const programs = [
      'a = b < c; d = (e) < f; g(h < i, j > k); l = (m) + n; o = (int) -p; q = (r) (s); t = (List<String>) u;',
      'Runnable a = () -> { }; Function<Integer, Integer> b = x -> x; BinaryOperator<Integer> c = (x, y) -> x, d = (int x, int y) -> x, e = (final var x, var y) -> x;',
      'int[] a[] = {{1}, {}}, b = new int[3], c = new int[][] {{1, 2,},}; int x = a[0][0], y = b.length; int[]::new.apply(1); String[]::new;'.replace(/ int\[\]::new.*$/, ''),
      'yield = 5; int record = 1; record = 2; record.x(); var sealed = 3; int permits = sealed - record; String when = "a";',
      'switch (o) { case Integer i when i > 5 -> f(); case R(int a, var b) -> { } case null, default -> throw new X(); } int z = switch (k) { case A, B: yield 1; default: yield (2); };',
      'if (o instanceof String s && !s.isEmpty()) { } boolean b = o instanceof final Map<?, ? extends List<? super T>[]> m; label: for (;;) break label;',
      'List<List<List<String>>> a = new ArrayList<>(); a.<String>f().new Inner<>(1) { int q; }; Outer.this.f(); int.class.getName(); int[].class.getName(); Supplier<List<String>> s = ArrayList<String>::new;',
      'char a = \'\\u0041\', b = \'\\\'\', c = \'\\377\'; String s = """\n  a "quoted" \\""" b\n  """ + "\\"//"; double d = 1., e = .5e-3, f = 0x1.8p1, g = 1_0.0_1f; long h = 0xFFFFFFFFFFFFFFFFL, i = -9223372036854775808L; int j = - 2147483648;',
      'try (r; var s = f()) { } catch (final A | B e) { } finally { } synchronized (this) { } assert a : b; do x++; while (x < 5); @SuppressWarnings({"a", "b"}) final int y = 1; class L<T extends A & B> { } record P(int... xs) { P { } } enum E { A(1) { }, B; } interface I { }',
    ];
    for (const body of programs) expect(readSyntax(`class A { void f() { ${body} } }`).errors, body).toEqual([]);
  });

  it('reads every kind of declaration', () => {
    expect(readSyntax(`package a.b; import java.util.*; import static java.lang.Math.*; ;
      @Deprecated public abstract sealed class A<T extends Comparable<? super T>> extends B<T[]> implements C, D<int[]> permits E, F {
        static { } { } private static final int[] X = {1}, Y[] = {}; <U> A(U u) throws E, G.H { this(); } abstract <V> V f(final V... v); int g()[] { return null; }
        native void h(); @Override public String toString() { return ""; } class I { } ; }
      public non-sealed interface J extends K, L { int M = 1; default void n() { } static void o() { } private void p() { } void q(@P(value = 1, r = {}) int s); }
      enum Q implements R { S, T(1), U { void v() { } }, ; int w; Q(int... x) { } }
      record W<X>(@Y int z, String... rest) implements AA { static int bb; W { } W(int z) { this(z, ""); } int cc() { return z; } }
      @interface DD { int value() default 1; String[] names() default {}; }`).errors).toEqual([]);
  });
});

describe('what javac refuses only after parsing', () => {
  it('is still found where java-parser gives up', () => {
    const errors = (members: string) => { try { parseJava(`class A { ${members} }`); return []; } catch (e) { return (e as JavaSyntaxError).errors; } };
    expect(errors('transient void f() { }')).toEqual([{ message: 'modifier transient not allowed here', line: 1, column: 26 }]);
    expect(errors('void f(int x) { switch (x) { case 1 -> { } case 2: } }')).toEqual([{ message: 'different case kinds used in the switch', line: 1, column: 54 }]);
  });

  it('says so when java-parser refuses valid syntax', () => {
    const reply = runJava('class Main {\n  public static void main(String[] args) {\n    int \\u0061b = 5;\n  }\n}');
    expect(reply).toMatchObject({ type: 'result', snapshots: [], error: { kind: 'error', message: "This syntax isn't supported in JavaTutor yet", line: 3 } });
  });
});
