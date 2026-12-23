/**
 * Python Engine Executor
 *
 * Manages a persistent Pyodide Web Worker. The worker is created eagerly
 * at module load time (when the py engine is imported) so that Pyodide's
 * ~12 MB WASM download starts immediately rather than on first
 * "Visualize" click. If execution times out (infinite loop), the worker
 * is terminated and recreated on the next run.
 */

import { getTracerCode } from './tracer';
import { TIMEOUT_REPLY, WORKER_TIMEOUT } from './run';
import type { WorkerMessage } from '../../types/snapshot';
import type { EngineExecuteOptions } from '../../types/engine';
import { receiveOutput, type PostedMessage } from '../postedOutput';
import PyWorker from './worker.ts?worker&inline';
const INIT_TIMEOUT = 30_000; // Pyodide download can take a while

let worker: Worker | null = null;
let readyPromise: Promise<void> | null = null;
const tracerCode = getTracerCode();

function createWorker(): Promise<void> {
  return new Promise((resolve, reject) => {
    const w = new PyWorker();
    worker = w;

    // Timeout for Pyodide initialization (download + compile WASM)
    const initTimeout = setTimeout(() => {
      w.terminate();
      worker = null;
      readyPromise = null;
      reject(new Error('Python engine took too long to load. Please check your network connection and try again.'));
    }, INIT_TIMEOUT);

    w.onmessage = (e: MessageEvent) => {
      if (e.data.type === 'ready') {
        clearTimeout(initTimeout);
        resolve();
      } else if (e.data.type === 'error') {
        clearTimeout(initTimeout);
        w.terminate();
        worker = null;
        readyPromise = null;
        reject(new Error(e.data.message));
      }
    };

    w.onerror = (e: ErrorEvent) => {
      clearTimeout(initTimeout);
      w.terminate();
      worker = null;
      readyPromise = null;
      reject(new Error(e.message || 'Failed to create Python worker.'));
    };

    w.postMessage({ type: 'init', tracerCode });
  });
}

async function ensureWorker(): Promise<void> {
  if (worker && readyPromise) {
    await readyPromise;
    return;
  }
  readyPromise = createWorker();
  await readyPromise;
}

/** The worker's reply to a run: the run's id, and its result (#58). */
interface RunReply {
  type: 'reply';
  id: number;
  message: PostedMessage;
}

let lastRunId = 0;
/** The runs asked for, one after another: the one worker runs one program at a time (#58). */
let queue: Promise<unknown> = Promise.resolve();
/** The latest run asked for. */
let latest = 0;
/** The reply of a run that never started, which no one waits for. */
const SKIPPED: WorkerMessage = { type: 'error', message: 'Another run was asked for before this one started.' };

/**
 * Execute user Python code through the Pyodide tracing pipeline, input()
 * reading `options.stdin`. Returns the raw WorkerMessage (snapshots or error).
 * A run asked for while another is in progress waits for it, and each run
 * takes only the reply with its own id. A run is asked for only once the
 * student has left the one before (an edit, another example), so one that
 * hasn't started by then never does (#122): code edited while Pyodide still
 * loads doesn't keep the new code waiting.
 */
export function execute(source: string, options?: EngineExecuteOptions): Promise<WorkerMessage> {
  const asked = ++latest;
  const result = queue.then(() => runOnce(source, options, () => asked !== latest));
  queue = result.catch(() => {});
  return result;
}

async function runOnce(source: string, options: EngineExecuteOptions | undefined, abandoned: () => boolean): Promise<WorkerMessage> {
  try {
    await ensureWorker();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { type: 'error', message };
  }
  if (abandoned()) return SKIPPED;

  return new Promise((resolve) => {
    if (!worker) {
      resolve({ type: 'error', message: 'Python engine not available.' });
      return;
    }

    const timeout = setTimeout(() => {
      worker?.terminate();
      worker = null;
      readyPromise = null;
      resolve(TIMEOUT_REPLY);
    }, WORKER_TIMEOUT);

    const id = ++lastRunId;
    const onMessage = (e: MessageEvent<RunReply | { type: string }>) => {
      // only this run's reply: not 'ready', nor an earlier run's
      const data = e.data as RunReply;
      if (data?.type !== 'reply' || data.id !== id) return;

      clearTimeout(timeout);
      worker!.removeEventListener('message', onMessage);
      resolve(receiveOutput(data.message));
    };

    worker.addEventListener('message', onMessage);

    worker.onerror = (e: ErrorEvent) => {
      clearTimeout(timeout);
      worker?.terminate();
      worker = null;
      readyPromise = null;
      resolve({
        type: 'error',
        message: e.message || 'An unknown error occurred in the Python worker.',
      });
    };

    worker.postMessage({ type: 'run', id, source, stdin: options?.stdin ?? '' });
  });
}

// Start loading Pyodide immediately when this module is imported
// (at page load for the py build target). The download runs in the
// background so it's ready (or nearly ready) by the time the user
// clicks "Visualize". Failures are silently ignored here — ensureWorker()
// will surface them when execute() is actually called.
ensureWorker().catch(() => {});
