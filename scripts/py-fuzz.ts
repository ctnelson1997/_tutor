/**
 * Random programs that build, share, change and drop objects, each step's
 * whole state compared with CPython's (#61): the tracer remembers what it
 * drew of an object by its address, and this is what would find a card left
 * as it was, or two objects taken for one.
 *
 *   npx tsx scripts/py-fuzz.ts            # seed 1, 24 programs, under a minute
 *   npx tsx scripts/py-fuzz.ts 7 40       # another seed, 40 programs
 *   npx tsx scripts/py-fuzz.ts 7 40 --show=3   # print the seed's fourth program
 *
 * A program is 60 random statements over seven variables: lists, dicts, sets,
 * deques, objects with and without __slots__, closures, generators, functions
 * that change what they are given at some depth of a recursion. A statement
 * that raises is passed over. The same seed gives the same programs. Exits 1
 * if a check fails; a real difference belongs in the corpus.
 */
import { recordGolden } from '../src/engines/py/__tests__/cpython/record';
import { CHECKS, RunnerPool, checkCase } from '../src/engines/py/__tests__/cpython/harness';

const args = process.argv.slice(2);
const [seed = 1, programs = 24] = args.filter(a => !a.startsWith('--')).map(Number);
const show = args.find(a => a.startsWith('--show='))?.slice('--show='.length);

const PRELUDE = `from collections import deque, defaultdict, OrderedDict, namedtuple
from enum import Enum
import array, io
class Node:
    def __init__(self, v, next=None):
        self.v = v
        self.next = next
class Slot:
    __slots__ = ('a', 'b')
    def __init__(self, a, b=None):
        self.a = a
        if b is not None:
            self.b = b
class Bag(list):
    pass
class Color(Enum):
    RED = 1
    BLUE = 2
P = namedtuple('P', 'x y')
def mk(v):
    n = v
    def inc(d=1):
        nonlocal n
        n = [n, d] if not isinstance(n, int) else n + d
        return n
    return inc
def touch(o, v):
    t = [v]
    if isinstance(o, list):
        o.append(t)
    elif isinstance(o, dict):
        o['t'] = t
    elif isinstance(o, Node):
        o.next = Node(v, o.next)
    t = None
    return o
def deep(o, k):
    if k == 0:
        return touch(o, k)
    r = deep(o, k - 1)
    k = -k
    return touch(r, k)
def gen(o):
    for i in range(3):
        o2 = [o, i]
        yield o2
`;
const VARIABLES = Array.from({ length: 7 }, (_, i) => `v${i}`);
const PRIMITIVES = ['0', '1', '1000', '-5', '2.5', '0.1 + 0.2', "'a'", "'b' * 3", 'str(12345)', 'None', 'True', 'int("777")', '10 ** 20', '1j', "''"];
const KEYS = ['0', '1', "'k'", "'t'", '(1, 2)', 'None', 'Color.RED', 'Color.BLUE', '2.5', 'Node', '-1'];

/** mulberry32: the same programs for the same seed. */
function randomFrom(start: number): () => number {
  let a = start >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function program(random: () => number): string {
  const upTo = (n: number) => Math.floor(random() * n);
  const pick = <T>(list: readonly T[]): T => list[upTo(list.length)];
  const v = () => pick(VARIABLES);
  const k = () => pick(KEYS);
  const p = () => pick(PRIMITIVES);
  const value = (depth = 0): string => {
    const kind = random();
    if (kind < 0.3) return v();
    if (kind < 0.5 || depth > 1) return p();
    const a = value(depth + 1);
    const b = value(depth + 1);
    return pick([
      `[${a}, ${b}]`, `(${a}, ${b})`, `{${k()}: ${a}, ${k()}: ${b}}`, `Node(${a}, ${b})`, `Slot(${a}, ${b})`, `Bag([${a}])`,
      `deque([${a}, ${b}], maxlen=${2 + upTo(4)})`, `P(${a}, ${b})`, 'set()', `{${p()}, ${p()}}`, `mk(${a})`,
      `defaultdict(list, {${k()}: ${a}})`, `OrderedDict([(${k()}, ${a}), (${k()}, ${b})])`, `gen(${a})`, `iter([${a}, ${b}])`, 'touch',
      `array.array('d', [1.5, ${upTo(4)}])`, 'io.StringIO("x")', 'frozenset([1, 2])', `[${a}] * 3`, `list(range(${upTo(121)}))`,
      `lambda q=${a}: q`, 'Color.RED', 'Node',
    ]);
  };
  const statement = () => pick<() => string>([
    () => `${v()} = ${value()}`, () => `${v()} = ${value()}`, () => `${v()} = ${v()}`, () => `${v()}.append(${value()})`, () => `${v()}.pop()`,
    () => `${v()}[${k()}] = ${value()}`, () => `del ${v()}[${k()}]`, () => `${v()}.next = ${value()}`, () => `${v()}.a = ${value()}`,
    () => `del ${v()}.b`, () => `${v()}.extra = ${value()}`, () => `${v()}.add(${p()})`, () => `${v()}()`, () => `${v()} = ${v()}()`,
    () => `next(${v()})`, () => `deep(${v()}, ${1 + upTo(3)})`, () => `${v()} = [touch(q, 1) for q in ${v()}]`, () => `${v()}.insert(0, ${value()})`,
    () => `${v()}.reverse()`, () => `${v()} += ${value()}`, () => `${v()}.clear()`, () => `${v()}.move_to_end(${k()})`, () => `${v()}.write("yz")`,
    () => `${v()}, ${v()} = ${v()}, ${v()}`, () => `${v()} = None; ${v()} = [${p()}]`,
  ])();
  const lines = VARIABLES.map((name, i) => `${name} = ${i}`);
  for (let i = 0; i < 60; i++) {
    lines.push(`try: ${statement()}`, 'except (TypeError, AttributeError, KeyError, IndexError, StopIteration, ValueError, RuntimeError): pass');
  }
  return PRELUDE + lines.join('\n') + '\n';
}

async function main(): Promise<void> {
  const random = randomFrom(seed);
  const sources = Array.from({ length: programs }, () => program(random));
  if (show !== undefined) { console.log(sources[Number(show)]); return; }
  const pool = new RunnerPool(4);
  const runs = sources.map(source => pool.run(source));
  let failed = 0;
  for (const [i, source] of sources.entries()) {
    const { golden, problem } = await recordGolden(source, null);
    const c = { id: `fuzz/${i}`, category: 'fuzz', name: String(i), source, stdin: null, origin: '', goldenPath: '' };
    const { checks } = checkCase(c, { ...golden, sourceSha256: '' }, await runs[i]);
    const problems = CHECKS.flatMap(name => checks[name].map(text => `  ${name}: ${text.slice(0, 300)}`));
    if (problem) problems.push(`  ${problem}`);
    if (!problems.length) continue;
    failed++;
    console.log(`program ${i} (--show=${i})\n${problems.join('\n')}`);
  }
  pool.close();
  console.log(`${programs - failed} of ${programs} programs the same as CPython (seed ${seed})`);
  if (failed) process.exitCode = 1;
}

main().then(() => process.exit(), e => { console.error(e); process.exit(1); });
