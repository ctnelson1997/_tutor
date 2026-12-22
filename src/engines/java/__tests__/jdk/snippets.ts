/**
 * Snippets: hundreds of one-line Java programs with real Java's answer, for
 * breadth where the corpus (cases/) has depth. Each asks one question: does
 * javac accept this, what does it say, what does it print?
 *
 *   snippets/compile-errors.txt   programs with one mistake; the golden is plain javac's listing
 *   snippets/programs.txt         programs javac accepts; the golden is what java prints
 *   snippets/goldens.json         real Java's answers, by snippet (npm run test:java:snippets)
 *
 * A line is `statements of main ## members of Main ## top-level classes`, the
 * last two optional; `//` starts a comment. A tag may come first:
 *
 *   [#111]    JavaTutor gets it wrong today, waiting on that issue. Its test is
 *             an `it.fails`, so a fix that makes it pass turns the suite red:
 *             delete the tag then.
 *   [first]   a syntax error javac recovers from and goes on to report more:
 *             JavaTutor lists javac's first error alone, on purpose (#74).
 *
 * javac's list of the candidates under `no suitable method found` isn't
 * compared: JavaTutor leaves it out, on purpose too.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runJava } from '../../run';

export const SNIPPETS_DIR = fileURLToPath(new URL('./snippets', import.meta.url));
export const SNIPPET_FILES = ['compile-errors', 'programs'] as const;
export type SnippetFile = (typeof SNIPPET_FILES)[number];

export interface Snippet {
  file: SnippetFile;
  /** The line without its tag: the snippet's name and its golden's key. */
  text: string;
  /** The issue it waits on, if JavaTutor gets it wrong today. */
  issue?: number;
  /** Only javac's first error is JavaTutor's too. */
  firstOnly?: boolean;
  source: string;
}

/** What real Java says or does; `exception` is the class of one that escaped main. */
export interface SnippetGolden { javac?: string; stdout?: string; exception?: string }

const IMPORTS = ['java.util.*', 'java.util.function.*', 'java.util.stream.*', 'java.io.*'].map(p => `import ${p};\n`).join('');

/** The program a snippet stands for. Statements of a program that runs get a line each, so they take a step each. */
export function snippetSource(file: SnippetFile, text: string): string {
  const [statements, members = '', classes = ''] = text.split('##').map(part => part.trim());
  const body = file === 'programs' ? statements.replace(/; (?=[a-zA-Z(])/g, ';\n    ') : statements;
  return `${IMPORTS}${classes}\npublic class Main {\n  ${members}\n  public static void main(String[] args)${file === 'programs' ? ' throws Exception' : ''} {\n    ${body}\n  }\n}\n`;
}

export function loadSnippets(file: SnippetFile): Snippet[] {
  const lines = readFileSync(join(SNIPPETS_DIR, `${file}.txt`), 'utf8').split(/\r?\n/).filter(line => line.trim() !== '' && !line.startsWith('//'));
  return lines.map(line => {
    const [, tag, text] = /^(?:\[(#\d+|first)\] )?(.*)$/.exec(line)!;
    return { file, text, ...(tag === 'first' ? { firstOnly: true } : tag ? { issue: Number(tag.slice(1)) } : {}), source: snippetSource(file, text) };
  });
}

/** A listing as the suite compares it: without the candidates of a `no suitable …`, and for `[first]` javac's first error alone. */
export function comparableListing(listing: string, firstOnly = false): string {
  const text = listing.replace(/^ {4}(?:method|constructor) .* is not applicable\n(?: {6}.*\n)+/gm, '');
  if (!firstOnly) return text;
  const errors = text.split(/^(?=Main\.java:\d+: error: )/m);
  return `${errors[0].replace(/\n\d+ errors?$/, '').trimEnd()}\n1 error`;
}

export function comparable(answer: SnippetGolden & { stopped?: string }, snippet: Snippet): object {
  return answer.javac === undefined ? answer : { javac: comparableListing(answer.javac, snippet.firstOnly) };
}

export function loadSnippetGoldens(): Record<SnippetFile, Record<string, SnippetGolden>> {
  const path = join(SNIPPETS_DIR, 'goldens.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { 'compile-errors': {}, programs: {} };
}

/** JavaTutor's answer, in the golden's form; `stopped` when it isn't one real Java could give. */
export function tutorAnswer(snippet: Snippet): SnippetGolden & { stopped?: string } {
  const reply = runJava(snippet.source);
  if (reply.type !== 'result') return { stopped: reply.message };
  const { error, snapshots } = reply;
  if (error?.kind === 'compile') return { javac: error.stderr };
  if (error && error.kind !== 'exception') return { stopped: error.message };
  return {
    stdout: snapshots.at(-1)!.stdout.join('\n'),
    ...(error ? { exception: /^[\w.$]+/.exec(error.message)![0] } : {}),
  };
}
