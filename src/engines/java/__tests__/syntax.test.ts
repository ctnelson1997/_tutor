/**
 * Java syntax coverage (#6): every construct the interpreter meets either runs
 * the way Java runs it or stops the program with a message that names the
 * construct and its line. Nothing is skipped silently.
 *
 * Programs whose output matters are also in the JDK differential corpus (e.g.
 * core/switch-forms, core/try-resources-order, oop/static-init-lazy-order);
 * these tests pin down the exact rejection messages and what the steps show
 * (scopes, frames), which the corpus doesn't check. Expected outputs here were
 * checked against real `java` (JDK 21).
 */
import { describe, it, expect } from 'vitest';
import { parseJava } from '../parser';
import { JavaInterpreter } from '../interpreter';
import { UnsupportedFeatureError } from '../errors';
import type { ExecutionSnapshot, StackFrame } from '../../../types/snapshot';

function execute(source: string): { snapshots: ExecutionSnapshot[]; stdout: string; error?: string } {
  const result = new JavaInterpreter().execute(parseJava(source));
  return { ...result, stdout: result.snapshots.at(-1)?.stdout.join('\n') ?? '' };
}

/** A class Main with `body` as main's body and `members` after main. */
function program(body: string, members = ''): string {
  return `public class Main {
  public static void main(String[] args) {
    ${body}
  }
${members}
}`;
}

/** Names of the variables in each frame of a step, e.g. "main(o) if(s)". */
/** Each frame as `name(variables)`, `this` first if the frame has one. */
function frames(snapshot: ExecutionSnapshot): string {
  return snapshot.callStack.map((f: StackFrame) => `${f.name}(${[...(f.thisArg ? ['this'] : []), ...f.variables.map(v => v.name)].join(',')})`).join(' ');
}

function stepsAt(result: { snapshots: ExecutionSnapshot[] }, line: number): ExecutionSnapshot[] {
  return result.snapshots.filter(s => s.line === line);
}

describe('unsupported constructs stop the program with a clear message', () => {
  it.each([
    ['a lambda passed to a library method JavaTutor lacks', program('java.util.List<String> l = new java.util.ArrayList<>();\n    l.stream().mapMulti((s, sink) -> {});'), "Line 4: Stream.mapMulti() isn't supported in JavaTutor yet"],
    ['a lambda for a class JavaTutor lacks', program('java.awt.event.ActionListener c = e -> System.out.println(5);'), "Line 3: The ActionListener class isn't supported in JavaTutor yet"],
    ['an anonymous subclass of a library class that isn\'t a collection', program('Object o = new java.util.StringTokenizer("a b") { };'), "Line 3: Anonymous subclasses of library classes (StringTokenizer) aren't supported in JavaTutor yet"],
    ['extending a library class that isn\'t a collection', program('', '  static class Words extends java.util.StringTokenizer { Words() { super("a b"); } }'), "Line 5: Inheritance (class Words extends StringTokenizer) isn't supported in JavaTutor yet"],
    ['extending a library class', program('', '  static class Worker extends java.util.TimerTask { public void run() {} }'), "Line 5: Inheritance (class Worker extends TimerTask) isn't supported in JavaTutor yet"],
    ['an annotation type', program('') + '\n@interface Tag {}', "Line 7: Annotation types (@interface) aren't supported in JavaTutor yet"],
    ['a library class JavaTutor lacks', program('java.util.Timer t = new java.util.Timer();'), "Line 3: The Timer class isn't supported in JavaTutor yet"],
    ['two nested classes with one name', 'public class Main {\n  static class A { static class Node {} }\n  static class B { static class Node {} }\n  public static void main(String[] args) {}\n}', "Line 3: Two classes named Node aren't supported in JavaTutor yet"],
  ])('rejects %s', (_name, source, message) => {
    expect(execute(source).error).toBe(message);
  });

  it('rejects methods outside a class with javac 21\'s error, a preview feature there (#74)', () => {
    expect(() => execute('void main() { System.out.println("x"); }')).toThrow('Line 1: unnamed classes are a preview feature and are disabled by default.\n  (use --enable-preview to enable unnamed classes)');
  });

  it('rejects a declaration before running anything, and an expression only when it is reached', () => {
    const declaration = execute(program('System.out.println("before");', '  @interface Tag {}'));
    expect(declaration.snapshots).toHaveLength(0);
    const expression = execute(program('System.out.println("before");\n    double d = Math.fma(1, 2, 3);'));
    expect(expression.stdout).toBe('before');
    expect(expression.error).toContain("Line 4: Math.fma() isn't supported");
  });

  it("doesn't run finally blocks when the program stops on an unsupported construct", () => {
    const result = execute(program('try {\n      double d = Math.fma(1, 2, 3);\n    } finally {\n      System.out.println("finally");\n    }'));
    expect(result.error).toContain('Math.fma()');
    expect(result.stdout).toBe('');
  });

  it('builds messages with the right verb', () => {
    expect(new UnsupportedFeatureError('Enums', 3).message).toBe("Line 3: Enums aren't supported in JavaTutor yet");
    expect(new UnsupportedFeatureError('Qualified this (Outer.this)', 7, true).message).toBe("Line 7: Qualified this (Outer.this) isn't supported in JavaTutor yet");
    expect(new UnsupportedFeatureError('Records', 1).construct).toBe('Records');
  });
});

