/**
 * Unit tests for the CPython suite's checks of the whole state (#61): what
 * the recorder says of the frames below the top and of the objects they
 * reach, and the frames, heap and identity checks against steps built to
 * break them.
 */
import { describe, expect, it } from 'vitest';
import type { ExecutionSnapshot, HeapObject, RuntimeValue, StackFrame } from '../../../../types/snapshot';
import { readsClock, type GoldenEvent, type GoldenObject, type PyCase, type PyGolden } from './corpus';
import { checkCase, type RunOutcome } from './harness';
import { record } from './record';
import { ReferenceState, cardOf, objectNumber, withoutMark } from './state';

const num = (value: number, objectId?: string): RuntimeValue => ({ type: 'number', value, ...(objectId ? { objectId } : {}) });
const str = (value: string, objectId?: string): RuntimeValue => ({ type: 'string', value, ...(objectId ? { objectId } : {}) });
const ref = (heapId: string): RuntimeValue => ({ type: 'ref', heapId });
const frame = (name: string, vars: Record<string, RuntimeValue> = {}): StackFrame => ({ name, variables: Object.entries(vars).map(([n, value]) => ({ name: n, value })) });
const card = (id: string, objectType: string, props: Record<string, RuntimeValue>, label?: string): HeapObject =>
  ({ id, objectType, ...(label ? { label } : {}), properties: Object.entries(props).map(([key, value]) => ({ key, value })) });
const list = (id: string, ...items: RuntimeValue[]) => card(id, 'list', Object.fromEntries(items.map((v, i) => [i, v])));

/** Checks one step, at a line event with these frames and objects, for the three checks' problems. */
function check(stack: StackFrame[], heap: HeapObject[], at: Partial<GoldenEvent>, before: { event: Partial<GoldenEvent>; stack: StackFrame[]; heap: HeapObject[] }[] = []) {
  const event = (e: Partial<GoldenEvent>): GoldenEvent => ({ event: 'line', line: 1, stack: ['<module>'], locals: {}, ...e });
  const golden: PyGolden = {
    stdout: '', stderr: '', console: [], exception: null, traceback: null, compileError: null, endless: false, truncated: false, stepEvents: 0,
    finalGlobals: {}, continuation: [], sourceSha256: '', events: [...before.map(b => event(b.event)), event(at)],
  };
  const source = 'a b c d x y z f g n i xs Node next v w = 1\n';
  const c: PyCase = { id: 'x/y', category: 'x', name: 'y', source, stdin: null, origin: '', goldenPath: '' };
  const steps = [...before, { stack, heap }];
  const snapshots: ExecutionSnapshot[] = steps.map((s, i) => ({ step: i, line: 1, callStack: s.stack, heap: s.heap, stdout: [] }));
  const outcome: RunOutcome = { reply: { type: 'result', snapshots }, cpuMs: 1, killed: false, lostStdout: '', lostStderr: '' };
  const { checks } = checkCase(c, golden, outcome);
  return { frames: checks.frames, heap: checks.heap, identity: checks.identity };
}
const nothing = { frames: [], heap: [], identity: [] };

