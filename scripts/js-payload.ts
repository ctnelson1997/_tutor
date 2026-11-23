/**
 * How big the JS engine's replies are (#49). For a few heavy programs and for
 * the whole Node corpus: the number of steps, the run time, the size as
 * plain JSON, the size the worker's postMessage transferred (a structured
 * clone of the reply as posted, each line of output once, #56, measured with
 * v8.serialize, which writes an object shared between snapshots once), and
 * what the steps add to an exported file (packed, #55). Each program runs as
 * the app runs it, in a worker (runJsTutorPosted).
 *
 *   npx tsx scripts/js-payload.ts          # everything
 *   npx tsx scripts/js-payload.ts --quick  # the heavy programs only
 */
import { fileURLToPath } from 'node:url';
import { loadCases, readGolden } from '../src/engines/js/__tests__/node/corpus';
import { caseTimeout, runJsTutorPosted } from '../src/engines/js/__tests__/node/harness';
import type { ExecutionSnapshot } from '../src/types/snapshot';
import { exportedStepsBytes } from '../src/utils/exportHtml';
import { shareSnapshots } from '../src/utils/snapshotSharing';

export const HEAVY_JS_PROGRAMS: Record<string, string> = {
  'insertion sort of 300 numbers': `const a = [];
for (let i = 0; i < 300; i++) a.push((i * 7919) % 300);
for (let i = 1; i < a.length; i++) {
  const key = a[i];
  let j = i - 1;
  while (j >= 0 && a[j] > key) {
    a[j + 1] = a[j];
    j--;
  }
  a[j + 1] = key;
}
console.log(a[0], a[299]);`,
  '1,000 small objects in an array': `const points = [];
for (let i = 0; i < 1000; i++) points.push({ x: i, y: i * 2 });
let sum = 0;
for (const p of points) sum += p.x + p.y;
console.log(sum);`,
  '50 x 50 grid filled cell by cell': `const n = 50;
const grid = [];
for (let r = 0; r < n; r++) {
  grid.push([]);
  for (let c = 0; c < n; c++) grid[r].push(r * c);
}
console.log(grid[49][49]);`,
  '2,500-line print loop': `for (let i = 0; i < 2500; i++) console.log('line', i, 'x'.repeat(60));`,
  'recursion 1,000 deep': `function depth(n) {
  if (n === 0) return 0;
  return 1 + depth(n - 1);
}
console.log(depth(1000));`,
};

/** `exportBytes`: what the steps add to an exported file (#55), their packed table. */
interface Payload { steps: number; ms: number; jsonBytes: number; cloneBytes: number; exportBytes: number }

export async function measure(source: string, timeoutMs = 60_000): Promise<Payload> {
  const started = performance.now();
  const { reply, postedBytes } = await runJsTutorPosted(source, timeoutMs);
  const ms = performance.now() - started;
  const snapshots: ExecutionSnapshot[] = reply.type === 'result' ? reply.snapshots : [];
  // One snapshot at a time: the whole array can exceed the longest string JavaScript allows.
  const jsonBytes = snapshots.reduce((n, s) => n + JSON.stringify(s).length + 1, 1);
  return { steps: snapshots.length, ms, jsonBytes, cloneBytes: postedBytes, exportBytes: exportedStepsBytes(shareSnapshots(snapshots)) };
}

const mb = (bytes: number) => `${(bytes / 1e6).toFixed(2).padStart(8)} MB`;
const line = (name: string, p: Payload) => `${name.padEnd(38)} ${String(p.steps).padStart(5)} steps ${p.ms.toFixed(0).padStart(6)} ms  json ${mb(p.jsonBytes)}  posted ${mb(p.cloneBytes)}  export ${mb(p.exportBytes)}`;

async function main(): Promise<void> {
  for (const [name, source] of Object.entries(HEAVY_JS_PROGRAMS)) console.log(line(name, await measure(source)));
  if (process.argv.includes('--quick')) return;
  let steps = 0, ms = 0, json = 0, clone = 0, exported = 0;
  let biggest = { id: '', bytes: 0 };
  for (const c of loadCases()) {
    const golden = readGolden(c);
    const p = await measure(c.source, golden ? caseTimeout(golden) : 60_000);
    steps += p.steps; ms += p.ms; json += p.jsonBytes; clone += p.cloneBytes; exported += p.exportBytes;
    if (p.cloneBytes > biggest.bytes) biggest = { id: c.id, bytes: p.cloneBytes };
  }
  console.log(`${line('the Node corpus', { steps, ms, jsonBytes: json, cloneBytes: clone, exportBytes: exported })}  (largest: ${biggest.id}, ${mb(biggest.bytes).trim()})`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
