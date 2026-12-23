/**
 * Exception support: a built-in exception type hierarchy, exception object
 * construction, instance methods (getMessage/toString/printStackTrace), and
 * assignability checks used by the interpreter's try/catch matching.
 *
 * Only the common java.lang / java.util exception types are modeled. User
 * classes are handled by the interpreter; the lenient assignability rule lets
 * `catch (Exception e)` still catch them.
 */

import {
  type JavaValue,
  type JavaObject,
  type JavaHeapEntry,
  type ThrowableState,
  isBuiltinObject,
  isJavaObject,
  javaValueToString,
  javaString,
  javaInt,
  javaNull,
} from '../types';
import type { StdlibContext } from './context';

/** Maps each built-in exception class to its immediate supertype. */
export const EXCEPTION_SUPER: Record<string, string> = {
  Throwable: '',
  Error: 'Throwable',
  Exception: 'Throwable',
  RuntimeException: 'Exception',
  IllegalArgumentException: 'RuntimeException',
  NumberFormatException: 'IllegalArgumentException',
  PatternSyntaxException: 'IllegalArgumentException',
  IllegalFormatException: 'IllegalArgumentException',
  IllegalFormatConversionException: 'IllegalFormatException',
  DuplicateFormatFlagsException: 'IllegalFormatException',
  FormatFlagsConversionMismatchException: 'IllegalFormatException',
  IllegalFormatArgumentIndexException: 'IllegalFormatException',
  IllegalFormatCodePointException: 'IllegalFormatException',
  IllegalFormatFlagsException: 'IllegalFormatException',
  IllegalFormatWidthException: 'IllegalFormatException',
  MissingFormatWidthException: 'IllegalFormatException',
  IllegalFormatPrecisionException: 'IllegalFormatException',
  MissingFormatArgumentException: 'IllegalFormatException',
  UnknownFormatConversionException: 'IllegalFormatException',
  IllegalStateException: 'RuntimeException',
  NullPointerException: 'RuntimeException',
  IndexOutOfBoundsException: 'RuntimeException',
  ArrayIndexOutOfBoundsException: 'IndexOutOfBoundsException',
  StringIndexOutOfBoundsException: 'IndexOutOfBoundsException',
  ArrayStoreException: 'RuntimeException',
  ArithmeticException: 'RuntimeException',
  ClassCastException: 'RuntimeException',
  UnsupportedOperationException: 'RuntimeException',
  NoSuchElementException: 'RuntimeException',
  InputMismatchException: 'NoSuchElementException',
  ConcurrentModificationException: 'RuntimeException',
  EmptyStackException: 'RuntimeException',
  NegativeArraySizeException: 'RuntimeException',
  VirtualMachineError: 'Error',
  StackOverflowError: 'VirtualMachineError',
  OutOfMemoryError: 'VirtualMachineError',
  InternalError: 'VirtualMachineError',
  AssertionError: 'Error',
  LinkageError: 'Error',
  ExceptionInInitializerError: 'LinkageError',
  MatchException: 'RuntimeException',
  NoClassDefFoundError: 'LinkageError',
  IOException: 'Exception',
  FileNotFoundException: 'IOException',
  InterruptedException: 'Exception',
  CloneNotSupportedException: 'Exception',
  // Those a program may throw or catch, though nothing of JavaTutor's raises them (#109).
  SecurityException: 'RuntimeException',
  IllegalMonitorStateException: 'RuntimeException',
  IllegalCallerException: 'RuntimeException',
  ReflectiveOperationException: 'Exception',
  ClassNotFoundException: 'ReflectiveOperationException',
  NoSuchFieldException: 'ReflectiveOperationException',
  NoSuchMethodException: 'ReflectiveOperationException',
  InstantiationException: 'ReflectiveOperationException',
  IllegalAccessException: 'ReflectiveOperationException',
  EOFException: 'IOException',
  UncheckedIOException: 'RuntimeException',
  UnsupportedEncodingException: 'IOException',
  ParseException: 'Exception',
  UnsupportedCharsetException: 'IllegalArgumentException',
  IllegalThreadStateException: 'IllegalArgumentException',
  ExecutionException: 'Exception',
  TimeoutException: 'Exception',
  CancellationException: 'IllegalStateException',
  CompletionException: 'RuntimeException',
  RejectedExecutionException: 'RuntimeException',
  DateTimeException: 'RuntimeException',
  DateTimeParseException: 'DateTimeException',
  UnsupportedTemporalTypeException: 'DateTimeException',
};

export function isExceptionClass(name: string): boolean {
  return name in EXCEPTION_SUPER;
}