describe('the recorder: every frame and every object (#61)', () => {
  it('numbers the objects, gives each where it is new or changed, and tells equal values apart', async () => {
    const r = await record('a = [1]\nb = a\na.append(b)\nx = int("1000")\ny = int("1000")\n', null);
    const lines = r.events.filter(e => e.event === 'line');
    expect(lines[1]).toMatchObject({ locals: { a: '<list #1>' }, objects: { 1: { type: 'list', items: ['1'] } } });
    expect(lines[2].locals).toEqual({ a: '<list #1>', b: '<list #1>' });
    expect(lines[2].objects).toBeUndefined();
    expect(lines[3].objects).toEqual({ 1: { type: 'list', items: ['1', '<list #1>'] } });
    expect(r.events[r.events.length - 1].locals).toMatchObject({ x: '1000', y: '1000~2' });
  });

  it("numbers anew what only a frame that left held, since another object may have its address, and not what it hands back", async () => {
    const r = await record('def f(xs):\n    ys = [xs]\n    return xs\nkeep = f([1])\nfor m in range(3): f([m])\n', null);
    const returns = r.events.filter(e => e.event === 'return' && e.stack.length === 2);
    const number = (ref: string) => Number(objectNumber(ref));
    const all = returns.flatMap(e => [number(e.locals.xs), number(e.locals.ys)]);
    expect(new Set(all).size).toBe(8);
    // The list the first call returned keeps its number in the caller's variable.
    expect(r.events[r.events.length - 1].locals.keep).toBe(returns[0].value);
  });

  it("gives a frame below the top where its variables aren't what it last showed", async () => {
    const r = await record('def f():\n    n = 0\n    def g():\n        nonlocal n\n        n += 1\n        return n\n    x = 1; g()\nf()\n', null);
    const inG = r.events.filter(e => e.stack.join() === '<module>,f,g');
    // The call: f's own line had set x since its last event. Then g changes n.
    expect(inG.map(e => [e.event, e.outer?.['1']?.x, e.outer?.['1']?.n])).toEqual([['call', '1', '0'], ['line', undefined, undefined], ['line', '1', '1'], ['return', undefined, undefined]]);
  });

  it("reads objects without running the program's code, and says what a library's objects hold", async () => {
    const r = await record([
      'import functools, array', 'class Loud:', '    def __init__(self):', '        self.v = 1', '    def __repr__(self):', '        print("repr")', '        return "Loud"',
      '    def __getattr__(self, name):', '        print("getattr", name)', '        raise AttributeError(name)',
      'loud = Loud()', 'p = functools.partial(max, loud)', 'q = functools.partial(max, 1)', 's = slice(1, 2)', 'n = array.array("i", [1, 2])', 'it = iter([1, 2, 3])', 'next(it)', '',
    ].join('\n'), null);
    expect(r.stdout).toBe('');
    const state = new ReferenceState();
    for (const e of r.events) state.apply(e);
    const of = (name: string) => state.objects.get(objectNumber(state.frames[0][name])!);
    expect(of('loud')).toEqual({ type: 'Loud', attrs: { v: '1' } });
    expect(of('p')?.repr).toBeUndefined();   // its repr would run Loud's
    expect(of('q')?.repr).toBe('functools.partial(<built-in function max>, 1)');
    expect(of('s')).toMatchObject({ data: { start: '1', stop: '2', step: 'None' }, repr: 'slice(1, 2, None)' });
    expect(of('n')).toMatchObject({ typecode: 'i', items: ['1', '2'] });
    expect(of('it')).toMatchObject({ type: 'list_iterator', left: 2 });
  });
});

describe('references', () => {
  it('reads their parts', () => {
    expect(objectNumber('<list #12>')).toBe('12');
    expect(objectNumber('<list>')).toBeNull();
    expect(objectNumber("'<list #1>'")).toBeNull();
    expect(withoutMark('1000~2')).toBe('1000');
    expect(withoutMark("'a~2'")).toBe("'a~2'");
  });

  it('puts the state together from what each event changes', () => {
    const state = new ReferenceState();
    const event = (e: Partial<GoldenEvent>): GoldenEvent => ({ event: 'line', line: 1, stack: ['<module>'], locals: {}, ...e });
    state.apply(event({ locals: { a: '<list #1>' }, objects: { 1: { type: 'list', items: [] } } }));
    state.apply(event({ event: 'call', stack: ['<module>', 'f*2'], locals: { n: '1' }, outer: { 1: { n: '2' } } }));
    expect(state.frames).toEqual([{ a: '<list #1>' }, { n: '2' }, { n: '1' }]);
    state.apply(event({ stack: ['<module>', 'f'], locals: { n: '3' }, objects: { 1: { type: 'list', items: ['1'] } } }));
    expect(state.frames).toEqual([{ a: '<list #1>' }, { n: '3' }]);
    expect(state.objects.get('1')).toEqual({ type: 'list', items: ['1'] });
  });
});

