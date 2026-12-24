/**
 * #75's library methods, through runJava, for what the JDK corpus
 * (extra/library-statics, -strings, -collections, -streams, whose output is
 * JDK 21's) can't check: a JDK method JavaTutor lacks says so by name, never
 * "Unknown method"; a reversed() view is read live and refuses changes with a
 * message; and the state JavaTutor keeps for StringBuilder's capacity,
 * Random's next Gaussian and a Scanner's delimiter isn't drawn.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { runJava } from '../run';
import { library } from '../semantic/binder';
import { JDK_METHODS } from '../semantic/jdkMembers';
import type { ClassSymbol } from '../semantic/symbols';
import type { ExecutionSnapshot, HeapObject, RunError } from '../../../types/snapshot';

const program = (body: string) => `import java.util.*;
import java.util.stream.*;
public class Main {
  public static void main(String[] args) {
${body}
  }
}`;

function run(body: string): { last: ExecutionSnapshot; error?: RunError } {
  const reply = runJava(program(body), '');
  if (reply.type !== 'result') throw new Error(reply.message);
  return { last: reply.snapshots.at(-1)!, error: reply.error };
}

/** The heap object a frame variable of the last step refers to. */
function drawn(last: ExecutionSnapshot, name: string): HeapObject {
  const v = last.callStack.flatMap(f => f.variables).find(x => x.name === name)!.value;
  return last.heap.find(h => v.type === 'ref' && h.id === v.heapId)!;
}

describe('a JDK method JavaTutor lacks (#75)', () => {
  it.each([
    ['a static method', 'System.out.println(Math.fma(2.0, 3.0, 1.0));', "Math.fma() isn't supported in JavaTutor yet"],
    ['a String method', 'System.out.println("a".translateEscapes());', "String.translateEscapes() isn't supported in JavaTutor yet"],
    ['a stream method', 'System.out.println(IntStream.of(1).mapMulti((x, to) -> to.accept(x)).sum());', "IntStream.mapMulti() isn't supported in JavaTutor yet"],
    ['a collection method', 'List<Integer> l = new ArrayList<>(List.of(1));\n    System.out.println(l.reversed().subList(0, 1));', "ArrayList.subList() isn't supported in JavaTutor yet"],
  ])('names %s and says it isn\'t supported, never "Unknown method"', (_, body, message) => {
    const { error } = run(body);
    expect(error?.kind).toBe('error');
    expect(error?.message).toBe(message);
    expect(error?.line).toBe(body.split('\n').length + 4);
    expect(error?.message).not.toContain('Unknown method');
  });
});

describe('reversed() views (#75)', () => {
  it('show the collection backwards as it is now', () => {
    const { last, error } = run(`List<Integer> l = new ArrayList<>(List.of(1, 2));
    List<Integer> r = l.reversed();
    l.add(3);
    System.out.println(r + " " + r.get(0));`);
    expect(error).toBeUndefined();
    expect(last.stdout).toEqual(['[3, 2, 1] 3']);
    expect(drawn(last, 'r').properties.map(p => p.value)).toEqual([3, 2, 1].map(n => expect.objectContaining({ value: n })));
  });

  it('refuse changes with a message instead of missing them', () => {
    for (const change of ['r.add(9);', 'r.set(0, 9);', 'r.clear();', 'm.reversed().put("b", 2);']) {
      const { error } = run(`List<Integer> l = new ArrayList<>(List.of(1, 2));
    List<Integer> r = l.reversed();
    LinkedHashMap<String, Integer> m = new LinkedHashMap<>();
    ${change}`);
      expect(error?.message, change).toBe("Changing a collection through its reversed() view isn't supported in JavaTutor yet");
      expect(error?.line, change).toBe(8);
    }
  });
});

