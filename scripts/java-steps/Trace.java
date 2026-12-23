import com.sun.jdi.*;
import com.sun.jdi.connect.LaunchingConnector;
import com.sun.jdi.event.*;
import com.sun.jdi.request.*;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import javax.tools.*;

/**
 * What a real JVM's debugger sees of each program (scripts/java-steps.ts):
 * for every root/n/Main.java (its main class in root/n/main.txt, its input in
 * root/n/stdin.txt), root/n/trace.jsonl, one event a line: each line about to
 * run ("b"), each method's return with its value ("e") and each exception
 * where it is thrown ("x"), of the main thread, with
 *
 *   f  the program's frames, outermost first: class, method, line, this, variables,
 *      and the library method the program called that led to it, if one did ("via")
 *   s  the static fields of the classes initialized so far, or that failed to be
 *   h  the objects those reach that are new or changed since the event before
 *
 *   java --add-modules jdk.jdi Trace.java root [maxEvents] [JVMs at once]
 *
 * A value is ["i","5"], ["s","text"], ["n"] for null, ["r",id] for an object;
 * a box is its number. A library object is read from the JDK's own fields.
 */
public class Trace {
  static int maxEvents = 1500;

  public static void main(String[] a) throws Exception {
    if (a.length > 1) maxEvents = Integer.parseInt(a[1]);
    List<Path> dirs = new ArrayList<>();
    try (var s = Files.list(Path.of(a[0]))) { s.filter(Files::isDirectory).forEach(dirs::add); }
    JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
    ExecutorService pool = Executors.newFixedThreadPool(a.length > 2 ? Integer.parseInt(a[2]) : 4);
    List<Future<?>> all = new ArrayList<>();
    for (Path d : dirs) all.add(pool.submit(() -> {
      try {
        var out = new ByteArrayOutputStream();
        int code = javac.run(null, out, out, "-g", "-encoding", "UTF-8", "-d", d.toString(), d.resolve("Main.java").toString());
        if (code != 0) Files.writeString(d.resolve("problem.txt"), out.toString());
        else new Trace(d, Files.readString(d.resolve("main.txt")).trim()).run();
      } catch (Throwable t) {
        StringWriter w = new StringWriter(); t.printStackTrace(new PrintWriter(w));
        Files.writeString(d.resolve("problem.txt"), w.toString());
      }
      return null;
    }));
    for (var f : all) f.get();
    pool.shutdown();
  }

  final Path dir;
  final String main;
  VirtualMachine vm;
  final StringBuilder out = new StringBuilder();
  /** Each object as the last event had it. */
  final Map<Long, String> last = new HashMap<>();
  /** The program's own classes, in the order they were loaded. */
  final List<ReferenceType> users = new ArrayList<>();
  int events = 0;

  Trace(Path dir, String main) { this.dir = dir; this.main = main; }

  static final List<String> LIBRARY = List.of("java.", "javax.", "jdk.", "sun.", "com.sun.");
  static boolean library(String name) { return LIBRARY.stream().anyMatch(name::startsWith); }

