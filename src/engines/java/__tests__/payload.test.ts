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

  // The sieve to 10,000 posts 173 MB and takes seconds a step to draw; to 100,000 it loses every step.
  it.fails('draws the first elements of a big array or list, not all of them (#106)', () => {
    const last = run(`import java.util.*;
public class Main {
  public static void main(String[] args) {
    boolean[] composite = new boolean[1000];
    List<Integer> squares = new ArrayList<>();
    for (int i = 0; i < 300; i++) squares.add(i * i);
  }
}`).at(-1)!;
    expect(last.heap).toHaveLength(2);
    for (const object of last.heap) expect(object.properties.length).toBeLessThanOrEqual(101);
  });

  it('keeps 1,000 small objects in a list under 15 MB', HEAVY, () => {
    expect(serialize(run(HEAVY_PROGRAMS['1,000 small objects in an ArrayList'])).length).toBeLessThan(15 * MB);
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
