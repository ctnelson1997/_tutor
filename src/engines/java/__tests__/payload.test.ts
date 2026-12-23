/**
 * What the steps of a run cost to send from the worker and to keep (#18).
 * Each step shares what didn't change with the steps before it, so the
 * worker's postMessage (a structured clone, measured with v8.serialize)
 * carries each unchanged object once. Before #18, the insertion sort below
 * cost 75 MB and the list of 1,000 objects 516 MB.
 */
import { describe, it, expect } from 'vitest';
import { serialize } from 'node:v8';
import { parseJava } from '../parser';
import { JavaInterpreter } from '../interpreter';
import { HEAVY_PROGRAMS } from '../../../../scripts/java-payload';
import { shareSnapshots } from '../../../utils/snapshotSharing';
import { postOutput } from '../../postedOutput';
import { packedRoundTrip } from '../../../utils/__tests__/packingCheck';

const run = (source: string) => new JavaInterpreter().execute(parseJava(source)).snapshots;
const MB = 1e6;
/** The heavy programs take a second or two alone, longer while other suites run. */
const HEAVY = { timeout: 30_000 };

describe('snapshot payload', () => {
  it('keeps an insertion sort of 300 ints (5,000 steps) under 5 MB', HEAVY, () => {
    const snapshots = run(HEAVY_PROGRAMS['insertion sort of 300 ints']);
    expect(snapshots).toHaveLength(5000);
    expect(serialize(snapshots).length).toBeLessThan(5 * MB);
  });

  it('exports the 50 x 50 grid filled cell by cell (5,000 steps, hundreds of MB as JSON) in under 5 MB, every shared part once (#55)', HEAVY, () => {
    const snapshots = shareSnapshots(run(HEAVY_PROGRAMS['50 x 50 grid filled cell by cell']));
    expect(snapshots).toHaveLength(5000);
    expect(packedRoundTrip(snapshots).chars).toBeLessThan(5 * MB);
  });

  it('posts a 2,500-line print loop in under 5 MB, each line once (#56: 223 MB before)', HEAVY, () => {
    const snapshots = run(HEAVY_PROGRAMS['2,500-line print loop']);
    expect(snapshots.at(-1)!.stdout).toHaveLength(2500);
    // what the worker posts
    expect(serialize(postOutput({ type: 'result', snapshots })).length).toBeLessThan(5 * MB);
    // the finished lines are the same strings from step to step, not split again
    expect(snapshots.at(-1)!.stdout[0]).toBe(snapshots[10].stdout[0]);
  });

  it('posts a sieve to 10,000 in under 5 MB, drawing the first elements (#106: 173 MB before)', HEAVY, () => {
    const snapshots = run(HEAVY_PROGRAMS['sieve of Eratosthenes to 10,000']);
    expect(snapshots).toHaveLength(5000);
    expect(serialize(snapshots).length).toBeLessThan(5 * MB);
    // The writes past the 100 shown leave the array's drawing the object it was.
    expect(new Set(snapshots.slice(-1000).map(s => s.heap[0])).size).toBe(1);
  });

  it('runs a sieve to 100,000 to the step cap within the time budget, keeping its steps (#106)', HEAVY, () => {
    const { snapshots, failure } = new JavaInterpreter().execute(parseJava(HEAVY_PROGRAMS['sieve of Eratosthenes to 10,000'].replace('10000', '100000')));
    expect(failure?.message).toMatch(/^Stopped after 5000 steps/);
    expect(snapshots).toHaveLength(5000);
  });

  it('draws the first 100 elements of an array, list or set and 50 entries of a map, then how many more there are (#106)', () => {
    const { heap } = run(`import java.util.*;
public class Main {
  public static void main(String[] args) {
    int[][] rows = new int[150][];
    String[] exact = new String[100];
    List<Integer> squares = new ArrayList<>();
    Map<Integer, Integer> map = new TreeMap<>();
    for (int i = 0; i < 300; i++) { squares.add(i * i); map.put(i, -i); }
    Set<Integer> set = new TreeSet<>(squares);
  }
}`).at(-1)!;
    const drawn = heap.map(h => [h.label, h.properties.length, h.properties.at(-1)!.key, h.properties.at(-1)!.value]);
    const more = (display: string) => ({ type: 'empty', value: null, display });
    expect(drawn).toEqual([
      ['int[150][]', 101, '…', more('… 50 more (150 in all)')],
      ['String[]', 100, '99', { type: 'null', value: null }],
      ['ArrayList, size 300', 101, '…', more('… 200 more (300 in all)')],
      ['TreeMap, size 300', 51, '…', more('… 250 more (300 in all)')],
      ['TreeSet, size 300', 101, '…', more('… 200 more (300 in all)')],
    ]);
  });

  it('draws an object past the cut only where something else refers to it, and a change within it (#106)', () => {
    const snapshots = run(`import java.util.*;
public class Main {
  static class P { int x; P(int x) { this.x = x; } }
  public static void main(String[] args) {
    List<P> all = new ArrayList<>();
    for (int i = 0; i < 120; i++) all.add(new P(i));
    P hidden = all.get(110);
    all.get(5).x = -5;
    all.remove(119);
    all.set(0, null);
  }
}`);
    const people = (s: (typeof snapshots)[number]) => s.heap.filter(h => h.label === 'P').map(h => (h.properties[0].value as { value: number }).value);
    const last = snapshots.at(-1)!;
    expect(people(last)).toEqual([1, 2, 3, 4, -5, ...Array.from({ length: 94 }, (_, i) => i + 6), 110]);
    expect(last.heap[0].label).toBe('ArrayList, size 119');
  });

  it('keeps 1,000 small objects in a list under 15 MB', HEAVY, () => {
    expect(serialize(run(HEAVY_PROGRAMS['1,000 small objects in an ArrayList'])).length).toBeLessThan(15 * MB);
  });

  it.fails('takes about as long over a long string as over a short one: it never changes (#154)', HEAVY, () => {
    const time = (length: number) => {
      const start = performance.now();
      run(`public class Main {
  public static void main(String[] args) {
    String s = "ab".repeat(${length / 2});
    int c = 0;
    for (int i = 0; i < 600; i++) if (s.charAt(i % 7) == 'a') c++;
  }
}`);
      return performance.now() - start;
    };
    time(1000); // the parser and the library are loaded
    // over a second against 0.05 s, before a fix
    expect(time(100_000)).toBeLessThan(150 + 4 * time(1000));
  });

  it('shares an object that never changes across every step', () => {
    const snapshots = run(`public class Main {
  public static void main(String[] args) {
    int[] fixed = {1, 2, 3};
    int[] moving = new int[3];
    for (int i = 0; i < 3; i++) moving[i] = fixed[i] * 2;
  }
}`);
    const fixedIn = (s: (typeof snapshots)[number]) => s.heap.find(h => h.properties[0]?.value.type === 'number' && h.properties[0].value.value === 1)!;
    const first = fixedIn(snapshots[1]); // the first step is before fixed exists
    for (const s of snapshots.slice(1)) expect(fixedIn(s)).toBe(first);
    const moving = snapshots.map(s => s.heap.find(h => h !== fixedIn(s))).filter(h => h !== undefined);
    expect(new Set(moving).size).toBe(4); // [0,0,0], then one version per write
  });
});
