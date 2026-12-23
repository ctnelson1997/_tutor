/**
 * Threads (#118). Each has Java frames of its own, on a stack of its own
 * (evaluator.ts, `advance`), and one runs at a time: until it waits for
 * something (a join, a sleep, a lock, a task's result), ends, or has had a
 * long turn while others could run. Then the next goes on, first come first
 * served. That is one of the orders Java allows, the same at every run, and
 * for threads that do little the one `java` usually shows. Sleeping takes no
 * time: when every thread waits, the clock moves to the first that wakes.
 *
 * What the program calls on a Thread, an ExecutorService, a Future, a lock,
 * and wait() and notify() on any object, is here, as generators that yield a
 * `Wait` where the thread can't go on.
 */

import { type JavaObject, type JavaObjectRef, type JavaValue, collectionElements, isJavaObject, javaBool, javaInt, javaLong, javaNull, javaString, javaValueToBoolean, javaValueToNumber } from '../types';
import {
  type CountInfo, type FutureInfo, type LockInfo, type PoolInfo, type ThreadInfo, type ThreadState, THREAD_STATES, isTerminated, milliseconds, newFuture, threadInfo, virtualThread,
} from '../stdlib/concurrent';
import { callInstanceMethod, queueHas } from '../stdlib/collections';
import { type StdlibContext, StdlibError } from '../stdlib/context';
import { newException } from '../stdlib/exceptions';
import { identityHashOf } from '../stdlib/hashing';
import { enumValue, makeObject } from '../stdlib/registry';
import type { Frame, Gen, Running } from './evaluator';

/** What a thread waits for: something to be `ready`, or a time to come, or an interruption. */
export interface Wait {
  ready?: () => boolean;
  /** When it goes on at the latest, on the program's clock. */
  until?: number;
  state: ThreadState;
  interruptible?: boolean;
  /** A pool's thread without a task. */
  idle?: boolean;
}

/** What the scheduler needs of the evaluator. */
export interface ThreadHost {
  readonly ctx: StdlibContext;
  /** Runs a thread's code until it ends (undefined) or waits; throws what it threw. */
  advance(thread: JavaThread): Wait | undefined;
  /** The thread's frames are the ones that run and show. */
  enter(thread: JavaThread): void;
  /** Calls a method of an object of the program's, or a lambda, as frames of the current thread. */
  call(target: JavaValue, name: string, args: JavaValue[]): Gen<JavaValue>;
  /** Which functional interface's method a value has: `call` or `run`. */
  methodOf(value: JavaValue): string | undefined;
  /** A Java exception as an object, null for anything that ends the run. */
  exception(e: unknown): JavaValue | null;
  /** Prints an exception nothing caught, as the JVM does. */
  uncaught(thread: JavaThread, e: unknown): void;
  /** Something a step draws changed. */
  changed(): void;
  /** Throws an exception object. */
  raise(exception: JavaValue): never;
  /** The run stops here, with a notice. */
  stop(message: string): never;
  /** A wait JavaTutor can't carry out. */
  unsupported(what: string): never;
}

export class JavaThread {
  readonly info: ThreadInfo;
  readonly frames: Frame[] = [];
  readonly stack: Running[] = [];
  /** See the evaluator's quietFrom. */
  quietFrom = Infinity;
  wait?: Wait;
  /** The JDK's own methods that called the program's, for stack traces, each above so many of its frames (the outermost first). */
  readonly library: { above: number; text: string }[] = [];
  /** Its Thread object, made when something asks for it (the main thread's). */
  ref?: JavaObjectRef;
  constructor(info: ThreadInfo, ref?: JavaObjectRef) {
    this.info = info;
    this.ref = ref;
  }
}

/** The JDK's frames under a thread's or a pool's task in a stack trace, as JDK 21 has them, the outermost first. */
const RUN = ['java.lang.Thread.run(Thread.java:1583)'];
const VIRTUAL_RUN = ['java.lang.VirtualThread.run(VirtualThread.java:329)'];
const WORKER = [...RUN, 'java.util.concurrent.ThreadPoolExecutor$Worker.run(ThreadPoolExecutor.java:642)', 'java.util.concurrent.ThreadPoolExecutor.runWorker(ThreadPoolExecutor.java:1144)'];
const FUTURE = ['java.util.concurrent.FutureTask.run(FutureTask.java:317)'];
const ADAPTER = ['java.util.concurrent.Executors$RunnableAdapter.call(Executors.java:572)'];

