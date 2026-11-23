import { describe, it, expect } from 'vitest';
import { runInVm } from '../../engines/js/__tests__/vmRun';
import type { ExecutionSnapshot, WorkerMessage } from '../../types/snapshot';

/**
 * Helper: run instrumented code through the full pipeline (without a Web Worker).
 * Returns the resulting snapshots array.
 *
 * Runs the program in an isolated vm context (runInVm); each call gets a
 * fresh context so there's no global leakage between tests.
 */
function runPipeline(source: string): ExecutionSnapshot[] {
  const result = runPipelineResult(source);
  if (result.type !== 'result') throw new Error(result.message);
  return result.snapshots;
}

/**
 * Helper: run code as the worker does and return its reply: the steps, and
 * why the run stopped early (an uncaught exception, the step cap), if it did.
 * The runtime and the program run in a fresh vm context, each a script of
 * its own (runInVm), so there's no global leakage between tests.
 */
function runPipelineResult(source: string): WorkerMessage {
  return JSON.parse(JSON.stringify(runInVm(source)));
}

/** Helper to find a variable in a snapshot's callstack */
function findVar(snap: ExecutionSnapshot, varName: string, frameIndex?: number) {
  if (frameIndex !== undefined) {
    const frame = snap.callStack[frameIndex];
    return frame?.variables.find(v => v.name === varName);
  }
  // Search all frames
  for (const frame of snap.callStack) {
    const v = frame.variables.find(v => v.name === varName);
    if (v) return v;
  }
  return undefined;
}

/** Helper to get the last snapshot */
function lastSnap(snaps: ExecutionSnapshot[]): ExecutionSnapshot {
  return snaps[snaps.length - 1];
}

