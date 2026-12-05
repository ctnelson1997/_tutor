/**
 * Exported files checked in a real browser (#100, #54, #55): what nothing
 * else opens. For each language whose viewer is built (docs/viewer-<lang>.html,
 * `npm run build:viewer:all`), it runs real programs through the engine as the
 * worker does, exports them with the app's own buildExportHtml, opens each file
 * from disk in a headless Chromium (scripts/chromium.ts) and checks:
 *   - the 50 x 50 grid filled cell by cell (5,000 steps, hundreds of MB as plain
 *     JSON, #55) opens with every step and draws its last one;
 *   - a program printing `</script><img src=x onerror=alert(1)><!--<script>`
 *     (#54) shows the string as text, and none of it runs as markup;
 *   - a file with both examples, the second pasted in as a user would (#100),
 *     switches between them with the example picker;
 *   - and no page has an uncaught exception.
 *
 *   npx tsx scripts/export-browser-check.ts [js|py|java]   # every built viewer by default
 *
 * Exits with 1 if a check fails. Python's runs need Pyodide (a dev
 * dependency), and its viewer loads the engine from the CDN, as in the app.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runJava } from '../src/engines/java/run';
import { runJsTutor } from '../src/engines/js/__tests__/node/harness';
import { loadNodePyodide, type NodePyodide } from '../src/engines/py/__tests__/cpython/pyodideNode';
import { loadTracer, runProgram } from '../src/engines/py/run';
import { getTracerCode } from '../src/engines/py/tracer';
import type { LanguageId } from '../src/types/engine';
import type { WorkerMessage } from '../src/types/snapshot';
import { buildExportHtml, examplePayload, scriptSafeJson, type ExportInput } from '../src/utils/exportHtml';
import { shareSnapshots } from '../src/utils/snapshotSharing';
import { launchChrome, openPage, sleep, type Page } from './chromium';

const EVIL = '</script><img src=x onerror=alert(1)><!--<script>';

const PROGRAMS: Record<LanguageId, { grid: string; markup: string }> = {
  js: {
    grid: `const n = 50;
const grid = [];
for (let r = 0; r < n; r++) {
  grid.push(new Array(n).fill(0));
  for (let c = 0; c < n; c++) grid[r][c] = r * c;
}
console.log(grid[49][49]);`,
    markup: `const s = ${JSON.stringify(EVIL)};\nconsole.log(s);`,
  },
  java: {
    grid: `public class Main {
  public static void main(String[] args) {
    int n = 50;
    int[][] grid = new int[n][n];
    for (int r = 0; r < n; r++)
      for (int c = 0; c < n; c++)
        grid[r][c] = r * c;
    System.out.println(grid[49][49]);
  }
}`,
    markup: `public class Main {
  public static void main(String[] args) {
    String s = ${JSON.stringify(EVIL)};
    System.out.println(s);
  }
}`,
  },
  py: {
    grid: `n = 50
grid = [[0] * n for _ in range(n)]
for r in range(n):
    for c in range(n):
        grid[r][c] = r * c
print(grid[49][49])
`,
    markup: `s = ${JSON.stringify(EVIL)}\nprint(s)\n`,
  },
};

let pyodide: NodePyodide | undefined;

/** A program's run as the language's worker replies, steps shared as the store keeps them. */
async function exportInput(language: LanguageId, title: string, code: string): Promise<ExportInput> {
  let reply: WorkerMessage;
  if (language === 'java') reply = runJava(code, '');
  else if (language === 'js') reply = await runJsTutor(code, 60_000);
  else {
    if (!pyodide) {
      pyodide = await loadNodePyodide();
      loadTracer(pyodide, getTracerCode());
    }
    reply = runProgram(pyodide, code);
  }
  if (reply.type !== 'result') throw new Error(`${language} ${title}: ${reply.message}`);
  return { title, language, code, snapshots: shareSnapshots(reply.snapshots), ...(reply.error ? { error: reply.error } : {}) };
}

/** A second example pasted into an exported file, where its comment says to. */
function withSecondExample(html: string, second: ExportInput): string {
  const marker = '/* Paste additional example objects here';
  const at = html.lastIndexOf(marker);
  if (at < 0) throw new Error('no paste marker in the exported file');
  return `${html.slice(0, at)},\n        ${scriptSafeJson(examplePayload(second))}\n        ${html.slice(at)}`;
}