describe('what the steps show', () => {
  it('scopes an instanceof pattern variable to its if statement', () => {
    const result = execute(program(`Object o = "hi";
    if (o instanceof String s) {
      System.out.println(s.length());
    }
    System.out.println("after");`));
    expect(frames(stepsAt(result, 5)[0])).toBe('main(o) if(s)');
    expect(frames(stepsAt(result, 7)[0])).toBe('main(o)');
  });

  it("shows a record pattern's variables once the whole pattern matches (#118)", () => {
    const result = execute(program(`Object o = new Line(new Point(1, 2), null);
    if (o instanceof Line(Point(int x, int y), Point(int u, int v))) {
      System.out.println("both");
    } else if (o instanceof Line(Point(var x, var y), Point end)) {
      System.out.println(x + y);
    }
    String s = switch (o) {
      case Line(Point p, var q) when q != null -> "to " + q;
      case Line(Point(int x, int y), var z) -> {
        String t = "from " + x;
        yield t;
      }
      default -> "?";
    };
    System.out.println(s);`, '  record Point(int x, int y) {}\n  record Line(Point a, Point b) {}'));
    expect(result.error).toBeUndefined();
    expect(result.stdout).toBe('3\nfrom 1');
    // A record pattern that fails leaves nothing behind, whatever part of it matched.
    expect(frames(stepsAt(result, 7)[0])).toBe('main(o) if(x,y,end)');
    // Nor does a label whose guard is false.
    expect(frames(stepsAt(result, 12)[0])).toBe('main(o) switch(x,y,z)');
    expect(frames(stepsAt(result, 17)[0])).toBe('main(o,s)');
  });

  it('keeps a pattern variable where it has matched, and only there (JLS §6.3)', () => {
    const result = execute(program(`Object a = "x", b = "y";
    boolean both = a instanceof String s && b instanceof String t && s.equals(t);
    System.out.println(both);
    if (!(a instanceof String s) || !(b instanceof String t)) {
      return;
    }
    System.out.println(s + t);
    while (a instanceof String u && u.length() < 3) {
      a = u + "x";
    }
    while (!(b instanceof Integer n)) {
      b = 5;
    }
    System.out.println(a + " " + n);`));
    expect(result.stdout).toBe('false\nxy\nxxx 5');
    expect(frames(stepsAt(result, 5)[0])).toBe('main(a,b,both)');
    expect(frames(stepsAt(result, 9)[0])).toBe('main(a,b,both,s,t)');
    expect(frames(stepsAt(result, 11)[0])).toBe('main(a,b,both,s,t) while(u)');
    expect(frames(stepsAt(result, 13)[0])).toBe('main(a,b,both,s,t)');
    expect(frames(stepsAt(result, 16)[0])).toBe('main(a,b,both,s,t,n)');
  });

  it("runs an interface's default method through X.super in a frame named after it (#118)", () => {
    const result = execute(program('System.out.println(new C().hi());', '  interface G { default String hi() {\n    return "hi"; } }\n  static class C implements G { public String hi() {\n    return G.super.hi() + "!"; } }'));
    expect(result.stdout).toBe('hi!');
    expect(frames(stepsAt(result, 6)[0])).toBe('main() hi(this) G.hi(this)');
  });

  it('keeps a negated pattern variable after an if whose branch returns', () => {
    const result = execute(program('show("text");', `  static void show(Object o) {
    if (!(o instanceof String s)) return;
    System.out.println(s);
  }`));
    expect(result.stdout).toBe('text');
    expect(frames(stepsAt(result, 7)[0])).toBe('main() show(o,s)');
  });

  it('scopes locals declared in a switch block to the switch', () => {
    const result = execute(program(`int x = 1;
    switch (x) {
      case 1:
        int inside = 10;
        System.out.println(inside);
    }
    System.out.println("after");`));
    expect(frames(stepsAt(result, 7)[0])).toBe('main(x) switch(inside)');
    expect(frames(stepsAt(result, 9)[0])).toBe('main(x)');
  });

  it('runs static initializers in a <clinit> frame, lazily for a class other than the entry class', () => {
    const source = `public class Main {
  static int[] squares = new int[3];
  static { for (int i = 0; i < 3; i++) squares[i] = i * i; }
  static class Later {
    static int value;
    static { value = 7; }
  }
  public static void main(String[] args) {
    System.out.println(squares[2]);
    System.out.println(Later.value);
  }
}`;
    const result = execute(source);
    expect(result.stdout).toBe('4\n7');
    expect(frames(result.snapshots[0])).toBe('Static fields(Main.squares) <clinit>()');
    expect(frames(stepsAt(result, 3)[0])).toBe('Static fields(Main.squares) <clinit>() for(i)');
    // Later's static field appears once Later is initialized, at its first use.
    expect(frames(stepsAt(result, 6)[0])).toBe('Static fields(Main.squares,Later.value) main() <clinit>()');
  });

  it("runs instance initializers in the constructor's frame, without its parameters", () => {
    const source = program('Box b = new Box(2);\n    System.out.println(b.size);', `  static class Box {
    int size;
    { size = 5; }
    Box(int extra) { size += extra; }
  }`);
    const result = execute(source);
    expect(result.stdout).toBe('7');
    expect(frames(stepsAt(result, 8)[0])).toBe('main() Box(this)');
    expect(frames(stepsAt(result, 9)[0])).toBe('main() Box(this,extra)');
  });

  it('shows a constructor called with this(…) as its own frame', () => {
    const source = program('new Point();', `  static class Point {
    int x;
    Point() { this(4); }
    Point(int x) { this.x = x; }
  }`);
    const result = execute(source);
    expect(frames(stepsAt(result, 8)[0])).toBe('main() Point(this) Point(this,x)');
  });

  it("binds main's args only when main uses it", () => {
    const unused = execute(program('System.out.println("hi");'));
    expect(unused.snapshots.every(s => s.callStack[0].variables.length === 0)).toBe(true);
    const used = execute(program('System.out.println(args.length);'));
    const args = used.snapshots[0].callStack[0].variables.find(v => v.name === 'args');
    expect(args?.value.type).toBe('ref');
    const array = used.snapshots[0].heap.find(h => args?.value.type === 'ref' && h.id === args.value.heapId);
    expect(array).toMatchObject({ objectType: 'array', label: 'String[]', properties: [] });
  });

  it('leaves no loop scopes behind after a labeled break', () => {
    const result = execute(program(`outer:
    for (int i = 0; i < 3; i++) {
      for (int j = 0; j < 3; j++) {
        if (j == 1) break outer;
      }
    }
    System.out.println("done");`));
    expect(frames(stepsAt(result, 9)[0])).toBe('main()');
  });

  it('shows try-with-resources variables only inside the try block', () => {
    const result = execute(program(`try (java.util.Scanner sc = new java.util.Scanner("5")) {
      System.out.println(sc.nextInt());
    } finally {
      System.out.println("finally");
    }`));
    expect(frames(stepsAt(result, 4)[0])).toBe('main() try(sc)');
    expect(frames(stepsAt(result, 6)[0])).toBe('main()');
  });

  it('gives a step to an assert without evaluating it', () => {
    const result = execute(program('assert 1 / 0 == 0;\n    System.out.println("ok");'));
    expect(result.error).toBeUndefined();
    expect(stepsAt(result, 3)).toHaveLength(1);
  });
});

