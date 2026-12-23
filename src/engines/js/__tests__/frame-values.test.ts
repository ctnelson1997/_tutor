/**
 * What the frames of a step hold, against V8's debugger paused at the same
 * place: every frame's variables as they are then, not as they were when the
 * frame last took a step. scripts/js-steps.ts compares whole programs; these
 * are the differences it found (#143), since fixed.
 */
import { format } from 'node:util';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import type { ExecutionSnapshot, RuntimeValue, StackFrame } from '../../../types/snapshot';
import { runJsTutor } from './node/harness';

async function steps(source: string): Promise<ExecutionSnapshot[]> {
  const reply = await runJsTutor(source);
  if (reply.type !== 'result' || reply.error) throw new Error(JSON.stringify(reply.type === 'result' ? reply.error : reply));
  return reply.snapshots;
}

/** A value as the student reads it, arrays and objects by what is on their cards. */
function shown(s: ExecutionSnapshot, v: RuntimeValue | undefined): unknown {
  if (!v) return undefined;
  if (v.type !== 'ref') return v.value ?? v.type;
  const obj = s.heap.find(o => o.id === v.heapId)!;
  if (obj.objectType === 'array') return obj.properties.map(p => shown(s, p.value));
  return Object.fromEntries(obj.properties.map(p => [p.key, shown(s, p.value)]));
}
const frame = (s: ExecutionSnapshot, name: string): StackFrame | undefined => s.callStack.find(f => f.name === name);
const variable = (s: ExecutionSnapshot, f: string, name: string) => {
  // A loop's variables are in frames of their own above their function's
  const from = s.callStack.findIndex(x => x.name === f);
  for (const x of s.callStack.slice(from)) {
    const found = x.variables.find(v => v.name === name);
    if (found) return shown(s, found.value);
  }
  return undefined;
};
/** The step where a function returns: the one that shows `return ↵`. */
const returnOf = (snaps: ExecutionSnapshot[], name: string) => snaps.find(s => frame(s, name)?.variables.some(v => v.name === 'return ↵'))!;

describe("a function's return step", () => {
  it('shows what the last statement did to an object the program can still reach', async () => {
    const snaps = await steps('const log = [];\nfunction add(x) {\n  log.push(x);\n}\nadd(1);');
    const s = returnOf(snaps, 'add');
    expect(shown(s, s.callStack[0].variables.find(v => v.name === 'log')!.value)).toEqual([1]);
  });

  it('shows the last assignment (#145)', async () => {
    const snaps = await steps('function f() {\n  let x = 1;\n  x = 2;\n}\nf();');
    expect(variable(returnOf(snaps, 'f'), 'f', 'x')).toBe(2);
  });

  it('shows what the last statement did to an object only the function has (#145)', async () => {
    const snaps = await steps('function swap(a) {\n  const t = a[0];\n  a[0] = a[1];\n  a[1] = t;\n}\nswap([1, 2]);');
    expect(variable(returnOf(snaps, 'swap'), 'swap', 'a')).toEqual([2, 1]);
  });

  it('shows what evaluating the returned value did (#145)', async () => {
    const snaps = await steps('function h() {\n  let k = 5;\n  return k++ + k;\n}\nh();');
    const s = returnOf(snaps, 'h');
    expect(variable(s, 'h', 'return ↵')).toBe(11);
    expect(variable(s, 'h', 'k')).toBe(6);
  });

  it('shows what the last statement did to a captured variable (#145)', async () => {
    const snaps = await steps('function make() {\n  const seen = [];\n  return x => {\n    seen.push(x);\n  };\n}\nmake()(7);');
    const s = snaps.filter(x => x.callStack.at(-1)!.variables.some(v => v.name === 'return ↵')).at(-1)!;
    expect(shown(s, s.callStack.at(-1)!.closureVars!.find(v => v.name === 'seen')!.value)).toEqual([7]);
  });
});