/** Packages of the library exception classes outside java.lang. */
const EXCEPTION_PACKAGE: Record<string, string> = {
  NoSuchElementException: 'java.util',
  InputMismatchException: 'java.util',
  ConcurrentModificationException: 'java.util',
  EmptyStackException: 'java.util',
  IllegalFormatException: 'java.util',
  IllegalFormatConversionException: 'java.util',
  DuplicateFormatFlagsException: 'java.util',
  FormatFlagsConversionMismatchException: 'java.util',
  IllegalFormatArgumentIndexException: 'java.util',
  IllegalFormatCodePointException: 'java.util',
  IllegalFormatFlagsException: 'java.util',
  IllegalFormatWidthException: 'java.util',
  MissingFormatWidthException: 'java.util',
  IllegalFormatPrecisionException: 'java.util',
  MissingFormatArgumentException: 'java.util',
  UnknownFormatConversionException: 'java.util',
  IOException: 'java.io',
  FileNotFoundException: 'java.io',
  EOFException: 'java.io',
  UncheckedIOException: 'java.io',
  UnsupportedEncodingException: 'java.io',
  ParseException: 'java.text',
  UnsupportedCharsetException: 'java.nio.charset',
  PatternSyntaxException: 'java.util.regex',
  ExecutionException: 'java.util.concurrent',
  TimeoutException: 'java.util.concurrent',
  CancellationException: 'java.util.concurrent',
  CompletionException: 'java.util.concurrent',
  RejectedExecutionException: 'java.util.concurrent',
  DateTimeException: 'java.time',
  DateTimeParseException: 'java.time.format',
  UnsupportedTemporalTypeException: 'java.time.temporal',
};

/**
 * The name Throwable.toString() prints for a library exception class, with
 * its package: `java.lang.ArithmeticException`, `java.util.NoSuchElementException`.
 */
/** The package of a library exception class: java.lang unless listed. */
export function exceptionPackage(name: string): string {
  return EXCEPTION_PACKAGE[name] ?? 'java.lang';
}

export function qualifiedExceptionName(name: string): string {
  return isExceptionClass(name) ? `${EXCEPTION_PACKAGE[name] ?? 'java.lang'}.${name}` : name;
}

/** A Throwable's state (#64), made empty if the object has none yet; undefined for a value that isn't an object. */
export function throwableState(ref: JavaValue, heap: Map<string, JavaHeapEntry>): ThrowableState | undefined {
  if (ref.kind !== 'objectRef') return undefined;
  const obj = heap.get(ref.heapId);
  if (!obj || !isJavaObject(obj)) return undefined;
  return (obj.throwable ??= { message: javaNull(), cause: javaNull(), causeSet: false, suppressed: [] });
}

/** How `new IndexOutOfBoundsException(5)` and its subclasses word the index. */
const INDEX_TEXT: Record<string, string> = {
  IndexOutOfBoundsException: 'Index out of range',
  ArrayIndexOutOfBoundsException: 'Array index out of range',
  StringIndexOutOfBoundsException: 'String index out of range',
};

/**
 * Throwable's state from its constructor's arguments, as the JDK's four
 * constructors set it (#64): (), (String message), (String message, Throwable
 * cause), and (Throwable cause), whose message is `cause.toString()` (null for
 * a null cause). `causeConstructor` says which one-argument constructor ran;
 * without it, an object is a cause and anything else a message. Of the
 * classes that have other constructors (#109), the index exceptions word an
 * index, and AssertionError takes any value, printed as String.valueOf does,
 * a Throwable as its cause too.
 */
export function throwableFromArgs(args: JavaValue[], ctx: StdlibContext, causeConstructor?: boolean, className?: string): ThrowableState {
  const state: ThrowableState = { message: javaNull(), cause: javaNull(), causeSet: false, suppressed: [] };
  // A String message is kept as it is, so getMessage() returns the same object.
  const message = (v: JavaValue) => (v.kind === 'string' || v.kind === 'null' ? v : javaString(javaValueToString(v, ctx.heap)));
  if (args.length === 1 && args[0].kind === 'primitive' && className !== undefined && className in INDEX_TEXT) {
    state.message = javaString(`${INDEX_TEXT[className]}: ${javaValueToString(args[0], ctx.heap)}`);
  } else if (args.length === 1 && className === 'AssertionError') {
    state.message = javaString(ctx.stringify ? ctx.stringify(args[0]) : javaValueToString(args[0], ctx.heap));
    const detail = args[0].kind === 'objectRef' ? ctx.heap.get(args[0].heapId) : undefined;
    if (detail && isJavaObject(detail) && detail.throwable) {
      state.cause = args[0];
      state.causeSet = true;
    }
  } else if (className === 'ParseException' && args.length === 2) {
    state.message = message(args[0]);
  } else if (args.length >= 2) {
    state.message = message(args[0]);
    state.cause = args[1];
    state.causeSet = true;
  } else if (args.length === 1) {
    if (causeConstructor ?? args[0].kind === 'objectRef') {
      state.cause = args[0];
      state.causeSet = true;
      if (args[0].kind !== 'null') state.message = javaString(ctx.stringify ? ctx.stringify(args[0]) : formatException(args[0], ctx.heap, ctx.binaryName) ?? '');
    } else {
      state.message = message(args[0]);
    }
  }
  return state;
}

