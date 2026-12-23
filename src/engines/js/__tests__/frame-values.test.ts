/**
 * What the frames of a step hold, against V8's debugger paused at the same
 * place: every frame's variables as they are then, not as they were when the
 * frame last took a step. scripts/js-steps.ts compares whole programs; these
 * are the differences it found (#143), each `it.fails` until its issue is fixed.
 */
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

  it.fails('shows the last assignment (#145)', async () => {
    const snaps = await steps('function f() {\n  let x = 1;\n  x = 2;\n}\nf();');
    expect(variable(returnOf(snaps, 'f'), 'f', 'x')).toBe(2);
  });

  it.fails('shows what the last statement did to an object only the function has (#145)', async () => {
    const snaps = await steps('function swap(a) {\n  const t = a[0];\n  a[0] = a[1];\n  a[1] = t;\n}\nswap([1, 2]);');
    expect(variable(returnOf(snaps, 'swap'), 'swap', 'a')).toEqual([2, 1]);
  });

  it.fails('shows what evaluating the returned value did (#145)', async () => {
    const snaps = await steps('function h() {\n  let k = 5;\n  return k++ + k;\n}\nh();');
    const s = returnOf(snaps, 'h');
    expect(variable(s, 'h', 'return ↵')).toBe(11);
    expect(variable(s, 'h', 'k')).toBe(6);
  });

  it.fails('shows what the last statement did to a captured variable (#145)', async () => {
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

  it.fails('shows a variable as the callback changed it (#146)', async () => {
    const snaps = await steps('function sum(xs) {\n  let total = 0;\n  xs.forEach(x => {\n    total += x;\n    xs.length;\n  });\n  return total;\n}\nsum([5, 6]);');
    const inCallback = snaps.filter(s => s.line === 5);
    expect(inCallback.map(s => variable(s, 'sum', 'total'))).toEqual([5, 11]);
  });

  it.fails('shows a variable set by the statement that makes the call (#146)', async () => {
    const snaps = await steps('function g(a) {\n  return a.length;\n}\nfunction f() {\n  let got = [1], n = g(got);\n}\nf();');
    expect(variable(snaps.find(s => frame(s, 'g'))!, 'f', 'got')).toEqual([1]);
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

  it.fails('shows what each statement changed, in a function (#170)', async () => {
    expect(swap(await steps(nested('function sort() {', '}\nsort();')), 'sort')).toEqual(RIGHT);
  });

  const shadowing = (open: string, close: string) => `${open}\n  let total = 1;\n  for (let i = 0; i < 1; i++) {\n    let total = 50;\n    total++;\n    i;\n  }\n${close}`;
  /** Each frame's own total at line 6, where the inner one is 51: the function's (or the Global frame's), then the block's. */
  const totals = (snaps: ExecutionSnapshot[], name: string) => {
    const s = snaps.find(x => x.line === 6)!;
    const own = (f: StackFrame) => shown(s, f.variables.find(v => v.name === 'total')?.value);
    return [own(frame(s, name)!), own(s.callStack.at(-1)!)];
  };

  it.fails("shows a block's variable apart from the one it hides, in a function (#171)", async () => {
    expect(totals(await steps(shadowing('function f() {', '}\nf();')), 'f')).toEqual([1, 51]);
  });

  it.fails("shows a block's variable apart from the one it hides, at the top level (#171)", async () => {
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

  it.fails('is there while its finally block runs, after a return (#168)', async () => {
    const inFinally = (await steps(program('return name.length;'))).filter(s => s.line === 7);
    expect(inFinally.map(names)).toEqual(['Global(read) > read(name,open)']);
    expect(variable(inFinally[0], 'read', 'open')).toBe(false);
  });

  it.fails('is gone while the function waits in a for await loop (#172)', async () => {
    const snaps = await steps('async function show() {\n  for await (const x of [1, 2]) {\n    console.log(x);\n  }\n}\nshow();\nconst after = 1;\nconst last = 2;');
    expect(names(snaps.find(s => s.line === 8)!)).toBe('Global(show,after)');
  });

  it.fails('is there while a default value of its parameters is worked out (#169)', async () => {
    const snaps = await steps('function nextId() {\n  return 7;\n}\nfunction makeUser(name, id = nextId()) {\n  return { name, id };\n}\nmakeUser("Ada");');
    expect(names(snaps.find(s => s.line === 2)!)).toMatch(/^Global\(.*\) > makeUser\(name.*\) > nextId\(\)$/);
  });
});

describe('a variable assigned without a declaration', () => {
  const PROGRAM = 'x = 5;\nfor (i = 0; i < 2; i++) { x += i; }\nfunction setup() { count = 10; }\nsetup();\nconst done = true;';

  it.fails('is a global variable, and shown as one (#147)', async () => {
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

  it.fails('shows them after its elements: a match has an index and its groups (#160)', async () => {
    const { last, obj } = await heapOf("const m = 'a1'.match(/(?<w>[a-z])\\d/);", 'm');
    expect(obj.properties.slice(0, 2).map(p => shown(last, p.value))).toEqual(['a1', 'a']);
    const named = Object.fromEntries(obj.properties.slice(2).map(p => [p.key.replace(/^\./, ''), shown(last, p.value)]));
    expect(named).toEqual({ index: 0, input: 'a1', groups: { w: 'a' } });
  });

  it.fails('shows one the program gave it (#160)', async () => {
    const { last, obj } = await heapOf('const scores = [3, 9];\nscores.max = 9;', 'scores');
    expect(obj.properties.map(p => shown(last, p.value))).toEqual([3, 9, 9]);
  });
});
