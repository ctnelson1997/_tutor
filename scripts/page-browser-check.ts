/**
 * What the page around the engines does, checked in a real browser: running,
 * stepping, stopping, editing meanwhile, examples, share and embed links. The
 * unit tests have no DOM, so nothing else covers this.
 *
 *   npx tsx scripts/page-browser-check.ts            # every check, about 20 s
 *   npx tsx scripts/page-browser-check.ts embed      # the checks whose name contains "embed"
 *
 * A check with an `issue` fails today, waiting on it, like the suites'
 * known-failures.json. Exits 1 if another check fails, or if one of those
 * passes (delete its `issue` then). Needs a Chromium (see chromium.ts), and
 * starts Vite dev servers of its own.
 */
import { createServer as createHttpServer } from 'node:http';
import LZString from 'lz-string';
import { createServer, type ViteDevServer } from 'vite';
import { launchChrome, openPage, sleep, type Browser, type Page } from './chromium';

type Lang = 'js' | 'java';

const KEY_CODES: Record<string, number> = { ArrowRight: 39, ArrowLeft: 37, Enter: 13 };
const CONTROL_BAR = `document.querySelector('.control-bar').textContent`;

/** A page of the app, used as a student uses it: real clicks and keys. */
class App {
  readonly page: Page;
  private readonly browser: Browser;

  constructor(browser: Browser, page: Page) {
    this.browser = browser;
    this.page = page;
  }

  static async open(browser: Browser, url: string): Promise<App> {
    const page = await openPage(browser.cdp);
    const app = new App(browser, page);
    await app.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.goto(url);
    if (!(await page.waitFor('!!window.__cmView', 20_000))) throw new Error('the editor never appeared');
    return app;
  }

  send(method: string, params: object = {}) {
    return this.browser.cdp.send(method, params, this.page.session);
  }

  mouse(type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', x: number, y: number) {
    return this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1 });
  }

  /** The middle of the first element the selector matches whose text contains `text`. */
  private async middle(selector: string, text: string): Promise<[number, number]> {
    const at = await this.page.evaluate(`(() => {
      const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.includes(${JSON.stringify(text)}));
      if (!e) return null;
      e.scrollIntoView({ block: 'nearest' });
      const box = e.getBoundingClientRect();
      return [box.x + box.width / 2, box.y + box.height / 2];
    })()`);
    if (!at) throw new Error(`the page has no ${selector} ${text}`);
    return at;
  }

  async click(selector: string, text = ''): Promise<void> {
    const [x, y] = await this.middle(selector, text);
    await this.mouse('mousePressed', x, y);
    await this.mouse('mouseReleased', x, y);
    await sleep(100);
  }

  async drag(selector: string, dx: number, dy: number): Promise<void> {
    const [x, y] = await this.middle(selector, '');
    await this.mouse('mousePressed', x, y);
    await this.mouse('mouseMoved', x + dx, y + dy);
    await this.mouse('mouseReleased', x + dx, y + dy);
    await sleep(100);
  }

  async key(key: string, ctrl = false): Promise<void> {
    const event = { key, windowsVirtualKeyCode: KEY_CODES[key] ?? key.toUpperCase().charCodeAt(0), modifiers: ctrl ? 2 : 0 };
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...event });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
    await sleep(80);
  }

  async type(text: string): Promise<void> {
    await this.send('Input.insertText', { text });
    await sleep(100);
  }

  code(): Promise<string> {
    return this.page.evaluate('window.__cmView.state.doc.toString()');
  }

  /** Replace the code, as an edit of the student's. */
  async setCode(code: string): Promise<void> {
    await this.page.evaluate(`window.__cmView.dispatch({ changes: { from: 0, to: window.__cmView.state.doc.length, insert: ${JSON.stringify(code)} } })`);
    await sleep(100);
  }

  /** Run the code and wait for its steps. */
  async run(code?: string, ms = 15_000): Promise<void> {
    if (code !== undefined) await this.setCode(code);
    await this.click('button', 'Visualize');
    if (!(await this.page.waitFor(`/Step \\d+ of \\d+/.test(${CONTROL_BAR})`, ms))) throw new Error(`no steps after ${ms / 1000} s`);
  }

  /** The step shown and how many there are, or null when there are none. */
  async steps(): Promise<[number, number] | null> {
    const m = /Step (\d+) of (\d+)/.exec(await this.page.evaluate(CONTROL_BAR));
    return m && [Number(m[1]), Number(m[2])];
  }

  lastStep(): Promise<void> {
    return this.click('button[aria-label="Last step"]');
  }

  /** The console's lines, without its title and the empty line at its end. */
  console(): Promise<string[]> {
    return this.page.evaluate(`[...document.querySelectorAll('.console-panel > div')].map(e => e.textContent).filter(line => line !== '' && line !== 'Console Output')`);
  }

  arrows(): Promise<number> {
    return this.page.evaluate(`document.querySelectorAll('.cm-step-arrow').length`);
  }
}

