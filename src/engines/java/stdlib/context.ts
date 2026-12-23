/**
 * Standard-library context.
 *
 * The stdlib modules (statics, collections, format) are pure functions that
 * live outside the ~2000-line interpreter. They need a small set of primitives
 * from the interpreter — heap access and allocation — which are passed in via
 * this context object. Everything else (value construction, stringification,
 * numeric/boolean coercion) comes from the already-standalone helpers in
 * `../types`.
 */

import type { JavaValue, JavaType, JavaHeapEntry, ScannerInput } from '../types';

export interface StdlibContext {
  /** The interpreter's live heap. */
  heap: Map<string, JavaHeapEntry>;
  /** Allocate a heap array, returning its heapId. */
  allocArray(elementType: JavaType, elements: JavaValue[]): string;
  /** Allocate a heap object, returning its heapId. */
  allocObject(className: string, fields: Map<string, JavaValue>): string;
  /** A source of randomness (Math.random in the app; overridable in tests). */
  random(): number;
  /** Preset stdin buffer consumed by `new Scanner(System.in)`. */
  stdin: string;
  /** The identity hashes given to strings and boxes (System.identityHashCode, #118). */
  identities?: { count: number; hashes: WeakMap<object, number> };
  /** How many threads and pools were made, for their names and ids (#118). */
  threadCounts?: { unnamed: number; id: number; pools: number; forkJoinPools: number; virtual: number };
  /** Runtime.getRuntime(). */
  runtime?: JavaValue;
  /** How many milliseconds the program has slept, which its clocks are ahead by (clock.ts, #118). */
  slept?: number;
  /** System.in as the Scanners on it read it (#65): made by the first, shared by every later one. */
  systemIn?: ScannerInput;
  /** The library's static fields that are objects (BigInteger.TEN, a library enum's constants), each made once in a run (#118). */
  constants?: Map<string, JavaValue>;
  /** The constants of the enum a Class object is of, in order (for EnumSet.allOf(Day.class)); undefined if it isn't an enum's. */
  enumConstants?(cls: JavaValue): JavaValue[] | undefined;
  /** Print to System.out or System.err (#118), unless it was closed. */
  print?(text: string, stream: 'stdout' | 'stderr'): void;
  /** System.out.close(): nothing more is printed. */
  closeOutput?(stream: 'stdout' | 'stderr'): void;
  /** Append text to the program's console output (used by printStackTrace). */
  writeStdout(text: string): void;
  /**
   * Invoke a user-defined instance method (e.g. `toString`/`equals`/`compareTo`)
   * on a heap object, returning its result — or `undefined` if the object's
   * class doesn't define a matching method. Used to honor student overrides in
   * stringification, set/map membership, and ordering. Snapshot emission is
   * suppressed during the call so it stays atomic in the visualization.
   */
  invokeUserMethod(ref: JavaValue, name: string, args: JavaValue[]): JavaValue | undefined;
  /**
   * The name Java prints for a class, used when an exception is shown:
   * `Main$MyException` for a user class nested in Main, or
   * `java.lang.ArithmeticException` for a library class. Defaults to
   * qualifying library exception classes only.
   */
  binaryName?(className: string): string;
  /**
   * A value as String.valueOf renders it, using a user class's own toString()
   * (for %s and String.valueOf). Without it, the library's rendering is used.
   */
  stringify?(value: JavaValue): string;
  /** A step is being drawn: the program's code (a comparator) can't be asked anything. */
  drawing?: boolean;
  /** The class of a value as getClass().getName() gives it: `java.lang.Integer`, `Main$Point`, `[I`. */
  className?(value: JavaValue): string;
  /**
   * Which functional interface's method a program's function value has
   * (#16): its name and arity (a lambda's interface method, or the one a
   * class implements), so library overloads such as thenComparing(Comparator)
   * and thenComparing(Function) can be told apart when the program runs.
   */
  functionShape?(value: JavaValue): { name: string; arity: number } | undefined;
  /**
   * Whether an array whose elements are of `elementType` can hold `value`
   * (#67): the class of a value it can't (what ArrayStoreException names,
   * `java.lang.Integer`), else undefined.
   */
  storeCheck?(value: JavaValue, elementType: string): string | undefined;
}

/**
 * Thrown by `System.exit(...)`. The interpreter catches it in `execute()` and
 * returns the snapshots gathered so far — a clean halt, not an error.
 */
export class HaltSignal {}

/**
 * Error raised by stdlib helpers for unsupported usage of an otherwise-known
 * method. The interpreter reports the message like any other runtime error.
 */
export class StdlibError extends Error {
  /** What the exception's own methods return (a PatternSyntaxException's `index`, #66), which its object keeps as hidden fields. */
  details?: Record<string, JavaValue>;
}

/** An exception object the stdlib throws as it is (#71: what orElseThrow's supplier made), which the interpreter throws on. */
export class StdlibThrow extends Error {
  readonly value: JavaValue;
  constructor(value: JavaValue) {
    super('a Java exception');
    this.value = value;
  }
}
