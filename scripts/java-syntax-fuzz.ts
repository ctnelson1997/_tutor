/**
 * Broken programs read by JavaTutor's syntax reader (src/engines/java/syntax.ts)
 * and by javac 21's parser, compared (#116). Each is a corpus program or
 * example with one or two small mistakes in it: a token left out, doubled,
 * swapped with the next one or replaced by another, or the end cut off. A
 * program without a mistake must have no error in either.
 *
 *   npx tsx scripts/java-syntax-fuzz.ts [seed] [programs] [--show=n] [--first]
 *   npx tsx scripts/java-syntax-fuzz.ts [seed] 250 --record   # what syntax-errors.test.ts checks
 *
 * Prints how many programs had the same first error and the same errors, and
 * the first few differences (`--first`: those of the first error). The same
 * seed makes the same programs. Needs JDK 21.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSyntax } from '../src/engines/java/syntax';
import { loadCases } from '../src/engines/java/__tests__/jdk/corpus';
import { checkJdk21 } from './java-batch';

const JAVA = process.env.JAVA_BIN || 'java';
const RECORDED = fileURLToPath(new URL('../src/engines/java/__tests__/jdk/syntax-errors.json', import.meta.url));
const PARSER = fileURLToPath(new URL('./java-batch/ParseErrors.java', import.meta.url));

const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const seed = Number(args[0] ?? 1), count = Number(args[1] ?? 3000);
const show = Number(process.argv.find(a => a.startsWith('--show='))?.slice(7) ?? 8);
const firstOnly = process.argv.includes('--first');
const record = process.argv.includes('--record');
checkJdk21();

let state = seed * 2654435761 % 2 ** 32;
const random = (n: number): number => {
  state = (state * 1664525 + 1013904223) % 2 ** 32;
  return Math.floor(state / 2 ** 32 * n);
};
const pick = <T>(list: readonly T[]): T => list[random(list.length)];

const TOKEN = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[\w$]+|>>>=|<<=|>>=|>>>|\.\.\.|->|::|\+\+|--|&&|\|\||[=!<>+\-*/&|^%]=|<<|>>|./gsu;
const OTHERS = [';', ',', '.', '(', ')', '{', '}', '[', ']', '=', '==', '<', '>', '+', '-', '*', '!', ':', '?', '->', '&&', '@', 'x', 'String', 'int', '5', '"s"', 'if', 'else', 'for', 'while',
  'return', 'class', 'static', 'public', 'private', 'void', 'new', 'this', 'case', 'default', 'break', 'try', 'catch', 'final', 'enum', 'var', '#', "'"];

function broken(source: string): string {
  const tokens = source.match(TOKEN)!;
  const code = tokens.map((t, i) => (/^\s|^\/[/*]/.test(t) ? -1 : i)).filter(i => i >= 0);
  for (let mistakes = 1 + random(5 === random(6) ? 2 : 1); mistakes > 0; mistakes--) {
    const i = pick(code);
    const what = random(6);
    if (what <= 1) tokens[i] = '';
    else if (what === 2) tokens[i] += ` ${tokens[i]}`;
    else if (what === 3) tokens[i] = pick(OTHERS);
    else if (what === 4) tokens[i] = `${pick(OTHERS)} ${tokens[i]}`;
    else if (random(4) === 0) tokens.length = i;
    else {
      const j = code[code.indexOf(i) + 1] ?? i;
      [tokens[i], tokens[j]] = [tokens[j], tokens[i]];
    }
  }
  return tokens.filter(t => t !== undefined).join('');
}

const sources = loadCases().map(c => c.source.replace(/\r\n/g, '\n')).filter(s => s.length < (record ? 800 : 6000));
const programs = [...sources, ...Array.from({ length: count }, () => broken(pick(sources)))];

const root = mkdtempSync(join(tmpdir(), 'java-syntax-'));
let expected: { line: number; column: number; message: string }[][];
try {
  writeFileSync(join(root, 'programs.json'), programs.map(p => Buffer.from(p).toString('base64')).join('\n'));
  const r = spawnSync(JAVA, ['--add-exports', 'jdk.compiler/com.sun.tools.javac.api=ALL-UNNAMED', PARSER, join(root, 'programs.json'), join(root, 'errors.txt')], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`ParseErrors.java ended with ${r.status}`);
  expected = readFileSync(join(root, 'errors.txt'), 'utf8').split(/\r?\n/).slice(0, programs.length).map(line => (line === '' ? []
    : line.split('\t').map(e => { const [l, c, m] = e.split('|', 3); return { line: Number(l), column: Number(c), message: Buffer.from(m, 'base64').toString('utf8') }; })));
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}

const text = (e: { line: number; column: number; message: string }) => `${e.line}:${e.column} ${e.message.replace(/\n/g, ' | ')}`;
let first = 0, all = 0, wrong = 0, shown = 0;
programs.forEach((source, i) => {
  let got: { line: number; column: number; message: string }[];
  try {
    got = readSyntax(source).errors;
  } catch (e) {
    got = [{ line: 0, column: 0, message: `crashed: ${e instanceof Error ? e.message : e}` }];
  }
  const want = expected[i];
  const sameFirst = (got[0] && text(got[0])) === (want[0] && text(want[0]));
  const same = got.map(text).join('\n') === want.map(text).join('\n');
  if (i < sources.length) {
    if (!same) {
      wrong++;
      console.log(`A valid program refused: ${got.map(text).join(' / ')} (javac: ${want.map(text).join(' / ')})`);
    }
    return;
  }
  if (sameFirst) first++;
  if (same) all++;
  if ((firstOnly ? !sameFirst : !same) && shown < show) {
    shown++;
    const lines = source.split('\n');
    const at = [...new Set([...want, ...got].map(e => e.line))].sort((a, b) => a - b).slice(0, 6);
    console.log(`\n#${i - sources.length}`);
    for (const l of at) console.log(`  ${String(l).padStart(4)} | ${lines[l - 1] ?? ''}`);
    console.log(`  javac:     ${want.map(text).join('\n             ')}`);
    console.log(`  JavaTutor: ${got.map(text).join('\n             ')}`);
  }
});
if (record) {
  const cases = programs.slice(sources.length).map((source, i) => ({ source, errors: expected[sources.length + i] }));
  writeFileSync(RECORDED, `[\n${cases.map(c => JSON.stringify(c)).join(',\n')}\n]\n`);
  console.log(`recorded ${cases.length} programs`);
}
const percent = (n: number) => `${n} of ${count} (${(100 * n / count).toFixed(1)}%)`;
console.log(`\nthe same first error: ${percent(first)}; the same errors: ${percent(all)}; valid programs refused: ${wrong} of ${sources.length}`);