/** Loop iterations and statements a thread runs before others get a turn. */
const TURN = 1000;
/** How long that is on the program's clock, in milliseconds. */
const TURN_TIME = 1;
const PAUSE: Wait = { ready: () => true, state: 'RUNNABLE' };

interface Monitor { owner?: JavaThread; holds: number; waiting: { thread: JavaThread; notified: boolean }[] }

/** The classes and interfaces whose methods run here, not in the stdlib. */
export const CONCURRENT = new Set(['Thread', 'Executor', 'ExecutorService', 'Future', 'FutureTask', 'RunnableFuture', 'Lock', 'ReentrantLock', 'Condition', 'CountDownLatch', 'Semaphore', 'BlockingQueue', 'ArrayBlockingQueue', 'LinkedBlockingQueue']);
const OBJECTS = new Set([...CONCURRENT, 'ThreadPoolExecutor', 'ForkJoinPool', 'ThreadPerTaskExecutor']);
/** Do an object's methods run here? One of a program's class that extends Thread too. */
export function isConcurrent(v: JavaValue | undefined, ctx: StdlibContext): boolean {
  const obj = v?.kind === 'objectRef' ? ctx.heap.get(v.heapId) : undefined;
  return !!obj && isJavaObject(obj) && (obj.base !== undefined || obj.builtin === true) && OBJECTS.has(obj.base ?? obj.className);
}
export const MONITOR_METHODS = new Set(['wait', 'notify', 'notifyAll']);

const error = (text: string) => new StdlibError(text);
const interrupted = (message = '') => error(`InterruptedException${message ? `: ${message}` : ''}`);

export class Threads {
  private readonly host: ThreadHost;
  private readonly main = new JavaThread({ name: 'main', id: 1, state: 'RUNNABLE', daemon: false, priority: 5, interrupted: false });
  current = this.main;
  /** Started and not ended. */
  private readonly alive = new Set<JavaThread>([this.main]);
  /** Those that can go on, in the order they will. */
  private readonly runnable: JavaThread[] = [];
  /** Those that wait, in the order they began to. */
  private readonly waiting: JavaThread[] = [];
  /** Those waiting inside a library callback, on the evaluator's own stack: they go on in reverse order. */
  private readonly nested: JavaThread[] = [];
  private readonly monitors = new Map<string, Monitor>();
  private readonly conditions = new Map<string, { lock: LockInfo; waiting: { signalled: boolean }[] }>();
  /** The program's clock: the milliseconds slept. */
  private time = 0;
  /** How much work the current turn may do. */
  private turnEnds = Infinity;
  /** The program has started a thread. */
  several = false;

  constructor(host: ThreadHost) {
    this.host = host;
  }

  private get ctx(): StdlibContext {
    return this.host.ctx;
  }

  // ── Turns ──

  /** The program: its main thread, then what is left of the others. */
  run(root: Gen<unknown>): void {
    this.main.stack.push({ gen: root });
    let failure: { error: unknown } | undefined;
    for (let next: JavaThread | undefined = this.main; next; next = this.next()) {
      try {
        this.turn(next);
      } catch (e) {
        // The main thread's exception ends that thread only, if others still run.
        if (next !== this.main || !this.othersRun() || this.host.exception(e) === null) throw e;
        failure = { error: e };
      }
    }
    if (failure) throw failure.error;
  }

  private othersRun(): boolean {
    return [...this.alive].some(t => !t.info.daemon);
  }

  private turn(thread: JavaThread): void {
    this.current = thread;
    this.host.enter(thread);
    this.setState(thread, 'RUNNABLE');
    this.turnEnds = Infinity;
    let wait: Wait | undefined;
    try {
      wait = this.host.advance(thread);
    } catch (e) {
      this.end(thread);
      if (thread === this.main || this.host.exception(e) === null) throw e;
      this.host.uncaught(thread, e);
      return;
    }
    if (!wait) return this.end(thread);
    thread.wait = wait;
    this.setState(thread, wait.state);
    this.waiting.push(thread);
  }

  private end(thread: JavaThread): void {
    this.alive.delete(thread);
    this.setState(thread, 'TERMINATED');
  }

  private setState(thread: JavaThread, state: ThreadState): void {
    if (thread.info.state === state) return;
    thread.info.state = state;
    if (this.several) this.host.changed();
  }