let failures = 0;
function check(ok: boolean, what: string): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures++;
}

const text = (page: Page): Promise<string> => page.evaluate(`document.getElementById('root')?.textContent ?? ''`);
const click = (page: Page, finder: string) => page.evaluate(`(() => { const el = ${finder}; if (!el) throw new Error('nothing to click: ${finder.replace(/'/g, '')}'); el.click(); })()`);
const button = (label: string) => `[...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === ${JSON.stringify(label)})`;

/** Open an exported file and check it shows `steps` steps, then its last one. */
async function opens(page: Page, file: string, steps: number, name: string): Promise<boolean> {
  page.exceptions.length = 0;
  await page.goto(pathToFileURL(file).href);
  const shown = await page.waitFor(`document.body.textContent.includes('Step 1 of ${steps}')`, 30_000);
  check(shown, `${name}: opens with its ${steps} steps`);
  if (!shown) {
    console.log(`     the page shows: ${JSON.stringify((await text(page)).slice(0, 200))}`);
    return false;
  }
  await click(page, button('Last step'));
  const last = await page.waitFor(`document.getElementById('root').textContent.includes('Step ${steps} of ${steps}')`, 10_000);
  check(last && (await text(page)).includes('Frames'), `${name}: draws its last step`);
  return true;
}

const languages = (['js', 'java', 'py'] as const).filter(l => !process.argv[2] || l === process.argv[2]);
const dir = mkdtempSync(join(tmpdir(), 'tutor-exports-'));
const browser = await launchChrome(['--allow-file-access-from-files']);
try {
  const page = await openPage(browser.cdp);
  for (const language of languages) {
    const viewer = `docs/viewer-${language}.html`;
    if (!existsSync(viewer)) {
      console.log(`skip ${language}: ${viewer} isn't built (npm run build:viewer:${language})`);
      continue;
    }
    const template = readFileSync(viewer, 'utf8');
    const grid = await exportInput(language, `${language} grid`, PROGRAMS[language].grid);
    const markup = await exportInput(language, `${language} markup`, PROGRAMS[language].markup);

    const gridHtml = buildExportHtml(template, grid);
    const gridFile = join(dir, `${language}-grid.html`);
    writeFileSync(gridFile, gridHtml);
    await opens(page, gridFile, grid.snapshots.length, `${language} grid (${(gridHtml.length / 1e6).toFixed(1)} MB file)`);
    check(page.exceptions.length === 0, `${language} grid: no uncaught exception ${page.exceptions.join(' | ')}`);

    const markupFile = join(dir, `${language}-markup.html`);
    writeFileSync(markupFile, buildExportHtml(template, markup));
    page.dialogs.length = 0;
    if (await opens(page, markupFile, markup.snapshots.length, `${language} markup`)) {
      check((await text(page)).includes(EVIL), `${language} markup: the string shows as text`);
      const images = await page.evaluate(`document.querySelectorAll('img[src="x"]').length`);
      check(images === 0 && page.dialogs.length === 0, `${language} markup: none of it ran as markup (${images} images, ${page.dialogs.length} alerts)`);
    }
    check(page.exceptions.length === 0, `${language} markup: no uncaught exception ${page.exceptions.join(' | ')}`);

    const bothFile = join(dir, `${language}-both.html`);
    writeFileSync(bothFile, withSecondExample(gridHtml, markup));
    if (await opens(page, bothFile, grid.snapshots.length, `${language} two examples`)) {
      await click(page, `document.getElementById('viewer-examples')`);
      await sleep(300);
      await click(page, `[...document.querySelectorAll('.dropdown-item')].find(a => a.textContent === ${JSON.stringify(markup.title)})`);
      const switched = await page.waitFor(`document.getElementById('root').textContent.includes('Step 1 of ${markup.snapshots.length}')`, 10_000);
      check(switched && (await text(page)).includes(EVIL), `${language} two examples: the picker switches to the second`);
    }
    check(page.exceptions.length === 0, `${language} two examples: no uncaught exception ${page.exceptions.join(' | ')}`);
  }
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failures === 0 ? 'OK: every exported file opens and shows its steps' : `FAIL: ${failures} checks failed`);
process.exit(failures === 0 ? 0 : 1);
