/**
 * Regenerate src/engines/java/semantic/jdkMembers.ts: the names of the public
 * methods (inherited ones included) of every library class the binder's stubs
 * declare, and each method's and constructor's overloads by their erased
 * parameter types (#71, #109); every package the JDK exports, and the public
 * classes, nested ones too, of the packages courses import from (#72, #109);
 * read from real JDK 21 by reflection.
 *
 *   npx tsx scripts/java-jdk-members.ts
 *
 * The binder calls a method the stubs lack dynamically, but a name the JDK
 * class doesn't have at all is javac's "cannot find symbol" (#23); a call
 * no stub overload takes is dynamic too when a JDK overload would take it
 * (#71), and javac's error otherwise. Requires
 * JDK 21 (`java` on PATH, or JAVA_BIN=/path/to/java); run it after adding a
 * class to stubs.ts.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { library } from '../src/engines/java/semantic/binder';
import type { ClassSymbol } from '../src/engines/java/semantic/symbols';

const OUT = 'src/engines/java/semantic/jdkMembers.ts';
const java = process.env.JAVA_BIN ?? 'java';

const version = spawnSync(java, ['-version'], { encoding: 'utf8' });
if (!/version "21[".]/.test(version.stderr)) {
  console.error(`JDK 21 required (found: ${version.stderr.split('\n')[0] || 'no java'}). Set JAVA_BIN.`);
  process.exit(1);
}

// Every library class, by binary name (java.util.Map$Entry).
const names: string[] = [];
const symbols = new Map<string, ClassSymbol>();
const visit = (sym: ClassSymbol, binary: string) => {
  names.push(binary);
  symbols.set(binary, sym);
  for (const [name, member] of sym.memberTypes) visit(member, `${binary}$${name}`);
};
for (const [pkg, classes] of library().packages) for (const sym of classes.values()) if (!sym.outer) visit(sym, `${pkg}.${sym.name}`);

/**
 * Packages whose classes a name is checked against (#72, #109): a class not in
 * them is javac's "cannot find symbol", one in them that the stubs lack is
 * JavaTutor's gap.
 */
const CHECKED_PACKAGES = [
  'java.lang', 'java.lang.annotation', 'java.lang.reflect', 'java.util', 'java.util.function', 'java.util.stream', 'java.util.regex',
  'java.util.concurrent', 'java.util.concurrent.atomic', 'java.util.concurrent.locks', 'java.util.random', 'java.io', 'java.math', 'java.net',
  'java.nio', 'java.nio.charset', 'java.nio.file', 'java.text', 'java.time', 'java.time.format', 'java.time.temporal',
  'java.awt', 'java.awt.event', 'javax.swing',
];