  private ready({ wait, info }: JavaThread): boolean {
    return !wait || wait.ready?.() === true || (wait.until !== undefined && wait.until <= this.time) || (wait.interruptible === true && info.interrupted);
  }

  /** Those that need wait no longer, at the end of the line; the first to wake first. */
  private wake(): void {
    const awake = this.waiting.filter(t => this.ready(t));
    awake.sort((a, b) => (a.wait!.until ?? 0) - (b.wait!.until ?? 0));
    for (const t of awake) {
      this.waiting.splice(this.waiting.indexOf(t), 1);
      t.wait = undefined;
      this.runnable.push(t);
    }
  }

  /** Whose turn it is; none once only daemons are left. `blocked` waits inside a library callback, on the evaluator's own stack. */
  private next(blocked?: JavaThread): JavaThread | undefined {
    if (!blocked && !this.othersRun()) return undefined;
    for (;;) {
      this.wake();
      const next = this.runnable.shift();
      if (next || (blocked && this.ready(blocked))) return next;
      // Nobody can go on: time passes until somebody wakes.
      const times = [...this.waiting, ...(blocked ? [blocked] : [])].flatMap(t => (t.wait?.until === undefined ? [] : [t.wait.until]));
      if (!times.length) this.stuck();
      this.pass(Math.min(...times) - this.time);
    }
  }

  private pass(ms: number): void {
    this.time += ms;
    this.ctx.slept = this.time;
  }

  /** Every thread waits for another: `java` would never end. */
  private stuck(): never {
    if (this.nested.slice(0, -1).some(t => this.ready(t))) this.host.unsupported('Two threads waiting for each other inside calls the library makes');
    const left = [...this.alive].filter(t => !t.info.daemon);
    if (left.every(t => t.wait?.idle)) this.host.stop('Still running: an ExecutorService that was never shut down keeps the program from ending. Call shutdown() on it.');
    const names = left.map(t => t.info.name);
    if (left.length === 1) this.host.stop(`Stopped: thread ${names[0]} waits for something that never happens.`);
    this.host.stop(`Stopped: a deadlock. Every thread waits for another: ${names.slice(0, 5).join(', ')}${names.length > 5 ? `, … ${names.length - 5} more` : ''}.`);
  }

  /** A wait inside a library callback (a lambda of forEach that calls get()): the others run from here until it is over. */
  block(wait: Wait): void {
    const me = this.current;
    me.wait = wait;
    this.nested.push(me);
    this.setState(me, wait.state);
    while (!this.ready(me)) {
      const next = this.next(me);
      if (next) this.turn(next);
    }
    this.nested.pop();
    me.wait = undefined;
    this.current = me;
    this.host.enter(me);
    this.setState(me, 'RUNNABLE');
  }

  /** Has the current thread run long enough, with others waiting for a turn? `work` counts what the run has done. */
  overdue(work: number): boolean {
    if (!this.several || this.alive.size < 2) return false;
    if (this.turnEnds === Infinity) this.turnEnds = work + TURN;
    if (work < this.turnEnds) return false;
    this.pass(TURN_TIME);
    this.turnEnds = work + TURN;
    return true;
  }

  /** The others' turn. */
  *pause(): Gen<void> {
    yield PAUSE;
  }

  /** `while (!done) {}`: nothing changes until others have run, so they do, or time passes. */
  *spin(): Gen<void> {
    const wakes = this.runnable.length ? [] : this.waiting.flatMap(t => (t.wait?.until === undefined ? [] : [t.wait.until]));
    yield { until: Math.max(this.time + TURN_TIME, wakes.length ? Math.min(...wakes) : 0), state: 'RUNNABLE' };
  }

  /** What a step's label says of the thread it runs in. */
  label(): string | undefined {
    return this.several ? `thread ${this.current.info.name || `#${this.current.info.id}`}` : undefined;
  }

  // ── Threads ──

  private objectOf(thread: JavaThread): JavaObjectRef {
    if (!thread.ref) {
      thread.ref = makeObject('Thread', thread.info, this.ctx);
    }
    return thread.ref;
  }

  /** Starts a thread that runs `code`. */
  private launch(info: ThreadInfo, code: (thread: JavaThread) => Gen<unknown>, ref?: JavaObjectRef): JavaThread {
    const thread = new JavaThread(info, ref);
    this.several = true;
    this.alive.add(thread);
    this.setState(thread, 'RUNNABLE');
    thread.stack.push({ gen: code(thread) as Gen<unknown> });
    this.runnable.push(thread);
    return thread;
  }

