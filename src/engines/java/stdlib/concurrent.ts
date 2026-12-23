/**
 * java.util.concurrent's classes and Thread as objects (#118): how each is
 * made, prints and is drawn. What their methods do, waiting for other
 * threads among it, is in eval/threads.ts, which runs the threads.
 */

import { type JavaObject, type JavaObjectRef, type JavaValue, identityHash, javaBool, javaInt, javaLong, javaNull, javaString, javaValueToNumber, javaValueToString } from '../types';
import { type StdlibContext, StdlibError } from './context';
import { type TextContext, defineClass, defineEnum, makeObject, objectOfClass } from './registry';

export const THREAD_STATES = ['NEW', 'RUNNABLE', 'BLOCKED', 'WAITING', 'TIMED_WAITING', 'TERMINATED'] as const;
export type ThreadState = typeof THREAD_STATES[number];

/** A Thread object's own state. */
export interface ThreadInfo {
  name: string;
  id: number;
  /** The Runnable it was given. */
  target?: JavaValue;
  state: ThreadState;
  daemon: boolean;
  priority: number;
  interrupted: boolean;
  virtual?: boolean;
  /** Its setUncaughtExceptionHandler(). */
  handler?: JavaValue;
}

/** A task's result, or what became of it. */
export interface FutureInfo {
  state: 'new' | 'running' | 'done' | 'failed' | 'cancelled';
  /** The Callable or Runnable, and the method it is run by. */
  target: JavaValue;
  method: 'call' | 'run';
  /** Its result: for a Runnable, the one given with it, or null. */
  value: JavaValue;
  error?: JavaValue;
  runner?: ThreadInfo;
}

export interface PoolInfo {
  /** Its threads' names, without the number. */
  prefix: string;
  /** As many threads as it starts before tasks wait in its queue. */
  size: number;
  /** Starts another thread when none is idle, and lets an idle one go after a minute (newCachedThreadPool). */
  cached: boolean;
  daemon: boolean;
  /** Tasks nobody has started: a FutureTask, or a Runnable given to execute(). */
  queue: JavaValue[];
  /** Threads it has started, those it has, and how many of them have no task. */
  started: number;
  threads: number;
  idle: number;
  completed: number;
  shutdown: boolean;
}

/** A lock's owner (a ThreadInfo) and how many times it holds it. */
export interface LockInfo { owner?: ThreadInfo; holds: number }

const counters = (ctx: StdlibContext) => (ctx.threadCounts ??= { unnamed: 0, id: 20, pools: 0, forkJoinPools: 0, virtual: 0 });
export const threadInfo = (name: string, ctx: StdlibContext, more: Partial<ThreadInfo> = {}): ThreadInfo =>
  ({ name, id: ++counters(ctx).id, state: 'NEW', daemon: false, priority: 5, interrupted: false, ...more });

/** A virtual thread. Java starts two threads of its own with the first, a ForkJoinPool's, which take a number each. */
export function virtualThread(ctx: StdlibContext, target?: JavaValue): ThreadInfo {
  const counts = counters(ctx), info = threadInfo('', ctx, { target, daemon: true, virtual: true });
  if (!counts.virtual++) {
    counts.id += 2;
    counts.forkJoinPools++;
  }
  return info;
}

/** A Thread's drawn properties, of the program's subclasses too. */
export function threadProperties(info: ThreadInfo): [string, JavaValue][] {
  return [['name', javaString(info.name)], ['state', javaString(info.state)], ...(info.target ? [['target', info.target] as [string, JavaValue]] : []), ...(info.daemon ? [['daemon', javaBool(true)] as [string, JavaValue]] : [])];
}

const threadText = (t: ThreadInfo) => (t.virtual
  ? `VirtualThread[#${t.id}${t.name && `,${t.name}`}]/${t.state === 'RUNNABLE' ? 'runnable@ForkJoinPool-1-worker-1' : t.state.toLowerCase()}`
  : `Thread[#${t.id},${t.name},${t.priority},${t.state === 'TERMINATED' ? '' : 'main'}]`);

defineClass('Thread', {
  package: 'java.lang',
  supertypes: ['Runnable'],
  create(args, ctx) {
    const named = args.find(a => a.kind === 'string') as { value: string } | undefined;
    // new Thread(runnable, null): a thread has a name.
    if (args.length === 2 && !named) throw new StdlibError("NullPointerException: 'name' is null");
    const target = args[0]?.kind === 'string' || args[0]?.kind === 'null' ? undefined : args[0];
    return makeObject('Thread', threadInfo(named?.value ?? `Thread-${counters(ctx).unnamed++}`, ctx, { target }), ctx);
  },
  constants: { MIN_PRIORITY: () => javaInt(1), NORM_PRIORITY: () => javaInt(5), MAX_PRIORITY: () => javaInt(10) },
  text: obj => threadText(obj.native as ThreadInfo),
  draw: obj => threadProperties(obj.native as ThreadInfo),
});
defineEnum('State', THREAD_STATES, { package: 'java.lang' });

