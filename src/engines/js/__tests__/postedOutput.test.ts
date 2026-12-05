/**
 * The JS runtime posts its reply with each line of output once (#56), through
 * its own `postable` (a script, built on the built-ins it took before the
 * program ran); the executor rebuilds it with postedOutput.ts's
 * receiveOutput. These check that the runtime posts exactly what
 * postOutput would, and that the reply comes back as it was recorded.
 */
import { describe, expect, it } from 'vitest';
import { postOutput, receiveOutput } from '../../postedOutput';
import { postedInVm } from './vmRun';

const PROGRAMS: Record<string, string> = {
  'a print loop': 'for (let i = 0; i < 20; i++) console.log("line", i);',
  'stderr among stdout': 'console.log("a");\nconsole.error("b");\nlet x = 1;\nconsole.log("c", x);\nconsole.warn("d");',
  'several lines at once, and a group': 'console.log("1\\n2\\n3");\nconsole.group("g");\nconsole.log("in");\nconsole.groupEnd();\nconsole.table([[1, 2]]);',
  'no output': 'let a = 1;\nlet b = a + 1;',
  'an uncaught exception after output': 'console.log("before");\nthrow new Error("boom");',
  "a program that changes Object.prototype and Array.prototype's push": 'Object.defineProperty(Object.prototype, "stdout", { set() { throw new Error("setter ran"); }, configurable: true });\nArray.prototype.push = function () { throw new Error("push ran"); };\nconsole.log("hi");',
};

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

describe("the JS runtime's postable (#56)", () => {
  it.each(Object.keys(PROGRAMS))('posts what postOutput would, for %s', (name) => {
    const { reply, posted } = postedInVm(PROGRAMS[name]);
    expect(plain(posted)).toEqual(plain(postOutput(reply)));
    expect(plain(receiveOutput(plain(posted)))).toEqual(plain(reply));
  });

  it('posts a step without a console without one, and each line once', () => {
    const { reply, posted } = postedInVm('console.log("x");\nconsole.log("y");\nlet z = 3;');
    if (reply.type !== 'result' || !('output' in posted)) throw new Error('no output');
    expect(posted.output.console).toBeUndefined();
    expect(posted.output.stdout.flat().filter(v => v === 'x')).toHaveLength(1);
    expect(posted.snapshots.every(s => s.stdout.length === 0 && !('console' in s))).toBe(true);
  });
});
