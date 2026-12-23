/**
 * prompt(), confirm() and alert() (#163), which a page has and the worker that
 * runs the program hasn't: they read the stdin panel and show on the console.
 * Through the worker's own script (runJsTutor), as the app runs a program.
 */
import { describe, expect, it } from 'vitest';
import type { RunError } from '../../../types/runError';
import type { ConsoleLine, ExecutionSnapshot } from '../../../types/snapshot';
import { runJsTutor } from './node/harness';

async function run(source: string, stdin = ''): Promise<{ steps: ExecutionSnapshot[]; error?: RunError }> {
  const reply = await runJsTutor(source, 10_000, stdin);
  if (reply.type !== 'result') throw new Error(reply.message);
  return { steps: reply.snapshots, error: reply.error };
}

/** The console at the end: each line's text, what was read marked `[so]`. */
function shown(lines: ConsoleLine[] | undefined): string[] {
  return (lines ?? []).map(({ text, input }) => (input ? `${text.slice(0, input[0][0])}[${text.slice(...input[0])}]${text.slice(input[0][1])}` : text));
}

/** What a program without an error printed and showed. */
async function played(source: string, stdin = ''): Promise<{ printed: string[]; console: string[] }> {
  const { steps, error } = await run(source, stdin);
  if (error) throw new Error(error.message);
  const last = steps[steps.length - 1];
  return { printed: last.stdout, console: shown(last.console) };
}

describe('dialogs (#163)', () => {
  it("runs the first program of an introductory course: a prompt's answer from the stdin panel, an alert on the console", async () => {
    expect(await played("const name = prompt('Your name?');\nalert('Hello ' + name);\nconsole.log(name.length);", 'Ann')).toEqual({
      printed: ['3'], // a dialog isn't console output
      console: ['Your name? [Ann]', 'Hello Ann', '3'],
    });
  });

  it('shows each answer from the step after it is read on', async () => {
    const { steps } = await run("let a = prompt('A');\nlet b = prompt('B');\nlet c = a + b;", '1\n2\n');
    expect(steps.map(s => [s.line, shown(s.console)])).toEqual([[1, []], [2, ['A [1]']], [3, ['A [1]', 'B [2]']], [3, ['A [1]', 'B [2]']]]);
  });

  it('gives strings, as a page does: adding two is joining them', async () => {
    expect((await played("console.log(prompt() + prompt(), Number(prompt()) + 1);", '1\n2\n3')).printed).toEqual(['12 4']);
  });

  it('is cancelled when no input is left: null, and false', async () => {
    expect(await played("console.log(prompt('Name?'), confirm('Sure?'));")).toEqual({
      printed: ['null false'],
      console: ['Name? [(no input left: cancelled)]', 'Sure? [(no input left: cancelled)]', 'null false'],
    });
    // So a loop that asks until it is cancelled ends.
    expect((await played("let n = 0, x;\nwhile ((x = prompt('n')) !== null) n += Number(x);\nconsole.log(n);", '4\n5\n6\n')).printed).toEqual(['15']);
  });

  it("takes an empty line as Enter alone: the default's text, or an empty string", async () => {
    expect((await played("console.log([prompt('Size?', 'M'), prompt('Size?', 'M'), prompt('Size?')]);", 'L\n\n\n')).printed).toEqual(["[ 'L', 'M', '' ]"]);
  });

  it('reads yes or no for confirm: only no, n, false and cancel are Cancel', async () => {
    expect((await played("console.log(...Array.from({ length: 7 }, () => confirm('ok?')));", 'yes\nno\n\n N \nfalse\nok\nCancel\n')).printed).toEqual(['true false true false false true false']);
  });

  it('writes every line of a text, converts it as a string argument is, and takes Windows line ends', async () => {
    expect((await played("alert('a\\nb');\nalert();\nalert(undefined);\nalert({ toString() { return 'mine'; } });\nalert([1, 2]);\nprompt('Two\\nlines: ');", 'x\r\n')).console)
      .toEqual(['a', 'b', '', 'undefined', 'mine', '1,2', 'Two', 'lines: [x]']);
    expect((await run("alert(Symbol('s'));")).error?.message).toBe('TypeError: Cannot convert a Symbol value to a string');
  });

  it("looks as a page's own does, and gives way to the program's", async () => {
    expect((await played("console.log(String(prompt), typeof alert, Object.keys(globalThis).includes('confirm'));\nfunction confirm() { return 'mine'; }\nconsole.log(confirm());")).printed)
      .toEqual(["function prompt() { [native code] } function true", 'mine']);
    // A program that replaces what a string or an array does changes nothing here.
    expect((await played("String.prototype.split = () => ['no'];\nString.prototype.concat = () => 'no';\nArray.prototype.push = () => 0;\nalert(prompt('a\\nb'));", 'c')).console).toEqual(['a', 'b [c]', 'c']);
  });

  it('counts what dialogs show as output, which has a cap', async () => {
    expect((await run('const s = "x".repeat(400000);\nfor (let i = 0; i < 5; i++) alert(s);')).error).toMatchObject({ kind: 'limit', message: expect.stringContaining('1000000 characters of output') });
  });
});

describe("what a program for a page or for Node.js doesn't find (#163)", () => {
  const messageOf = async (source: string) => (await run(source)).error;

  it('says that there is no page, or no Node.js, and keeps the browser\'s own words on the console', async () => {
    expect(await messageOf("document.body.append('hi');")).toMatchObject({
      message: 'ReferenceError: document is not defined\nJSTutor runs your program without a web page, so there is no document here.',
      stderr: expect.stringMatching(/^Uncaught ReferenceError: document is not defined(\n {4}at .*)*$/),
    });
    expect((await messageOf("const fs = require('fs');"))?.message).toMatch(/\nJSTutor runs your program as a browser does, not in Node\.js, so there is no require here\.$/);
  });

  it("says nothing of another name, or of an error of the program's own", async () => {
    expect((await messageOf('documents.push(1);'))?.message).toBe('ReferenceError: documents is not defined');
    expect((await messageOf("throw new Error('document is not defined');"))?.message).toBe('Error: document is not defined');
  });
});