  void run() throws Exception {
    LaunchingConnector c = Bootstrap.virtualMachineManager().defaultConnector();
    var args = c.defaultArguments();
    args.get("main").setValue(main);
    args.get("options").setValue("-Xmx96m -XX:+UseSerialGC -XX:-OmitStackTraceInFastThrow -Dstdout.encoding=UTF-8 -XX:TieredStopAtLevel=1 -cp \"" + dir + "\"");
    vm = c.launch(args);
    Process p = vm.process();
    Path in = dir.resolve("stdin.txt");
    try (OutputStream o = p.getOutputStream()) { if (Files.exists(in)) o.write(Files.readAllBytes(in)); } catch (IOException e) { }
    drain(p.getInputStream());
    drain(p.getErrorStream());
    EventRequestManager m = vm.eventRequestManager();
    ClassPrepareRequest prepared = m.createClassPrepareRequest();
    MethodExitRequest exits = m.createMethodExitRequest();
    for (String s : LIBRARY) { prepared.addClassExclusionFilter(s + "*"); exits.addClassExclusionFilter(s + "*"); }
    prepared.enable();
    exits.enable();
    m.createExceptionRequest(null, true, true).enable();
    long end = System.currentTimeMillis() + 40_000;
    boolean done = false;
    while (!done) {
      EventSet set = vm.eventQueue().remove(5000);
      if (set == null) {
        if (System.currentTimeMillis() < end) continue;
        out.append("{\"t\":\"cut\"}\n");
        break;
      }
      for (Event e : set) {
        if (e instanceof VMDeathEvent || e instanceof VMDisconnectEvent) done = true;
        else if (e instanceof ClassPrepareEvent q) breakpoints(q.referenceType(), m);
        else if (e instanceof BreakpointEvent b) record("b", b.thread(), null, null);
        else if (e instanceof MethodExitEvent x) { if (!hidden(x.method())) record("e", x.thread(), x.returnValue(), null); }
        else if (e instanceof ExceptionEvent x) { if (!users.isEmpty()) record("x", x.thread(), null, x.exception()); }
      }
      if (events >= maxEvents || System.currentTimeMillis() > end) { out.append("{\"t\":\"cut\"}\n"); break; }
      if (!done) try { set.resume(); } catch (VMDisconnectedException z) { break; }
    }
    try { vm.exit(0); } catch (Exception z) { }
    p.destroyForcibly();
    Files.writeString(dir.resolve("trace.jsonl"), out.toString());
  }

  static void drain(InputStream i) {
    Thread t = new Thread(() -> { try { i.transferTo(OutputStream.nullOutputStream()); } catch (IOException e) { } });
    t.setDaemon(true);
    t.start();
  }

  /** A breakpoint at each line of the program's code, and where a loop jumps back to: javac gives its next test no line of its own. */
  void breakpoints(ReferenceType t, EventRequestManager m) {
    if (library(t.name())) return;
    users.add(t);
    for (Method x : t.methods()) {
      if (x.isAbstract() || x.isNative() || x.isBridge()) continue;
      try {
        Set<Location> seen = new LinkedHashSet<>(x.allLineLocations());
        for (int target : backwardJumps(x.bytecodes())) { Location l = x.locationOfCodeIndex(target); if (l != null) seen.add(l); }
        for (Location l : seen) m.createBreakpointRequest(l).enable();
      } catch (AbsentInformationException e) { }
    }
  }

  /** Each opcode's length in bytes; a switch's and `wide`'s are worked out below. */
  static final int[] LENGTH = new int[256];
  static {
    Arrays.fill(LENGTH, 1);
    for (int i : new int[] {16, 18, 21, 22, 23, 24, 25, 54, 55, 56, 57, 58, 169, 188}) LENGTH[i] = 2;
    for (int i : new int[] {17, 19, 20, 132, 178, 179, 180, 181, 182, 183, 184, 187, 189, 192, 193, 198, 199}) LENGTH[i] = 3;
    for (int i = 153; i <= 168; i++) LENGTH[i] = 3;
    for (int i : new int[] {185, 186, 200, 201}) LENGTH[i] = 5;
    LENGTH[197] = 4;
  }
  static final int GOTO = 167, TABLESWITCH = 170, LOOKUPSWITCH = 171, WIDE = 196, IINC = 132;

  static Set<Integer> backwardJumps(byte[] b) {
    Set<Integer> r = new TreeSet<>();
    for (int i = 0; i < b.length; ) {
      int op = b[i] & 255, length = LENGTH[op];
      if (op == GOTO) {
        int offset = (short) (((b[i + 1] & 255) << 8) | (b[i + 2] & 255));
        if (offset < 0) r.add(i + offset);
      } else if (op == TABLESWITCH || op == LOOKUPSWITCH) {
        int q = (i + 4) & ~3, first = int4(b, q + 4);
        length = (op == TABLESWITCH ? q + 12 + 4 * (int4(b, q + 8) - first + 1) : q + 8 + 8 * first) - i;
      } else if (op == WIDE) length = (b[i + 1] & 255) == IINC ? 6 : 4;
      i += length;
    }
    return r;
  }
  static int int4(byte[] b, int q) { return ((b[q] & 255) << 24) | ((b[q + 1] & 255) << 16) | ((b[q + 2] & 255) << 8) | (b[q + 3] & 255); }