  /** start(): its run(), and its handler for an exception that leaves it. */
  private *life(ref: JavaObjectRef, info: ThreadInfo): Gen<void> {
    try {
      yield* this.host.call(ref, 'run', []);
    } catch (e) {
      const exception = info.handler ? this.host.exception(e) : null;
      if (!exception) throw e;
      yield* this.host.call(info.handler!, 'uncaughtException', [ref, exception]);
    }
  }

  /** Runs what the JDK's methods `frames` call. */
  private *inside<T>(frames: string[], code: Gen<T>): Gen<T> {
    const { library, frames: { length } } = this.current, before = library.length;
    library.push(...frames.map(text => ({ above: length, text: `java.base/${text}` })));
    try {
      return yield* code;
    } finally {
      library.length = before;
    }
  }

  /** Runs a Runnable: the program's code, or a FutureTask. */
  private *runTask(target: JavaValue): Gen<void> {
    const f = this.native<FutureInfo>(target, 'FutureTask');
    if (f) yield* this.runFuture(f);
    else yield* this.host.call(target, 'run', []);
  }

  private native<T>(v: JavaValue | undefined, cls: string): T | undefined {
    return v?.kind === 'objectRef' && v.className === cls ? (this.ctx.heap.get(v.heapId) as JavaObject).native as T : undefined;
  }

  /** The interruption a wait ends with, if there was one. */
  private checkInterrupted(message = ''): void {
    const { info } = this.current;
    if (!info.interrupted) return;
    info.interrupted = false;
    throw interrupted(message);
  }

  *sleep(ms: number): Gen<void> {
    if (ms < 0) throw error('IllegalArgumentException: timeout value is negative');
    this.checkInterrupted('sleep interrupted');
    yield { until: this.time + ms, state: 'TIMED_WAITING', interruptible: true };
    this.checkInterrupted('sleep interrupted');
  }

  /** Waits for `ready`, for `ms` at most, if given: was it, in time? */
  private *await(ready: () => boolean, ms?: number): Gen<boolean> {
    this.checkInterrupted();
    if (!ready() && !(ms !== undefined && ms <= 0)) {
      yield { ready, ...(ms === undefined ? {} : { until: this.time + ms }), state: ms === undefined ? 'WAITING' : 'TIMED_WAITING', interruptible: true };
      if (!ready()) this.checkInterrupted();
    }
    return ready();
  }

  /** A method of a class of CONCURRENT; undefined for one JavaTutor lacks. */
  *call(name: string, target: JavaValue | undefined, args: JavaValue[]): Gen<JavaValue | undefined> {
    this.host.changed();
    if (!target) return yield* this.threadStatic(name, args);
    if (target.kind !== 'objectRef') return undefined;
    const obj = this.ctx.heap.get(target.heapId) as JavaObject;
    const cls = obj.base ?? obj.className;
    switch (cls) {
      case 'Thread': return yield* this.threadMethod(target, obj, name, args);
      case 'FutureTask': return yield* this.futureMethod(obj.native as FutureInfo, name, args);
      case 'ReentrantLock': return yield* this.lockMethod(obj.native as LockInfo, name, args);
      case 'Condition': return yield* this.conditionMethod(target, name, args);
      case 'CountDownLatch': case 'Semaphore': return yield* this.countMethod(obj.native as CountInfo, name, args);
      case 'ArrayBlockingQueue': case 'LinkedBlockingQueue': return yield* this.queueMethod(target, name, args);
      case 'ThreadPoolExecutor': case 'ForkJoinPool': case 'ThreadPerTaskExecutor': return yield* this.poolMethod(target, obj.native as PoolInfo, name, args);
    }
    return undefined;
  }

  private *threadStatic(name: string, args: JavaValue[]): Gen<JavaValue | undefined> {
    switch (name) {
      case 'currentThread': return this.objectOf(this.current);
      case 'sleep': {
        const span = args[0].kind === 'objectRef' ? Number(((this.ctx.heap.get(args[0].heapId) as JavaObject).native as bigint) / 1000n) / 1000 : javaValueToNumber(args[0]) + (args[1] ? javaValueToNumber(args[1]) / 1e6 : 0);
        yield* this.sleep(span);
        return javaNull();
      }
      case 'yield': case 'onSpinWait': yield* this.pause(); return javaNull();
      case 'interrupted': {
        const { info } = this.current;
        const was = info.interrupted;
        info.interrupted = false;
        return javaBool(was);
      }
      case 'holdsLock': return javaBool(this.monitor(args[0]).owner === this.current);
      case 'startVirtualThread': {
        const info = virtualThread(this.ctx, args[0]);
        const ref = makeObject('Thread', info, this.ctx);
        this.launch(info, () => this.life(ref, info), ref);
        return ref;
      }
    }
    return undefined;
  }

