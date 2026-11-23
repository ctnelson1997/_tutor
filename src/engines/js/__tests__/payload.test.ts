/**
 * What the JS engine's steps cost to send from the worker (#49). Each step
 * shares what didn't change with the steps before it as it is recorded, so the
 * worker's postMessage (a structured clone, measured with v8.serialize) carries
 * each unchanged object once. Before #49 the insertion sort below posted
 * 26 MB, recursion 1,000 deep 52 MB, and a runaway recursion stopped at the
 * step cap 208 MB (482 MB before #44).
 */
import { serialize } from 'node:v8';
import { describe, expect, it } from 'vitest';
import type { ExecutionSnapshot } from '../../../types/snapshot';
import { HEAVY_JS_PROGRAMS } from '../../../../scripts/js-payload';
import { runJsTutor, runJsTutorPosted } from './node/harness';
import { shareSnapshots } from '../../../utils/snapshotSharing';
import { packedRoundTrip } from '../../../utils/__tests__/packingCheck';

const MB = 1e6;
const HEAVY = { timeout: 30_000 };

/** A run's steps, and the size of what the worker posted (each line of output once, #56). */
async function posted(source: string): Promise<{ snapshots: ExecutionSnapshot[]; bytes: number }> {
  const { reply, postedBytes } = await runJsTutorPosted(source, 60_000);
  if (reply.type !== 'result') throw new Error(reply.message);
  return { snapshots: reply.snapshots, bytes: postedBytes };
}

describe('JS snapshot payload (#49)', () => {
  it('posts an insertion sort of 300 numbers (5,000 steps) in under 5 MB', HEAVY, async () => {
    const { snapshots, bytes } = await posted(HEAVY_JS_PROGRAMS['insertion sort of 300 numbers']);
    expect(snapshots).toHaveLength(5000);
    expect(bytes).toBeLessThan(5 * MB);
  });

  it('posts a 2,500-line print loop in under 5 MB, each line once (#56: 233 MB before)', HEAVY, async () => {
    const { snapshots, bytes } = await posted(HEAVY_JS_PROGRAMS['2,500-line print loop']);
    expect(snapshots.at(-1)!.stdout).toHaveLength(2500);
    expect(snapshots.at(-1)!.stdout[2499]).toBe(`line 2499 ${'x'.repeat(60)}`);
    expect(bytes).toBeLessThan(5 * MB);
  });

  it('exports the 50 x 50 grid filled cell by cell (hundreds of MB as JSON) in under 5 MB, every shared part once (#55)', HEAVY, async () => {
    const { snapshots } = await posted(HEAVY_JS_PROGRAMS['50 x 50 grid filled cell by cell']);
    expect(snapshots.at(-1)!.stdout).toEqual(['2401']);
    expect(packedRoundTrip(shareSnapshots(snapshots)).chars).toBeLessThan(5 * MB);
  });

  it('posts 1,000 objects in an array in under 5 MB, and recursion 1,000 deep in under 10 MB', HEAVY, async () => {
    expect((await posted(HEAVY_JS_PROGRAMS['1,000 small objects in an array'])).bytes).toBeLessThan(5 * MB);
    expect((await posted(HEAVY_JS_PROGRAMS['recursion 1,000 deep'])).bytes).toBeLessThan(10 * MB);
  });

  it('posts an array that never changes as one object, and frames and stdout that are unchanged once', async () => {
    const { snapshots } = await posted(`const fixed = [1, 2, 3];
const moving = [0, 0, 0];
for (let i = 0; i < 3; i++) moving[i] = fixed[i] * 2;
console.log(moving);`);
    const fixedIn = (s: ExecutionSnapshot) => s.heap.find(h => (h.properties[0]?.value as { value?: unknown }).value === 1);
    const withFixed = snapshots.filter(s => fixedIn(s));
    for (const s of withFixed) expect(fixedIn(s)).toBe(fixedIn(withFixed[0]));
    // the loop's steps share the stdout array (nothing printed yet)
    const loop = snapshots.filter(s => s.line === 3);
    for (const s of loop) expect(s.stdout).toBe(loop[0].stdout);
  });
});

