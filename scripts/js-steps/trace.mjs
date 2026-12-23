/**
 * What V8's debugger sees of a program (scripts/js-steps.ts): it pauses at
 * every place it can and writes one line of JSON for each, with
 *
 *   f  the program's frames, outermost first: name, line, whether it is the
 *      top level, its variables, those from around it, `this`, and whether
 *      it is returning
 *   h  every object those reach
 *
 *   node trace.mjs program.js trace.jsonl [most pauses]
 *
 * A paused thread can't question itself, so the program runs in the main
 * thread and a worker holds the inspector's session. A value is
 * ['number', '5'], ['string', text], ['undefined'], ['null'] or ['ref', id].
 */
import inspector from 'node:inspector';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const MOST_OBJECTS = 300;

/**
 * Runs in the paused program, called by the debugger with a scope's object:
 * its variables and what they reach, as JSON. Getters aren't run.
 */
function makeDump(isHostGlobal, globalObject) {
  const ids = new WeakMap();
  let next = 1;
  return function dump(scope, isGlobal) {
    const heap = {};
    const todo = [];
    const value = v => {
      if (v === undefined) return ['undefined'];
      if (v === null) return ['null'];
      if (typeof v === 'number') return ['number', Object.is(v, -0) ? '-0' : String(v)];
      if (typeof v === 'bigint') return ['bigint', `${v}n`];
      if (typeof v !== 'object' && typeof v !== 'function') return [typeof v, String(v)];
      if (!ids.has(v)) ids.set(v, next++);
      const id = ids.get(v);
      if (!(id in heap)) { heap[id] = { k: 'more' }; todo.push([id, v]); }
      return ['ref', id];
    };
    const own = (o, key) => { try { return Object.getOwnPropertyDescriptor(o, key); } catch { return undefined; } }; // a variable before its declaration
    const from = isGlobal ? globalObject : scope;
    const vars = {};
    for (const key of Object.getOwnPropertyNames(from)) {
      if (isGlobal && isHostGlobal(key)) continue;
      const d = own(from, key);
      if (d && 'value' in d) vars[key] = value(d.value);
    }
    for (let n = 0; todo.length && n < MOST_OBJECTS; n++) {
      const [id, o] = todo.shift();
      if (o === globalObject) { heap[id] = { k: 'global' }; continue; }
      if (typeof o === 'function') { heap[id] = { k: 'function' }; continue; }
      const keys = Reflect.ownKeys(o);
      if (keys.length > 120) continue;
      const p = [];
      for (const key of keys) {
        const d = own(o, key);
        if (d?.enumerable) p.push([typeof key === 'symbol' ? `[${String(key)}]` : key, 'value' in d ? value(d.value) : ['accessor']]);
      }
      const tag = Object.prototype.toString.call(o).slice(8, -1);
      if (tag === 'Map') heap[id] = { k: 'map', n: o.size, e: [...Map.prototype.entries.call(o)].slice(0, 50).map(([k, v]) => [value(k), value(v)]), p };
      else if (tag === 'Set') heap[id] = { k: 'set', n: o.size, e: [...Set.prototype.values.call(o)].slice(0, 50).map(value), p };
      else heap[id] = { k: Array.isArray(o) ? 'array' : 'object', tag, p };
    }
    return JSON.stringify({ vars, heap });
  };
}

