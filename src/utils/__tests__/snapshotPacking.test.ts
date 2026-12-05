import { describe, expect, it } from 'vitest';
import { packSnapshots, packValue, unpackSnapshots, unpackValue } from '../snapshotPacking';
import type { ExecutionSnapshot, StackFrame } from '../../types/snapshot';
import { packedRoundTrip } from './packingCheck';

const through = <T,>(value: T): unknown => unpackValue(JSON.parse(JSON.stringify(packValue(value))));

describe('packValue / unpackValue (#55)', () => {
  it('gives back what JSON would: undefined and functions left out of objects, null in arrays, NaN and the infinities as null', () => {
    const value = {
      a: 1, b: 'two', c: true, d: null, e: undefined, f: () => 1,
      list: [1, undefined, NaN, Infinity, -Infinity, -0, 'x'],
      nested: { deeper: [{ k: 'v' }] },
    };
    expect(through(value)).toEqual(JSON.parse(JSON.stringify(value)));
    expect(packedRoundTrip(value).entries).toBeGreaterThan(0);
  });

  it('keeps 1, "1" and true apart, and each distinct primitive once', () => {
    const value = [1, '1', true, 1, '1', true, null, null];
    expect(through(value)).toEqual(value);
    // 1, '1', true, null and the array
    expect(packValue(value).table).toHaveLength(5);
  });

  it('writes a part the steps share once, and gives it back as one object', () => {
    const frame: StackFrame = {
      name: 'Global',
      variables: Array.from({ length: 50 }, (_, i) => ({ name: `v${i}`, value: { type: 'number' as const, value: i } })),
    };
    const output = ['hello'];
    const steps: ExecutionSnapshot[] = Array.from({ length: 100 }, (_, step) => ({
      step, line: step + 1, callStack: [frame], heap: [], stdout: output,
    }));
    const back = unpackSnapshots(JSON.parse(JSON.stringify(packSnapshots(steps))));
    expect(back).toHaveLength(100);
    for (const s of back) {
      expect(s.callStack[0]).toBe(back[0].callStack[0]);
      expect(s.stdout).toBe(back[0].stdout);
    }
    expect(back[99]).toEqual(steps[99]);
    // the frame and its parts once, not 100 times
    expect(JSON.stringify(packSnapshots(steps)).length).toBeLessThan(JSON.stringify(steps).length / 3);
  });

  it('writes a list that grows from step to step as what it gained, an earlier entry extended', () => {
    const lines = Array.from({ length: 2000 }, (_, i) => `line ${i} ${'x'.repeat(60)}`);
    // each step's output: all the lines so far, a new list each time
    const steps = lines.map((_, n) => ({ step: n, stdout: lines.slice(0, n + 1) }));
    const packed = packValue(steps);
    const extended = packed.table.filter(e => Array.isArray(e) && typeof e[0] === 'number' && e[0] < 0);
    expect(extended.length).toBeGreaterThan(1990);
    // linear: each line once and each step a few numbers, where the lists in full are 2,000,000 indices
    expect(JSON.stringify(packed).length).toBeLessThan(250_000);
    expect(packedRoundTrip(steps).entries).toBe(packed.table.length);
    expect(through(steps)).toEqual(steps);
  });

  it("doesn't extend a list that isn't the start of the next one", () => {
    const a = { k: 1 };
    const value = [[a, 'x', 'y'], [a, 'z', 'y', 'w'], [a, 'x']];
    expect(through(value)).toEqual(JSON.parse(JSON.stringify(value)));
    expect(packValue(value).table.some(e => Array.isArray(e) && typeof e[0] === 'number' && e[0] < 0)).toBe(false);
  });

  it('keeps a key named __proto__ a key', () => {
    const value = JSON.parse('{"__proto__": {"polluted": 1}, "ok": 2}');
    const back = through(value) as Record<string, unknown>;
    expect(Object.getPrototypeOf(back)).toBe(Object.prototype);
    expect(Object.keys(back)).toEqual(['__proto__', 'ok']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('refuses a cyclic structure and a BigInt, as JSON does', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => packValue(cyclic)).toThrow(/cyclic/);
    expect(() => packValue({ n: 1n })).toThrow(/BigInt/);
  });

  it('says what is wrong with a damaged table instead of giving back garbage', () => {
    expect(() => unpackValue({ table: [] })).toThrow(/no table/);
    expect(() => unpackValue({} as never)).toThrow(/no table/);
    expect(() => unpackValue({ table: [[1], 'later'] })).toThrow(/entry 0 refers to 1/);
    expect(() => unpackValue({ table: ['x', { a: 'zero' }] })).toThrow(/refers to "zero"/);
    expect(() => unpackSnapshots({ table: ['not a list'] })).toThrow(/not a list of steps/);
    expect(() => unpackValue({ table: ['x', [-1, 0]] })).toThrow(/extends entry 0, which isn't a list/);
    expect(() => unpackValue({ table: ['x', [-3, 0]] })).toThrow(/entry 1 refers to 2/);
  });
});
