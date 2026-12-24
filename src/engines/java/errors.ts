/**
 * Errors the Java engine raises while running a program.
 */

/**
 * A problem the interpreter reports and stops on: an unsupported feature, an
 * undefined name, the step limit. When the message is `ClassName: detail` for
 * a known exception class, `try`/`catch` can catch it as that Java exception.
 */
export class InterpreterError extends Error {
  line: number;
  /** The message without its "Line N: " prefix. */
  reason: string;
  constructor(message: string, line: number) {
    super(line > 0 ? `Line ${line}: ${message}` : message);
    this.line = line;
    this.reason = message;
  }
}

/**
 * A Java exception raised by the runtime itself rather than by a `throw`, such
 * as the NullPointerException from reading a field through null. It is
 * catchable like a thrown exception, and reported like one when uncaught.
 */
export class JavaRuntimeError extends InterpreterError {
  className: string;
  detail: string;
  constructor(className: string, detail: string, line: number) {
    super(`${className}: ${detail}`, line);
    this.className = className;
    this.detail = detail;
  }
}

/**
 * The longest String and array a program can make here (#155), past which it
 * gets Java's OutOfMemoryError, as a JVM with a small heap gives it: a value
 * JavaScript couldn't hold would end the whole engine, and every step with it.
 */
export const MAX_STRING_LENGTH = 2 ** 27;
export const MAX_ARRAY_LENGTH = 2 ** 25;

export function outOfMemory(detail = 'Java heap space'): JavaRuntimeError {
  return new JavaRuntimeError('OutOfMemoryError', detail, 0);
}

/**
 * A NullPointerException with a message in the style of Java's helpful NPE
 * messages, e.g. `Cannot read field "val" because "n.next" is null`.
 */
export function nullPointer(detail: string, line: number): JavaRuntimeError {
  return new JavaRuntimeError('NullPointerException', detail, line);
}

/**
 * A Java construct the interpreter can't run yet, such as a lambda or an enum.
 * The interpreter raises this instead of guessing, so a program is either run
 * correctly or stopped with a message that names the construct and the line:
 * `Line 12: Lambda expressions aren't supported in JavaTutor yet`.
 *
 * `construct` is a noun phrase. It is plural unless `singular` is set, which
 * picks "isn't" over "aren't".
 */
export class UnsupportedFeatureError extends InterpreterError {
  construct: string;
  constructor(construct: string, line: number, singular = false) {
    super(`${construct} ${singular ? "isn't" : "aren't"} supported in JavaTutor yet`, line);
    this.construct = construct;
  }
}
