/**
 * The dispatcher (src/engine/executor.ts): how an engine's reply lands in the
 * store. A run that stopped early keeps its steps and its error (#7).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { ExecutionSnapshot, WorkerMessage } from '../../types/snapshot';

let reply: WorkerMessage | Error = { type: 'result', snapshots: [] };
/** When set, execute() waits for the test to answer it: (source) => a promise the test resolves. */
let pending: ((source: string) => Promise<WorkerMessage>) | null = null;
const executed: string[] = [];
/** When set, each request for the engine waits here until the test lets it go: its code is still loading. */
let loading: (() => void)[] | null = null;

vi.mock('../../engines/registry', () => ({
  getEngine: async () => {
    const waiting = loading;
    if (waiting) await new Promise<void>(resolve => waiting.push(resolve));
    return {
      execute: async (source: string) => {
        executed.push(source);
        if (pending) return pending(source);
        if (reply instanceof Error) throw reply;
        return reply;
      },
    };
  },
}));

const { runCode } = await import('../executor');
const { useStore } = await import('../../store/useStore');

function step(line: number): ExecutionSnapshot {
  return { step: line - 1, line, callStack: [{ name: 'main', variables: [] }], heap: [], stdout: [] };
}

describe('runCode', () => {
  beforeEach(() => {
    useStore.getState().reset();
    pending = null;
    loading = null;
    executed.length = 0;
  });

  /** execute() calls the test answers by hand, by source. */
  function heldRuns() {
    const answers = new Map<string, (m: WorkerMessage) => void>();
    pending = source => new Promise(resolve => answers.set(source, resolve));
    return (source: string, message: WorkerMessage) => answers.get(source)!(message);
  }

  it('does nothing when asked again while a run is in progress (#58)', async () => {
    const answer = heldRuns();
    const first = runCode('first');
    const second = runCode('second');
    await second;
    await Promise.resolve();
    expect(executed).toEqual(['first']);
    answer('first', { type: 'result', snapshots: [step(1)] });
    await first;
    expect(useStore.getState().snapshots).toHaveLength(1);
    expect(useStore.getState().isRunning).toBe(false);
  });

  it("drops a reply whose run the store left behind: an example loaded meanwhile, then a newer run (#58)", async () => {
    const answer = heldRuns();
    const slow = runCode('slow');
    await Promise.resolve();
    useStore.getState().reset(); // another example loaded while it ran
    const fast = runCode('fast');
    await Promise.resolve();
    answer('fast', { type: 'result', snapshots: [step(1), step(2)] });
    await fast;
    answer('slow', { type: 'result', snapshots: [step(1), step(2), step(3)], error: { kind: 'limit', message: 'slow' } });
    await slow;
    const state = useStore.getState();
    expect(state.snapshots).toHaveLength(2);
    expect(state.error).toBeNull();
    expect(state.isRunning).toBe(false);
  });

  it('drops the reply of a run the store was reset under, with no run after it', async () => {
    const answer = heldRuns();
    const run = runCode('code');
    await Promise.resolve();
    useStore.getState().reset();
    answer('code', { type: 'result', snapshots: [step(1)] });
    await run;
    expect(useStore.getState().snapshots).toHaveLength(0);
    expect(useStore.getState().error).toBeNull();
  });

  it("drops the reply of a run whose code was edited meanwhile, and runs the new code (#122)", async () => {
    const answer = heldRuns();
    const old = runCode('old');
    await Promise.resolve();
    useStore.getState().editCode('new');
    expect(useStore.getState().isRunning).toBe(false); // Visualize is there again
    const next = runCode(useStore.getState().code);
    await Promise.resolve();
    answer('old', { type: 'result', snapshots: [step(1), step(2), step(3)] });
    await old;
    expect(useStore.getState().snapshots).toHaveLength(0);
    expect(useStore.getState().isRunning).toBe(true);
    answer('new', { type: 'result', snapshots: [step(1)] });
    await next;
    expect(executed).toEqual(['old', 'new']);
    expect(useStore.getState().snapshots).toHaveLength(1);
  });

  it.fails('never starts a run left behind while the engine was loading, whichever load ends first (#162)', async () => {
    reply = { type: 'result', snapshots: [step(1)] };
    loading = [];
    const old = runCode('old');
    useStore.getState().editCode('new');
    const next = runCode('new');
    expect(loading).toHaveLength(2);
    loading[1]();
    await next;
    loading[0]();
    await old;
    expect(useStore.getState().snapshots).toHaveLength(1);
    expect(executed).toEqual(['new']);
  });

  it('stores the steps of a run that finished', async () => {
    reply = { type: 'result', snapshots: [step(1), step(2)] };
    await runCode('code');
    const state = useStore.getState();
    expect(state.snapshots).toHaveLength(2);
    expect(state.error).toBeNull();
    expect(state.isRunning).toBe(false);
  });

  it('keeps both the steps and the error of a run that stopped early', async () => {
    reply = {
      type: 'result',
      snapshots: [step(1), step(2), step(3)],
      error: { kind: 'exception', message: 'java.lang.ArithmeticException: / by zero', line: 3, stderr: 'Exception in thread "main" …' },
    };
    await runCode('code');
    const state = useStore.getState();
    expect(state.snapshots).toHaveLength(3);
    expect(state.error).toEqual(reply.error);
  });

  it('shows the error of a run that stopped before its first step', async () => {
    reply = { type: 'result', snapshots: [], error: { kind: 'error', message: "Enums aren't supported in JavaTutor yet", line: 2 } };
    await runCode('code');
    expect(useStore.getState().snapshots).toHaveLength(0);
    expect(useStore.getState().error).toEqual({ kind: 'error', message: "Enums aren't supported in JavaTutor yet", line: 2 });
  });

  it('explains a run with no steps and no error', async () => {
    reply = { type: 'result', snapshots: [] };
    await runCode('code');
    expect(useStore.getState().error?.message).toMatch(/^No execution steps were captured/);
  });

  it('shows a program that does not compile: no steps, every error kept (#23)', async () => {
    const error = { kind: 'compile' as const, message: "';' expected", line: 3, lines: [3, 5], stderr: "Main.java:3: error: ';' expected\n…\n2 errors" };
    reply = { type: 'result', snapshots: [], error };
    await runCode('code');
    expect(useStore.getState().snapshots).toHaveLength(0);
    expect(useStore.getState().error).toEqual(error);
  });

  it('shows a failure before anything ran, such as a parse error', async () => {
    reply = { type: 'error', message: "Syntax error: expected ';' but found 'System'", line: 3 };
    await runCode('code');
    expect(useStore.getState().snapshots).toHaveLength(0);
    expect(useStore.getState().error).toEqual({ message: "Syntax error: expected ';' but found 'System'", line: 3 });
  });

  it('shows an engine that fails to load or run', async () => {
    reply = new Error('Python engine took too long to load.');
    await runCode('code');
    expect(useStore.getState().error).toEqual({ message: 'Python engine took too long to load.' });
    expect(useStore.getState().isRunning).toBe(false);
  });
});
