/**
 * scripts/js-steps.ts's comparison of steps with V8's pauses, on a program
 * small enough to write V8's side by hand: it agrees with a right run, and
 * says what is wrong with a changed one.
 */
import { describe, expect, it } from 'vitest';
import { compareRun, type V8Pause } from '../../../../scripts/js-steps';
import type { ExecutionSnapshot } from '../../../types/snapshot';
import { runJsTutor } from './node/harness';

const SOURCE = `const list = [1];
function add(x) {
  list.push(x);
}
add(2);
list.length;`;

type Value = V8Pause['f'][number]['own'][string];
const FUNCTION = { k: 'function' as const };
const list = (...values: number[]) => ({ k: 'array' as const, tag: 'Array', p: values.map((v, i): [string, Value] => [String(i), ['number', String(v)]]) });
const top = (line: number) => ({ top: true, name: '', line, own: { list: ['ref', 1] as Value, add: ['ref', 2] as Value }, around: {}, returning: false });
const inAdd = (line: number, returning = false) => ({ top: false, name: 'add', line, own: { x: ['number', '2'] as Value }, around: { list: ['ref', 1] as Value }, returning });
const PAUSES: V8Pause[] = [
  { f: [{ ...top(1), own: { add: ['ref', 2] } }], h: { 2: FUNCTION } },
  { f: [top(5)], h: { 1: list(1), 2: FUNCTION } },
  { f: [top(5), inAdd(3)], h: { 1: list(1), 2: FUNCTION } },
  { f: [top(5), inAdd(4, true)], h: { 1: list(1, 2), 2: FUNCTION } },
  { f: [top(6)], h: { 1: list(1, 2), 2: FUNCTION } },
];

async function steps(): Promise<ExecutionSnapshot[]> {
  const reply = await runJsTutor(SOURCE);
  if (reply.type !== 'result') throw new Error(reply.message);
  return JSON.parse(JSON.stringify(reply.snapshots)) as ExecutionSnapshot[]; // a copy whose steps share nothing
}

describe('the comparison with V8', () => {
  it('finds nothing in a run that is right', async () => {
    expect(compareRun(SOURCE, await steps(), PAUSES)).toEqual([]);
  });

  it('finds an old value, a missing variable and one too many', async () => {
    const snaps = await steps();
    const s = snaps.find(x => x.line === 3)!;
    s.callStack[1].variables = [{ name: 'y', value: { type: 'number', value: 2 } }];
    expect(compareRun(SOURCE, snaps, PAUSES)).toEqual([expect.stringMatching(/^extra-variable: step \d+ line 3 add\.y/), expect.stringMatching(/^missing-variable: step \d+ line 3 add\.x/)]);
    s.callStack[1].variables = [{ name: 'x', value: { type: 'number', value: 7 } }];
    expect(compareRun(SOURCE, snaps, PAUSES)).toEqual([expect.stringMatching(/^value: step \d+ line 3 add\.x: 7 where V8 has 2/)]);
  });

  it("finds an object drawn as it was, and says that it is a return step's", async () => {
    const snaps = await steps();
    const s = snaps.find(x => x.line === 4)!;
    const card = s.heap.find(h => h.objectType === 'array')!;
    card.properties = card.properties.slice(0, 1);
    expect(compareRun(SOURCE, snaps, PAUSES).join('\n')).toMatch(/^missing-property: step \d+ line 4 Global\.list\.1/);
  });

  it('finds a step whose stack V8 never has', async () => {
    const snaps = await steps();
    const s = snaps.find(x => x.line === 3)!;
    s.callStack = s.callStack.slice(0, 1);
    expect(compareRun(SOURCE, snaps, PAUSES)).toEqual([expect.stringMatching(/^no-pause: step \d+ line 3 \[Global\]/)]);
  });
});