  private *threadMethod(ref: JavaObjectRef, obj: JavaObject, name: string, args: JavaValue[]): Gen<JavaValue | undefined> {
    const info = obj.native as ThreadInfo;
    const live = info.state !== 'NEW' && info.state !== 'TERMINATED';
    switch (name) {
      case 'start':
        if (info.state !== 'NEW') throw error('IllegalThreadStateException');
        this.launch(info, () => this.life(ref, info), ref);
        return javaNull();
      case 'run':
        if (info.target) yield* this.inside(info.virtual ? VIRTUAL_RUN : RUN, this.runTask(info.target));
        return javaNull();
      case 'join': {
        const ms = args[0] ? javaValueToNumber(args[0]) : 0;
        if (ms < 0) throw error('IllegalArgumentException: timeout value is negative');
        if (live) yield* this.await(() => info.state === 'TERMINATED', ms || undefined);
        return javaNull();
      }
      case 'interrupt':
        if (live) info.interrupted = true;
        return javaNull();
      case 'isInterrupted': return javaBool(info.interrupted);
      case 'isAlive': return javaBool(live);
      case 'getName': return javaString(info.name);
      case 'setName':
        if (args[0].kind !== 'string') throw error('NullPointerException: name cannot be null');
        info.name = args[0].value;
        return javaNull();
      case 'getId': case 'threadId': return javaLong(BigInt(info.id));
      case 'isDaemon': return javaBool(info.daemon);
      case 'setDaemon':
        if (live) throw error('IllegalThreadStateException');
        info.daemon = javaValueToBoolean(args[0]);
        return javaNull();
      case 'isVirtual': return javaBool(info.virtual === true);
      case 'getPriority': return javaInt(info.priority);
      case 'setPriority': {
        const p = javaValueToNumber(args[0]);
        if (p < 1 || p > 10) throw error('IllegalArgumentException');
        info.priority = p;
        return javaNull();
      }
      case 'getState': return enumValue('State', THREAD_STATES.indexOf(info.state), this.ctx);
      case 'setUncaughtExceptionHandler': info.handler = args[0].kind === 'null' ? undefined : args[0]; return javaNull();
    }
    return undefined;
  }

  // ── synchronized, wait() and notify() ──

  private monitor(v: JavaValue): Monitor {
    const key = v.kind === 'objectRef' || v.kind === 'arrayRef' ? v.heapId : `value ${identityHashOf(v, this.ctx)}`;
    let monitor = this.monitors.get(key);
    if (!monitor) this.monitors.set(key, (monitor = { holds: 0, waiting: [] }));
    return monitor;
  }

  *enter(v: JavaValue): Gen<void> {
    const m = this.monitor(v);
    while (m.owner && m.owner !== this.current) yield { ready: () => !m.owner, state: 'BLOCKED' };
    m.owner = this.current;
    m.holds++;
  }

  exit(v: JavaValue): void {
    const m = this.monitor(v);
    if (--m.holds <= 0) {
      m.owner = undefined;
      m.holds = 0;
    }
  }

  /** wait(), notify() and notifyAll() of any object. */
  *monitorMethod(target: JavaValue, name: string, args: JavaValue[]): Gen<JavaValue> {
    const m = this.monitor(target);
    const ms = args[0] ? javaValueToNumber(args[0]) : 0;
    if (ms < 0) throw error('IllegalArgumentException: timeout value is negative');
    if (m.owner !== this.current) throw error('IllegalMonitorStateException: current thread is not owner');
    if (name !== 'wait') {
      for (const w of m.waiting.splice(0, name === 'notify' ? 1 : Infinity)) w.notified = true;
      return javaNull();
    }
    this.checkInterrupted();
    // It gives the monitor up while it waits, and has it back, as many times as before, when it goes on.
    const me = { thread: this.current, notified: false };
    const { holds } = m;
    m.waiting.push(me);
    m.owner = undefined;
    m.holds = 0;
    yield { ready: () => me.notified, ...(ms ? { until: this.time + ms } : {}), state: ms ? 'TIMED_WAITING' : 'WAITING', interruptible: true };
    if (!me.notified) m.waiting.splice(m.waiting.indexOf(me), 1);
    yield* this.enter(target);
    m.holds = holds;
    if (!me.notified) this.checkInterrupted();
    return javaNull();
  }

