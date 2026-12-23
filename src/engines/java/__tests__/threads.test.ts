/**
 * Threads (#118) as the steps show them, and what a run can't be compared
 * with `java` for: the order they take turns in, a deadlock and a pool that
 * keeps the program running, which `java` would never end. What they
 * compute is checked against JDK 21 by the corpus's
 * extra/threads-and-monitors, extra/executors-and-locks and
 * extra/concurrent-collections.
 */
import { describe, it, expect } from 'vitest';
import { runJava } from '../run';
import { parseAst } from '../ast/convert';
import type * as A from '../ast/ast';
import { lambdaShape } from '../semantic/lambdaShapes';
import type { ExecutionSnapshot, HeapObject } from '../../../types/snapshot';

const program = (body: string, members = '') => `import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.locks.*;
public class Main {
  ${members}
  public static void main(String[] args) throws Exception {
    ${body}
  }
}`;

function run(body: string, members = '') {
  const reply = runJava(program(body, members));
  if (reply.type !== 'result') throw new Error(reply.message);
  return { snapshots: reply.snapshots, last: reply.snapshots.at(-1)!, stdout: reply.snapshots.at(-1)!.stdout, error: reply.error };
}

const labels = (snapshots: ExecutionSnapshot[]) => [...new Set(snapshots.map(s => s.label))];
const functions = (step: ExecutionSnapshot) => step.callStack.filter(f => !f.isBlockScope).map(f => f.name);
function drawn(step: ExecutionSnapshot, name: string): HeapObject | undefined {
  const v = step.callStack.flatMap(f => f.variables).find(x => x.name === name)?.value;
  return v?.type === 'ref' ? step.heap.find(h => h.id === v.heapId) : undefined;
}
const properties = (o: HeapObject | undefined) => Object.fromEntries((o?.properties ?? []).map(p => [p.key, p.value.type === 'ref' ? 'ref' : p.value.value]));