  /** The objects this event has still to describe, and those it has met. */
  final Deque<ObjectReference> todo = new ArrayDeque<>();
  Set<Long> met;

  void record(String type, ThreadReference th, Value returned, ObjectReference exception) throws Exception {
    if (!th.name().equals("main")) return;
    met = new HashSet<>();
    todo.clear();
    List<StackFrame> stack = th.frames();
    List<String> frames = new ArrayList<>();
    String via = null;
    for (int i = stack.size() - 1; i >= 0; i--) {
      StackFrame f = stack.get(i);
      Location l = f.location();
      Method m = l.method();
      String owner = l.declaringType().name();
      if (library(owner) && via == null) via = owner + "." + m.name();
      if (library(owner) || hidden(m) || owner.contains("$$Lambda") || l.lineNumber() < 0) continue;
      ObjectReference self = f.thisObject();
      List<String> vars = new ArrayList<>();
      try {
        var visible = f.visibleVariables();
        var values = f.getValues(visible);
        for (LocalVariable v : visible) if (!v.name().equals("this")) vars.add("[" + quote(v.name()) + "," + value(values.get(v)) + "]");
      } catch (AbsentInformationException e) { }
      frames.add("{\"c\":" + quote(owner) + ",\"m\":" + quote(m.name()) + ",\"l\":" + l.lineNumber()
        + (self == null ? "" : ",\"this\":" + value(self)) + (via == null ? "" : ",\"via\":" + quote(via)) + ",\"v\":" + list(vars) + "}");
      via = null;
    }
    if (frames.isEmpty()) return;
    StringBuilder b = new StringBuilder("{\"t\":\"" + type + "\",\"f\":" + list(frames));
    if (type.equals("e") && !(returned instanceof VoidValue)) b.append(",\"r\":").append(value(returned));
    if (exception != null) b.append(",\"x\":").append(quote(exception.referenceType().name()));
    List<String> statics = new ArrayList<>();
    for (ReferenceType t : users) {
      if (!t.isPrepared() || !t.isInitialized() && !t.failedToInitialize() && !initializing(stack, t)) continue;
      for (Field f : t.fields()) if (f.isStatic() && !f.isSynthetic()) statics.add("[" + quote(t.name()) + "," + quote(f.name()) + "," + value(t.getValue(f)) + "]");
    }
    b.append(",\"s\":").append(list(statics));
    List<String> heap = new ArrayList<>();
    while (!todo.isEmpty()) {
      ObjectReference o = todo.poll();
      String s = object(o);
      if (!s.equals(last.put(o.uniqueID(), s))) heap.add("\"" + o.uniqueID() + "\":" + s);
    }
    out.append(b).append(",\"h\":{").append(String.join(",", heap)).append("}}\n");
    events++;
  }

  /** A method the program didn't write: a bridge, or an accessor; a lambda's is one it did. */
  static boolean hidden(Method m) { return m.isSynthetic() && !m.name().startsWith("lambda$"); }

  static boolean initializing(List<StackFrame> stack, ReferenceType t) {
    for (StackFrame f : stack) if (f.location().method().name().equals("<clinit>") && f.location().declaringType().equals(t)) return true;
    return false;
  }

  String value(Value v) {
    return switch (v) {
      case null -> "[\"n\"]";
      case CharValue c -> "[\"c\"," + (int) c.value() + "]";
      case BooleanValue c -> "[\"z\",\"" + c.value() + "\"]";
      case DoubleValue c -> "[\"d\",\"" + c.value() + "\"]";
      case FloatValue c -> "[\"f\",\"" + c.value() + "\"]";
      case LongValue c -> "[\"j\",\"" + c.value() + "\"]";
      case PrimitiveValue c -> "[\"i\",\"" + c + "\"]";
      case StringReference s -> "[\"s\"," + quote(s.value()) + "]";
      case ObjectReference o -> {
        if (BOXES.contains(o.referenceType().name())) yield value(field(o, "value"));
        if (met.add(o.uniqueID())) todo.add(o);
        yield "[\"r\"," + o.uniqueID() + "]";
      }
      default -> throw new IllegalStateException(v.toString());
    };
  }
  static final Set<String> BOXES = Set.of("java.lang.Integer", "java.lang.Long", "java.lang.Double", "java.lang.Float", "java.lang.Character", "java.lang.Boolean", "java.lang.Short", "java.lang.Byte");

