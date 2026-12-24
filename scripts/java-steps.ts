/**
 * Compare JavaTutor's steps with a real JVM's debugger (#143): the stack,
 * every variable, the static fields and every object they reach, at each
 * step. Real Java's side is java-steps/Trace.java, which stops at every line,
 * return and exception through the Java Debug Interface.
 *
 *   npx tsx scripts/java-steps.ts oop/ core/      # corpus cases whose id contains any filter (all of them without one)
 *   npx tsx scripts/java-steps.ts My.java         # a program of your own
 *   npx tsx scripts/java-steps.ts --show=20       # up to 20 differences a program (default 3)
 *   npx tsx scripts/java-steps.ts --events=500    # follow each program further than the first 300 events
 *
 * Needs JDK 21 (JAVA_BIN). All the corpus takes about two minutes. Exits 1
 * for a difference that isn't one of JavaTutor's own rules (below) and that
 * no issue in KNOWN explains.
 *
 * Each step is matched with an event of the same line and stack, in order;
 * its objects then correspond one to one, whatever their ids. JavaTutor's
 * rules, which aren't differences:
 *  - a step that enters a method, at its declaration, and one for a local
 *    declared without a value, have no event of their own line: they are
 *    compared with the next event of the same stack;
 *  - a class's static fields are shown while its superclass is initialized;
 *  - a constructor's parameters aren't shown while its field initializers run;
 *  - a for-each loop's test shows the element before;
 *  - the stream of a hash code, `@1b6d3586`, isn't Java's.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadCases } from '../src/engines/java/__tests__/jdk/corpus';
import { loadKnownFailures } from '../src/engines/java/__tests__/jdk/harness';
import { charLiteral, stringLiteral } from '../src/engines/java/literals';
import { runJava } from '../src/engines/java/run';
import type { ExecutionSnapshot, HeapObject, RuntimeValue, Variable } from '../src/types/snapshot';
import { primitiveText } from '../src/utils/valueDisplay';
import { checkJdk21 } from './java-batch';

/** A value as Trace.java writes it: `['i', '5']`, `['s', 'text']`, `['n']` for null, `['r', id]` for an object. */
type JvmValue = [kind: string, value?: string | number];
interface JvmFrame { c: string; m: string; l: number; via?: string; this?: JvmValue; v: [name: string, value: JvmValue][] }
type JvmField = [name: string, value: JvmValue, owner: string];
interface JvmObject { k: 'arr' | 'seq' | 'map' | 'entry' | 'obj' | 'thr' | 'sb' | 'opt' | 'lib'; c: string; n?: number; e?: unknown[]; f?: JvmField[]; msg?: JvmValue; t?: string; v?: JvmValue }
/** A line about to run (`b`), a return (`e`, with its value `r`) or an exception (`x`). */
export interface JvmEvent { t: 'b' | 'e' | 'x' | 'cut'; f: JvmFrame[]; r?: JvmValue; s: [owner: string, name: string, value: JvmValue][]; h: Record<string, JvmObject> }

/** What the tracker knows. Delete a line when its issue is fixed. */
const KNOWN: { issue: number; difference: RegExp }[] = [];

/** Programs whose trace can't be followed. */
const UNFOLLOWED: Record<string, string> = {
  'extra/generic-target-typing': 'javac makes a lambda of the method reference Shape::area there',
  'extra/enum-collections-and-list-iterators': "a for-each loop's variable is still there after the loop in the JVM",
};

const RETURN = 'return ↵';
/** How many events a step may be from the one before it. */
const WINDOW = 400;