describe('class initialization happens where Java does it', () => {
  const source = `public class Main {
  static int log(String s) { System.out.println(s); return 1; }
  static class Helper {
    static { log("Helper init"); }
    Helper(int x) { log("Helper ctor"); }
  }
  static class Target {
    static int x;
    static { log("Target init"); }
  }
  static class Self {
    static int a = Self.b + 1;
    static int b = 5;
  }
  public static void main(String[] args) {
    new Helper(log("argument"));
    Target.x = log("right-hand side");
    System.out.println(Target.x);
    System.out.println(Self.a + " " + Self.b);
  }
}`;

  it('initializes a class before new evaluates its arguments, and after the right-hand side of a static field assignment', () => {
    const result = execute(source);
    expect(result.error).toBeUndefined();
    // A static field read while its class initializes still has its default value (b is 0 when a is computed).
    expect(result.stdout).toBe('Helper init\nargument\nHelper ctor\nright-hand side\nTarget init\n1\n1 5');
  });
});

describe('library gaps say what JavaTutor lacks, never a javac error on valid code (#71)', () => {
  const run = (body: string, imports = '') => new JavaInterpreter().execute(parseJava(`import java.util.*;\n${imports}\npublic class Main {\n  public static void main(String[] args) {\n    ${body}\n  }\n}`));

  it('lets a catch for a checked exception stand around a call JavaTutor can\'t see the throws of', () => {
    expect(run('try { new java.util.concurrent.CyclicBarrier(1).await(); } catch (InterruptedException e) {}').error).toBe("Line 5: The CyclicBarrier class isn't supported in JavaTutor yet");
    expect(run('java.io.FileReader fr = new java.io.FileReader("in.txt"); try { fr.read(); } catch (java.io.IOException e) {}').error).toBe("Line 5: The FileReader class isn't supported in JavaTutor yet");
  });

  it("names a JDK overload the stubs lack as unsupported, and keeps javac's errors for calls no JDK overload takes", () => {
    expect(run('System.out.println(new Random(1).nextGaussian(0, 2));').error).toBe("Line 5: Random.nextGaussian(double, double) isn't supported in JavaTutor yet");
    expect(run('System.out.println(Math.sqrt("x"));').failure?.kind).toBe('compile');
    expect(run('String[] p = "a,b".split(1);').failure?.kind).toBe('compile');
    // Collections.sort(List<S>) is the stubs' own overload: its bound is javac's error (#62), not a gap.
    expect(run('List<Object> l = new ArrayList<>(); Collections.sort(l);').failure?.kind).toBe('compile');
  });

  it('names a class JavaTutor lacks, also through a field or its package', () => {
    expect(run('System.out.println(java.awt.Color.RED);').error).toBe("Line 5: The Color class isn't supported in JavaTutor yet");
    expect(run('System.out.println(Color.RED);', 'import java.awt.Color;').error).toBe("Line 5: The Color class isn't supported in JavaTutor yet");
    expect(run('MessageFormat f = new MessageFormat("{0}");', 'import java.text.MessageFormat;').error).toContain("MessageFormat class isn't supported in JavaTutor yet");
    // A lambda for one is no value to go on with (it was null).
    expect(run('java.util.concurrent.ForkJoinPool.ForkJoinWorkerThreadFactory f = p -> null; System.out.println(f);').error).toContain("isn't supported in JavaTutor yet");
  });

  it("doesn't guess whether an object is of a class JavaTutor lacks (#118)", () => {
    expect(run('Object o = "x"; System.out.println(o instanceof java.awt.Color);').error).toBe("Line 5: The Color class isn't supported in JavaTutor yet");
    expect(run('Object o = "x"; java.awt.Color c = (java.awt.Color) o;').error).toBe("Line 5: The Color class isn't supported in JavaTutor yet");
    expect(run('Object o = "x"; System.out.println(switch (o) { case java.awt.Color c -> 1; default -> 2; });').error).toBe("Line 5: The Color class isn't supported in JavaTutor yet");
    // AbstractList isn't there to extend, but which of the library's objects are one is known.
    const known = run('Object o = new ArrayList<Integer>(); System.out.println((o instanceof AbstractList) + " " + (List.of(1) instanceof AbstractList) + " " + ((Object) "x" instanceof AbstractList));');
    expect(known.error).toBeUndefined();
    expect(known.snapshots.at(-1)!.stdout).toEqual(['true false false']);
  });

  it('runs the overloads courses use: Character by code point, nextInt(origin, bound), toArray(String[]::new), orElseThrow(supplier), StringTokenizer', () => {
    const result = run(`System.out.println(Character.isLetter(97) + " " + Character.toUpperCase(97) + " " + Character.toString(65) + " " + Character.valueOf('z') + " " + Character.toString('q'));
    Random r = new Random(7);
    StringBuilder sb = new StringBuilder();
    for (int i = 0; i < 6; i++) sb.append(r.nextInt(-5, 3)).append(' ');
    System.out.println(sb.toString().trim() + " " + List.of("a", "b").toArray(String[]::new).length);
    try { Optional.empty().orElseThrow(() -> new IllegalStateException("none")); } catch (IllegalStateException e) { System.out.println(e.getMessage()); }
    StringTokenizer st = new StringTokenizer("x=1;y=2", "=;", true);
    System.out.println(st.countTokens() + " " + st.nextToken() + st.nextToken() + st.nextToken("") + " " + st.hasMoreTokens());`);
    expect(result.error).toBeUndefined();
    // JDK 21's: nextInt(-5, 3) after a Random(7) (RandomSupport.boundedNextInt).
    expect(result.snapshots.at(-1)!.stdout).toEqual(['true 65 A z q', '-4 -5 -3 -4 -4 0 2', 'none', '7 x=1;y=2 false']);
  });
});