/** A task's Runnable or Callable as an object prints: `Main$$Lambda@…`. */
const shown = (v: JavaValue, ctx: TextContext) => ctx.stringify?.(v) ?? javaValueToString(v, ctx.heap);
export function futureState(f: FutureInfo, ctx: TextContext): string {
  switch (f.state) {
    case 'done': return 'Completed normally';
    case 'failed': return `Completed exceptionally: ${shown(f.error!, ctx)}`;
    case 'cancelled': return 'Cancelled';
    default: return `Not completed, task = ${shown(f.target, ctx)}`;
  }
}

/** An object's name and identity hash, then its state in brackets. */
const withState = (name: string, state: (obj: JavaObject, ctx: TextContext) => string) => ({
  text: (obj: JavaObject, ctx: TextContext, ref: JavaObjectRef): string => `${name}@${identityHash(ref.heapId)}[${state(obj, ctx)}]`,
});

export const newFuture = (target: JavaValue, method: 'call' | 'run', value: JavaValue, ctx: StdlibContext): JavaObjectRef =>
  makeObject('FutureTask', { state: 'new', target, method, value } satisfies FutureInfo, ctx);

defineClass('FutureTask', {
  package: 'java.util.concurrent',
  supertypes: ['RunnableFuture', 'Future', 'Runnable'],
  // (Callable), or (Runnable, result).
  create: (args, ctx) => {
    if (args[0].kind === 'null') throw new StdlibError('NullPointerException');
    return newFuture(args[0], args.length === 2 ? 'run' : 'call', args[1] ?? javaNull(), ctx);
  },
  ...withState('java.util.concurrent.FutureTask', (obj, ctx) => futureState(obj.native as FutureInfo, ctx)),
  draw(obj) {
    const f = obj.native as FutureInfo;
    return [['state', javaString({ new: 'waiting', running: 'running', done: 'done', failed: 'failed', cancelled: 'cancelled' }[f.state])],
      ...(f.state === 'done' ? [['result', f.value] as [string, JavaValue]] : f.state === 'failed' ? [['exception', f.error!] as [string, JavaValue]] : [])];
  },
});

export const isTerminated = (p: PoolInfo) => p.shutdown && p.threads === 0 && p.queue.length === 0;
function pool(name: string, size: number, more: Partial<PoolInfo>, ctx: StdlibContext): JavaObjectRef {
  // One that can't be made has taken a number too.
  const prefix = more.prefix ?? `pool-${++counters(ctx).pools}-thread-`;
  if (size < 1) throw new StdlibError('IllegalArgumentException');
  return makeObject(name, { size, cached: false, daemon: false, queue: [], started: 0, threads: 0, idle: 0, completed: 0, shutdown: false, ...more, prefix } satisfies PoolInfo, ctx);
}
const POOL = {
  package: 'java.util.concurrent',
  supertypes: ['AbstractExecutorService', 'ExecutorService', 'Executor', 'AutoCloseable'],
  draw(obj: JavaObject): [string, JavaValue][] {
    const p = obj.native as PoolInfo;
    return [['threads', javaInt(p.threads)], ['running', javaInt(p.threads - p.idle)], ['waiting tasks', javaInt(p.queue.length)], ['completed tasks', javaInt(p.completed)],
      ...(p.shutdown ? [['shut down', javaBool(true)] as [string, JavaValue]] : [])];
  },
};
defineClass('ThreadPoolExecutor', {
  ...POOL,
  ...withState('java.util.concurrent.ThreadPoolExecutor', obj => {
    const p = obj.native as PoolInfo;
    return `${isTerminated(p) ? 'Terminated' : p.shutdown ? 'Shutting down' : 'Running'}, pool size = ${p.threads}, active threads = ${p.threads - p.idle}, queued tasks = ${p.queue.length}, completed tasks = ${p.completed}`;
  }),
});
defineClass('ForkJoinPool', POOL);
defineClass('ThreadPerTaskExecutor', POOL);
defineClass('Executors', {
  package: 'java.util.concurrent',
  statics: {
    newFixedThreadPool: ([n], ctx) => pool('ThreadPoolExecutor', javaValueToNumber(n), {}, ctx),
    newSingleThreadExecutor: (_args, ctx) => pool('ThreadPoolExecutor', 1, {}, ctx),
    newCachedThreadPool: (_args, ctx) => pool('ThreadPoolExecutor', Infinity, { cached: true }, ctx),
    newWorkStealingPool: ([n], ctx) => pool('ForkJoinPool', n ? javaValueToNumber(n) : PROCESSORS, { prefix: `ForkJoinPool-${++counters(ctx).forkJoinPools}-worker-`, daemon: true }, ctx),
    newVirtualThreadPerTaskExecutor: (_args, ctx) => pool('ThreadPerTaskExecutor', Infinity, { prefix: '', daemon: true }, ctx),
  },
});