  static Value field(ObjectReference o, String name) { return o.getValue(o.referenceType().fieldByName(name)); }
  static ObjectReference object(ObjectReference o, String name) { return (ObjectReference) field(o, name); }
  static ArrayReference array(ObjectReference o, String name) { return (ArrayReference) field(o, name); }
  static int number(ObjectReference o, String name) { return ((IntegerValue) field(o, name)).value(); }
  static boolean isA(ObjectReference o, String name) {
    for (ClassType t = o.referenceType() instanceof ClassType c ? c : null; t != null; t = t.superclass()) if (t.name().equals(name)) return true;
    return false;
  }

  /** An object by its kind (`k`), its class (`c`), what it holds (at most 100 elements `e` of `n`, or 50 entries) and its fields (`f`). */
  String object(ObjectReference o) {
    String c = o.referenceType().name();
    String head = ",\"c\":" + quote(c);
    if (o instanceof ArrayReference a) return "{\"k\":\"arr\"" + head + ",\"n\":" + a.length() + ",\"e\":" + values(start(a, Math.min(a.length(), 100))) + "}";
    String fields = library(c) ? "" : ",\"f\":" + fieldsOf(o);
    if (isA(o, "java.lang.Throwable")) {
      ObjectReference cause = object(o, "cause");
      return "{\"k\":\"thr\"" + head + ",\"msg\":" + value(field(o, "detailMessage")) + ",\"cause\":" + value(o.equals(cause) ? null : cause) + ",\"f\":" + fieldsOf(o) + "}";
    }
    List<Value[]> entries = entries(o);
    if (entries != null) {
      List<String> shown = new ArrayList<>();
      for (Value[] e : entries.subList(0, Math.min(50, entries.size()))) shown.add("[" + value(e[0]) + "," + value(e[1]) + "]");
      return "{\"k\":\"map\"" + head + ",\"n\":" + entries.size() + ",\"e\":" + list(shown) + fields + "}";
    }
    List<Value> elements = elements(o);
    if (elements != null) return "{\"k\":\"seq\"" + head + ",\"n\":" + elements.size() + ",\"e\":" + values(elements.subList(0, Math.min(100, elements.size()))) + fields + "}";
    if (isA(o, "java.lang.AbstractStringBuilder")) return "{\"k\":\"sb\"" + head + ",\"t\":" + quote(text(o)) + "}";
    if (isA(o, "java.util.HashMap$Node") || isA(o, "java.util.TreeMap$Entry") || isA(o, "java.util.KeyValueHolder")) return "{\"k\":\"entry\"" + head + ",\"e\":[" + value(field(o, "key")) + "," + value(field(o, "value")) + "]}";
    if (c.equals("java.util.Optional")) return "{\"k\":\"opt\"" + head + ",\"v\":" + value(field(o, "value")) + "}";
    if (library(c) || c.contains("$$Lambda")) return "{\"k\":\"lib\"" + head + "}";
    return "{\"k\":\"obj\"" + head + fields + "}";
  }

  /** The program's own fields, its superclasses' first: name, value, class. */
  String fieldsOf(ObjectReference o) {
    List<ClassType> chain = new ArrayList<>();
    for (ClassType t = (ClassType) o.referenceType(); t != null && !library(t.name()); t = t.superclass()) chain.add(0, t);
    List<String> r = new ArrayList<>();
    for (ClassType t : chain) for (Field f : t.fields()) if (!f.isStatic()) r.add("[" + quote(f.name()) + "," + value(o.getValue(f)) + "," + quote(t.name()) + "]");
    return list(r);
  }