  // ── Locks ──

  private *lock(lock: LockInfo): Gen<void> {
    const { info } = this.current;
    while (lock.owner && lock.owner !== info) yield { ready: () => !lock.owner, state: 'WAITING' };
    lock.owner = info;
    lock.holds++;
  }

  private *lockMethod(lock: LockInfo, name: string, args: JavaValue[]): Gen<JavaValue | undefined> {
    const mine = lock.owner === this.current.info;
    switch (name) {
      case 'lockInterruptibly':
        this.checkInterrupted();
        if (lock.owner && !mine) yield* this.await(() => !lock.owner);
        yield* this.lock(lock);
        return javaNull();
      case 'lock': yield* this.lock(lock); return javaNull();
      case 'tryLock':
        if (args.length && lock.owner && !mine && !(yield* this.await(() => !lock.owner, milliseconds(args[0], args[1], this.ctx)))) return javaBool(false);
        if (lock.owner && !mine) return javaBool(false);
        yield* this.lock(lock);
        return javaBool(true);
      case 'unlock':
        if (!mine) throw error('IllegalMonitorStateException');
        if (--lock.holds === 0) lock.owner = undefined;
        return javaNull();
      case 'isLocked': return javaBool(lock.owner !== undefined);
      case 'isHeldByCurrentThread': return javaBool(mine);
      case 'getHoldCount': return javaInt(mine ? lock.holds : 0);
      case 'newCondition': {
        const condition = makeObject('Condition', undefined, this.ctx);
        this.conditions.set(condition.heapId, { lock, waiting: [] });
        return condition;
      }
    }
    return undefined;
  }

  private *conditionMethod(ref: JavaObjectRef, name: string, args: JavaValue[]): Gen<JavaValue | undefined> {
    const { lock, waiting } = this.conditions.get(ref.heapId)!;
    if (!/^(?:await|signal)/.test(name) || name === 'awaitUntil' || name === 'awaitNanos') return undefined;
    if (lock.owner !== this.current.info) throw error('IllegalMonitorStateException');
    if (name !== 'await' && name !== 'awaitUninterruptibly') {
      for (const w of waiting.splice(0, name === 'signal' ? 1 : Infinity)) w.signalled = true;
      return javaNull();
    }
    if (name === 'await') this.checkInterrupted();
    const me = { signalled: false };
    const { holds } = lock;
    waiting.push(me);
    lock.owner = undefined;
    lock.holds = 0;
    const until = args.length ? this.time + milliseconds(args[0], args[1], this.ctx) : undefined;
    yield { ready: () => me.signalled, ...(until === undefined ? {} : { until }), state: until === undefined ? 'WAITING' : 'TIMED_WAITING', interruptible: name === 'await' };
    if (!me.signalled) waiting.splice(waiting.indexOf(me), 1);
    yield* this.lock(lock);
    lock.holds = holds;
    if (!me.signalled && name === 'await') this.checkInterrupted();
    return args.length ? javaBool(me.signalled) : javaNull();
  }

  /** A CountDownLatch's and a Semaphore's. */
  private *countMethod(c: CountInfo, name: string, args: JavaValue[]): Gen<JavaValue | undefined> {
    const permits = args[0] && args.length !== 2 ? javaValueToNumber(args[0]) : args.length === 3 ? javaValueToNumber(args[0]) : 1;
    switch (name) {
      case 'countDown': c.count = Math.max(0, c.count - 1); return javaNull();
      case 'getCount': return javaLong(BigInt(c.count));
      case 'await': {
        const done = yield* this.await(() => c.count === 0, args.length ? milliseconds(args[0], args[1], this.ctx) : undefined);
        return args.length ? javaBool(done) : javaNull();
      }
      case 'acquire': case 'acquireUninterruptibly': case 'release': case 'tryAcquire': {
        if (permits < 0) throw error('IllegalArgumentException');
        if (name === 'release') { c.count += permits; return javaNull(); }
        if (name === 'tryAcquire') {
          if (args.length > 1 ? !(yield* this.await(() => c.count >= permits, milliseconds(args[args.length - 2], args[args.length - 1], this.ctx))) : c.count < permits) return javaBool(false);
          c.count -= permits;
          return javaBool(true);
        }
        while (c.count < permits) yield* this.await(() => c.count >= permits);
        c.count -= permits;
        return javaNull();
      }
      case 'availablePermits': return javaInt(c.count);
      case 'drainPermits': { const all = c.count; c.count = 0; return javaInt(all); }
    }
    return undefined;
  }