describe('state JavaTutor keeps but Java hides (#75)', () => {
  it("draws a StringBuilder with its text, not its capacity", () => {
    const { last } = run(`StringBuilder sb = new StringBuilder("ab");
    sb.append("x".repeat(20));
    int c = sb.capacity();`);
    expect(drawn(last, 'sb').properties.map(p => p.key)).toEqual(['value']);
    expect(last.callStack.flatMap(f => f.variables).find(v => v.name === 'c')!.value).toMatchObject({ value: 38 });
  });

  it("draws a Random with its seed, not the Gaussian it keeps for next time", () => {
    const { last } = run(`Random r = new Random(42);
    double g = r.nextGaussian();`);
    expect(drawn(last, 'r').properties.map(p => p.key)).toEqual(['seed']);
  });

  it("draws a Scanner with what it has left, whatever its delimiter", () => {
    const { last } = run(`Scanner sc = new Scanner("a,b,c").useDelimiter(",");
    String first = sc.next();`);
    expect(drawn(last, 'sc').properties).toEqual([{ key: 'remaining', value: expect.objectContaining({ value: ',b,c' }) }]);
  });

  it('draws a StackTraceElement with the fields Java gives it', () => {
    const { last } = run(`StackTraceElement top = new RuntimeException().getStackTrace()[0];`);
    expect(drawn(last, 'top').properties.map(p => [p.key, p.value.type === 'string' || p.value.type === 'number' ? p.value.value : p.value.type]))
      .toEqual([['declaringClass', 'Main'], ['methodName', 'main'], ['fileName', 'Main.java'], ['lineNumber', 5]]);
  });
});

describe('numbers as objects (#118)', () => {
  it('draw a BigInteger, a BigDecimal and a MathContext as their text', () => {
    const { last } = run(`java.math.BigInteger n = java.math.BigInteger.TWO.pow(70);
    java.math.BigDecimal d = new java.math.BigDecimal("2.50");
    java.math.MathContext mc = java.math.MathContext.DECIMAL32;
    java.math.RoundingMode up = java.math.RoundingMode.UP;`);
    expect(['n', 'd', 'mc'].map(v => { const h = drawn(last, v); return [h.objectType, h.label, h.properties]; })).toEqual([
      ['value', 'BigInteger 1180591620717411303424', []], ['value', 'BigDecimal 2.50', []], ['value', 'MathContext precision=7 roundingMode=HALF_EVEN', []],
    ]);
    expect(drawn(last, 'up').label).toBe('RoundingMode.UP');
  });

  it('draw a DecimalFormat with its pattern and an AtomicInteger with its value', () => {
    const { last } = run(`java.text.DecimalFormat f = new java.text.DecimalFormat("$0.00");
    java.util.concurrent.atomic.AtomicInteger i = new java.util.concurrent.atomic.AtomicInteger(3);
    i.incrementAndGet();`);
    expect(drawn(last, 'f').properties.map(p => (p.value as { value: unknown }).value)).toEqual(['$#0.00', 'HALF_EVEN']);
    expect(drawn(last, 'i').properties).toEqual([{ key: 'value', value: { type: 'number', value: 4 } }]);
  });

  it('read a constant as the same object each time', () => {
    const { last } = run('System.out.println((java.math.BigInteger.TEN == java.math.BigInteger.TEN) + " " + (java.math.RoundingMode.valueOf("UP") == java.math.RoundingMode.UP));');
    expect(last.stdout).toEqual(['true true']);
  });
});

describe('a Matcher (#118)', () => {
  const matcher = (body: string) => {
    const reply = runJava(`import java.util.regex.*;\npublic class Main {\n  public static void main(String[] args) {\n    ${body}\n  }\n}`);
    if (reply.type !== 'result') throw new Error(reply.message);
    return reply.snapshots.map(s => {
      const v = s.callStack.at(-1)!.variables.find(x => x.name === 'm')?.value;
      const card = v?.type === 'ref' ? s.heap.find(h => h.id === v.heapId) : undefined;
      return card && Object.fromEntries(card.properties.map(p => [p.key, p.value.type === 'ref' ? '#' : p.value.value]));
    });
  };

  it('shows its pattern, its text and, after each find(), the match with its groups', () => {
    const steps = matcher(`Matcher m = Pattern.compile("(\\\\w)(\\\\d)?").matcher("a1 b");
    m.find();
    m.find();
    m.find();
    m.reset("c");`).filter(Boolean);
    const start = { pattern: '(\\w)(\\d)?', text: 'a1 b' };
    expect(steps).toEqual([
      start,
      { ...start, 'group()': 'a1', 'group(1)': 'a', 'group(2)': '1', 'start()': 0, 'end()': 2 },
      { ...start, 'group()': 'b', 'group(1)': 'b', 'group(2)': null, 'start()': 3, 'end()': 4 },
      start,
      { ...start, text: 'c' },
    ]);
  });

  it('has the flags of a pattern as Java has them, and refuses one there is none of', () => {
    const { last, error } = run('System.out.println(java.util.regex.Pattern.compile("(?i)a", 8).flags());\n    java.util.regex.Pattern.compile("a", 4096);');
    expect(last.stdout).toEqual(['10']);
    expect(error?.message).toContain('IllegalArgumentException: Unknown flag 0x1000');
  });
});

