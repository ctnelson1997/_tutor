/**
 * Runs a program as JSTutor's worker does, but synchronously, in a `vm`
 * context (for the pipeline and behavior-comparison suites): the runtime
 * first, then the instrumented program as a script of its own (#87), and the
 * reply as the worker builds it once the script has run. The event loop
 * (timers, promise callbacks) isn't run: tests of asynchronous code use the
 * worker (`runJsTutor`).
 */
import { createContext, runInContext } from 'node:vm';
import { instrument } from '../instrumenter';
import { getRuntimeCode } from '../runtime';
import type { WorkerMessage } from '../../../types/snapshot';
import type { PostedMessage } from '../../postedOutput';

interface RuntimeApi {
  runResult: (...err: unknown[]) => WorkerMessage;
  /** The reply as the worker posts it, each line of output once (#56). */
  postable: (reply: WorkerMessage) => PostedMessage;
}

export function runInVm(source: string, sandbox: Record<string, unknown> = {}, timeout?: number): WorkerMessage {
  return runWithRuntime(source, sandbox, timeout).reply;
}

/** The reply, and as the worker posts it (the runtime's postable, #56). */
export function postedInVm(source: string, sandbox: Record<string, unknown> = {}): { reply: WorkerMessage; posted: PostedMessage } {
  const { reply, runtime } = runWithRuntime(source, sandbox);
  return { reply, posted: runtime.postable(reply) };
}

function runWithRuntime(source: string, sandbox: Record<string, unknown>, timeout?: number): { reply: WorkerMessage; runtime: RuntimeApi } {
  const program = instrument(source);
  const ctx = createContext(sandbox);
  const runtime = runInContext(getRuntimeCode(), ctx, { filename: 'runtime.js' }) as RuntimeApi;
  try {
    runInContext(program, ctx, { filename: 'main.js', timeout });
  } catch (err) {
    return { reply: runtime.runResult(err), runtime };
  }
  return { reply: runtime.runResult(), runtime };
}