  static String text(ObjectReference o) {
    int n = number(o, "count");
    boolean latin1 = ((ByteValue) field(o, "coder")).value() == 0;
    List<Value> bytes = start(array(o, "value"), latin1 ? n : 2 * n);
    StringBuilder s = new StringBuilder();
    for (int i = 0; i < n; i++) s.append((char) (latin1 ? at(bytes, i) : at(bytes, 2 * i) | at(bytes, 2 * i + 1) << 8));
    return s.toString();
  }
  static int at(List<Value> bytes, int i) { return ((ByteValue) bytes.get(i)).value() & 255; }

  /** A map's entries in its own order, or null for what isn't one. */
  static List<Value[]> entries(ObjectReference o) {
    List<Value[]> r = new ArrayList<>();
    if (o == null) return r; // a HashSet before its constructor has run
    if (isA(o, "java.util.LinkedHashMap")) {
      for (ObjectReference e = object(o, "head"); e != null; e = object(e, "after")) r.add(entry(e));
    } else if (isA(o, "java.util.HashMap")) {
      ArrayReference table = array(o, "table");
      if (table != null) for (Value bucket : table.getValues()) for (ObjectReference e = (ObjectReference) bucket; e != null; e = object(e, "next")) r.add(entry(e));
    } else if (isA(o, "java.util.TreeMap")) inOrder(object(o, "root"), r);
    else return null;
    return r;
  }
  static Value[] entry(ObjectReference e) { return new Value[] {field(e, "key"), field(e, "value")}; }
  static void inOrder(ObjectReference n, List<Value[]> r) {
    if (n == null) return;
    inOrder(object(n, "left"), r);
    r.add(entry(n));
    inOrder(object(n, "right"), r);
  }

  /** A list's, set's or queue's elements in its own order, or null for what isn't one. */
  static List<Value> elements(ObjectReference o) {
    if (isA(o, "java.util.ArrayList")) return start(array(o, "elementData"), number(o, "size"));
    if (isA(o, "java.util.Vector")) return start(array(o, "elementData"), number(o, "elementCount"));
    if (isA(o, "java.util.PriorityQueue")) return start(array(o, "queue"), number(o, "size"));
    if (isA(o, "java.util.Arrays$ArrayList")) return all(array(o, "a"));
    if (isA(o, "java.util.ImmutableCollections$ListN")) return all(array(o, "elements"));
    List<Value> r = new ArrayList<>();
    if (isA(o, "java.util.ImmutableCollections$List12")) {
      r.add(field(o, "e0"));
      Value second = field(o, "e1");
      if (!(second instanceof ObjectReference x && x.referenceType().name().equals("java.lang.Object"))) r.add(second);
      return r;
    }
    if (isA(o, "java.util.LinkedList")) {
      for (ObjectReference e = object(o, "first"); e != null; e = object(e, "next")) r.add(field(e, "item"));
      return r;
    }
    if (isA(o, "java.util.ArrayDeque")) {
      ArrayReference a = array(o, "elements");
      for (int i = number(o, "head"); i != number(o, "tail"); i = (i + 1) % a.length()) r.add(a.getValue(i));
      return r;
    }
    List<Value[]> keys = isA(o, "java.util.HashSet") ? entries(object(o, "map")) : isA(o, "java.util.TreeSet") ? entries(object(o, "m")) : null;
    if (keys == null) return null;
    for (Value[] e : keys) r.add(e[0]);
    return r;
  }
  static List<Value> start(ArrayReference a, int n) { return n == 0 ? List.of() : a.getValues(0, n); }
  static List<Value> all(ArrayReference a) { return start(a, a.length()); }

  String values(List<Value> of) { List<String> r = new ArrayList<>(); for (Value v : of) r.add(value(v)); return list(r); }
  static String list(List<String> of) { return "[" + String.join(",", of) + "]"; }
  static String quote(String s) {
    StringBuilder b = new StringBuilder("\"");
    for (char c : s.toCharArray()) {
      if (c == '"' || c == '\\') b.append('\\').append(c);
      else if (c < 32 || c > 126) b.append(String.format("\\u%04x", (int) c));
      else b.append(c);
    }
    return b.append("\"").toString();
  }
}
