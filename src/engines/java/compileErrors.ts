/**
 * Compile errors as javac reports them (#23): the listing it prints for a
 * program that doesn't compile. Syntax errors come from syntax.ts, the others
 * from the binder.
 */

import type { RunError } from '../../types/snapshot';

/** A compile error: javac's message (its first line is the error, the rest details such as `  symbol:   variable z`) and where its caret goes, 1-based. */
export interface CompileError {
  message: string;
  line: number;
  column: number;
  /** javac simplified it (an argument mismatch reported as the argument's own error), so the listing ends with its note. */
  simplified?: boolean;
}

/** javac stops listing errors after this many (its -Xmaxerrs default). */
const MAX_ERRORS = 100;

/**
 * javac's listing: each error as `Main.java:3: error: ';' expected`, the
 * source line, a caret under its column and the message's other lines, then
 * `1 error` or `N errors`.
 */
export function javacListing(errors: CompileError[], source: string, file: string, unchecked = false): string {
  const lines = source.split(/\r?\n/);
  const out: string[] = [];
  for (const e of errors.slice(0, MAX_ERRORS)) {
    const [first, ...details] = e.message.split('\n');
    const text = lines[e.line - 1] ?? '';
    const pad = text.slice(0, Math.max(0, e.column - 1)).replace(/[^\t]/g, ' ');
    out.push(`${file}:${e.line}: error: ${first}`, text, `${pad}^`, ...details);
  }
  const shown = Math.min(errors.length, MAX_ERRORS);
  // javac's notes of the warnings it deferred (#74), before the one of simplified messages.
  if (unchecked) out.push(`Note: ${file} uses unchecked or unsafe operations.`, 'Note: Recompile with -Xlint:unchecked for details.');
  if (errors.slice(0, MAX_ERRORS).some(e => e.simplified)) out.push('Note: Some messages have been simplified; recompile with -Xdiags:verbose to get full output');
  out.push(shown === 1 ? '1 error' : `${shown} errors`);
  if (errors.length > MAX_ERRORS) {
    out.push(`only showing the first ${MAX_ERRORS} errors, of ${errors.length} total; use -Xmaxerrs if you would like to see more`);
  }
  return out.join('\n');
}

/** How a program that doesn't compile ends: its first error, the line of each one, and javac's listing for the console. */
export function compileFailure(errors: CompileError[], source: string, file = javaFileName(source), unchecked = false): RunError {
  return {
    kind: 'compile',
    message: errors[0].message,
    line: errors[0].line,
    lines: errors.slice(0, MAX_ERRORS).map(e => e.line),
    stderr: javacListing(errors, source, file, unchecked),
  };
}

/** The file javac would want the source saved as: after its public class, else its first class (Main.java). */
export function javaFileName(source: string): string {
  const name = /\bpublic\s+(?:(?:final|abstract|sealed|strictfp)\s+)*(?:class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/.exec(source)
    ?? /\b(?:class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/.exec(source);
  return `${name?.[1] ?? 'Main'}.java`;
}