  /** What waits on a BlockingQueue: put(e), take(), and offer and poll with a time. The rest is the stdlib's. */
  private *queueMethod(ref: JavaObjectRef, name: string, args: JavaValue[]): Gen<JavaValue | undefined> {
    const adds = name === 'put' || (name === 'offer' && args.length === 3);
    if (!adds && name !== 'take' && !(name === 'poll' && args.length === 2)) return undefined;
    if (adds && args[0].kind === 'null') throw error('NullPointerException');
    const ready = () => queueHas(adds ? 'room' : 'element', ref, this.ctx);
    const until = name === 'offer' || name === 'poll' ? this.time + milliseconds(args[args.length - 2], args[args.length - 1], this.ctx) : undefined;
    do {
      if (!(yield* this.await(ready, until === undefined ? undefined : until - this.time))) return adds ? javaBool(false) : javaNull();
    } while (!ready());
    this.host.changed();
    return callInstanceMethod(ref, adds && args.length === 1 ? 'put' : adds ? 'offer' : 'poll', adds ? [args[0]] : [], this.ctx);
  }

  // ── Futures and pools ──

  private *runFuture(f: FutureInfo): Gen<void> {
    if (f.state !== 'new') return;
    f.state = 'running';
    f.runner = this.current.info;
    this.host.changed();
    try {
      const value = yield* this.inside(f.method === 'call' ? FUTURE : [...FUTURE, ...ADAPTER], this.host.call(f.target, f.method, []));
      if (this.cancelled(f)) return;
      f.state = 'done';
      if (f.method === 'call') f.value = value;
    } catch (e) {
      const exception = this.host.exception(e);
      if (!exception) throw e;
      if (this.cancelled(f)) return;
      f.state = 'failed';
      f.error = exception;
    } finally {
      f.runner = undefined;
      this.host.changed();
    }
  }
  private cancelled = (f: FutureInfo) => f.state === 'cancelled';

  private *futureMethod(f: FutureInfo, name: string, args: JavaValue[]): Gen<JavaValue | undefined> {
    const over = () => f.state !== 'new' && f.state !== 'running';
    switch (name) {
      case 'run': yield* this.runFuture(f); return javaNull();
      case 'get': {
        if (!(yield* this.await(over, args.length ? milliseconds(args[0], args[1], this.ctx) : undefined))) throw error('TimeoutException');
        if (f.state === 'cancelled') throw error('CancellationException');
        if (f.state === 'failed') this.host.raise(newException('ExecutionException', [f.error!], this.ctx, true));
        return f.value;
      }
      case 'resultNow':
        if (f.state === 'done') return f.value;
        throw error(`IllegalStateException: Task ${f.state === 'failed' ? 'completed with exception' : f.state === 'cancelled' ? 'was cancelled' : 'has not completed'}`);
      case 'isDone': return javaBool(over());
      case 'isCancelled': return javaBool(f.state === 'cancelled');
      case 'cancel':
        if (over()) return javaBool(false);
        if (f.runner && javaValueToBoolean(args[0])) f.runner.interrupted = true;
        f.state = 'cancelled';
        return javaBool(true);
    }
    return undefined;
  }

  /** A pool's thread: its first task, then those that wait, one at a time, the others having a turn between two. */
  private *work(pool: PoolInfo, thread: JavaThread, first: JavaValue): Gen<void> {
    let died = true;
    try {
      for (let task: JavaValue | undefined = first; task;) {
        thread.info.interrupted = false;
        try {
          yield* this.inside(pool.prefix ? WORKER : VIRTUAL_RUN, this.runTask(task));
        } finally {
          pool.completed++;
          this.host.changed();
        }
        pool.idle++;
        yield PAUSE;
        if (!pool.queue.length && !pool.shutdown && pool.prefix) {
          yield { ready: () => pool.queue.length > 0 || pool.shutdown, state: pool.cached ? 'TIMED_WAITING' : 'WAITING', idle: true, ...(pool.cached ? { until: this.time + 60_000 } : {}) };
        }
        pool.idle--;
        task = pool.queue.shift();
        this.host.changed();
      }
      died = false;
    } finally {
      pool.threads--;
      // An exception execute()'s task threw ends its thread; another takes its place.
      if (died && pool.queue.length) this.hire(pool, pool.queue.shift()!);
      this.host.changed();
    }
  }

