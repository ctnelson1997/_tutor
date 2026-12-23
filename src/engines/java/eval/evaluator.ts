/**
 * The new Java core's evaluator (#14): runs the bound tree (semantic/) and
 * records the steps the UI shows.
 *
 * Java calls don't run on the JavaScript stack. Each Java frame runs as a
 * generator; a call yields the new frame to a trampoline (`drive`), which
 * keeps the frames on an explicit stack and resumes the caller with the
 * result. JavaScript's stack depth is independent of Java's recursion depth,
 * and recursing past `maxDepth` frames is a StackOverflowError a program can
 * catch. Calls deeper than the steps can show run without steps (#73).
 *
 * An expression that can't call a method of the program (no user calls,
 * object creation or class initialization in it) is evaluated by plain
 * recursion (`pv`); others by the generator (`gv`), which yields frames.
 *
 * Steps follow pythontutor.com (#24): a step shows the state *before* its
 * line runs. There is one before each statement (and each loop test), one
 * when a method is entered (its parameters bound, before its first line),
 * one when it returns (showing `return ↵` with the value), one where an
 * exception is raised, and a last one when main returns, showing the final
 * state.
 */

import type { ConsoleLine, ExecutionSnapshot, StackFrame, Variable, RunError } from '../../../types/snapshot';
import { SnapshotSharer } from '../../../utils/snapshotSharing';
import type * as B from '../semantic/bound';
import type { ClassSymbol, MethodSymbol, FieldSymbol, LocalSymbol, ConstValue } from '../semantic/symbols';
import { type ClassT, type JType, sameType, runtimeTypeName, unboxedType, UNBOX_OF, erasure, asSuper, classType, substitute, typeArgMap, extendsInterface, erasedSimpleName } from '../semantic/types';
import { nullArgument } from '../stdlib/nullArguments';
import { library } from '../semantic/binder';
import { milliseconds } from '../stdlib/concurrent';
import { CONCURRENT, type JavaThread, MONITOR_METHODS, Threads, type Wait, isConcurrent } from './threads';
import { InterpreterError, JavaRuntimeError, UnsupportedFeatureError, nullPointer } from '../errors';
import { type Reference, type VariableSlot, assignmentConversion, slotReference, fieldReference, arrayElementReference } from '../references';
import { binaryOperation, unaryOperation, castPrimitive, stepped, numericValue } from '../numeric';
import {
  type JavaValue,
  type JavaHeapEntry,
  type JavaObject,
  type JavaObjectRef,
  type JavaPrimitive,
  type JavaPrimitiveType,
  isJavaArray,
  isJavaObject,
  isBuiltinObject,
  isLibraryObject,
  libraryClass,
  identityHash,
  arrayClassName,
  classCastMessage,
  qualifiedLibraryName,
  defaultElements,
  defaultValue,
  javaValueToBoolean,
  javaValueToNumber,
  javaValueToString,
  javaInt,
  javaBool,
  javaString,
  internedString,
  sameString,
  javaNull,
  collectionElements,
  mapContents,
  startReading,
} from '../types';
import {
  type StdlibContext,
  HaltSignal,
  StdlibError,
  StdlibThrow,
  callStaticMethod,
  getStaticField,
  newBuiltin,
  callInstanceMethod,
  forEachIterator,
  stringMethod,
  stringBuilderMethod,
  newStringBuilder,
  boxedMethod,
  newString,
  isExceptionClass,
  newException,
  formatException,
  throwableState,
  throwableFromArgs,
  qualifiedExceptionName,
  isKnownLibraryType,
  isLibraryInstance,
  isLibrarySubtype,
  runtimeClass,
  isStringType,
  isBoxedInstanceOf,
  identityHashCode,
  hashCodeOf,
  definedClass,
  addStandardStreams,
  SYSTEM_OUT_ID,
  SYSTEM_ERR_ID,
  SYSTEM_IN_ID,
  systemInMethod,
  printMethod,
  bytesText,
  writeText,
  enumValues,
  libraryHashCode,
  valuesEqual,
  libraryEquals,
  elementsOf,
  selfCalling,
  FILLED_BY,
  LIST_LIKE,
  SET_LIKE,
  MAP_LIKE,
} from '../stdlib';
import { javaToRuntime, HeapDrawing } from './display';
import { applyFunction, functionalMethod, isOptionalClass, optionalText } from '../stdlib/functional';
import { newSpliterator } from '../stdlib/streams';

// ── Limits ──

/** How long a run may go before it is stopped (tests lower them). */
export interface RunLimits {
  /** Steps recorded before the run is stopped. */
  maxSteps: number;
  /** Steps and loop iterations, recorded or not. */
  maxWork: number;
  /** Milliseconds, checked every 1024 units of work. */
  timeBudgetMs: number;
  /** Java frames whose calls take steps: a deeper call runs without steps (#73). */
  shownDepth: number;
  /** Java frames before a call throws StackOverflowError, about as deep as `java`'s default stack lets a small method recurse (#73). */
  maxDepth: number;
}

export const DEFAULT_LIMITS: RunLimits = { maxSteps: 5000, maxWork: 1_000_000, timeBudgetMs: 8_500, shownDepth: 2000, maxDepth: 10_000 };

/** Output kept, both streams together, as JSTutor's console keeps (#91): past it, the run stops (#56). */
export const MAX_OUTPUT_LINES = 10_000;
export const MAX_OUTPUT_CHARS = 1_000_000;

/** What a run reports. */
export interface ExecuteResult {
  snapshots: ExecutionSnapshot[];
  /** A one-line summary of how the run failed, e.g. `Exception in thread "main" java.lang.ArithmeticException: / by zero`. */
  error?: string;
  /** Why the run stopped early, for the UI: kind, line, and what stderr would show. */
  failure?: RunError;
}

/** The name of the frame that holds static fields, shown before main's. */
export const STATIC_FIELDS_FRAME = 'Static fields';
/** The variable a returning frame shows its value in, as the Python engine does. */
export const RETURN_VALUE = 'return ↵';
/** Stack trace lines to keep; a stack overflow would print thousands. */
const MAX_TRACE_FRAMES = 64;
/** Frames a step shows: past this many, the outermost and the deepest, with a note for the rest. */
const MAX_SHOWN_FRAMES = 100;
/** Steps kept for what runs after a deep recursion returns (#73; see quietCall). */
const STEP_RESERVE = 200;

// ── Signals ──

class ReturnSignal {
  value?: JavaValue;
  line: number;
  constructor(value: JavaValue | undefined, line: number) {
    this.value = value;
    this.line = line;
  }
}

class BreakSignal {
  label?: string;
  constructor(label?: string) {
    this.label = label;
  }
}

class ContinueSignal {
  label?: string;
  constructor(label?: string) {
    this.label = label;
  }
}

class YieldSignal {
  value: JavaValue;
  constructor(value: JavaValue) {
    this.value = value;
  }
}

/** A thrown Java exception propagating up the stack until a matching catch. */
class JavaThrow {
  value: JavaValue;
  constructor(value: JavaValue) {
    this.value = value;
  }
}

/**
 * Stops a run that is too long to show: past the step cap, the work budget or
 * the time limit. It isn't a Java exception, so nothing catches it and no
 * finally block runs; the steps recorded so far are kept.
 */
const MAX_ARRAY_ELEMENTS = 100_000_000;

class ExecutionLimit {
  message: string;
  line: number;
  constructor(message: string, line: number) {
    this.message = message;
    this.line = line;
  }
}

const targets = (signal: BreakSignal | ContinueSignal, labels: readonly string[]) => signal.label === undefined || labels.includes(signal.label);

/** Signals that leave a statement early but aren't exceptions: finally blocks still run for them. */
function isControlSignal(e: unknown): boolean {
  return e instanceof ReturnSignal || e instanceof BreakSignal || e instanceof ContinueSignal || e instanceof YieldSignal;
}

/** A JavaScript stack overflow, from deep recursion in the engine's own code (library callbacks). */
function isStackOverflow(e: unknown): boolean {
  return e instanceof RangeError && (e.message.includes('call stack') || e.message.includes('Stack overflow'));
}

/** `ClassName: detail` at the start of an error message, when ClassName is a known exception class. */
function parseRuntimeException(message: string): { className: string; detail: string } | undefined {
  const m = message.replace(/^Line \d+:\s*/, '').match(/^([A-Za-z_][A-Za-z0-9_]*)(?::\s*(.*))?$/s);
  return m && isExceptionClass(m[1]) ? { className: m[1], detail: m[2] ?? '' } : undefined;
}

// ── Frames and scopes ──

interface Scope {
  vars: Map<string, VariableSlot>;
  parent: Scope | null;
  /** How a block scope is shown: "for", "if", "catch", … */
  label?: string;
}

export type Gen<T> = Generator<Frame | Wait, T, JavaValue | undefined>;
/** A generator that runs, and the frame it is of. */
export interface Running { gen: Gen<unknown>; frame?: Frame }

export interface Frame {
  /** As shown: the method's name (`Animal.describe` for one a subclass inherited), a constructor's class name, or `<clinit>`. */
  name: string;
  /** The method's own name, for stack traces. */
  method: string;
  kind: 'method' | 'constructor' | 'clinit';
  cls: ClassSymbol;
  slots: Map<LocalSymbol, VariableSlot>;
  /** Parameters and the body's locals. */
  scope: Scope;
  /** The innermost block scope now. */
  current: Scope;
  thisValue?: JavaValue;
  /** The line the frame is executing: its current statement, or the call it is waiting on. */
  line: number;
  gen?: Gen<JavaValue | undefined>;
  /** Set for the step taken as the frame returns. */
  returning?: { value?: JavaValue };
  /** The block a return is in, whose variables its step shows too (#158). */
  returnFrom?: Scope;
  /** The line of the frame's last step: another statement on it takes no step of its own, as CPython emits no new line event. */
  lastStepLine?: number;
  /** A method reference's frame (#16): not shown, and takes no steps; only the method it calls does. */
  hidden?: boolean;
}

/** What calling a lambda or method reference needs (#16): its code, the locals it captured, `this`, a bound receiver. */
interface LambdaRun {
  node: B.BLambda;
  captured: Map<LocalSymbol, JavaValue>;
  thisValue?: JavaValue;
  receiver?: JavaValue;
}

interface StaticSlot extends VariableSlot {
  field: FieldSymbol;
  /** A constant variable: set before the program starts, and reading it doesn't initialize its class. */
  constant: boolean;
}

interface ClassRuntime {
  bound: B.BClass;
  state: 'pending' | 'running' | 'done' | 'failed';
  statics: Map<string, StaticSlot>;
}

/** Where a failure happened, recorded the first time it passes a catch point (while its frames are still on the stack). */
interface FailureSite {
  line: number;
  /** `Main.divide(Main.java:3)`, innermost first, as a Java stack trace lists them. */
  trace: string[];
}

/** The methods of the functional interfaces, with their arities: what a class implementing one provides (#16). */
const FUNCTION_METHODS: [string, number[]][] = [
  ['compare', [2]], ['apply', [1, 2]], ['accept', [1, 2]], ['test', [1, 2]], ['applyAsInt', [1, 2]], ['applyAsDouble', [1, 2]],
  ['applyAsLong', [1, 2]], ['get', [0]], ['getAsInt', [0]], ['getAsLong', [0]], ['getAsDouble', [0]], ['run', [0]],
];

/**
 * The library methods the stdlib calls back by name (#62), each by the class
 * that declares it: a program's method runs for such a call only if it
 * overrides that method, so `equals(Point p)` (an overload) isn't called by a
 * HashSet, and `compareTo` only for a class that implements Comparable.
 */
const CALLBACKS: Record<string, string> = {
  equals: 'Object', hashCode: 'Object', toString: 'Object', compareTo: 'Comparable', compare: 'Comparator',
  getMessage: 'Throwable', getLocalizedMessage: 'Throwable',
};

/** Whether a Throwable constructor is the one taking just a cause, `(Throwable cause)`, whose message is the cause's toString() (#64). */
function causeConstructor(ctor: MethodSymbol | undefined): boolean | undefined {
  if (!ctor) return undefined;
  const t = ctor.params[0]?.type;
  return ctor.params.length === 1 && t?.tag === 'class' && t.symbol.name === 'Throwable';
}


/**
 * Library methods that call a program's toString(), hashCode() or equals() on
 * an argument (#98), by what they call. The evaluator makes those calls
 * itself, as frames on the explicit stack (`stringOf`, `hashOf`, `equalsOf`),
 * before the library runs, so a toString recursing through String.valueOf
 * or sb.append, or a hashCode through Objects.hash, goes as deep as any
 * recursion; the library's own callbacks (a sort's compareTo, a HashMap's
 * hashCode) still run nested, on JavaScript's stack.
 */
const CALLBACK_CALLS: Record<string, 'string' | 'hash' | 'equals'> = {
  'String.valueOf': 'string', 'Objects.toString': 'string',
  'StringBuilder.append': 'string', 'StringBuffer.append': 'string', 'StringBuilder.insert': 'string', 'StringBuffer.insert': 'string',
  'PrintStream.println': 'string', 'PrintStream.print': 'string',
  'Objects.hash': 'hash', 'Objects.hashCode': 'hash', 'Objects.equals': 'equals',
};

/**
 * Library calls that change nothing a step draws (#98), which leave the heap
 * version as it is (`mayChange`), so a loop asking a list for its size and
 * its elements doesn't walk the heap at every step: the queries of a
 * collection or a StringBuilder (QUERIES, on the classes of QUERIED, not
 * views, whose entries some methods refresh), any method of an immutable
 * library object, and the static methods that only read the objects they
 * are given. A callback of the program's such a call makes counts its own
 * changes (and invokeUser the library's after it).
 */
const QUERIES = new Set([
  'size', 'isEmpty', 'get', 'getOrDefault', 'contains', 'containsKey', 'containsValue', 'indexOf', 'lastIndexOf',
  'peek', 'peekFirst', 'peekLast', 'element', 'getFirst', 'getLast', 'first', 'last', 'firstKey', 'lastKey',
  'equals', 'hashCode', 'toString', 'length', 'charAt', 'codePointAt', 'substring', 'capacity', 'compareTo',
]);
const QUERIED = new Set([
  'ArrayList', 'LinkedList', 'Vector', 'Stack', 'ArrayDeque', 'PriorityQueue', 'HashSet', 'LinkedHashSet', 'TreeSet',
  'HashMap', 'LinkedHashMap', 'TreeMap', 'StringBuilder', 'StringBuffer',
]);
const IMMUTABLE_LIBRARY = new Set(['Optional', 'OptionalInt', 'OptionalLong', 'OptionalDouble', 'Class', 'StackTraceElement']);
const STATIC_QUERIES = new Set([
  'Arrays.toString', 'Arrays.deepToString', 'Arrays.equals', 'Arrays.deepEquals', 'Arrays.hashCode', 'Arrays.deepHashCode',
  'Arrays.binarySearch', 'Arrays.stream', 'Arrays.copyOf', 'Arrays.copyOfRange', 'Arrays.asList',
  'Collections.max', 'Collections.min', 'Collections.frequency', 'Collections.binarySearch',
  'Collections.unmodifiableList', 'Collections.unmodifiableSet', 'Collections.unmodifiableMap', 'Collections.unmodifiableCollection',
  'String.valueOf', 'String.copyValueOf', 'String.join', 'String.format',
  'Objects.equals', 'Objects.hash', 'Objects.hashCode', 'Objects.toString', 'Objects.requireNonNull', 'Objects.requireNonNullElse',
  'Objects.isNull', 'Objects.nonNull', 'Objects.compare',
  'List.of', 'List.copyOf', 'Set.of', 'Set.copyOf', 'Map.of', 'Map.copyOf', 'Map.entry', 'Stream.of',
]);

const isReference = (v: JavaValue) => v.kind === 'objectRef' || v.kind === 'arrayRef';

/** Library interfaces a program's own classes don't implement in practice: calls through them can't reach the program's code. */
const LIBRARY_ONLY_INTERFACES = new Set(['Collection', 'List', 'Set', 'SortedSet', 'NavigableSet', 'Map', 'SortedMap', 'NavigableMap', 'Queue', 'Deque', 'Iterator', 'Entry', 'CharSequence']);

const BOXES: Record<JavaPrimitiveType, string> = {
  int: 'Integer', long: 'Long', short: 'Short', byte: 'Byte', char: 'Character', float: 'Float', double: 'Double', boolean: 'Boolean',
};

export class Evaluator {
  private readonly program: B.BProgram;
  private readonly limits: RunLimits;
  private readonly stdin: string;

  readonly heap = new Map<string, JavaHeapEntry>();
  private nextHeapId = 1;
  private frames: Frame[];
  private snapshots: ExecutionSnapshot[] = [];
  private step = 0;
  private work = 0;
  private startTime = 0;
  /** When > 0, no steps are recorded (a library callback such as toString() runs atomically). */
  private suppress = 0;
  /** The index in `frames` of the outermost frame that runs without steps, too deep to show (#73). */
  private quietFrom = Infinity;
  /** The calls that ran without steps since the last step, and how deep the stack went: the next step's label says so (#73). */
  private unshown = { calls: 0, depth: 0 };
  private readonly sharer = new SnapshotSharer();
  private readonly drawing = new HeapDrawing(this.heap);
  /**
   * Counts the changes that may change which objects a step shows or how
   * (#98): a write to a field or an array element that stores or replaces a
   * reference, a call into the library that may change one of its objects
   * (`mayChange`), a change the evaluator makes itself (a record's
   * components, a Throwable's state). A step with the same version and the same references
   * in its frames shows the objects the step before showed, the ones in
   * `written` drawn again. (An allocation changes nothing until something
   * refers to the new object.)
   */
  private heapVersion = 0;
  /** The objects whose fields or elements got a number, boolean, char or string since the last step: drawn again, without a walk (#98). */
  private readonly written = new Set<string>();
  private fileName = 'Main.java';

  private readonly classes = new Map<ClassSymbol, ClassRuntime>();
  /** The program's classes by the name its objects know them by (`runtimeName`, an object's className). */
  private readonly byName = new Map<string, ClassSymbol>();
  private readonly methods = new Map<MethodSymbol, B.BMethod>();
  private readonly hasStatics: boolean;

  /** stdout's finished lines and the open one (#56): a step's stdout reuses them, never splitting all the output again. */
  private stdoutLines: string[] = [];
  private stdoutOpen = '';
  private stdoutWritten = false;
  /** The last step's stdout and console, while nothing has been written since. */
  private shownStdout: string[] | null = null;
  private shownConsole: ConsoleLine[] | null = null;
  /** Output so far, both streams: line breaks and other characters, against the cap (#56). */
  private outputBreaks = 0;
  private outputChars = 0;
  private consoleLines: ConsoleLine[] = [{ text: '', stream: 'stdout' }];
  private stderrUsed = false;
  /** The stack trace each exception object was created with, by heap id (for printStackTrace). */
  private readonly exceptionTraces = new Map<string, string[]>();
  /** What the exception's own methods return, for an engine error made from the stdlib's (#66: a PatternSyntaxException's getIndex()). */
  private readonly errorDetails = new WeakMap<object, Record<string, JavaValue>>();
  private readonly failureSites = new WeakMap<object, FailureSite>();
  /** Boxes of small values, shared as Integer.valueOf shares them. */
  private readonly boxCache = new Map<string, JavaPrimitive>();
  private readonly pureCache = new WeakMap<B.BExpr, boolean>();
  /** Each class's instance fields and their keys (see layout). */
  private readonly layouts = new Map<ClassSymbol, Map<FieldSymbol, string>>();
  /** Does any class declare a field its superclass has too (so keys can differ from names)? */
  private readonly hidesFields: boolean;
  /** One Class object per class, for getClass(). */
  private readonly classObjects = new Map<string, JavaObjectRef>();
  /** Virtual dispatch: the method each class runs for a method it may override. */
  private readonly overrides = new Map<MethodSymbol, Map<ClassSymbol, MethodSymbol | undefined>>();
  private readonly constCache = new WeakMap<B.BConst, JavaValue>();
  private readonly ctx: StdlibContext;
  /** The program's threads (#118), and the one whose frames are `frames`. */
  private readonly threads: Threads;
  private entered: JavaThread;

  constructor(program: B.BProgram, stdin = '', limits: Partial<RunLimits> = {}) {
    this.program = program;
    this.stdin = stdin;
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    for (const bc of program.classes) {
      const statics = new Map<string, StaticSlot>();
      for (const f of bc.symbol.fields.values()) {
        if (f.isStatic) statics.set(f.name, { value: defaultValue(runtimeTypeName(f.type)), type: runtimeTypeName(f.type), field: f, constant: false });
      }
      this.classes.set(bc.symbol, { bound: bc, state: 'pending', statics });
      this.byName.set(bc.symbol.runtimeName, bc.symbol);
      for (const m of [...bc.methods, ...bc.constructors]) this.methods.set(m.symbol, m);
    }
    // An enum's constants are static fields, but drawn as the objects they are, not in the "Static fields" frame.
    this.hasStatics = [...this.classes.values()].some(c => [...c.statics.values()].some(s => s.field.enumOrdinal === undefined));
    this.hidesFields = program.classes.some(({ symbol }) => [...symbol.fields.values()].some(f => {
      for (let c = symbol.superclass?.symbol; c && !c.isLibrary; c = c.superclass?.symbol) if (c.fields.get(f.name)?.isStatic === false && !f.isStatic) return true;
      return false;
    }));
    this.ctx = {
      heap: this.heap,
      allocArray: (elementType, elements) => this.allocArray(elementType, elements),
      allocObject: (className, fields) => this.allocObject(className, fields, true),
      random: () => Math.random(),
      stdin: this.stdin,
      writeStdout: text => this.print(text, 'stdout'),
      print: (text, stream) => this.print(text, stream),
      closeOutput: stream => this.outputs[stream].closed = true,
      invokeUserMethod: (ref, name, args) => this.invokeUser(ref, name, args),
      binaryName: className => this.binaryName(className),
      stringify: value => this.stringify(value),
      className: value => this.runtimeClassName(value),
      functionShape: value => this.functionShape(value),
      storeCheck: (value, elementType) => this.unstorable(value, elementType),
      enumConstants: value => this.constantsOf(value),
    };
    addStandardStreams(this.ctx);
    this.threads = new Threads({
      ctx: this.ctx,
      advance: thread => this.advance(thread.stack),
      enter: thread => {
        this.entered.quietFrom = this.quietFrom;
        this.entered = thread;
        this.frames = thread.frames;
        this.quietFrom = thread.quietFrom;
      },
      call: (target, name, args) => this.callAny(target, name, args),
      methodOf: value => this.functionShape(value)?.name ?? (this.userMethod(value, 'call', 0) ? 'call' : 'run'),
      exception: e => (this.exceptionClassOf(e) === undefined ? null : this.toExceptionValue(e)),
      uncaught: (thread, e) => this.uncaughtIn(thread, e),
      changed: () => { this.heapVersion++; },
      raise: exception => { throw new JavaThrow(exception); },
      stop: message => { throw new ExecutionLimit(message, this.top()?.line ?? this.snapshots.at(-1)?.line ?? 0); },
      unsupported: what => { throw new UnsupportedFeatureError(what, this.top()?.line ?? 0); },
    });
    this.entered = this.threads.current;
    this.frames = this.entered.frames;
  }

  // ── Running ──

  execute(): ExecuteResult {
    this.startTime = Date.now();
    try {
      const { entry, main } = this.program;
      if (!entry || !main) throw new InterpreterError('No main method found', 0);
      this.fileName = `${entry.name}.java`;
      this.initConstants();
      this.threads.run(this.runProgram(entry, main));
      return { snapshots: this.snapshots };
    } catch (e) {
      return this.endedBy(e);
    }
  }

  private *runProgram(entry: ClassSymbol, main: MethodSymbol): Gen<undefined> {
    // Java initializes the entry class before main runs.
    yield* this.initClass(entry);
    const bm = this.methods.get(main)!;
    const frame = this.newFrame('main', 'method', entry);
    // args is an empty String[], bound only when main mentions it (other programs don't show it at every step).
    const args = bm.params[0];
    if (args && bm.body && mentionsLocal(bm.body, args)) {
      this.declare(frame, frame.scope, args, { kind: 'arrayRef', heapId: this.allocArray('String', []) });
    }
    frame.gen = this.runBody(frame, bm.body!, undefined);
    yield frame;
    return undefined;
  }