describe('a frame waiting on a call', () => {
  it('is up to date at the top level', async () => {
    const snaps = await steps('let n = 0;\n[1].forEach(x => {\n  n += x;\n  n += x;\n});');
    expect(snaps.some(s => s.line === 4 && s.callStack[0].variables.find(v => v.name === 'n' && shown(s, v.value) === 1))).toBe(true);
  });

  it('shows a variable as the callback changed it (#146)', async () => {
    const snaps = await steps('function sum(xs) {\n  let total = 0;\n  xs.forEach(x => {\n    total += x;\n    xs.length;\n  });\n  return total;\n}\nsum([5, 6]);');
    const inCallback = snaps.filter(s => s.line === 5);
    expect(inCallback.map(s => variable(s, 'sum', 'total'))).toEqual([5, 11]);
  });

  it('shows a variable set by the statement that makes the call (#146)', async () => {
    const snaps = await steps('function g(a) {\n  return a.length;\n}\nfunction f() {\n  let got = [1], n = g(got);\n}\nf();');
    expect(variable(snaps.find(s => frame(s, 'g'))!, 'f', 'got')).toEqual([1]);
  });

  it('shows a closure variable as the function it called changed it', async () => {
    const snaps = await steps('function make() {\n  let n = 0;\n  const add = () => {\n    n++;\n    n;\n  };\n  return () => { add(); };\n}\nconst up = make();\nup();');
    const inAdd = snaps.find(s => s.line === 5)!;
    expect(shown(inAdd, frame(inAdd, '<anonymous>')!.closureVars!.find(v => v.name === 'n')!.value)).toBe(1);
  });
});

describe('a step inside loops', () => {
  const nested = (open: string, close: string) => `${open}
  const a = [3, 2];
  let swaps = 0;
  for (let i = 0; i < 1; i++) {
    for (let j = 0; j < 1; j++) {
      const t = a[j];
      a[j] = a[j + 1];
      a[j + 1] = t;
      swaps++;
      j;
    }
  }
${close}`;
  /** a and swaps at each of the lines of the swap. */
  const swap = (snaps: ExecutionSnapshot[], name: string) => [7, 8, 9, 10].map(line => {
    const s = snaps.find(x => x.line === line)!;
    return [variable(s, name, 'a'), variable(s, name, 'swaps')];
  });
  const RIGHT = [[[3, 2], 0], [[2, 2], 0], [[2, 3], 0], [[2, 3], 1]];

  it('shows what each statement changed, at the top level', async () => {
    const snaps = await steps(nested('{}', ''));
    expect(swap(snaps, snaps[0].callStack[0].name)).toEqual(RIGHT);
  });

  it('shows what each statement changed, in a function (#170)', async () => {
    expect(swap(await steps(nested('function sort() {', '}\nsort();')), 'sort')).toEqual(RIGHT);
  });

  const shadowing = (open: string, close: string) => `${open}\n  let total = 1;\n  for (let i = 0; i < 1; i++) {\n    let total = 50;\n    total++;\n    i;\n  }\n${close}`;
  /** Each frame's own total at line 6, where the inner one is 51: the function's (or the Global frame's), then the block's. */
  const totals = (snaps: ExecutionSnapshot[], name: string) => {
    const s = snaps.find(x => x.line === 6)!;
    const own = (f: StackFrame) => shown(s, f.variables.find(v => v.name === 'total')?.value);
    return [own(frame(s, name)!), own(s.callStack.at(-1)!)];
  };

  it("shows a block's variable apart from the one it hides, in a function (#171)", async () => {
    expect(totals(await steps(shadowing('function f() {', '}\nf();')), 'f')).toEqual([1, 51]);
  });

  it("shows a block's variable apart from the one it hides, at the top level (#171)", async () => {
    const snaps = await steps(shadowing('{}', ''));
    expect(totals(snaps, snaps[0].callStack[0].name)).toEqual([1, 51]);
  });
});

