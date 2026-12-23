/**
 * scripts/java-steps.ts's comparison of steps with a JVM's events, on a small
 * program whose events java-steps/Trace.java recorded from JDK 21: it agrees
 * with the run, and says what is wrong with a changed one.
 */
import { describe, expect, it } from 'vitest';
import { compareRun, type JvmEvent } from '../../../../scripts/java-steps';
import type { ExecutionSnapshot } from '../../../types/snapshot';
import { runJava } from '../run';

const SOURCE = `public class Main {
  static int made;
  int v;
  Main(int v) {
    this.v = v;
    made++;
  }
  static int twice(int n) {
    int r = n * 2;
    return r;
  }
  public static void main(String[] args) {
    Main a = new Main(3);
    a.v = twice(a.v);
  }
}`;

const EVENTS: JvmEvent[] = [
  '{"t":"b","f":[{"c":"Main","m":"main","l":13,"v":[["args",["r",54]]]}],"s":[["Main","made",["i","0"]]],"h":{"54":{"k":"arr","c":"java.lang.String[]","n":0,"e":[]}}}',
  '{"t":"b","f":[{"c":"Main","m":"main","l":13,"v":[["args",["r",54]]]},{"c":"Main","m":"<init>","l":4,"this":["r",57],"v":[["v",["i","3"]]]}],"s":[["Main","made",["i","0"]]],"h":{"57":{"k":"obj","c":"Main","f":[["v",["i","0"],"Main"]]}}}',
  '{"t":"b","f":[{"c":"Main","m":"main","l":13,"v":[["args",["r",54]]]},{"c":"Main","m":"<init>","l":5,"this":["r",57],"v":[["v",["i","3"]]]}],"s":[["Main","made",["i","0"]]],"h":{}}',
  '{"t":"b","f":[{"c":"Main","m":"main","l":13,"v":[["args",["r",54]]]},{"c":"Main","m":"<init>","l":6,"this":["r",57],"v":[["v",["i","3"]]]}],"s":[["Main","made",["i","0"]]],"h":{"57":{"k":"obj","c":"Main","f":[["v",["i","3"],"Main"]]}}}',
  '{"t":"b","f":[{"c":"Main","m":"main","l":13,"v":[["args",["r",54]]]},{"c":"Main","m":"<init>","l":7,"this":["r",57],"v":[["v",["i","3"]]]}],"s":[["Main","made",["i","1"]]],"h":{}}',
  '{"t":"e","f":[{"c":"Main","m":"main","l":13,"v":[["args",["r",54]]]},{"c":"Main","m":"<init>","l":7,"this":["r",57],"v":[["v",["i","3"]]]}],"s":[["Main","made",["i","1"]]],"h":{}}',
  '{"t":"b","f":[{"c":"Main","m":"main","l":14,"v":[["args",["r",54]],["a",["r",57]]]}],"s":[["Main","made",["i","1"]]],"h":{}}',
  '{"t":"b","f":[{"c":"Main","m":"main","l":14,"v":[["args",["r",54]],["a",["r",57]]]},{"c":"Main","m":"twice","l":9,"v":[["n",["i","3"]]]}],"s":[["Main","made",["i","1"]]],"h":{}}',
  '{"t":"b","f":[{"c":"Main","m":"main","l":14,"v":[["args",["r",54]],["a",["r",57]]]},{"c":"Main","m":"twice","l":10,"v":[["n",["i","3"]],["r",["i","6"]]]}],"s":[["Main","made",["i","1"]]],"h":{}}',
  '{"t":"e","f":[{"c":"Main","m":"main","l":14,"v":[["args",["r",54]],["a",["r",57]]]},{"c":"Main","m":"twice","l":10,"v":[["n",["i","3"]],["r",["i","6"]]]}],"r":["i","6"],"s":[["Main","made",["i","1"]]],"h":{}}',
  '{"t":"b","f":[{"c":"Main","m":"main","l":15,"v":[["args",["r",54]],["a",["r",57]]]}],"s":[["Main","made",["i","1"]]],"h":{"57":{"k":"obj","c":"Main","f":[["v",["i","6"],"Main"]]}}}',
  '{"t":"e","f":[{"c":"Main","m":"main","l":15,"v":[["args",["r",54]],["a",["r",57]]]}],"s":[["Main","made",["i","1"]]],"h":{}}',
].map(line => JSON.parse(line) as JvmEvent);

function steps(): ExecutionSnapshot[] {
  const reply = runJava(SOURCE);
  if (reply.type !== 'result' || reply.error) throw new Error('it runs');
  return JSON.parse(JSON.stringify(reply.snapshots)) as ExecutionSnapshot[]; // a copy whose steps share nothing
}
const at = (snaps: ExecutionSnapshot[], line: number) => snaps.find(s => s.line === line)!;
const problems = (snaps: ExecutionSnapshot[]) => compareRun(SOURCE, snaps, EVENTS).join('\n');

describe('the comparison with the JVM', () => {
  it('finds nothing in a run that is right', () => {
    expect(problems(steps())).toBe('');
  });

  it('finds a wrong value of a variable, a field and a static field', () => {
    const snaps = steps();
    const s = at(snaps, 6);
    s.callStack.at(-1)!.variables[0].value = { type: 'number', value: 9 };
    expect(problems(snaps)).toMatch(/^value: step \d+ line 6 Main\.v: 9 where Java has 3/);
    const other = steps();
    at(other, 6).heap[0].properties[0].value = { type: 'number', value: 0 };
    expect(problems(other)).toMatch(/^value: step \d+ line 6 Main\.this\.v: 0 where Java has 3/);
    const third = steps();
    at(third, 10).callStack[0].variables[0].value = { type: 'number', value: 5 };
    expect(problems(third)).toMatch(/^value: step \d+ line 10 Main\.made: 5 where Java has 1/);
  });

  it('finds a variable that is missing or too many, and an object that is another', () => {
    const snaps = steps();
    at(snaps, 10).callStack.at(-1)!.variables[0].name = 'm';
    expect(problems(snaps)).toMatch(/^extra-variable: step \d+ line 10 twice\.m.*\nmissing-variable: step \d+ line 10 twice\.n/);
    const other = steps();
    const last = other.at(-1)!;
    const [card] = last.heap;
    last.heap = [{ ...card, id: '99' }];
    last.callStack.at(-1)!.variables[0].value = { type: 'ref', heapId: '99' };
    expect(problems(other)).toMatch(/^identity: step \d+ line 15 main\.a: Main/);
  });

  it('finds a line that ran without a step, and a step no event has', () => {
    const snaps = steps();
    expect(problems(snaps.filter(s => s.line !== 9))).toMatch(/^no-step: line 9 \| int r = n \* 2;/);
    at(snaps, 9).callStack.at(-1)!.name = 'thrice';
    expect(problems(snaps)).toMatch(/^no-event: step \d+ line 9 \[main > thrice\]/);
  });
});