  /**
   * The trampoline: runs `root` and every frame it calls, keeping Java frames
   * on `this.frames` and their generators on a stack of its own. Library
   * callbacks run a nested drive, on the same frames.
   */
  private drive<T>(root: Gen<T>): T {
    const stack: Running[] = [{ gen: root as Gen<unknown> }];
    const result: { value?: unknown } = {};
    // A wait inside a library callback: the other threads run from here meanwhile.
    for (let wait = this.advance(stack, result); wait; wait = this.advance(stack, result)) this.threads.block(wait);
    return result.value as T;
  }

  /** Runs a stack of frames to its end, or to where its thread has to wait. */
  private advance(stack: Running[], ended: { value?: unknown } = {}): Wait | undefined {
    let input: JavaValue | undefined;
    let error: unknown;
    let failed = false;
    for (;;) {
      const top = stack[stack.length - 1];
      let result: IteratorResult<Frame | Wait, unknown>;
      try {
        result = failed ? top.gen.throw(error) : top.gen.next(input);
        failed = false;
      } catch (e) {
        // The generator ended by throwing: note where, while its frame is still on the stack.
        const err = this.atFailureSite(e);
        if (top.frame) this.popFrame();
        stack.pop();
        if (stack.length === 0) throw err;
        failed = true;
        error = err;
        continue;
      }
      if (result.done) {
        if (top.frame) this.popFrame();
        stack.pop();
        if (stack.length === 0) {
          ended.value = result.value;
          return undefined;
        }
        input = result.value as JavaValue | undefined;
        continue;
      }
      if ('state' in result.value) return result.value;
      const callee = result.value;
      if (this.frames.length >= this.limits.maxDepth) {
        failed = true;
        error = new JavaRuntimeError('StackOverflowError', '', this.top()?.line ?? 0);
        continue;
      }
      if (this.frames.length >= this.quietFrom || this.quietCall(this.frames.length)) {
        this.quietFrom = Math.min(this.quietFrom, this.frames.length);
        this.unshown.calls++;
        this.unshown.depth = Math.max(this.unshown.depth, this.frames.length + 1);
      }
      this.frames.push(callee);
      stack.push({ gen: callee.gen!, frame: callee });
      input = undefined;
    }
  }

  private top(): Frame {
    return this.frames[this.frames.length - 1];
  }

  private popFrame(): void {
    this.frames.pop();
    if (this.frames.length <= this.quietFrom) this.quietFrom = Infinity;
  }

  /**
   * Does a call made with `depth` frames on the stack run without steps
   * (#73)? Past `shownDepth` frames it does, and so it does once the steps
   * left wouldn't show the frames on the stack returning (up to three steps
   * a frame: the line of the call, a return statement, the return), with
   * steps to spare, so a deep recursion still shows its way back up and what
   * comes after it within the step cap. The first MAX_SHOWN_FRAMES frames
   * always take steps.
   */
  private quietCall(depth: number): boolean {
    if (depth >= this.limits.shownDepth) return true;
    if (depth < MAX_SHOWN_FRAMES) return false;
    return this.limits.maxSteps - this.snapshots.length < 3 * depth + STEP_RESERVE;
  }

  /** Is a step taken now left out: inside a quiet library callback, or a call too deep to show? */
  private quiet(): boolean {
    return this.suppress > 0 || this.frames.length > this.quietFrom;
  }

  private newFrame(name: string, kind: Frame['kind'], cls: ClassSymbol, thisValue?: JavaValue, method = name): Frame {
    const scope: Scope = { vars: new Map(), parent: null };
    return { name, method, kind, cls, slots: new Map(), scope, current: scope, thisValue, line: 0 };
  }

  /**
   * A method's (or constructor's) body: its statements, run in the frame's
   * own scope, then a step as it returns. `entryLine` is where the step on
   * entering it goes (none for main).
   */
  private *runBody(frame: Frame, body: B.BBlock, entryLine: number | undefined, beforeReturn?: () => void): Gen<JavaValue | undefined> {
    if (entryLine !== undefined && !frame.hidden) this.stepAt(entryLine);
    let value: JavaValue | undefined;
    let line = body.range.endLine;
    let returned = false;
    try {
      for (const s of body.statements) yield* this.exec(s, []);
    } catch (e) {
      if (!(e instanceof ReturnSignal)) throw e;
      value = e.value;
      line = e.line;
      returned = true;
    }
    frame.current = returned && frame.returnFrom ? frame.returnFrom : frame.scope;
    beforeReturn?.();
    if (!frame.hidden) {
      frame.returning = { value };
      this.stepAt(line, true);
      frame.returning = undefined;
    }
    return value;
  }

  // ── Steps ──

  /**
   * A step at `line`, before it runs (also counts work, and stops a run past
   * its limits). Like pythontutor.com's steps, which follow CPython's line
   * events, a statement on the line the frame last stepped at takes no step
   * of its own (`if (n < 2) return n;` is one step), unless `force`d: a
   * loop's next test (a backward jump), a return, a method's entry.
   */
  private stepAt(line: number, force = false): void {
    const frame = this.top();
    if (frame) frame.line = line;
    this.tick(line);
    if (this.quiet()) return;
    if (frame) {
      if (!force && frame.lastStepLine === line) return;
      frame.lastStepLine = line;
    }
    if (this.snapshots.length >= this.limits.maxSteps) {
      throw new ExecutionLimit(`Stopped after ${this.limits.maxSteps} steps, the most that can be shown. Your code may contain an infinite loop.`, line);
    }
    this.checkTime(line);
    this.recordStep(line);
  }

  private checkTime(line: number): void {
    if (Date.now() - this.startTime > this.limits.timeBudgetMs) {
      throw new ExecutionLimit(`Stopped after ${this.limits.timeBudgetMs / 1000} seconds, the longest a program can run here`, line);
    }
  }

  /** Count one unit of work (a step or a loop iteration), stopping a run that goes on too long to show. */
  private tick(line: number): void {
    if (++this.work > this.limits.maxWork) {
      throw new ExecutionLimit(`Stopped after ${this.limits.maxWork.toLocaleString('en-US')} steps of work (most of them inside calls that show no steps), the most a program can do here`, line);
    }
    if ((this.work & 1023) === 0) this.checkTime(line);
  }

  private recordStep(line: number): void {
    const callStack: StackFrame[] = [];
    if (this.hasStatics) callStack.push(this.staticFieldsFrame());
    let shown = this.frames.some(f => f.hidden) ? this.frames.filter(f => !f.hidden) : this.frames;
    if (shown.length > MAX_SHOWN_FRAMES) {
      const hidden = shown.length - MAX_SHOWN_FRAMES + 1;
      shown = [shown[0], ...shown.slice(hidden + 1)];
      this.pushFrame(callStack, shown[0]);
      callStack.push({ name: `… ${hidden.toLocaleString('en-US')} more frames`, variables: [] });
      for (const f of shown.slice(1)) this.pushFrame(callStack, f);
    } else {
      for (const f of shown) this.pushFrame(callStack, f);
    }
    const deeper = this.unshown.calls > 0
      ? `${this.unshown.calls.toLocaleString('en-US')} deeper ${this.unshown.calls === 1 ? 'call' : 'calls'} ran without steps (${this.unshown.depth.toLocaleString('en-US')} frames deep)`
      : undefined;
    const label = deeper ?? this.threads.label();
    this.unshown = { calls: 0, depth: 0 };
    this.ctx.drawing = true;
    const heap = this.drawing.reachable(callStack, this.heapVersion, this.written);
    this.ctx.drawing = false;
    const snapshot = this.sharer.share({
      step: this.step++,
      line,
      callStack,
      heap,
      stdout: this.snapshotStdout(),
      ...(this.stderrUsed ? { console: this.snapshotConsole() } : {}),
      ...(label ? { label } : {}),
    });
    this.drawing.remember(snapshot.heap);
    this.written.clear();
    this.snapshots.push(snapshot);
  }

