/**
 * Every corpus case run in a real browser (#61): what the differential suites,
 * which run in Node, can't see (a browser's own sort or string hashing, its
 * workers, the app's executors). For each language, a Vite dev server and a
 * headless Chromium page (scripts/chromium.ts); each case goes through the
 * app's own engine (`getEngine(lang).execute`, the worker the app uses), and
 * its reply is compared with the one the Node harness gets for the same case
 * (runJava; runJsTutor in a Node worker; the CPython suite's RunnerPool), which
 * the suites check against Java, Node and CPython: the console at the last
 * step and how the run ended (its kind and message), and for Java and Python
 * the number of steps and the error's stderr too. JSTutor runs the browser's
 * own built-ins, so a sort's comparator runs as often as the browser's sort
 * calls it (steps differ), and a syntax error has the browser's column.
 *
 *   npx tsx scripts/browser-corpus-check.ts [js|py|java] [filter]
 *
 * Exits with 1 if a case differs, other than the differences listed in
 * EXPECTED below. Python's engine loads Pyodide from the CDN, as in the app.
 */
import { createServer } from 'vite';
import { runJava } from '../src/engines/java/run';
import { loadCases as loadJavaCases } from '../src/engines/java/__tests__/jdk/corpus';
import { loadCases as loadJsCases, readGolden } from '../src/engines/js/__tests__/node/corpus';
import { caseTimeout, runJsTutor } from '../src/engines/js/__tests__/node/harness';
import { loadCases as loadPyCases } from '../src/engines/py/__tests__/cpython/corpus';
import { RunnerPool } from '../src/engines/py/__tests__/cpython/harness';
import type { LanguageId } from '../src/types/engine';
import type { WorkerMessage } from '../src/types/snapshot';
import { launchChrome, openPage } from './chromium';

/**
 * Differences a browser has from Node for a reason, by case id: none today.
 * (A Python program printing a set of strings would be one: restored
 * interpreters share the snapshot's string-hash seed, random per page, #35,
 * where the suite's is 0.)
 */
const EXPECTED: Record<string, string> = {};

/**
 * What is compared, made the same way in the page and in Node (a function's
 * source, so both run the very same code): the steps' number, how the run
 * ended, and the console at the last step.
 */
const DIGEST = `function digest(reply) {
  if (reply.type !== 'result') return { error: reply.message };
  const last = reply.snapshots[reply.snapshots.length - 1];
  const out = last ? (last.console ? last.console.map(l => (l.stream === 'stderr' ? '[err] ' : '') + l.text) : last.stdout) : [];
  const e = reply.error;
  return { steps: reply.snapshots.length, ending: e ? { kind: e.kind ?? null, message: e.message, stderr: e.stderr ?? null } : null, out };
}`;
const digest = new Function(`return (${DIGEST})`)() as (reply: WorkerMessage) => unknown;

interface Digest { error?: string; steps?: number; ending?: { kind: string | null; message: string; stderr: string | null } | null; out?: string[] }

/** What must agree: everything for Java and Python; for JS, the console and the ending's kind and message. */
function compared(lang: LanguageId, d: unknown): unknown {
  const x = d as Digest;
  if (lang !== 'js' || x.error !== undefined) return x;
  return { out: x.out, ending: x.ending ? { kind: x.ending.kind, message: x.ending.message } : null };
}

interface Case { id: string; source: string; stdin: string; node: () => Promise<WorkerMessage> }

function casesOf(lang: LanguageId, filter: string, pool: () => RunnerPool): Case[] {
  if (lang === 'java') {
    return loadJavaCases().filter(c => c.id.includes(filter))
      .map(c => ({ id: c.id, source: c.source, stdin: c.stdin ?? '', node: async () => runJava(c.source, c.stdin ?? '') }));
  }
  if (lang === 'js') {
    return loadJsCases().filter(c => c.id.includes(filter)).map(c => {
      const golden = readGolden(c);
      return { id: c.id, source: c.source, stdin: '', node: () => runJsTutor(c.source, golden ? caseTimeout(golden) : 60_000) };
    });
  }
  return loadPyCases().filter(c => c.id.includes(filter))
    .map(c => ({ id: c.id, source: c.source, stdin: c.stdin ?? '', node: async () => (await pool().run(c.source, c.stdin ?? null)).reply }));
}

const languages = (['java', 'js', 'py'] as const).filter(l => !process.argv[2] || l === process.argv[2]);
const filter = process.argv[3] ?? '';
let differences = 0, expected = 0, total = 0;
let runners: RunnerPool | null = null;
const pool = () => (runners ??= new RunnerPool(2));
const browser = await launchChrome();
try {
  for (const lang of languages) {
    const cases = casesOf(lang, filter, pool);
    const server = await createServer({ mode: lang, logLevel: 'warn', server: { port: 5197 } });
    await server.listen();
    try {
      const page = await openPage(browser.cdp);
      await page.goto(server.resolvedUrls!.local[0]);
      const evaluate = (c: Case) => page.evaluate(`(async () => {
        const { getEngine } = await import('/src/engines/registry.ts');
        const engine = await getEngine(${JSON.stringify(lang)});
        const reply = await engine.execute(${JSON.stringify(c.source)}, { stdin: ${JSON.stringify(c.stdin)} });
        return (${DIGEST})(reply);
      })()`);
      // Once more after a failure: a dev server's first start may reload the page while it optimizes dependencies.
      const run = (c: Case) => evaluate(c).catch(async () => {
        await page.goto(server.resolvedUrls!.local[0]);
        return evaluate(c);
      });
      let langDiffs = 0;
      for (const c of cases) {
        total++;
        const [inBrowser, inNode] = [await run(c), digest(await c.node())];
        if (JSON.stringify(compared(lang, inBrowser)) === JSON.stringify(compared(lang, inNode))) continue;
        if (EXPECTED[c.id]) {
          expected++;
          console.log(`  expected  ${lang} ${c.id}: ${EXPECTED[c.id]}`);
          continue;
        }
        differences++;
        langDiffs++;
        // Where the two first differ, with some of what comes before.
        const [b, n] = [JSON.stringify(compared(lang, inBrowser)), JSON.stringify(compared(lang, inNode))];
        let at = 0;
        while (at < b.length && b[at] === n[at]) at++;
        const from = Math.max(0, at - 150);
        console.log(`  DIFFERS   ${lang} ${c.id} (at character ${at})\n    browser: …${b.slice(from, at + 250)}\n    node:    …${n.slice(from, at + 250)}`);
      }
      console.log(`${lang}: ${cases.length - langDiffs} of ${cases.length} cases as in Node${page.exceptions.length ? `; page exceptions: ${page.exceptions.slice(0, 3).join(' | ')}` : ''}`);
    } finally {
      await server.close();
    }
  }
} finally {
  await browser.close();
  runners?.close();
}
console.log(differences === 0 ? `OK: ${total} cases, ${expected} expected differences` : `FAIL: ${differences} of ${total} cases differ`);
process.exit(differences === 0 ? 0 : 1);
