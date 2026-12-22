/**
 * The Python executor's side of the persistent worker (#58), against a fake
 * worker: one program at a time, and each run takes only the reply with its
 * own id, so overlapping requests can't take each other's results.
 */
import { describe, expect, it, vi } from 'vitest';
import type { WorkerMessage } from '../../../types/snapshot';

const fake = vi.hoisted(() => {
  type Listener = (e: { data: unknown }) => void;
  class FakeWorker {
    static all: FakeWorker[] = [];
    onmessage: Listener | null = null;
    onerror: ((e: unknown) => void) | null = null;
    runs: { id: number; source: string }[] = [];
    terminated = false;
    private listeners = new Set<Listener>();
    constructor() {
      FakeWorker.all.push(this);
    }
    addEventListener(_type: string, listener: Listener) {
      this.listeners.add(listener);
    }
    removeEventListener(_type: string, listener: Listener) {
      this.listeners.delete(listener);
    }
    terminate() {
      this.terminated = true;
    }
    postMessage(msg: { type: string; id: number; source: string }) {
      if (msg.type === 'init') queueMicrotask(() => this.emit({ type: 'ready' }));
      if (msg.type === 'run') this.runs.push({ id: msg.id, source: msg.source });
    }
    emit(data: unknown) {
      this.onmessage?.({ data });
      for (const listener of [...this.listeners]) listener({ data });
    }
  }
  return { FakeWorker };
});

vi.mock('../worker.ts?worker&inline', () => ({ default: fake.FakeWorker }));

const { execute } = await import('../executor');
const result = (source: string): WorkerMessage => ({ type: 'result', snapshots: [{ step: 0, line: 1, callStack: [], heap: [], stdout: [source] }] });
const settle = () => new Promise(r => setTimeout(r, 0));

describe('the Python executor (#58)', () => {
  it('runs one program at a time, each taking only the reply with its id', async () => {
    const first = execute('first');
    await settle();
    const second = execute('second');
    await settle();
    const worker = fake.FakeWorker.all[0];
    // the second waits for the first
    expect(worker.runs.map(r => r.source)).toEqual(['first']);
    const [run1] = worker.runs;
    // an earlier run's reply, or a stray message, is no one's
    worker.emit({ type: 'reply', id: run1.id + 100, message: result('stray') });
    worker.emit({ type: 'ready' });
    worker.emit({ type: 'reply', id: run1.id, message: result('first') });
    expect(await first).toEqual(result('first'));
    await settle();
    expect(worker.runs.map(r => r.source)).toEqual(['first', 'second']);
    worker.emit({ type: 'reply', id: worker.runs[1].id, message: result('second') });
    expect(await second).toEqual(result('second'));
  });

  it("never starts a run left before its turn: code edited while another program runs, or Pyodide loads (#122)", async () => {
    const worker = fake.FakeWorker.all[0];
    const before = worker.runs.length;
    const running = execute('running');
    await settle();
    const edited = execute('edited');
    const again = execute('edited again');
    worker.emit({ type: 'reply', id: worker.runs.at(-1)!.id, message: result('running') });
    expect(await running).toEqual(result('running'));
    expect((await edited).type).toBe('error');
    await settle();
    expect(worker.runs.slice(before).map(r => r.source)).toEqual(['running', 'edited again']);
    worker.emit({ type: 'reply', id: worker.runs.at(-1)!.id, message: result('edited again') });
    expect(await again).toEqual(result('edited again'));
  });

  it("keeps the worker when a run's reply is an error (the init handler doesn't take it)", async () => {
    const run = execute('x');
    await settle();
    const worker = fake.FakeWorker.all[0];
    const { id } = worker.runs.at(-1)!;
    worker.emit({ type: 'reply', id, message: { type: 'error', message: 'Python engine not loaded yet.' } });
    expect(await run).toEqual({ type: 'error', message: 'Python engine not loaded yet.' });
    expect(worker.terminated).toBe(false);
    expect(fake.FakeWorker.all).toHaveLength(1);
  });
});