describe("a function's frame", () => {
  const names = (s: ExecutionSnapshot) => s.callStack.filter(f => !f.isBlockScope).map(f => `${f.name}(${f.variables.map(v => v.name).join()})`).join(' > ');
  const program = (leave: string) => `function read(name) {\n  let open = true;\n  try {\n    ${leave}\n  } finally {\n    open = false;\n    open;\n  }\n}\ntry { read('a'); } catch {}`;

  it('is there while its finally block runs, after a throw', async () => {
    const inFinally = (await steps(program("throw new Error('no');"))).filter(s => s.line === 7);
    expect(inFinally.map(names)).toEqual(['Global(read) > read(name,open)']);
    expect(variable(inFinally[0], 'read', 'open')).toBe(false);
  });

  it('is there while its finally block runs, after a return (#168)', async () => {
    const inFinally = (await steps(program('return name.length;'))).filter(s => s.line === 7);
    expect(inFinally.map(names)).toEqual(['Global(read) > read(name,open)']);
    expect(variable(inFinally[0], 'read', 'open')).toBe(false);
  });

  it('is gone while the function waits in a for await loop (#172)', async () => {
    const snaps = await steps('async function show() {\n  for await (const x of [1, 2]) {\n    console.log(x);\n  }\n}\nshow();\nconst after = 1;\nconst last = 2;');
    expect(names(snaps.find(s => s.line === 8)!)).toBe('Global(show,after)');
  });

  it('is there while a default value of its parameters is worked out (#169)', async () => {
    const snaps = await steps('function nextId() {\n  return 7;\n}\nfunction makeUser(name, id = nextId()) {\n  return { name, id };\n}\nmakeUser("Ada");');
    expect(names(snaps.find(s => s.line === 2)!)).toMatch(/^Global\(.*\) > makeUser\(name.*\) > nextId\(\)$/);
  });

  it('is gone again when a default value throws, or belongs to a generator that has yet to start', async () => {
    const thrown = await steps("function need() {\n  throw new Error('no');\n}\nfunction f(a = need()) {\n  return a;\n}\ntry { f(); } catch {}\nconst after = 1;");
    expect(names(thrown.at(-1)!)).toBe('Global(need,f,after)');
    const waiting = await steps('function one() {\n  return 1;\n}\nfunction* count(from = one()) {\n  yield from;\n}\nconst a = count();\nconst b = count();\nconst got = [a.next().value, b.next().value];');
    expect(names(waiting.find(s => s.line === 8)!)).toBe('Global(one,count,a)');
    expect(names(waiting.find(s => s.line === 5)!)).toBe('Global(one,count,a,b) > count(from)');
    expect(shown(waiting.at(-1)!, waiting.at(-1)!.callStack[0].variables.find(v => v.name === 'got')!.value)).toEqual([1, 1]);
    expect(names(waiting.at(-1)!)).toBe('Global(one,count,a,b,got)');
  });

  it('passes through a function that delegates with yield*', async () => {
    const snaps = await steps('function* inner() {\n  yield 1;\n  return 2;\n}\nfunction* outer() {\n  const last = yield* inner();\n  yield last;\n}\nconst all = [...outer()];');
    expect(names(snaps.find(s => s.line === 2)!)).toMatch(/ > outer\(\) > inner\(\)$/);
    const last = snaps.at(-1)!;
    expect(shown(last, last.callStack[0].variables.find(v => v.name === 'all')!.value)).toEqual([1, 2]);
  });
});

describe('waiting on an iterator changes nothing the program sees', () => {
  it.each([
    ['yield* passes values in, and an exception on', `function* inner() { try { const got = yield 'a'; console.log('got', got); yield 'b'; } catch (e) { console.log('caught', e.message); return 'c'; } }
function* outer() { const r = yield* inner(); console.log('inner gave', r); }
const g = outer(); console.log(g.next().value); console.log(g.next(7).value); console.log(g.throw(new Error('x')).done);`],
    ['yield* ends the inner generator', `function* inner() { try { yield 1; yield 2; } finally { console.log('closed'); } }
function* outer() { yield* inner(); }
for (const x of outer()) { console.log(x); break; }`],
    ["yield* over an array, a string and what isn't iterable", `function* outer() { yield* [1, 2]; yield* 'hi'; yield* 5; }
try { for (const x of outer()) console.log(x); } catch (e) { console.log(e.name); }`],
    ['async generators take the turns they take', `const log = []; const tick = n => { let p = Promise.resolve(); for (let i = 0; i < n; i++) p = p.then(() => log.push('t' + i)); return p; };
async function* inner() { yield 1; yield Promise.resolve(2); }
async function* outer() { yield* inner(); yield* [3, Promise.resolve(4)]; }
async function main() { tick(20); for await (const x of outer()) log.push(x); console.log(log.join(' ')); }
main();`],
    ['for await over promises, an iterator that is left, and one that throws', `const src = { [Symbol.asyncIterator]() { let i = 0; return { next: async () => ({ value: i++, done: false }), return: async () => { console.log('left'); return {}; } }; } };
async function main() {
  for await (const x of [Promise.resolve(1), 2]) console.log(x);
  outer: for await (const x of src) { for (const y of [1]) { if (x > 1) break outer; } console.log(x); }
  try { for await (const x of [Promise.reject(new Error('no'))]) console.log(x); } catch (e) { console.log(e.message); }
  try { for await (const x of 5) console.log(x); } catch (e) { console.log(e.name + ': ' + e.message); }
}
main();`],
  ])('%s', async (_what, source) => {
    const reply = await runJsTutor(source);
    if (reply.type !== 'result') throw new Error(reply.message);
    const printed: string[] = [];
    const context = vm.createContext({ console: { log: (...args: unknown[]) => printed.push(format(...args)) } });
    vm.runInContext(source, context);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(reply.error).toBeUndefined();
    expect(reply.snapshots.at(-1)!.stdout).toEqual(printed);
    expect(printed.length).toBeGreaterThan(0);
  });
});

