import { describe, expect, it } from 'vitest';
import { serialize } from 'node:v8';
import { postOutput, receiveOutput, type PostedMessage } from '../postedOutput';
import type { ConsoleLine, ExecutionSnapshot, WorkerMessage } from '../../types/snapshot';

const step = (i: number, stdout: string[], console?: ConsoleLine[]): ExecutionSnapshot => ({
  step: i, line: i + 1, callStack: [], heap: [], stdout, ...(console ? { console } : {}),
});

/** Steps as an engine records them: each printing step a new list holding all the output so far. */
function printLoop(lines: number): WorkerMessage {
  const out: string[] = [];
  const snapshots: ExecutionSnapshot[] = [];
  let shown: string[] = [];
  for (let i = 0; i < lines; i++) {
    snapshots.push(step(snapshots.length, shown));
    out.push(`line ${i} ${'x'.repeat(60)}`);
    shown = out.slice();
  }
  snapshots.push(step(snapshots.length, shown));
  return { type: 'result', snapshots };
}

const through = (m: WorkerMessage) => receiveOutput(structuredClone(postOutput(m)));

describe('postOutput / receiveOutput (#56)', () => {
  it('gives back every step as it was', () => {
    const message = printLoop(50);
    expect(through(message)).toEqual(message);
  });

  it('posts each line once: a 2,500-line loop in under 1 MB, where every step re-sent posts ~460 MB', () => {
    const message = printLoop(2500);
    const posted = serialize(postOutput(message)).length;
    expect(posted).toBeLessThan(1e6);
    // as postMessage copied it before: every line once for each later step
    expect(serialize(message.type === 'result' ? message.snapshots.slice(-200) : []).length).toBeGreaterThan(posted);
  });

  it("gives back an unchanged step's output as the step before's own list, and every line as one string", () => {
    const message = printLoop(3);
    if (message.type !== 'result') throw new Error();
    message.snapshots.push(step(4, message.snapshots[3].stdout));
    const back = through(message);
    if (back.type !== 'result') throw new Error();
    expect(back.snapshots[4].stdout).toBe(back.snapshots[3].stdout);
    expect(back.snapshots[3].stdout[0]).toBe(back.snapshots[2].stdout[0]);
    expect(back.snapshots[0].stdout).toEqual([]);
  });

  it('keeps a line still being written as it grows, and output that changes in any way', () => {
    // print(end='') growing a line, then output that isn't the step before's plus more
    const snapshots = [step(0, ['a']), step(1, ['ab']), step(2, ['ab', 'c']), step(3, ['x']), step(4, []), step(5, ['y', 'z'])];
    const message: WorkerMessage = { type: 'result', snapshots };
    const posted = postOutput(message) as Extract<PostedMessage, { output: unknown }>;
    expect(posted.output.stdout).toEqual([[0, 'a'], [0, 'ab'], [1, 'c'], [0, 'x'], [0], [0, 'y', 'z']]);
    expect(through(message)).toEqual(message);
  });

  it('posts the console the same way, from the step that first has one, its lines objects kept', () => {
    const a: ConsoleLine = { text: 'out', stream: 'stdout' };
    const b: ConsoleLine = { text: 'err', stream: 'stderr' };
    const typed: ConsoleLine = { text: 'name? Ada', stream: 'stdout', input: [[6, 9], [9, 9]] };
    const snapshots = [step(0, ['out']), step(1, ['out'], [a, b]), step(2, ['out', 'name? Ada'], [a, b, { ...typed }]), step(3, ['out', 'name? Ada'], [a, b, { ...typed }])];
    const message: WorkerMessage = { type: 'result', snapshots };
    const posted = postOutput(message) as Extract<PostedMessage, { output: unknown }>;
    // an equal line, though another object, is kept
    expect(posted.output.console).toEqual([null, [0, a, b], [2, typed], [3]]);
    expect(posted.snapshots.every(s => s.console === undefined && s.stdout.length === 0)).toBe(true);
    const back = through(message);
    expect(back).toEqual(message);
    if (back.type !== 'result') throw new Error();
    expect(back.snapshots[3].console).toBe(back.snapshots[2].console);
    expect(back.snapshots[0].console).toBeUndefined();
  });

  it('leaves a message without steps, an error, and a message posted without output as they are', () => {
    const error: WorkerMessage = { type: 'error', message: 'timed out' };
    expect(postOutput(error)).toBe(error);
    expect(receiveOutput(error)).toBe(error);
    const empty: WorkerMessage = { type: 'result', snapshots: [], error: { kind: 'compile', message: 'x' } };
    expect(postOutput(empty)).toBe(empty);
    const plain: WorkerMessage = { type: 'result', snapshots: [step(0, ['a'])] };
    expect(receiveOutput(plain)).toBe(plain);
    const withError: WorkerMessage = { type: 'result', snapshots: [step(0, ['a'])], error: { kind: 'limit', message: 'stopped' } };
    expect(through(withError)).toEqual(withError);
  });

  it("refuses output that doesn't match the steps", () => {
    const posted = postOutput(printLoop(2)) as Extract<PostedMessage, { output: unknown }>;
    posted.output.stdout.pop();
    expect(() => receiveOutput(posted)).toThrow(/output doesn't match its steps/);
  });
});