  /** A frame as a step shows it: its own variables (and `this`, and a return value), then its block scopes nested in it. */
  private pushFrame(callStack: StackFrame[], frame: Frame): void {
    const root: StackFrame = { name: frame.name, variables: this.visibleVariables(frame.scope) };
    if (frame.thisValue) root.thisArg = javaToRuntime(frame.thisValue, this.heap);
    if (frame.returning?.value) root.variables.push({ name: RETURN_VALUE, value: javaToRuntime(frame.returning.value, this.heap) });
    callStack.push(root);
    const blocks: Scope[] = [];
    for (let s: Scope | null = frame.current; s && s !== frame.scope; s = s.parent) blocks.push(s);
    // Outer to inner. A child scope with its parent's label (a for loop's body block) merges into the parent's frame.
    let lastEmitted: Scope | null = null;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const label = blocks[i].label || frame.name;
      const vars = this.visibleVariables(blocks[i]);
      const prev = callStack[callStack.length - 1];
      const directChild = lastEmitted && blocks[i].parent === lastEmitted;
      if (prev.isBlockScope && prev.name === label && directChild) prev.variables.push(...vars);
      else if (vars.length > 0) callStack.push({ name: label, variables: vars, isBlockScope: true });
      lastEmitted = blocks[i];
    }
  }

  /** A scope's variables as a step shows them: without locals that have no value yet. */
  private visibleVariables(scope: Scope): Variable[] {
    const out: Variable[] = [];
    for (const [name, slot] of scope.vars) if (!slot.unassigned) out.push({ name, value: javaToRuntime(slot.value, this.heap) });
    return out;
  }

  /** Every static field of each class that has started initializing, as `Main.moves`. */
  private staticFieldsFrame(): StackFrame {
    const variables: Variable[] = [];
    for (const [cls, rt] of this.classes) {
      if (rt.state === 'pending') continue;
      for (const [name, slot] of rt.statics) {
        if (slot.field.enumOrdinal === undefined) variables.push({ name: `${cls.runtimeName}.${name}`, value: javaToRuntime(slot.value, this.heap) });
      }
    }
    return { name: STATIC_FIELDS_FRAME, variables };
  }

  // ── Output ──

  /** System.out and System.err: closed or not, and what write(int) put there that nothing has flushed yet (#118). */
  private readonly outputs = { stdout: { closed: false, held: '' }, stderr: { closed: false, held: '' } };
  /** What System.setOut() and setErr() put in their places. */
  private readonly streams = new Map<string, JavaValue>();

  private print(text: string, stream: 'stdout' | 'stderr'): void {
    const out = this.outputs[stream];
    if (out.closed) return;
    text = out.held + text;
    out.held = '';
    if (text === '') return;
    if (stream === 'stdout') this.appendStdout(text);
    else this.appendStderr(text);
  }

  private appendStdout(text: string): void {
    const kept = this.fitOutput(text);
    if (kept !== '') {
      this.stdoutWritten = true;
      const parts = kept.split('\n');
      this.stdoutOpen += parts[0];
      for (let i = 1; i < parts.length; i++) {
        this.stdoutLines.push(this.stdoutOpen);
        this.stdoutOpen = parts[i];
      }
      this.writeConsole(kept, 'stdout');
    }
    if (kept !== text) this.outputCutOff();
  }

  private appendStderr(text: string): void {
    this.stderrUsed = true;
    const kept = this.fitOutput(text);
    if (kept !== '') this.writeConsole(kept, 'stderr');
    if (kept !== text) this.outputCutOff();
  }

  /**
   * The part of `text` within the output cap (#56): at most MAX_OUTPUT_LINES
   * lines and MAX_OUTPUT_CHARS characters, both streams together, as
   * JSTutor's console keeps (#91). A program printing more can't be shown.
   */
  private fitOutput(text: string): string {
    if (text === '') return text;
    this.shownStdout = null;
    this.shownConsole = null;
    for (let i = 0; i < text.length; i++) {
      const lineBreak = text.charCodeAt(i) === 10;
      if (this.outputBreaks >= MAX_OUTPUT_LINES || (!lineBreak && this.outputChars >= MAX_OUTPUT_CHARS)) return text.slice(0, i);
      if (lineBreak) this.outputBreaks++;
      else this.outputChars++;
    }
    return text;
  }

  /** Output past the cap: a last step shows what fitted, and the run stops there. */
  private outputCutOff(): never {
    const line = this.top()?.line ?? this.snapshots.at(-1)?.line ?? 0;
    this.recordOutput();
    throw new ExecutionLimit(this.outputBreaks >= MAX_OUTPUT_LINES
      ? `Stopped after ${MAX_OUTPUT_LINES} lines of output, the most that can be shown.`
      : `Stopped after ${MAX_OUTPUT_CHARS} characters of output, the most that can be shown.`, line);
  }

  /**
   * A last step for what was printed after the last one, which shows the
   * output from before its line ran (#105): by a finally block or a
   * resource's close() on an uncaught exception's way out, or on the line
   * that ends the program (`System.out.println("bye"); System.exit(0);`).
   * It is the last step again, with the output as it is now.
   */
  private recordOutput(): void {
    const last = this.snapshots.at(-1);
    if (!last || this.shownStdout !== null || this.snapshots.length >= this.limits.maxSteps) return;
    const step: ExecutionSnapshot = { ...last, step: this.step++, stdout: this.snapshotStdout() };
    if (this.stderrUsed) step.console = this.snapshotConsole();
    delete step.label;
    this.snapshots.push(this.sharer.share(step));
  }

  private writeConsole(text: string, stream: ConsoleLine['stream']): void {
    const parts = text.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) this.consoleLines.push({ text: '', stream });
      const open = this.consoleLines[this.consoleLines.length - 1];
      if (open.text === '' && parts[i] !== '') open.stream = stream;
      open.text += parts[i];
    }
  }

  private snapshotConsole(): ConsoleLine[] | undefined {
    if (!this.stderrUsed) return undefined;
    if (this.shownConsole) return this.shownConsole;
    const lines = this.consoleLines.slice(0, -1);
    const open = this.consoleLines[this.consoleLines.length - 1];
    if (open.text !== '') lines.push({ ...open });
    return (this.shownConsole = lines);
  }

  /** stdout by line, one trailing newline dropped: the same list while nothing was written, its finished lines the same strings (#56). */
  private snapshotStdout(): string[] {
    if (this.shownStdout) return this.shownStdout;
    if (!this.stdoutWritten) return (this.shownStdout = []);
    const lines = this.stdoutLines.slice();
    if (this.stdoutOpen !== '' || lines.length === 0) lines.push(this.stdoutOpen);
    return (this.shownStdout = lines);
  }

  /**
   * What printStackTrace() prints, as Throwable's does: the exception, the
   * frames it was created in (`trace` for one that has none recorded), then
   * each suppressed exception (`Suppressed: `, indented a tab) and the cause
   * (`Caused by: `), each with the frames it shares with the trace around it
   * shortened to `... n more`, and one seen before as a circular reference (#64).
   */
  private stackTraceText(exception: JavaValue, trace?: string[]): string {
    const out: string[] = [];
    const seen = new Set<string>();
    const frameLine = (prefix: string, frame: string) => (frame.startsWith('...') ? `${prefix}\t${frame}` : `${prefix}\tat ${frame}`);
    const print = (current: JavaValue, enclosing: string[], caption: string, prefix: string) => {
      if (current.kind !== 'objectRef') return;
      if (seen.has(current.heapId)) {
        out.push(`${prefix}${caption}[CIRCULAR REFERENCE: ${this.stringify(current)}]`);
        return;
      }
      seen.add(current.heapId);
      const own = this.exceptionTraces.get(current.heapId) ?? (current === exception ? trace ?? [] : []);
      let shared = 0;
      while (shared < own.length && shared < enclosing.length && own[own.length - 1 - shared] === enclosing[enclosing.length - 1 - shared]) shared++;
      out.push(prefix + caption + this.stringify(current));
      for (const frame of own.slice(0, own.length - shared)) out.push(frameLine(prefix, frame));
      if (shared > 0) out.push(`${prefix}\t... ${shared} more`);
      const state = throwableState(current, this.heap);
      for (const s of state?.suppressed ?? []) print(s, own, 'Suppressed: ', prefix + '\t');
      if (state && state.cause.kind !== 'null') print(state.cause, own, 'Caused by: ', prefix);
    };
    print(exception, [], '', '');
    return out.join('\n') + '\n';
  }

  // ── How a run ends ──

  private endedBy(thrown: unknown): ExecuteResult {
    const result = this.ending(thrown);
    this.recordOutput();
    return result;
  }

  private ending(thrown: unknown): ExecuteResult {
    const snapshots = this.snapshots;
    if (thrown instanceof HaltSignal) return { snapshots };
    if (thrown instanceof ExecutionLimit) {
      const failure: RunError = { kind: 'limit', message: thrown.message, ...(thrown.line ? { line: thrown.line } : {}) };
      return { snapshots, error: thrown.message, failure };
    }
    const e = this.atFailureSite(thrown);
    const site = typeof e === 'object' && e !== null ? this.failureSites.get(e) : undefined;
    const at = site?.line ? { line: site.line } : {};
    if (this.exceptionClassOf(e) !== undefined) {
      // The program has ended: a toString() or getMessage() of its own runs without steps.
      this.suppress++;
      try {
        const text = this.describeException(e);
        const summary = `Exception in thread "main" ${text}`;
        const trace = site?.trace ?? [];
        // A thrown object prints as printStackTrace() prints it, with its causes and suppressed exceptions (#64).
        const stderr = e instanceof JavaThrow && e.value.kind === 'objectRef'
          ? `Exception in thread "main" ${this.stackTraceText(e.value, trace).slice(0, -1)}`
          : [summary, ...trace.map(frame => (frame.startsWith('...') ? `\t${frame}` : `\tat ${frame}`))].join('\n');
        return { snapshots, error: summary, failure: { kind: 'exception', message: text, ...at, stderr } };
      } finally {
        this.suppress--;
      }
    }
    let message: string;
    if (e instanceof InterpreterError) message = e.reason;
    else if (e instanceof StdlibError) message = e.message;
    else if (e instanceof BreakSignal || e instanceof ContinueSignal) message = `'${e instanceof BreakSignal ? 'break' : 'continue'}' is only allowed inside a loop`;
    else if (e instanceof YieldSignal) message = "'yield' is only allowed inside a switch expression";
    else {
      const raw = e instanceof Error ? e.message : String(e);
      const internal = 'Internal JavaTutor error (please report it)';
      return { snapshots, error: `${internal}: ${raw}`, failure: { kind: 'error', message: internal, ...at } };
    }
    const summary = site?.line ? `Line ${site.line}: ${message}` : message;
    return { snapshots, error: summary, failure: { kind: 'error', message, ...at } };
  }

  /** An uncaught exception as `java` prints it: `java.lang.ArithmeticException: / by zero`, or its own toString(). */
  private describeException(e: unknown): string {
    if (e instanceof JavaThrow) {
      try {
        return this.stringify(e.value);
      } catch {
        return formatException(e.value, this.heap, this.ctx.binaryName) ?? 'java.lang.Throwable';
      }
    }
    const parsed = e instanceof InterpreterError || e instanceof StdlibError ? parseRuntimeException(e.message) : undefined;
    if (!parsed) return 'java.lang.Throwable';
    return parsed.detail ? `${qualifiedExceptionName(parsed.className)}: ${parsed.detail}` : qualifiedExceptionName(parsed.className);
  }

  /**
   * Note where a failure happened, the first time it passes a catch point,
   * while the frames that threw it are still on the stack: its line, its
   * stack trace, and (for an exception the runtime raised, such as / by zero)
   * a step showing the frame where it happened, unless the step before it
   * already does.
   */
  private atFailureSite(thrown: unknown): unknown {
    if (typeof thrown !== 'object' || thrown === null) return thrown;
    if (isControlSignal(thrown) || thrown instanceof HaltSignal || thrown instanceof ExecutionLimit) return thrown;
    if (this.failureSites.has(thrown)) return thrown;
    const top = this.top();
    const e = isStackOverflow(thrown) ? new JavaRuntimeError('StackOverflowError', '', top?.line ?? 0) : thrown;
    const line = e instanceof InterpreterError && e.line > 0 ? e.line : top?.line ?? 0;
    this.failureSites.set(e, { line, trace: this.stackTrace(line) });
    const overflow = e instanceof JavaRuntimeError && e.className === 'StackOverflowError';
    const runtimeException = !(e instanceof JavaThrow) && this.exceptionClassOf(e) !== undefined;
    if (runtimeException && !overflow && top && !this.quiet() && this.snapshots.length < this.limits.maxSteps && !this.lastStepShows(line)) {
      top.line = line;
      this.recordStep(line);
    }
    return e;
  }

  /** Is the last step already at this line, with the frames there are now? */
  private lastStepShows(line: number): boolean {
    const last = this.snapshots[this.snapshots.length - 1];
    if (!last || last.line !== line) return false;
    const frames = last.callStack.filter(f => !f.isBlockScope && f.name !== STATIC_FIELDS_FRAME).length;
    return frames === Math.min(this.frames.filter(f => !f.hidden).length, MAX_SHOWN_FRAMES + 1);
  }

  /** The frames of a Java stack trace, innermost first: `Main.divide(Main.java:3)`. */
  private stackTrace(line: number): string[] {
    const trace: string[] = [];
    const innermost = this.frames.length - 1;
    const { library } = this.threads.current;
    const above = (frames: number) => { for (let k = library.length - 1; k >= 0; k--) if (library[k].above === frames) trace.push(library[k].text); };
    for (let i = innermost; i >= 0 && trace.length < MAX_TRACE_FRAMES; i--) {
      const frame = this.frames[i];
      above(i + 1);
      if (frame.hidden) continue;
      const method = frame.kind === 'constructor' ? '<init>' : frame.kind === 'clinit' ? '<clinit>' : frame.method;
      trace.push(`${frame.cls.binaryName}.${method}(${this.fileName}:${i === innermost ? line : frame.line})`);
    }
    if (innermost + 1 > MAX_TRACE_FRAMES) trace.push(`... ${innermost + 1 - MAX_TRACE_FRAMES} more`);
    else above(0);
    return trace;
  }

  /** The class of the Java exception a thrown JS value stands for; undefined for signals and engine errors. */
  private exceptionClassOf(e: unknown): string | undefined {
    if (e instanceof JavaThrow) return e.value.kind === 'objectRef' ? e.value.className : undefined;
    if (e instanceof JavaRuntimeError) return e.className;
    if (e instanceof InterpreterError || e instanceof StdlibError) return parseRuntimeException(e.message)?.className;
    return undefined;
  }

  /** A Java exception as a thrown object (a runtime error made one, with its trace), so it can hold suppressed exceptions. */
  private asThrow(e: unknown): unknown {
    if (e instanceof JavaThrow) return e;
    const value = this.toExceptionValue(e);
    if (!value) return e;
    const thrown = new JavaThrow(value);
    const site = typeof e === 'object' && e !== null ? this.failureSites.get(e) : undefined;
    if (site) this.failureSites.set(thrown, site);
    return thrown;
  }

  /** The exception object a catch clause binds: the thrown value, or a new object for a runtime error. */
  private toExceptionValue(e: unknown): JavaValue | null {
    if (e instanceof JavaThrow) return e.value;
    if (e instanceof InterpreterError || e instanceof StdlibError) {
      const parsed = parseRuntimeException(e.message);
      if (parsed) {
        const value = newException(parsed.className, parsed.detail ? [javaString(parsed.detail)] : [], this.ctx);
        const details = e instanceof StdlibError ? e.details : this.errorDetails.get(e);
        if (details && value.kind === 'objectRef') {
          this.heapVersion++;
          const { fields } = this.heap.get(value.heapId) as JavaObject;
          for (const [name, detail] of Object.entries(details)) fields.set(`__${name}__`, detail);
        }
        const trace = this.failureSites.get(e)?.trace;
        if (trace && value.kind === 'objectRef') this.exceptionTraces.set(value.heapId, trace);
        return value;
      }
    }
    return null;
  }

  // ── Classes ──

  /** Give every constant variable its value before the program starts (javac folds them into the code). */
  private initConstants(): void {
    for (const rt of this.classes.values()) {
      for (const slot of rt.statics.values()) {
        const c = slot.field.constant;
        if (c === undefined) continue;
        slot.value = constValue(c, slot.field.type);
        slot.constant = true;
      }
    }
  }

  /**
   * Initialize a class at its first active use (JLS §12.4.1): its static
   * field initializers and static blocks run once, in textual order, in a
   * `<clinit>` frame, after those of its supertypes (#144). A class already
   * being initialized isn't initialized again. An exception becomes
   * ExceptionInInitializerError, and later uses NoClassDefFoundError.
   */
  private *initClass(cls: ClassSymbol): Gen<void> {
    const rt = this.classes.get(cls);
    if (!rt || rt.state === 'done' || rt.state === 'running') return;
    if (rt.state === 'failed') {
      throw new JavaThrow(this.newThrowable('NoClassDefFoundError', `Could not initialize class ${cls.binaryName}`));
    }
    rt.state = 'running';
    try {
      for (const s of this.initializedBefore(cls)) yield* this.initClass(s);
    } catch (thrown) {
      if (this.exceptionClassOf(thrown) !== undefined) rt.state = 'failed';
      throw thrown;
    }
    const items = rt.bound.staticInit.filter(i => i.kind !== 'field' || !rt.statics.get(i.field.name)?.constant);
    if (items.length === 0) {
      rt.state = 'done';
      return;
    }
    const frame = this.newFrame('<clinit>', 'clinit', cls);
    frame.gen = this.runStaticInit(frame, rt, items);
    try {
      yield frame;
      rt.state = 'done';
    } catch (thrown) {
      const exc = this.toExceptionValue(thrown);
      if (!exc) throw thrown;
      rt.state = 'failed';
      const isError = exc.kind === 'objectRef' && this.isSubclass(exc.className, 'Error');
      throw new JavaThrow(isError ? exc : this.newThrowable('ExceptionInInitializerError', null, exc));
    }
  }

  /**
   * The supertypes a class is initialized after (JLS §12.4.2): its superclass,
   * then each interface with a default method, the ones it extends before it.
   * An interface's own superinterfaces wait for a use of theirs.
   */
  private initializedBefore(cls: ClassSymbol): ClassSymbol[] {
    if (cls.kind === 'interface') return [];
    const out: ClassSymbol[] = [];
    const ofProgram = (t: ClassT | undefined) => (t && this.classes.has(t.symbol) ? t.symbol : undefined);
    const superclass = ofProgram(cls.superclass);
    if (superclass) out.push(superclass);
    const visit = (interfaces: readonly ClassT[]) => {
      for (const i of interfaces.map(ofProgram)) {
        if (!i) continue;
        visit(i.interfaces);
        if ([...i.methods.values()].flat().some(m => m.modifiers.has('default')) && !out.includes(i)) out.push(i);
      }
    };
    visit(cls.interfaces);
    return out;
  }

  private *runStaticInit(frame: Frame, rt: ClassRuntime, items: B.BInitializer[]): Gen<undefined> {
    for (const item of items) {
      if (item.kind === 'field') {
        this.stepAt(item.range.line);
        const v = this.isPure(item.value) ? this.pv(item.value) : yield* this.gv(item.value);
        rt.statics.get(item.field.name)!.value = v;
      } else if (item.kind === 'enumConstant') {
        yield* this.enumConstant(rt, item);
      } else {
        yield* this.blockIn(item.body, frame.scope, 'static');
      }
    }
    return undefined;
  }

  /** An enum constant (#16): an object of the enum (or of the constant's own class body) built by its constructor, then the static field. */
  private *enumConstant(rt: ClassRuntime, item: Extract<B.BInitializer, { kind: 'enumConstant' }>): Gen<void> {
    this.stepAt(item.range.line);
    const args: JavaValue[] = [];
    for (const a of item.args) args.push(this.isPure(a) ? this.pv(a) : yield* this.gv(a));
    const enumCls = rt.bound.symbol;
    const fields = new Map<string, JavaValue>();
    for (const [f, key] of this.layout(item.cls)) fields.set(key, defaultValue(runtimeTypeName(f.type)));
    const heapId = this.allocObject(item.cls.runtimeName, fields);
    (this.heap.get(heapId) as JavaObject).enumConstant = { name: item.field.name, ordinal: item.ordinal, enumName: enumCls.runtimeName };
    const self: JavaObjectRef = { kind: 'objectRef', heapId, className: item.cls.runtimeName };
    if (item.cls === enumCls) yield* this.construct(enumCls, item.ctor, self, args);
    else yield* this.constructAnonymous(item.cls, item.ctor, self, args);
    rt.statics.get(item.field.name)!.value = self;
  }

  /** An enum's constants in order (its class is initialized). */
  private enumConstants(cls: ClassSymbol): JavaValue[] {
    const rt = this.classes.get(cls)!;
    return [...rt.statics.values()].filter(s => s.field.enumOrdinal !== undefined)
      .sort((a, b) => a.field.enumOrdinal! - b.field.enumOrdinal!).map(s => s.value);
  }

  /** The constants of the enum a Class object (`Day.class`) or one of its constants is of (#118), its class initialized first. */
  private constantsOf(value: JavaValue): JavaValue[] | undefined {
    const obj = value.kind === 'objectRef' ? this.heap.get(value.heapId) as JavaObject | undefined : undefined;
    if (!obj) return undefined;
    const simple = obj.enumConstant?.enumName ?? (value as JavaObjectRef).className;
    const name = obj.enumConstant ? simple : simple === 'Class' ? javaValueToString(obj.fields.get('name') ?? javaNull(), this.heap) : '';
    const cls = [...this.classes.keys()].find(c => c.kind === 'enum' && (obj.enumConstant ? c.runtimeName === name : c.binaryName === name));
    if (!cls) return enumValues(name.slice(name.lastIndexOf('.') + 1), this.ctx);
    this.drive(this.initClass(cls));
    return this.enumConstants(cls);
  }

  private newThrowable(className: string, message: string | null, cause?: JavaValue): JavaValue {
    const ref = newException(className, [message === null ? javaNull() : javaString(message), ...(cause ? [cause] : [])], this.ctx, false);
    const trace = this.top() ? this.stackTrace(this.top().line) : undefined;
    if (trace && ref.kind === 'objectRef') this.exceptionTraces.set(ref.heapId, trace);
    return ref;
  }

  /** Is class `cls` the type `type` or a subtype: a user class's interfaces and superclass, then the library's hierarchy. */
  private isSubclass(cls: string, type: string, seen = new Set<string>()): boolean {
    if (cls === type || type === 'Object') return true;
    const sym = this.byName.get(cls);
    if (!sym) {
      if (cls === 'String') return isStringType(type);
      const unboxed = Object.entries(BOXES).find(([, b]) => b === cls)?.[0] as JavaPrimitiveType | undefined;
      return unboxed ? isBoxedInstanceOf(unboxed, type) : isLibrarySubtype(cls, type);
    }
    seen.add(cls);
    if (sym.interfaces.some(i => !seen.has(i.symbol.runtimeName) && this.isSubclass(i.symbol.runtimeName, type, seen))) return true;
    const sup = sym.superclass?.symbol;
    return sup !== undefined && sup.name !== 'Object' && this.isSubclass(sup.runtimeName, type, seen);
  }

  /**
   * Is class `sym` the class `target` or a subtype? By the classes
   * themselves, so a program's class named as a library's (a Stack beside
   * java.util.Stack) isn't one of those (#140).
   */
  private extendsClass(sym: ClassSymbol, target: ClassSymbol): boolean {
    if (sym === target || (target.isLibrary && target.name === 'Object')) return true;
    if (sym.isLibrary) return target.isLibrary && isLibrarySubtype(sym.name, target.name);
    return [sym.superclass, ...sym.interfaces].some(s => s !== undefined && this.extendsClass(s.symbol, target));
  }

  /** Does a catch clause's type take a thrown exception, whose class is `excClass` (exceptionClassOf)? */
  private catches(type: ClassSymbol, e: unknown, excClass: string): boolean {
    if (e instanceof JavaThrow) return this.instanceOf(e.value, classType(type));
    return type.isLibrary && isLibrarySubtype(excClass, type.name);
  }

  private isThrowable(value: JavaValue): boolean {
    return value.kind === 'objectRef' && this.isSubclass(value.className, 'Throwable');
  }

  private binaryName(className: string): string {
    const sym = this.byName.get(className);
    return sym ? sym.binaryName : qualifiedExceptionName(className);
  }

  private javaClassName(className: string): string {
    const sym = this.byName.get(className);
    if (sym) return sym.binaryName;
    return libraryBinaryName(className);
  }

  // ── Heap ──

  /** How many elements the arrays made so far have. */
  private arrayElements = 0;

  private allocArray(elementType: string, elements: JavaValue[]): string {
    // Nothing is ever freed here, so what a program allocates in all is what the engine has to hold (#155).
    if ((this.arrayElements += elements.length) > MAX_ARRAY_ELEMENTS) {
      throw new ExecutionLimit(`Stopped: the program made arrays of more than ${MAX_ARRAY_ELEMENTS.toLocaleString('en-US')} elements in all, the most there is room for here`, this.top()?.line ?? 0);
    }
    const id = String(this.nextHeapId++);
    this.heap.set(id, { elementType, elements });
    return id;
  }

  private allocObject(className: string, fields: Map<string, JavaValue>, builtin = false): string {
    const id = String(this.nextHeapId++);
    this.heap.set(id, builtin ? { className, fields, builtin } : { className, fields });
    return id;
  }

  // ── Statements ──

  private declare(frame: Frame, scope: Scope, local: LocalSymbol, value: JavaValue | undefined): VariableSlot {
    const type = runtimeTypeName(local.type);
    const slot: VariableSlot = value === undefined ? { value: defaultValue(type), type, unassigned: true } : { value, type };
    frame.slots.set(local, slot);
    if (local.name !== '_') scope.vars.set(local.name, slot);
    return slot;
  }

  private pushScope(label?: string): Scope {
    const frame = this.top();
    const scope: Scope = { vars: new Map(), parent: frame.current, label };
    frame.current = scope;
    return scope;
  }

  /** Run a block in a new scope nested in `parent`, so its locals end with it. */
  private *blockIn(block: B.BBlock, parent: Scope, label: string | undefined): Gen<void> {
    const frame = this.top();
    const scope: Scope = { vars: new Map(), parent, label };
    frame.current = scope;
    try {
      for (const s of block.statements) yield* this.exec(s, []);
    } catch (e) {
      throw this.atFailureSite(e); // while the block's locals are still shown
    } finally {
      frame.current = parent;
    }
  }

  private *exec(s: B.BStmt, labels: readonly string[]): Gen<void> {
    const frame = this.top();
    const line = s.range.line;
    switch (s.kind) {
      case 'Block': {
        // A block inherits its parent scope's label, so a loop body's variables show in the loop's block.
        yield* this.blockIn(s, frame.current, frame.current.label);
        return;
      }
      case 'LocalDecl':
        this.stepAt(line);
        yield* this.localDecl(s);
        if (s.patterns) this.dropPatterns(frame, s.patterns);
        return;
      case 'ExprStmt':
        this.stepAt(line);
        if (this.isPure(s.expr)) this.pv(s.expr);
        else yield* this.gv(s.expr);
        if (s.patterns) this.dropPatterns(frame, s.patterns);
        return;
      case 'If': return yield* this.ifStmt(s);
      case 'While': {
        const outer = frame.current;
        for (let first = true; ; first = false) {
          frame.current = outer;
          this.stepAt(line, !first);
          if (!first && this.threads.several) yield* isEmptyBody(s.body) ? this.threads.spin() : this.othersTurn();
          const condScope = s.patterns ? this.pushScope('while') : outer;
          if (!javaValueToBoolean(this.isPure(s.cond) ? this.pv(s.cond) : yield* this.gv(s.cond))) break;
          try {
            yield* this.blockScoped(s.body, condScope, 'while');
          } catch (e) {
            if (e instanceof BreakSignal && targets(e, labels)) break;
            if (e instanceof ContinueSignal && targets(e, labels)) continue;
            throw e;
          }
        }
        frame.current = outer;
        this.keepPatterns(frame, s.kept);
        return;
      }
      case 'DoWhile': {
        const outer = frame.current;
        for (let first = true; ; first = false) {
          this.tick(line);
          if (!first && this.threads.several) yield* this.othersTurn();
          if (!first) frame.lastStepLine = undefined; // jumped back to the body
          try {
            yield* this.blockScoped(s.body, outer, 'do-while');
          } catch (e) {
            if (e instanceof BreakSignal && targets(e, labels)) break;
            if (!(e instanceof ContinueSignal && targets(e, labels))) throw e;
          }
          frame.current = outer;
          this.stepAt(s.cond.range.line);
          if (s.patterns) this.pushScope('do-while');
          if (!javaValueToBoolean(this.isPure(s.cond) ? this.pv(s.cond) : yield* this.gv(s.cond))) break;
        }
        frame.current = outer;
        this.keepPatterns(frame, s.kept);
        return;
      }
      case 'For': {
        const outer = frame.current;
        const forScope = this.pushScope('for');
        try {
          for (const init of s.init) {
            if (init.kind === 'LocalDecl') yield* this.localDecl(init);
            else if (init.kind === 'ExprStmt') { if (this.isPure(init.expr)) this.pv(init.expr); else yield* this.gv(init.expr); }
          }
          for (let first = true; ; first = false) {
            frame.current = forScope;
            this.stepAt(line, !first);
            if (!first && this.threads.several) yield* !s.cond || !isEmptyBody(s.body) || s.update.length ? this.othersTurn() : this.threads.spin();
            if (s.cond && !javaValueToBoolean(this.isPure(s.cond) ? this.pv(s.cond) : yield* this.gv(s.cond))) break;
            try {
              yield* this.blockScoped(s.body, forScope, 'for');
            } catch (e) {
              if (e instanceof BreakSignal && targets(e, labels)) break;
              if (!(e instanceof ContinueSignal && targets(e, labels))) throw e;
            }
            frame.current = forScope;
            for (const u of s.update) {
              if (this.isPure(u)) this.pv(u);
              else yield* this.gv(u);
            }
          }
        } finally {
          frame.current = outer;
        }
        this.keepPatterns(frame, s.kept);
        return;
      }
      case 'ForEach': return yield* this.forEach(s, labels);
      case 'Labeled':
        try {
          yield* this.exec(s.body, [...labels, s.label]);
        } catch (e) {
          if (e instanceof BreakSignal && e.label === s.label) return;
          throw e;
        }
        return;
      case 'SwitchStmt':
        this.stepAt(line);
        yield* this.switch_(s.switch, false);
        return;
      case 'Break': this.stepAt(line); throw new BreakSignal(s.label);
      case 'Continue': this.stepAt(line); throw new ContinueSignal(s.label);
      case 'Return': {
        this.stepAt(line);
        const value = s.value ? (this.isPure(s.value) ? this.pv(s.value) : yield* this.gv(s.value)) : undefined;
        this.top().returnFrom = this.top().current;
        throw new ReturnSignal(value, line);
      }
      case 'Yield': {
        this.stepAt(line);
        throw new YieldSignal(this.isPure(s.value) ? this.pv(s.value) : yield* this.gv(s.value));
      }
      case 'Throw': {
        this.stepAt(line);
        const before = this.snapshots.length;
        const value = this.isPure(s.value) ? this.pv(s.value) : yield* this.gv(s.value);
        if (value.kind === 'null') throw nullPointer(`Cannot throw exception${this.because(s.value)}`, line);
        // Creating the exception ran its constructor: show the throw again, where the exception starts.
        if (this.snapshots.length !== before) this.stepAt(line, true);
        throw new JavaThrow(value);
      }
      case 'Try': return yield* this.tryStmt(s);
      case 'Synchronized': {
        this.stepAt(line);
        const lock = this.isPure(s.lock) ? this.pv(s.lock) : yield* this.gv(s.lock);
        if (lock.kind === 'null') throw nullPointer(`Cannot enter synchronized block${this.because(s.lock)}`, line);
        yield* this.threads.enter(lock);
        try {
          yield* this.blockIn(s.body, frame.current, 'synchronized');
        } finally {
          this.threads.exit(lock);
        }
        return;
      }
      case 'Assert':
        // `java` runs with assertions disabled, so the condition isn't evaluated; the step shows it was reached.
        this.stepAt(line);
        return;
      case 'Empty': return;
      case 'Unsupported': throw new UnsupportedFeatureError(s.construct, line, s.singular ?? false);
    }
  }

  /** A loop or if body: a block nests in a scope with the construct's label; a single statement runs in it. */
  private *blockScoped(body: B.BStmt, parent: Scope, label: string): Gen<void> {
    const frame = this.top();
    const scope: Scope = { vars: new Map(), parent, label };
    frame.current = scope;
    try {
      if (body.kind === 'Block') {
        for (const st of body.statements) yield* this.exec(st, []);
      } else {
        yield* this.exec(body, []);
      }
    } catch (e) {
      throw this.atFailureSite(e);
    } finally {
      frame.current = parent;
    }
  }

  private *localDecl(s: B.BLocalDecl): Gen<void> {
    const frame = this.top();
    for (const d of s.declarators) {
      if (!d.init) {
        this.declare(frame, frame.current, d.local, undefined);
        continue;
      }
      const value = this.isPure(d.init) ? this.pv(d.init) : yield* this.gv(d.init);
      this.declare(frame, frame.current, d.local, value);
    }
  }

  private *ifStmt(s: B.BIf): Gen<void> {
    const frame = this.top();
    const outer = frame.current;
    this.stepAt(s.range.line);
    // A condition with a pattern (o instanceof String s) binds in a scope of its own, which the branches nest in.
    const condScope = s.patterns ? this.pushScope('if') : outer;
    try {
      const cond = javaValueToBoolean(this.isPure(s.cond) ? this.pv(s.cond) : yield* this.gv(s.cond));
      const branch = cond ? s.then : s.else;
      if (branch) yield* this.blockScoped(branch, condScope, cond ? 'if' : 'else');
      frame.current = outer;
      // `if (!(o instanceof String s)) return;` leaves s in scope after the if.
      this.keepPatterns(frame, s.kept);
    } finally {
      frame.current = outer;
    }
  }

  /** The patterns' variables a statement leaves in scope after it. */
  private keepPatterns(frame: Frame, kept: LocalSymbol[] | undefined): void {
    for (const local of kept ?? []) {
      const slot = frame.slots.get(local);
      if (slot) frame.current.vars.set(local.name, slot);
    }
  }

  /** The variables of the patterns in a statement's expression, gone after it. */
  private dropPatterns(frame: Frame, patterns: LocalSymbol[]): void {
    const { vars } = frame.current;
    for (const { slot, name } of patterns.map(l => ({ slot: frame.slots.get(l), name: l.name }))) if (slot && vars.get(name) === slot) vars.delete(name);
  }

  private *forEach(s: B.BForEach, labels: readonly string[]): Gen<void> {
    const frame = this.top();
    const outer = frame.current;
    const line = s.range.line;
    this.stepAt(line);
    const iterable = this.isPure(s.iterable) ? this.pv(s.iterable) : yield* this.gv(s.iterable);
    let next: () => Gen<JavaValue | undefined>;
    if (iterable.kind === 'null') {
      // javac reads an array's length, and calls iterator() on anything else.
      const t = erasure(s.iterable.type);
      throw nullPointer(`Cannot ${t.tag === 'class' ? `invoke "${npeClassName(t.symbol)}.iterator()"` : 'read the array length'}${this.because(s.iterable)}`, line);
    } else if (iterable.kind === 'arrayRef') {
      const arr = this.heap.get(iterable.heapId);
      const elements = arr && isJavaArray(arr) ? arr.elements : [];
      let i = 0;
      next = () => immediately(i < elements.length ? elements[i++] : undefined);
    } else if (iterable.kind === 'objectRef' && isLibraryObject(this.heap.get(iterable.heapId)) && !this.libraryOverride(iterable, 'iterator', 0)) {
      const iterator = this.stdlib(line, () => forEachIterator(iterable, this.ctx));
      if (!iterator) throw new InterpreterError('Enhanced for loop requires an array or collection', line);
      // Taking the next element changes nothing a step draws (#98): the loop's iterator isn't an object of the program's.
      next = () => immediately(this.stdlib(line, () => (iterator.hasNext() ? iterator.next() : undefined), false));
    } else {
      // A program's Iterable (#16): iterator(), then hasNext() and next() each time, as javac compiles the loop.
      const iterator = yield* this.callByName(iterable, 'iterator', [], () => '', line);
      next = () => this.iteratorNext(iterator, line);
    }
    const forScope = this.pushScope('for');
    const slot = this.declare(frame, forScope, s.local, undefined);
    const sourceSlot: VariableSlot = { value: javaNull(), type: runtimeTypeName(s.elementSource.type) };
    frame.slots.set(s.elementSource, sourceSlot);
    let first = true;
    try {
      for (;;) {
        frame.current = forScope;
        if (!first) this.stepAt(line, true);
        first = false;
        const element = yield* next();
        if (element === undefined) break;
        sourceSlot.value = element;
        slot.value = this.isPure(s.element) ? this.pv(s.element) : yield* this.gv(s.element);
        slot.unassigned = false;
        try {
          yield* this.blockScoped(s.body, forScope, 'for');
        } catch (e) {
          if (e instanceof BreakSignal && targets(e, labels)) break;
          if (e instanceof ContinueSignal && targets(e, labels)) continue;
          throw e;
        }
      }
    } finally {
      frame.current = outer;
    }
  }

  /** The next element from an iterator of the program's: hasNext(), then next(), each a call that may show its frame. */
  private *iteratorNext(iterator: JavaValue, line: number): Gen<JavaValue | undefined> {
    if (!javaValueToBoolean(yield* this.callByName(iterator, 'hasNext', [], () => '"java.util.Iterator.hasNext()" because the iterator is null', line))) return undefined;
    return yield* this.callByName(iterator, 'next', [], () => '', line);
  }

  /**
   * try/catch/finally (and try-with-resources): a Java exception is matched
   * against the catch clauses; finally runs however the try or catch part
   * ends, and if it ends abruptly itself, that replaces the pending outcome.
   * System.exit and engine errors (an unsupported feature, the step limit)
   * run no catch or finally.
   */
  private *tryStmt(s: B.BTry): Gen<void> {
    const frame = this.top();
    const outer = frame.current;
    let pending: unknown;
    let hasPending = false;
    try {
      if (s.resources.length) yield* this.withResources(s, outer);
      else yield* this.blockIn(s.block, outer, 'try');
    } catch (thrown) {
      if (thrown instanceof HaltSignal) throw thrown;
      const e = this.atFailureSite(thrown);
      const excClass = this.exceptionClassOf(e);
      if (excClass === undefined && !isControlSignal(e)) throw e;
      const clause = excClass !== undefined ? s.catches.find(c => c.types.some(t => this.catches(t, e, excClass))) : undefined;
      if (!clause) {
        pending = e;
        hasPending = true;
      } else {
        const exc = this.toExceptionValue(e)!;
        const catchScope: Scope = { vars: new Map(), parent: outer, label: 'catch' };
        frame.current = catchScope;
        try {
          this.declare(frame, catchScope, clause.local, exc);
          for (const st of clause.body.statements) yield* this.exec(st, []);
        } catch (thrownInCatch) {
          const inCatch = this.atFailureSite(thrownInCatch);
          if (inCatch instanceof HaltSignal || !(isControlSignal(inCatch) || this.exceptionClassOf(inCatch) !== undefined)) throw inCatch;
          pending = inCatch;
          hasPending = true;
        } finally {
          frame.current = outer;
        }
      }
    }
    if (s.finally) yield* this.blockIn(s.finally, outer, 'finally');
    if (hasPending) throw pending;
  }

  /** try-with-resources: open the resources in order (visible only in the try), close the opened ones in reverse. */
  private *withResources(s: B.BTry, outer: Scope): Gen<void> {
    const frame = this.top();
    const resourceScope: Scope = { vars: new Map(), parent: outer, label: 'try' };
    frame.current = resourceScope;
    const opened: JavaValue[] = [];
    let pending: unknown;
    let hasPending = false;
    try {
      for (const r of s.resources) {
        if (r.kind === 'LocalDecl') {
          this.stepAt(r.range.line);
          const d = r.declarators[0];
          const value = d.init ? (this.isPure(d.init) ? this.pv(d.init) : yield* this.gv(d.init)) : javaNull();
          this.declare(frame, resourceScope, d.local, value);
          opened.push(value);
        } else {
          const expr = r as B.BExpr;
          opened.push(this.isPure(expr) ? this.pv(expr) : yield* this.gv(expr));
        }
      }
      yield* this.blockIn(s.block, resourceScope, 'try');
    } catch (thrown) {
      const e = this.atFailureSite(thrown);
      if (e instanceof HaltSignal || !(isControlSignal(e) || this.exceptionClassOf(e) !== undefined)) throw e;
      pending = e;
      hasPending = true;
    }
    for (let i = opened.length - 1; i >= 0; i--) {
      const value = opened[i];
      if (value.kind === 'null') continue;
      // javac puts the implicit close() calls on the try's line, which a stack trace shows (#64).
      frame.line = s.range.line;
      try {
        yield* this.callByName(value, 'close', [], () => '', s.range.line);
      } catch (thrown) {
        const e = this.atFailureSite(thrown);
        if (e instanceof HaltSignal || this.exceptionClassOf(e) === undefined) throw e;
        // An exception already on its way keeps going with this one suppressed (#64); a return or break gives way to it.
        if (hasPending && this.exceptionClassOf(pending) !== undefined) {
          pending = this.asThrow(pending);
          const closed = this.toExceptionValue(e);
          if (closed) {
            throwableState((pending as JavaThrow).value, this.heap)!.suppressed.push(closed);
            this.heapVersion++;
          }
        } else {
          pending = e;
          hasPending = true;
        }
      }
    }
    frame.current = outer;
    if (hasPending) throw pending;
  }

  /**
   * A switch statement, or (`asExpression`) expression. The first matching
   * label wins, `default` only when none matches; colon groups fall through
   * until a break (or, in an expression, a yield). The block is one scope.
   */
  private *switch_(sw: B.BSwitch, asExpression: boolean): Gen<JavaValue> {
    const frame = this.top();
    const outer = frame.current;
    const line = sw.range.line;
    const selector = this.isPure(sw.selector) ? this.pv(sw.selector) : yield* this.gv(sw.selector);
    const scope = this.pushScope('switch');
    try {
      if (selector.kind === 'null' && !sw.cases.some(c => c.labels.some(l => l.kind === 'null'))) {
        // A switch on patterns asks Objects.requireNonNull, whose exception has no message.
        if (sw.selectorKind === 'pattern') throw new InterpreterError('NullPointerException', line);
        const t = erasure(sw.selector.type);
        const call = sw.selectorKind === 'string' ? 'String.hashCode()' : t.tag === 'class' ? `${npeClassName(t.symbol)}.ordinal()` : 'Object.hashCode()';
        throw nullPointer(`Cannot invoke "${call}"${this.because(sw.selector)}`, line);
      }
      let match = -1;
      let defaultIndex = -1;
      search: for (let i = 0; i < sw.cases.length; i++) {
        const c = sw.cases[i];
        for (const label of c.labels) {
          if (label.kind === 'default') { defaultIndex = i; continue; }
          let matched: boolean;
          const bindings: [LocalSymbol, JavaValue][] = [];
          if (label.kind === 'pattern') {
            matched = (selector.kind !== 'null') && (yield* this.matches(label.pattern, selector, bindings, line));
            if (matched) for (const [local, v] of bindings) this.declare(frame, scope, local, v);
          } else matched = this.labelMatches(label, selector, line);
          if (!matched) continue;
          // Its `when` is asked with the pattern's variables, on the case's own line.
          if (c.guard && c.guard.range.line !== line) this.stepAt(c.guard.range.line);
          if (c.guard && !javaValueToBoolean(this.isPure(c.guard) ? this.pv(c.guard) : yield* this.gv(c.guard))) {
            // The next label's variables are others.
            for (const [local] of bindings) scope.vars.delete(local.name);
            continue;
          }
          match = i;
          break search;
        }
      }
      if (match < 0) match = defaultIndex;
      if (match < 0) {
        // Only a record with a null component can get past cases that cover every value.
        if (sw.exhaustive) throw new JavaThrow(this.newThrowable('MatchException', null));
        return javaNull();
      }
      if (sw.arrow) {
        const c = sw.cases[match];
        if (c.value) {
          // The case chosen, if it is on a line of its own (#166).
          if (c.value.range.line !== line) this.stepAt(c.value.range.line);
          return this.isPure(c.value) ? this.pv(c.value) : yield* this.gv(c.value);
        }
        for (const st of c.body) yield* this.exec(st, []);
        if (asExpression) throw new InterpreterError('The switch expression ended without yielding a value', line);
        return javaNull();
      }
      for (let i = match; i < sw.cases.length; i++) for (const st of sw.cases[i].body) yield* this.exec(st, []);
      if (asExpression) throw new InterpreterError('The switch expression ended without yielding a value', line);
      return javaNull();
    } catch (e) {
      if (asExpression && e instanceof YieldSignal) return e.value;
      if (!asExpression && e instanceof BreakSignal && e.label === undefined) return javaNull();
      throw this.atFailureSite(e);
    } finally {
      frame.current = outer;
    }
  }

  /**
   * Does a value match a pattern (JLS §14.30.2)? What its variables get goes
   * into `bindings`. A record's components are read by their accessors, in
   * order as far as they match; an exception from one is a MatchException.
   */
  private *matches(p: B.BPattern, v: JavaValue, bindings: [LocalSymbol, JavaValue][], line: number): Gen<boolean> {
    if (p.kind === 'any') return true;
    if (p.kind === 'record') {
      if (!this.instanceOf(v, p.type)) return false;
      for (const { method, pattern } of p.parts) {
        let part: JavaValue;
        if (method.synthetic) part = this.synthetic(method, v, [], line);
        else {
          try {
            part = (yield this.methodFrame(method, v, [], line)) ?? javaNull();
          } catch (e) {
            const cause = this.toExceptionValue(e);
            if (!cause) throw e;
            throw new JavaThrow(this.newThrowable('MatchException', this.stringify(cause), cause));
          }
        }
        if (!(yield* this.matches(pattern, part, bindings, line))) return false;
      }
      return true;
    }
    if (!p.total && !this.instanceOf(v, p.type)) return false;
    if (p.binding) bindings.push([p.binding, v]);
    return true;
  }

  private labelMatches(label: B.BCaseLabel, selector: JavaValue, line: number): boolean {
    switch (label.kind) {
      case 'null': return selector.kind === 'null';
      case 'constant':
        if (selector.kind === 'string') return typeof label.value === 'string' && selector.value === label.value;
        if (selector.kind === 'primitive') return typeof label.value !== 'string' && javaValueToNumber(selector) === Number(label.value);
        return false;
      case 'enum': {
        const obj = selector.kind === 'objectRef' ? (this.heap.get(selector.heapId) as JavaObject | undefined) : undefined;
        return obj?.enumConstant?.name === label.name && (!label.owner || this.instanceOf(selector, classType(label.owner)));
      }
      case 'unsupported': throw new UnsupportedFeatureError(label.construct, line);
      default: return false;
    }
  }

  // ── Expressions ──

  /** Can this expression run without calling the program's code (so without yielding a frame)? */
  private isPure(e: B.BExpr): boolean {
    const cached = this.pureCache.get(e);
    if (cached !== undefined) return cached;
    const pure = this.computePure(e);
    this.pureCache.set(e, pure);
    return pure;
  }

  private computePure(e: B.BExpr): boolean {
    const p = (x: B.BExpr | undefined) => !x || this.isPure(x);
    switch (e.kind) {
      case 'Const': case 'Local': case 'This': case 'OuterThis': case 'ClassLiteral': case 'Unsupported': return true;
      case 'Lambda': return !e.receiver || this.isPure(e.receiver.value);
      case 'StaticField': return !e.through && (e.field.owner.isLibrary || e.field.constant !== undefined);
      case 'Field': return p(e.target);
      case 'ArrayLength': return p(e.array);
      case 'ArrayElement': return p(e.array) && p(e.index);
      case 'Call': {
        if (!e.method.owner.isLibrary || waits(e.method) || e.through) return false;
        if (!e.method.isStatic && !this.libraryReceiver(e.target)) return false;
        // A call back into the program's toString, hashCode or equals runs as a frame (#98).
        if (this.callbackKind(e)) return false;
        return p(e.target) && e.args.every(p);
      }
      case 'DynamicCall': return false;
      case 'New': return e.cls.isLibrary && e.args.every(p);
      case 'NewArray': return e.dims.every(p);
      case 'ArrayLiteral': return e.elements.every(p);
      case 'Unary': return p(e.operand);
      case 'IncDec': return this.isPure(e.target);
      case 'Binary': case 'Logical': case 'RefEquals': return p(e.left) && p(e.right);
      // A program's toString() runs as a frame (stringOf).
      case 'Concat': return p(e.left) && p(e.right) && !this.mayPrintByProgram(e.left.type) && !this.mayPrintByProgram(e.right.type);
      case 'Assign': return this.isPure(e.target) && p(e.value);
      case 'CompoundAssign': return this.isPure(e.target) && p(e.value) && !(e.concat && (this.mayPrintByProgram(e.target.type) || this.mayPrintByProgram(e.value.type)));
      case 'Conditional': return p(e.cond) && p(e.then) && p(e.else);
      case 'Convert': return p(e.expr);
      case 'InstanceOf': return !e.pattern && p(e.expr);
      case 'SwitchExpr': return false;
    }
  }

  /**
   * Does this library call call back into the program (CALLBACK_CALLS, #98)?
   * The overload taking an Object, given a value whose class the program may
   * have written (or a collection that may hold one); Objects.hash always.
   */
  private callbackKind(e: B.BCall): 'string' | 'hash' | 'equals' | undefined {
    const name = `${e.method.owner.name}.${e.method.name}`;
    const kind = Object.hasOwn(CALLBACK_CALLS, name) ? CALLBACK_CALLS[name] : undefined;
    if (!kind || name === 'Objects.hash') return kind;
    // The argument converted: the last one for append, insert and print; the first otherwise.
    const i = name.startsWith('Objects.') || name === 'String.valueOf' ? 0 : e.args.length - 1;
    const param = e.method.params[i]?.type;
    const takesObject = param?.tag === 'class' && param.symbol.name === 'Object';
    return takesObject && this.mayPrintByProgram(e.args[i].type) ? kind : undefined;
  }

  /**
   * A library call whose callbacks into the program run as frames on the
   * explicit stack (#98): its toString, hashCode or equals calls made first,
   * by the generators that yield the program's frames, and the library given
   * their results. Undefined to leave the call to the library as it is (a
   * null receiver's NullPointerException comes before any argument's toString).
   */
  private *callWithCallbacks(e: B.BCall, target: JavaValue | undefined, args: JavaValue[]): Gen<JavaValue | undefined> {
    const kind = this.callbackKind(e);
    if (!kind || (!e.method.isStatic && target?.kind !== 'objectRef')) return undefined;
    const name = `${e.method.owner.name}.${e.method.name}`;
    const text = function* (this: Evaluator, v: JavaValue): Gen<JavaValue> {
      return v.kind === 'string' ? v : javaString(yield* this.stringOf(v));
    }.bind(this);
    switch (name) {
      case 'String.valueOf': return yield* text(args[0]);
      case 'Objects.toString':
        if (args[0].kind === 'null') return args.length > 1 ? args[1] : javaString('null');
        return yield* text(args[0]);
      case 'Objects.hash': {
        // Arrays.hashCode of the varargs array (#63), each element's hashCode on the explicit stack.
        const arr = args[0].kind === 'arrayRef' ? this.heap.get(args[0].heapId) : undefined;
        if (!arr || !isJavaArray(arr)) return javaInt(0);
        let h = 1;
        for (const v of [...arr.elements]) h = (Math.imul(31, h) + (yield* this.hashOf(v))) | 0;
        return javaInt(h);
      }
      case 'Objects.hashCode': return javaInt(args[0].kind === 'null' ? 0 : yield* this.hashOf(args[0]));
      case 'Objects.equals': return javaBool(yield* this.equalsOf(args[0], args[1]));
    }
    // append, insert, print, println: the text, then the library's method.
    const last = args.length - 1;
    return yield* this.callLibrary(e, target, [...args.slice(0, last), yield* text(args[last])]);
  }

  /** A value's hashCode() on the explicit stack (#98): a program's runs as a frame; anything else is hashed as the library hashes it. */
  private *hashOf(value: JavaValue): Gen<number> {
    if (value.kind === 'objectRef' && !isBuiltinObject(this.heap.get(value.heapId))) {
      const code = this.programCode(value, 'hashCode', [], this.top()?.line ?? 0, this.callbackMethod('hashCode', 0));
      if (code) {
        const result = 'frame' in code ? ((yield code.frame) ?? javaNull()) : code.value;
        return javaValueToNumber(result) | 0;
      }
    }
    return hashCodeOf(value, this.ctx);
  }

  /** Objects.equals(a, b) on the explicit stack (#98): the same object, or a.equals(b), a program's equals running as a frame. */
  private *equalsOf(a: JavaValue, b: JavaValue): Gen<boolean> {
    if (refEquals(a, b)) return true;
    if (a.kind === 'null') return false;
    if (a.kind === 'objectRef' && !isBuiltinObject(this.heap.get(a.heapId))) {
      const code = this.programCode(a, 'equals', [b], this.top()?.line ?? 0, this.callbackMethod('equals', 1));
      if (code) return javaValueToBoolean('frame' in code ? ((yield code.frame) ?? javaNull()) : code.value);
    }
    return valuesEqual(a, b, this.ctx);
  }

  /** Could string conversion of a value of this type run a program's toString()? Not for a primitive, a String, a box or an array. */
  private mayPrintByProgram(t: JType): boolean {
    if (t.tag === 'primitive' || t.tag === 'null' || t.tag === 'array') return false;
    return !(t.tag === 'class' && t.symbol.isLibrary && (t.symbol.name === 'String' || unboxedType(t) !== undefined));
  }

  /** Is a library method called on this receiver surely the library's (not a program class's implementation)? */
  private libraryReceiver(target: B.BExpr | undefined): boolean {
    if (!target) return true;
    const t = target.type;
    if (t.tag === 'array') return true;
    if (t.tag !== 'class') return false;
    const sym = t.symbol;
    if (!sym.isLibrary) return false;
    if (sym.name === 'Object' || this.isSubclassSym(sym, 'Throwable')) return false;
    return !sym.isInterface || LIBRARY_ONLY_INTERFACES.has(sym.name);
  }

  private isSubclassSym(sym: ClassSymbol, name: string): boolean {
    for (let c: ClassSymbol | undefined = sym; c; c = c.superclass?.symbol) if (c.name === name) return true;
    return false;
  }

  /**
   * What was null, as the JVM's helpful messages say it: ` because "n.next" is
   * null`, ` because the return value of "java.util.Map.get(Object)" is null`,
   * or nothing where it can't tell (a conditional's value).
   */
  private because(e: B.BExpr | undefined): string {
    while (e && (e.kind === 'Convert' || e.kind === 'Assign')) e = e.kind === 'Convert' ? e.expr : e.value;
    if (e?.kind === 'Local' && e.local.elementOf) {
      // A for-each loop's next element.
      const { array } = e.local.elementOf;
      return ` because ${array ? `"${this.nullSource(array, 5) ?? '<array>'}[...]"` : 'the return value of "java.util.Iterator.next()"'} is null`;
    }
    const source = e && this.nullSource(e, 5);
    if (source === undefined) return '';
    return e!.kind === 'Call' || e!.kind === 'DynamicCall' ? ` because the return value of "${source}" is null` : ` because "${source}" is null`;
  }

  /** An expression as those messages write it, at most `depth` accesses deep. */
  private nullSource(e: B.BExpr, depth: number): string | undefined {
    if (depth <= 0) return undefined;
    switch (e.kind) {
      case 'Convert': return this.nullSource(e.expr, depth);
      case 'Assign': return this.nullSource(e.value, depth);
      case 'Const': return e.value === null ? 'null' : typeof e.value === 'number' ? String(e.value) : undefined;
      case 'This': return 'this';
      case 'OuterThis': {
        // The fields javac keeps enclosing instances in, numbered by how deep the enclosing class is.
        const self = this.top().thisValue;
        let cls = self?.kind === 'objectRef' ? this.byName.get(self.className) : undefined;
        let path = 'this';
        for (; cls?.outer && !this.extendsClass(cls, e.cls); cls = cls.outer) {
          let level = 0;
          for (let o = cls.outer.outer; o; o = o.outer) level++;
          path += `.this$${level}`;
        }
        return path;
      }
      case 'Local': return this.top().slots.has(e.local) || !this.top().thisValue ? e.local.name : `this.val$${e.local.name}`;
      case 'StaticField': return `${npeClassName(e.field.owner)}.${e.field.name}`;
      case 'Field': {
        const of = this.nullSource(e.target, depth - 1);
        return of === undefined ? e.field.name : `${of}.${e.field.name}`;
      }
      case 'ArrayElement': return `${this.nullSource(e.array, depth - 1) ?? '<array>'}[${this.nullSource(e.index, depth - 1) ?? '...'}]`;
      case 'Call': return this.methodText(e.method, e.target);
      case 'DynamicCall': return `${e.owner ? `${npeClassName(e.owner)}.` : ''}${e.name}()`;
    }
    return undefined;
  }

  private line(e: B.BExpr): number {
    return this.top()?.line || e.range.line;
  }

  /** Evaluate a pure expression. */
  private pv(e: B.BExpr): JavaValue {
    switch (e.kind) {
      case 'Const': return this.constant(e);
      case 'Local': return slotReference(this.slotOf(e.local), e.local.name, this.line(e)).get();
      case 'StaticField': return this.readStatic(e.field);
      case 'Field': return this.readField(this.pv(e.target), e);
      case 'This': return this.top().thisValue ?? javaNull();
      case 'OuterThis': return this.outerThis(e.cls);
      case 'ClassLiteral': return this.classObjectNamed(e.name, e.simpleName);
      case 'Lambda': return this.makeLambda(e, e.receiver ? this.pv(e.receiver.value) : undefined);
      case 'ArrayLength': return this.arrayLength(this.pv(e.array), e);
      case 'ArrayElement': return this.elementRef(this.pv(e.array), this.pv(e.index), e).get();
      case 'Call': return this.callLibraryNow(e, e.target ? this.pv(e.target) : undefined, e.args.map(a => this.pv(a)));
      case 'New': return this.newLibrary(e, e.args.map(a => this.pv(a)));
      case 'NewArray': return this.newArray(e, e.dims.map(d => this.pv(d)));
      case 'ArrayLiteral': return this.arrayLiteral(e.type.component, e.elements.map(x => this.pv(x)));
      case 'Unary': return this.unaryOp(e, this.pv(e.operand));
      case 'IncDec': return this.incDec(e, this.refPure(e.target));
      case 'Binary': return this.binaryOp(e, this.pv(e.left), this.pv(e.right));
      case 'Logical': {
        const l = javaValueToBoolean(this.pv(e.left));
        if (e.op === '&&' ? !l : l) return javaBool(l);
        return javaBool(javaValueToBoolean(this.pv(e.right)));
      }
      case 'RefEquals': return javaBool(refEquals(this.pv(e.left), this.pv(e.right)) !== e.negate);
      case 'Concat': return this.concat(this.pv(e.left), this.pv(e.right));
      case 'Assign': {
        const ref = this.refPure(e.target);
        return ref.set(this.pv(e.value));
      }
      case 'CompoundAssign': {
        const ref = this.refPure(e.target);
        const current = ref.get();
        return ref.set(this.compound(e, current, this.pv(e.value)));
      }
      case 'Conditional': return javaValueToBoolean(this.pv(e.cond)) ? this.pv(e.then) : this.pv(e.else);
      case 'Convert': return this.convert(e, this.pv(e.expr));
      case 'InstanceOf': return this.instanceOfExpr(e, this.pv(e.expr));
      case 'Unsupported': throw new UnsupportedFeatureError(e.construct, this.line(e), e.singular ?? false);
      default: throw new InterpreterError(`Can't evaluate ${e.kind} here`, this.line(e));
    }
  }

  /** Evaluate the value a static member is reached through, for its effects (#150). */
  private *drop(e: B.BExpr): Gen<void> {
    if (this.isPure(e)) this.pv(e);
    else yield* this.gv(e);
  }

  /** Evaluate an expression that may call the program's code, yielding frames. */
  private *gv(e: B.BExpr): Gen<JavaValue> {
    switch (e.kind) {
      case 'StaticField': {
        if (e.through) yield* this.drop(e.through);
        if (e.field.constant === undefined) yield* this.initClass(e.field.owner);
        return this.readStatic(e.field);
      }
      case 'Field': return this.readField(this.isPure(e.target) ? this.pv(e.target) : yield* this.gv(e.target), e);
      case 'ArrayLength': return this.arrayLength(this.isPure(e.array) ? this.pv(e.array) : yield* this.gv(e.array), e);
      case 'ArrayElement': {
        const array = this.isPure(e.array) ? this.pv(e.array) : yield* this.gv(e.array);
        const index = this.isPure(e.index) ? this.pv(e.index) : yield* this.gv(e.index);
        return this.elementRef(array, index, e).get();
      }
      case 'Call': {
        if (e.through) yield* this.drop(e.through);
        const target = e.target ? (this.isPure(e.target) ? this.pv(e.target) : yield* this.gv(e.target)) : undefined;
        const args: JavaValue[] = [];
        for (const a of e.args) args.push(this.isPure(a) ? this.pv(a) : yield* this.gv(a));
        // (invokestatic comes after the arguments, #150.)
        if (e.method.isStatic && !e.method.owner.isLibrary) yield* this.initClass(e.method.owner);
        if (e.method.owner.isLibrary) {
          const done = yield* this.callWithCallbacks(e, target, args);
          return done !== undefined ? this.toStatic(done, e.type) : yield* this.callLibrary(e, target, args);
        }
        return yield* this.callUser(e.method, e.dispatch, target, args, e);
      }
      case 'DynamicCall': {
        const target = e.target ? (this.isPure(e.target) ? this.pv(e.target) : yield* this.gv(e.target)) : undefined;
        const args: JavaValue[] = [];
        for (const a of e.args) args.push(this.isPure(a) ? this.pv(a) : yield* this.gv(a));
        if (!target) return this.callStatic(e.owner?.name ?? '?', e.name, args, this.line(e));
        return yield* this.callByName(target, e.name, args, () => `"${e.name}()"${this.because(e.target)}`, this.line(e));
      }
      case 'New': {
        if (!e.cls.isLibrary) yield* this.initClass(e.cls);
        const args: JavaValue[] = [];
        for (const a of e.args) args.push(this.isPure(a) ? this.pv(a) : yield* this.gv(a));
        if (e.cls.isLibrary) return this.newLibrary(e, args);
        return yield* this.newUser(e, args);
      }
      case 'NewArray': {
        const dims: JavaValue[] = [];
        for (const d of e.dims) dims.push(this.isPure(d) ? this.pv(d) : yield* this.gv(d));
        return this.newArray(e, dims);
      }
      case 'ArrayLiteral': {
        const values: JavaValue[] = [];
        for (const x of e.elements) values.push(this.isPure(x) ? this.pv(x) : yield* this.gv(x));
        return this.arrayLiteral(e.type.component, values);
      }
      case 'Unary': return this.unaryOp(e, this.isPure(e.operand) ? this.pv(e.operand) : yield* this.gv(e.operand));
      case 'IncDec': return this.incDec(e, yield* this.refGen(e.target));
      case 'Binary': {
        const l = this.isPure(e.left) ? this.pv(e.left) : yield* this.gv(e.left);
        const r = this.isPure(e.right) ? this.pv(e.right) : yield* this.gv(e.right);
        return this.binaryOp(e, l, r);
      }
      case 'Logical': {
        const l = javaValueToBoolean(this.isPure(e.left) ? this.pv(e.left) : yield* this.gv(e.left));
        if (e.op === '&&' ? !l : l) return javaBool(l);
        return javaBool(javaValueToBoolean(this.isPure(e.right) ? this.pv(e.right) : yield* this.gv(e.right)));
      }
      case 'RefEquals': {
        const l = this.isPure(e.left) ? this.pv(e.left) : yield* this.gv(e.left);
        const r = this.isPure(e.right) ? this.pv(e.right) : yield* this.gv(e.right);
        return javaBool(refEquals(l, r) !== e.negate);
      }
      case 'Concat': {
        // The left operand is printed before the right one is evaluated (JDK 19 on): `queue + queue.poll()` shows the whole queue.
        const l = yield* this.stringOf(this.isPure(e.left) ? this.pv(e.left) : yield* this.gv(e.left));
        const r = yield* this.stringOf(this.isPure(e.right) ? this.pv(e.right) : yield* this.gv(e.right));
        return javaString(l + r);
      }
      case 'Assign': {
        if (e.target.kind === 'StaticField') {
          // putstatic comes after the right-hand side, so C.x = f() runs f() before initializing C.
          if (e.target.through) yield* this.drop(e.target.through);
          const value = this.isPure(e.value) ? this.pv(e.value) : yield* this.gv(e.value);
          yield* this.initClass(e.target.field.owner);
          return this.staticRef(e.target.field).set(value);
        }
        const ref = yield* this.refGen(e.target);
        return ref.set(this.isPure(e.value) ? this.pv(e.value) : yield* this.gv(e.value));
      }
      case 'CompoundAssign': {
        const ref = yield* this.refGen(e.target);
        const current = ref.get();
        const value = this.isPure(e.value) ? this.pv(e.value) : yield* this.gv(e.value);
        if (e.concat) return ref.set(javaString((yield* this.stringOf(current)) + (yield* this.stringOf(value))));
        return ref.set(this.compound(e, current, value));
      }
      case 'Conditional': {
        const c = javaValueToBoolean(this.isPure(e.cond) ? this.pv(e.cond) : yield* this.gv(e.cond));
        const branch = c ? e.then : e.else;
        return this.isPure(branch) ? this.pv(branch) : yield* this.gv(branch);
      }
      case 'Convert': return this.convert(e, this.isPure(e.expr) ? this.pv(e.expr) : yield* this.gv(e.expr));
      case 'InstanceOf': {
        const value = this.isPure(e.expr) ? this.pv(e.expr) : yield* this.gv(e.expr);
        if (!e.pattern) return this.instanceOfExpr(e, value);
        const bindings: [LocalSymbol, JavaValue][] = [];
        const ok = yield* this.matches(e.pattern, value, bindings, this.line(e));
        const frame = this.top();
        if (ok) for (const [local, v] of bindings) this.declare(frame, frame.current, local, v);
        return javaBool(ok);
      }
      case 'SwitchExpr': return yield* this.switch_(e.switch, true);
      case 'Lambda': return this.makeLambda(e, e.receiver ? yield* this.gv(e.receiver.value) : undefined);
      default: return this.pv(e);
    }
  }

  private constant(e: B.BConst): JavaValue {
    let v = this.constCache.get(e);
    if (!v) {
      v = e.value === null ? javaNull() : constValue(e.value, e.type);
      this.constCache.set(e, v);
    }
    return v;
  }

  private readStatic(field: FieldSymbol): JavaValue {
    if (field.owner.isLibrary) {
      const v = this.libraryStatic(field);
      if (!v) throw new InterpreterError(`Unknown field: ${field.owner.name}.${field.name}`, this.top()?.line ?? 0);
      return v;
    }
    return this.classes.get(field.owner)!.statics.get(field.name)!.value;
  }

  private libraryStatic(field: FieldSymbol): JavaValue | undefined {
    if (field.owner.name === 'System') {
      const replaced = this.streams.get(field.name);
      if (replaced) return replaced;
      if (field.name === 'out') return { kind: 'objectRef', heapId: SYSTEM_OUT_ID, className: 'PrintStream' };
      if (field.name === 'err') return { kind: 'objectRef', heapId: SYSTEM_ERR_ID, className: 'PrintStream' };
      if (field.name === 'in') return { kind: 'objectRef', heapId: SYSTEM_IN_ID, className: 'InputStream' };
    }
    const v = getStaticField(field.owner.name, field.name, this.ctx);
    return v ? this.toStatic(v, field.type) : undefined;
  }

  // ── References (what assignment, ++ and compound assignment write) ──

  private refPure(lv: B.BLValue): Reference {
    switch (lv.kind) {
      case 'Local': return slotReference(this.slotOf(lv.local), lv.local.name, this.line(lv));
      case 'StaticField': return this.staticRef(lv.field);
      case 'Field': return this.fieldRef(this.pv(lv.target), lv);
      case 'ArrayElement': return this.elementRef(this.pv(lv.array), this.pv(lv.index), lv);
    }
  }

  private *refGen(lv: B.BLValue): Gen<Reference> {
    switch (lv.kind) {
      case 'Local': return slotReference(this.slotOf(lv.local), lv.local.name, this.line(lv));
      case 'StaticField':
        if (lv.through) yield* this.drop(lv.through);
        yield* this.initClass(lv.field.owner);
        return this.staticRef(lv.field);
      case 'Field': return this.fieldRef(this.isPure(lv.target) ? this.pv(lv.target) : yield* this.gv(lv.target), lv);
      case 'ArrayElement': {
        const array = this.isPure(lv.array) ? this.pv(lv.array) : yield* this.gv(lv.array);
        const index = this.isPure(lv.index) ? this.pv(lv.index) : yield* this.gv(lv.index);
        return this.elementRef(array, index, lv);
      }
    }
  }

  // ── Captured locals and enclosing instances (#16) ──

  /** A local's slot: the frame's, or (in a local or anonymous class's code) the copy its object captured as `val$x`. */
  private slotOf(local: LocalSymbol): VariableSlot {
    return this.top().slots.get(local) ?? this.capturedSlot(local);
  }

  private capturedSlot(local: LocalSymbol): VariableSlot {
    for (let v = this.top()?.thisValue; v?.kind === 'objectRef';) {
      const obj = this.heap.get(v.heapId) as JavaObject | undefined;
      if (!obj) break;
      for (let c: ClassSymbol | undefined = this.byName.get(v.className); c && !c.isLibrary; c = c.superclass?.symbol) {
        const field = c.captures.get(local);
        if (field) return { value: obj.fields.get(field.name) ?? javaNull(), type: runtimeTypeName(field.type) };
      }
      v = this.enclosingOf(v, obj);
    }
    throw new InterpreterError(`The variable '${local.name}' isn't available here`, this.top()?.line ?? 0);
  }

  /** `Outer.this`: from `this`, through each enclosing instance (`this$0`), to an object of class `cls`. */
  private outerThis(cls: ClassSymbol): JavaValue {
    let v = this.top()?.thisValue;
    while (v?.kind === 'objectRef' && !this.isSubclass(v.className, cls.runtimeName)) {
      v = this.enclosingOf(v, this.heap.get(v.heapId) as JavaObject | undefined);
    }
    return v ?? javaNull();
  }

  /** The object an inner class's object was made in: its `this$0`. */
  private enclosingOf(value: JavaObjectRef, obj: JavaObject | undefined): JavaValue | undefined {
    for (let c: ClassSymbol | undefined = this.byName.get(value.className); c && !c.isLibrary; c = c.superclass?.symbol) {
      if (c.outerField) return obj?.fields.get(c.outerField.name);
    }
    return undefined;
  }

  // ── Lambdas and method references (#16) ──

  /**
   * A lambda's (or method reference's) function object: it copies the locals
   * it captured (and `this`, and a bound receiver, evaluated now), and is
   * drawn as its source with what it captured.
   */
  private makeLambda(node: B.BLambda, receiver?: JavaValue): JavaValue {
    if (node.receiver && receiver?.kind === 'null') throw nullPointer('', this.line(node));
    const captured = new Map<LocalSymbol, JavaValue>();
    const fields = new Map<string, JavaValue>();
    for (const local of node.captures) {
      const value = this.slotOf(local).value;
      captured.set(local, value);
      fields.set(local.name, value);
    }
    const thisValue = node.usesThis ? this.top()?.thisValue : undefined;
    if (thisValue) fields.set('this', thisValue);
    if (receiver && (receiver.kind === 'objectRef' || receiver.kind === 'arrayRef') && this.heap.has(receiver.heapId)) fields.set('receiver', receiver);
    const iface = node.type.tag === 'class' ? node.type.symbol.runtimeName : 'Lambda';
    const heapId = this.allocObject(iface, fields);
    const run: LambdaRun = { node, captured, thisValue, receiver };
    (this.heap.get(heapId) as JavaObject).lambda = { text: node.text, run };
    return { kind: 'objectRef', heapId, className: iface };
  }

  /** The lambda a value is, if it is one. */
  private lambdaOf(value: JavaValue | undefined): LambdaRun | undefined {
    if (value?.kind !== 'objectRef') return undefined;
    return (this.heap.get(value.heapId) as JavaObject | undefined)?.lambda?.run as LambdaRun | undefined;
  }

  /**
   * A call of a lambda: a frame named as javac names its method
   * (`lambda$main$0`) showing the captured locals (javac passes them as
   * arguments) and the parameters. Steps: its entry, its body's statements,
   * its return with the value. A method reference's frame is hidden, so
   * only the method it calls shows.
   */
  private lambdaFrame(run: LambdaRun, args: JavaValue[]): Frame {
    const node = run.node;
    this.castArguments(args, node.params.map(p => p.type), this.top()?.line ?? node.range.line);
    const frame = this.newFrame(node.methodRef ? node.text : node.impl!.name, 'method', node.owner, run.thisValue, node.impl?.name ?? 'lambda');
    frame.hidden = node.methodRef;
    for (const [local, value] of run.captured) this.declare(frame, frame.scope, local, value);
    if (node.receiver && run.receiver) frame.slots.set(node.receiver.local, { value: run.receiver, type: runtimeTypeName(node.receiver.local.type) });
    node.params.forEach((p, i) => {
      const value = this.toStatic(args[i] ?? javaNull(), p.type);
      if (node.methodRef) frame.slots.set(p, { value, type: runtimeTypeName(p.type) });
      else this.declare(frame, frame.scope, p, value);
    });
    frame.gen = this.runLambda(frame, node);
    return frame;
  }

  private *runLambda(frame: Frame, node: B.BLambda): Gen<JavaValue | undefined> {
    let value: JavaValue | undefined;
    if (node.body.kind === 'Block') {
      value = yield* this.runBody(frame, node.body, node.range.line);
    } else {
      const body = node.body as B.BExpr;
      if (!frame.hidden) this.stepAt(node.range.line);
      value = this.isPure(body) ? this.pv(body) : yield* this.gv(body);
      if (node.sam.returnType.tag === 'void') value = undefined;
      if (!frame.hidden) {
        frame.returning = { value };
        this.stepAt(node.range.line, true);
        frame.returning = undefined;
      }
    }
    return value === undefined ? undefined : this.toStatic(value, node.samReturn);
  }

  /**
   * The program's code a call `name(args)` on `value` runs, if the program
   * provides it: a lambda's body (for its interface's method), a method of
   * the value's class or a default method of its interfaces, or a method
   * javac generates for a record or an enum. A call of a library method
   * (`libraryMethod`) runs only a method that overrides it (#62).
   */
  private programCode(value: JavaValue, name: string, args: JavaValue[], line: number, libraryMethod?: MethodSymbol): { frame: Frame } | { value: JavaValue } | undefined {
    const run = this.lambdaOf(value);
    if (run) return run.node.sam.name === name && run.node.params.length === args.length ? { frame: this.lambdaFrame(run, args) } : undefined;
    const method = libraryMethod ? this.overrideOf(value, libraryMethod) : this.userMethod(value, name, args.length);
    if (!method) return undefined;
    if (method.synthetic) return { value: this.synthetic(method, value, args, line) };
    // The library calls compareTo(Object), which casts for the program's compareTo(Student).
    this.castArguments(args, method.params.map(p => p.type), line);
    return { frame: this.methodFrame(method, value, args, line) };
  }

  /** What javac's bridge method, and a lambda's object, do with what they are given before the program's code has it (#156): cast each argument to the parameter's type. */
  private castArguments(args: JavaValue[], types: JType[], line: number): void {
    types.forEach((type, i) => {
      const arg = args[i], t = erasure(type);
      if (!arg || arg.kind === 'null' || t.tag !== 'class' || t.symbol.name === 'Object' || this.instanceOf(arg, t)) return;
      throw new JavaRuntimeError('ClassCastException', classCastMessage(this.runtimeClassName(arg), this.isProgramValue(arg), this.typeText(t), !t.symbol.isLibrary), line);
    });
  }

  /** Which functional interface method a program's function value has: a lambda's, or the first SAM-like method its class provides. */
  private functionShape(value: JavaValue): { name: string; arity: number } | undefined {
    const run = this.lambdaOf(value);
    if (run) return { name: run.node.sam.name, arity: run.node.params.length };
    for (const [name, arities] of FUNCTION_METHODS) {
      for (const arity of arities) if (this.userMethod(value, name, arity)) return { name, arity };
    }
    return undefined;
  }

  /** Run a frame to completion now, on the same frames (a library callback; `quiet` takes no steps). */
  private runNow(frame: Frame, quiet: boolean): JavaValue {
    if (quiet) this.suppress++;
    try {
      return this.drive(callFrame(frame)) ?? javaNull();
    } finally {
      if (quiet) this.suppress--;
    }
  }

  // ── Methods javac generates (#16) ──

  /** An enum's values()/valueOf(), a record's accessors, equals, hashCode and toString: run directly, taking no steps (no code of the program's runs). */
  private synthetic(m: MethodSymbol, receiver: JavaValue | undefined, args: JavaValue[], line: number): JavaValue {
    const fieldsOf = () => (this.heap.get((receiver as JavaObjectRef).heapId) as JavaObject).fields;
    const component = (f: FieldSymbol, of = receiver!) => (this.heap.get((of as JavaObjectRef).heapId) as JavaObject).fields.get(this.fieldKey(of, f)) ?? javaNull();
    switch (m.synthetic) {
      case 'values': return { kind: 'arrayRef', heapId: this.allocArray(m.owner.runtimeName, this.enumConstants(m.owner)) };
      case 'valueOf': {
        if (args[0]?.kind !== 'string') throw nullPointer('Name is null', line);
        const name = args[0].value;
        const found = this.enumConstants(m.owner).find(c => c.kind === 'objectRef' && (this.heap.get(c.heapId) as JavaObject).enumConstant?.name === name);
        if (!found) throw new JavaRuntimeError('IllegalArgumentException', `No enum constant ${m.owner.binaryName.replace(/\$/g, '.')}.${name}`, line);
        return found;
      }
      case 'accessor': return fieldsOf().get(this.fieldKey(receiver!, m.components![0])) ?? javaNull();
      case 'recordToString': return javaString(`${m.owner.name}[${m.components!.map(f => `${f.name}=${this.stringify(component(f))}`).join(', ')}]`);
      case 'recordEquals': {
        const other = args[0];
        if (other?.kind !== 'objectRef' || other.className !== (receiver as JavaObjectRef).className) return javaBool(false);
        return javaBool(m.components!.every(f => {
          const a = component(f), b = component(f, other);
          if (a.kind === 'primitive' && b.kind === 'primitive') {
            // Float.compare/Double.compare for floating point (NaN equals NaN, 0.0 doesn't equal -0.0), == otherwise.
            if (typeof a.value === 'number' && typeof b.value === 'number' && (a.javaType === 'double' || a.javaType === 'float')) return Object.is(a.value, b.value);
            return a.value === b.value;
          }
          if (a.kind === 'null' || b.kind === 'null') return a.kind === b.kind;
          return this.stdlib(line, () => valuesEqual(a, b, this.ctx), false);
        }));
      }
      case 'recordHashCode': {
        let h = 0;
        for (const f of m.components!) h = (Math.imul(31, h) + this.stdlib(line, () => hashCodeOf(component(f), this.ctx), false)) | 0;
        return javaInt(h);
      }
    }
    throw new InterpreterError(`${m.name}() can't run`, line);
  }

  private staticRef(field: FieldSymbol): Reference {
    const slot = this.classes.get(field.owner)!.statics.get(field.name)!;
    return slotReference(slot, field.name, this.top()?.line ?? 0);
  }

  /**
   * A field's value. A constant variable's is its initializer's, which javac
   * inlines wherever the field is read (JLS §13.1), so a constructor of a
   * superclass calling an overridden method sees `final int fixed = 7` as 7
   * before the field is set (#76); the object still must not be null.
   */
  private readField(target: JavaValue, e: B.BField): JavaValue {
    const ref = this.fieldRef(target, e);
    const c = e.field.constant;
    if (c === undefined || !e.field.isFinal || e.field.isStatic || target.kind === 'null') return ref.get();
    return constValue(c, e.field.type);
  }

  private fieldRef(target: JavaValue, e: B.BField): Reference {
    return this.counted(fieldReference(this.heap, target, this.fieldKey(target, e.field), runtimeTypeName(e.field.type), () => this.because(e.target), this.line(e)), target);
  }

  /**
   * A field's or an array element's reference, whose writes the heap drawing
   * learns of (#98): a reference stored or replaced changes the version (which
   * objects a step shows may change), anything else marks its object written.
   */
  private counted(ref: Reference, holder: JavaValue): Reference {
    const set = ref.set;
    const isRef = (v: JavaValue | undefined) => v?.kind === 'objectRef' || v?.kind === 'arrayRef';
    ref.set = value => {
      let old: JavaValue | undefined;
      try {
        old = ref.get();
      } catch {
        // set() throws the right exception (a null holder, an index out of bounds).
      }
      const stored = set(value);
      const entry = holder.kind === 'arrayRef' ? this.heap.get(holder.heapId) : undefined;
      const backsList = entry !== undefined && isJavaArray(entry) && entry.backsList === true;
      if (isRef(old) || isRef(stored) || backsList || (holder.kind !== 'objectRef' && holder.kind !== 'arrayRef')) this.heapVersion++;
      else this.written.add(holder.heapId);
      return stored;
    };
    return ref;
  }

  /** Where an object keeps a field: under its name, unless a subclass of the field's class declares the same name. */
  private fieldKey(target: JavaValue, field: FieldSymbol): string {
    if (!this.hidesFields || target.kind !== 'objectRef') return field.name;
    const cls = this.byName.get(target.className);
    return (cls && this.layout(cls).get(field)) ?? field.name;
  }

  /**
   * The instance fields of a class's objects (JLS §8.3), its superclasses'
   * first, each with its key: its name, or `Owner.name` for one hidden by a
   * field of the same name in a subclass, so both are kept (and drawn).
   */
  private layout(cls: ClassSymbol): Map<FieldSymbol, string> {
    let keys = this.layouts.get(cls);
    if (keys) return keys;
    const chain: ClassSymbol[] = [];
    for (let c: ClassSymbol | undefined = cls; c && !c.isLibrary; c = c.superclass?.symbol) chain.push(c);
    const taken = new Set<string>();
    const named = new Map<FieldSymbol, string>();
    for (const c of chain) {
      for (const f of c.fields.values()) {
        if (f.isStatic) continue;
        named.set(f, taken.has(f.name) ? `${c.runtimeName}.${f.name}` : f.name);
        taken.add(f.name);
      }
    }
    keys = new Map();
    for (const c of chain.reverse()) for (const f of c.fields.values()) if (!f.isStatic) keys.set(f, named.get(f)!);
    this.layouts.set(cls, keys);
    return keys;
  }

  private elementRef(array: JavaValue, index: JavaValue, e: B.BArrayElement): Reference {
    const component = e.array.type.tag === 'array' ? runtimeTypeName(e.array.type.component) : undefined;
    const ref = this.counted(arrayElementReference(this.heap, array, javaValueToNumber(index), () => this.because(e.array), this.line(e), component), array);
    // Arrays are covariant: a String[] seen as an Object[] still holds only strings (#67).
    const set = ref.set;
    ref.set = value => {
      // After the null and bounds checks, which set() makes with its own messages, as the JVM orders them.
      const arr = array.kind === 'arrayRef' ? this.heap.get(array.heapId) : undefined;
      const i = javaValueToNumber(index);
      if (arr && isJavaArray(arr) && Number.isInteger(i) && i >= 0 && i < arr.elements.length) {
        const refused = this.unstorable(value, arr.elementType);
        if (refused !== undefined) throw new JavaRuntimeError('ArrayStoreException', refused, this.line(e));
      }
      return set(value);
    };
    return ref;
  }

  /**
   * The class Java's ArrayStoreException names when an array of this
   * element type can't hold the value (#67), else undefined. Checked where
   * JavaTutor knows both types for certain: an element type of the
   * program's classes, String, a box or an array, or a value that is a
   * string, a box or an array; anything else is let through.
   */
  private unstorable(value: JavaValue, elementType: string): string | undefined {
    if (value.kind === 'null' || elementType === 'Object' || elementType in BOXES) return undefined;
    if (value.kind === 'objectRef' && (this.lambdaOf(value) || isBuiltinObject(this.heap.get(value.heapId)))) return undefined;
    const certain = this.byName.has(elementType) || elementType === 'String' || Object.values(BOXES).includes(elementType)
      || elementType.endsWith('[]') || value.kind !== 'objectRef';
    if (!certain) return undefined;
    switch (value.kind) {
      case 'string': return isStringType(elementType) ? undefined : 'java.lang.String';
      case 'primitive': return isBoxedInstanceOf(value.javaType, elementType) ? undefined : `java.lang.${BOXES[value.javaType]}`;
      case 'arrayRef': {
        const arr = this.heap.get(value.heapId);
        if (!arr || !isJavaArray(arr)) return undefined;
        const fits = elementType.endsWith('[]') ? this.arrayElementAssignable(arr.elementType, elementType.slice(0, -2)) : ['Cloneable', 'Serializable'].includes(elementType);
        return fits ? undefined : arrayClassName(arr.elementType, name => this.javaClassName(name));
      }
      case 'objectRef': return this.isSubclass(value.className, elementType) ? undefined : this.javaClassName(value.className);
    }
  }

  private arrayLength(array: JavaValue, e: B.BArrayLength): JavaValue {
    if (array.kind === 'null') throw nullPointer(`Cannot read the array length${this.because(e.array)}`, this.line(e));
    const arr = array.kind === 'arrayRef' ? this.heap.get(array.heapId) : undefined;
    return javaInt(arr && isJavaArray(arr) ? arr.elements.length : 0);
  }

  // ── Operators ──

  private unaryOp(e: B.BUnary, v: JavaValue): JavaValue {
    if (e.op === '!') return javaBool(!javaValueToBoolean(v));
    return this.numeric(() => unaryOperation(e.op, this.primitive(v, e)));
  }

  private binaryOp(e: B.BBinary, l: JavaValue, r: JavaValue): JavaValue {
    if (e.type.tag === 'dynamic') {
      // Operands of a type the binder didn't know: a string makes it a concatenation, null an NPE.
      if (e.op === '+' && (l.kind === 'string' || r.kind === 'string')) return this.concat(l, r);
      if ((e.op === '==' || e.op === '!=') && (l.kind !== 'primitive' || r.kind !== 'primitive')) return javaBool(refEquals(l, r) !== (e.op === '!='));
    }
    return this.numeric(() => binaryOperation(e.op, this.primitive(l, e), this.primitive(r, e)));
  }

  /** A primitive operand: unboxed; null is the NullPointerException unboxing would throw. */
  private primitive(v: JavaValue, e: B.BExpr): JavaPrimitive {
    if (v.kind === 'primitive') return v;
    if (v.kind === 'null') {
      // `count++` and `count += 1` on a null box.
      if (e.kind === 'IncDec' || e.kind === 'CompoundAssign') this.unbox(v, e.target);
      throw new InterpreterError('NullPointerException', this.line(e));
    }
    throw new InterpreterError(`A ${v.kind === 'string' ? 'String' : 'reference'} isn't a number`, this.line(e));
  }

  /** Run numeric code, giving an error it raises (line 0) the current line. */
  private numeric<T>(f: () => T): T {
    try {
      return f();
    } catch (err) {
      if (err instanceof JavaRuntimeError && err.line === 0) throw new JavaRuntimeError(err.className, err.detail, this.top()?.line ?? 0);
      if (err instanceof InterpreterError && err.line === 0) throw new InterpreterError(err.reason, this.top()?.line ?? 0);
      throw err;
    }
  }

  private concat(l: JavaValue, r: JavaValue): JavaValue {
    return javaString(this.stringify(l) + this.stringify(r));
  }

  /** `x op= v`: the operation on x's value, converted back to x's type (JLS §15.26.2). */
  private compound(e: B.BCompoundAssign, current: JavaValue, value: JavaValue): JavaValue {
    if (e.concat) return this.concat(current, value);
    const target = e.target.type;
    const prim = this.primitive(current, e);
    const result = this.numeric(() => binaryOperation(e.op, prim, this.primitive(value, e)));
    const p = target.tag === 'primitive' ? target.name : unboxedType(target)?.name ?? prim.javaType;
    const narrowed = castPrimitive(result, p as JavaPrimitiveType);
    return target.tag === 'primitive' ? narrowed : this.box(narrowed);
  }

  private incDec(e: B.BIncDec, ref: Reference): JavaValue {
    const old = ref.get();
    const prim = this.primitive(old, e);
    const next = stepped(prim.boxed ? { kind: 'primitive', javaType: prim.javaType, value: prim.value } : prim, e.op === '++' ? 1 : -1);
    const stored = ref.set(e.type.tag === 'primitive' ? next : this.box(next));
    return e.prefix ? stored : old;
  }

  /** A conversion node: primitive widening/narrowing, boxing, unboxing, or a checked cast. */
  private convert(e: B.BConvert, v: JavaValue): JavaValue {
    switch (e.conversion) {
      case 'widen': case 'narrow':
        if (v.kind === 'primitive' && e.type.tag === 'primitive') return castPrimitive(v, e.type.name as JavaPrimitiveType);
        return v;
      case 'box': return this.box(v);
      case 'unbox': return this.unbox(v, e.expr);
      case 'checkcast': return this.checkcast(v, e);
    }
  }

  private box(v: JavaValue): JavaValue {
    if (v.kind !== 'primitive' || v.boxed) return v;
    const cacheable = (v.javaType === 'int' || v.javaType === 'short' || v.javaType === 'byte' || v.javaType === 'long')
      ? Number(v.value) >= -128 && Number(v.value) <= 127
      : v.javaType === 'char' ? Number(v.value) <= 127 : v.javaType === 'boolean';
    if (!cacheable) return { ...v, boxed: true };
    const key = `${v.javaType}:${String(v.value)}`;
    let cached = this.boxCache.get(key);
    if (!cached) this.boxCache.set(key, (cached = { ...v, boxed: true }));
    return cached;
  }

  private unbox(v: JavaValue, source: B.BExpr): JavaValue {
    if (v.kind === 'null') {
      const box = source.type.tag === 'class' ? source.type.symbol.name : 'Integer';
      const p = unboxedType(source.type)?.name ?? 'int';
      throw nullPointer(`Cannot invoke "java.lang.${box}.${p}Value()"${this.because(source)}`, this.line(source));
    }
    if (v.kind === 'primitive' && v.boxed) return { kind: 'primitive', javaType: v.javaType, value: v.value };
    return v;
  }

  /** A cast to a reference type (or from a value whose type wasn't known), checked as Java checks it. */
  private checkcast(v: JavaValue, e: B.BConvert): JavaValue {
    // (A type variable's, T extends Shape, by its bound, as it is erased to.)
    const t = e.type.tag === 'typevar' ? erasure(e.type) : e.type;
    if (t.tag === 'primitive') {
      // From a dynamic value: a number of whatever type, converted.
      if (v.kind === 'null') throw nullPointer(`Cannot cast null to ${t.name}`, this.line(e));
      if (v.kind === 'primitive') return assignmentConversion(this.unbox(v, e.expr), t.name);
      throw new JavaRuntimeError('ClassCastException', classCastMessage(this.runtimeClassName(v), this.isProgramValue(v), `java.lang.${BOXES[t.name as JavaPrimitiveType]}`), this.line(e));
    }
    if (v.kind === 'null') return v;
    if (t.tag === 'class' && v.kind === 'primitive' && !v.boxed) v = this.box(v);
    if ((t.tag === 'dynamic' && !t.gap) || t.tag === 'error') return v;
    if (!this.instanceOf(v, t)) {
      // HotSpot names each class's module and loader (#75): java.base's for the library's, 'app' for the program's.
      const target = erasure(t);
      const targetIsProgram = target.tag === 'class' ? !target.symbol.isLibrary : target.tag === 'array' && this.isProgramClassName(runtimeTypeName(target));
      throw new JavaRuntimeError('ClassCastException', classCastMessage(this.runtimeClassName(v), this.isProgramValue(v), t.tag === 'dynamic' ? qualifiedLibraryName(t.gap!) : this.typeText(t), targetIsProgram), this.line(e));
    }
    return v;
  }

  /** Is a value an object or array of the program's classes (in the unnamed module of loader 'app', not java.base)? */
  private isProgramValue(v: JavaValue): boolean {
    if (v.kind === 'objectRef') return !isBuiltinObject(this.heap.get(v.heapId)) && this.byName.has(v.className);
    if (v.kind === 'arrayRef') {
      const arr = this.heap.get(v.heapId);
      return arr !== undefined && isJavaArray(arr) && this.isProgramClassName(arr.elementType);
    }
    return false;
  }

  /** Does a type name (an array's element type, however deep) name one of the program's classes? */
  private isProgramClassName(name: string): boolean {
    const element = name.replace(/(\[\])+$/, '');
    const sym = this.byName.get(element);
    return sym !== undefined && !sym.isLibrary;
  }

  private typeText(t: JType): string {
    const e = erasure(t);
    if (e.tag === 'class') return e.symbol.isLibrary ? qualifiedLibraryName(e.symbol.name) : e.symbol.binaryName;
    if (e.tag === 'array') return arrayClassName(runtimeTypeName(e.component), name => this.javaClassName(name));
    return runtimeTypeName(e);
  }

  private libraryRuntimeClass(value: JavaObjectRef): string | undefined {
    const obj = this.heap.get(value.heapId);
    return isBuiltinObject(obj) ? runtimeClass(value.className, obj as JavaObject, this.heap)?.name : undefined;
  }

  private runtimeClassName(value: JavaValue): string {
    switch (value.kind) {
      case 'string': return 'java.lang.String';
      case 'primitive': return `java.lang.${BOXES[value.javaType]}`;
      case 'arrayRef': {
        const arr = this.heap.get(value.heapId);
        return arr && isJavaArray(arr) ? arrayClassName(arr.elementType, n => this.javaClassName(n)) : '[Ljava.lang.Object;';
      }
      case 'objectRef': {
        // A library object's class is the library's, though the program may have one of that name.
        const library = this.libraryRuntimeClass(value);
        if (library) return library;
        return isBuiltinObject(this.heap.get(value.heapId)) ? libraryBinaryName(value.className) : this.javaClassName(value.className);
      }
      case 'null': return 'null';
    }
  }

  private instanceOfExpr(e: B.BInstanceOf, v: JavaValue): JavaValue {
    const ok = this.instanceOf(v, e.target);
    if (ok && e.binding) {
      const frame = this.top();
      this.declare(frame, frame.current, e.binding, v);
    }
    return javaBool(ok);
  }

  /** `value instanceof type`: the program's classes and interfaces, library types, boxes, arrays, lambdas by their interface. */
  private instanceOf(value: JavaValue, type: JType): boolean {
    if (value.kind === 'null') return false;
    const t = erasure(type);
    // A class JavaTutor lacks: what its own objects are is known for some (AbstractList); no guess for the rest (#118).
    if (t.tag === 'dynamic' && t.gap && !isKnownLibraryType(t.gap)) throw new UnsupportedFeatureError(`The ${t.gap} class`, this.top().line, true);
    if ((t.tag === 'dynamic' && !t.gap) || t.tag === 'error') return true;
    const run = this.lambdaOf(value);
    if (run) return t.tag === 'class' && (t.symbol.name === 'Object' || (run.node.type.tag === 'class' && symbolExtends(run.node.type.symbol, t.symbol)));
    if (t.tag === 'array') {
      if (value.kind !== 'arrayRef') return false;
      const arr = this.heap.get(value.heapId);
      return !!arr && isJavaArray(arr) && this.arrayElementAssignable(arr.elementType, runtimeTypeName(t.component));
    }
    if (t.tag !== 'class' && t.tag !== 'dynamic') return false;
    const name = t.tag === 'class' ? t.symbol.name : t.gap!;
    const own = value.kind === 'objectRef' && !isBuiltinObject(this.heap.get(value.heapId)) ? this.byName.get(value.className) : undefined;
    if (own && t.tag === 'class') return this.extendsClass(own, t.symbol);
    // Only the program's own objects are of the program's classes.
    if (t.tag === 'class' && !t.symbol.isLibrary) return false;
    switch (value.kind) {
      case 'string': return isStringType(name);
      case 'primitive': return isBoxedInstanceOf(value.javaType, name);
      case 'arrayRef': return ['Object', 'Cloneable', 'Serializable'].includes(name);
      case 'objectRef': {
        const obj = this.heap.get(value.heapId);
        return isBuiltinObject(obj) ? isLibraryInstance(value.className, obj as JavaObject, name, this.heap) : this.isSubclass(value.className, name);
      }
    }
  }

  private arrayElementAssignable(elementType: string, target: string): boolean {
    const prims = ['int', 'long', 'short', 'byte', 'char', 'float', 'double', 'boolean'];
    if (prims.includes(elementType) || prims.includes(target)) return elementType === target;
    const ea = elementType.endsWith('[]'), ta = target.endsWith('[]');
    if (ea && ta) return this.arrayElementAssignable(elementType.slice(0, -2), target.slice(0, -2));
    if (ea) return ['Object', 'Cloneable', 'Serializable'].includes(target);
    return !ta && this.isSubclass(elementType, target);
  }

  // ── Arrays ──

  private newArray(e: B.BNewArray, dims: JavaValue[]): JavaValue {
    const lengths = dims.map(d => Math.trunc(javaValueToNumber(d)));
    const negative = lengths.find(n => n < 0);
    if (negative !== undefined) throw new JavaRuntimeError('NegativeArraySizeException', String(negative), this.line(e));
    return this.allocArrayOfLengths(e.type, lengths);
  }

  private allocArrayOfLengths(type: JType, lengths: number[]): JavaValue {
    const component = type.tag === 'array' ? type.component : type;
    const [length, ...inner] = lengths;
    const elementType = runtimeTypeName(component);
    const elements = defaultElements(elementType, length);
    if (inner.length > 0) for (let i = 0; i < length; i++) elements[i] = this.allocArrayOfLengths(component, inner);
    return { kind: 'arrayRef', heapId: this.allocArray(elementType, elements) };
  }

  private arrayLiteral(component: JType, values: JavaValue[]): JavaValue {
    return { kind: 'arrayRef', heapId: this.allocArray(runtimeTypeName(component), values) };
  }

  // ── Calls ──

  /** The program's method a call runs: for a virtual call, the receiver's class's override, if any. */
  private target(method: MethodSymbol, dispatch: B.BCall['dispatch'], receiver: JavaValue | undefined): MethodSymbol {
    if (dispatch !== 'virtual' || receiver?.kind !== 'objectRef') return method;
    const cls = this.byName.get(receiver.className);
    if (!cls || cls === method.owner) return method;
    return this.findOverride(cls, method) ?? method;
  }

  /**
   * The method of `cls` (or the nearest superclass) that overrides `method`
   * (JLS §8.4.8): same name, and the same parameter types once `method`'s
   * are seen from `cls`, its supertypes' type arguments substituted, and
   * erased. So `cmp(Point a)` overrides `Cmp<T>.cmp(T a)` in a class that
   * implements `Cmp<Point>`.
   */
  private findOverride(cls: ClassSymbol, method: MethodSymbol): MethodSymbol | undefined {
    let byClass = this.overrides.get(method);
    if (!byClass) this.overrides.set(method, (byClass = new Map()));
    if (byClass.has(cls)) return byClass.get(cls);
    let found: MethodSymbol | undefined;
    const implementation = (c: ClassSymbol) => {
      const view = asSuper(classType(c, c.typeParams), method.owner);
      const map = view ? typeArgMap(view) : new Map<number, JType>();
      const wanted = method.params.map(p => runtimeTypeName(erasure(substitute(p.type, map))));
      return (c.methods.get(method.name) ?? []).find(m => !m.isStatic && m.arity === method.arity && (this.methods.get(m)?.body || m.synthetic)
        && m.params.every((p, i) => runtimeTypeName(erasure(p.type)) === wanted[i]));
    };
    for (let c: ClassSymbol | undefined = cls; c && !c.isLibrary && !found; c = c.superclass?.symbol) found = implementation(c);
    // No class implements it: the most specific default method of the interfaces the class implements.
    found ??= this.inheritedDefault(cls, iface => {
      const view = asSuper(classType(iface, iface.typeParams), method.owner);
      const map = view ? typeArgMap(view) : new Map<number, JType>();
      const wanted = method.params.map(p => runtimeTypeName(erasure(substitute(p.type, map))));
      return (iface.methods.get(method.name) ?? []).find(m => !m.isStatic && m.arity === method.arity
        && m.params.every((p, i) => runtimeTypeName(erasure(p.type)) === wanted[i]));
    });
    byClass.set(cls, found);
    return found;
  }

  /**
   * The default method a class inherits (JLS §8.4.8, §9.4.1.3), of the
   * methods its interfaces declare (`declared`: an interface's method, default
   * or abstract): one no other interface's method overrides, that is, from
   * the most specific interface, so `class C implements A, B` with
   * `B extends A` runs B's (#76), whatever order it names them in. None when
   * the most specific is abstract (javac makes the class implement it).
   */
  private inheritedDefault(cls: ClassSymbol, declared: (iface: ClassSymbol) => MethodSymbol | undefined): MethodSymbol | undefined {
    const interfaces: ClassSymbol[] = [];
    for (let c: ClassSymbol | undefined = cls; c && !c.isLibrary; c = c.superclass?.symbol) interfaces.push(...c.interfaces.map(i => i.symbol));
    for (let i = 0; i < interfaces.length; i++) {
      for (const s of interfaces[i].interfaces) if (!interfaces.includes(s.symbol)) interfaces.push(s.symbol);
    }
    const candidates = interfaces.filter(i => !i.isLibrary).map(declared).filter((m): m is MethodSymbol => m !== undefined);
    const specific = candidates.filter(m => !candidates.some(o => o.owner !== m.owner && extendsInterface(o.owner, m.owner)));
    return specific.find(m => this.methods.get(m)?.body !== undefined || m.synthetic !== undefined);
  }

  private *callUser(method: MethodSymbol, dispatch: B.BCall['dispatch'], receiver: JavaValue | undefined, args: JavaValue[], e: B.BExpr): Gen<JavaValue> {
    if (!method.isStatic) {
      if (!receiver || receiver.kind === 'null') {
        const target = e.kind === 'Call' ? e.target : undefined;
        throw nullPointer(`Cannot invoke "${this.methodText(method, target)}"${this.because(target)}`, this.line(e));
      }
    }
    // A lambda implementing the program's own functional interface runs its body (#16).
    const run = this.lambdaOf(receiver);
    if (run && run.node.sam === method) return (yield this.lambdaFrame(run, args)) ?? javaNull();
    const actual = this.target(method, dispatch, receiver);
    if (actual.synthetic) return this.synthetic(actual, receiver, args, this.line(e));
    if (actual !== method && actual.params.some((p, i) => !sameType(erasure(p.type), erasure(method.params[i].type)))) this.castArguments(args, actual.params.map(p => p.type), this.line(e));
    // The canonical constructor's work for a compact one, or an accessor overridden by the record: as declared.
    const frame = this.methodFrame(actual, receiver, args, this.line(e));
    const value = yield frame;
    return value ?? javaNull();
  }

  /** A frame for one of the program's methods, its parameters bound. */
  private methodFrame(method: MethodSymbol, receiver: JavaValue | undefined, args: JavaValue[], line: number): Frame {
    const bm = this.methods.get(method);
    if (!bm?.body) throw new InterpreterError(`${method.name}() is abstract, so it has no code to run`, line);
    // A method the receiver's class inherited is shown with its class: Animal.describe.
    const inherited = !method.isStatic && receiver?.kind === 'objectRef' && receiver.className !== method.owner.runtimeName;
    const frame = this.newFrame(inherited ? `${method.owner.runtimeName}.${method.name}` : method.name, 'method', method.owner,
      method.isStatic ? undefined : receiver, method.name);
    bm.params.forEach((p, i) => this.declare(frame, frame.scope, p, args[i] ?? javaNull()));
    frame.gen = this.runBody(frame, bm.body, bm.symbol.decl?.nameRange.line);
    if (method.modifiers.has('synchronized')) frame.gen = this.synchronized_(method.isStatic || !receiver ? this.classObjectOf(method.owner) : receiver, frame.gen);
    return frame;
  }

  /** A synchronized method's body: it has the object's monitor (a static one's, its Class object's) while it runs. */
  private *synchronized_(lock: JavaValue, body: Gen<JavaValue | undefined>): Gen<JavaValue | undefined> {
    yield* this.threads.enter(lock);
    try {
      return yield* body;
    } finally {
      this.threads.exit(lock);
    }
  }

  /**
   * The program's instance method of this name and arity for a user object:
   * its class chain's (a record's generated ones included), then a default
   * method of an interface it implements (for library code calling back:
   * toString, compareTo, …, and for calls by name).
   */
  private userMethod(value: JavaValue, name: string, arity: number): MethodSymbol | undefined {
    if (value.kind !== 'objectRef' || isBuiltinObject(this.heap.get(value.heapId))) return undefined;
    const runs = (x: MethodSymbol) => !x.isStatic && x.arity === arity && (this.methods.get(x)?.body !== undefined || x.synthetic !== undefined);
    const cls = this.byName.get(value.className);
    for (let c: ClassSymbol | undefined = cls; c && !c.isLibrary; c = c.superclass?.symbol) {
      const m = (c.methods.get(name) ?? []).find(runs);
      if (m) return m;
    }
    return cls && this.inheritedDefault(cls, iface => (iface.methods.get(name) ?? []).find(x => !x.isStatic && x.arity === arity));
  }

  /**
   * The program's method that overrides a library method for a program's
   * object (#62): none if its class isn't a subtype of the method's class
   * (a compareTo of a class that isn't Comparable), or declares only an
   * overload (`equals(Point p)` beside Object's `equals(Object)`).
   */
  private overrideOf(value: JavaValue, method: MethodSymbol): MethodSymbol | undefined {
    if (value.kind !== 'objectRef' || isBuiltinObject(this.heap.get(value.heapId))) return undefined;
    const cls = this.byName.get(value.className);
    if (!cls || !this.extendsClass(cls, method.owner)) return undefined;
    return this.findOverride(cls, method);
  }

  /** libraryOverride's answers, by `Class.method/arity`. */
  private readonly libraryOverrides = new Map<string, MethodSymbol | null>();

  /** The library method a library callback by this name calls (CALLBACKS), if it is one. */
  private callbackMethod(name: string, arity: number): MethodSymbol | undefined {
    const owner = CALLBACKS[name];
    return owner ? library().byName(owner)?.methods.get(name)?.find(m => !m.isStatic && m.arity === arity) : undefined;
  }

  /**
   * ctx.invokeUserMethod: the program's code for a call the library makes
   * (compareTo in a sort, a lambda for forEach, toString for println). It
   * takes steps, as pythontutor.com shows such calls. Undefined if the
   * program has none; an enum constant compares by ordinal.
   */
  private invokeUser(ref: JavaValue, name: string, args: JavaValue[]): JavaValue | undefined {
    const code = this.programCode(ref, name, args, this.top()?.line ?? 0, this.callbackMethod(name, args.length));
    if (code) {
      const result = 'frame' in code ? this.runNow(code.frame, false) : code.value;
      // Back in the library, which may go on to change its objects before the next step (heapVersion, #98).
      this.heapVersion++;
      return result;
    }
    const constant = ref.kind === 'objectRef' ? (this.heap.get(ref.heapId) as JavaObject | undefined)?.enumConstant : undefined;
    if (constant && name === 'compareTo' && args.length === 1) return this.enumOrder(constant, args[0], this.top()?.line ?? 0);
    return undefined;
  }

  /** Enum.compareTo(): by ordinal, for constants of one enum only. */
  private enumOrder(constant: NonNullable<JavaObject['enumConstant']>, other: JavaValue, line: number): JavaValue {
    if (other.kind === 'null') throw nullPointer('', line);
    const o = other.kind === 'objectRef' ? (this.heap.get(other.heapId) as JavaObject | undefined)?.enumConstant : undefined;
    if (!o) throw new JavaRuntimeError('ClassCastException', classCastMessage(this.runtimeClassName(other), this.isProgramValue(other), 'java.lang.Enum'), line);
    if (o.enumName !== constant.enumName) throw new JavaRuntimeError('ClassCastException', '', line);
    return javaInt(constant.ordinal - o.ordinal);
  }

  /** A call of a library method from the generator: one the program provides (a class's compareTo, toString, …, or a lambda) runs as a frame. */
  private *callLibrary(e: B.BCall, target: JavaValue | undefined, args: JavaValue[]): Gen<JavaValue> {
    if (target && !e.method.isStatic && e.dispatch !== 'special') {
      const code = this.programCode(target, e.method.name, args, this.line(e), e.method);
      if (code) return 'frame' in code ? ((yield code.frame) ?? javaNull()) : code.value;
    }
    // Threads, and what they wait for each other with (#118).
    const { owner, name } = e.method;
    if (target?.kind === 'null' && waits(e.method)) throw nullPointer(`Cannot invoke "${this.methodText(e.method, e.target)}"${this.because(e.target)}`, this.line(e));
    if (e.method.isStatic ? owner.name === 'Thread' : isConcurrent(target, this.ctx)) {
      const result = yield* this.threads.call(name, target, args);
      if (result) return this.toStatic(result, e.type);
    }
    if (target && owner.name === 'Object' && MONITOR_METHODS.has(name)) return yield* this.threads.monitorMethod(target, name, args);
    if (target && owner.name === 'TimeUnit' && name === 'sleep') {
      yield* this.threads.sleep(milliseconds(args[0], target, this.ctx));
      return javaNull();
    }
    return this.callLibraryNow(e, target, args);
  }

  /** The other threads' turn, if this one has had a long one. */
  private *othersTurn(): Gen<void> {
    if (this.threads.overdue(this.work)) yield* this.threads.pause();
  }

  /** A method by name, as frames where it is the program's: what a thread or a pool runs. */
  private *callAny(target: JavaValue, name: string, args: JavaValue[]): Gen<JavaValue> {
    const line = this.top()?.line ?? 0;
    const code = this.programCode(target, name, args, line);
    if (code) return 'frame' in code ? ((yield code.frame) ?? javaNull()) : code.value;
    if (isConcurrent(target, this.ctx)) {
      const result = yield* this.threads.call(name, target, args);
      if (result) return result;
    }
    return this.instanceCall(target, name, args, line);
  }

  /** An exception that ends a thread but not the program: printed as the JVM prints it. */
  private uncaughtIn(thread: JavaThread, e: unknown): void {
    this.suppress++;
    try {
      const trace = (typeof e === 'object' && e !== null ? this.failureSites.get(e)?.trace : undefined) ?? [];
      const text = e instanceof JavaThrow && e.value.kind === 'objectRef'
        ? `${this.stackTraceText(e.value, trace)}`
        : `${this.describeException(e)}\n${trace.map(t => `\tat ${t}\n`).join('')}`;
      this.appendStderr(`Exception in thread "${thread.info.name}" ${text}`);
    } finally {
      this.suppress--;
    }
  }

  /** A call of a library method (the stdlib runs it); a program class's implementation runs at once. */
  private callLibraryNow(e: B.BCall, target: JavaValue | undefined, args: JavaValue[]): JavaValue {
    const line = this.line(e);
    const m = e.method;
    this.checkNulls(m, target, args, line);
    if (m.isStatic ? this.staticMayChange(m.owner.name, m.name, args) : !target || this.mayChange(target, m.name)) this.heapVersion++;
    if (m.isStatic) return this.toStatic(this.callStatic(m.owner.name, m.name, args, line), e.type);
    if (!target || target.kind === 'null') {
      throw nullPointer(`Cannot invoke "${this.methodText(m, e.target)}"${this.because(e.target)}`, line);
    }
    // super.toString() and the like run Object's (or Throwable's) own method, whatever the class overrides.
    if (e.dispatch === 'special' && target.kind === 'objectRef') return this.toStatic(this.objectMethod(target, m.name, args, line), e.type);
    const code = this.programCode(target, m.name, args, line, m);
    if (code) return 'frame' in code ? this.runNow(code.frame, false) : code.value;
    return this.toStatic(this.instanceCall(target, m.name, args, line), e.type);
  }

  /** The NullPointerException a library method or constructor throws for a null argument it can't take (nullArguments.ts). */
  private checkNulls(m: MethodSymbol, target: JavaValue | undefined, args: JavaValue[], line: number): void {
    if (!args.some(a => a.kind === 'null') || target?.kind === 'null') return;
    const obj = target?.kind === 'objectRef' ? this.heap.get(target.heapId) as JavaObject : undefined;
    // An immutable collection refuses a change before it looks at what it is given.
    if ((obj?.state?.restriction === 'immutable' || obj?.fields.has('__unmodifiable__')) && m.name !== 'toArray' && m.name !== 'containsAll') return;
    const params = m.params.map(p => erasedSimpleName(p.type).replace(/^[A-Z][\w.]*(?:\[\])+$|^\w+(?:\[\]){2,}$/, 'Object[]'));
    const why = nullArgument(obj ? libraryClass(obj) : m.owner.name, m.isConstructor ? 'new' : m.name, params, i => args[i]?.kind === 'null', () => !collectionElements(obj!, this.heap)?.length);
    if (why) this.stdlib(line, () => { throw new StdlibError(why); }, false);
  }

  /** A library class's own implementation of an instance method on a program's object: Object's and Throwable's. */
  private objectMethod(target: JavaObjectRef, name: string, args: JavaValue[], line: number): JavaValue {
    const obj = this.heap.get(target.heapId) as JavaObject;
    if (obj.base !== undefined) {
      // `super.add(x)` in a class that extends a collection (#118): the collection's own method.
      if (name === 'equals') return javaBool(this.stdlib(line, () => libraryEquals(target, args[0], this.ctx), false));
      if (name === 'hashCode') return javaInt(this.stdlib(line, () => libraryHashCode(target, this.ctx), false));
      if (name !== 'toString') return this.instanceCall(target, name, args, line);
    }
    switch (name) {
      case 'toString': return javaString(this.ownString(target));
      case 'equals': return javaBool(args[0]?.kind === 'objectRef' && args[0].heapId === target.heapId);
      case 'hashCode': return javaInt(identityHashCode(target.heapId));
      case 'clone': {
        if (!this.isSubclass(target.className, 'Cloneable')) throw new JavaRuntimeError('CloneNotSupportedException', this.binaryName(target.className), line);
        return { kind: 'objectRef', heapId: this.allocObject(target.className, new Map(obj.fields)), className: target.className };
      }
    }
    return this.instanceCall(target, name, args, line);
  }

  // ── Classes that extend a library class (#118) ──

  /**
   * The program's override of a method of the library class an object's class
   * extends, if any: by the library's signature, so `add(int, String)` isn't
   * taken for one of `add(E)`. Of `remove(int)` and `remove(Object)`, the
   * latter.
   */
  private libraryOverride(value: JavaValue, name: string, arity: number): MethodSymbol | undefined {
    if (value.kind !== 'objectRef' || (this.heap.get(value.heapId) as JavaObject | undefined)?.base === undefined) return undefined;
    const key = `${value.className}.${name}/${arity}`;
    const known = this.libraryOverrides.get(key);
    if (known !== undefined) return known ?? undefined;
    const cls = this.byName.get(value.className)!;
    let found: MethodSymbol | undefined;
    const seen = new Set<ClassSymbol>();
    const visit = (c: ClassSymbol | undefined): void => {
      if (!c || found || seen.has(c)) return;
      seen.add(c);
      if (c.isLibrary) {
        for (const m of c.methods.get(name) ?? []) {
          if (m.isStatic || m.arity !== arity || (name === 'remove' && arity === 1 && m.params[0].type.tag === 'primitive')) continue;
          found ??= this.findOverride(cls, m);
        }
      }
      visit(c.superclass?.symbol);
      c.interfaces.forEach(i => visit(i.symbol));
    };
    visit(cls);
    this.libraryOverrides.set(key, found ?? null);
    return found;
  }

  /** A library method that calls others of the object's own (selfCalls.ts), when the program's class overrides any: run through them. */
  private throughOverrides(target: JavaObjectRef, base: string, name: string, args: JavaValue[], line: number): JavaValue | undefined {
    const run = selfCalling(base, name, args.length);
    if (!run || !this.overridesLibrary(target.className)) return undefined;
    return run((method, ...a) => {
      if (method.endsWith('!')) return this.stdlib(line, () => callInstanceMethod(target, method.slice(0, -1), a, this.ctx)) ?? javaNull();
      const own = this.libraryOverride(target, method, a.length);
      return own ? this.runNow(this.methodFrame(own, target, a, line), false) : this.instanceCall(target, method, a, line);
    }, args, this.ctx);
  }

  /** Does a class that extends a library class declare any method besides its own and Object's (which might be one the library calls)? */
  private overridesLibrary(className: string): boolean {
    for (let c = this.byName.get(className); c && !c.isLibrary; c = c.superclass?.symbol) if (c.methods.size > 0) return true;
    return false;
  }

  /** What the program's own iterator() gives, for printing (AbstractCollection.toString). */
  private iterated(value: JavaObjectRef): JavaValue[] {
    const line = this.top()?.line ?? 0;
    const it = this.callNow(value, 'iterator', [], line);
    const out: JavaValue[] = [];
    while (javaValueToBoolean(this.callNow(it, 'hasNext', [], line))) out.push(this.callNow(it, 'next', [], line));
    return out;
  }

  /** A method by name, run now (for the library's own calls of an object's methods): the program's, or the library's. */
  private callNow(target: JavaValue, name: string, args: JavaValue[], line: number): JavaValue {
    const code = this.programCode(target, name, args, line);
    if (code) return 'frame' in code ? this.runNow(code.frame, false) : code.value;
    return this.instanceCall(target, name, args, line);
  }

  /**
   * The default methods Iterable and Iterator give a class (or a lambda) of
   * the program's (#151), through its own iterator(), hasNext() and next();
   * undefined for any other method.
   */
  private iterationDefault(target: JavaObjectRef, name: string, args: JavaValue[], line: number): JavaValue | undefined {
    const next = (it: JavaValue) => () => (javaValueToBoolean(this.callNow(it, 'hasNext', [], line)) ? this.callNow(it, 'next', [], line) : undefined);
    if (args.length === 0) {
      if (name === 'spliterator') return newSpliterator({ next: next(this.callNow(target, 'iterator', [], line)) }, this.ctx);
      if (name === 'remove') throw new JavaRuntimeError('UnsupportedOperationException', 'remove', line);
      return undefined;
    }
    if (args.length !== 1 || (name !== 'forEach' && name !== 'forEachRemaining') || this.isSubclass(target.className, 'Map')) return undefined;
    if (args[0].kind === 'null') throw nullPointer('', line);
    const following = next(name === 'forEach' ? this.callNow(target, 'iterator', [], line) : target);
    for (let v = following(); v !== undefined; v = following()) this.stdlib(line, () => applyFunction(args[0], 'accept', [v!], this.ctx));
    return javaNull();
  }

  /** clone() of an object whose class extends a collection: the collection's own clone(), with the fields of its class. */
  private cloneExtended(target: JavaObjectRef, obj: JavaObject, line: number): JavaValue {
    const copy = this.stdlib(line, () => callInstanceMethod(target, 'clone', [], this.ctx));
    const contents = copy?.kind === 'objectRef' ? this.heap.get(copy.heapId) as JavaObject : undefined;
    if (!contents) throw new UnsupportedFeatureError(`${obj.base}.clone()`, line, true);
    const heapId = this.allocObject(target.className, new Map([...obj.fields, ...contents.fields]));
    Object.assign(this.heap.get(heapId)!, { base: obj.base, state: contents.state });
    return { kind: 'objectRef', heapId, className: target.className };
  }

  /**
   * `super(…)` of a class that extends a collection: what `new ArrayList<>(…)`
   * would make becomes the object's own contents. A constructor that adds a
   * collection's elements through its own addAll() runs the program's.
   */
  private extendLibrary(base: string, self: JavaObjectRef, args: JavaValue[], line: number): void {
    const obj = this.heap.get(self.heapId) as JavaObject;
    obj.base = base;
    const fill = args[0]?.kind === 'objectRef' && this.overridesLibrary(self.className) && isLibraryObject(this.heap.get(args[0].heapId)) ? FILLED_BY[base] : undefined;
    const size = fill === undefined ? undefined : elementsOf(args[0], this.ctx)?.length;
    const made = this.stdlib(line, () => newBuiltin(base, fill === undefined ? args : base.endsWith('HashSet') ? [javaInt(Math.ceil(Math.max(size!, 12) / 0.75))] : [], this.ctx));
    const contents = made?.kind === 'objectRef' ? this.heap.get(made.heapId) as JavaObject : undefined;
    if (!contents) throw new UnsupportedFeatureError(`The ${base} class`, line, true);
    for (const [k, v] of contents.fields) obj.fields.set(k, v);
    obj.state = contents.state;
    if (contents.native !== undefined) obj.native = contents.native;
    if (fill !== undefined) this.callNow(self, fill, args, line);
  }

  /**
   * A method as a helpful NullPointerException names it: the receiver's
   * static class and the erased parameter types, `Main$Node.link(Main$Node, int)`,
   * `java.util.List.add(Object)`, `String.length()`.
   */
  private methodText(m: MethodSymbol, target: B.BExpr | undefined): string {
    const t = target ? erasure(target.type) : undefined;
    const holder = t?.tag === 'class' ? t.symbol : m.owner;
    return `${npeClassName(holder)}.${m.name}(${m.params.map(p => npeTypeText(p.type)).join(', ')})`;
  }

  /** A library value converted to its static type: boxed where the type is a reference, unboxed where it is primitive. */
  private toStatic(v: JavaValue, t: JType): JavaValue {
    if (v.kind !== 'primitive') return v;
    if (t.tag === 'primitive') return v.boxed ? { kind: 'primitive', javaType: v.javaType, value: v.value } : v;
    if (t.tag === 'class' || t.tag === 'typevar') return this.box(v);
    return v;
  }

  private callStatic(className: string, name: string, args: JavaValue[], line: number): JavaValue {
    if (className === 'System' && (name === 'setOut' || name === 'setErr')) {
      this.streams.set(name.slice(3).toLowerCase(), args[0]);
      return javaNull();
    }
    const result = this.stdlib(line, () => callStaticMethod(className, name, args, this.ctx), this.staticMayChange(className, name, args));
    // A JDK method JavaTutor's library lacks (#75): never "Unknown method", which reads as a misspelling.
    if (result === undefined) throw new UnsupportedFeatureError(`${className}.${name}()`, line, true);
    return result;
  }

  /** A method by name on a value (dynamic calls, and close() for try-with-resources). */
  private *callByName(target: JavaValue, name: string, args: JavaValue[], missing: () => string, line: number): Gen<JavaValue> {
    if (target.kind === 'null') throw nullPointer(`Cannot invoke ${missing()}`, line);
    const code = this.programCode(target, name, args, line);
    if (code) return 'frame' in code ? ((yield code.frame) ?? javaNull()) : code.value;
    if (isConcurrent(target, this.ctx)) return yield* this.callAny(target, name, args);
    return this.instanceCall(target, name, args, line);
  }

  /** A library instance method on a value: strings, boxes, System.out, StringBuilder, collections, exceptions, Object's methods. */
  private instanceCall(target: JavaValue, name: string, args: JavaValue[], line: number): JavaValue {
    const changes = this.mayChange(target, name);
    if (changes) this.heapVersion++;
    if (name === 'getClass' && args.length === 0) return this.classObject(target);
    if (target.kind === 'string') {
      const r = this.stdlib(line, () => stringMethod(target, name, args, this.ctx), changes);
      if (r !== undefined) return r;
    } else if (target.kind === 'primitive') {
      const r = this.stdlib(line, () => boxedMethod(target, name, args, this.ctx), changes);
      if (r !== undefined) return r;
    } else if (target.kind === 'arrayRef') {
      if (name === 'clone') {
        // A new array with the same elements (a shallow copy), JLS §10.7.
        const arr = this.heap.get(target.heapId);
        if (arr && isJavaArray(arr)) return { kind: 'arrayRef', heapId: this.allocArray(arr.elementType, [...arr.elements]) };
      }
      if (name === 'toString') return javaString(this.stringify(target));
      if (name === 'equals') return javaBool(args[0]?.kind === 'arrayRef' && args[0].heapId === target.heapId);
      if (name === 'hashCode') return javaInt(identityHashCode(target.heapId));
    } else if (target.kind === 'objectRef') {
      if (target.heapId === SYSTEM_OUT_ID || target.heapId === SYSTEM_ERR_ID) return this.printStream(target, name, args, line);
      if (target.heapId === SYSTEM_IN_ID) {
        const r = this.stdlib(line, () => systemInMethod(name, args, this.ctx));
        if (r) return r;
        throw new UnsupportedFeatureError(`InputStream.${name}()`, line, true);
      }
      const obj = this.heap.get(target.heapId);
      if (isBuiltinObject(obj) && target.className === 'Class') {
        const r = this.classMethod(target, name, args, line);
        if (r) return r;
      }
      if (isBuiltinObject(obj) && target.className === 'StackTraceElement') {
        const r = this.stackTraceElementMethod(target, name);
        if (r) return r;
      }
      if (this.isThrowable(target)) {
        const r = this.throwableMethod(target, name, args, line);
        if (r !== undefined) return r;
      }
      if (isLibraryObject(obj)) {
        const through = obj.base === undefined ? undefined : this.throughOverrides(target, obj.base, name, args, line);
        if (through) return through;
        if (obj.base !== undefined && name === 'clone' && args.length === 0) return this.cloneExtended(target, obj, line);
        if (target.className === 'StringBuilder' || target.className === 'StringBuffer') {
          const r = this.stdlib(line, () => stringBuilderMethod(target, name, args, this.ctx), changes);
          if (r !== undefined) return r;
        } else {
          const r = this.stdlib(line, () => callInstanceMethod(target, name, args, this.ctx), changes);
          if (r !== undefined) return r;
        }
      }
      // A functional interface's default methods on a lambda or a function object of the program's (cmp.reversed(), f.andThen(g)).
      if (!isBuiltinObject(obj)) {
        const r = this.stdlib(line, () => functionalMethod(target, name, args, this.ctx), changes);
        if (r) return r;
      }
      const iterating = isLibraryObject(obj) ? undefined : this.iterationDefault(target, name, args, line);
      if (iterating) return iterating;
      // An enum constant's methods from Enum (#16).
      const constant = (obj as JavaObject | undefined)?.enumConstant;
      if (constant) {
        if ((name === 'name' || name === 'toString') && args.length === 0) return internedString(constant.name);
        if (name === 'ordinal' && args.length === 0) return javaInt(constant.ordinal);
        // The enum's own class, also for a constant with a body (an anonymous subclass, #75).
        if (name === 'getDeclaringClass' && args.length === 0) return this.classObjectNamed(this.binaryName(constant.enumName), this.byName.get(constant.enumName)?.name ?? constant.enumName);
        if (name === 'compareTo' && args.length === 1) return this.enumOrder(constant, args[0], line);
      }
      // Number's own byteValue() and shortValue(), for a program's class that extends it (#118).
      if ((name === 'byteValue' || name === 'shortValue') && args.length === 0 && this.isSubclass(target.className, 'Number')) {
        return castPrimitive(this.callNow(target, 'intValue', [], line) as JavaPrimitive, name === 'byteValue' ? 'byte' : 'short');
      }
      if (name === 'equals' && args.length === 1) return javaBool(args[0].kind === 'objectRef' && args[0].heapId === target.heapId);
      if (name === 'hashCode' && args.length === 0) return javaInt(identityHashCode(target.heapId));
      if (name === 'toString' && args.length === 0) return javaString(this.stringify(target));
    }
    throw new UnsupportedFeatureError(`${this.libraryClassName(target)}.${name}()`, line, true);
  }

  /** The class a library method missing from JavaTutor is named by (#75): `String`, `Double`, `ArrayList`, `int[]`. */
  private libraryClassName(target: JavaValue): string {
    if (target.kind === 'objectRef') {
      if (target.heapId === SYSTEM_OUT_ID || target.heapId === SYSTEM_ERR_ID) return 'PrintStream';
      const sym = this.byName.get(target.className);
      return sym && !sym.isLibrary ? sym.binaryName : target.className;
    }
    return this.simpleClassName(target);
  }

  /**
   * `value.getClass()`: the value's Class object, one per class (so
   * `getClass() == o.getClass()` compares classes), showing its name.
   */
  private classObject(value: JavaValue): JavaValue {
    const library = value.kind === 'objectRef' ? this.libraryRuntimeClass(value) : undefined;
    return this.classObjectNamed(this.runtimeClassName(value), library?.replace(/^.*[.$]/, '') ?? this.simpleClassName(value));
  }

  /** The Class object of a class by its getName() (`T.class` gives the same object as getClass()). */
  private classObjectNamed(name: string, simpleName: string): JavaValue {
    let ref = this.classObjects.get(name);
    if (!ref) {
      const fields = new Map<string, JavaValue>([['name', javaString(name)], ['__simpleName__', javaString(simpleName)]]);
      ref = { kind: 'objectRef', heapId: this.allocObject('Class', fields, true), className: 'Class' };
      this.classObjects.set(name, ref);
    }
    return ref;
  }

  /** The class or interface of a Class object, by its getName(); undefined for a primitive or array type. */
  private classNamed(name: string): ClassSymbol | undefined {
    const own = [...this.classes.keys()].find(c => c.binaryName === name);
    if (own) return own;
    const dot = name.lastIndexOf('.');
    const [outer, ...inner] = name.slice(dot + 1).split('$');
    return inner.reduce<ClassSymbol | undefined>((sym, n) => sym?.memberTypes.get(n), library().packages.get(name.slice(0, dot))?.get(outer));
  }

  private classObjectOf(sym: ClassSymbol): JavaValue {
    return this.classObjectNamed(sym.binaryName, sym.isAnonymous ? '' : sym.name);
  }

  /** The methods of a Class object JavaTutor has. */
  private classMethod(cls: JavaObjectRef, name: string, args: JavaValue[], line: number): JavaValue | undefined {
    const fields = (this.heap.get(cls.heapId) as JavaObject).fields;
    const className = javaValueToString(fields.get('name')!, this.heap);
    const isArray = className.startsWith('['), isPrimitive = !isArray && classText(className) === className;
    const sym = isArray || isPrimitive ? undefined : this.classNamed(className);
    const is = (test: boolean | undefined) => javaBool(test === true);
    switch (name) {
      case 'isArray': return is(isArray);
      case 'isPrimitive': return is(isPrimitive);
      case 'isInterface': return is(sym?.isInterface);
      case 'isEnum': return is(sym?.kind === 'enum' && !sym.isAnonymous);
      case 'isRecord': return is(sym?.kind === 'record');
      case 'isAnonymousClass': return is(sym?.isAnonymous);
      case 'getPackageName': return javaString(isPrimitive ? 'java.lang' : /^\[*L?(?:(.*)\.)?/.exec(className)![1] ?? (isArray && !className.includes('L') ? 'java.lang' : ''));
      case 'getEnumConstants': {
        const constants = this.constantsOf(cls);
        return constants && sym ? { kind: 'arrayRef', heapId: this.allocArray(sym.runtimeName, constants) } : javaNull();
      }
      case 'getSuperclass': {
        if (isPrimitive || sym?.isInterface || className === 'java.lang.Object') return javaNull();
        if (isArray) return this.classObjectNamed('java.lang.Object', 'Object');
        // The stubs leave out some of the library's superclasses (AbstractList).
        const known = sym && (!sym.isLibrary || isExceptionClass(sym.name) || ['String', 'Record', 'Enum', 'Number', 'Boolean', 'Character'].includes(sym.name) || sym.superclass?.symbol.name === 'Number');
        return known && sym.superclass ? this.classObjectOf(sym.superclass.symbol) : undefined;
      }
      case 'getInterfaces':
        if (!sym || sym.isLibrary) return undefined;
        return { kind: 'arrayRef', heapId: this.allocArray('Class', sym.interfaces.map(i => this.classObjectOf(i.symbol))) };
      case 'getComponentType': {
        if (!isArray) return javaNull();
        const element = className.slice(1).replace(/^L(.*);$/, '$1');
        const type = PRIMITIVE_CODES[element] ?? element;
        return this.classObjectNamed(type, type.startsWith('[') ? `${this.arrayTypeName(type).replace(/^.*[.$]/, '')}` : type.replace(/^.*[.$]/, ''));
      }
      case 'isInstance': return is(sym && this.instanceOf(args[0], classType(sym)));
      case 'cast':
        if (args[0].kind !== 'null' && sym && !this.instanceOf(args[0], classType(sym))) throw new JavaRuntimeError('ClassCastException', `Cannot cast ${this.runtimeClassName(args[0])} to ${className}`, line);
        return args[0];
      case 'getName': return fields.get('name');
      case 'getTypeName': return javaString(this.arrayTypeName(className));
      case 'getSimpleName': return fields.get('__simpleName__');
      case 'toString': return javaString(this.stringify(cls));
    }
    return undefined;
  }

  /** A class's getName(), but an array as written: `int[]`, `java.lang.String[]`. */
  private arrayTypeName(name: string): string {
    const element = /^(\[+)(?:L(.*);|(.))$/.exec(name);
    return element ? (element[2] ?? PRIMITIVE_CODES[element[3]]) + '[]'.repeat(element[1].length) : name;
  }

  /** Class.getSimpleName(): `Dog` for Main$Dog, `String`, `int[]`. */
  private simpleClassName(value: JavaValue): string {
    switch (value.kind) {
      case 'string': return 'String';
      case 'primitive': return BOXES[value.javaType];
      case 'arrayRef': {
        const arr = this.heap.get(value.heapId);
        const [element, dims] = arr && isJavaArray(arr) ? /^(.*?)((?:\[\])*)$/.exec(arr.elementType)!.slice(1) : ['Object', ''];
        return `${this.byName.get(element)?.name ?? element}${dims}[]`;
      }
      case 'objectRef': {
        // An anonymous class has no simple name.
        const sym = isBuiltinObject(this.heap.get(value.heapId)) ? undefined : this.byName.get(value.className);
        return sym?.isAnonymous ? '' : sym?.name ?? value.className;
      }
      case 'null': return 'null';
    }
  }

  /** System.out, or with `err` System.err. */
  private printStream(target: JavaObjectRef, name: string, args: JavaValue[], line: number): JavaValue {
    const stream = target.heapId === SYSTEM_ERR_ID ? 'stderr' : 'stdout';
    const out = this.outputs[stream];
    switch (name) {
      case 'flush': this.print('', stream); return javaNull();
      case 'close': this.print('', stream); out.closed = true; return javaNull();
      case 'checkError': this.print('', stream); return javaBool(out.closed);
      case 'write':
        // write(65) waits for the next print, println or flush; write(bytes) doesn't.
        if (args[0].kind === 'primitive') {
          out.held += this.stdlib(line, () => bytesText(args, this.ctx), false);
          if (out.held.endsWith('\n')) this.print('', stream);
        } else this.print(this.stdlib(line, () => bytesText(args, this.ctx), false), stream);
        return javaNull();
    }
    const r = this.stdlib(line, () => printMethod(target, name, args, s => this.print(s, stream), () => {}, this.ctx), false);
    if (r) return r;
    throw new UnsupportedFeatureError(`PrintStream.${name}()`, line, true);
  }

  /** Text to a PrintStream or PrintWriter; System.err unless one is given. */
  private printTo(out: JavaValue | undefined, text: string, line: number): void {
    if (out) this.stdlib(line, () => writeText(out, text, this.ctx));
    else this.print(text, 'stderr');
  }

  /** A call into the library; `changes` unless it is known to change nothing a step draws (#98: see QUERIES). */
  private stdlib<T>(line: number, call: () => T, changes = true): T {
    // The library may change any of its objects (heapVersion).
    if (changes) this.heapVersion++;
    try {
      return call();
    } catch (e) {
      // An exception object of the program's the stdlib throws as it is (orElseThrow's supplier's, #71).
      if (e instanceof StdlibThrow) throw new JavaThrow(e.value);
      if (e instanceof StdlibError) {
        const err = new InterpreterError(e.message, line);
        if (e.details) this.errorDetails.set(err, e.details);
        throw err;
      }
      throw e;
    } finally {
      // And when it returns: it may have changed them after a callback's steps.
      if (changes) this.heapVersion++;
    }
  }

  /**
   * Can a library method called on `target` change an object a step draws
   * (#98)? Not a string's, a box's or an array's, System.out's, Object's,
   * Enum's or a functional interface's on a program's object, nor a query
   * (QUERIES) of a collection or a StringBuilder, except an access-ordered
   * LinkedHashMap's get, which moves the key to its end. Throwable's methods
   * count their own changes (initCause, addSuppressed).
   */
  private mayChange(target: JavaValue, name: string): boolean {
    if (target.kind !== 'objectRef' || target.heapId === SYSTEM_OUT_ID || target.heapId === SYSTEM_ERR_ID) return false;
    const obj = this.heap.get(target.heapId);
    if (!isLibraryObject(obj)) return false;
    const cls = libraryClass(obj);
    if (IMMUTABLE_LIBRARY.has(cls)) return false;
    const defined = definedClass(cls);
    if (defined) return !defined.immutable && !defined.queries?.has(name);
    if (!QUERIED.has(cls) || !QUERIES.has(name)) return true;
    return (name === 'get' || name === 'getOrDefault') && obj.state?.accessOrder === true;
  }

  /** Can a static library method change an object a step draws (#98)? Only one given an object (an array, a list) that isn't in STATIC_QUERIES. */
  private staticMayChange(className: string, name: string, args: readonly JavaValue[]): boolean {
    return args.some(isReference) && !STATIC_QUERIES.has(`${className}.${name}`);
  }

  // ── Objects ──

  private newLibrary(e: B.BNew, args: JavaValue[]): JavaValue {
    const line = this.line(e);
    const name = e.cls.name;
    if (name === 'Object') return { kind: 'objectRef', heapId: this.allocObject('Object', new Map(), true), className: 'Object' };
    if (e.ctor) this.checkNulls(e.ctor, undefined, args, line);
    // No comparator is the elements' own order.
    args = args.filter((a, i) => a.kind !== 'null' || !e.ctor?.params[i] || erasedSimpleName(e.ctor.params[i].type) !== 'Comparator');
    // A new object changes nothing a step draws, unless it is made from another (whose entries may be refreshed, #98).
    const changes = args.some(isReference);
    if (name === 'String') return this.stdlib(line, () => newString(args, this.ctx), changes);
    // new Integer(5) (#109): a box of its own, which valueOf() never gives (`new Integer(5) == new Integer(5)` is false).
    const wrapped = UNBOX_OF[name];
    if (wrapped) {
      const value = args[0].kind === 'primitive' ? args[0] : this.stdlib(line, () => callStaticMethod(name, 'valueOf', args, this.ctx));
      return { ...castPrimitive(value as JavaPrimitive, wrapped), boxed: true };
    }
    // With its capacity (#75): new StringBuilder('a') is an empty one of capacity 97, as in Java.
    if (name === 'StringBuilder' || name === 'StringBuffer') return this.stdlib(line, () => newStringBuilder(name, args, this.ctx), changes);
    const built = isExceptionClass(name)
      ? newException(name, args, this.ctx, causeConstructor(e.ctor))
      : this.stdlib(line, () => newBuiltin(name, args, this.ctx), changes);
    if (!built) throw new UnsupportedFeatureError(`The ${name} class`, line, true);
    if (built.kind === 'objectRef' && this.isThrowable(built)) this.exceptionTraces.set(built.heapId, this.stackTrace(line));
    return built;
  }

  /** `new C(…)` for a program class: the object with the default value of every field of its class chain, then its constructor. */
  private *newUser(e: B.BNew, args: JavaValue[]): Gen<JavaValue> {
    const cls = e.cls;
    const fields = new Map<string, JavaValue>();
    for (const [f, key] of this.layout(cls)) fields.set(key, defaultValue(runtimeTypeName(f.type)));
    const heapId = this.allocObject(cls.runtimeName, fields);
    const self: JavaObjectRef = { kind: 'objectRef', heapId, className: cls.runtimeName };
    if (this.isThrowable(self)) {
      this.exceptionTraces.set(heapId, this.stackTrace(this.line(e)));
      throwableState(self, this.heap);
    }
    // An inner class's enclosing instance, and a local or anonymous class's captured locals (#16), before its constructor runs.
    if (cls.outerField) {
      const outer = e.outer ? (this.isPure(e.outer) ? this.pv(e.outer) : yield* this.gv(e.outer)) : this.top()?.thisValue;
      if (e.outer && outer?.kind === 'null') throw nullPointer('', this.line(e));
      if (outer) fields.set(cls.outerField.name, outer);
    }
    for (const [local, field] of cls.captures) fields.set(field.name, this.slotOf(local).value);
    if (e.anonymous) yield* this.constructAnonymous(cls, e.ctor, self, args);
    else yield* this.construct(cls, e.ctor, self, args);
    return self;
  }

  /**
   * An anonymous class's implicit constructor (JLS §15.9.5.1): its
   * superclass's constructor with the arguments, then its initializers, in a
   * frame of its own only if one of them runs code.
   */
  private *constructAnonymous(cls: ClassSymbol, superCtor: MethodSymbol | undefined, self: JavaObjectRef, args: JavaValue[]): Gen<void> {
    const rt = this.classes.get(cls)!;
    const sup = cls.superclass?.symbol;
    const programSuper = sup !== undefined && !sup.isLibrary;
    if (!programSuper && rt.bound.instanceInit.length === 0) {
      this.superConstructor(cls, self, args, superCtor);
      return;
    }
    const frame = this.newFrame(cls.runtimeName, 'constructor', cls, self);
    frame.gen = this.runAnonymousConstructor(frame, rt, programSuper ? sup : undefined, superCtor, self, args);
    yield frame;
  }

  private *runAnonymousConstructor(frame: Frame, rt: ClassRuntime, sup: ClassSymbol | undefined, superCtor: MethodSymbol | undefined, self: JavaObjectRef, args: JavaValue[]): Gen<undefined> {
    if (sup) yield* this.construct(sup, superCtor, self, args);
    else this.superConstructor(rt.bound.symbol, self, args, superCtor);
    yield* this.instanceInit(frame, rt);
    return undefined;
  }

  /**
   * One constructor call (JLS §12.5): parameters bound, then `this(…)`, or
   * the superclass constructor (a frame of its own for a program's class)
   * and the instance initializers, then the body. A class's default
   * constructor gets a frame only if it runs something: a program's
   * superclass constructor or initializers.
   */
  private *construct(cls: ClassSymbol, ctor: MethodSymbol | undefined, self: JavaObjectRef, args: JavaValue[]): Gen<void> {
    const rt = this.classes.get(cls)!;
    const bm = ctor ? this.methods.get(ctor) : undefined;
    // A record's canonical constructor that javac generates: the components assigned, taking no steps.
    if (ctor?.synthetic === 'canonical') {
      this.heapVersion++;
      const obj = this.heap.get(self.heapId) as JavaObject;
      ctor.components!.forEach((f, i) => obj.fields.set(this.fieldKey(self, f), args[i] ?? javaNull()));
      return;
    }
    if (!bm?.body) {
      const call = bm?.explicitCall;
      if (rt.bound.instanceInit.length === 0 && !(call?.ctor && !call.ctor.owner.isLibrary)) {
        if (call) this.superConstructor(cls, self, []);
        return;
      }
      const frame = this.newFrame(cls.runtimeName, 'constructor', cls, self);
      frame.gen = this.runDefaultConstructor(frame, rt, call, self);
      yield frame;
      return;
    }
    const frame = this.newFrame(cls.runtimeName, 'constructor', cls, self);
    bm.params.forEach((p, i) => this.declare(frame, frame.scope, p, args[i] ?? javaNull()));
    frame.gen = this.runConstructor(frame, rt, bm, self);
    yield frame;
  }

  private *runDefaultConstructor(frame: Frame, rt: ClassRuntime, call: B.BMethod['explicitCall'], self: JavaObjectRef): Gen<undefined> {
    if (call) yield* this.superCall(call, rt, self, []);
    yield* this.instanceInit(frame, rt);
    return undefined;
  }

  private *runConstructor(frame: Frame, rt: ClassRuntime, bm: B.BMethod, self: JavaObjectRef): Gen<undefined> {
    this.stepAt(bm.symbol.decl!.nameRange.line); // (not the line of an annotation above it, #166)
    const call = bm.explicitCall;
    if (call && !call.implicit) {
      this.stepAt(call.range.line);
      const args: JavaValue[] = [];
      for (const a of call.args) args.push(this.isPure(a) ? this.pv(a) : yield* this.gv(a));
      if (call.target === 'this') {
        yield* this.construct(rt.bound.symbol, call.ctor, self, args);
      } else {
        yield* this.superCall(call, rt, self, args);
        yield* this.instanceInit(frame, rt);
      }
    } else {
      if (call) yield* this.superCall(call, rt, self, []);
      yield* this.instanceInit(frame, rt);
    }
    // A record's compact constructor assigns the components from its parameters at its end.
    const assignComponents = bm.compact ? () => {
      this.heapVersion++;
      const obj = this.heap.get(self.heapId) as JavaObject;
      bm.symbol.components!.forEach((f, i) => obj.fields.set(this.fieldKey(self, f), frame.slots.get(bm.params[i])?.value ?? javaNull()));
    } : undefined;
    yield* this.runBody(frame, bm.body!, undefined, assignComponents);
    return undefined;
  }

  /** `super(…)`: a program's superclass runs its constructor; a library exception records the message and cause. */
  private *superCall(call: NonNullable<B.BMethod['explicitCall']>, rt: ClassRuntime, self: JavaObjectRef, args: JavaValue[]): Gen<void> {
    const sup = call.ctor?.owner;
    if (sup && !sup.isLibrary) yield* this.construct(sup, call.ctor, self, args);
    else this.superConstructor(rt.bound.symbol, self, args, call.ctor);
  }

  /**
   * The superclass constructor: Object's does nothing; a library
   * exception's sets Throwable's state as that constructor does (#64), never
   * a field of the program's class, whatever it is called.
   */
  private superConstructor(cls: ClassSymbol, self: JavaObjectRef, args: JavaValue[], ctor?: MethodSymbol): void {
    if (!cls.superclass || cls.superclass.symbol.name === 'Object') return;
    if (!this.isThrowable(self)) {
      const { name } = cls.superclass.symbol;
      if (LIST_LIKE.has(name) || SET_LIKE.has(name) || MAP_LIKE.has(name) || name === 'Random' || name === 'Thread') this.extendLibrary(name, self, args, this.top().line);
      return;
    }
    this.heapVersion++;
    (this.heap.get(self.heapId) as JavaObject).throwable = throwableFromArgs(args, this.ctx, ctor ? causeConstructor(ctor) : undefined, cls.superclass.symbol.name);
  }

  /**
   * The instance field initializers and initializer blocks, in textual order,
   * in the constructor's frame with a scope holding only `this` (they can't
   * see the constructor's parameters).
   */
  private *instanceInit(frame: Frame, rt: ClassRuntime): Gen<void> {
    if (rt.bound.instanceInit.length === 0) return;
    const saved = { scope: frame.scope, current: frame.current };
    const initScope: Scope = { vars: new Map(), parent: null };
    frame.scope = initScope;
    frame.current = initScope;
    try {
      for (const item of rt.bound.instanceInit) {
        if (item.kind === 'field') {
          this.stepAt(item.range.line);
          const v = this.isPure(item.value) ? this.pv(item.value) : yield* this.gv(item.value);
          this.counted(fieldReference(this.heap, frame.thisValue!, this.fieldKey(frame.thisValue!, item.field), runtimeTypeName(item.field.type), () => '', item.range.line), frame.thisValue!).set(v);
        } else if (item.kind === 'block') {
          yield* this.blockIn(item.body, initScope, undefined);
        }
      }
    } catch (e) {
      throw this.atFailureSite(e);
    } finally {
      frame.scope = saved.scope;
      frame.current = saved.current;
    }
  }

  // ── Throwable (#64) ──

  /** What Throwable.toString() prints after the class name: the virtual getLocalizedMessage(), whose own implementation is the virtual getMessage(). */
  private localizedMessage(ref: JavaValue): JavaValue {
    return this.invokeUser(ref, 'getLocalizedMessage', []) ?? this.invokeUser(ref, 'getMessage', []) ?? throwableState(ref, this.heap)?.message ?? javaNull();
  }

  /** Throwable's own instance methods, for a library exception and a program's alike; undefined for another method. */
  private throwableMethod(target: JavaObjectRef, name: string, args: JavaValue[], line: number): JavaValue | undefined {
    const state = throwableState(target, this.heap)!;
    const same = (v: JavaValue | undefined) => v?.kind === 'objectRef' && v.heapId === target.heapId;
    switch (`${name}/${args.length}`) {
      case 'printStackTrace/0':
        this.printTo(this.streams.get('err'), this.stackTraceText(target), line);
        return javaNull();
      case 'printStackTrace/1':
        if (args[0].kind === 'null') throw nullPointer('', line);
        this.printTo(args[0], this.stackTraceText(target), line);
        return javaNull();
      case 'getMessage/0': return state.message;
      case 'getLocalizedMessage/0': return this.invokeUser(target, 'getMessage', []) ?? state.message;
      case 'toString/0': return javaString(this.ownString(target));
      case 'getCause/0': return state.cause;
      case 'initCause/1': {
        if (state.causeSet) throw new JavaRuntimeError('IllegalStateException', `Can't overwrite cause with ${args[0].kind === 'null' ? 'a null' : this.stringify(args[0])}`, line);
        if (same(args[0])) throw new JavaRuntimeError('IllegalArgumentException', 'Self-causation not permitted', line);
        state.cause = args[0];
        state.causeSet = true;
        this.heapVersion++;
        return target;
      }
      case 'addSuppressed/1':
        if (same(args[0])) throw new JavaRuntimeError('IllegalArgumentException', 'Self-suppression not permitted', line);
        if (args[0].kind === 'null') throw new JavaRuntimeError('NullPointerException', 'Cannot suppress a null exception.', line);
        state.suppressed.push(args[0]);
        this.heapVersion++;
        return javaNull();
      case 'getSuppressed/0': return { kind: 'arrayRef', heapId: this.allocArray('Throwable', [...state.suppressed]) };
      case 'getStackTrace/0': {
        // The frames it was made in (#75), each a StackTraceElement: Main.f(Main.java:10).
        const frames = (this.exceptionTraces.get(target.heapId) ?? []).flatMap(t => {
          const m = /^(?:java\.base\/)?(.*)\.([^.(]+)\((.*):(\d+)\)$/.exec(t);
          if (!m) return [];
          const fields = new Map<string, JavaValue>([
            ['declaringClass', javaString(m[1])], ['methodName', javaString(m[2])], ['fileName', javaString(m[3])], ['lineNumber', javaInt(Number(m[4]))],
          ]);
          return [{ kind: 'objectRef', heapId: this.allocObject('StackTraceElement', fields, true), className: 'StackTraceElement' } as JavaValue];
        });
        return { kind: 'arrayRef', heapId: this.allocArray('StackTraceElement', frames) };
      }
    }
    return undefined;
  }

  /** A StackTraceElement's methods (#75). */
  private stackTraceElementMethod(target: JavaObjectRef, name: string): JavaValue | undefined {
    const fields = (this.heap.get(target.heapId) as JavaObject).fields;
    switch (name) {
      case 'getClassName': return fields.get('declaringClass');
      case 'getMethodName': return fields.get('methodName');
      case 'getFileName': return fields.get('fileName');
      case 'getLineNumber': return fields.get('lineNumber');
      case 'toString': return javaString(this.stringify(target));
    }
    return undefined;
  }

  // ── Printing ──

  /** A value as String.valueOf prints it, with a user class's own toString() (which may return null: "null"). */
  stringify(value: JavaValue): string {
    if (value.kind === 'objectRef') {
      const user = this.invokeUser(value, 'toString', []);
      if (user !== undefined) return user.kind === 'string' ? user.value : 'null';
    }
    return this.ownString(value);
  }

  /**
   * A value as string conversion gives it (`"" + x`), on the explicit stack:
   * a program's toString() runs as a frame the trampoline drives, so a
   * toString that recurses through concatenation (`v + "," + next`) goes as
   * deep as any recursion, not as deep as JavaScript's stack (#73).
   */
  private *stringOf(value: JavaValue): Gen<string> {
    if (value.kind === 'objectRef') {
      const obj = this.heap.get(value.heapId);
      const code = isBuiltinObject(obj) ? undefined : this.programCode(value, 'toString', [], this.top()?.line ?? 0, this.callbackMethod('toString', 0));
      if (code) {
        const result = 'frame' in code ? ((yield code.frame) ?? javaNull()) : code.value;
        return result.kind === 'string' ? result.value : 'null';
      }
      // A library collection, map, entry or Optional prints its contents, each through stringOf too (#98).
      if (isLibraryObject(obj) && !this.isThrowable(value)) {
        startReading(obj, this.heap);
        const parts: string[] = [];
        const element = function* (this: Evaluator, e: JavaValue, self: string): Gen<string> {
          return e.kind === 'objectRef' && e.heapId === value.heapId ? self : yield* this.stringOf(e);
        }.bind(this);
        const map = mapContents(obj, this.heap);
        if (map) {
          const keys = [...map.keys], values = [...map.values];
          for (let i = 0; i < keys.length; i++) parts.push(`${yield* element(keys[i], '(this Map)')}=${yield* element(values[i] ?? javaNull(), '(this Map)')}`);
          return `{${parts.join(', ')}}`;
        }
        const elements = this.libraryOverride(value, 'iterator', 0) ? this.iterated(value) : collectionElements(obj, this.heap);
        if (elements) {
          for (const e of [...elements]) parts.push(yield* element(e, '(this Collection)'));
          return `[${parts.join(', ')}]`;
        }
        if (value.className === 'MapEntry') return `${yield* this.stringOf(obj.fields.get('key')!)}=${yield* this.stringOf(obj.fields.get('value')!)}`;
        if (isOptionalClass(value.className)) {
          const inner = obj.fields.get('value');
          return inner === undefined ? `${value.className}.empty` : `${value.className}[${yield* this.stringOf(inner)}]`;
        }
        return this.stringify(value);
      }
    }
    return this.stringify(value);
  }

  /** A value as the library's own toString() prints it: Object's `Main$Pt@hash` for a program's object, without its class's toString(). */
  private ownString(value: JavaValue): string {
    if (value.kind === 'objectRef') {
      const obj = this.heap.get(value.heapId);
      if (obj && isJavaObject(obj)) {
        if (this.isThrowable(value)) {
          const exc = formatException(value, this.heap, this.ctx.binaryName, this.localizedMessage(value));
          if (exc !== undefined) return exc;
        }
        if (obj.enumConstant) return (obj.builtin && definedClass(value.className)?.text?.(obj, this.ctx, value)) || obj.enumConstant.name;
        if (obj.lambda) return `${(obj.lambda.run as LambdaRun).node.owner.binaryName}$$Lambda@${identityHash(value.heapId)}`;
        if (!isLibraryObject(obj)) return `${this.binaryName(value.className)}@${identityHash(value.heapId)}`;
        const element = (e: JavaValue, self: string) => (e.kind === 'objectRef' && e.heapId === value.heapId ? self : this.stringify(e));
        startReading(obj, this.heap);
        const map = mapContents(obj, this.heap);
        if (map) return '{' + map.keys.map((k, i) => element(k, '(this Map)') + '=' + element(map.values[i], '(this Map)')).join(', ') + '}';
        const elements = this.libraryOverride(value, 'iterator', 0) ? this.iterated(value) : collectionElements(obj, this.heap);
        if (elements) return '[' + elements.map(e => element(e, '(this Collection)')).join(', ') + ']';
        const text = definedClass(value.className)?.text;
        if (text) return text(obj, this.ctx, value);
        if (value.className === 'MapEntry') return this.stringify(obj.fields.get('key')!) + '=' + this.stringify(obj.fields.get('value')!);
        if (isOptionalClass(value.className)) return optionalText(obj, v => this.stringify(v));
        if (value.className === 'Class') {
          const name = javaValueToString(obj.fields.get('name') ?? javaNull(), this.heap);
          return this.classNamed(name)?.isInterface ? `interface ${name}` : classText(name);
        }
        if (value.className === 'Locale') return javaValueToString(obj.fields.get('tag') ?? javaNull(), this.heap);
        if (value.className === 'StackTraceElement') {
          const f = (k: string) => javaValueToString(obj.fields.get(k) ?? javaNull(), this.heap);
          return `${/^java\./.test(f('declaringClass')) ? 'java.base/' : ''}${f('declaringClass')}.${f('methodName')}(${f('fileName')}:${f('lineNumber')})`;
        }
      }
    }
    if (value.kind === 'arrayRef') {
      const arr = this.heap.get(value.heapId);
      if (arr && isJavaArray(arr)) return `${arrayClassName(arr.elementType, name => this.javaClassName(name))}@${identityHash(value.heapId)}`;
    }
    return javaValueToString(value, this.heap);
  }
}

// ── Helpers ──

/** The primitive types as an array's class name has them: `[I`. */
const PRIMITIVE_CODES: Record<string, string> = { I: 'int', J: 'long', D: 'double', F: 'float', C: 'char', B: 'byte', S: 'short', Z: 'boolean' };

/** Class.toString(): `class Main$Point`, or a primitive type's bare name (`int`). */
function classText(name: string): string {
  return ['int', 'long', 'short', 'byte', 'char', 'float', 'double', 'boolean', 'void'].includes(name) ? name : `class ${name}`;
}

/** A library class's name with its package: `java.util.NoSuchElementException`. */
function libraryBinaryName(name: string): string {
  return isExceptionClass(name) ? qualifiedExceptionName(name) : qualifiedLibraryName(name);
}

/** Is `sym` the class or interface `target`, or a subtype of it? */
function symbolExtends(sym: ClassSymbol, target: ClassSymbol): boolean {
  if (sym === target) return true;
  return [sym.superclass?.symbol, ...sym.interfaces.map(i => i.symbol)].some(s => s !== undefined && symbolExtends(s, target));
}

/** A class as the JVM's NullPointerException messages name it: by binary name, String and Object without their package. */
function npeClassName(sym: ClassSymbol): string {
  if (sym.isLibrary && (sym.name === 'String' || sym.name === 'Object')) return sym.name;
  return sym.binaryName;
}

function npeTypeText(t: JType): string {
  const e = erasure(t);
  switch (e.tag) {
    case 'primitive': return e.name;
    case 'array': return `${npeTypeText(e.component)}[]`;
    case 'class': return npeClassName(e.symbol);
    default: return 'Object';
  }
}

/** A value as a generator that yields nothing (for code that may or may not call the program). */
// eslint-disable-next-line require-yield
function* immediately<T>(value: T): Gen<T> {
  return value;
}

/** A generator that runs one frame and returns its result (for a nested drive). */
/** A loop's body that does nothing: `while (!done) {}`. */
function isEmptyBody(s: B.BStmt): boolean {
  return s.kind === 'Empty' || (s.kind === 'Block' && s.statements.every(isEmptyBody));
}

/** May a library method make its thread wait, or run the program's code as a thread (threads.ts)? */
function waits(m: MethodSymbol): boolean {
  return CONCURRENT.has(m.owner.name) || (m.owner.name === 'Object' && MONITOR_METHODS.has(m.name)) || (m.owner.name === 'TimeUnit' && m.name === 'sleep');
}

function* callFrame(frame: Frame): Gen<JavaValue | undefined> {
  return yield frame;
}

/** A constant's value as a JavaValue of its type (strings interned). */
function constValue(value: ConstValue, type: JType): JavaValue {
  if (typeof value === 'string') return internedString(value);
  if (typeof value === 'boolean') return javaBool(value);
  const t = type.tag === 'primitive' ? type.name : unboxedType(type)?.name ?? (typeof value === 'bigint' ? 'long' : 'int');
  if (t === 'boolean') return javaBool(Boolean(value));
  const prim = numericValue(t as Exclude<JavaPrimitiveType, 'boolean'>, value);
  return type.tag === 'primitive' ? prim : { ...prim, boxed: true };
}

/** `==` on references: the same object, or both null. A String compares by identity (interned literals are shared). */
function refEquals(a: JavaValue, b: JavaValue): boolean {
  if (a.kind === 'null' || b.kind === 'null') return a.kind === b.kind;
  if (a.kind === 'string' && b.kind === 'string') return sameString(a, b);
  if (a.kind === 'primitive' && b.kind === 'primitive') return a === b || (!a.boxed && !b.boxed && a.value === b.value && a.javaType === b.javaType);
  if ((a.kind === 'objectRef' || a.kind === 'arrayRef') && a.kind === b.kind) return a.heapId === (b as JavaObjectRef).heapId;
  return false;
}

/** Does a bound subtree mention a local (main's `args`)? */
function mentionsLocal(node: unknown, local: LocalSymbol): boolean {
  const seen = new Set<unknown>();
  const visit = (x: unknown): boolean => {
    if (!x || typeof x !== 'object' || seen.has(x)) return false;
    seen.add(x);
    const n = x as { kind?: string; local?: unknown };
    if (n.kind === 'Local' && n.local === local) return true;
    for (const [k, v] of Object.entries(x)) {
      if (k === 'type' || k === 'method' || k === 'field' || k === 'cls' || k === 'ctor' || k === 'range' || k === 'binding' || k === 'elementSource') continue;
      if (k === 'local' && n.kind !== 'Local') continue;
      if (Array.isArray(v) ? v.some(visit) : visit(v)) return true;
    }
    return false;
  };
  return visit(node);
}

