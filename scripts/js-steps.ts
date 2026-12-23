/**
 * Compare JSTutor's steps with V8's debugger (#143): the stack, the variables
 * of every frame, those its closures read, `this`, and every object they
 * reach, at each step. V8's side is js-steps/trace.mjs, which pauses at every
 * place the debugger can. (The Node suite compares only the Global frame, at
 * the end.)
 *
 *   npx tsx scripts/js-steps.ts functions/ core/   # corpus cases whose id contains any filter (all of them without one)
 *   npx tsx scripts/js-steps.ts my.js              # a program of your own
 *   npx tsx scripts/js-steps.ts --show=20          # up to 20 differences a program (default 3)
 *   npx tsx scripts/js-steps.ts --pauses=2000      # follow each program further than the first 700 pauses
 *
 * All the corpus takes about a minute. Exits 1 for a difference that no issue
 * in KNOWN explains.
 *
 * The steps are lined up with the pauses at the same line with the same stack,
 * in order, so that as little as possible differs; its objects then correspond one to one, whatever their ids. What
 * isn't a difference:
 *  - V8 has names JSTutor doesn't show: functions and classes by the name they
 *    have inside themselves, `arguments`, variables without a value yet, and a
 *    block's variables from the loop's iteration before; as a function
 *    returns, it has left its let and const variables out;
 *  - a step at a test comes after the test has run (its badge says how it went);
 *  - V8 doesn't pause at `var x;`, a class declaration or `while (true)`;
 *  - dates, timers and clocks, iterators and promises are drawn by what they are.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadCases } from '../src/engines/js/__tests__/node/corpus';
import { runJsTutor } from '../src/engines/js/__tests__/node/harness';
import type { ExecutionSnapshot, HeapObject, RuntimeValue, Variable } from '../src/types/snapshot';
import { primitiveText } from '../src/utils/valueDisplay';

/** A value as trace.mjs writes it: `['number', '5']`, `['string', 'text']`, `['undefined']`, `['ref', id]`. */
type V8Value = [kind: string, value?: string | number];
interface V8Frame { top: boolean; name: string; line: number; own: Record<string, V8Value>; around: Record<string, V8Value>; this?: V8Value; returning: boolean }
interface V8Object { k: 'array' | 'object' | 'map' | 'set' | 'function' | 'global' | 'more'; tag?: string; n?: number; e?: unknown[]; p?: [name: string, value: V8Value][] }
export interface V8Pause { cut?: boolean; f: V8Frame[]; h: Record<string, V8Object> }

/** What the tracker knows. Delete a line when its issue is fixed. */
const KNOWN: { issue: number; difference: RegExp; program?: RegExp }[] = [
];

const RETURN = 'return ↵';
const v8Text = ([kind, value]: V8Value) => (kind === 'string' ? primitiveText({ type: 'string', value: value as string }) : String(value ?? kind));

interface Frame { name: string; vars: Variable[]; closure: Variable[]; self?: RuntimeValue; blocks: number }
/** A step's frames, each block's variables with its function's (the innermost of a name wins). */
function functionFrames(step: ExecutionSnapshot): Frame[] {
  const frames: Frame[] = [];
  for (const f of step.callStack) {
    if (!f.isBlockScope || !frames.length) { frames.push({ name: f.name, vars: [...f.variables], closure: f.closureVars ?? [], self: f.thisArg, blocks: 0 }); continue; }
    const last = frames[frames.length - 1];
    last.blocks++;
    last.vars = [...last.vars.filter(v => !f.variables.some(b => b.name === v.name)), ...f.variables];
  }
  return frames;
}

/** V8 names a method `greet` or `Dog.greet`, an accessor `get area`; it leaves a callback without a name. */
function sameFunction(shown: string, v8: string): boolean {
  const bare = (name: string) => name.replace(/^(get|set) /, '').replace(/^.*\./, '');
  return !v8 || shown === v8 || bare(shown) === bare(v8) || /anonymous|callback/.test(shown);
}

interface Pairs { card: Map<number, string>; object: Map<string, number> }