  private hire(pool: PoolInfo, task: JavaValue): void {
    pool.threads++;
    const info = pool.prefix ? threadInfo(`${pool.prefix}${++pool.started}`, this.ctx, { daemon: pool.daemon }) : virtualThread(this.ctx);
    this.launch(info, thread => this.work(pool, thread, task));
  }

  private execute(ref: JavaObjectRef, pool: PoolInfo, task: JavaValue): void {
    if (task.kind === 'null') throw error('NullPointerException');
    if (pool.shutdown) {
      const text = this.ctx.stringify!;
      throw error(`RejectedExecutionException: Task ${text(task)} rejected from ${text(ref)}`);
    }
    if (pool.threads < pool.size && !(pool.cached && pool.idle > pool.queue.length)) this.hire(pool, task);
    else pool.queue.push(task);
    this.host.changed();
  }

  private submit(ref: JavaObjectRef, pool: PoolInfo, task: JavaValue, result: JavaValue = javaNull()): JavaObjectRef {
    if (task.kind === 'null') throw error('NullPointerException');
    const future = newFuture(task, this.host.methodOf(task) === 'call' ? 'call' : 'run', result, this.ctx);
    this.execute(ref, pool, future);
    return future;
  }

  private *poolMethod(ref: JavaObjectRef, pool: PoolInfo, name: string, args: JavaValue[]): Gen<JavaValue | undefined> {
    switch (name) {
      case 'execute': this.execute(ref, pool, args[0]); return javaNull();
      case 'submit': return this.submit(ref, pool, args[0], args[1]);
      case 'invokeAll': case 'invokeAny': {
        const list = args[0].kind === 'objectRef' ? collectionElements(this.ctx.heap.get(args[0].heapId) as JavaObject, this.ctx.heap) : undefined;
        if (!list || args.length > 1) return undefined;
        const futures = list.map(task => this.submit(ref, pool, task));
        if (name === 'invokeAny') {
          if (!list.length) throw error('IllegalArgumentException');
          const infos = futures.map(f => this.native<FutureInfo>(f, 'FutureTask')!);
          yield* this.await(() => infos.some(f => f.state === 'done') || infos.every(f => f.state === 'failed'));
          const won = infos.find(f => f.state === 'done');
          for (const f of infos) if (f.state === 'new' || f.state === 'running') f.state = 'cancelled';
          if (!won) this.host.raise(newException('ExecutionException', [infos.at(-1)!.error!], this.ctx, true));
          return won.value;
        }
        for (const f of futures) yield* this.await(() => !['new', 'running'].includes(this.native<FutureInfo>(f, 'FutureTask')!.state));
        const results = makeObject('ArrayList', undefined, this.ctx, [['__data__', { kind: 'arrayRef', heapId: this.ctx.allocArray('Object', futures) }]]);
        return results;
      }
      case 'shutdown': pool.shutdown = true; return javaNull();
      case 'shutdownNow': {
        pool.shutdown = true;
        const left = pool.queue.splice(0);
        for (const t of this.alive) if (pool.prefix && t.info.name.startsWith(pool.prefix)) t.info.interrupted = true;
        return makeObject('ArrayList', undefined, this.ctx, [['__data__', { kind: 'arrayRef', heapId: this.ctx.allocArray('Object', left) }]]);
      }
      case 'close':
        pool.shutdown = true;
        if (!isTerminated(pool)) yield* this.await(() => isTerminated(pool));
        return javaNull();
      case 'awaitTermination': return javaBool(yield* this.await(() => isTerminated(pool), milliseconds(args[0], args[1], this.ctx)));
      case 'isShutdown': return javaBool(pool.shutdown);
      case 'isTerminated': return javaBool(isTerminated(pool));
      case 'getPoolSize': return javaInt(pool.threads);
      case 'getActiveCount': return javaInt(pool.threads - pool.idle);
      case 'getCompletedTaskCount': return javaLong(BigInt(pool.completed));
    }
    return undefined;
  }
}