interface Check {
  name: string;
  lang: Lang;
  /** Where the page opens, after the server's address. */
  path?: string;
  /** The issue it waits on: it fails today. */
  issue?: number;
  /** What is wrong, or undefined. */
  problem(app: App, server: string, browser: Browser): Promise<string | undefined>;
}

const same = (what: string, actual: unknown, expected: unknown) =>
  JSON.stringify(actual) === JSON.stringify(expected) ? undefined : `${what}: ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`;

const COUNT = 'let a = 1;\nlet b = 2;\nlet c = a + b;\nconsole.log(c);\nlet d = 9;';
/** A link's code, as encodeShareCode in src/utils/share.ts writes it (Node can't import that module: lz-string has no named exports there). */
const encodeShareCode = (code: string) => `v1~${LZString.compressToEncodedURIComponent(code)}`;
const embedOf = (code: string) => `#/embed/js/${encodeShareCode(code)}`;

const CHECKS: Check[] = [
  {
    name: 'run, then step with the buttons and the arrow keys', lang: 'js',
    async problem(app) {
      await app.run(COUNT);
      const seen = [await app.steps()];
      await app.key('ArrowRight');
      await app.key('ArrowRight');
      seen.push(await app.steps());
      await app.key('ArrowLeft');
      seen.push(await app.steps());
      await app.lastStep();
      seen.push(await app.steps());
      return same('steps', seen, [[1, 6], [3, 6], [2, 6], [6, 6]]) ?? same('console', await app.console(), ['3']) ?? same('markers at the last step', await app.arrows(), 1);
    },
  },
  {
    name: 'editing after a run ends its steps', lang: 'js',
    async problem(app) {
      await app.run(COUNT);
      await app.click('.cm-content');
      await app.type('x');
      return same('steps', await app.steps(), null);
    },
  },
  {
    name: 'a shared link opens behind a warning, then shows its code', lang: 'js', path: embedOf(COUNT),
    async problem(app, server) {
      await app.page.goto('about:blank');
      await app.page.goto(`${server}#/share/js/${encodeShareCode(COUNT)}`);
      if (!(await app.page.waitFor(`document.body.textContent.includes('let c = a + b')`, 10_000))) return 'the warning page never showed the code';
      if (await app.page.evaluate('!!window.__cmView')) return 'the editor opened without a warning';
      return undefined;
    },
  },
  {
    name: 'an embed runs its program and steps', lang: 'js', path: embedOf(COUNT),
    async problem(app) {
      if (!(await app.page.waitFor(`/Step 1 of 6/.test(${CONTROL_BAR})`, 10_000))) return `it shows ${JSON.stringify(await app.steps())}`;
      await app.key('ArrowRight');
      return same('steps', await app.steps(), [2, 6]);
    },
  },
  {
    name: 'the console follows its last line', lang: 'js',
    async problem(app) {
      await app.run('for (let i = 0; i < 40; i++) {\n  console.log(i);\n}');
      const below = () => app.page.evaluate(`(() => { const p = document.querySelector('.console-panel'); return [p.scrollHeight > p.clientHeight + 100, Math.round(p.scrollHeight - p.clientHeight - p.scrollTop) < 2]; })()`);
      await app.lastStep();
      return same('more lines than fit, and the last one shown', await below(), [true, true]) ?? same('last line', (await app.console()).at(-1), '39');
    },
  },
  {
    name: 'no marker is left in the editor after Stop Visualization', lang: 'js',
    async problem(app) {
      await app.run(COUNT);
      await app.key('ArrowRight');
      await app.key('ArrowRight');
      if ((await app.arrows()) !== 2) throw new Error('no two markers while stepping');
      await app.click('button', 'Stop Visualization');
      return same('markers left', await app.arrows(), 0);
    },
  },
  {
    name: "code edited during a run doesn't get the old program's steps", lang: 'js',
    async problem(app) {
      // A regular expression over 64 MB keeps the worker busy for a second or so.
      await app.setCode("let big = 'x'.repeat(2 ** 26).replace(/x/g, 'yy').length;\nconsole.log('old program', big);");
      await app.click('button', 'Visualize');
      if (await app.steps()) throw new Error('the run ended before the edit');
      await app.setCode("console.log('new program');");
      if (!(await app.page.waitFor(`/Step \\d+ of/.test(${CONTROL_BAR})`, 6_000))) return undefined;
      await app.lastStep();
      const shown = await app.console();
      return shown.some(line => line.includes('old program')) ? `the console shows ${JSON.stringify(shown)} beside ${JSON.stringify(await app.code())}` : undefined;
    },
  },
  {
    name: 'an embed leaves the page it is in where it is', lang: 'js',
    async problem(app, server) {
      const src = `${server}${embedOf('for (let i = 0; i < 40; i++) {\n  console.log(i);\n}')}`;
      const host = createHttpServer((_request, response) => {
        response.setHeader('content-type', 'text/html');
        response.end(`<body style="margin:0"><div style="height:3000px">top</div><iframe src="${src}" style="width:900px;height:600px"></iframe><div style="height:2000px"></div>`);
      });
      await new Promise<void>(resolve => host.listen(0, resolve));
      try {
        // On another host name than the embed's: another origin, as on a course's page.
        await app.page.goto(`http://127.0.0.1:${(host.address() as { port: number }).port}/`);
        await sleep(3000);
        return same('scrolled to', await app.page.evaluate('Math.round(scrollY)'), 0);
      } finally {
        host.close();
      }
    },
  },
  {
    name: "the drawing's scroll area shrinks again after a deep call", lang: 'js',
    async problem(app) {
      await app.run('function f(n) {\n  if (n === 0) return 0;\n  return f(n - 1);\n}\nlet x = 1;\nf(30);\nlet y = 2;');
      const height = () => app.page.evaluate(`document.querySelector('.viz-scroll').scrollHeight`);
      const sideways = () => app.page.evaluate(`(() => { const v = document.querySelector('.viz-scroll'); return v.scrollWidth - v.clientWidth; })()`);
      const before = await height();
      const slideTo = (step: number) => app.page.evaluate(`(() => {
        const slider = document.querySelector('.step-slider');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, ${step});
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await slideTo(60);
      await sleep(400);
      if ((await height()) <= before) throw new Error("the deep call's frames didn't need more room");
      const wide = await sideways();
      if (wide > 0) return `it scrolls ${wide}px sideways, though nothing is wider than it`;
      await app.lastStep();
      await sleep(400);
      const after = await height();
      return after > before + 50 ? `${before}px, then ${after}px with as few frames` : undefined;
    },
  },
  {
    name: 'an arrow is drawn from each reference to its object, wherever the drawing is scrolled', lang: 'js',
    async problem(app) {
      await app.run('let rows = [];\nfor (let i = 0; i < 12; i++) {\n  rows.push([i, [i]]);\n}\nlet last = rows[11];');
      await app.lastStep();
      await app.page.evaluate(`document.querySelector('.viz-scroll').scrollTop = 300`);
      await sleep(500); // the new cards have slid into place
      // Each arrow's end is on its card's left edge, in the page's coordinates, and it is painted there.
      const [arrows, off] = await app.page.evaluate(`(() => {
        const paths = [...document.querySelectorAll('.pointer-arrow')];
        const box = document.querySelector('.viz-scroll').getBoundingClientRect();
        const wrong = paths.filter(path => {
          const end = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM());
          const card = document.getElementById('heap-' + path.dataset.heap).getBoundingClientRect();
          return Math.abs(end.x - card.left) > 2 || Math.abs(end.y - (card.top + card.height / 2)) > 2;
        });
        return [paths.length, wrong.length, box.top];
      })()`);
      return same('arrows, and those that miss their card', [arrows, off], [26, 0]);
    },
  },
  {
    name: 'Ctrl+S gives the link the Share button gives', lang: 'js',
    async problem(app) {
      await app.run('function f() { return 1; }\nf();');
      const url = () => app.page.evaluate(`document.getElementById('share-url-input')?.value ?? ''`);
      await app.click('button', 'Hide functions');
      await app.key('s', true);
      await sleep(300);
      const link = await url();
      if (!link) throw new Error('Ctrl+S opened no share dialog');
      if (!link.endsWith('hf=1')) return `with functions hidden the link ends in ${link.slice(-12)}`;
      await app.click('.modal .btn-close');
      await sleep(500);
      await app.click('button', 'Share');
      await sleep(300);
      return same("Ctrl+S's link", link, await url());
    },
  },
  {
    name: 'an embed leaves Ctrl+S to the browser, and links to what it shows', lang: 'js', path: `${embedOf('function f() { return 1; }\nf();')}?hf=1`,
    async problem(app, server) {
      if (!(await app.page.waitFor(`/Step 1 of/.test(${CONTROL_BAR})`, 10_000))) throw new Error('the embed never ran');
      await app.key('s', true);
      await sleep(300);
      if (await app.page.evaluate(`!!document.querySelector('.modal')`)) return 'Ctrl+S opened a dialog';
      const link = () => app.page.evaluate(`document.querySelector('.control-bar a').href`);
      const linkOf = (code: string) => `${server}#/share/js/${encodeShareCode(code)}?hf=1`;
      const before = same('the link', await link(), linkOf('function f() { return 1; }\nf();'));
      await app.setCode('let edited = 1;');
      return before ?? same('the link after an edit', await link(), linkOf('let edited = 1;'));
    },
  },
  {
    name: 'a long string is drawn as its start and end until it is clicked, and squeezes nothing', lang: 'js',
    async problem(app) {
      await app.run(`let dna = 'ACGT'.repeat(750);\nlet m = new Map([['k', 'v'.repeat(400)]]);\nlet words = ['apple', 'w'.repeat(400), 1234567];\nlet last = 1;`);
      await app.lastStep();
      // The lines a value takes, found by its text: how many heights its text's boxes have.
      const lines = (text: string) => app.page.evaluate(`(() => {
        const value = [...document.querySelectorAll('.value-text')].find(e => e.textContent === ${JSON.stringify(text)});
        const range = document.createRange();
        range.selectNodeContents(value);
        return new Set([...range.getClientRects()].map(box => Math.round(box.top))).size;
      })()`);
      const squeezed = same('lines of "k", "apple" and 1234567', [await lines('"k"'), await lines('"apple"'), await lines('1234567')], [1, 1, 1]);
      if (squeezed) return squeezed;
      const dna = (): Promise<string> => app.page.evaluate(`document.querySelector('.frame-card .value-text').textContent`);
      const cut = await dna();
      if (!cut.includes('(3,000 characters)') || cut.length > 300) return `dna is drawn as ${cut.length} characters`;
      await app.click('.frame-card button.value-cut');
      const full = await dna();
      if (!full.includes('ACGT'.repeat(750))) return `after a click dna is drawn as ${full.length} characters`;
      await app.click('.frame-card button.value-cut', 'show less');
      return same('dna after "show less"', await dna(), cut);
    },
  },
  {
    name: 'picking the example that is open again restores it', lang: 'js', path: '#/examples/closures',
    async problem(app) {
      await sleep(400);
      const original = await app.code();
      await app.run('// a broken edit\nlet x = 1;');
      await app.page.evaluate(`document.querySelector('#nav-examples').click()`);
      await sleep(150);
      const picked = await app.page.evaluate(`(async () => {
        for (const category of document.querySelectorAll('.dropdown-submenu-toggle')) {
          category.click();
          await new Promise(r => setTimeout(r, 100));
          const item = [...document.querySelectorAll('.dropdown-submenu-menu .dropdown-item')].find(e => /closure/i.test(e.textContent));
          if (item) { item.click(); return true; }
        }
        return false;
      })()`);
      if (!picked) throw new Error("the menu has no Closures example");
      await sleep(400);
      return (await app.code()) === original ? same('steps', await app.steps(), null) : `the editor still has ${JSON.stringify(await app.code())}`;
    },
  },
  {
    name: 'editing the input after a run ends its steps', lang: 'java',
    async problem(app) {
      await app.setCode('import java.util.Scanner;\npublic class Main {\n  public static void main(String[] args) {\n    Scanner in = new Scanner(System.in);\n    System.out.println(in.nextInt());\n  }\n}');
      await app.click('.stdin-panel button');
      await app.click('.stdin-panel textarea');
      await app.type('5');
      await app.run();
      await app.lastStep();
      if (!(await app.console()).includes('5')) throw new Error("the program didn't read the input");
      await app.click('.stdin-panel textarea');
      await app.type('7');
      return same('steps', await app.steps(), null);
    },
  },
  {
    name: "a JavaScript program's prompt reads the input panel (#163)", lang: 'js',
    async problem(app) {
      await app.setCode("const name = prompt('Your name?');\nalert('Hello ' + name);");
      await app.click('.stdin-panel button');
      await app.click('.stdin-panel textarea');
      await app.type('Ann');
      await app.run();
      await app.lastStep();
      return same('console', await app.console(), ['Your name? Ann', 'Hello Ann']);
    },
  },
  {
    name: 'a frame card stays where it was dragged when a function is called', lang: 'js',
    async problem(app) {
      await app.run('let a = 1;\nfunction g(q) {\n  let z = q;\n  return z;\n}\nlet r = g(5);\nlet t = 3;');
      // The Global card, wherever it is in the list: a call's card comes above it.
      const xs = (): Promise<[number, number]> => app.page.evaluate(`(() => {
        const cards = [...document.querySelectorAll('.frame-card')];
        const x = card => Math.round(card.getBoundingClientRect().x);
        return [x(cards.find(card => card.textContent.startsWith('Global'))), x(cards[0])];
      })()`);
      const [start] = await xs();
      await app.drag('.frame-card .card-header', 70, 40);
      const [dragged] = await xs();
      if (dragged - start < 50) throw new Error("the drag didn't move the card");
      const after: [number, number][] = [];
      for (let i = 0; i < 6; i++) {
        await app.key('ArrowRight');
        after.push(await xs());
      }
      if (!after.some(([, top]) => top === start)) return "the called function's card isn't at its own place";
      return after.every(([global]) => Math.abs(global - dragged) < 5) ? undefined : `dragged to x = ${dragged}, then ${after.map(([global]) => global).join(', ')}`;
    },
  },
];

