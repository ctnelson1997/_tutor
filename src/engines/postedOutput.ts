import type { ConsoleLine, ExecutionSnapshot, WorkerMessage } from '../types/snapshot';

/**
 * A step's output as a worker posts it (#56): the first `keep` lines of the
 * step before's (its stdout, or its console), then the lines added.
 */
export type OutputChange<T> = [keep: number, ...added: T[]];

/** Each step's stdout and console as changes from the step before, aligned with the steps. */
export interface PostedOutput {
  stdout: OutputChange<string>[];
  /** null for a step without a console; absent when no step has one. */
  console?: (OutputChange<ConsoleLine> | null)[];
}

/** What a worker posts: a result's steps without their output, and the output once, in `output`. */
export type PostedMessage = WorkerMessage | (Extract<WorkerMessage, { type: 'result' }> & { output: PostedOutput });

/** A posted step's stdout: one empty list, which the structured clone writes once. */
const NO_LINES: string[] = [];

function sameLine(a: ConsoleLine, b: ConsoleLine): boolean {
  if (a === b) return true;
  if (a.text !== b.text || a.stream !== b.stream) return false;
  const x = a.input, y = b.input;
  if (!x || !y) return !x && !y;
  return x.length === y.length && x.every((r, i) => r[0] === y[i][0] && r[1] === y[i][1]);
}

/** `next` as a change from `prev`: their common start kept, the rest added. */
function change<T>(prev: readonly T[], next: readonly T[], same: (a: T, b: T) => boolean): OutputChange<T> {
  const n = Math.min(prev.length, next.length);
  let keep = 0;
  if (prev === next) keep = n;
  else while (keep < n && same(prev[keep], next[keep])) keep++;
  const posted: OutputChange<T> = [keep];
  for (let i = keep; i < next.length; i++) posted.push(next[i]);
  return posted;
}

/** The lines a change gives: the step before's own list when it changes nothing, so unchanged steps share it. */
function applyChange<T>(prev: T[], posted: OutputChange<T>): T[] {
  const keep = posted[0];
  if (keep === prev.length && posted.length === 1) return prev;
  const lines = prev.slice(0, keep);
  for (let i = 1; i < posted.length; i++) lines.push(posted[i] as T);
  return lines;
}

/**
 * The reply as a worker posts it (#56). A step's stdout holds all the output
 * so far, and postMessage's structured clone shares objects but copies a
 * string every time it appears: a 2,500-line print loop posted ~230 MB, every
 * line once for each later step. Posted this way, each line crosses once.
 */
export function postOutput(message: WorkerMessage): PostedMessage {
  if (message.type !== 'result' || message.snapshots.length === 0) return message;
  const stdout: OutputChange<string>[] = [];
  const consoles: (OutputChange<ConsoleLine> | null)[] = [];
  let anyConsole = false;
  let prevStdout: readonly string[] = [];
  let prevConsole: readonly ConsoleLine[] = [];
  const snapshots = message.snapshots.map((snap): ExecutionSnapshot => {
    stdout.push(change(prevStdout, snap.stdout, (a, b) => a === b));
    prevStdout = snap.stdout;
    if (snap.console) {
      anyConsole = true;
      consoles.push(change(prevConsole, snap.console, sameLine));
      prevConsole = snap.console;
    } else {
      consoles.push(null);
      prevConsole = [];
    }
    const posted: ExecutionSnapshot = { ...snap, stdout: NO_LINES };
    delete posted.console;
    return posted;
  });
  return { ...message, snapshots, output: anyConsole ? { stdout, console: consoles } : { stdout } };
}

/**
 * The reply a worker posted, its steps' output rebuilt: each step's stdout and
 * console a list again, unchanged ones the step before's own list, and every
 * line one string or object however many steps show it. A message without
 * `output` is returned as it is.
 */
export function receiveOutput(message: PostedMessage): WorkerMessage {
  if (message.type !== 'result' || !('output' in message) || !message.output) return message;
  const { output, ...result } = message;
  if (output.stdout.length !== result.snapshots.length) throw new Error("The engine's reply is damaged: its output doesn't match its steps");
  let stdout: string[] = [];
  let consoleLines: ConsoleLine[] = [];
  const snapshots = result.snapshots.map((snap, i): ExecutionSnapshot => {
    stdout = applyChange(stdout, output.stdout[i]);
    const posted = output.console?.[i];
    if (!posted) {
      consoleLines = [];
      return { ...snap, stdout };
    }
    consoleLines = applyChange(consoleLines, posted);
    return { ...snap, stdout, console: consoleLines };
  });
  return { ...result, snapshots };
}