const simpleName = (c: string) => c.replace(/\[\]/g, '').split(/[.$]/).pop()! + (c.match(/\[\]/g) ?? []).join('');
/** A class or a field of one as JavaTutor names it, `MyList.Node.made`, of the JVM's `Main$MyList$Node`: as much of the end of the name as is shown. */
const isNamed = (jvm: string, shown: string) => `.${jvm.replace(/\$/g, '.')}`.endsWith(`.${shown}`) || simpleName(jvm).replace(/^\d+/, '') === shown.replace(/^.*\$\d*/, '') || CARD_NAMES.some(([card, cls]) => shown === card && cls.test(jvm));
/** What a card says instead of the JDK's own class (#158). */
const CARD_NAMES: readonly [string, RegExp][] = [
  ['immutable', /\.(ImmutableCollections\$\w+|Collections\$(Empty|Singleton|Copies)\w+)$/],
  ['unmodifiable view', /\.Collections\$Unmodifiable\w+$/], ['reversed view', /\.Reverse\w+View\w*$/],
  ['Arrays.asList', /\.Arrays\$ArrayList$/], ['Map.Entry', /(\$(Entry|Node|TreeNode|Simple\w*Entry)|\.KeyValueHolder)$/],
];
const jvmText = ([kind, value]: JvmValue) => kind === 'n' ? 'null' : kind === 'c' ? charLiteral(value as number) : kind === 's' ? stringLiteral(value as string) : String(value);
/** Text without what differs from one machine or run to the next: hash codes, a lambda's class, Windows' line ends. */
const withoutHashes = (text: string) => text.replace(/@[0-9a-f]+/g, '@').replace(/\/0x[0-9a-f]+/g, '').replace(/\\r\\n/g, '\\n');

interface Frame { name: string; vars: Variable[]; self?: RuntimeValue }
/** A step's frames, each block's variables with its method's. */
function methodFrames(step: ExecutionSnapshot): Frame[] {
  const frames: Frame[] = [];
  for (const f of step.callStack) {
    if (f.name === 'Static fields') continue;
    if (f.isBlockScope) frames[frames.length - 1].vars.push(...f.variables);
    else frames.push({ name: f.name, vars: [...f.variables], self: f.thisArg });
  }
  return frames;
}

/** A frame's method as the JVM names it: `Animal.speak` is speak's, `Main$Dog`'s constructor `<init>`. */
function sameMethod(frame: Frame, f: JvmFrame): boolean {
  const name = frame.name.startsWith('lambda$') || frame.name === '<clinit>' ? frame.name : frame.name.split('.').pop()!;
  if (f.m !== '<init>') return f.m.replace(/^(lambda\$.*\$)\d+$/, '$1') === name.replace(/^(lambda\$.*\$)\d+$/, '$1');
  const made = simpleName(f.c);
  return /^\d+$/.test(made) || made.replace(/^\d+/, '') === name.replace(/^.*\$\d*/, '');
}

/** Which JVM object is which card, the same from step to step. */
interface Pairs { card: Map<number, string>; object: Map<string, number> }