describe('a variable assigned without a declaration', () => {
  const PROGRAM = 'x = 5;\nfor (i = 0; i < 2; i++) { x += i; }\nfunction setup() { count = 10; }\nsetup();\nconst done = true;';

  it('is a global variable, and shown as one (#147)', async () => {
    const last = (await steps(PROGRAM)).at(-1)!;
    expect(variable(last, last.callStack[0].name, 'x')).toBe(6);
    expect(variable(last, last.callStack[0].name, 'i')).toBe(2);
    expect(variable(last, last.callStack[0].name, 'count')).toBe(10);
  });

  it('never appears where the program only asks about it, nor in strict mode, which refuses it', async () => {
    const last = (await steps('const kind = typeof missing;')).at(-1)!;
    expect(last.callStack[0].variables.map(v => v.name)).toEqual(['kind']);
    const strict = await runJsTutor("'use strict';\nx = 5;");
    expect(strict.type === 'result' && strict.error?.message).toBe('ReferenceError: x is not defined');
  });
});

describe('an array with properties of its own', () => {
  const heapOf = async (source: string, name: string) => {
    const last = (await steps(source)).at(-1)!;
    const ref = last.callStack[0].variables.find(v => v.name === name)!.value;
    return { last, obj: last.heap.find(o => ref.type === 'ref' && o.id === ref.heapId)! };
  };

  it('shows them after its elements: a match has an index and its groups (#160)', async () => {
    const { last, obj } = await heapOf("const m = 'a1'.match(/(?<w>[a-z])\\d/);", 'm');
    expect(obj.properties.slice(0, 2).map(p => shown(last, p.value))).toEqual(['a1', 'a']);
    const named = Object.fromEntries(obj.properties.slice(2).map(p => [p.key.replace(/^\./, ''), shown(last, p.value)]));
    expect(named).toEqual({ index: 0, input: 'a1', groups: { w: 'a' } });
  });

  it('shows one the program gave it (#160)', async () => {
    const { last, obj } = await heapOf('const scores = [3, 9];\nscores.max = 9;', 'scores');
    expect(obj.properties.map(p => shown(last, p.value))).toEqual([3, 9, 9]);
  });

  it("shows the fields of a class that extends one, and the class's name", async () => {
    const { last, obj } = await heapOf('class Recent extends Map {\n  #hits = 0;\n  constructor(max) { super(); this.max = max; }\n}\nconst r = new Recent(3);\nr.set("a", 1);', 'r');
    expect([obj.objectType, obj.label]).toEqual(['map', 'Recent']);
    expect(obj.properties.map(p => [p.key, shown(last, p.value)])).toEqual([["'a'", 1], ['.max', 3], ['.#hits', 0]]);
    const stack = await heapOf('class Stack extends Array {}\nconst s = new Stack();\ns.push(5);\nconst plain = [];', 's');
    expect([stack.obj.label, stack.last.heap.find(o => o.objectType === 'array' && o !== stack.obj)!.label]).toEqual(['Stack', '']);
  });

  it("leaves a very long array's to the console: its keys would be listed at every step", async () => {
    const { obj } = await heapOf('const xs = new Array(5000).fill(0);\nxs.name = "zeros";', 'xs');
    expect(obj.properties.some(p => p.key === '.name')).toBe(false);
  });
});