describe('pipeline (end-to-end)', () => {

  // ── Variables & Types ──

  it('captures primitive variable values', () => {
    const snaps = runPipeline(`let num = 42;
let str = "hello";
let bool = true;
let nothing = null;
let undef = undefined;`);

    expect(snaps.length).toBeGreaterThan(0);

    const last = lastSnap(snaps);
    const num = findVar(last, 'num');
    expect(num?.value).toEqual({ type: 'number', value: 42 });

    const str = findVar(last, 'str');
    expect(str?.value).toEqual({ type: 'string', value: 'hello' });

    const bool = findVar(last, 'bool');
    expect(bool?.value).toEqual({ type: 'boolean', value: true });

    const nothing = findVar(last, 'nothing');
    expect(nothing?.value).toEqual({ type: 'null', value: null });

    const undef = findVar(last, 'undef');
    expect(undef?.value).toEqual({ type: 'undefined', value: null });
  });

  // ── For Loop ──

  it('captures for-loop with correct final values', () => {
    const snaps = runPipeline(`let sum = 0;
for (let i = 1; i <= 3; i++) {
  sum += i;
}`);

    expect(snaps.length).toBeGreaterThan(0);

    // Find the last snapshot where sum is visible
    const last = lastSnap(snaps);
    const sum = findVar(last, 'sum');
    expect(sum?.value).toEqual({ type: 'number', value: 6 });
  });

  it('creates block scope frames for let-based for-loop', () => {
    const snaps = runPipeline(`for (let i = 0; i < 2; i++) {
  let x = i;
}`);

    // Some snapshots should have a block scope frame
    const hasBlockScope = snaps.some(snap =>
      snap.callStack.some(frame => frame.isBlockScope === true)
    );
    expect(hasBlockScope).toBe(true);
  });

  // ── While Loop ──

  it('captures while-loop state progression', () => {
    const snaps = runPipeline(`let n = 1;
while (n < 10) {
  n = n * 2;
}`);

    const last = lastSnap(snaps);
    const n = findVar(last, 'n');
    expect(n?.value).toEqual({ type: 'number', value: 16 });
  });

  // ── Do-While Loop ──

  it('captures do-while loop', () => {
    const snaps = runPipeline(`let n = 1;
do {
  n = n + 1;
} while (n < 5);`);

    const last = lastSnap(snaps);
    const n = findVar(last, 'n');
    expect(n?.value).toEqual({ type: 'number', value: 5 });
  });

  // ── Conditionals ──

  it('captures condition results', () => {
    const snaps = runPipeline(`let x = 5;
if (x > 3) {
  let y = 1;
}`);

    // Should have at least one condition snapshot
    const condSnaps = snaps.filter(s => s.condition);
    expect(condSnaps.length).toBeGreaterThan(0);
    // The condition x > 3 should be true
    expect(condSnaps[0].condition?.result).toBe(true);
  });

  it('captures false condition branches', () => {
    const snaps = runPipeline(`let x = 1;
if (x > 10) {
  let y = 1;
} else {
  let z = 2;
}`);

    const condSnaps = snaps.filter(s => s.condition);
    expect(condSnaps.length).toBeGreaterThan(0);
    expect(condSnaps[0].condition?.result).toBe(false);
  });

  // ── Pre-call capture ──

  it('emits a snapshot on the call line before entering the function', () => {
    const snaps = runPipeline(`function foo() { return 1; }
let x = foo();`);

    // Find the first snapshot on line 2 (the call line)
    const preCall = snaps.find(s => s.line === 2);
    expect(preCall).toBeDefined();

    // The pre-call snapshot should have only the Global frame (not yet inside foo)
    expect(preCall!.callStack.length).toBe(1);
    expect(preCall!.callStack[0].name).toBe('Global');

    // There should also be snapshots inside foo (line 1, with foo frame)
    const insideFoo = snaps.find(s =>
      s.callStack.length > 1 && s.callStack.some(f => f.name === 'foo')
    );
    expect(insideFoo).toBeDefined();

    // The pre-call snapshot should come before the inside-foo snapshot
    expect(preCall!.step).toBeLessThan(insideFoo!.step);
  });

  it('emits pre-call snapshot for bare function call statements', () => {
    const snaps = runPipeline(`function foo() { return 1; }
foo();`);

    // First snapshot on line 2 should be before entering foo
    const line2Snaps = snaps.filter(s => s.line === 2);
    expect(line2Snaps.length).toBeGreaterThanOrEqual(1);
    // The first one should have only Global frame
    expect(line2Snaps[0].callStack.length).toBe(1);
  });

  // ── Recursion ──

  it('captures recursive call stack growth', () => {
    const snaps = runPipeline(`function f(n) {
  if (n <= 1) return 1;
  return n * f(n - 1);
}
f(3);`);

    // Max call stack depth should reach 3 (plus Global)
    const maxDepth = Math.max(...snaps.map(s => s.callStack.length));
    expect(maxDepth).toBeGreaterThanOrEqual(4); // Global + f(3) + f(2) + f(1)
  });

  it('captures return values from recursive functions', () => {
    const snaps = runPipeline(`function f(n) {
  if (n <= 1) return 1;
  return n * f(n - 1);
}
let result = f(3);`);

    const last = lastSnap(snaps);
    const result = findVar(last, 'result');
    expect(result?.value).toEqual({ type: 'number', value: 6 });
  });

  // ── Closures ──

  it('captures closure variables', () => {
    const snaps = runPipeline(`function make() {
  let c = 0;
  return function inc() {
    c++;
    return c;
  };
}
let f = make();
f();
f();`);

    // Look for snapshots inside the inc function that have closureVars
    const closureSnaps = snaps.filter(s =>
      s.callStack.some(frame => frame.closureVars && frame.closureVars.length > 0)
    );
    expect(closureSnaps.length).toBeGreaterThan(0);

    // The closure var 'c' should be visible and incrementing
    const lastClosure = closureSnaps[closureSnaps.length - 1];
    const incFrame = lastClosure.callStack.find(f => f.closureVars && f.closureVars.length > 0);
    const cVar = incFrame?.closureVars?.find(v => v.name === 'c');
    expect(cVar).toBeDefined();
  });

  it('does not TDZ a let variable when its initializer invokes a callback', () => {
    // Regression: a callback executed during RHS evaluation of `let x = ...`
    // must not capture `x` as a closure variable — at the moment the callback
    // runs, `x` is still in its temporal dead zone.
    expect(() => runPipeline(`
let arr = [{ id: 'a' }, { id: 'b' }];
function pick(id) {
  let ticket = arr.find(t => t.id === id);
  return ticket;
}
pick('a');
`)).not.toThrow();
  });

  // ── Objects & Heap ──

  it('captures objects on the heap', () => {
    const snaps = runPipeline(`let o = { a: 1, b: 2 };`);

    const last = lastSnap(snaps);
    expect(last.heap.length).toBeGreaterThan(0);

    const obj = last.heap.find(h => h.objectType === 'object');
    expect(obj).toBeDefined();
    expect(obj!.properties.find(p => p.key === 'a')?.value).toEqual({ type: 'number', value: 1 });
  });

  it('tracks object mutations across snapshots', () => {
    const snaps = runPipeline(`let o = { a: 1 };
o.a = 2;`);

    const last = lastSnap(snaps);
    const obj = last.heap.find(h => h.objectType === 'object');
    expect(obj!.properties.find(p => p.key === 'a')?.value).toEqual({ type: 'number', value: 2 });
  });

  // ── Arrays ──

  it('captures arrays on the heap', () => {
    const snaps = runPipeline(`let a = [1, 2, 3];`);

    const last = lastSnap(snaps);
    const arr = last.heap.find(h => h.objectType === 'array');
    expect(arr).toBeDefined();
    expect(arr!.properties.length).toBe(3);
  });

  it('captures array push', () => {
    const snaps = runPipeline(`let a = [1, 2, 3];
a.push(4);`);

    const last = lastSnap(snaps);
    const arr = last.heap.find(h => h.objectType === 'array');
    expect(arr!.properties.length).toBe(4);
  });

  // ── Console output ──

  it('captures console.log output in stdout', () => {
    const snaps = runPipeline(`console.log("hello world");`);

    const last = lastSnap(snaps);
    expect(last.stdout).toContain('hello world');
  });

  it('writes console.warn and console.error to stderr, in order with stdout (#43)', () => {
    const snaps = runPipeline(`console.log("a");
console.warn("caution");
console.error("oops", { code: 1 });
console.log("b");`);

    const last = lastSnap(snaps);
    expect(last.stdout).toEqual(['a', 'b']);
    expect(last.console).toEqual([
      { text: 'a', stream: 'stdout' },
      { text: 'caution', stream: 'stderr' },
      { text: 'oops { code: 1 }', stream: 'stderr' },
      { text: 'b', stream: 'stdout' },
    ]);
    // A step before any stderr output has no console of its own.
    expect(snaps[1].console).toBeUndefined();
  });

  it("prints as Node's console does (#43)", () => {
    const snaps = runPipeline(`console.log([1, , 3], new Map([[1, "a"]]), new Set([NaN, -0]), [-0], { k: undefined }, 10n);
class Point { constructor() { this.x = 1; } }
console.log(new Point(), function greet() {}, [1.5, "it's"], "%s costs %d", "pen", 2);
const o = { name: "loop" }; o.self = o;
console.log(o);
console.table([{ a: 1 }]);
console.group("g"); console.count(); console.groupEnd();`);
    expect(lastSnap(snaps).stdout).toEqual([
      "[ 1, <1 empty item>, 3 ] Map(1) { 1 => 'a' } Set(2) { NaN, 0 } [ -0 ] { k: undefined } 10n",
      `Point { x: 1 } [Function: greet] [ 1.5, "it's" ] %s costs %d pen 2`,
      "<ref *1> { name: 'loop', self: [Circular *1] }",
      '┌─────────┬───┐',
      '│ (index) │ a │',
      '├─────────┼───┤',
      '│ 0       │ 1 │',
      '└─────────┴───┘',
      'g',
      '  default: 1',
    ]);
  });

  it('never calls a getter or toJSON to print an object (#43)', () => {
    const snaps = runPipeline(`let reads = 0;
const o = { get total() { reads++; return 1; }, toJSON() { reads += 10; } };
console.log(o);
console.log(reads);`);
    expect(lastSnap(snaps).stdout).toEqual(['{ total: [Getter], toJSON: [Function: toJSON] }', '0']);
  });

  it('adds a last step for output written after the last step, on the way out of an uncaught exception (#43)', () => {
    const result = runPipelineResult(`function f() {
  try {
    throw new Error("boom");
  } finally {
    console.log("cleanup");
  }
}
f();`);
    if (result.type !== 'result') throw new Error('expected a result');
    const [before, last] = result.snapshots.slice(-2);
    expect(before.stdout).toEqual([]);
    expect(last.stdout).toEqual(['cleanup']);
    expect(last.line).toBe(before.line);
    expect(result.error?.message).toBe('Error: boom');
  });

  it('accumulates stdout across steps', () => {
    const snaps = runPipeline(`console.log("first");
console.log("second");`);

    const last = lastSnap(snaps);
    expect(last.stdout).toContain('first');
    expect(last.stdout).toContain('second');
  });

  // ── Infinite loop guard ──

  it('stops an infinite loop, keeping its steps and saying why', () => {
    const result = runPipelineResult('let n = 0;\nwhile (true) { n++; }');
    expect(result.type).toBe('result');
    if (result.type !== 'result') return;
    expect(result.snapshots.length).toBeGreaterThan(0);
    expect(result.error?.kind).toBe('limit');
    expect(result.error?.message).toMatch(/Infinite loop|Stopped after 5000 steps/);
  });

  // ── Snapshot limit ──

  it('caps snapshots at 5000, then stops the program with a notice', () => {
    // A loop that generates many snapshots
    const result = runPipelineResult(`let x = 0;
for (let i = 0; i < 5000; i++) {
  x++;
}`);
    if (result.type !== 'result') throw new Error('expected a result');
    expect(result.snapshots.length).toBe(5000);
    expect(result.error).toEqual({
      kind: 'limit',
      message: 'Stopped after 5000 steps, the most that can be shown. Your code may contain an infinite loop.',
    });
  });

  // ── Runs that end early keep their steps (#7) ──

  it('keeps the steps before an uncaught exception, including the throw', () => {
    const result = runPipelineResult(`let a = 1;
function fail(x) {
  if (x > 0) throw new RangeError('too big: ' + x);
  return x;
}
let b = 2;
fail(a + b);
let c = 3;`);
    if (result.type !== 'result') throw new Error('expected a result');
    expect(result.error).toEqual({ kind: 'exception', message: 'RangeError: too big: 3', stderr: 'Uncaught RangeError: too big: 3' });
    const last = result.snapshots[result.snapshots.length - 1];
    expect(last.line).toBe(3); // the throw statement
    expect(last.callStack.map(f => f.name)).toContain('fail');
    expect(result.snapshots.some(s => s.line === 8)).toBe(false);
  });

  it('reports a runtime TypeError with the steps before it', () => {
    const result = runPipelineResult('let o = null;\nlet x = 1;\nlet y = o.field;');
    if (result.type !== 'result') throw new Error('expected a result');
    expect(result.error?.kind).toBe('exception');
    expect(result.error?.message).toMatch(/^TypeError: /);
    expect(result.snapshots.length).toBeGreaterThan(0);
  });

  it('reports a thrown non-Error value as it is', () => {
    const result = runPipelineResult('let x = 1;\nthrow "plain string";');
    if (result.type !== 'result') throw new Error('expected a result');
    expect(result.error).toEqual({ kind: 'exception', message: 'plain string', stderr: 'Uncaught plain string' });
  });

  it('adds no error to a run that finishes normally', () => {
    const result = runPipelineResult('let x = 1;');
    expect(result).toMatchObject({ type: 'result' });
    expect((result as { error?: unknown }).error).toBeUndefined();
  });

  // ── Snapshot structure ──

  it('snapshots have required fields', () => {
    const snaps = runPipeline('let x = 1;');

    for (const snap of snaps) {
      expect(snap).toHaveProperty('step');
      expect(snap).toHaveProperty('line');
      expect(snap).toHaveProperty('callStack');
      expect(snap).toHaveProperty('heap');
      expect(snap).toHaveProperty('stdout');
      expect(typeof snap.step).toBe('number');
      expect(typeof snap.line).toBe('number');
      expect(Array.isArray(snap.callStack)).toBe(true);
      expect(Array.isArray(snap.heap)).toBe(true);
      expect(Array.isArray(snap.stdout)).toBe(true);
    }
  });

  it('first frame is always Global', () => {
    const snaps = runPipeline('let x = 1;');

    for (const snap of snaps) {
      expect(snap.callStack[0].name).toBe('Global');
    }
  });

  // ── this context ──

  it('captures this context in methods', () => {
    const snaps = runPipeline(`let obj = {
  x: 42,
  getX: function() { return this.x; }
};
obj.getX();`);

    // Some snapshot inside getX should have thisArg
    const hasThis = snaps.some(s =>
      s.callStack.some(f => f.thisArg !== undefined)
    );
    expect(hasThis).toBe(true);
  });

  // ── Classes ──

  it('captures class instances on heap as "class" type', () => {
    const snaps = runPipeline(`class Foo {
  constructor(val) { this.val = val; }
}
let f = new Foo(10);`);

    const last = lastSnap(snaps);
    const classObj = last.heap.find(h => h.objectType === 'class');
    expect(classObj).toBeDefined();
    expect(classObj!.label).toBe('Foo');
  });

  it('handles derived class constructors without reading this before super()', () => {
    // Regression: __pushFrame__ used to pass `this` as the 5th arg even in a
    // derived class constructor. JS throws ReferenceError if `this` is read
    // before super() returns in a derived constructor.
    expect(() => runPipeline(`
class Animal {
  constructor(name) { this.name = name; }
  speak() { return this.name + ' makes a sound'; }
}
class Dog extends Animal {
  constructor(name, breed) {
    super(name);
    this.breed = breed;
  }
  speak() { return super.speak() + ' (woof!)'; }
}
let d = new Dog('Rex', 'Lab');
let s = d.speak();
`)).not.toThrow();
  });

  it('preserves per-iteration let bindings in for-loop closures', () => {
    // Regression: the instrumenter used to extract `let i = 0` out of the
    // for-init into the parent block and move `i++` into the body, both of
    // which collapsed the per-iteration bindings into a single shared one.
    // Closures created inside the body all saw the final value of `i`.
    const snaps = runPipeline(`
let funcs = [];
for (let i = 0; i < 3; i++) funcs.push(() => i);
let results = funcs.map(f => f());
`);
    const last = lastSnap(snaps);
    const results = findVar(last, 'results');
    expect(results?.value.type).toBe('ref');
    const arr = last.heap.find(h => h.id === (results!.value as { heapId: string }).heapId);
    expect(arr?.properties.map(p => (p.value as { value: number }).value)).toEqual([0, 1, 2]);
  });

  it('keeps the Global frame current inside a function, leaving out names not yet declared (#45)', () => {
    const snaps = runPipeline(`let total = 0;
function add(n) {
  total += n;
  const x = total;
  return x;
}
add(5);
let later = 1;`);
    const inside = snaps.find(s => s.line === 4 && s.callStack.length === 2);
    expect(inside && findVar(inside, 'total', 0)?.value).toEqual({ type: 'number', value: 5 });
    // later is in its temporal dead zone while add runs
    expect(inside?.callStack[0].variables.map(v => v.name)).toEqual(['add', 'total']);
    expect(lastSnap(snaps).callStack[0].variables.map(v => v.name)).toEqual(['add', 'total', 'later']);
  });

  // ── #48: values drawn as themselves ──

  it('draws NaN, the infinities and -0 as themselves, also after JSON (#48)', () => {
    const last = lastSnap(runPipeline(`const bad = 0 / 0;
const values = [NaN, Infinity, -Infinity, -0, 1];
const stats = { max: -Infinity, zero: -0 };`));
    expect(findVar(last, 'bad')?.value).toEqual({ type: 'number', value: null, display: 'NaN' });
    const values = last.heap.find(h => h.objectType === 'array')!;
    expect(values.properties.map(p => (p.value as { display?: string }).display)).toEqual(['NaN', 'Infinity', '-Infinity', '-0', undefined]);
    const stats = last.heap.find(h => h.objectType === 'object')!;
    expect(stats.properties.map(p => [p.key, (p.value as { display?: string }).display])).toEqual([['max', '-Infinity'], ['zero', '-0']]);
  });

  it('draws holes as empty, and Symbol keys as [Symbol(…)] (#48)', () => {
    const last = lastSnap(runPipeline(`const sparse = [1, , 3];
sparse.length = 5;
const id = Symbol("id");
const user = { name: "Ann", [id]: 7 };`));
    const sparse = last.heap.find(h => h.objectType === 'array')!;
    expect(sparse.properties.map(p => p.value.type)).toEqual(['number', 'empty', 'number', 'empty', 'empty']);
    const user = last.heap.find(h => h.objectType === 'object')!;
    expect(user.properties.map(p => p.key)).toEqual(['name', '[Symbol(id)]']);
  });

  it("draws a Map's keys as values: an object key is a reference to its object (#48)", () => {
    const last = lastSnap(runPipeline(`const owner = { name: "Ann" };
const scores = new Map([[owner, 90], [1, "one"], ["1", "string one"]]);`));
    const map = last.heap.find(h => h.objectType === 'map')!;
    const ownerId = (findVar(last, 'owner')!.value as { heapId: string }).heapId;
    expect(map.properties.map(p => p.keyValue)).toEqual([
      { type: 'ref', heapId: ownerId },
      { type: 'number', value: 1 },
      { type: 'string', value: '1' },
    ]);
    expect(map.properties[0].key).toBe('#' + ownerId);
  });

  it("gives each Map entry a key text of its own: 1, '1' and 1n are three keys (#57)", () => {
    const snaps = runPipeline(`const m = new Map([[1, "a"], ["1", "b"], [1n, "c"], ["", "d"]]);
m.set("1", "B");`);
    const map = lastSnap(snaps).heap.find(h => h.objectType === 'map')!;
    expect(map.properties.map(p => p.key)).toEqual(['1', "'1'", '1n', "''"]);
    // so only the entry that changed is flagged as changed
    const before = snaps[snaps.length - 2].heap.find(h => h.objectType === 'map')!;
    expect(map.properties.filter((p, i) => p.value !== before.properties[i].value && JSON.stringify(p.value) !== JSON.stringify(before.properties[i].value)).map(p => p.key)).toEqual(["'1'"]);
  });

  // ── #46: code the instrumenter used to skip ──

  it('steps through a labeled loop, and stops an endless one at the step cap (#46)', () => {
    const snaps = runPipeline(`let found = null;
search: for (let r = 0; r < 3; r++) {
  for (let c = 0; c < 3; c++) {
    if (r * c === 2) {
      found = [r, c];
      break search;
    }
  }
}
const done = found;`);
    expect(snaps.some(s => s.line === 5)).toBe(true);
    expect(lastSnap(snaps).callStack.map(f => f.name)).toEqual(['Global']);
    const endless = runPipelineResult(`let n = 0;
spin: while (true) {
  n++;
}`);
    expect(endless.type === 'result' && endless.error?.kind).toBe('limit');
  });

  it("gives a class field's arrow function and a static block frames and steps (#46)", () => {
    const snaps = runPipeline(`class Counter {
  count = 0;
  bump = () => {
    this.count++;
  };
  static made = 0;
  static {
    Counter.made = 1;
  }
}
const c = new Counter();
c.bump();`);
    const inBump = snaps.find(s => s.line === 4);
    expect(inBump?.callStack.map(f => f.name)).toEqual(['Global', 'bump']);
    const inStatic = snaps.find(s => s.line === 8);
    expect(inStatic?.callStack.map(f => f.name)).toEqual(['Global', '<static_initializer>']);
  });

  it('steps into a function behind ! or new (#46)', () => {
    const snaps = runPipeline(`!function setup() {
  const ready = true;
}();
const p = new Promise(function executor(resolve) {
  resolve(1);
});`);
    expect(snaps.find(s => s.line === 2)?.callStack.map(f => f.name)).toEqual(['Global', 'setup']);
    expect(snaps.find(s => s.line === 5)?.callStack.map(f => f.name)).toEqual(['Global', 'executor']);
  });

  // ── #44: frames leave the stack with their code ──

  /** Each step's frames, as "Global>f>for{}". */
  const stacks = (snaps: ExecutionSnapshot[]) => snaps.map(s => s.callStack.map(f => f.name + (f.isBlockScope ? '{}' : '')).join('>'));

  it('pops a loop frame on break, continue and a labeled break (#44)', () => {
    const snaps = runPipeline(`const words = ["a", "bb", "ccc"];
let long = null;
for (const w of words) {
  if (w.length < 2) continue;
  long = w;
  break;
}
let pairs = 0;
outer: for (let i = 0; i < 3; i++) {
  for (let j = 0; j < 3; j++) {
    if (i + j === 2) break outer;
    pairs++;
  }
}
let n = 0;
while (true) {
  let next = n + 1;
  if (next > 2) break;
  n = next;
}
const done = true;`);
    const last = lastSnap(snaps);
    expect(last.callStack.map(f => f.name)).toEqual(['Global']);
    expect(findVar(last, 'long')?.value).toEqual({ type: 'string', value: 'bb' });
    expect(findVar(last, 'pairs')?.value).toEqual({ type: 'number', value: 2 });
    expect(findVar(last, 'n')?.value).toEqual({ type: 'number', value: 2 });
    // never two frames of the same loop at once
    expect(stacks(snaps).some(st => /for...of{}>for...of|for{}>for{}>for{}/.test(st))).toBe(false);
  });

  it('pops a loop frame when a throw leaves the loop at the top level (#44)', () => {
    const snaps = runPipeline(`let seen = 0;
try {
  for (const x of [1, 2, 3]) {
    seen = x;
    if (x === 2) throw new Error("stop");
  }
} catch (e) {
  seen = -seen;
}
const after = seen;`);
    const last = lastSnap(snaps);
    expect(last.callStack.map(f => f.name)).toEqual(['Global']);
    expect(findVar(last, 'after')?.value).toEqual({ type: 'number', value: -2 });
  });

  it("shows a generator's frame only while its body runs, with its locals kept (#44)", () => {
    const snaps = runPipeline(`function* count(limit) {
  let i = 0;
  while (i < limit) {
    yield i;
    i++;
  }
}
const seen = [];
for (const v of count(2)) {
  seen.push(v);
}
const total = seen.length;`);
    const st = stacks(snaps);
    // the caller's steps (seen.push) never show the suspended generator
    const pushes = snaps.filter(s => s.line === 10);
    expect(pushes.length).toBe(2);
    for (const s of pushes) expect(s.callStack.map(f => f.name)).toEqual(['Global', 'for...of']);
    // resumed after the first yield (by the loop, between iterations), the generator has its i again
    const resumed = snaps.find(s => s.line === 5);
    expect(resumed?.callStack.map(f => f.name)).toEqual(['Global', 'count']);
    expect(resumed && findVar(resumed, 'i', 1)?.value).toEqual({ type: 'number', value: 0 });
    expect(st[st.length - 1]).toBe('Global');
    expect(findVar(lastSnap(snaps), 'total')?.value).toEqual({ type: 'number', value: 2 });
  });

  it("drops a generator's frames on return() and throw() (#44)", () => {
    const snaps = runPipeline(`function* g() {
  try {
    yield 1;
    yield 2;
  } finally {
    console.log("cleanup");
  }
}
const a = g();
a.next();
a.return(5);
const b = g();
b.next();
let caught = null;
try { b.throw(new Error("x")); } catch (e) { caught = e.message; }
const end = caught;`);
    const last = lastSnap(snaps);
    expect(last.callStack.map(f => f.name)).toEqual(['Global']);
    expect(last.stdout).toEqual(['cleanup', 'cleanup']);
    // the finally ran with the generator's frame back on the stack
    const cleanup = snaps.filter(s => s.line === 6);
    expect(cleanup.map(s => s.callStack.map(f => f.name).join('>'))).toEqual(['Global>g', 'Global>g']);
  });

  it("takes an async function's frame off the stack at await (#44)", () => {
    const snaps = runPipeline(`async function load(id) {
  const data = await Promise.resolve(id * 2);
  return data;
}
function start() {
  load(3);
  const next = "after";
  return next;
}
const r = start();`);
    // back in start after load awaited: load's frame is gone
    const after = snaps.find(s => s.line === 7);
    expect(after?.callStack.map(f => f.name)).toEqual(['Global', 'start']);
    expect(lastSnap(snaps).callStack.map(f => f.name)).toEqual(['Global']);
  });

  it('pops the call-stack frame when a throw propagates out of a function', () => {
    // Regression: throws were not handled by the return-wrapping machinery,
    // so a function frame leaked onto the call stack whenever an exception
    // crossed a function boundary. The fix wraps each function body in a
    // synthetic try/finally whose __leave__ pops its frame (#44).
    // Trailing assignment forces a snapshot to be emitted *after* the
    // synthetic catch has popped the frames; without it the last snapshot
    // would land mid-throw, before cleanup runs.
    const cases = [
      `function inner() { throw new Error('x'); }
       function outer() { inner(); }
       try { outer(); } catch (e) {}
       let __after = 1;`,
      `function f() {
         for (let i = 0; i < 5; i++) if (i === 2) throw new Error('x');
       }
       try { f(); } catch (e) {}
       let __after = 1;`,
    ];
    for (const src of cases) {
      const snaps = runPipeline(src);
      const last = lastSnap(snaps);
      expect(last.callStack.length).toBe(1);
    }
  });

  it('pops the call-stack frame when return exits via try/catch/loop/switch', () => {
    // Regression: returns nested inside try/catch/finally/for/while/switch
    // never had __popFrame__ wrapping, so the function frame leaked onto
    // every subsequent visualization.
    const cases = [
      `function f() { try { return 1; } catch (e) {} } f();`,
      `function f() { try { throw new Error('x'); } catch (e) { return 1; } } f();`,
      `function f() { try { return 1; } finally { } } f();`,
      `function f() { for (let i = 0; i < 3; i++) return i; } f();`,
      `function f() { while (true) return 1; } f();`,
      `function f() { do { return 1; } while (false); } f();`,
      `function f(n) { switch (n) { case 1: return 'a'; default: return 'b'; } } f(1);`,
    ];
    for (const src of cases) {
      const snaps = runPipeline(src);
      const last = lastSnap(snaps);
      // After the top-level call completes, only the Global frame should remain.
      expect(last.callStack.length).toBe(1);
    }
  });

  it('does not invoke user getters/setters while serializing the heap', () => {
    // Regression: serialization used to call obj[key] for every own key,
    // which fires getter functions. A getter that reads `this` re-enters
    // the runtime and recurses without bound.
    expect(() => runPipeline(`
let o = {
  _x: 0,
  get x() { return this._x; },
  set x(v) { this._x = v * 2; }
};
o.x = 5;
let r = o.x;
`)).not.toThrow();
  });

  // ── Functions on heap ──

  it('captures functions on heap', () => {
    const snaps = runPipeline(`function greet() { return "hi"; }
let f = greet;`);

    const last = lastSnap(snaps);
    const funcObj = last.heap.find(h => h.objectType === 'function');
    expect(funcObj).toBeDefined();
  });

  // ── Full example regression tests ──

  it('runs Variables & Types example end-to-end', () => {
    const snaps = runPipeline(`let num = 42;
let str = "hello";
let bool = true;
let nothing = null;
let undef = undefined;
console.log(num, str, bool, nothing, undef);`);

    expect(snaps.length).toBeGreaterThan(5);
    const last = lastSnap(snaps);
    expect(last.stdout.length).toBeGreaterThan(0);
  });

  it('runs For Loop example end-to-end', () => {
    const snaps = runPipeline(`let sum = 0;
for (let i = 1; i <= 5; i++) {
  sum += i;
}
console.log("Sum:", sum);`);

    const last = lastSnap(snaps);
    const sum = findVar(last, 'sum');
    expect(sum?.value).toEqual({ type: 'number', value: 15 });
    expect(last.stdout.some(s => s.includes('15'))).toBe(true);
  });

  it('runs Recursion example end-to-end', () => {
    const snaps = runPipeline(`function factorial(n) {
  if (n <= 1) return 1;
  return n * factorial(n - 1);
}
let result = factorial(5);
console.log("5! =", result);`);

    const last = lastSnap(snaps);
    const result = findVar(last, 'result');
    expect(result?.value).toEqual({ type: 'number', value: 120 });
  });

  it('runs Closures example end-to-end', () => {
    const snaps = runPipeline(`function makeCounter() {
  let count = 0;
  return function increment() {
    count++;
    return count;
  };
}
let counter = makeCounter();
console.log(counter());
console.log(counter());
console.log(counter());`);

    const last = lastSnap(snaps);
    expect(last.stdout).toContain('1');
    expect(last.stdout).toContain('2');
    expect(last.stdout).toContain('3');
  });

  it('runs Linked List example end-to-end', () => {
    const snaps = runPipeline(`function createNode(value, next) {
  return { value: value, next: next };
}
let list = null;
for (let i = 3; i >= 1; i--) {
  list = createNode(i, list);
}
let current = list;
while (current !== null) {
  console.log(current.value);
  current = current.next;
}`);

    const last = lastSnap(snaps);
    expect(last.stdout).toContain('1');
    expect(last.stdout).toContain('2');
    expect(last.stdout).toContain('3');
  });

  it('runs Objects & Methods example end-to-end', () => {
    const snaps = runPipeline(`let person = {
  name: "Alice",
  age: 25,
  greet: function() {
    return "Hi, I'm " + this.name;
  }
};
console.log(person.greet());
person.age = 26;
console.log(person.name, "is", person.age);`);

    const last = lastSnap(snaps);
    expect(last.stdout.some(s => s.includes("Alice"))).toBe(true);
  });

  it('runs Classes example end-to-end', () => {
    const snaps = runPipeline(`class Animal {
  constructor(name, sound) {
    this.name = name;
    this.sound = sound;
  }
  speak() {
    return this.name + " says " + this.sound;
  }
}
let cat = new Animal("Cat", "meow");
let dog = new Animal("Dog", "woof");
console.log(cat.speak());
console.log(dog.speak());`);

    const last = lastSnap(snaps);
    expect(last.stdout.some(s => s.includes("Cat says meow"))).toBe(true);
    expect(last.stdout.some(s => s.includes("Dog says woof"))).toBe(true);
  });
});