/** What differs between a step and an event of the same stack. */
function compare(step: ExecutionSnapshot, leaving: boolean, frames: Frame[], event: JvmEvent, heap: Map<number, JvmObject>, pairs: Pairs, source: string[]): string[] {
  const problems: string[] = [];
  const cards = new Map(step.heap.map(h => [h.id, h]));
  // javac doesn't say which lines a try's resources are visible in as the language does
  const text = source.join('\n');
  const resources = new Set([...text.matchAll(/\btry\s*\(([^{]*)\{/g)].flatMap(m => [...m[1].matchAll(/(\w+)\s*=/g)].map(x => x[1])));
  const met = new Set<number>();
  const todo: { object: number; card: string; path: string }[] = [];

  const value = (java: JvmValue, shown: RuntimeValue, path: string) => {
    if (java[0] !== 'r') {
      if (shown.type === 'ref') report('value', path, `an object, ${cards.get(shown.heapId)?.label}, where Java has ${jvmText(java)}`);
      else if (withoutHashes(primitiveText(shown)) !== withoutHashes(jvmText(java))) report('value', path, `${primitiveText(shown).slice(0, 80)} where Java has ${jvmText(java).slice(0, 80)}`);
      return;
    }
    const object = java[1] as number;
    if (shown.type !== 'ref') { report('value', path, `${primitiveText(shown)} where Java has a ${heap.get(object)?.c}`); return; }
    const card = pairs.card.get(object), known = pairs.object.get(shown.heapId);
    if (card === undefined && known === undefined) { pairs.card.set(object, shown.heapId); pairs.object.set(shown.heapId, object); }
    // Java's BigInteger.add may give one of its operands back, and a map makes one object for each entry; the card says all there is to them
    else if ((card !== shown.heapId || known !== object) && cards.get(shown.heapId)?.objectType !== 'value' && cards.get(shown.heapId)?.label !== 'Map.Entry') report('identity', path, `${cards.get(shown.heapId)?.label}`);
    if (!met.has(object)) { met.add(object); todo.push({ object, card: shown.heapId, path }); }
  };

  // A sort has moved elements before it is done, which the JVM's steps in its comparator see
  const inLibrary = event.f.map(f => f.via).filter(v => v !== undefined).pop();
  const running = frames[frames.length - 1].name;
  const report = (kind: string, path: string, what: string) => {
    problems.push(`${kind} ${path}: ${what}${!inLibrary ? '' : path.startsWith(`${running}.`) ? ` (called by ${inLibrary})` : ` (while ${inLibrary} runs)`}`);
  };

  frames.forEach((frame, i) => {
    const java = event.f[i];
    const vars = new Map(java.v);
    if (frame.name.startsWith('lambda$') && frame.name !== java.m) problems.push(`lambda-name ${frame.name}: ${java.m} in Java`);
    if (frame.self && java.this) value(java.this, frame.self, `${frame.name}.this`);
    else if (frame.self) problems.push(`this ${frame.name}: shown, where Java has none`);
    else if (java.this && !frame.name.startsWith('lambda$')) problems.push(`this ${frame.name}: missing`);
    for (const v of frame.vars) {
      if (v.name === RETURN) continue;
      const jv = vars.get(v.name);
      if (jv) value(jv, v.value, `${frame.name}.${v.name}`);
      // Where the JVM's tables have it only where it surely has a value: one declared without, or in a pattern, a catch or a for
      else if (!resources.has(v.name) && !new RegExp(`\\w[\\w<>[\\]]*\\s+(\\w+(\\s*=[^;,]*)?,\\s*)*${v.name}\\s*[;,]`).test(text) && !new RegExp(`\\b(for|catch|instanceof|case)\\b.*\\b${v.name}\\b`).test(text)) problems.push(`extra-variable ${frame.name}.${v.name}`);
    }
    const shown = new Set(frame.vars.map(v => v.name));
    for (const name of vars.keys()) if (!shown.has(name) && name !== 'args' && java.m !== '<init>' && !resources.has(name)) problems.push(`missing-variable ${frame.name}.${name}${leaving && i === frames.length - 1 ? ' at the return' : ''}`);
  });

  const statics = step.callStack.find(f => f.name === 'Static fields');
  if (statics) {
    for (const v of statics.variables) {
      const jv = event.s.find(([owner, name]) => isNamed(`${owner}.${name}`, v.name));
      if (jv) value(jv[2], v.value, v.name);
      else if (!frames.some(f => f.name === '<clinit>')) problems.push(`extra-static ${v.name}`);
    }
    // An interface's constants aren't shown before the interface is used, nor what javac inlines
    for (const [owner, field] of event.s) {
      const name = `${simpleName(owner)}.${field}`;
      if (!statics.variables.some(v => isNamed(`${owner}.${field}`, v.name)) && !name.includes('$') && !new RegExp(`final\\b[^;]*\\b${name.split('.')[1]}\\b|interface`).test(text)) problems.push(`missing-static ${name}`);
    }
  }

  const returned = frames[frames.length - 1].vars.find(v => v.name === RETURN);
  if (returned && event.r) value(event.r, returned.value, 'return');

  while (todo.length) {
    const { object, card, path } = todo.shift()!;
    const java = heap.get(object), shown = cards.get(card);
    if (!shown) problems.push(`dangling ${path}`);
    else if (java) contents(java, shown, path);
  }
  return problems;

  function contents(java: JvmObject, shown: HeapObject, path: string): void {
    const props = shown.properties.filter(p => p.key !== '…');
    const named = new Map(shown.properties.map(p => [p.key.replace(/^\./, ''), p.value]));
    const fields = () => {
      for (const [name, v, owner] of java.f ?? []) {
        const field = named.get(`${simpleName(owner)}.${name}`) ?? named.get(name);
        if (/^this\$/.test(name) && v[0] === 'n') continue; // not set yet
        if (field) value(v, field, `${path}.${name}`);
        else problems.push(`missing-field ${simpleName(java.c)}.${name}`);
      }
    };
    const label = (shown.label ?? '').replace(/, size \d+$/, '').replace(/\[(\d+)\]$/, '[]');
    const checkLabel = () => { if (!isNamed(java.c, label)) report('label', path, `${shown.label} for a ${java.c}`); };
    const elements = props.filter(p => !p.key.startsWith('.'));
    switch (java.k) {
      case 'arr':
      case 'seq':
      case 'map': {
        const kinds = java.k === 'map' ? ['map'] : ['array', 'list', 'set'];
        if (java.n === 0 && shown.objectType === 'object') return; // a class that extends a collection, before super() has made one of it
        if (!kinds.includes(shown.objectType)) { report('kind', path, `${shown.objectType} ${shown.label} where Java has a ${java.c}`); return; }
        if (elements.length !== java.e!.length) { report('size', path, `${elements.length} where Java has ${java.n} (${java.c})`); return; }
        elements.forEach((p, i) => {
          if (java.k !== 'map') { value(java.e![i] as JvmValue, p.value, `${path}[${i}]`); return; }
          const [k, v] = java.e![i] as [JvmValue, JvmValue];
          value(k, p.keyValue ?? p.value, `${path} key ${i}`);
          value(v, p.value, `${path}{${jvmText(k)}}`);
        });
        fields();
        checkLabel();
        return;
      }
      case 'entry':
        for (const [i, name] of ['key', 'value'].entries()) if (named.has(name)) value(java.e![i] as JvmValue, named.get(name)!, `${path}.${name}`);
        return;
      case 'obj': {
        fields();
        const isThread = new RegExp(`\\b${simpleName(java.c)}\\b[^{]* extends Thread\\b`).test(text);
        for (const name of named.keys()) if (!/^this\$/.test(name) && !(isThread && /^(name|state)$/.test(name)) && !java.f!.some(([f, , owner]) => f === name || `${simpleName(owner)}.${f}` === name)) problems.push(`extra-field ${simpleName(java.c)}.${name}`);
        return;
      }
      case 'thr': {
        const message = named.get('Throwable.message') ?? named.get('message');
        // A NullPointerException's message, and some others', are worked out when they are asked for
        if (message && !(java.c.startsWith('java.') && java.msg![0] === 'n')) value(java.msg!, message, `${path}.message`);
        else if (!message && java.msg![0] !== 'n') problems.push(`missing-field ${simpleName(java.c)}.message`);
        fields();
        return;
      }
      case 'sb': {
        const text = shown.properties.map(p => primitiveText(p.value as Exclude<RuntimeValue, { type: 'ref' }>)).join() + shown.label;
        if (!text.includes(stringLiteral(java.t!))) report('value', path, `${text.slice(0, 80)} where Java has ${stringLiteral(java.t!).slice(0, 80)}`);
        return;
      }
      case 'opt': {
        const held = named.get('value');
        if (held) value(java.v!, held, `${path}.value`);
      }
    }
  }
}

/** Every difference between a run's steps and a JVM's events, `kind: step n line n …`. */
export function compareRun(source: string, snapshots: readonly ExecutionSnapshot[], events: readonly JvmEvent[]): string[] {
  const lines = source.split('\n');
  const problems: string[] = [];
  const cut = events.some(e => e.t === 'cut');
  const heap = new Map<number, JvmObject>();
  const trace = events.filter(e => e.t !== 'cut').map(e => {
    for (const [id, o] of Object.entries(e.h)) heap.set(Number(id), o);
    return { ...e, heap: new Map(heap) };
  });
  const pairs: Pairs = { card: new Map(), object: new Map() };
  const copy = (): Pairs => ({ card: new Map(pairs.card), object: new Map(pairs.object) });
  let next = 0;
  for (const [n, step] of snapshots.entries()) {
    if (cut && next >= trace.length - 40) break; // the trace ends here
    if (/^thread /.test(step.label ?? '')) break; // the debugger follows main, and the threads' order is each run's own
    const frames = methodFrames(step);
    if (!frames.length || frames.some(f => /more frames/.test(f.name))) continue;
    const at = `step ${step.step} line ${step.line}`;
    const code = (lines[step.line - 1] ?? '').trim();
    // A loop without a test jumps back to its body, and an enum's constants are made on one line of <clinit>
    // javac gives a catch no line of its own that a debugger stops at.
    if (/^for \([^;]*;\s*;|^\}?\s*catch\b/.test(code) || (frames[frames.length - 1].name === '<clinit>' && /\benum\b/.test(code))) continue;
    const returning = frames[frames.length - 1].vars.some(v => v.name === RETURN);
    const leaving = returning || (n + 1 < snapshots.length && methodFrames(snapshots[n + 1]).length < frames.length);
    // Back at the closing brace of a method without a value: its last line has run
    const before = snapshots[n - 1];
    const ended = leaving && !!before && methodFrames(before).length === frames.length && (/^\}/.test(code) || (/\}\s*(\/\/.*)?$/.test(code) && before.line === step.line));
    let best: { i: number; found: string[]; cost: number } | undefined;
    // First among the events of the step's own line, then (a method's entry, `int x;`) of any line
    for (const anyLine of [false, true]) {
      if (best) break;
      let tried = 0;
      for (let i = Math.max(0, next - 2); i < Math.min(trace.length, next + WINDOW); i++) {
        const e = trace[i];
        if (e.f.length !== frames.length || !frames.every((f, k) => sameMethod(f, e.f[k]))) continue;
        if (returning ? !e.r : ended && e.t === 'b') continue;
        if (!anyLine && e.f[e.f.length - 1].l !== step.line) continue;
        const found = compare(step, leaving, frames, e, e.heap, copy(), lines);
        // What the running method has says most about which event this is
        const own = found.filter(p => p.split(' ')[1] === 'return:' || p.split(' ')[1].startsWith(`${frames[frames.length - 1].name}.`)).length;
        const cost = found.reduce((sum, p) => sum + (/ \(while /.test(p) ? 3 : 6), 0) + own * 24 + Math.max(0, i - next) * (anyLine ? 3 : 1);
        if (!best || cost < best.cost) best = { i, found, cost };
        if (!cost || i - next > best.cost || (anyLine && ++tried === 4)) break;
      }
    }
    if (!best) {
      if (cut && next > trace.length - WINDOW) break;
      problems.push(`no-event: ${at} [${frames.map(f => f.name).join(' > ')}]${returning ? ' returning' : ''} | ${code.slice(0, 80)}`);
      continue;
    }
    if (!best.found.length) compare(step, leaving, frames, trace[best.i], trace[best.i].heap, pairs, lines);
    next = best.i + 1;
    for (const p of best.found) problems.push(`${p.split(' ')[0]}: ${at} ${p.slice(p.indexOf(' ') + 1)} | ${code.slice(0, 80)}`);
  }
  // Lines that ran in Java and have no step. A closing brace, a catch or a type's own line has none, nor do the later lines of a statement.
  const stepped = new Set(snapshots.map(s => s.line));
  const NO_STEP = /^\}? ?(\}|catch|finally)|\bcatch\s*\(|\b(class|interface|record|enum) \w|^while \(true\)|^try \(\w+\) \{/;
  if (!cut) {
    for (const l of new Set(trace.filter(e => e.t === 'b').map(e => e.f[e.f.length - 1].l))) {
      const [line, before] = [l, l - 1].map(n => (lines[n - 1] ?? '').replace(/\/\/.*/, '').trim());
      if (!stepped.has(l) && !NO_STEP.test(line) && !/,$/.test(line) && /[;{}:>]$|^$/.test(before)) problems.push(`no-step: line ${l} | ${(lines[l - 1] ?? '').trim().slice(0, 80)}`);
    }
  }
  return problems;
}

/** Run each program under the debugger. */
function trace(programs: readonly { source: string; stdin?: string }[], maxEvents: number): (JvmEvent[] | string)[] {
  const root = mkdtempSync(join(tmpdir(), 'java-steps-'));
  try {
    const dirs = programs.map((p, i) => {
      const dir = join(root, String(i));
      mkdirSync(dir);
      // Several public classes in one file are fine for the source launcher, not for javac
      writeFileSync(join(dir, 'Main.java'), p.source.replace(/^public (?=(?:final |abstract |sealed |non-sealed )*(?:class|enum|record|interface)\b)/gm, '       '));
      // The last top-level type before `main` is the one that has it
      const types = [...p.source.slice(0, Math.max(0, p.source.search(/\bvoid\s+main\s*\(/))).matchAll(/^(?:public\s+|final\s+|abstract\s+|sealed\s+|non-sealed\s+)*(?:class|enum|record|interface)\s+(\w+)/gm)];
      writeFileSync(join(dir, 'main.txt'), types.pop()?.[1] ?? 'Main');
      if (p.stdin) writeFileSync(join(dir, 'stdin.txt'), p.stdin);
      return dir;
    });
    const tracer = fileURLToPath(new URL('./java-steps/Trace.java', import.meta.url));
    const r = spawnSync(process.env.JAVA_BIN || 'java', ['-Xmx400m', '--add-modules', 'jdk.jdi', tracer, root, String(maxEvents), '5'], { stdio: ['ignore', 'inherit', 'inherit'] });
    if (r.error) throw r.error;
    return dirs.map(dir => {
      const file = join(dir, 'trace.jsonl');
      if (!existsSync(file)) return readFileSync(join(dir, 'problem.txt'), 'utf8');
      return readFileSync(file, 'utf8').split('\n').filter(l => l).map(l => JSON.parse(l) as JvmEvent);
    });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

function main(): void {
  checkJdk21();
  const args = process.argv.slice(2);
  const option = (name: string, otherwise: number) => Number(args.find(a => a.startsWith(`--${name}=`))?.split('=')[1] ?? otherwise);
  const show = option('show', 3);
  const names = args.filter(a => !a.startsWith('--'));
  const files = names.filter(n => n.endsWith('.java'));
  const programs = files.length
    ? files.map(f => ({ id: f, source: readFileSync(f, 'utf8').replace(/\r\n/g, '\n'), stdin: undefined as string | undefined }))
    : loadCases().filter(c => !c.id.startsWith('compile-errors/') && (!names.length || names.some(n => c.id.includes(n)))).map(c => ({ id: c.id, source: c.source, stdin: c.stdin ?? undefined }));
  const traces = trace(programs, option('events', 300));
  const failing = loadKnownFailures().output;
  const known = new Map<number, number>();
  let agree = 0, differ = 0, steps = 0;
  programs.forEach((p, i) => {
    const events = traces[i];
    if (typeof events === 'string') { console.log(`${p.id}: not traced: ${events.slice(0, 300)}`); differ++; return; }
    if (UNFOLLOWED[p.id]) { console.log(`${p.id}: not compared: ${UNFOLLOWED[p.id]}`); return; }
    if (failing[p.id]) { console.log(`${p.id}: prints something else, #${failing[p.id].issues.join(', #')}`); return; }
    const reply = runJava(p.source, p.stdin);
    if (reply.type !== 'result') { console.log(`${p.id}: ${reply.message}`); differ++; return; }
    steps += reply.snapshots.length;
    const found = compareRun(p.source, reply.snapshots, events).filter(d => {
      const k = KNOWN.find(x => x.difference.test(d));
      if (k) known.set(k.issue, (known.get(k.issue) ?? 0) + 1);
      return !k;
    });
    if (!found.length) { agree++; return; }
    differ++;
    console.log(`${p.id} (${reply.snapshots.length} steps, ${events.length} events): ${found.length} differences`);
    const unlike = [...new Map(found.map(d => [d.replace(/step \d+ /, ''), d])).values()];
    for (const d of unlike.slice(0, show)) console.log(`   ${d}`);
  });
  console.log(`== ${agree} of ${programs.length} programs agree with the JVM (${steps} steps)${[...known].sort((a, b) => a[0] - b[0]).map(([issue, n]) => ` · #${issue}: ${n}`).join('')} ==`);
  process.exit(differ ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
