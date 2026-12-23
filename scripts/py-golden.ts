/**
 * Regenerate the CPython differential goldens (src/engines/py/__tests__/cpython/):
 * run every corpus case in CPython 3.12 and record what it did (#29).
 *
 *   npm run test:py:golden                  # every case
 *   npm run test:py:golden -- realistic/    # only cases whose id contains "realistic/"
 *   npm run test:py:golden -- --check       # write nothing; exit 1 if any golden is stale
 *
 * CPython is Pyodide under Node, from the `pyodide` dev dependency, which must
 * be the version PyTutor ships (PYODIDE_VERSION); others are refused, so goldens
 * stay stable. `npm test` itself only reads the goldens.
 *
 * Each case runs in fresh interpreters: traced, then once more untraced to
 * check that the reference trace doesn't change what the program does. A few
 * processes (this script with --serve) record case after case, so all of them
 * take two to three minutes. --record <id or file.py> prints one golden.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { version } from 'pyodide';
import { PYODIDE_VERSION } from '../src/engines/py/run';
import {
  CASES_DIR,
  SYNTAX_ERRORS_CATEGORY,
  caseHash,
  findOrphanFiles,
  formatGolden,
  loadCases,
  readsClock,
  type PyCase,
  type PyGolden,
} from '../src/engines/py/__tests__/cpython/corpus';
import { recordGolden } from '../src/engines/py/__tests__/cpython/record';

const TIMEOUT_MS = 60_000;
const self = fileURLToPath(import.meta.url);

function checkPyodideVersion(): void {
  if (version !== PYODIDE_VERSION) {
    console.error(`Goldens must come from Pyodide ${PYODIDE_VERSION} (what PyTutor loads), but the dev dependency is ${version}.`);
    process.exit(1);
  }
}

type Recorded = PyGolden & { problem?: string };

async function recordProgram(source: string, stdin: string | null): Promise<Recorded> {
  const { golden, problem } = await recordGolden(source, stdin);
  return { ...golden, sourceSha256: caseHash(source, stdin), ...(problem ? { problem } : {}) };
}

/** Print one case's golden as JSON (by id, or a .py file with an optional .stdin beside it). */
async function recordOne(target: string): Promise<void> {
  let source: string;
  let stdin: string | null;
  if (target.endsWith('.py') && existsSync(target)) {
    source = readFileSync(target, 'utf8').replace(/\r\n/g, '\n');
    const stdinPath = target.replace(/\.py$/, '.stdin');
    stdin = existsSync(stdinPath) ? readFileSync(stdinPath, 'utf8').replace(/\r\n/g, '\n') : null;
  } else {
    const c = loadCases().find(x => x.id === target);
    if (!c) throw new Error(`no case ${target}`);
    ({ source, stdin } = c);
  }
  const out = await recordProgram(source, stdin);
  process.stdout.write(JSON.stringify(out), () => process.exit(0));
}

interface Request { source: string; stdin: string | null }
type Reply = { golden: Recorded } | { error: string };

/** Child mode: record each program the parent sends. */
function serve(): void {
  process.on('message', ({ source, stdin }: Request) => {
    (globalThis as { gc?: () => void }).gc?.();   // the last program's interpreters: tens of megabytes each
    recordProgram(source, stdin).then(
      golden => process.send!({ golden } satisfies Reply),
      (e: unknown) => process.send!({ error: e instanceof Error ? e.message : String(e) } satisfies Reply),
    );
  });
}

/** One recording process, started when first needed and again after it dies. */
class Recorder {
  private child: ChildProcess | null = null;
  private stderr = '';

  record(c: PyCase): Promise<Recorded> {
    const child = (this.child ??= this.start());
    this.stderr = '';
    return new Promise((resolve, reject) => {
      const done = (alive: boolean) => {
        clearTimeout(timer);
        child.off('message', onMessage);
        child.off('exit', onExit);
        if (!alive) { child.kill(); this.child = null; }
      };
      const onMessage = (m: Reply) => {
        done(true);
        if ('error' in m) reject(new Error(m.error.slice(0, 1200)));
        else resolve(m.golden);
      };
      const onExit = (code: number | null) => { done(false); reject(new Error(`exit ${code}: ${this.stderr.slice(-800)}`)); };
      const timer = setTimeout(() => { done(false); reject(new Error(`still recording after ${TIMEOUT_MS / 1000} s`)); }, TIMEOUT_MS);
      child.on('message', onMessage);
      child.on('exit', onExit);
      child.send({ source: c.source, stdin: c.stdin } satisfies Request);
    });
  }