describe('the frames check', () => {
  const at = (n: string): Partial<GoldenEvent> => ({ stack: ['<module>', 'f', 'g'], locals: { x: '1' }, outer: { 0: {}, 1: { n } } });
  const stack = (f: Record<string, RuntimeValue>) => [frame('Global frame'), frame('f', f), frame('g', { x: num(1) })];

  it('finds a value that is no longer the one a waiting frame has, a variable missing and one too many', () => {
    expect(check(stack({ n: num(1) }), [], at('1'))).toEqual(nothing);
    expect(check(stack({ n: num(1) }), [], at('2')).frames).toEqual(['step 0: f.n: 2 shown as 1']);
    expect(check(stack({}), [], at('2')).frames).toEqual(["step 0: f.n (2) isn't shown"]);
    expect(check(stack({ n: num(2), y: num(1) }), [], at('2')).frames).toEqual(["step 0: f.y is shown but not in CPython's frame"]);
  });

  it("takes a comprehension's variables for those of the frame around it, where CPython has them (#33)", () => {
    const e: Partial<GoldenEvent> = { stack: ['<module>', 'f', 'g'], locals: { x: '1' }, outer: { 0: {}, 1: { xs: '5', i: '7' } } };
    const steps = [frame('Global frame'), frame('f', { xs: num(5) }), frame('list comprehension', { i: num(7) }), frame('g', { x: num(1) })];
    expect(check(steps, [], e)).toEqual(nothing);
    steps[2] = frame('list comprehension', { i: num(6) });
    expect(check(steps, [], e).frames[0]).toMatch(/f\.i: 7 shown as 6/);
  });
});

