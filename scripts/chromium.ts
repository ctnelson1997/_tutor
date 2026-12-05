/**
 * A headless Chromium driven over the Chrome DevTools Protocol, for the
 * scripts that check the app in a real browser (py-browser-memory.ts,
 * export-browser-check.ts). It uses CHROME_PATH, else Playwright's Chromium,
 * Chrome or Edge where they are usually installed (a managed Chrome may refuse
 * to run headless; `npx playwright install chromium` gives one that doesn't).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** A Chrome or Chromium to run headless. */
export function findChrome(): string {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const local = process.env.LOCALAPPDATA ?? '';
  const programs = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']].filter(Boolean) as string[];
  const candidates: string[] = [];
  // Playwright's own Chromium builds first: made to be driven.
  for (const cache of [join(local, 'ms-playwright'), join(homedir(), '.cache/ms-playwright'), join(homedir(), 'Library/Caches/ms-playwright')]) {
    if (!existsSync(cache)) continue;
    for (const dir of readdirSync(cache).filter(d => /^chromium-\d+$/.test(d)).sort().reverse()) {
      candidates.push(join(cache, dir, 'chrome-win64/chrome.exe'), join(cache, dir, 'chrome-win/chrome.exe'), join(cache, dir, 'chrome-linux/chrome'),
        join(cache, dir, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'));
    }
  }
  candidates.push(
    ...programs.map(p => join(p, 'Google/Chrome/Application/chrome.exe')),
    join(local, 'Google/Chrome/Application/chrome.exe'),
    ...programs.map(p => join(p, 'Microsoft/Edge/Application/msedge.exe')),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  );
  const found = candidates.find(p => existsSync(p));
  if (!found) throw new Error('no Chrome or Chromium found: set CHROME_PATH (npx playwright install chromium gives one)');
  return found;
}

/** A protocol message or reply, read as the protocol documents it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

/** A Chrome DevTools Protocol connection: commands, to a target's session or the browser, and events. */
export class Cdp {
  private nextId = 0;
  private readonly pending = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void }>();
  private readonly listeners: ((msg: Json) => void)[] = [];
  private readonly ws: WebSocket;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = ev => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id === undefined) return this.listeners.forEach(l => l(msg));
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) p?.reject(new Error(msg.error.message));
      else p?.resolve(msg.result);
    };
  }

  static connect(url: string): Promise<Cdp> {
    const ws = new WebSocket(url);
    return new Promise((resolve, reject) => {
      ws.onopen = () => resolve(new Cdp(ws));
      ws.onerror = () => reject(new Error(`can't connect to ${url}`));
    });
  }

  send(method: string, params: object = {}, sessionId?: string): Promise<Json> {
    const id = ++this.nextId;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  on(listener: (msg: Json) => void): void {
    this.listeners.push(listener);
  }

  close(): void {
    this.ws.close();
  }
}

/** A running headless Chromium, its protocol connection, and how to stop it. */
export interface Browser {
  cdp: Cdp;
  /** End Chromium and remove its profile directory. */
  close(): Promise<void>;
}

/** Start a headless Chromium with a fresh profile and connect to it. */
export async function launchChrome(extraArgs: string[] = []): Promise<Browser> {
  const path = findChrome();
  const profile = mkdtempSync(join(tmpdir(), 'tutor-chromium-'));
  const chrome: ChildProcess = spawn(path, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', ...extraArgs, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = new Promise<void>(resolve => chrome.once('exit', () => resolve()));
  const ws = await new Promise<string>((resolve, reject) => {
    let err = '';
    chrome.stderr!.on('data', (chunk: Buffer) => {
      err += chunk.toString();
      const m = /DevTools listening on (ws:\S+)/.exec(err);
      if (m) resolve(m[1]);
    });
    chrome.once('exit', code => reject(new Error(`${path} exited (${code}) before DevTools listened; set CHROME_PATH to another Chromium. ${err}`)));
  });
  const cdp = await Cdp.connect(ws);
  return {
    cdp,
    async close() {
      cdp.close();
      chrome.kill();
      // Chromium's child processes hold the profile for a moment after it exits (EPERM on Windows)
      await Promise.race([exited, sleep(5000)]);
      try {
        rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      } catch (err) {
        console.warn(`(couldn't remove the browser profile ${profile}: ${(err as Error).message})`);
      }
    },
  };
}

/** A page in the browser: navigate it, evaluate in it, and collect its exceptions and dialogs. */
export interface Page {
  session: string;
  /** Uncaught exceptions in the page since it was opened or last cleared. */
  exceptions: string[];
  /** alert/confirm/prompt dialogs the page opened (each accepted). */
  dialogs: string[];
  goto(url: string): Promise<void>;
  evaluate(expression: string): Promise<Json>;
  waitFor(expression: string, ms: number): Promise<boolean>;
}

export async function openPage(cdp: Cdp): Promise<Page> {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  let loaded = () => {};
  const page: Page = {
    session: sessionId,
    exceptions: [],
    dialogs: [],
    goto: url => new Promise<void>(resolve => {
      loaded = resolve;
      void cdp.send('Page.navigate', { url }, sessionId);
    }),
    async evaluate(expression) {
      const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    },
    async waitFor(expression, ms) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await page.evaluate(expression).catch(() => false)) return true;
        await sleep(200);
      }
      return false;
    },
  };
  cdp.on(msg => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Page.loadEventFired') loaded();
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      page.exceptions.push(String(d?.exception?.description ?? d?.text).split('\n')[0]);
    }
    if (msg.method === 'Page.javascriptDialogOpening') {
      page.dialogs.push(msg.params.message);
      void cdp.send('Page.handleJavaScriptDialog', { accept: true }, sessionId);
    }
  });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  return page;
}