  private start(): ChildProcess {
    const child = fork(self, ['--serve'], { execArgv: ['--expose-gc', '--import', 'tsx'], serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    child.stderr!.on('data', (d: Buffer) => { this.stderr += d.toString('utf8'); });
    return child;
  }

  close(): void {
    this.child?.kill();
  }
}

/** Why a golden can't be trusted, or null if it's fine. */
function validate(c: PyCase, golden: Recorded): string | null {
  if (golden.problem) return golden.problem;
  const expectsSyntaxError = c.category === SYNTAX_ERRORS_CATEGORY;
  if (expectsSyntaxError && golden.compileError === null) return `compiled, but cases in ${SYNTAX_ERRORS_CATEGORY}/ must not`;
  if (!expectsSyntaxError && golden.compileError !== null) {
    return `doesn't compile (only ${SYNTAX_ERRORS_CATEGORY}/ cases may): ${golden.compileError.class}: ${golden.compileError.msg} (line ${golden.compileError.line})`;
  }
  return null;
}

/** A golden without the times a program read, which are other ones at every recording. */
const withoutTimes = (golden: string): string => golden.replace(/\d+\.\d+|datetime\.datetime\([^)]*\)/g, '?');

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--serve')) { serve(); return; }
  const recordIndex = args.indexOf('--record');
  if (recordIndex >= 0) { await recordOne(args[recordIndex + 1]); return; }

  checkPyodideVersion();
  const check = args.includes('--check');
  const filters = args.filter(a => !a.startsWith('--'));
  const all = loadCases();
  const cases = filters.length ? all.filter(c => filters.some(f => c.id.includes(f))) : all;
  if (cases.length === 0) {
    console.error(`No cases match ${filters.join(', ')}`);
    process.exit(1);
  }
  console.log(`${check ? 'Checking' : 'Generating'} ${cases.length} golden(s) with Pyodide ${version}`);

  const problems: string[] = [];
  const stale: string[] = [];
  let written = 0;
  let done = 0;
  // The longest first (step caps, deep recursion), so none is left running alone at the end.
  const queue = [...cases].sort((a, b) => Number(b.category === 'limits') - Number(a.category === 'limits'));
  await Promise.all(Array.from({ length: Math.max(1, Math.min(6, availableParallelism() - 4, queue.length)) }, async () => {
    const recorder = new Recorder();
    for (let c = queue.shift(); c; c = queue.shift()) {
      let golden: Recorded;
      try {
        golden = await recorder.record(c);
      } catch (e) {
        problems.push(`${c.id}: ${(e as Error).message}`);
        continue;
      }
      if (++done % 25 === 0 || done === cases.length) process.stdout.write(`  ran ${done}/${cases.length}\n`);
      const problem = validate(c, golden);
      if (problem) { problems.push(`${c.id}: ${problem}`); continue; }
      const text = formatGolden(golden);
      const current = existsSync(c.goldenPath) ? readFileSync(c.goldenPath, 'utf8').replace(/\r\n/g, '\n') : null;
      if (current === text || (current !== null && readsClock(c.source) && withoutTimes(current) === withoutTimes(text))) continue;
      if (check) { stale.push(c.id); continue; }
      mkdirSync(dirname(c.goldenPath), { recursive: true });
      writeFileSync(c.goldenPath, text);
      written++;
    }
    recorder.close();
  }));

  // A full run also deletes goldens whose case was renamed or deleted.
  const orphans = filters.length ? [] : findOrphanFiles(all).filter(o => o.endsWith('.golden.json'));
  if (!check) for (const o of orphans) unlinkSync(join(CASES_DIR, o));

  if (check) {
    console.log(`${cases.length - stale.length - problems.length} up to date, ${stale.length} stale or missing, ${orphans.length} orphaned golden(s)`);
    for (const id of stale.sort()) console.log(`  stale: ${id}`);
    for (const o of orphans) console.log(`  orphan: ${o}`);
  } else {
    console.log(`${written} written, ${cases.length - written - problems.length} unchanged, ${orphans.length} orphaned golden(s) removed`);
  }
  for (const p of problems.sort()) console.error(`  ERROR ${p}`);
  if (problems.length || (check && (stale.length || orphans.length))) process.exit(1);
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