/** Construct a library exception object, as its constructor with these arguments makes it (#64). */
export function newException(className: string, args: JavaValue[], ctx: StdlibContext, causeConstructor?: boolean): JavaValue {
  const heapId = ctx.allocObject(className, new Map());
  const obj = ctx.heap.get(heapId);
  if (obj && isJavaObject(obj)) {
    obj.throwable = throwableFromArgs(args, ctx, causeConstructor, className);
    if (className === 'ParseException' && args.length === 2) obj.fields.set('__errorOffset__', args[1]);
  }
  return { kind: 'objectRef', heapId, className };
}

/**
 * `ClassName` or `ClassName: message`, the format `Throwable.toString()`
 * uses, and what `System.out.println(exception)` shows: with `message`, the
 * one its getLocalizedMessage() returned (the evaluator calls a program's
 * override, #64), else the detail message. Undefined for a non-object value.
 */
export function formatException(
  ref: JavaValue,
  heap: Map<string, JavaHeapEntry>,
  binaryName: (className: string) => string = qualifiedExceptionName,
  message?: JavaValue,
): string | undefined {
  const m = message ?? throwableState(ref, heap)?.message;
  if (ref.kind !== 'objectRef' || !m) return undefined;
  // The program may have a class of a library exception's name.
  const name = (isBuiltinObject(heap.get(ref.heapId)) ? qualifiedExceptionName : binaryName)(ref.className);
  return m.kind === 'null' ? name : `${name}: ${javaValueToString(m, heap)}`;
}

/**
 * Throwable's own instance methods on a library exception, for the stdlib's
 * callers; the evaluator implements them itself, so a program's
 * getMessage() override is called where Throwable calls it.
 */
export function exceptionMethod(ref: JavaValue, method: string, ctx: StdlibContext): JavaValue | undefined {
  const state = throwableState(ref, ctx.heap);
  if (!state) return undefined;
  switch (method) {
    case 'getMessage':
    case 'getLocalizedMessage':
      return state.message;
    case 'toString':
      return javaString(formatException(ref, ctx.heap, ctx.binaryName) ?? '');
    case 'printStackTrace':
      ctx.writeStdout((formatException(ref, ctx.heap, ctx.binaryName) ?? '') + '\n');
      return javaNull();
    case 'getCause':
      return state.cause;
    // A PatternSyntaxException's parts (#66) and a DateTimeParseException's (#118), kept as hidden fields.
    case 'getDescription': case 'getIndex': case 'getPattern': case 'getParsedString': case 'getErrorIndex': {
      const obj = ref.kind === 'objectRef' ? ctx.heap.get(ref.heapId) : undefined;
      return (obj && isJavaObject(obj) && obj.fields.get(`__${method[3].toLowerCase()}${method.slice(4)}__`)) || undefined;
    }
    // Where a ParseException's text went wrong (#118); the library's own are all at its start.
    case 'getErrorOffset': return (ref.kind === 'objectRef' && (ctx.heap.get(ref.heapId) as JavaObject).fields.get('__errorOffset__')) || javaInt(0);
    case 'getClass':
      // Minimal: a stand-in object whose getName()/toString the interpreter can stringify.
      return ref;
  }
  return undefined;
}

/**
 * Is an exception of runtime class `actual` catchable by a `catch (target e)`?
 * Walks the built-in supertype chain; for user exception classes (not in the
 * table) we can't know their `extends`, so we leniently allow the common base
 * types to catch them.
 */
export function exceptionAssignable(actual: string, target: string): boolean {
  let cur: string = actual;
  while (cur) {
    if (cur === target) return true;
    cur = EXCEPTION_SUPER[cur] ?? '';
  }
  if (!(actual in EXCEPTION_SUPER)) {
    return target === 'Exception' || target === 'Throwable' || target === 'RuntimeException';
  }
  return false;
}
