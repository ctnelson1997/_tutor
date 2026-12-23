import { describe, expect, it } from 'vitest';
import type { ExecutionSnapshot, PrimitiveValue, RuntimeValue } from '../../types/snapshot';
import { promoteToHeap } from '../promoteToHeap';

const num = (value: number | string, display?: string): PrimitiveValue => (display === undefined ? { type: 'number', value } : { type: 'number', value, display });

function snapshotOf(vars: Record<string, RuntimeValue>): ExecutionSnapshot {
  return {
    step: 0,
    line: 1,
    callStack: [{ name: '<module>', variables: Object.entries(vars).map(([name, value]) => ({ name, value })) }],
    heap: [{ id: '1', objectType: 'list', properties: [{ key: '0', value: num(5) }] }],
    stdout: [],
  };
}

function promoted(vars: Record<string, RuntimeValue>) {
  const s = promoteToHeap(snapshotOf(vars));
  const byName = Object.fromEntries(s.callStack[0].variables.map(v => [v.name, v.value]));
  const object = (name: string) => {
    const v = byName[name];
    if (v.type !== 'ref') throw new Error(`${name} wasn't promoted`);
    return s.heap.find(h => h.id === v.heapId)!;
  };
  return { s, byName, object };
}

describe('promoteToHeap (Python reference mode)', () => {
  it("names each value's Python type from the text Python writes for it (#37)", () => {
    const { object } = promoted({
      i: num(5),
      f: num(5, '5.0'),
      e: num(1e16, '1e+16'),
      inf: num('Infinity', 'inf'),
      big: num('1267650600228229401496703205376', '1267650600228229401496703205376'),
      huge: num('<int with 5001 digits>', '<int with 5001 digits>'),
      c: num('(3+4j)', '(3+4j)'),
      b: { type: 'boolean', value: true, display: 'True' },
      n: { type: 'null', value: null, display: 'None' },
      s: { type: 'string', value: 'hi' },
    });
    expect(Object.fromEntries(['i', 'f', 'e', 'inf', 'big', 'huge', 'c', 'b', 'n', 's'].map(k => [k, object(k).objectType]))).toEqual({
      i: 'int', f: 'float', e: 'float', inf: 'float', big: 'int', huge: 'int', c: 'complex', b: 'bool', n: 'NoneType', s: 'str',
    });
    expect(object('f').label).toBe('5.0');
    expect(object('big').label).toBe('1267650600228229401496703205376');
    expect(object('b').label).toBe('True');
    expect(object('s').label).toBe('"hi"');
  });

  it("labels a str card as its value is shown, escaped: 'a\\nb' and 'a b' apart (#57)", () => {
    const { object } = promoted({ nl: { type: 'string', value: 'a\nb' }, sp: { type: 'string', value: 'a b' }, q: { type: 'string', value: 'say "hi"' } });
    expect([object('nl').label, object('sp').label, object('q').label]).toEqual(['"a\\nb"', '"a b"', '"say \\"hi\\""']);
  });

  it('shares one object between equal values, but not between 5 and 5.0', () => {
    const { byName } = promoted({ a: num(5), b: num(5), c: num(5, '5.0') });
    expect(byName.a).toEqual(byName.b);
    expect(byName.c).not.toEqual(byName.a);
  });

  it('promotes the primitives inside heap objects too, and leaves references alone', () => {
    const { s, byName } = promoted({ xs: { type: 'ref', heapId: '1' }, five: num(5) });
    expect(byName.xs).toEqual({ type: 'ref', heapId: '1' });
    const list = s.heap.find(h => h.id === '1')!;
    expect(list.properties[0].value).toEqual(byName.five);
  });

  it('draws each object CPython has as one card, by its identity, keeping its id (#83)', () => {
    const big = (objectId: string): PrimitiveValue => ({ type: 'number', value: 1000, objectId });
    const { object, byName } = promoted({ a: big('7'), b: big('8'), c: big('7'), d: { type: 'number', value: 1000 } });
    // Two equal 1000s computed apart are two objects; the same object is one card, whose id is the object's.
    expect([object('a').id, object('b').id, object('c').id]).toEqual(['7', '8', '7']);
    expect(byName.a).toEqual(byName.c);
    expect(object('a').label).toBe('1000');
    // A value without its identity (an older exported file) is one card per value as written.
    expect(object('d').id).toBe('90000');
  });

  it("promotes a dict's primitive keys as well, sharing the card of a variable that holds the same object (#120)", () => {
    const name: PrimitiveValue = { type: 'string', value: 'name', objectId: '7' };
    const snapshot = snapshotOf({ k: name });
    snapshot.heap[0] = { id: '1', objectType: 'dict', properties: [{ key: "'name'", keyValue: name, value: num(5) }] };
    const s = promoteToHeap(snapshot);
    expect(s.heap[0].properties[0].keyValue).toEqual({ type: 'ref', heapId: '7' });
    expect(s.callStack[0].variables[0].value).toEqual({ type: 'ref', heapId: '7' });
    expect(s.heap.filter(o => o.id === '7')).toEqual([{ id: '7', objectType: 'str', label: '"name"', properties: [] }]);
    // An object's attribute has a name, not a key that is an object.
    expect(snapshotOf({}).heap[0].properties[0]).not.toHaveProperty('keyValue');
    expect(promoteToHeap(snapshotOf({})).heap[0].properties[0]).not.toHaveProperty('keyValue');
  });

  it('leaves a "… n more" marker alone: it is no value (#81)', () => {
    const snapshot = snapshotOf({});
    const more: PrimitiveValue = { type: 'empty', value: null, display: '… 50 more (150 in all)' };
    snapshot.heap[0].properties.push({ key: '…', value: more });
    const s = promoteToHeap(snapshot);
    expect(s.heap.find(h => h.id === '1')!.properties[1].value).toEqual(more);
    expect(s.heap.some(h => h.label === '… 50 more (150 in all)')).toBe(false);
  });
});