if (isMainThread) {
  const [program, out, most = '700'] = process.argv.slice(2);
  const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { out, most: Number(most) } });
  const said = word => new Promise(resolve => {
    const hear = m => { if (m === word) { worker.off('message', hear); resolve(); } };
    worker.on('message', hear);
  });
  setInterval(() => {}, 100); // while the worker is made ready
  await said('ready');
  // A worker's globals, as the program has them in the browser: a console that prints nowhere, and timers in
  // the order they are due, as JSTutor runs them, without the wait
  const { setImmediate: soon } = globalThis;
  const { exit, kill, pid } = process;
  const timers = [];
  let now = 0, made = 0;
  const timer = every => (f, ms, ...args) => {
    const t = { id: ++made, due: now + Math.max(1, Number(ms) || 0), every: every && Math.max(1, Number(ms) || 0), run: () => f(...args) };
    timers.push(t);
    return t.id;
  };
  const clear = id => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); };
  globalThis.console = Object.fromEntries(['log', 'info', 'debug', 'warn', 'error', 'table', 'dir', 'group', 'groupEnd', 'groupCollapsed', 'time', 'timeEnd', 'timeLog', 'count', 'countReset', 'assert', 'trace'].map(m => [m, () => {}]));
  Object.assign(globalThis, { setTimeout: timer(false), setInterval: timer(true), clearTimeout: clear, clearInterval: clear });
  let over = false; // an uncaught exception or rejection ends the program
  process.on('uncaughtException', () => { over = true; });
  process.on('unhandledRejection', () => { over = true; });
  const host = new Set([...Object.getOwnPropertyNames(globalThis), '__dump', '__global']);
  globalThis.__global = globalThis;
  globalThis.__dump = makeDump(key => host.has(key), globalThis);
  let script;
  try { script = new vm.Script(readFileSync(program, 'utf8'), { filename: 'main.js' }); } catch { writeFileSync(out, ''); kill.call(process, pid); }
  try { script.runInThisContext(); } catch { over = true; }
  const turn = () => new Promise(resolve => soon(() => soon(() => soon(resolve)))); // the promises' callbacks first
  for (await turn(); !over && timers.length; await turn()) {
    const t = timers.reduce((a, b) => (b.due < a.due || (b.due === a.due && b.id < a.id) ? b : a));
    now = t.due;
    if (t.every) t.due += t.every; else clear(t.id);
    try { t.run(); } catch { over = true; }
  }
  worker.postMessage('done');
  await said('bye'); // the process can't end while the session is open
  exit.call(process, 0);
} else {
  const { out, most } = workerData;
  const session = new inspector.Session();
  session.connectToMainThread();
  const post = (method, params) => new Promise((resolve, reject) => session.post(method, params, (error, result) => error ? reject(new Error(`${method}: ${error.message}`)) : resolve(result)));
  const lines = [];
  const flush = () => writeFileSync(out, lines.join('\n'));
  let script, dump, globalObject;

  /** A breakpoint at every place V8 can pause, once it has the script and before it runs. */
  async function prepare() {
    dump = (await post('Runtime.evaluate', { expression: '__dump' })).result.objectId;
    globalObject = (await post('Runtime.evaluate', { expression: '__global' })).result.objectId;
    const { locations } = await post('Debugger.getPossibleBreakpoints', { start: { scriptId: script.scriptId, lineNumber: 0 }, end: { scriptId: script.scriptId, lineNumber: script.endLine + 1 } });
    for (const { lineNumber, columnNumber } of locations) await post('Debugger.setBreakpoint', { location: { scriptId: script.scriptId, lineNumber, columnNumber } }).catch(() => {});
  }

  async function dumpScope(objectId, isGlobal) {
    const { result } = await post('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function (dump, isGlobal) { return dump(this, isGlobal); }', arguments: [{ objectId: dump }, { value: isGlobal }], returnByValue: true });
    return JSON.parse(result.value);
  }

  async function describe(frame) {
    const isTop = !frame.scopeChain.some(s => s.type === 'local');
    const own = {}, around = {}, heap = {};
    let outside = false;
    for (const scope of frame.scopeChain) {
      const isGlobal = scope.type === 'global';
      if (isGlobal && !isTop) continue;
      const got = await dumpScope(isGlobal ? globalObject : scope.object.objectId, isGlobal);
      const into = outside ? around : own;
      for (const [name, v] of Object.entries(got.vars)) if (!(name in own) && !(name in into)) into[name] = v;
      Object.assign(heap, got.heap);
      if (scope.type === 'local') outside = true; // the function's blocks come before it, what is around it after
    }
    let self;
    if (!isTop && frame.this?.objectId) {
      const { result } = await post('Runtime.callFunctionOn', { objectId: dump, functionDeclaration: 'function (self) { return this({ self }); }', arguments: [{ objectId: frame.this.objectId }], returnByValue: true });
      const got = JSON.parse(result.value);
      self = got.vars.self;
      Object.assign(heap, got.heap);
    }
    return { heap, frame: { top: isTop, name: frame.functionName, line: frame.location.lineNumber + 1, own, around, this: self, returning: !!frame.returnValue } };
  }

  session.on('Debugger.scriptParsed', ({ params }) => { if (params.url === 'main.js') script ??= params; });
  session.on('Debugger.paused', async ({ params }) => {
    try {
      if (params.reason === 'instrumentation') { if (script && !dump) await prepare(); return; }
      const frames = params.callFrames.filter(f => f.location.scriptId === script.scriptId).reverse();
      if (!frames.length) return;
      if (lines.length >= most) { lines.push('{"cut":true}'); flush(); process.kill(process.pid); return; }
      const f = [], h = {};
      for (const one of frames) { const got = await describe(one); f.push(got.frame); Object.assign(h, got.heap); }
      lines.push(JSON.stringify({ f, h }));
      if (lines.length % 50 === 0) flush();
    } catch {
      // a pause that can't be read is left out
    } finally {
      session.post('Debugger.resume');
    }
  });
  setInterval(flush, 200);
  parentPort.on('message', () => { flush(); session.disconnect(); parentPort.postMessage('bye'); });
  await post('Runtime.enable');
  await post('Debugger.enable');
  await post('Debugger.setInstrumentationBreakpoint', { instrumentation: 'beforeScriptExecution' });
  parentPort.postMessage('ready');
}