describe('the heap check', () => {
  const objects: Record<string, GoldenObject> = { 1: { type: 'list', items: ['1', '<list #2>'] }, 2: { type: 'list', items: [] } };
  const event: Partial<GoldenEvent> = { locals: { a: '<list #1>', b: '<list #2>' }, objects };
  const stack = [frame('Global frame', { a: ref('10'), b: ref('20') })];

  it('passes the same graph under other ids', () => {
    expect(check(stack, [list('10', num(1), ref('20')), list('20')], event)).toEqual(nothing);
  });

  it('finds contents left as they were, one object as two cards, and two as one', () => {
    expect(check(stack, [list('10', num(1)), list('20')], event).heap[0]).toMatch(/Global frame\.a: list holds 2, its card shows 1; not shown: 1/);
    expect(check(stack, [list('10', num(2), ref('20')), list('20')], event).heap[0]).toMatch(/Global frame\.a\[0\]: 1 shown as 2/);
    expect(check(stack, [list('10', num(1), ref('30')), list('20'), list('30')], event).heap[0]).toMatch(/a\[1\]: one list drawn as two cards/);
    expect(check([frame('Global frame', { a: ref('10'), b: ref('10') })], [list('10', num(1), ref('10'))], event).heap[0]).toMatch(/drawn as another object's card/);
  });

  it('finds a card of the wrong kind or name, and one drawn in part without saying so', () => {
    const node: Partial<GoldenEvent> = { locals: { a: '<Node #1>' }, objects: { 1: { type: 'Node', attrs: { v: '1' } } } };
    const a = [frame('Global frame', { a: ref('1') })];
    expect(check(a, [card('1', 'object', { v: num(1) }, 'Node')], node)).toEqual(nothing);
    expect(check(a, [card('1', 'object', { v: num(1) }, 'Nod')], node).heap[0]).toMatch(/a Node drawn as object "Nod", not object "Node"/);
    const long: Partial<GoldenEvent> = { locals: { a: '<list #1>' }, objects: { 1: { type: 'list', items: Array.from({ length: 100 }, () => '0'), size: 103 } } };
    const shown = list('1', ...Array.from({ length: 100 }, () => num(0)));
    expect(check(a, [{ ...shown, label: 'len 103' }], long).heap[0]).toMatch(/holds more than is drawn \(… 3 more \(103 in all\)\), but its card says nothing of it/);
    const more = { key: '…', value: { type: 'empty' as const, value: null, display: '… 3 more (103 in all)' } };
    expect(check(a, [{ ...shown, label: 'len 103', properties: [...shown.properties, more] }], long)).toEqual(nothing);
  });

  it("finds a library's object drawn with nothing of what it holds", () => {
    const a = [frame('Global frame', { a: ref('1') })];
    const slice: Partial<GoldenEvent> = { locals: { a: '<slice #1>' }, objects: { 1: { type: 'slice', library: true, data: { start: '1', stop: '2', step: 'None' }, repr: 'slice(1, 2, None)' } } };
    expect(check(a, [card('1', 'value', {}, 'slice(1, 2, None)')], slice)).toEqual(nothing);
    expect(check(a, [card('1', 'object', { start: num(1), stop: num(2), step: { type: 'null', value: null, display: 'None' } }, 'slice')], slice)).toEqual(nothing);
    expect(check(a, [card('1', 'object', {}, 'slice')], slice).heap[0]).toMatch(/slice holds 3, its card shows 0/);
    const getter: Partial<GoldenEvent> = { locals: { a: '<itemgetter #1>' }, objects: { 1: { type: 'itemgetter', repr: 'operator.itemgetter(1)' } } };
    expect(check(a, [card('1', 'object', {}, 'itemgetter')], getter).heap[0]).toMatch(/operator\.itemgetter\(1\) drawn as object "itemgetter" with nothing in it/);
    // One that has nothing to say needs no more than its name.
    const plain: Partial<GoldenEvent> = { locals: { a: '<object #1>' }, objects: { 1: { type: 'object', repr: '<object object>' } } };
    expect(check(a, [card('1', 'object', {}, 'object')], plain)).toEqual(nothing);
  });

  it("matches a set's elements in any order, and a dict's keys as values, each entry's apart", () => {
    const e: Partial<GoldenEvent> = { locals: { a: '<set #1>' }, objects: { 1: { type: 'set', items: ["'x'", '<Node #2>', '<Node #3>'] }, 2: { type: 'Node', attrs: { v: '1' } }, 3: { type: 'Node', attrs: { v: '2' } } } };
    const a = [frame('Global frame', { a: ref('1') })];
    const nodes = [card('5', 'object', { v: num(2) }, 'Node'), card('6', 'object', { v: num(1) }, 'Node')];
    expect(check(a, [card('1', 'set', { '#5': ref('5'), '#6': ref('6'), "'x'": str('x') }), ...nodes], e)).toEqual(nothing);
    const d: Partial<GoldenEvent> = { locals: { a: '<dict #1>' }, objects: { 1: { type: 'dict', entries: [['<Node #2>', '1'], ['<Node #3>', '2']] }, 2: e.objects![2], 3: e.objects![3] } };
    const entry = (key: string, id: string, v: number) => ({ key, keyValue: ref(id), value: num(v) });
    const dict = (keys: string[]): HeapObject => ({ id: '1', objectType: 'dict', properties: [entry(keys[0], '6', 1), entry(keys[1], '5', 2)] });
    expect(check(a, [dict(['#6', '#5']), ...nodes], d)).toEqual(nothing);
    expect(check(a, [dict(['<Node object>', '<Node object>']), ...nodes], d).heap[0]).toMatch(/two of its card's entries have the same key, "<Node object>"/);
  });

  it('follows the value a function hands back', () => {
    const e: Partial<GoldenEvent> = { event: 'return', stack: ['<module>', 'f'], locals: {}, outer: { 0: {} }, value: '<list #1>', objects: { 1: { type: 'list', items: ['1'] } } };
    const steps = (v: number): [StackFrame[], HeapObject[]] => [[frame('Global frame'), frame('f', { 'return ↵': ref('1') })], [list('1', num(v))]];
    expect(check(...steps(1), e)).toEqual(nothing);
    expect(check(...steps(2), e).heap[0]).toMatch(/return\[0\]: 1 shown as 2/);
  });
});

describe('the identity check', () => {
  it("finds a card that changes its id, and leaves alone one that wasn't there in between", () => {
    const e: Partial<GoldenEvent> = { locals: { a: '<list #1>' }, objects: { 1: { type: 'list', items: [] } } };
    const at = (id: string) => ({ event: { locals: e.locals }, stack: [frame('Global frame', { a: ref(id) })], heap: [list(id)] });
    const last = at('8');
    expect(check(last.stack, last.heap, last.event, [{ ...at('7'), event: e }]).identity).toEqual(["step 1: Global frame.a: the list's card has another id than at the step before"]);
    expect(check(at('7').stack, at('7').heap, at('7').event, [{ ...at('7'), event: e }])).toEqual(nothing);
    const gone = { event: { locals: {} }, stack: [frame('Global frame')], heap: [] };
    expect(check(last.stack, last.heap, last.event, [{ ...at('7'), event: e }, gone])).toEqual(nothing);
  });

  it('finds equal values that are one object drawn as two, and two drawn as one (#83)', () => {
    const e = (b: string): Partial<GoldenEvent> => ({ locals: { a: '1000', b } });
    const shown = (a?: string, b?: string) => [frame('Global frame', { a: num(1000, a), b: num(1000, b) })];
    expect(check(shown('1', '2'), [], e('1000~2'))).toEqual(nothing);
    expect(check(shown('1', '1'), [], e('1000'))).toEqual(nothing);
    expect(check(shown('1', '2'), [], e('1000')).identity[0]).toMatch(/b: 1000 is one object in CPython, drawn as two/);
    expect(check(shown('1', '1'), [], e('1000~2')).identity[0]).toMatch(/b: 1000 is an object of its own in CPython, drawn as one with an equal value/);
    // Without an identity, reference mode draws one card for each value.
    expect(check(shown(), [], e('1000~2')).identity).toHaveLength(1);
  });
});

describe('readsClock', () => {
  it('finds a program whose times no golden can have', () => {
    expect(['t = time.time()', 'datetime.now()', 'start = perf_counter()'].map(readsClock)).toEqual([true, true, true]);
    expect(['time.sleep(1)', 'def times(n): pass', 'date(2026, 1, 2)'].map(readsClock)).toEqual([false, false, false]);
  });
});

describe('cardOf', () => {
  const size = () => null;
  it("draws each kind of object by PyTutor's rules", () => {
    expect(cardOf({ type: 'type', name: 'Square', bases: ['Shape'], attrs: { n: '1' } }, size)).toMatchObject({ objectType: 'class', label: 'Square(Shape)' });
    expect(cardOf({ type: 'defaultdict', base: 'dict', factory: 'list', entries: [] }, size)).toMatchObject({ objectType: 'dict', label: 'defaultdict(list)' });
    expect(cardOf({ type: 'deque', items: ['1'], maxlen: 3 }, size)).toMatchObject({ objectType: 'deque', label: 'maxlen 3' });
    expect(cardOf({ type: 'frozenset', items: [] }, size)).toMatchObject({ objectType: 'set', label: 'frozenset', unordered: true });
    expect(cardOf({ type: 'Color', member: 'RED', value: '1', attrs: { mass: '2' } }, size)).toMatchObject({ label: 'Color.RED', slots: [{ key: 'value', ref: '1' }, { key: 'mass', ref: '2' }] });
    expect(cardOf({ type: 'P', base: 'tuple', items: ['1', '2'], fields: ['x', 'y'] }, size).slots.map(s => s.key)).toEqual(['x', 'y']);
    expect(cardOf({ type: 'function', name: 'f(a)', defaults: { a: '1' }, closure: { n: '2' } }, size).slots.map(s => s.key)).toEqual(['a=', 'n']);
    expect(cardOf({ type: 'generator', name: '<genexpr>', finished: true }, size)).toMatchObject({ objectType: 'generator', label: 'generator expression (finished)' });
    expect(cardOf({ type: 'list_iterator', left: 2, over: '<list #1>' }, () => 5).slots).toMatchObject([{ key: 'over' }, { key: 'next index', ref: '3' }]);
    expect(cardOf({ type: 'list_reverseiterator', left: 2, over: '<list #1>' }, () => 5).slots[1].ref).toBe('1');
  });
});