/** What differs between a step and a pause with the same stack. The Global frame is there at every step; a callback's stack in V8 has none. */
function compare(step: ExecutionSnapshot, frames: Frame[], pause: V8Pause, leaving: boolean, source: string, code: string): string[] {
  const problems: string[] = [];
  const cards = new Map(step.heap.map(h => [h.id, h]));
  const pairs: Pairs = { card: new Map(), object: new Map() };
  const todo: { object: number; card: string; path: string; where: string }[] = [];
  const skipped = frames.length - pause.f.length;

  const value = (v8: V8Value, shown: RuntimeValue, path: string, where: string) => {
    if (v8[0] === 'accessor' || (v8[0] === 'number' && isTimed(path.split('.').pop()!))) return;
    if (v8[0] !== 'ref') {
      if (shown.type === 'ref') problems.push(`value ${path}: ${cards.get(shown.heapId)?.label} where V8 has ${v8Text(v8)}${where}`);
      else if (primitiveText(shown) !== v8Text(v8)) problems.push(`value ${path}: ${primitiveText(shown).slice(0, 60)} where V8 has ${v8Text(v8).slice(0, 60)}${where}`);
      return;
    }
    const object = v8[1] as number;
    if (shown.type !== 'ref') { problems.push(`value ${path}: ${primitiveText(shown)} where V8 has an object${where}`); return; }
    const card = pairs.card.get(object), known = pairs.object.get(shown.heapId);
    if (card === undefined && known === undefined) {
      pairs.card.set(object, shown.heapId);
      pairs.object.set(shown.heapId, object);
      todo.push({ object, card: shown.heapId, path, where });
    } else if (card !== shown.heapId || known !== object) problems.push(`identity ${path}${where}`);
  };

  // Numbers from the clock or the event loop, which JSTutor runs on time of its own
  const isTimed = (name: string) => new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\s*[=:]\\s*(set(Timeout|Interval)\\(|(Date|performance)\\.now)`).test(source);
  const isFunction = (v: V8Value) => v[0] === 'ref' && pause.h[v[1] as number]?.k === 'function';
  // A block's variable: V8 has its value from the iteration before, or the one it hides, until it is declared again
  const inBlock = (name: string, global: boolean) => new RegExp(`^\\s{${global ? 2 : 4},}.*\\b(let|const|class|function|catch)\\b[^=]*\\b${name.replace(/\$/g, '\\$')}\\b`, 'm').test(source)
    || new RegExp(`\\bfor (await )?\\((const|let|var)\\b[^=]*\\b${name.replace(/\$/g, '\\$')}\\b`).test(source);

  frames.forEach((frame, i) => {
    if (i < skipped) return;
    const v8 = pause.f[i - skipped];
    const top = i === frames.length - 1;
    const where = i === 0 ? '' : top ? (leaving ? ' (at the return)' : '') : ' (waiting)';
    const all: Record<string, V8Value> = { ...v8.around, ...v8.own };
    /** The state a name's difference is due to. */
    const why = (name: string) => (source.match(new RegExp(`\\b(let|const)\\s[^=;]*\\b${name.replace(/\$/g, '\\$')}\\b`, 'g')) ?? []).length > 1 ? ' (declared twice)' : where || (frame.blocks > 1 ? ' (in nested loops)' : '');
    for (const v of frame.vars) {
      if (v.name === RETURN) continue;
      if (all[v.name] && isFunction(all[v.name]) && v.value.type === 'undefined') continue; // a function declared in a block, before the block ends
      if (new RegExp(`^(let|const)\\b[^=;]*\\b${v.name.replace(/\$/g, '\\$')}\\b`).test(code)) continue; // the one it is about to hide
      if (all[v.name]) value(all[v.name], v.value, `${frame.name}.${v.name}`, why(v.name));
      else if (!(top && leaving)) problems.push(`extra-variable ${frame.name}.${v.name}${why(v.name)}`);
    }
    for (const v of frame.closure) if (all[v.name]) value(all[v.name], v.value, `${frame.name}.closure.${v.name}`, where);
    const shown = new Set([...frame.vars, ...frame.closure].map(v => v.name));
    for (const [name, v] of Object.entries(v8.own)) {
      if (shown.has(name) || name === 'arguments' || name === frame.name || v[0] === 'undefined' || isFunction(v) || inBlock(name, i === 0)) continue;
      const escaped = name.replace(/\$/g, '\\$');
      const declared = new RegExp(`\\b(var|let|const)\\b[^=;]*\\b${escaped}\\b|\\b(class|function)\\s+${escaped}\\b`).test(source);
      problems.push(`missing-variable ${frame.name}.${name}${i === 0 && !declared ? ' (never declared)' : where}`);
    }
    if (frame.self && v8.this && i > 0) value(v8.this, frame.self, `${frame.name}.this`, where);
  });

  while (todo.length) {
    const { object, card, path, where } = todo.shift()!;
    const v8 = pause.h[object], shown = cards.get(card);
    if (!shown) problems.push(`dangling ${path}`);
    else if (v8 && v8.k !== 'function' && v8.k !== 'global' && v8.k !== 'more') contents(v8, shown, path, where);
  }
  return problems;

  function contents(v8: V8Object, shown: HeapObject, path: string, where: string): void {
    const props = shown.properties.filter(p => !/^\(.*more\)$|^…/.test(p.key));
    const cut = props.length !== shown.properties.length;
    if (v8.k === 'map' || v8.k === 'set') {
      const entries = v8.k === 'map' ? props.filter(p => p.keyValue) : props;
      if (entries.length !== v8.e!.length) { problems.push(`size ${path}: ${entries.length} where V8 has ${v8.n}${where}`); return; }
      entries.forEach((p, i) => {
        if (v8.k === 'set') { value(v8.e![i] as V8Value, p.value, `${path}{${i}}`, where); return; }
        const [k, v] = v8.e![i] as [V8Value, V8Value];
        value(k, p.keyValue!, `${path} key ${i}`, where);
        value(v, p.value, `${path}{${i}}`, where);
      });
      return;
    }
    // Drawn by what they are, not by properties
    if (shown.objectType === 'error' || /^(Date|RegExp|Promise|Error|WeakMap|WeakSet|ArrayBuffer|.*Iterator|.*Generator)$/.test(v8.tag!) || (v8.k !== 'array' && /Array$/.test(v8.tag!))) return;
    const named = new Map(props.map(p => [v8.k === 'array' ? p.key.replace(/^\./, '') : p.key, p.value])); // (#160: an array's own named properties are .name)
    for (const [name, v] of v8.p!) {
      if (props.filter(p => p.key === name).length > 1) continue; // two symbols of one description
      const field = named.get(name);
      if (field) value(v, field, `${path}.${name}`, where);
      else if (!cut) problems.push(`missing-property ${path}.${name}${v8.k === 'array' ? ' of an array' : where}`);
    }
    const known = new Set(v8.p!.map(([name]) => name));
    for (const [name, v] of named) {
      // A hole, a private field and an accessor on the prototype are JSTutor's to show
      if (!known.has(name) && v.type !== 'empty' && !name.startsWith('#') && !(v.type !== 'ref' && /getter|setter/.test(primitiveText(v)))) problems.push(`extra-property ${path}.${name}${where}`);
    }
  }
}

/** A step V8 doesn't pause for, or that shows something else on purpose. */
function isUncompared(snapshots: readonly ExecutionSnapshot[], n: number, code: string): boolean {
  const step = snapshots[n];
  return !!step.condition // it comes after its test has run
    || n === snapshots.length - 1 // the state at the end
    || !!snapshots[n + 1].label // and before the first callback
    || (/=>/.test(code) && step.callStack.some(f => f.variables.some(v => v.name === RETURN))) // an arrow function's value: V8 pauses on its line, before
    || /^(var [\w$, ]+;|class\b|while \(true\)|for \(;;\)|if \((true|false)\))/.test(code);
}

/** Every difference between a run's steps and V8's pauses, `kind: step n line n …`. */
export function compareRun(source: string, snapshots: readonly ExecutionSnapshot[], pauses: readonly V8Pause[]): string[] {
  const lines = source.split('\n');
  const cut = pauses.some(p => p.cut);
  // A class without a constructor has one of V8's own, at the class's line; so has one with fields to set
  const isImplied = (f: V8Frame, k: number, all: V8Frame[]) => f.name === '<instance_members_initializer>'
    || (k < all.length - 1 && !f.top && new RegExp(`\\bclass ${f.name}\\b`).test(lines[f.line - 1] ?? ''));
  const trace = pauses.filter(p => !p.cut).map(p => ({ ...p, f: p.f.filter((f, k) => !isImplied(f, k, p.f)) })).filter(p => p.f.length);

  const steps = snapshots.map((step, n) => {
    const frames = functionFrames(step);
    const code = (lines[step.line - 1] ?? '').replace(/\/\/.*/, '').trim();
    const returning = frames[frames.length - 1].vars.some(v => v.name === RETURN);
    return { n, step, frames, code, returning, leaving: returning || (n + 1 < snapshots.length && functionFrames(snapshots[n + 1]).length < frames.length) };
  }).filter(s => !isUncompared(snapshots, s.n, s.code));

  const found = new Map<number, string[]>(); // by step and pause
  const at = (i: number, j: number) => i * trace.length + j;
  /** What step i would cost at pause j: undefined if it can't be there. */
  const cost = (i: number, j: number): number | undefined => {
    const { frames, step, returning, leaving, code } = steps[i];
    const { f } = trace[j];
    const top = f[f.length - 1], skipped = frames.length - f.length;
    if (top.line !== step.line || skipped !== (f[0].top ? 0 : 1)) return undefined;
    if (!f.every((x, k) => k + skipped === 0 || sameFunction(frames[k + skipped].name, x.name))) return undefined;
    if (returning && !top.returning) return undefined;
    const problems = compare(step, frames, trace[j], leaving, source, code);
    found.set(at(i, j), problems);
    return problems.reduce((sum, p) => sum + (/ \(.*\)$| of an array$/.test(p) ? 1 : 6), 0); // a difference with a known reason says less about the pause
  };

  const problems: string[] = [];
  const placed = align(steps.length, trace.length, cost);
  placed.forEach((j, i) => {
    const { step, frames, code, returning } = steps[i];
    const where = `step ${step.step} line ${step.line}`;
    if (j !== undefined) {
      for (const p of found.get(at(i, j))!) problems.push(`${p.split(' ')[0]}: ${where} ${p.slice(p.indexOf(' ') + 1)} | ${code.slice(0, 80)}`);
      return;
    }
    if (returning) return; // V8 doesn't say what a return gives when it has a finally block or an iterator to run first
    if (!/[;{}]$/.test(code)) return; // it pauses where a statement's last line is
    const block = /\bfinally\b/.test(source) ? ' (in a finally block)' : '';
    problems.push(`no-pause: ${where} [${frames.map(f => f.name).join(' > ')}]${block} | ${code.slice(0, 80)}`);
  });
  if (!cut) return problems;
  // Past the trace's end no step has its pause
  const end = placed.findIndex(j => j !== undefined && j >= trace.length - 40);
  const last = steps[end < 0 ? placed.findLastIndex(j => j !== undefined) : end]?.step.step ?? 0;
  return problems.filter(p => Number(/step (\d+)/.exec(p)?.[1]) < last);
}

/** What leaving a step without a pause costs, in the units of `cost`. */
const UNMATCHED = 40;
/** How far from where the steps before it are a step's pause is looked for. */
const BAND = 80;

/** The cheapest way to give each step a pause, or none, in order. */
function align(steps: number, pauses: number, cost: (step: number, pause: number) => number | undefined): (number | undefined)[] {
  // best[j]: the cheapest way to have placed the steps so far with none after pause j
  let best = new Float64Array(pauses + 1);
  for (let j = 1; j <= pauses; j++) best[j] = best[j - 1] + 0.1;
  const from: Uint8Array[] = []; // 0: a pause without a step, 1: the step without a pause, 2: the step at the pause
  let around = 0;
  for (let i = 0; i < steps; i++) {
    const next = new Float64Array(pauses + 1), how = new Uint8Array(pauses + 1);
    for (let j = 0; j <= pauses; j++) {
      next[j] = best[j] + UNMATCHED;
      how[j] = 1;
      const c = j > 0 && Math.abs(j - around) <= BAND ? cost(i, j - 1) : undefined;
      if (c !== undefined && best[j] + c <= next[j]) { next[j] = best[j] + c; how[j] = 2; }
      if (j > 0 && next[j - 1] + 0.1 < next[j]) { next[j] = next[j - 1] + 0.1; how[j] = 0; }
    }
    best = next;
    from.push(how);
    around = best.indexOf(Math.min(...best));
  }
  const placed: (number | undefined)[] = new Array(steps).fill(undefined);
  let j = around;
  for (let i = steps - 1; i >= 0; ) {
    if (from[i][j] === 0) j--;
    else { if (from[i][j] === 2) placed[i] = j - 1; i--; }
  }
  return placed;
}

/** How many programs run under the debugger at a time. */
const AT_ONCE = 10;

/** Run each program under the debugger, a few at a time, and give what each paused at to `compare` as it comes. */
async function trace(sources: readonly string[], most: number, compare: (i: number, pauses: V8Pause[]) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'js-steps-'));
  const tracer = fileURLToPath(new URL('./js-steps/trace.mjs', import.meta.url));
  const queue = [...sources.keys()];
  try {
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
        const [program, out] = [join(root, `${i}.js`), join(root, `${i}.jsonl`)];
        writeFileSync(program, sources[i]);
        const killed = await new Promise<boolean>(resolve => {
          let late = false;
          const child = spawn(process.execPath, [tracer, program, out, String(most)], { stdio: 'ignore' });
          const timer = setTimeout(() => { late = true; child.kill(); }, 60_000);
          child.on('exit', () => { clearTimeout(timer); resolve(late); });
        });
        const pauses = !existsSync(out) ? [] : readFileSync(out, 'utf8').split('\n').flatMap(line => {
          if (!line) return [];
          try { return [JSON.parse(line) as V8Pause]; } catch { return []; } // killed as it wrote
        });
        await compare(i, killed ? [...pauses, { cut: true, f: [], h: {} }] : pauses);
      }
    }));
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Categories with nothing to compare, or whose programs change what the debugger's own code calls. */
const LEFT_OUT = /^((syntax-errors|limits|builtins|output)\/|scope\/builtin-names)/;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const option = (name: string, otherwise: number) => Number(args.find(a => a.startsWith(`--${name}=`))?.split('=')[1] ?? otherwise);
  const show = option('show', 3);
  const names = args.filter(a => !a.startsWith('--'));
  const files = names.filter(n => n.endsWith('.js'));
  const programs = files.length
    ? files.map(f => ({ id: f, source: readFileSync(f, 'utf8').replace(/\r\n/g, '\n') }))
    : loadCases().filter(c => !LEFT_OUT.test(c.id) && (!names.length || names.some(n => c.id.includes(n)))).map(c => ({ id: c.id, source: c.source }));
  const known = new Map<number, number>();
  const reports: string[] = [];
  let agree = 0, differ = 0, steps = 0;
  await trace(programs.map(p => p.source), option('pauses', 700), async (i, pauses) => {
    const p = programs[i];
    if (!pauses.length) { reports[i] = `${p.id}: V8 never paused in it`; return; }
    const reply = await runJsTutor(p.source);
    if (reply.type !== 'result') { reports[i] = `${p.id}: ${reply.message}`; differ++; return; }
    steps += reply.snapshots.length;
    const found = compareRun(p.source, reply.snapshots, pauses).filter(d => {
      const k = KNOWN.find(x => x.difference.test(d) && (!x.program || x.program.test(p.id)));
      if (k) known.set(k.issue, (known.get(k.issue) ?? 0) + 1);
      return !k;
    });
    if (!found.length) { agree++; return; }
    differ++;
    const unlike = [...new Map(found.map(d => [d.replace(/step \d+ /, ''), d])).values()];
    reports[i] = [`${p.id} (${reply.snapshots.length} steps, ${pauses.length} pauses): ${found.length} differences`, ...unlike.slice(0, show).map(d => `   ${d}`)].join('\n');
  });
  for (const report of reports) if (report) console.log(report);
  console.log(`== ${agree} of ${programs.length} programs agree with V8 (${steps} steps)${[...known].sort((a, b) => a[0] - b[0]).map(([issue, n]) => ` · #${issue}: ${n}`).join('')} ==`);
  process.exit(differ ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
