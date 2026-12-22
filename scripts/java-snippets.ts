/**
 * Record real Java's answers to the snippets (src/engines/java/__tests__/jdk/snippets/,
 * see snippets.ts there), and show where JavaTutor's differ.
 *
 *   npm run test:java:snippets              # write goldens.json, then print each difference with its issue
 *   npm run test:java:snippets -- --check   # write nothing; exit 1 if goldens.json is stale
 *
 * Needs JDK 21 (JAVA_BIN); `npm test` doesn't. All the snippets compile and
 * run in one JVM (java-batch.ts), in about ten seconds.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { comparable, loadSnippets, SNIPPET_FILES, SNIPPETS_DIR, tutorAnswer, type SnippetGolden } from '../src/engines/java/__tests__/jdk/snippets';
import { checkJdk21, runJavaBatch } from './java-batch';

checkJdk21();
const snippets = SNIPPET_FILES.flatMap(loadSnippets);
const results = runJavaBatch(snippets);
const goldens: Record<string, Record<string, SnippetGolden>> = Object.fromEntries(SNIPPET_FILES.map(f => [f, {}]));
const wrong: string[] = [];
snippets.forEach((s, i) => {
  const { javac, stdout, exception, timedOut } = results[i];
  const rejected = /: error: /.test(javac);
  if (rejected !== (s.file === 'compile-errors')) wrong.push(`${s.text}\n    javac ${rejected ? `rejects it: ${javac.split('\n')[0]}` : 'accepts it'}`);
  if (timedOut) wrong.push(`${s.text}\n    still running after five seconds`);
  goldens[s.file][s.text] = rejected
    ? { javac: javac.trimEnd() }
    : { stdout: (stdout ?? '').replace(/\n$/, ''), ...(exception ? { exception } : {}) };
});
if (wrong.length) {
  console.error(`These don't belong in the file they are in:\n  ${wrong.join('\n  ')}`);
  process.exit(1);
}

const path = join(SNIPPETS_DIR, 'goldens.json');
const text = `${JSON.stringify(goldens, null, 1)}\n`;
if (process.argv.includes('--check')) {
  const current = readFileSync(path, 'utf8').replace(/\r\n/g, '\n') === text;
  console.log(current ? 'goldens.json is current' : 'goldens.json is stale: run npm run test:java:snippets');
  process.exit(current ? 0 : 1);
}
writeFileSync(path, text);

let differ = 0;
const outOfDate: string[] = [];
for (const s of snippets) {
  const [java, tutor] = [goldens[s.file][s.text], tutorAnswer(s)].map(answer => JSON.stringify(comparable(answer, s)));
  if (java !== tutor) {
    differ++;
    console.log(`${s.issue ? `[#${s.issue}]` : '[NEW]'} ${s.text}\n    java:  ${java}\n    tutor: ${tutor}`);
    if (!s.issue) outOfDate.push(`needs an issue's tag: ${s.text}`);
  } else if (s.issue) outOfDate.push(`passes, delete its tag: ${s.text}`);
}
console.log(`== ${snippets.length - differ} of ${snippets.length} snippets the same as real Java ==`);
if (outOfDate.length) {
  console.log(`Out of date:\n  ${outOfDate.join('\n  ')}`);
  process.exit(1);
}