describe('dates and times (#118)', () => {
  it('are drawn as their text, a formatter with its pattern', () => {
    const { last } = run(`    java.time.LocalDate d = java.time.LocalDate.of(2024, 2, 28);
    java.time.LocalDateTime n = d.atTime(9, 5);
    java.time.Duration t = java.time.Duration.ofMinutes(90);
    java.time.format.DateTimeFormatter f = java.time.format.DateTimeFormatter.ofPattern("d MMM");
    java.time.DayOfWeek w = d.getDayOfWeek();
    java.time.temporal.TemporalAdjuster a = java.time.temporal.TemporalAdjusters.next(w);`);
    expect(['d', 'n', 't', 'f', 'w', 'a'].map(name => drawn(last, name)).map(o => [o.objectType, o.label])).toEqual([
      ['value', 'LocalDate 2024-02-28'], ['value', 'LocalDateTime 2024-02-28T09:05'], ['value', 'Duration PT1H30M'], ['value', 'DateTimeFormatter d MMM'],
      ['object', 'DayOfWeek.WEDNESDAY'], ['object', 'TemporalAdjuster'],
    ]);
    expect(drawn(last, 'a').properties.map(p => p.key)).toEqual(['kind', 'day']);
  });

  it("are the browser's clock, where a program asks for now", () => {
    vi.useFakeTimers({ now: new Date(2025, 5, 7, 8, 9, 10, 11), toFake: ['Date'] });
    try {
      const { last } = run('    System.out.println(java.time.LocalDateTime.now() + " " + java.time.LocalDate.now() + " " + java.time.Year.now() + " " + java.time.Instant.now().toEpochMilli() + " " + System.currentTimeMillis());');
      const now = new Date(2025, 5, 7, 8, 9, 10, 11).getTime();
      expect(last.stdout).toEqual([`2025-06-07T08:09:10.011 2025-06-07 2025 ${now} ${now}`]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuse what they do not have: time zones, and a pattern letter Java has and JavaTutor lacks', () => {
    expect(run('    java.time.ZonedDateTime z = java.time.ZonedDateTime.now();').error?.message).toBe("The ZonedDateTime class isn't supported in JavaTutor yet");
    expect(run('    java.time.LocalDate d = java.time.LocalDate.now(java.time.ZoneId.of("UTC"));').error?.message).toContain("isn't supported in JavaTutor yet");
    expect(run('    java.time.format.DateTimeFormatter.ofPattern("h B");').error?.message).toBe("The pattern letter B isn't supported in JavaTutor yet");
  });
});

describe('the stubs and the stdlib', () => {
  // JDK methods without a stub whose name is a `case` of the stdlib, for another class: each stops as unsupported.
  const NOT_IMPLEMENTED: Record<string, string> = {
    'java.lang.Class': 'describeConstable getDeclaringClass',
    'java.lang.Enum': 'describeConstable valueOf',
    'java.lang.CharSequence': 'compare',
    'java.lang.StringBuilder': 'codePointBefore codePointCount offsetByCodePoints',
    'java.lang.StringBuffer': 'codePointBefore codePointCount offsetByCodePoints',
    'java.lang.Integer': 'describeConstable',
    'java.lang.Long': 'describeConstable getLong',
    'java.lang.Short': 'decode describeConstable reverseBytes',
    'java.lang.Byte': 'decode describeConstable',
    'java.lang.Double': 'describeConstable',
    'java.lang.Float': 'describeConstable',
    'java.lang.Boolean': 'describeConstable',
    'java.lang.Character': 'codePointAt codePointBefore codePointCount describeConstable getName offsetByCodePoints reverseBytes',
    'java.lang.Readable': 'read',
    'java.lang.Runtime': 'exit gc version',
    'java.lang.Thread$State': 'describeConstable',
    'java.lang.System': 'console',
    'java.io.InputStream': 'mark markSupported reset',
    'java.io.ByteArrayInputStream': 'mark markSupported reset',
    'java.io.PrintStream': 'writeBytes',
    'java.nio.charset.Charset': 'contains decode isSupported',
    'java.time.DayOfWeek': 'describeConstable range',
    'java.time.Duration': 'get',
    'java.time.Instant': 'range',
    'java.time.LocalDate': 'range',
    'java.time.LocalDateTime': 'range',
    'java.time.LocalTime': 'range',
    'java.time.Month': 'describeConstable range',
    'java.time.Period': 'get',
    'java.time.Year': 'range',
    'java.time.YearMonth': 'range',
    'java.time.chrono.ChronoLocalDate': 'atTime range',
    'java.time.chrono.ChronoLocalDateTime': 'range',
    'java.time.chrono.ChronoPeriod': 'between get',
    'java.time.format.DateTimeFormatter': 'parse',
    'java.time.format.FormatStyle': 'describeConstable',
    'java.time.format.ResolverStyle': 'describeConstable',
    'java.time.format.TextStyle': 'describeConstable',
    'java.time.temporal.ChronoField': 'adjustInto describeConstable getDisplayName range',
    'java.time.temporal.ChronoUnit': 'addTo describeConstable',
    'java.time.temporal.Temporal': 'range',
    'java.time.temporal.TemporalAccessor': 'range',
    'java.time.temporal.TemporalAmount': 'get',
    'java.time.temporal.TemporalField': 'adjustInto getDisplayName range',
    'java.time.temporal.TemporalUnit': 'addTo',
    'java.util.Map$Entry': 'copyOf',
    'java.util.IllegalFormatPrecisionException': 'getPrecision',
    'java.math.RoundingMode': 'describeConstable',
    'java.util.concurrent.TimeUnit': 'describeConstable of',
    'java.util.Arrays': 'compareUnsigned spliterator',
    'java.util.stream.Stream': 'spliterator',
    'java.util.stream.IntStream': 'spliterator',
    'java.util.stream.LongStream': 'spliterator',
    'java.util.stream.DoubleStream': 'spliterator',
    'java.util.StringTokenizer': 'asIterator',
    'java.util.Objects': 'deepEquals',
    'java.util.Scanner': 'reset',
    'java.util.Locale': 'filter getDisplayName of',
    'java.util.stream.Collector': 'of',
  };

  /** Each library class's JDK methods the stubs lack, though some stdlib code handles a method of that name. */
  function undeclared(): Record<string, string> {
    const engine = fileURLToPath(new URL('..', import.meta.url));
    const files = [...readdirSync(join(engine, 'stdlib')).map(f => join(engine, 'stdlib', f)), join(engine, 'eval', 'evaluator.ts')];
    const handled = new Set(files.flatMap(f => [...readFileSync(f, 'utf8').matchAll(/(?:case|===) '(\w+)'/g)].map(m => m[1])));
    const lib = library();
    const out: Record<string, string> = {};
    const visit = (cls: ClassSymbol, binary: string) => {
      const declared = new Set<string>();
      const supers = [cls, lib.byName('Object')!];
      for (const c of supers) {
        for (const name of c.methods.keys()) declared.add(name);
        for (const s of [c.superclass, ...c.interfaces]) if (s && !supers.includes(s.symbol)) supers.push(s.symbol);
      }
      const missing = (JDK_METHODS[binary] ?? '').split(' ').filter(name => !declared.has(name) && handled.has(name));
      if (missing.length) out[binary] = missing.join(' ');
      for (const [name, member] of cls.memberTypes) visit(member, `${binary}$${name}`);
    };
    for (const [pkg, classes] of lib.packages) for (const cls of classes.values()) if (!cls.outer) visit(cls, `${pkg}.${cls.name}`);
    return out;
  }

  it('declare every method the stdlib implements (#108): one missing is typed dynamically, and so is all that is called on its result', () => {
    expect(undeclared()).toEqual(NOT_IMPLEMENTED);
  });
});