/**
 * Steps follow pythontutor.com (#24): a step shows the state before its line
 * runs. Each step is written as its line, then each frame with its variables
 * (`return ↵` as `ret`), and `?` for a condition's result.
 */
describe('steps as pythontutor.com takes them (#24)', () => {
  const show = (v: { type: string; value?: unknown }) => (v.type === 'undefined' ? 'undefined' : v.type === 'ref' ? 'ref' : String(v.value));
  const steps = (source: string) => runPipeline(source).map(s =>
    `${s.line}${s.condition ? `?${s.condition.result}` : ''} ` + s.callStack.map(f =>
      `${f.name}(${f.variables.map(v => `${v.name === 'return ↵' ? 'ret' : v.name}=${show(v.value as { type: string; value?: unknown })}`).join(',')})`).join(' > '));

  it('shows the state before each line runs, and the final state last', () => {
    const snaps = runPipeline('let x = 1;\nlet y = x + 1;\nconsole.log(y);');
    expect(steps('let x = 1;\nlet y = x + 1;\nconsole.log(y);')).toEqual([
      '1 Global()',
      '2 Global(x=1)',
      '3 Global(x=1,y=2)',
      '3 Global(x=1,y=2)',
    ]);
    expect(snaps.map(s => s.stdout)).toEqual([[], [], [], ['2']]);
  });

  it('enters a function with its parameters bound, and returns with its value, or undefined at its closing brace', () => {
    expect(steps(`function add(a, b) {
  let s = a + b;
  return s;
}
function hello() {
  console.log("hi");
}
let r = add(1, 2);
hello();`).map(s => s.replace(/add=ref,hello=ref,?/, ''))).toEqual([
      '8 Global()',
      '2 Global() > add(a=1,b=2)',
      '3 Global() > add(a=1,b=2,s=3)',
      '3 Global() > add(a=1,b=2,s=3,ret=3)',
      '9 Global(r=3)',
      '6 Global(r=3) > hello()',
      '7 Global(r=3) > hello(ret=undefined)',
      '9 Global(r=3)',
    ]);
  });

  it('steps at each loop test with the loop variable as it is then, and takes no step without a line', () => {
    const lines = steps('let sum = 0;\nfor (let i = 0; i < 2; i++) {\n  sum += i;\n}');
    expect(lines).toEqual([
      '1 Global()',
      '2?true Global(sum=0) > for(i=0)',
      '3 Global(sum=0) > for(i=0)',
      '2?true Global(sum=0) > for(i=1)',
      '3 Global(sum=0) > for(i=1)',
      '2?false Global(sum=1) > for(i=2)',
      '2 Global(sum=1)',
    ]);
    expect(runPipeline('let n = 0;\nwhile (n < 2) {\n  let sq = n * n;\n  n++;\n}').every(s => s.line > 0)).toBe(true);
  });

  it('takes one step for statements sharing a line, except a call or the next iteration', () => {
    expect(steps('let a = 1; let b = 2;\nwhile (a < 3) a++;')).toEqual([
      '1 Global()',
      '2?true Global(a=1,b=2)',
      '2?true Global(a=2,b=2)',
      '2?false Global(a=3,b=2)',
      '2 Global(a=3,b=2)',
    ]);
    expect(steps('[1, 2].forEach(x => console.log(x));')).toEqual([
      '1 Global()',
      '1 Global() > <anonymous>(x=1)',
      '1 Global() > <anonymous>(x=1,ret=undefined)',
      '1 Global() > <anonymous>(x=2)',
      '1 Global() > <anonymous>(x=2,ret=undefined)',
      '1 Global()',
    ]);
    expect(steps('for (const v of [10, 20]) {\n  console.log(v);\n}').slice(1, 3)).toEqual([
      '2 Global() > for...of(v=10)',
      '2 Global() > for...of(v=20)',
    ]);
  });

  it('ends at the line that ran last', () => {
    const snaps = runPipeline('let k = 2;\nswitch (k) {\n  case 2:\n    console.log("two");\n    break;\n  default:\n    console.log("other");\n}');
    expect(snaps.map(s => s.line)).toEqual([1, 2, 4, 5, 5]);
    expect(lastSnap(snaps).stdout).toEqual(['two']);
  });

  it('names a frame as JavaScript names the function: a class member, a constructor by its class, a variable', () => {
    expect(steps('class Box {\n  constructor(v) { this.v = v; }\n  get() { return this.v; }\n}\nconst twice = n => n * 2;\nconst b = new Box(3);\ntwice(b.get());')
      .map(s => s.split(' > ').slice(1).map(f => f.replace(/\(.*/, '')).join(' > ')).filter(Boolean)).toEqual(['Box', 'Box', 'get', 'get', 'twice', 'twice']);
  });
});

/** A heap object a value refers to in a snapshot. */
function heapOf(snap: ExecutionSnapshot, value: unknown) {
  const ref = value as { type?: string; heapId?: string } | undefined;
  return snap.heap.find(h => ref?.type === 'ref' && h.id === ref.heapId);
}

describe('the runtime on its own terms (#87, #88)', () => {
  it("keeps the program's globals apart from the runtime's: its own Date, Map and postMessage, the global object's names", () => {
    const snaps = runPipeline(`class Date { constructor(y) { this.y = y; } }
function Map() { this.cells = []; }
function postMessage(text) { return 'sent ' + text; }
var mine = 1;
console.log(new Date(1776).y, new Map().cells.length, postMessage('hi'), Object.keys(globalThis));
const g = globalThis;`);
    const last = lastSnap(snaps);
    expect(last.stdout).toEqual(["1776 0 sent hi [ 'Map', 'postMessage', 'mine' ]"]);
    // The global object is a card of its own, not the browser's names.
    expect(heapOf(last, findVar(last, 'g')?.value)).toMatchObject({ objectType: 'object', label: 'globalThis', properties: [] });
  });

  it('draws a step without calling a getter, a proxy trap, or a method the program replaced', () => {
    const snaps = runPipeline(`let calls = 0;
const counted = { get v() { calls++; return 1; } };
const p = new Proxy({ a: 1 }, { get() { calls++; }, ownKeys() { calls++; return []; }, getPrototypeOf() { calls++; return null; } });
class Logged extends Map { forEach(cb) { calls++; super.forEach(cb); } }
const m = new Logged([[1, 2]]);
Object.keys = function () { calls++; return []; };
Array.prototype.push = function () { calls++; return 0; };
console.log(calls);`);
    const last = lastSnap(snaps);
    expect(last.stdout).toEqual(['0']);
    expect(heapOf(last, findVar(last, 'counted')?.value)?.properties).toEqual([{ key: 'v', value: { type: 'string', value: '<getter>' } }]);
    expect(heapOf(last, findVar(last, 'p')?.value)?.properties).toEqual([{ key: 'a', value: { type: 'number', value: 1 } }]);
    expect(heapOf(last, findVar(last, 'm')?.value)?.objectType).toBe('map');
  });

  it('draws an invalid date as Invalid Date, also as a return value', () => {
    const snaps = runPipeline(`function parse(text) {
  return new Date(text);
}
const d = parse('31/12/2020');`);
    const ret = snaps.find(s => s.callStack[s.callStack.length - 1].variables.some(v => v.name === 'return ↵'))!;
    const value = ret.callStack[ret.callStack.length - 1].variables.find(v => v.name === 'return ↵')!.value;
    expect(heapOf(ret, value)).toMatchObject({ objectType: 'date', label: 'Invalid Date' });
  });
});

describe('closure variables (#90)', () => {
  it("shows the outer variables a function closes over, not its own of the same name", () => {
    const snaps = runPipeline(`function createCart() {
  const items = [];
  let total = 0;
  return {
    add(price) {
      items.push(price);
      let total = items.reduce((a, b) => a + b, 0);
      return total;
    },
  };
}
console.log(createCart().add(5));`);
    expect(lastSnap(snaps).stdout).toEqual(['5']);
    const inAdd = snaps.filter(s => s.callStack[s.callStack.length - 1].name === 'add');
    expect(inAdd.length).toBeGreaterThan(0);
    for (const s of inAdd) expect(s.callStack[s.callStack.length - 1].closureVars?.map(v => v.name)).toEqual(['items']);
  });

  it('leaves out a closure variable still in its temporal dead zone (a helper declared at the bottom)', () => {
    const snaps = runPipeline(`function solve() {
  const scale = 2;
  const answer = helper(3);
  return answer;
  function helper(x) {
    return x * x * scale;
  }
}
console.log(solve());`);
    expect(lastSnap(snaps).stdout).toEqual(['18']);
    const inHelper = snaps.find(s => s.callStack[s.callStack.length - 1].name === 'helper')!;
    expect(inHelper.callStack[inHelper.callStack.length - 1].closureVars?.map(v => v.name)).toEqual(['helper', 'scale']);
  });
});

describe('frames and heap (#93)', () => {
  it("keeps a var declared in a block in its function's frame after the block, and a sloppy block function", () => {
    const snaps = runPipeline(`for (var i = 0; i < 2; i++) {
  var sq = i * i;
}
if (true) {
  var msg = 'hi';
  function greet() { return 'hello'; }
}
console.log(sq, msg, greet());`);
    const names = lastSnap(snaps).callStack[0].variables.map(v => v.name);
    expect(names).toEqual(expect.arrayContaining(['i', 'sq', 'msg', 'greet']));
    expect(lastSnap(snaps).stdout).toEqual(['1 hi hello']);
  });

  it("shows a derived constructor's this once super() returns", () => {
    const snaps = runPipeline(`class Animal {
  constructor(name) {
    this.name = name;
  }
}
class Dog extends Animal {
  constructor(name) {
    super(name);
    this.tricks = 0;
  }
}
new Dog('Rex');`);
    const atTricks = snaps.find(s => s.line === 9)!;
    const dog = atTricks.callStack[atTricks.callStack.length - 1];
    expect(dog.name).toBe('Dog');
    expect(heapOf(atTricks, dog.thisArg)?.properties.map(p => p.key)).toEqual(['name']);
  });

  it("draws private fields and static members, a class's own name, and computed method names", () => {
    const snaps = runPipeline(`class Account {
  static count = 0;
  #balance = 10;
  *[Symbol.iterator]() {
    yield this.#balance;
  }
  ['to' + 'Text']() {
    return 'account';
  }
}
const acct = new Account();
const items = [...acct];
acct.toText();
const withGetter = { get total() { return 1; } };`);
    const last = lastSnap(snaps);
    const acct = heapOf(last, findVar(last, 'acct')?.value)!;
    expect(acct).toMatchObject({ objectType: 'class', label: 'Account' });
    expect(acct.properties).toEqual([{ key: '#balance', value: { type: 'number', value: 10 } }]);
    expect(heapOf(last, findVar(last, 'Account')?.value)?.properties).toEqual([{ key: 'count', value: { type: 'number', value: 0 } }]);
    expect(heapOf(last, findVar(last, 'withGetter')?.value)).toMatchObject({ objectType: 'object', label: '' });
    const frameNames = new Set(snaps.flatMap(s => s.callStack.map(f => f.name)));
    expect([...frameNames]).toEqual(expect.arrayContaining(['[Symbol.iterator]', 'toText']));
  });

  it('says a BigInt is one, marks entries past 50, and shows variables named like __count__', () => {
    const snaps = runPipeline(`const big = 10n;
const o = {};
for (let k = 0; k < 52; k++) o['k' + k] = k;
const s = new Set();
for (let k = 0; k < 53; k++) s.add(k);
let __count__ = 1;`);
    const last = lastSnap(snaps);
    expect(findVar(last, 'big')?.value).toEqual({ type: 'bigint', value: '10', display: '10n' });
    expect(heapOf(last, findVar(last, 'o')?.value)?.properties.at(-1)).toEqual({ key: '...', value: { type: 'string', value: '(2 more)' } });
    expect(heapOf(last, findVar(last, 's')?.value)?.properties.at(-1)).toEqual({ key: '...', value: { type: 'string', value: '(3 more)' } });
    expect(findVar(last, '__count__')?.value).toEqual({ type: 'number', value: 1 });
  });
});
