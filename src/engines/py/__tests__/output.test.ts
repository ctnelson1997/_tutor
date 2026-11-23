/**
 * The program's output, captured at the streams (#31): the tracer runs in a
 * real Pyodide (the version the worker loads), and each step's `stdout` and
 * `console` are checked. The CPython suite compares whole programs' output
 * with CPython's; this pins down what each step shows.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { ExecutionSnapshot, WorkerMessage } from '../../../types/snapshot';
import { loadTracer, runProgram } from '../run';
import { getTracerCode } from '../tracer';
import { loadNodePyodide, type PyodideInterface } from './cpython/pyodideNode';

let py: PyodideInterface;
const tracer = getTracerCode();

beforeAll(async () => {
  py = await loadNodePyodide();
  loadTracer(py, tracer);
}, 60_000);

function runReply(source: string, stdin = ''): WorkerMessage {
  return runProgram(py, source, { stdin });
}

function run(source: string, stdin = ''): ExecutionSnapshot[] {
  const reply = runReply(source, stdin);
  if (reply.type !== 'result') throw new Error(reply.message);
  return reply.snapshots;
}

const last = (steps: ExecutionSnapshot[]) => steps[steps.length - 1];

describe('output captured at the streams', () => {
  it("keeps print's end and sep, and splits stdout into lines as written", () => {
    const steps = run('for i in range(3):\n    print(i, end=" ")\nprint()\nprint("a", "b", sep="-", end="!\\n")\nprint("x\\ny")\n');
    expect(last(steps).stdout).toEqual(['0 1 2 ', 'a-b!', 'x', 'y']);
    // The open line grows from step to step.
    expect(steps.map(s => s.stdout.join('|'))).toContain('0 1 ');
  });

  it('shows sys.stdout.write, writelines and a final line without a newline', () => {
    const steps = run('import sys\nn = sys.stdout.write("hello")\nsys.stdout.writelines([" world\\n", "x"])\nprint(n)\n');
    expect(last(steps).stdout).toEqual(['hello world', 'x5']);
  });

  it('keeps stdout to stdout, and lists every line with its stream once stderr is used', () => {
    const steps = run('import sys\nprint("one")\nprint("partial ", end="")\nprint("warn", file=sys.stderr)\nprint("two")\n');
    expect(steps.find(s => s.line === 4)?.console).toBeUndefined();
    expect(last(steps).stdout).toEqual(['one', 'partial two']);
    expect(last(steps).console).toEqual([
      { text: 'one', stream: 'stdout' },
      { text: 'partial warn', stream: 'stdout' },
      { text: 'two', stream: 'stdout' },
    ]);
    const err = run('import sys\nsys.stderr.write("e\\n")\nprint("o")\n');
    expect(last(err).console).toEqual([{ text: 'e', stream: 'stderr' }, { text: 'o', stream: 'stdout' }]);
    expect(last(err).stdout).toEqual(['o']);
  });

  it('lets redirect_stdout and print(file=...) write where the program says', () => {
    const steps = run('import io, contextlib\nbuf = io.StringIO()\nwith contextlib.redirect_stdout(buf):\n    print("hidden")\nprint(repr(buf.getvalue()))\n');
    expect(last(steps).stdout).toEqual(["'hidden\\n'"]);
  });

  it('shows warnings and traceback.print_exc() on stderr, naming main.py with its source lines', () => {
    const steps = run('import warnings, traceback\nwarnings.warn("careful")\ntry:\n    1 / 0\nexcept ZeroDivisionError:\n    traceback.print_exc()\n');
    const text = last(steps).console!.map(l => `${l.stream}: ${l.text}`);
    expect(text).toContain('stderr: main.py:2: UserWarning: careful');
    expect(text).toContain('stderr:   warnings.warn("careful")');
    expect(text).toContain('stderr:   File "main.py", line 4, in <module>');
    expect(text).toContain('stderr: ZeroDivisionError: division by zero');
  });

  it("names the streams as CPython does, and refuses what CPython's stdout refuses", () => {
    const steps = run('import sys\nprint(sys.stdout.name, sys.stderr.name, sys.stdout.encoding, sys.stdout.isatty())\nprint(repr(sys.stdout))\ntry:\n    sys.stdout.write(5)\nexcept TypeError as e:\n    print(e)\n');
    expect(last(steps).stdout).toEqual([
      '<stdout> <stderr> utf-8 False',
      "<_io.TextIOWrapper name='<stdout>' mode='w' encoding='utf-8'>",
      'write() argument must be str, not int',
    ]);
  });

  it("gives the streams back after the run, even after the program replaced them", () => {
    const before = py.runPython('import sys; (sys.stdout, sys.stderr)');
    run('import sys, io\nsys.stdout = io.StringIO()\nprint("gone")\n');
    expect(py.runPython('import sys; (sys.stdout, sys.stderr)').toString()).toBe(before.toString());
  });

  it("doesn't show the warning 3.12 gives when the tracer reads a frame holding a comprehension's locals", () => {
    const steps = run('xs = [x * x for x in range(3)]\nprint(xs)\n');
    expect(last(steps).console).toBeUndefined();
    expect(last(steps).stdout).toEqual(['[0, 1, 4]']);
  });
});

describe('input() from the stdin panel (#32)', () => {
  it('reads one line per input(), writing the prompt to stdout and echoing what it read', () => {
    const steps = run('name = input("Name: ")\nage = int(input("Age: "))\nprint(name, age + 1)\n', 'Ada\n36\n');
    expect(last(steps).stdout).toEqual(['Name: Age: Ada 37']);
    expect(last(steps).console).toEqual([
      { text: 'Name: Ada', stream: 'stdout', input: [[6, 9], [9, 9]] },
      { text: 'Age: 36', stream: 'stdout', input: [[5, 7], [7, 7]] },
      { text: 'Ada 37', stream: 'stdout' },
    ]);
  });

  it('marks an empty line typed alone as input, so its Enter is too', () => {
    const steps = run('a = input("> ")\nb = input("> ")\nprint(repr(a), repr(b))\n', '\nq\n');
    expect(last(steps).console).toEqual([
      { text: '> ', stream: 'stdout', input: [[2, 2]] },
      { text: '> q', stream: 'stdout', input: [[2, 3], [3, 3]] },
      { text: "'' 'q'", stream: 'stdout' },
    ]);
  });

  it('shows at each step what has been read so far', () => {
    const steps = run('a = input()\nb = input()\nprint(a + b)\n', 'x\ny\n');
    const at = (line: number) => steps.find(s => s.line === line)!;
    expect(at(1).console).toBeUndefined();
    expect(at(2).console).toEqual([{ text: 'x', stream: 'stdout', input: [[0, 1], [1, 1]] }]);
    expect(at(3).console?.map(l => l.text)).toEqual(['x', 'y']);
  });

  it('treats the last typed line as ended by Enter', () => {
    const steps = run('n = input("n: ")\nprint("got", n)\n', '5');
    expect(last(steps).console?.map(l => l.text)).toEqual(['n: 5', 'got 5']);
  });

  it('raises EOFError when the input runs out, as CPython with a closed stdin', () => {
    const reply = runReply('first = input()\nsecond = input("more? ")\n', 'only\n');
    expect(reply.type === 'result' && reply.error).toMatchObject({ kind: 'exception', message: 'EOFError: EOF when reading a line', line: 2 });
    expect(reply.type === 'result' && reply.snapshots.at(-1)!.stdout).toEqual(['more? ']);
  });

  it('serves sys.stdin.readline, read and iteration from the same text', () => {
    const steps = run('import sys\nfirst = sys.stdin.readline()\nrest = [line.strip() for line in sys.stdin]\nprint(repr(first), rest, repr(sys.stdin.read()))\nprint(sys.stdin.name, repr(sys.stdin))\n', 'a\nb\nc\n');
    expect(last(steps).stdout).toEqual([
      "'a\\n' ['b', 'c'] ''",
      "<stdin> <_io.TextIOWrapper name='<stdin>' mode='r' encoding='utf-8'>",
    ]);
  });

  it('gives sys.stdin back after the run', () => {
    const before = String(py.runPython('import sys; sys.stdin'));
    run('x = input()\n', 'a\n');
    expect(String(py.runPython('import sys; sys.stdin'))).toBe(before);
  });
});

describe('the output cap (#56)', () => {
  it('keeps 10,000 lines, then stops the run with a notice, the output that fitted on a last step', () => {
    const reply = runReply("print('x\\n' * 20000, end='')\nprint('never')");
    if (reply.type !== 'result') throw new Error(reply.message);
    expect(reply.error).toEqual({ kind: 'limit', message: 'Stopped after 10000 lines of output, the most that can be shown.' });
    const last = reply.snapshots.at(-1)!;
    expect(last.stdout).toHaveLength(10000);
    expect(last.stdout.every(l => l === 'x')).toBe(true);
  });

  it('lets a program print exactly 10,000 lines and end normally', () => {
    const reply = runReply("print('x\\n' * 10000, end='')");
    if (reply.type !== 'result') throw new Error(reply.message);
    expect(reply.error).toBeUndefined();
    expect(reply.snapshots.at(-1)!.stdout).toHaveLength(10000);
  });

  it('keeps 1,000,000 characters, then stops with a notice that says so', () => {
    const reply = runReply("print('ab' * 400000)\nprint('c' * 300000)");
    if (reply.type !== 'result') throw new Error(reply.message);
    expect(reply.error).toEqual({ kind: 'limit', message: 'Stopped after 1000000 characters of output, the most that can be shown.' });
    expect(reply.snapshots.at(-1)!.stdout.map(l => l.length)).toEqual([800000, 200000]);
  });

  it('counts both streams; a program that catches the stop writes nothing more', () => {
    const reply = runReply("import sys\nsys.stderr.write('e\\n' * 6000)\ntry:\n    print('o\\n' * 6000)\nexcept BaseException:\n    print('caught')\nprint('after')");
    if (reply.type !== 'result') throw new Error(reply.message);
    expect(reply.error?.message).toBe('Stopped after 10000 lines of output, the most that can be shown.');
    const last = reply.snapshots.at(-1)!;
    expect(last.console).toHaveLength(10000);
    expect(last.console!.some(l => l.text === 'caught' || l.text === 'after')).toBe(false);
  });
});