/** How many processors a program is told it has. */
const PROCESSORS = 4;
defineClass('Runtime', {
  package: 'java.lang',
  statics: { getRuntime: (_args, ctx) => (ctx.runtime ??= makeObject('Runtime', undefined, ctx)) },
  call: (_self, method) => (method === 'availableProcessors' ? javaInt(PROCESSORS) : undefined),
});

// ── TimeUnit ──

export const TIME_UNITS = ['NANOSECONDS', 'MICROSECONDS', 'MILLISECONDS', 'SECONDS', 'MINUTES', 'HOURS', 'DAYS'];
const NANOS = [1n, 1000n, 1_000_000n, 10n ** 9n, 60n * 10n ** 9n, 3600n * 10n ** 9n, 86_400n * 10n ** 9n];
const TO: Record<string, number> = { toNanos: 0, toMicros: 1, toMillis: 2, toSeconds: 3, toMinutes: 4, toHours: 5, toDays: 6 };
const amount = (v: JavaValue) => (v.kind === 'primitive' && typeof v.value === 'bigint' ? v.value : BigInt(Math.trunc(javaValueToNumber(v))));
/** A long, or the nearest one there is. */
const saturated = (n: bigint) => javaLong(n > 2n ** 63n - 1n ? 2n ** 63n - 1n : n < -(2n ** 63n) ? -(2n ** 63n) : n);

/** `n` of a TimeUnit in milliseconds, for a wait. */
export function milliseconds(n: JavaValue, unit: JavaValue | undefined, ctx: StdlibContext): number {
  const at = objectOfClass(unit, 'TimeUnit', ctx)?.enumConstant?.ordinal;
  if (at === undefined) throw new StdlibError('NullPointerException');
  return Number(amount(n) * NANOS[at]) / 1e6;
}

defineEnum('TimeUnit', TIME_UNITS, {
  package: 'java.util.concurrent',
  call({ obj }, method, args, ctx) {
    const size = NANOS[obj.enumConstant!.ordinal];
    if (Object.hasOwn(TO, method)) return saturated(amount(args[0]) * size / NANOS[TO[method]]);
    if (method === 'convert') {
      const from = objectOfClass(args[1], 'TimeUnit', ctx)?.enumConstant?.ordinal;
      if (from === undefined) throw new StdlibError('NullPointerException');
      return saturated(amount(args[0]) * NANOS[from] / size);
    }
    return undefined;
  },
});

// ── Locks and other ways to wait for each other ──

defineClass('ReentrantLock', {
  package: 'java.util.concurrent.locks',
  supertypes: ['Lock'],
  create: (_args, ctx) => makeObject('ReentrantLock', { holds: 0 } satisfies LockInfo, ctx),
  ...withState('java.util.concurrent.locks.ReentrantLock', obj => { const { owner } = obj.native as LockInfo; return owner ? `Locked by thread ${owner.name}` : 'Unlocked'; }),
  draw: obj => { const { owner, holds } = obj.native as LockInfo; return [['held by', owner ? javaString(owner.name) : javaNull()], ...(holds > 1 ? [['times', javaInt(holds)] as [string, JavaValue]] : [])]; },
});
defineClass('Condition', { package: 'java.util.concurrent.locks' });

/** A count others wait for: a latch's, or a semaphore's permits. */
export interface CountInfo { count: number }
defineClass('CountDownLatch', {
  package: 'java.util.concurrent',
  create([n], ctx) {
    if (javaValueToNumber(n) < 0) throw new StdlibError('IllegalArgumentException: count < 0');
    return makeObject('CountDownLatch', { count: javaValueToNumber(n) } satisfies CountInfo, ctx);
  },
  ...withState('java.util.concurrent.CountDownLatch', obj => `Count = ${(obj.native as CountInfo).count}`),
  draw: obj => [['count', javaInt((obj.native as CountInfo).count)]],
});
defineClass('Semaphore', {
  package: 'java.util.concurrent',
  create: ([n], ctx) => makeObject('Semaphore', { count: javaValueToNumber(n) } satisfies CountInfo, ctx),
  ...withState('java.util.concurrent.Semaphore', obj => `Permits = ${(obj.native as CountInfo).count}`),
  draw: obj => [['permits', javaInt((obj.native as CountInfo).count)]],
});


