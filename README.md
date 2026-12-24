# Tutor

A free, browser-based code execution visualizer for multiple programming languages. Write a snippet of code, step through it line by line, and watch the call stack, heap, and console update in real time.

Each language gets its own standalone site and domain:

- [jstutor.org](https://jstutor.org) — JavaScript
- [pytutor.org](https://pytutor.org) — Python
- [javatutor.org](https://javatutor.org) — Java

---

## What It Does

Tutor instruments your code, runs it inside a sandboxed Web Worker, and captures a snapshot of program state at every step. You can then step forward and backward through execution to see exactly what the runtime is doing at each moment.

At each step the visualizer shows:

- **Call Stack** — active function frames and block scopes with live variable values, closures, and `this` context
- **Heap** — objects, arrays, functions, classes, Maps, Sets, and more displayed as cards with pointer arrows linking references (filterable by all frames / current frame, with an option to hide function objects)
- **Console** — output from `console.log` / `print()`, with the input the program read (`Scanner`, `input()`, `prompt()`) from the panel under the code
- **Condition badges** (JSTutor) — `true`/`false` pills annotated directly in the editor for `if`/`else if` and loop conditions
- **Value change detection** — variables that changed between steps flash yellow so you can spot what just updated
- **Sub-line highlighting** (JSTutor) — for-loop init, condition, and update clauses are individually highlighted as they execute
- **Steps as on pythontutor.com** — each step shows the state before its line runs (▶ "About to execute", ✓ the line that just ran), entering a function shows its parameters, returning shows the value, and the last step is the final state, in every language
- **Share & embed** — compress your code into a URL to share, or generate an embeddable `<iframe>` snippet (view options like "hide functions" are preserved in the link)
- **Export to standalone HTML** — bake the current code + pre-computed snapshots into a single self-contained HTML file you can drop onto your own website. Recipients can step through, edit, and re-run the visualization without any backend

Everything runs in your browser. No server, no account, no data collection.

---

## Multi-Language Support

The app is built around a **pluggable engine system**. Each language implements a `LanguageEngine` interface; the UI is entirely language-agnostic. Build targets produce standalone single-language sites, each deployable to its own domain.

| Target | Dev server | Production build | Output | Domain |
|--------|-----------|-----------------|--------|--------|
| JavaScript | `npm run dev:js` | `npm run build:js` | `docs/` | jstutor.org |
| Python | `npm run dev:py` | `npm run build:py` | `docs/` | pytutor.org |
| Java | `npm run dev:java` | `npm run build:java` | `docs/` | javatutor.org |

Build targets use Vite's `--mode` flag, which loads per-language env files (`.env.js`, `.env.py`, `.env.java`) containing branding variables (app name, color, domain, tagline). Each build bundles only its target engine — tree-shaking removes everything else.

Each `build:<lang>` command also emits a **standalone viewer template** at `docs/viewer-<lang>.html` (mode `viewer-<lang>`, single-file via [vite-plugin-singlefile](https://github.com/richardtallent/vite-plugin-singlefile)). This is the prebuilt artifact that the in-app Export feature splices examples into.

The **JavaScript engine** uses Acorn AST transformation to inject tracing hooks, then runs the instrumented code in disposable blob-URL Web Workers. The **Python engine** uses [Pyodide](https://pyodide.org) (CPython compiled to WebAssembly) with `sys.settrace()` to intercept execution events, running in a persistent module Web Worker. Pyodide (~12 MB) is loaded eagerly from CDN at page load so it's ready by the time the user clicks "Visualize", and each program then runs in a fresh interpreter restored from a memory snapshot of it, so nothing one run does reaches the next. The **Java engine** uses [java-parser](https://github.com/nicolo-ribaudo/java-parser) (Chevrotain-based) to parse Java source into a CST, then interprets it directly in a disposable Web Worker — supporting primitives, strings, text blocks, arrays of any dimension including `T[] a = {...}` and `new T[]{...}` initializers, custom object allocation with constructors (and `this(...)` chaining), field and instance/static initializers run in Java's order, readable/writable instance fields, instance methods, simple arity-based overloads, varargs, nested static classes, interfaces (constants, static methods, `instanceof`), static methods, checked casts, recursion, and standard control flow including labeled `break`/`continue`, every `switch` form (arrow rules, switch expressions with `yield`, patterns and `case null`), `instanceof` and record patterns (`case Circle(Point(var x, var y), int r) when r > 0`), `Interface.super.method()`, and try-with-resources. Numbers follow Java's rules: `int` arithmetic wraps at 32 bits, `long` is exact to 64 bits (so `20!` and `fib(50)` are right), `float` has single precision and prints as Java prints it, `char` arithmetic promotes to `int`, casts truncate and wrap as in Java, and integer division by zero throws `ArithmeticException` while `5.0 / 0` is `Infinity`. Hex (`0x1p3` too), octal, binary and `L`/`f` literals, and `<<`, `>>`, `>>>`, work too. Output matches Java's too: `println` of a double gives `Double.toString`'s `1.0E7` or `0.30000000000000004`, `String.format`/`printf` round as Java's Formatter does (`%.1f` of 0.15 is `0.2`) and throw its exceptions for a bad argument or a specifier it refuses (`%05s`), `%s` uses your `toString()`, and an array prints as `[I@…`, except a `char[]`, which prints its characters. System.err and printStackTrace() write to stderr, which the console shows in red among the program's other output, in order. Exceptions keep what Java's keep: a wrapped exception its cause (`new RuntimeException("load failed", e)`, printed as `Caused by:` in the trace), a custom exception its `getMessage()` override (used by `println(e)`), and try-with-resources the exceptions `close()` throws as suppressed; a field named `message` in your exception class is your own, so a message that never reaches `super(...)` shows as `null`, as in Java. Strings behave as in Java too: `==` compares identity, so `scanner.next() == "yes"` is false while `"h" + "i" == "hi"` is true, `split`, `matches` and `replaceAll` take Java regexes (an emoji is one `.`, `[a-z&&[^aeiou]]` works; the few constructs JavaScript can't match are rejected by name), `compareTo` returns Java's difference, `charAt` past the end throws `StringIndexOutOfBoundsException`, StringBuilder has its editing methods, and an `Integer` or `Double` has `compareTo`, `equals`, `intValue()` and the rest. `Character.isLetter` and its kin know every alphabet (`é`, `Ω`, `中` are letters, `٣` a digit), an emoji is two `char`s, a `null` argument is a `NullPointerException` with Java's message, and a pattern Java can't compile (`split("+")`) is a `PatternSyntaxException` you can catch. A class can extend a library collection (`class LRU<K, V> extends LinkedHashMap<K, V>` with `removeEldestEntry`), and an override runs exactly where Java's collection would call it. Constructs it can't run yet, such as an annotation type, stop the program with a message naming the construct and line rather than running it wrongly. It also accepts **multiple top-level classes in one source** (the class declaring `main` is the entry point, and `ClassName.method(...)` calls a static method on another class) — so the tester + logic split common in CS coursework works without splitting files.

The Java engine also ships an **emulated standard-library subset** (`src/engines/java/stdlib/`) covering what intro/intermediate courses use: an extended `Math`; the primitive wrappers and `Character`; `Arrays`, `Objects`, `System` (incl. `currentTimeMillis`/`arraycopy`); `String.format`/`printf`; the collections `ArrayList`, `LinkedList`, `Stack`, `ArrayDeque`, `HashSet`/`LinkedHashSet`/`TreeSet`, `HashMap`/`LinkedHashMap`/`TreeMap`, `BitSet`, plus `Collections` and `List/Set/Map.of` — all usable with `for-each`, and sortable with a `Comparator` class of your own, a lambda, `Comparator.comparing(…)` or `Collections.reverseOrder()`; their functional methods (`forEach`, `removeIf`, `computeIfAbsent`, `merge`, …); lazy **streams**, which skip the work Java skips (`count()` of a list runs no `peek`) (`filter`, `map`, `sorted`, `collect(Collectors.toList())`, `groupingBy`, `joining`, `IntStream.range`, …) and `Optional`. They behave as java.util does: a `HashMap` or `HashSet` prints and iterates in Java's hash order (also when built with `merge` or `computeIfAbsent`, which insert differently from `put`), `Collections.shuffle(list, new Random(42))` gives Java's order, a `PriorityQueue` as its heap, a `TreeMap` compares a key with the elements Java's red-black tree would (so a `compareTo` that prints shows the same calls), `keySet()`/`values()`/`entrySet()`/`subList()` and a sorted set's or map's `headSet()`/`tailMap()`/`descendingSet()` are live views, `List.of` and `Arrays.asList` refuse the changes Java refuses, and changing a collection inside its for-each loop throws `ConcurrentModificationException`; and `java.util.Random` (Java's exact seeded sequence). **`Scanner`** works too: since a browser has no console, the editor shows an **Input (stdin)** box whose contents feed `new Scanner(System.in)` with real Java tokenization (`nextInt`/`next`/`nextLine`/`hasNext…`). Input is validated as Java validates it, so input-checking loops work: `hasNextDouble()` is false for `abc` or `4x`, a token `nextInt()` refuses stays unread, and `Double.parseDouble("ten")` throws `NumberFormatException` (never a quiet `NaN`). Every `Scanner` on `System.in` reads the same input, as if it were typed, so a helper that makes a new `Scanner` for each call reads the next value. **`BufferedReader`** reads it too (`new BufferedReader(new InputStreamReader(System.in))`), and `StringReader`, `StringWriter`, `PrintWriter` and `BufferedWriter` work as in Java, down to a `PrintWriter` that prints nothing until it is flushed: its card shows the text still waiting. A `NullPointerException` says what was null in the JVM's words (`because the return value of "java.util.Map.get(Object)" is null`). `ListIterator`, `EnumMap`/`EnumSet`, `Hashtable`/`Vector` with their `Enumeration`s, `StringJoiner`, `Comparator.nullsFirst`, `IntStream.summaryStatistics()`, `Collectors.teeing`/`reducing`, `LongStream`, `Arrays.setAll` and `new Random(7).ints(5, 0, 100)` are there; and as in Java, `List.of(…)` isn't an `ArrayList`, so casting it to one is a `ClassCastException`. `StringTokenizer`, `Character.isLetter(int)` and `s.chars().filter(Character::isLetter)`, `Random.nextInt(1, 7)`, `list.toArray(String[]::new)`, `orElseThrow(() -> …)` and the 3-argument `toMap`/`groupingBy` work too; `BigInteger`, `BigDecimal`, `DecimalFormat`, `NumberFormat` and the `Atomic…` classes compute, round and print as Java's do. **`Pattern`** and **`Matcher`** work as in Java (named groups, `appendReplacement`, `results()`), a `Matcher`'s card showing its last match and groups. **`java.time`** is there but for time zones: `LocalDate`, `LocalTime`, `LocalDateTime`, `Duration`, `Period`, `ChronoUnit`, `DayOfWeek`, `TemporalAdjusters` and `DateTimeFormatter`, with Java's own messages for a date there isn't or a text it can't parse. `UUID`, `System.identityHashCode`, and a `Class` object's `getSuperclass()`, `getEnumConstants()`, `isInstance` and `cast` too. **Threads** run as well: `Thread` and `Runnable`, `join`, `sleep` and `interrupt`, `synchronized` with `wait` and `notifyAll`, `ExecutorService` and `Future`, `ReentrantLock` and `Condition`, `CountDownLatch`, `Semaphore`, and the collections they share (`ConcurrentHashMap`, `CopyOnWriteArrayList`, `BlockingQueue`). They take turns, one at a time and the same way at every run; each step is labeled with its thread and shows that thread's frames; a sleep takes no time, though every clock says it did; and a deadlock stops the program with a notice that names the threads. A part of the library JavaTutor lacks (`MessageFormat`, a rarer overload) says so by name when the program reaches it, rather than calling valid code a compile error. So do Java 9 to 21's additions intro courses meet: `Math.addExact` and the other exact methods, `Math.clamp`, `Character.digit`, `Integer.decode` and the bit and unsigned methods, `String.indent`/`stripIndent`/`regionMatches`/`getBytes`, `StringBuilder.repeat`, `Scanner.useDelimiter`, `Random.nextGaussian`, the sequenced collections (`list.reversed()`, `getFirst()`, a `LinkedHashMap`'s `firstEntry()` and `putFirst()`), `Stream.concat`, `takeWhile`, `Collectors.partitioningBy`, `mapping`, `averagingDouble` and the rest; and a double stream's `sum()` is Java's compensated one (`0.1 + 0.2 + 0.3` sums to `0.6`). `Math`'s results are Java's to the last digit, in every browser (`Math.toRadians`, `hypot`, `cbrt`, `sinh`, `log1p`, `asin`, `atan2`, … are StrictMath's fdlibm, ported, since browsers' own differ), except that `Math.sin`, `cos`, `tan`, `log`, `log10`, `exp` and `pow`, which HotSpot computes with intrinsics of its own, are the browser's, Chrome's matching HotSpot's but for a few inputs in a thousand. User-defined classes always take precedence over same-named built-ins, and are drawn as ordinary objects with their own fields (a student's `LinkedList` class shows its `head` and `tail`).

---

## Architecture

```
User Code (CodeMirror editor)
        │
        ▼
LanguageEngine.execute(source)   (src/engines/<lang>/)
  [language-specific pipeline]
        │
        ▼
ExecutionSnapshot[]
        │
        ▼
Zustand store  (src/store/useStore.ts)
  language, snapshots[], currentStep, code, isRunning, error
        │
        ▼
React UI  (src/components/)
  EditorPanel  ·  FramesView  ·  HeapView  ·  PointerArrows  ·  ConsolePanel
```

The **JavaScript engine** uses Acorn for AST instrumentation, a runtime preamble for state capture, and disposable blob-URL Web Workers for sandboxed execution. The **Python engine** uses Pyodide (CPython/WASM) with `sys.settrace()` in a persistent module Web Worker for step-by-step tracing. The **Java engine** parses with java-parser (Chevrotain), builds an AST, resolves names and types with its own binder, and runs the result in an evaluator with an explicit call stack, in disposable Web Workers.

---

## Getting Started

**Prerequisites:** Node.js 24 or later (CI runs 24.21.0, whose console the JS engine's tests follow)

```bash
git clone https://github.com/ctnelson1997/_tutor.git
cd _tutor
npm install
npm run dev          # JS dev server at http://localhost:3000
npm run dev:py       # Python dev server
```

### Commands

| Command | Description |
|---------|-------------|
| `npm run dev` | JS dev server (alias for `dev:js`) |
| `npm run dev:js` | JS dev server with HMR |
| `npm run dev:py` | Python dev server with HMR |
| `npm run dev:java` | Java dev server with HMR |
| `npm run build` | JS type-check + build to `docs/` |
| `npm run build:js` | Same as `build` |
| `npm run build:py` | Python build to `docs/` |
| `npm run build:java` | Java build to `docs/` |
| `npm run build:viewer:js` | Build only the JS standalone viewer template (`docs/viewer-js.html`) |
| `npm run build:viewer:py` | Build only the Python viewer template |
| `npm run build:viewer:java` | Build only the Java viewer template |
| `npm run build:viewer:all` | Build all three viewer templates |
| `npm run build:all` | Build all three targets in turn: a check that they build (each main build empties `docs/`, so it ends with Java's) |
| `npm run test` | Run tests (Vitest) |
| `npm run test:integration` | Build viewer-js then run integration tests against the real built `docs/viewer-js.html` |
| `npm run test:java:golden` | Regenerate the Java engine's JDK goldens (needs JDK 21, see below) |
| `npm run test:java:snippets` | Record real Java's answers to the one-line snippets, and list JavaTutor's differences (needs JDK 21) |
| `npm run test:js:golden` | Regenerate the JS engine's Node goldens (needs Node 24, see below) |
| `npm run test:py:golden` | Regenerate the Python engine's CPython goldens (Pyodide 0.27.5, a dev dependency, see below) |
| `npm run lint` | Run ESLint |
| `npm run preview` | Preview the production build locally |

### Testing the Java engine against real Java

The Java engine re-implements Java, so its main test compares it with the real thing. [`src/engines/java/__tests__/jdk/`](src/engines/java/__tests__/jdk/) holds a corpus of Java programs: typical CS1/CS2 programs, targeted checks, programs `javac` rejects, and every shipped example. Each program has a committed golden file that records what JDK 21's `java` printed (for a program `javac` rejects, plain `javac`'s errors). `npm test` runs each program through the interpreter and compares its stdout and any uncaught exception with the golden; for a program `javac` rejects, it checks that nothing runs and that the console lists javac's errors exactly as the golden recorded them. It also checks the snapshots: heap references are valid, line numbers are in the file, no JavaScript error text reaches the user, no stale block variables are shown, only objects the program can still reach are drawn, and the main class's static fields show at every step. No JDK is needed for any of this.

Checks that fail today are listed in `known-failures.json`, each with the issue that should fix it. They run as expected failures, so the suite stays green. When a fix makes one pass, the suite turns red, and you delete the entry. A known failure that waits on a construct JavaTutor rejects must still stop with an error; printing wrong output instead fails the suite. The test run ends with a summary: how many programs pass, how many print wrong output with no error, and how many fail with an error.

For breadth, [`snippets/`](src/engines/java/__tests__/jdk/snippets/) holds some 3,160 one-line programs with real Java's answer: 1,820 with a mistake or more each, whose javac listing JavaTutor must give, and the rest valid, whose output it must print. A line tagged `[#111]` is one JavaTutor gets wrong today, waiting on that issue.

| Task | How |
|---|---|
| Add a snippet | Add a line to `snippets/compile-errors.txt` or `snippets/programs.txt`, then run `npm run test:java:snippets` |
| Compare syntax errors on programs with random mistakes | `npx tsx scripts/java-syntax-fuzz.ts [seed] [programs]` (needs JDK 21) |
| Look for new differences with random library calls | `npx tsx scripts/java-fuzz.ts [seed] [kinds] [programs of each]` (needs JDK 21) |
| Look for new differences with random classes, expressions and generics | `npx tsx scripts/java-language-fuzz.ts [seed] [kinds] [programs of each]` (needs JDK 21) |
| Compare every step's frames, variables and objects with a real JVM's debugger | `npx tsx scripts/java-steps.ts [filter \| file.java] [--show=n]` (needs JDK 21) |
| Add a program | Put `<name>.java` (and optionally `<name>.stdin`) in `cases/<category>/`, then run `npm run test:java:golden -- <category>/<name>` and commit both |
| Regenerate every golden | `npm run test:java:golden` (JDK 21's `java` on `PATH`, or set `JAVA_BIN`) |
| Check goldens are current, writing nothing | `npm run test:java:golden -- --check` |
| See every difference from real Java, case by case | `npx tsx scripts/java-diff.ts [filter]` |
| Regenerate the JDK's method names per library class (after adding a class to the stubs; needs JDK 21) | `npx tsx scripts/java-jdk-members.ts` |
| Print each step's frames and heap | `npx tsx scripts/java-viz.ts <case id \| file.java \| example:slug> [--final]` |
| Measure snapshot size and time | `npx tsx scripts/java-payload.ts [--quick]` |

### Testing the JS engine against Node

The JS engine runs your code for real, but it instruments it first, and the instrumentation can change what you see. [`src/engines/js/__tests__/node/`](src/engines/js/__tests__/node/) holds a corpus of JavaScript programs: typical intro-course programs, targeted checks (console output, async code, generators, errors, limits, strict mode, programs that name things `Date` or `postMessage` or replace built-in methods, …), programs that don't parse, and every shipped example. Each program has a committed golden file that records what Node 24 did when it ran the program as a browser runs a worker's script, timers included: what its console printed (line by line, stdout and stderr), every uncaught exception and unhandled rejection, which lines ran (V8's block coverage), and the final value of each top-level name. `npm test` runs each program through JSTutor exactly as the app does, in a worker (a Node thread standing in for the Web Worker), and checks:
- the console at the last step against Node's, text for text (JSTutor prints in Node's format, [#43](https://github.com/ctnelson1997/_tutor/issues/43));
- that the run ends as Node's did: normally, with the same uncaught exception, at the step cap for an endless loop, or with V8's syntax error;
- that every line that ran got a step, and that the last step shows the right final values;
- the snapshots: references resolve, lines are in the file, no instrumentation names leak, only reachable objects are drawn, and no frame is left at the end.

As for Java, checks that fail today are listed in `known-failures.json` with the roadmap issue ([#41](https://github.com/ctnelson1997/_tutor/issues/41)) that should fix them. They run as expected failures, and a fix that makes one pass turns the suite red until you delete the entry. The run ends with a summary in #41's terms: matches, layout-only differences, wrong output, wrong steps or state, failures, and parse errors.

| Task | How |
|---|---|
| Add a program | Put `<name>.js` in `cases/<category>/`, then run `npm run test:js:golden -- <category>/<name>` and commit both |
| Regenerate every golden | `npm run test:js:golden` (with Node 24; other versions are refused) |
| Check goldens are current, writing nothing | `npm run test:js:golden -- --check` |
| See every difference from Node, case by case | `npx tsx scripts/js-diff.ts [filter] [--issue=<n>]` |
| Compare every step's frames, variables and objects with V8's debugger | `npx tsx scripts/js-steps.ts [filter \| file.js] [--show=n]` |
| Print each step's frames and heap, and what Node printed | `npx tsx scripts/js-viz.ts <case id \| file.js \| example:slug> [--final] [--steps=a-b]` |
| Measure the reply's size and time | `npx tsx scripts/js-payload.ts [--quick]` |

### Testing the Python engine against CPython

The Python engine runs real CPython (Pyodide), but it traces the program, and the tracer decides what each step shows and can change what the program does. [`src/engines/py/__tests__/cpython/`](src/engines/py/__tests__/cpython/) holds a corpus of Python programs: typical CS1/CS2 programs (some reading `input()`), targeted checks (printing, numbers, scope and aliasing, data structures, OOP, comprehensions and generators, exceptions, the standard library, limits), programs CPython rejects, and every shipped example. Each program has a committed golden file recording what CPython 3.12 (the Pyodide release PyTutor loads, from the `pyodide` dev dependency) did: its output, any uncaught exception and its traceback, and a reference trace of every step of the program's own frames with each variable's value. `npm test` runs each program through PyTutor exactly as the browser's worker does, in a fresh interpreter, and checks:
- the output at the last step, and that the run ends as CPython's did (normally, with the same exception and the same traceback byte for byte, at the step cap for an endless loop, or with CPython's syntax error, its line and its display on the console);
- each step against CPython's trace: the same line and frames in order, with each variable's value and each function's return value, and no line CPython ran without a step;
- the final values of the module's variables;
- the frames waiting below the innermost, with their variables as they are at that step;
- every object on the heap: drawn as what it is, with everything it holds (or how many more), one card for one object, the same card from step to step, and two equal numbers as one object only where CPython has one;
- the variables' order: a function's as CPython's frame has them, the module's in the order they first appeared;
- the snapshots: references resolve, lines are in the file, no names that aren't the program's (in a frame, or among a class's attributes or an object's private ones), no engine internals in messages, and only reachable objects are drawn.

As for Java and JavaScript, checks that fail today are listed in `known-failures.json` with the roadmap issue ([#28](https://github.com/ctnelson1997/_tutor/issues/28)) that should fix them, run as expected failures, and a fix that makes one pass turns the suite red until you delete the entry. The run ends with a summary in #28's terms: matches, wrong output, wrong steps or state, failures, and syntax errors that differ.

| Task | How |
|---|---|
| Add a program | Put `<name>.py` (and `<name>.stdin` if it reads input) in `cases/<category>/`, then run `npm run test:py:golden -- <category>/<name>` and commit them |
| Regenerate every golden | `npm run test:py:golden` (two to three minutes; other Pyodide versions are refused) |
| Check goldens are current, writing nothing | `npm run test:py:golden -- --check` |
| See every difference from CPython, case by case | `npx tsx scripts/py-diff.ts [filter] [--issue=<n>]` |
| Show CPython's events and PyTutor's steps side by side | `npx tsx scripts/py-viz.ts <case id \| file.py \| example:slug> [--steps=a-b] [--final]` |
| Look for new differences with random programs that share and change objects | `npx tsx scripts/py-fuzz.ts [seed] [programs]` |
| Measure what runs cost to record and send | `npx tsx scripts/py-payload.ts [--quick]` |
| Check in a real browser that runs don't pile up interpreters | `npx tsx scripts/py-browser-memory.ts [runs]` (a headless Chromium: `CHROME_PATH`, else Playwright's, Chrome or Edge) |
| Check in a real browser that every corpus case runs as the suites run it (all three languages) | `npx tsx scripts/browser-corpus-check.ts [js\|py\|java] [filter]` (the app's own engine in a headless Chromium page, against the Node harness's reply) |
| Check in a real browser what the page does: running, stepping, stopping, editing, examples, share and embed links | `npx tsx scripts/page-browser-check.ts [name]` |
| Check in a real browser that exported files open and show their steps (all three languages) | `npm run build:viewer:all`, then `npx tsx scripts/export-browser-check.ts [js\|py\|java]` |

---

## Project Structure

```
src/
├── config/
│   └── branding.ts             # Build-time branding (reads VITE_* env vars)
├── engines/                    # Pluggable language engine system
│   ├── registry.ts             # getEngine(), getEngineSync(), SUPPORTED_LANGUAGES
│   ├── js/                     # JavaScript engine
│   │   ├── index.ts            # LanguageEngine implementation
│   │   ├── instrumenter.ts     # Acorn AST transform — injects runtime hooks
│   │   ├── runtime.ts          # The runtime, in a closure of its own: __capture__, serialization, heap registry, event loop
│   │   ├── primordials.ts      # The built-ins the runtime uses, captured before the program runs
│   │   ├── inspect.ts          # The console: Node's util.inspect and util.format
│   │   ├── iterators.ts        # What a Map's or Set's iterator has left, for the console
│   │   ├── executor.ts         # instrument → worker (the runtime, then the program as a script of its own) → snapshots
│   │   ├── examples.ts         # Built-in JS example snippets
│   │   ├── security.ts         # Shared-link check: which browser features the program's syntax tree reaches
│   │   └── __tests__/node/     # Differential corpus: JS programs + Node 24 goldens, known-failures.json
│   ├── py/                     # Python engine (Pyodide + sys.settrace)
│   │   ├── index.ts            # LanguageEngine implementation
│   │   ├── tracer.ts           # Python tracing script (sys.settrace) as a string
│   │   ├── clock.ts            # The clocks a Python program reads, put ahead by what it sleeps
│   │   ├── run.ts              # Runs a program through the tracer in a loaded Pyodide (the worker's 'run', shared with the tests)
│   │   ├── session.ts          # A fresh interpreter for each run, restored from a memory snapshot
│   │   ├── worker.ts           # Persistent Pyodide Web Worker (module worker)
│   │   ├── immediate.ts        # The worker's setImmediate, so each interpreter is released after its run
│   │   ├── executor.ts         # Pyodide worker lifecycle management
│   │   ├── examples.ts         # Python example snippets
│   │   └── security.ts         # Suspicious code pattern detection
│   └── java/                   # Java engine (parser → AST → binder → evaluator)
│       ├── index.ts            # LanguageEngine implementation
│       ├── interpreter.ts      # JavaInterpreter: runs the three stages; a program javac would reject stops before any step
│       ├── ast/                # The Java AST: node types, CST → AST conversion, printer (#12)
│       ├── semantic/           # The binder: library stubs, static types, name resolution, overloads (#13), javac's checks of declarations (#111) and flow (#23)
│       ├── eval/               # The evaluator: frames on an explicit stack, pythontutor.com-style steps, heap drawing (#14)
│       ├── references.ts       # Reference model: assignable variables (locals, fields, statics, array elements)
│       ├── numeric.ts          # Java arithmetic: promotion, conversions, operators, exact long, float, Float.toString
│       ├── literals.ts         # Literal values: numbers (hex/octal/binary, L/f suffixes), strings, chars, text blocks
│       ├── errors.ts           # InterpreterError, JavaRuntimeError (NullPointerException, …), UnsupportedFeatureError
│       ├── parser.ts           # java-parser wrapper: parseJava(), CST navigation helpers
│       ├── syntax.ts           # javac's syntax errors: a recognizer of the grammar that reports and recovers as javac's parser does
│       ├── compileErrors.ts    # Compile errors as javac lists them
│       ├── types.ts            # Java runtime type system (primitives, strings, arrays, objects)
│       ├── executor.ts         # Ephemeral Web Worker executor (passes stdin through)
│       ├── worker.ts           # Web Worker: posts runJava()'s reply
│       ├── run.ts              # runJava(): parse + interpret, building the worker's reply (steps, and why a run stopped early)
│       ├── examples.ts         # Java example snippets, including visualization-friendly OOP data structures
│       ├── security.ts         # Suspicious code pattern detection
│       ├── stdlib/             # Emulated standard library (Math, wrappers, Arrays, collections, Scanner, Random, functions, streams, …)
│       └── __tests__/jdk/      # Differential corpus: Java programs + JDK 21 goldens, known-failures.json
├── engine/
│   └── executor.ts             # Thin dispatcher: store → engine → store
├── components/
│   ├── AppNavbar.tsx           # Navbar (Sandbox / Examples / About) — Examples uses cascading category submenus
│   ├── ControlBar.tsx          # Visualize / step controls / share / embed / export
│   ├── EditorPanel.tsx         # CodeMirror editor with line/sub-line highlight + condition badges
│   ├── VisualizationPanel.tsx
│   ├── FramesView.tsx          # Recursive call stack + block scopes, closures, this context
│   ├── HeapView.tsx            # Heap object cards with frame filter + hide functions toggle
│   ├── PointerArrows.tsx       # SVG overlay drawing reference arrows
│   ├── ConsolePanel.tsx        # Captured console output
│   ├── ExportModal.tsx         # "Export as standalone HTML" modal triggered from ControlBar (mounted only while shown)
│   ├── ErrorBoundary.tsx       # A render error shows a message, not a blank page: the routes', the viewer's, a step's
│   ├── UnknownLanguage.tsx     # A share/embed link for a language this build doesn't run
│   ├── ViewerRoot.tsx          # What viewer.html renders: error boundary + MemoryRouter + ViewerApp
│   ├── ViewerApp.tsx           # Wrapper used by viewer.html — minimal navbar + <App embed viewer />
│   └── ExamplePicker.tsx       # Dropdown shown in the viewer when __EXAMPLES__ has 2+ entries
├── pages/
│   ├── AboutPage.tsx           # About / usage guide (branding-driven)
│   ├── ExamplePage.tsx         # Loads a built-in example by slug
│   ├── ShareWarningPage.tsx    # Security interstitial for shared-code links
│   └── EmbedPage.tsx           # Iframe-friendly embed mode
├── store/
│   └── useStore.ts             # Zustand store (language, code, snapshots, step, view options)
├── types/
│   ├── snapshot.ts             # ExecutionSnapshot, StackFrame, HeapObject, etc.
│   ├── engine.ts               # LanguageEngine interface, LanguageId, CodeExample
│   └── viewer.ts               # ViewerExample shape + window.__EXAMPLES__ declaration
├── utils/
│   ├── share.ts                # LZ-string URL compression
│   ├── diffSnapshots.ts        # Detects changed values between steps (yellow flash)
│   ├── promoteToHeap.ts        # Promotes inline primitives to heap objects (Python reference mode), one per object CPython has
│   ├── exportHtml.ts           # Splices examples into the viewer template + downloads (Export feature)
│   ├── snapshotPacking.ts      # Exported steps as a table: each shared part once (a 5,000-step run in a few MB)
│   ├── viewerExamples.ts       # Reads an exported example's steps (packed, or a v2 file's plain list) into the store
│   ├── editorSync.ts           # Tells the student's edits (which end the steps) from the store's code copied into the editor
│   └── runError.ts             # Labels for how a run ended early (error banner, step bar)
├── App.tsx                     # Main layout (resizable split, keyboard shortcuts: utils/shortcuts.ts)
├── main.tsx                    # React entry point + HashRouter routes
├── viewer-main.tsx             # Entry point for viewer-<lang>.html builds (reads window.__EXAMPLES__)
├── env.d.ts                    # TypeScript declarations for VITE_* env vars
└── index.css                   # Custom styles (layout, animations, condition badges, scope sections)

# Root config files
.env.js                         # JS build branding (VITE_APP_NAME=JSTutor, etc.)
.env.py                         # Python build branding (VITE_APP_NAME=PyTutor, etc.)
.env.java                       # Java build branding (VITE_APP_NAME=JavaTutor, etc.)
viewer.html                     # HTML entry for the viewer-<lang> build (contains the __EXAMPLES__ placeholder)
vite.config.ts                  # Build config — mode-based outDir + language targeting + singlefile viewer mode
scripts/                        # Dev tools, run with tsx: java-golden.ts (JDK goldens), java-diff.ts, java-viz.ts, java-payload.ts, java-snippets.ts (one-line programs against JDK 21), java-fuzz.ts (random library calls against JDK 21), java-language-fuzz.ts (random classes, expressions and generics), java-steps.ts and java-steps/ (each step against a real JVM's debugger), java-batch.ts and java-batch/ (many Java programs in one JVM), js-golden.ts (Node goldens), js-diff.ts, js-viz.ts, js-payload.ts, js-steps.ts and js-steps/ (each step against V8's debugger), py-golden.ts (CPython goldens), py-diff.ts, py-viz.ts, py-fuzz.ts (random programs, every object of every step against CPython), py-measure.ts, py-payload.ts, py-browser-memory.ts, export-browser-check.ts (exported files in a real browser), browser-corpus-check.ts (the corpora in a real browser), page-browser-check.ts (the page around the engines in a real browser), chromium.ts (the headless Chromium they drive)
```

---

## Key Design Decisions

**Single-language builds** — each `npm run build:<lang>` produces a standalone site bundling only that language's engine. Vite's `--mode` flag loads the matching `.env.<mode>` file, and `import.meta.env.VITE_LANGUAGE` is statically replaced at build time so tree-shaking eliminates the unused engines entirely.

**Branding via env vars** — app name, colors, domain, and tagline are defined in `.env.js` / `.env.py` / `.env.java` and flow through `src/config/branding.ts` to all components. No hardcoded "JSTutor" strings exist in the UI code.

**JS engine: Native JS in disposable Web Workers** — code runs as real JavaScript in blob-URL workers, so the full Web API surface is available. A fresh worker is created for each run; no shared state can leak between executions. Its steps follow pythontutor.com, as the Python and Java engines' do: a capture before each statement, a step at each condition with the variables it sees, a step entering each function call and one returning (with the value, or `undefined` at the closing brace), and the final state last. A step shows every frame as it is at that moment, checked against V8's own debugger: a variable a callback changed in the function waiting for it, what the last statement before a return did, a block's variable apart from the one it hides. A frame is on the stack only while its code runs: a function's stays while its `finally` block does, a loop's goes at `break` or `continue`, and a generator's or async function's leaves at each `yield` or `await` and comes back when it resumes. Asynchronous code runs before the visualization ends: promise callbacks, `await` continuations and timers take steps in the order Node runs them, each callback's first step labeled (`setTimeout callback`, `promise callback`, `resumed after await`) with its frame alone under Global. Timers run by virtual time, so a 2-second `setTimeout` takes no time, and a rejected promise nothing handles ends the run as Node ends it. The console prints what `node` prints (`[ 1, 2, 3 ]`, `Map(1) { 1 => 'a' }`, `[ 1, <1 empty item>, 3 ]`, `Point { x: 1 }`, `[Function: greet]`), with printf-style `%s`/`%d`/`%o` and every console method (`table`, `group`, `count`, `assert`, `dir`, `time`); `console.error` and `console.warn` go to stderr, shown in red in program order. Printing never calls the program's getters or `toJSON`. Every place code can run is visualized: labeled loops, class fields holding arrow functions, `static {}` blocks, and callbacks wherever they are written (`new Promise(…)`, `a.map(f).filter(g)`, `!function () {…}()`); syntax the engine doesn't know yet stops the program with a message naming it, rather than running unseen. Each step shares what didn't change with the steps before it, so even 5,000 steps of an insertion sort take under 2 MB to send from the worker. The program runs as a script of its own, as a browser runs a worker's script: a top-level `'use strict'` applies, `eval` works, and a `var` is a global that can't be deleted. The engine's own code is kept apart from it and uses the browser's built-ins as they were before the program ran, so a program that writes its own `Date` class, names a function `postMessage` or `Map`, or monkey-patches `Array.prototype.push` runs as it does in Node, and `console.log(this)` shows the program's globals only. Drawing a step never runs the program's code: getters are drawn as `<getter>`, a proxy as its target (no trap runs), a `Map` subclass's own `forEach` isn't called, and an invalid date is drawn as `Invalid Date`. Closures show the outer variables a function uses, not its own variables of the same name, and a variable still in its temporal dead zone is left out rather than crashing the run. A `var` declared inside a loop or `if` stays in its frame after the block, a derived class's constructor shows `this` once `super()` returns, a class (`Class: Dog`) and an object made with it (`Object: Dog`) are told apart, with their static members and private fields (`#balance`), a match shows its `index` and `groups` under its elements, a variable assigned without a declaration is shown as the global it is, and a `BigInt` shows as `10n`. A run stops itself after 8.5 seconds, keeping its steps, rather than being killed at 10 seconds: a typed array is drawn as its first 100 elements, a loop that takes no step can run millions of times, and the console keeps at most 10,000 lines. A settled promise prints with its value (`Promise { 42 }`), `Date.now()` moves with the virtual timers, the run waits for `fetch`, and an uncaught object prints as the console prints it (`{ code: 404 }`). Values are drawn as what they are: `NaN`, `Infinity` and `-0` as themselves, an array's holes as `empty`, Symbol keys as `[Symbol(id)]`, and an object used as a Map key as an arrow to that object. A program that doesn't parse gets the browser's own message and line (`SyntaxError: missing ) after argument list`), marked in the editor and listed on the console with a caret under the mistake. The program can't tell it is being traced: `fn.toString()` returns the function as written, and a stack trace names its own functions and lines (`at divide (main.js:2)`). Chrome's DevTools would show the same values in their own style.

**Python engine: Pyodide + sys.settrace** — CPython compiled to WebAssembly runs in a persistent module Web Worker, each program in a fresh interpreter restored in about a tenth of a second from a memory snapshot taken once, so a program that patches a module, replaces a builtin or redirects `sys.stdout` can't change the next run. Each interpreter is released after its run, so the tab's memory stays flat however many times a student runs a program (it grew by about 30 MB a run before #79). Python's built-in `sys.settrace()` intercepts call/line/return events to build snapshots without needing an AST transformer. Pyodide is loaded eagerly from CDN at page load to minimize wait time on first run. The program reaches Python as data, so a source runs as written whatever its last character. It runs as `python main.py` runs it: as the `__main__` module, so `unittest.main()` runs its tests, `doctest.testmod()` checks its docstrings and pickle finds its classes, with `__file__` and `sys.argv` as CPython has them. Values show as Python writes them: `5.0` (not `5`), `-0.0`, `1e+16`, every digit of `2 ** 100`, `(3+4j)`, `True` and `None`. Strings show their spaces and escapes (`"a  b"`, `"line1\nline2"`, `"x\ty"`, `"   "`), and a dict's keys `1`, `'1'` and `''` are three different keys, as in JSTutor's Maps. Each step shows every variable the program has, as pythontutor.com lists them: a function's parameters then its locals, the module's in the order they first appeared, and a class body's `__init__`, `__repr__` and other methods as it defines them (a variable named `list` or `max` too). A class is drawn with its bases, its class attributes and the methods you wrote (`@staticmethod`, `@classmethod`, `@property` and `@cached_property` ones labeled so), an Enum member as `Color.RED` with its value and attributes, a `deque`, `range`, `Fraction`, date, slice, `partial`, `array`, `StringIO` or generator by what it holds, `str.upper` as a function, a `Counter`, `defaultdict(list)`, `OrderedDict` or list subclass with its own class (and its order, and its attributes), a set as unordered cells, a big list's first 100 items with how many more it holds, a function with its parameters, its default values (a mutable default keeps its list between calls) and the variables it closes over (each counter's `count`, which a running closure shows in its frame's Closure section), and an imported module as one object by its name, never in full, so `import json` costs a step a few bytes instead of hundreds of objects. What Python or a library adds on its own (a dataclass's generated `__init__`, an Enum's `_member_map_`, an ABC's `_abc_impl`) isn't shown; an object's private attributes are, when your code names them (`self._balance`). Drawing a program's objects never runs its code (a class's `__getattr__`, `__len__` or `__repr__`), the recursion limit is the one `python main.py` has, and a program that replaces builtins or `sys.stdout` runs as it does in CPython. "Show primitives as references" draws the objects CPython has: a 1000 computed at run time and a literal 1000 are two cards, `x = x + 1` points `x` at another card, and each card keeps its id from step to step, so `is` matches the picture. Tracing doesn't change what the program does: the tracer keeps none of its objects alive, so a `__del__` runs where the object is released (with its steps), weak references empty and `sys.getrefcount` counts what CPython counts; a program's own `sys.settrace` gets its events without turning the visualizer off; and `sys.stdout`, `sys.stderr` and `sys.stdin` are CPython's TextIOWrappers (`reconfigure`, `sys.stdin.buffer.readline`). List, set and dict comprehensions get a frame of their own, as before Python 3.12 inlined them (one step per iteration, the calls they make on top, the collection they build as their return value), without running any of the program's code twice, and without the program seeing them: a traceback it prints, `sys._getframe` and an unbound variable's `UnboundLocalError` are CPython 3.12's. The module's frame is the Global frame, and a method's frame is named with its class (`Dog.__init__`). A step where an exception is raised shows it (`raises ValueError: …`), caught or not, a generator's yields are labeled `yield ↵`, and a function whose `for` loop ended at a custom iterator's `StopIteration` still shows its return. `input()` reads the text typed in the editor's stdin panel, a line per call (`EOFError` when it runs out), and the console shows what it read after the prompt, marked as input, as a terminal shows typing. Each step costs what changed since the one before: the tracer reuses every frame, variable, object and line of output that didn't change, and the worker sends each once, so a 5,000-step insertion sort of 300 numbers posts about 1 MB (45 MB before), and recursion 900 deep runs to its end in under 2 seconds instead of being killed. A container of numbers and strings costs a step one comparison, an int of millions of digits is drawn by its size at once, a print of a million lines keeps the first 10,000 and stops with a notice, as every tutor's console does, so a 100 x 100 grid filled cell by cell reaches the 5,000-step cap in a few seconds. A program with a syntax error doesn't run: the editor marks its line and the console shows what `python main.py` prints (`File "main.py", line 3`, the line, carets under the mistake, `SyntaxError: expected ':'`). An uncaught exception's traceback is CPython's too, with the carets under the failing expression, the exception it was raised from or while handling, and a runaway recursion's repeated lines folded. Output is captured at `sys.stdout` and `sys.stderr`, so `print(end=…, sep=…, file=…)`, `sys.stdout.write`, warnings, `traceback.print_exc()` and `contextlib.redirect_stdout` behave as in CPython, and stderr shows in red among the program's other output, in order.

**Java engine: parser, binder, evaluator** — Java source is parsed with java-parser (Chevrotain-based) and converted to an AST. A binder then does what javac's front end does: it resolves every name, gives every expression its type, picks overloads and constructors by argument type, infers generic type arguments, and makes conversions (widening, boxing, unboxing, casts) explicit. A program javac would reject doesn't run: the console lists its errors exactly as javac does (`Main.java:5: error: cannot find symbol`, the line, a caret, `symbol:   variable z`), all of them, in javac's order, and the editor marks each line. Besides type errors, that includes javac's flow checks (unreachable code, a missing return, a variable that might not have been initialized, a `final` assigned twice, an unreported checked exception), a misspelled library method (`s.lenght()`), and syntax errors in javac's words (`';' expected`, `reached end of file while parsing`, `unclosed string literal`). The caret goes where javac puts it (under the `/` of `int avg = total / 2.0;`, the `(` of `int r = Math.sqrt(16);`), a `}` that closes `main` too early is reported where javac first goes wrong, not at the end of the file, and the classic slips get javac's own messages: `List<int>` (`unexpected type`), `system.out.println` (`package system does not exist`), `System.out.println(f())` of a void method, `super(…)` after a constructor's first statement, a method declared inside `main`. After a syntax error JavaTutor lists javac's first error, where javac sometimes goes on to report more. The evaluator runs the bound program with Java frames on its own stack, so deep recursion doesn't depend on JavaScript's stack: a recursion thousands of calls deep finishes as in Java (calls deeper than the steps can show run without steps, and the next step says how many), a `toString()` that recurses through string concatenation, `String.valueOf`, `sb.append` or `println`, and a `hashCode()` or `equals()` through `Objects.hash` or `Objects.equals`, go as deep, and only an endless recursion becomes a catchable `StackOverflowError`, at 10,000 frames. Each step draws again only the objects that changed, so a program with a thousand objects alive steps as fast as one with ten, and a step that changes no reference between objects (a number stored in a field, a loop variable moving along a list, a list asked for its size or an element) doesn't look at the other objects at all: 5,000 steps over 3,000 live objects take about half a second. Steps follow pythontutor.com: each step shows the state before its line runs, and entering and returning from a method (with the returned value) are steps of their own. Supports Java primitives, strings, arrays of any dimension, classes with fields, constructors and initializers, inheritance (abstract classes, `super`, overriding, hidden fields), interfaces with default methods (the most specific one runs, as in Java, and two unrelated ones are javac's error), Object's methods (`equals`, `hashCode`, `toString`, `getClass()`, array `clone()`), nested static classes, inner, local and anonymous classes (an inner class of a generic class keeps its type arguments, `Ring<String>.Cursor`, and inner classes nest), enums, records, lambdas and method references (drawn as function objects with what they captured, their calls in frames named as javac names them), the collections' functional methods, comparators built with `Comparator.comparing` (every sort is Java's TimSort, so a comparator or `compareTo` is called exactly as Java calls it, whatever the browser), lazy streams with the common collectors, `Optional`, overloads, varargs, generics, boxing (with the `Integer` cache, and `true ? Integer.valueOf(1) : Double.valueOf(2.0)` promoted to 1.0 as Java does), `final` instance constants read as javac inlines them, casts, recursion, and Java's statements. javac's class-model errors (a missing implementation of an abstract method, cyclic inheritance, an incompatible override, a final or static method overridden, weaker access such as a `toString()` that isn't `public`, two methods or fields with one name, a method missing its body, `void greet(); { … }`, recursive constructors, a switch on a `double`, a duplicate, unreachable or non-exhaustive case, a misspelled import) stop the program before it runs, with javac's own listing. Idioms javac accepts run as written: `yield` of a variable in a switch expression, the Dijkstra queue `new PriorityQueue<>(Comparator.comparingInt(a -> a[1]))`, sorting a map's entries with `Map.Entry.comparingByValue()`, and a pattern variable after `while (!(o instanceof Integer i))`. The library calls your methods as Java's does, only where they override its own: an `equals(Point p)` that only overloads `equals(Object)` isn't used by `contains` or a `HashSet`, and a class with `compareTo` that doesn't implement `Comparable` can't be sorted (a `ClassCastException`, or javac's error for `Collections.sort`), the two classic bugs the visualization now shows. And the textbook `hashCode() { return Objects.hash(x, y); }` gives equal objects equal hash codes, so they work as `HashMap` and `HashSet` keys. A single source may declare **multiple top-level classes** — the class defining `main` is the entry point, and `ClassName.method(...)` dispatches a static call to another class (the tester + logic split common in coursework). Dotted names and assignment targets (`a.b.c = v`, `arr[i].f++`, `Main.count += 1`) all resolve through one reference model, with Java's evaluation order, `NullPointerException` on null receivers, array bounds checks (an array never grows: an off-by-one `System.arraycopy` or `Arrays.fill` range throws as in Java), `ArrayStoreException` for an `Integer` stored into a `String[]` seen as an `Object[]`, and compound assignment narrowing back to the variable's type. Each class has its own static fields, and a class is initialized lazily at its first use, as in Java. Runs in disposable Web Workers like the JS engine.

The Python engine runs real CPython, but in a browser: `time.sleep(1)` doesn't wait, but every clock the program reads says a second passed; `asyncio.run()` gets an event loop with a virtual clock (`asyncio.sleep(10)` takes no time either; tasks run in CPython's order; no network or subprocesses), starting a thread stops the program with "Threads aren't supported in PyTutor yet", `open(0)` reads the stdin panel as `input()` does, and `breakpoint()` and `pdb.set_trace()` do nothing, since the visualizer is the debugger. CLAUDE.md lists these limits.

The Java engine is a teaching-oriented subset, not a full JVM. It does not currently support extending a library class other than an exception, a collection, `Random`, `Number` or `Thread`, files or the network, or reflection. These stop the program with an "isn't supported in JavaTutor yet" message that names the line. (Multiple top-level classes, interfaces, and `try`/`catch` exceptions *are* supported, and so are nested classes that share a name: a list's and a tree's `Node` are drawn as `MyList.Node` and `MyTree.Node`.) Its standard library is an emulated subset (the classes listed above), not the real JDK — a method the real class has but the subset lacks stops the program with "`Math.fma()` isn't supported in JavaTutor yet" when called.

**A run that ends early keeps its steps** — in all three engines, an uncaught exception, the 5,000-step cap or the time budget ends the run but keeps every step recorded so far. The error shows at the last step: a banner with the line (marked in the editor), and what the program printed to stderr (a Java stack trace, a Python traceback) in the console. Java also records a step where a runtime exception such as `/ by zero` starts, so a caught one shows the method that threw it. A Java recursion more than 10,000 calls deep becomes a catchable `StackOverflowError`, and an internal engine failure is reported without JavaScript text; a failure of PyTutor itself is reported as such, never as Pyodide's traceback. Only a program that doesn't compile, or code that runs 10 seconds without yielding, produces no steps.

**Steps share what didn't change** — consecutive snapshots reuse every frame, variable, heap object and output line that is unchanged (`src/utils/snapshotSharing.ts`), so a run costs what changes at each step rather than the whole heap again. The Java engine shares as it records, so its worker sends far less (an insertion sort of 300 ints: 75 MB before, 2.3 MB now), and so do the JavaScript runtime and the Python tracer; the store shares the steps of every engine.

**What a Java step shows** — the frames and heap show the program's real state:
- **Static fields** appear in a "Static fields" frame before `main`'s, as `Main.moves`. A class's static fields appear when the class is initialized, at its first use, as in Java.
- **Only objects the program can still reach** are drawn: from a variable, `this` or a static field. An array replaced by `Arrays.copyOf`, or the copy a `for (k : map.keySet())` loop walks, disappears the way garbage would.
- **A local declared without a value** (`int count;`) isn't shown until it is assigned. Reading it before every path assigns it is javac's "might not have been initialized", reported before the program runs.
- **Blocks are labeled by construct** (`for`, `if`, `try`, `catch`, `finally`), and `this` is shown apart from the variables.
- **Values show as Java writes them**: a `char` as `'B'` (not like the String `"B"`), a whole-number `double` as `5.0` (and a large one as `1.0E7`, as `println` prints it), a `float` with the digits Java prints, a `long` exactly, and a String with its escapes (`"a\nb"`).
- **Big arrays and collections are drawn in part**: the first 100 elements (50 entries of a map), then how many more there are, with the size in the card's title
- **Map keys are values too**: an object used as a key is on the heap with an arrow from its entry, and `"1"`, `1`, `'1'` and `1L` look different
- **Library objects show their state**: a `Scanner` the input it has left (line breaks as `\n`, so the `nextInt`/`nextLine` gotcha is visible), an `Iterator` its collection and cursor, and a `Random` its seed.

**TDZ-aware instrumentation** — `let`/`const` declarations are tracked incrementally so the visualizer never reads variables before they are initialized.

**Block scopes rendered inline** — `for`, `while`, and `do...while` loop bodies with `let`/`const` appear as nested sections inside their parent frame card rather than as separate call-stack entries.

**Closure & `this` tracking** — when a nested function executes, variables closed over from enclosing scopes are displayed in a dedicated "Closure" section. Method calls show the `this` receiver object.

**Sub-line for-loop highlighting** — for-loop init, condition, and update expressions carry column ranges through the snapshot pipeline, enabling precise sub-expression highlighting in the editor instead of whole-line highlighting.

**URL-based sharing** — the Share button LZ-string-compresses the code into the URL, with the stdin panel's text when the program reads input (a shared `Scanner`, `input()` or `prompt()` program runs with its author's input). Shared links open a security interstitial with a read-only code preview and a static analysis scan before execution. View options (like "hide functions") are encoded as query parameters.

**Standalone HTML export** — the Export button (next to Share/Embed) downloads a self-contained `.html` file. The flow:

1. The viewer build (`vite build --mode viewer-<lang>` with [vite-plugin-singlefile](https://github.com/richardtallent/vite-plugin-singlefile)) bundles the React app + the target engine into a single HTML file at `docs/viewer-<lang>.html`, with an empty `window.__EXAMPLES__ = []` between explicit `EXPORT_PLACEHOLDER_START` / `EXPORT_PLACEHOLDER_END` markers.
2. When the user clicks Export, the live app calls `runCode` (if needed) to capture snapshots, fetches `./viewer-<lang>.html` from the same origin, then splices the example object into the placeholder via `src/utils/exportHtml.ts`, as JSON with `<`, `>`, `&`, U+2028 and U+2029 written as `\u` escapes (#54), so no string in the code, the input, the output or a value can end the `<script>` element or put HTML into the page.
   The steps are stored packed (`src/utils/snapshotPacking.ts`): every part the steps share (a frame, an object, the output so far) is written once, and a list that grows from step to step only with what it gained, so a 5,000-step run of a 50 x 50 grid is about 2.4 MB, where its steps as plain JSON are hundreds of MB. The dialog works out the size when it opens, not after every run.
3. The resulting HTML downloads as a single file. Recipients can open it offline and edit/re-run code with the full engine onboard. A Python file shows its recorded steps offline too, but running Python code loads the Python engine (Pyodide, about 12 MB) from the CDN, which the export dialog says; bundling it would make every exported file about 19.6 MB.
4. To combine multiple visualizations, paste additional example objects into the `__EXAMPLES__` array between the placeholder markers — the viewer shows a picker in the navbar whenever the array has 2+ entries.

The Python and Java engines use Vite's `?worker&inline` syntax for their Web Workers so the workers serialize as base64 blob URLs inside the singlefile bundle.

**Versioned, upgradeable engine** — the viewer build tags the inlined engine `<script>` with `data-tutor-engine="X.Y.Z"` (taken from `package.json` at build time), exposes the same string at runtime as `window.__TUTOR_ENGINE_VERSION__`, and shows it as `engine vX.Y.Z` in the viewer's navbar. A block comment above the engine script in every exported file documents the upgrade procedure:

1. Download a fresh `viewer-<lang>.html` from the live site (or rebuild it locally).
2. In a text editor, replace **only** the `<script ... data-tutor-engine="...">` block in the old export with the new one.
3. Save — the `window.__EXAMPLES__` array above the engine block is preserved.

The splice utility uses `lastIndexOf` to find the `tutor-examples` script tag so any false positives inside the bundled engine source (e.g. the marker text appearing in string literals) can't shadow the real placeholder block at the bottom of the file.

**Data schema versioning** — independent of the engine version, every example carries a `schemaVersion` field (now `3`: the packed steps) (declared by `CURRENT_EXAMPLE_SCHEMA_VERSION` in `src/types/viewer.ts`). The viewer compares this against its own supported version on load. If an example was produced by a newer engine than the one running, the viewer renders a dismissible warning banner above the navbar but still attempts to display the visualization. Bumping the schema is a deliberate, documented act — increment the constant whenever a snapshot/example field changes in a way the previous engine wouldn't tolerate.

---

## Built With

- [React](https://react.dev) 19 + [TypeScript](https://www.typescriptlang.org) 5.9
- [Vite](https://vite.dev) 7 — build tooling, dev server, HMR, multi-mode builds
- [React Bootstrap](https://react-bootstrap.github.io) / [Bootstrap](https://getbootstrap.com) 5
- [CodeMirror 6](https://codemirror.net) — code editor (with `@codemirror/lang-javascript` and `@codemirror/lang-python`)
- [Acorn](https://github.com/acornjs/acorn) — JavaScript parser (AST instrumentation)
- [Astring](https://github.com/davidbonnet/astring) — JavaScript code generator
- [Pyodide](https://pyodide.org) — CPython compiled to WebAssembly (Python engine, loaded from CDN)
- [java-parser](https://github.com/nicolo-ribaudo/java-parser) — Chevrotain-based Java parser (Java engine, CST interpretation)
- [Zustand](https://zustand.docs.pmnd.rs) — state management
- [React Router](https://reactrouter.com) 7 — client-side routing (HashRouter)
- [lz-string](https://github.com/pieroxy/lz-string) — URL-compressed share links

---

## Deployment

Each language target builds into `docs/` and deploys to its own domain:

```bash
npm run build:js     # outputs to docs/  → jstutor.org
npm run build:py     # outputs to docs/  → pytutor.org
npm run build:java   # outputs to docs/  → javatutor.org
npm run build:all    # build all three in turn (a check: docs/ ends with Java's)
```

`docs/` is gitignored, and nothing in this repository deploys it: each site is deployed from a local build of its target. Each main build empties `docs/`, so build and deploy one target at a time. Each site has a repository of its own ([jstutor](https://github.com/ctnelson1997/jstutor), [pytutor](https://github.com/ctnelson1997/pytutor), [javatutor](https://github.com/ctnelson1997/javatutor)), served by GitHub Pages; open the built site and an exported file in a browser before pushing one. The CNAME file is generated at build time based on the target language. HashRouter is used so all routes resolve correctly without server rewrites.

CI (`.github/workflows/ci.yml`) runs the linter, the type check, all six builds and every test suite on each push to `main` and each pull request.

---

## License

GPL-3.0 — Copyright 2026 [Cole Nelson](https://coletnelson.us), University of Wisconsin–Madison ([cs.wisc.edu](https://cs.wisc.edu)). See [LICENSE](LICENSE) for details.