const checks = CHECKS.filter(c => c.name.includes(process.argv[2] ?? ''));
const servers = new Map<Lang, ViteDevServer>();
let failed = false;
try {
  for (const lang of new Set(checks.map(c => c.lang))) {
    const server = await createServer({ mode: lang, logLevel: 'warn', server: { port: lang === 'js' ? 5201 : 5202 } });
    servers.set(lang, server);
    await server.listen();
    // The first page, and the first run in it (the Java worker's own imports), make Vite prepare
    // dependencies and reload what is open, which loses that run: not during a check.
    const browser = await launchChrome();
    try {
      const app = await App.open(browser, server.resolvedUrls!.local[0]);
      await app.run('class Warm { public static void main(String[] args) { int up = 1; } }', 5_000).catch(() => undefined);
    } finally {
      await browser.close();
    }
  }
  const waiting = [...checks];
  // Each check has a browser of its own: a page in the background isn't drawn.
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let c = waiting.shift(); c; c = waiting.shift()) {
      const server = servers.get(c.lang)!.resolvedUrls!.local[0];
      const browser = await launchChrome();
      let problem: string | undefined;
      let broke = false;
      try {
        const app = await App.open(browser, `${server}${c.path ?? ''}`);
        problem = await c.problem(app, server, browser);
        if (!problem && app.page.exceptions.length) problem = `the page threw ${app.page.exceptions[0]}`;
      } catch (err) {
        broke = true;
        problem = `the check couldn't finish: ${(err as Error).message}`;
      } finally {
        await browser.close();
      }
      const known = c.issue !== undefined && !broke;
      const verdict = !problem ? (c.issue ? `PASSES, delete its issue #${c.issue}` : 'pass') : known ? `known failure #${c.issue}` : 'FAIL';
      if (problem ? !known : c.issue !== undefined) failed = true;
      console.log(`${verdict}: ${c.name}${problem ? `\n    ${problem}` : ''}`);
    }
  }));
} finally {
  await Promise.all([...servers.values()].map(s => s.close()));
}
process.exit(failed ? 1 : 0);