describe('the time budget, typed arrays and big objects (#91)', () => {
  it('runs a sieve on a 100,001-element typed array to the step cap in seconds, drawing its first 100 elements', HEAVY, async () => {
    const started = Date.now();
    const reply = await runJsTutor(`const N = 100000;
const isPrime = new Uint8Array(N + 1).fill(1);
for (let i = 2; i * i <= N; i++) {
  if (isPrime[i]) for (let j = i * i; j <= N; j += i) isPrime[j] = 0;
}`, 60_000);
    if (reply.type !== 'result') throw new Error(reply.message);
    expect(reply.snapshots).toHaveLength(5000);
    expect(reply.error?.kind).toBe('limit');
    expect(Date.now() - started).toBeLessThan(8500);
    const sieve = reply.snapshots[4999].heap.find(h => h.label === 'Uint8Array');
    expect(sieve?.objectType).toBe('array');
    expect(sieve?.properties).toHaveLength(101);
    expect(sieve?.properties[100]).toEqual({ key: '...', value: { type: 'string', value: '(99901 more)' } });
    expect(serialize(reply).length).toBeLessThan(5 * MB);
  });

  it('ends a run whose steps are slow (an object of 100,000 keys) within the budget, with its steps', HEAVY, async () => {
    const started = Date.now();
    const reply = await runJsTutor(`const o = {};
for (let i = 0; i < 100000; i++) o["k" + i] = i;
let s = 0;
while (true) s++;`, 60_000);
    if (reply.type !== 'result') throw new Error(reply.message);
    expect(reply.snapshots.length).toBeGreaterThan(0);
    expect(reply.error?.kind).toBe('limit');
    expect(Date.now() - started).toBeLessThan(9500);
  });

  it("doesn't stop a loop that takes no step at 10,000 iterations, and stops one that never ends", async () => {
    const done = await runJsTutor('const big = [...Array(12000).keys()];\nlet last;\nfor (last of big) {}\nconsole.log(last);');
    if (done.type !== 'result') throw new Error(done.message);
    expect(done.error).toBeUndefined();
    expect(done.snapshots[done.snapshots.length - 1].stdout).toEqual(['11999']);
    const endless = await runJsTutor('let n = 0;\nfor (;;) {}');
    expect(endless.type === 'result' && endless.error).toEqual({ kind: 'limit', message: 'Infinite loop detected (a loop ran 10000000 times without a step)' });
  });

  it('stops at 10,000 lines of console output, keeping its steps', async () => {
    const { reply, postedBytes } = await runJsTutorPosted('setInterval(console.log, 0, "tick");');
    if (reply.type !== 'result') throw new Error(reply.message);
    expect(reply.error).toEqual({ kind: 'limit', message: 'Stopped after 10000 lines of output, the most that can be shown.' });
    expect(reply.snapshots[reply.snapshots.length - 1].stdout).toHaveLength(10000);
    expect(postedBytes).toBeLessThan(1 * MB);
  });

  it('lets a program print exactly 10,000 lines and end normally, as JavaTutor and PyTutor (#56)', async () => {
    const reply = await runJsTutor('console.log("x\\n".repeat(9999) + "x");');
    if (reply.type !== 'result') throw new Error(reply.message);
    expect(reply.error).toBeUndefined();
    expect(reply.snapshots.at(-1)!.stdout).toHaveLength(10000);
  });

  it('keeps 1,000,000 characters, then stops with a notice that says so (#56)', async () => {
    const reply = await runJsTutor('console.log("ab".repeat(400000));\nconsole.log("c".repeat(300000));');
    if (reply.type !== 'result') throw new Error(reply.message);
    expect(reply.error).toEqual({ kind: 'limit', message: 'Stopped after 1000000 characters of output, the most that can be shown.' });
    expect(reply.snapshots.at(-1)!.stdout.map(l => l.length)).toEqual([800000, 200000]);
  });
});