describe('a thread', () => {
  it('runs in steps of its own, labeled with its name, its frames alone on the stack', () => {
    const { snapshots, stdout } = run(`Thread t = new Thread(() -> {
      int x = 2;
      System.out.println(x);
    }, "helper");
    t.start();
    t.join();
    System.out.println("done");`);
    expect(labels(snapshots)).toEqual([undefined, 'thread main', 'thread helper']);
    const own = snapshots.filter(s => s.label === 'thread helper');
    expect(own.map(s => s.line)).toEqual([7, 8, 9, 10]);
    for (const s of own) expect(functions(s)).toEqual(['lambda$main$0']);
    expect(stdout).toEqual(['2', 'done']);
  });

  it('is drawn with its name, state and task, a class of the program that extends it with its fields too', () => {
    const { snapshots, last } = run(`Runnable task = () -> {};
    Thread t = new Thread(task);
    Worker w = new Worker();
    w.start();
    w.join();`, 'static class Worker extends Thread { int done = 0; String name = "mine"; public void run() { done++; } }');
    const before = snapshots.find(s => drawn(s, 'w'))!;
    expect(drawn(last, 't')).toMatchObject({ label: 'Thread' });
    expect(properties(drawn(last, 't'))).toEqual({ name: 'Thread-0', state: 'NEW', target: 'ref' });
    expect(properties(drawn(before, 'w'))).toEqual({ 'Thread.name': 'Thread-1', state: 'NEW', done: 0, name: 'mine' });
    expect(properties(drawn(last, 'w'))).toMatchObject({ state: 'TERMINATED', done: 1 });
  });

  it('that nothing catches an exception of ends alone: its trace is on the console, and the program goes on', () => {
    const { last, stdout, error } = run(`Thread t = new Thread(() -> { throw new IllegalStateException("oops"); });
    t.start();
    t.join();
    System.out.println("after");`);
    expect(error).toBeUndefined();
    expect(stdout).toEqual(['after']);
    expect(last.console!.filter(l => l.stream === 'stderr').map(l => l.text)).toEqual([
      'Exception in thread "Thread-0" java.lang.IllegalStateException: oops',
      '\tat Main.lambda$main$0(Main.java:7)',
      '\tat java.base/java.lang.Thread.run(Thread.java:1583)',
    ]);
  });

  it('goes on after main has ended, whose exception ends only it', () => {
    expect(run('new Thread(() -> System.out.println("still here")).start(); System.out.println("main ends");').stdout).toEqual(['main ends', 'still here']);
    const { stdout, error } = run(`new Thread(() -> System.out.println("still here")).start();
    int[] a = {};
    a[0] = 1;`);
    expect(stdout).toEqual(['still here']);
    expect(error).toMatchObject({ kind: 'exception', line: 9 });
  });

  it('sleeps without waiting, and the clocks move with it', () => {
    const started = Date.now();
    const { stdout } = run(`long before = System.currentTimeMillis();
    Thread t = new Thread(() -> { try { Thread.sleep(3_600_000); } catch (InterruptedException e) {} });
    t.start();
    t.join();
    System.out.println(System.currentTimeMillis() - before >= 3_600_000);`);
    expect(stdout).toEqual(['true']);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('threads that share something', () => {
  it('take turns, the same way at every run, also when none of them ever waits', () => {
    const body = `Thread a = new Thread(() -> { while (!stop) { x++; } });
    Thread b = new Thread(() -> { for (int i = 0; i < 5000; i++) { y++; } stop = true; });
    a.start();
    b.start();
    a.join();
    b.join();
    System.out.println(x > 0 ? "both ran, " + y : "one after the other");`;
    const members = 'static volatile boolean stop; static int x, y;';
    const once = runJava(program(body, members), '', { maxSteps: 40_000 }), again = runJava(program(body, members), '', { maxSteps: 40_000 });
    if (once.type !== 'result' || again.type !== 'result') throw new Error('no result');
    expect(once.error).toBeUndefined();
    expect(once.snapshots.at(-1)!.stdout).toEqual(['both ran, 5000']);
    expect(again.snapshots.map(s => s.line)).toEqual(once.snapshots.map(s => s.line));
  });

  it('that wait for each other for ever stop the run with its steps, naming them', () => {
    const { error, snapshots } = run(`Object left = new Object(), right = new Object();
    Thread a = new Thread(() -> take(left, right), "a"), b = new Thread(() -> take(right, left), "b");
    a.start();
    b.start();`, `static void take(Object first, Object second) {
    synchronized (first) {
      try { Thread.sleep(10); } catch (InterruptedException e) {}
      synchronized (second) { System.out.println("never"); }
    }
  }`);
    expect(error).toMatchObject({ kind: 'limit', message: 'Stopped: a deadlock. Every thread waits for another: a, b.' });
    expect(labels(snapshots)).toEqual([undefined, 'thread main', 'thread a', 'thread b']);
  });

  it('say so when one waits for what never happens, or a pool is never shut down', () => {
    expect(run('Object o = new Object(); synchronized (o) { o.wait(); }').error?.message).toBe('Stopped: thread main waits for something that never happens.');
    const { error, stdout } = run('ExecutorService ex = Executors.newFixedThreadPool(2); System.out.println(ex.submit(() -> 6 * 7).get());');
    expect(stdout).toEqual(['42']);
    expect(error).toMatchObject({ kind: 'limit', message: 'Still running: an ExecutorService that was never shut down keeps the program from ending. Call shutdown() on it.' });
  });

  it('show who holds a lock, what a pool is doing and what became of a task', () => {
    const { snapshots, last } = run(`ReentrantLock lock = new ReentrantLock();
    lock.lock();
    lock.lock();
    ExecutorService pool = Executors.newFixedThreadPool(1);
    Future<Integer> f = pool.submit(() -> 5);
    Future<Integer> bad = pool.submit(() -> Integer.parseInt("x"));
    f.get();
    pool.shutdown();
    pool.awaitTermination(1, TimeUnit.SECONDS);`);
    expect(properties(drawn(last, 'lock'))).toEqual({ 'held by': 'main', times: 2 });
    expect(properties(drawn(snapshots.find(s => drawn(s, 'bad'))!, 'pool'))).toEqual({ threads: 1, running: 1, 'waiting tasks': 1, 'completed tasks': 0 });
    expect(properties(drawn(last, 'pool'))).toEqual({ threads: 0, running: 0, 'waiting tasks': 0, 'completed tasks': 2, 'shut down': true });
    expect(properties(drawn(last, 'f'))).toEqual({ state: 'done', result: 5 });
    expect(properties(drawn(last, 'bad'))).toEqual({ state: 'failed', exception: 'ref' });
    expect(labels(snapshots)).toContain('thread pool-1-thread-1');
  });
});

describe('what JavaTutor lacks of threads', () => {
  it('stops with a message', () => {
    expect(run('Thread.ofVirtual().start(() -> {});').error?.message).toBe("Thread.ofVirtual() isn't supported in JavaTutor yet");
    expect(run('CompletableFuture<Integer> f = CompletableFuture.supplyAsync(() -> 5);').error?.message).toBe("The CompletableFuture class isn't supported in JavaTutor yet");
    expect(run('ExecutorService s = Executors.newScheduledThreadPool(1);').error?.message).toBe("Executors.newScheduledThreadPool() isn't supported in JavaTutor yet");
  });
});

describe("a lambda's shape (JLS §15.27.2)", () => {
  const shape = (lambda: string) => {
    const unit = parseAst(`class M { Object f = ${lambda}; }`);
    const field = (unit.types[0] as A.ClassDecl).members[0] as A.FieldDecl;
    const { void: none, value } = lambdaShape(field.declarators[0].init as A.Lambda);
    return `${none ? 'void' : ''}${none && value ? ' or ' : ''}${value ? 'value' : ''}` || 'neither';
  };

  it('says whether its body can give a value, or none', () => {
    expect(Object.fromEntries(['() -> 5', '() -> f()', '() -> x++', '() -> new A()', '() -> {}', '() -> { x++; }', '() -> { return 5; }', '() -> { return; }',
      '() -> { throw e; }', '() -> { while (true) { } }', '() -> { while (true) { break; } }', '() -> { for (;;) { if (a) return 1; } }', '() -> { if (a) return 1; }',
      '() -> { if (a) return 1; else return 2; }', '() -> { try { return 1; } finally { x++; } }', '() -> { try { x++; } catch (E e) { return 1; } }',
      '() -> { synchronized (this) { return 1; } }', '() -> { switch (a) { case 1: return 1; default: return 2; } }', '() -> { switch (a) { case 1: return 1; } }',
      '() -> { Runnable r = () -> { return; }; return 1; }', '() -> { out: while (true) { while (true) { break out; } } }'].map(l => [l, shape(l)]))).toEqual({
      '() -> 5': 'value',
      '() -> f()': 'void or value',
      '() -> x++': 'void or value',
      '() -> new A()': 'void or value',
      '() -> {}': 'void',
      '() -> { x++; }': 'void',
      '() -> { return 5; }': 'value',
      '() -> { return; }': 'void',
      '() -> { throw e; }': 'void or value',
      '() -> { while (true) { } }': 'void or value',
      '() -> { while (true) { break; } }': 'void',
      '() -> { for (;;) { if (a) return 1; } }': 'value',
      '() -> { if (a) return 1; }': 'neither',
      '() -> { if (a) return 1; else return 2; }': 'value',
      '() -> { try { return 1; } finally { x++; } }': 'value',
      '() -> { try { x++; } catch (E e) { return 1; } }': 'neither',
      '() -> { synchronized (this) { return 1; } }': 'value',
      '() -> { switch (a) { case 1: return 1; default: return 2; } }': 'value',
      '() -> { switch (a) { case 1: return 1; } }': 'neither',
      '() -> { Runnable r = () -> { return; }; return 1; }': 'value',
      '() -> { out: while (true) { while (true) { break out; } } }': 'void',
    });
  });
});