const program = `
import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.lang.module.ModuleReference;
import java.lang.module.ModuleFinder;
import java.util.TreeSet;

public class Members {
  /** name(int,String...): a method's or constructor's parameters, erased, by simple name. */
  static String signature(String name, Class<?>[] params, boolean varargs) {
    StringBuilder sig = new StringBuilder(name).append('(');
    for (int i = 0; i < params.length; i++) {
      if (i > 0) sig.append(',');
      String t = params[i].getSimpleName();
      sig.append(varargs && i == params.length - 1 ? t.substring(0, t.length() - 2) + "..." : t);
    }
    return sig.append(')').toString();
  }

  /** A public class's name, and its public nested classes' as Outer.Inner. */
  static void addClass(Class<?> c, String name, TreeSet<String> out) {
    if (!java.lang.reflect.Modifier.isPublic(c.getModifiers())) return;
    out.add(name);
    for (Class<?> n : c.getDeclaredClasses()) addClass(n, name + "." + n.getSimpleName(), out);
  }

  public static void main(String[] args) throws Exception {
    // Every package the JDK's modules export, and the public top-level classes of the checked ones.
    TreeSet<String> packages = new TreeSet<>();
    TreeSet<String> checked = new TreeSet<>(java.util.List.of(${CHECKED_PACKAGES.map(p => `"${p}"`).join(', ')}));
    java.util.Map<String, TreeSet<String>> classes = new java.util.TreeMap<>();
    for (ModuleReference ref : ModuleFinder.ofSystem().findAll()) {
      for (var e : ref.descriptor().exports()) if (!e.isQualified()) packages.add(e.source());
      try (var reader = ref.open()) {
        for (String r : (Iterable<String>) reader.list()::iterator) {
          if (!r.endsWith(".class") || r.contains("$") || r.endsWith("module-info.class")) continue;
          String cls = r.substring(0, r.length() - 6).replace('/', '.');
          String pkg = cls.substring(0, cls.lastIndexOf('.'));
          if (!checked.contains(pkg)) continue;
          Class<?> c = Class.forName(cls, false, ClassLoader.getSystemClassLoader());
          addClass(c, c.getSimpleName(), classes.computeIfAbsent(pkg, k -> new TreeSet<>()));
        }
      }
    }
    System.out.println("#packages\\t" + String.join(" ", packages));
    for (var e : classes.entrySet()) System.out.println("#classes\\t" + e.getKey() + "\\t" + String.join(" ", e.getValue()));
    for (String name : args) {
      Class<?> c;
      try {
        c = Class.forName(name);
      } catch (ClassNotFoundException e) {
        System.err.println("not in the JDK: " + name);
        continue;
      }
      TreeSet<String> methods = new TreeSet<>();
      TreeSet<String> overloads = new TreeSet<>();
      java.util.List<Method> all = new java.util.ArrayList<>(java.util.List.of(c.getMethods()));
      // An interface's values are objects too.
      if (c.isInterface()) all.addAll(java.util.List.of(Object.class.getMethods()));
      for (Method m : all) {
        methods.add(m.getName());
        overloads.add(signature(m.getName(), m.getParameterTypes(), m.isVarArgs()));
      }
      for (Constructor<?> k : c.getConstructors()) overloads.add(signature("new", k.getParameterTypes(), k.isVarArgs()));
      TreeSet<String> declared = new TreeSet<>();
      for (Method m : c.getDeclaredMethods()) if (!m.isBridge() && java.lang.reflect.Modifier.isPublic(m.getModifiers())) declared.add(m.getName());
      System.out.println(name + "\\t" + String.join(" ", methods) + "\\t" + String.join(" ", overloads) + "\\t" + String.join(" ", declared));
    }
  }
}
`;
const dir = mkdtempSync(join(tmpdir(), 'jdk-members-'));
try {
  writeFileSync(join(dir, 'Members.java'), program);
  const run = spawnSync(java, ['Members.java', ...names], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 26 });
  if (run.status !== 0) {
    console.error(run.stderr);
    process.exit(1);
  }
  if (run.stderr.trim()) console.warn(run.stderr.trim());
  const lines = run.stdout.trim().split(/\r?\n/).map(line => line.split('\t'));
  const packageList = lines.find(l => l[0] === '#packages')![1];
  const classLists = lines.filter(l => l[0] === '#classes').map(([, pkg, names]) => `  '${pkg}': '${names}',`).join('\n');
  const entries = lines.filter(l => !l[0].startsWith('#'));
  const body = entries.map(([name, methods]) => `  '${name}': '${methods}',`).join('\n');
  const signatures = entries.map(([name, , overloads]) => `  '${name}': '${overloads}',`).join('\n');
  const inherited = (sym: ClassSymbol, name: string): boolean => [sym.superclass, ...sym.interfaces].some(t => !!t && (t.symbol.methods.has(name) || inherited(t.symbol, name)));
  const redeclared = entries.flatMap(([name, , , declared = '']) => {
    const sym = symbols.get(name)!;
    const own = declared.split(' ').filter(n => n && !sym.methods.has(n) && inherited(sym, n));
    return own.length && !sym.isInterface ? [`  '${name}': '${own.join(' ')}',`] : [];
  }).join('\n');
  writeFileSync(OUT, `/**
 * Generated by scripts/java-jdk-members.ts from JDK 21; don't edit. The names
 * of each library class's public methods, inherited ones included, by binary
 * name: a method the stubs lack is called dynamically, unless the JDK class
 * has no method of that name (javac's "cannot find symbol", #23).
 */
export const JDK_METHODS: Record<string, string> = {
${body}
};

/**
 * Each class's public methods by their parameter types (#71), erased and by
 * simple name, \`isLetter(int)\`, \`format(Locale,String,Object...)\`, and its
 * constructors as \`new(int)\` (#109): a call no stub overload takes is
 * JavaTutor's gap when one of these would take it.
 */
export const JDK_OVERLOADS: Record<string, string> = {
${signatures}
};

/** The methods a class declares itself, though its stub leaves them to a supertype: where javac says a method is (#116). */
export const JDK_REDECLARED: Record<string, string> = {
${redeclared}
};

/** Every package the JDK exports (#72): an import from any other is javac's "package … does not exist". */
export const JDK_PACKAGES = '${packageList}';

/** The public classes of the packages courses import from (#72, #109), nested ones as \`Map.Entry\`: another name from one is javac's "cannot find symbol", and one of these the stubs lack is JavaTutor's gap. */
export const JDK_CLASSES: Record<string, string> = {
${classLists}
};
`);
  console.log(`${entries.length} classes written to ${OUT}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
