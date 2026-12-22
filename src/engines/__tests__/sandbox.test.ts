/**
 * The program each site opens with runs to its end without an error, and
 * leaves what it should: the first thing a student sees run.
 */
import { describe, expect, it } from 'vitest';
import type { WorkerMessage } from '../../types/snapshot';
import { primitiveText } from '../../utils/valueDisplay';
import { javaEngine } from '../java/index';
import { runJava } from '../java/run';
import { jsEngine } from '../js/index';
import { runJsTutor } from '../js/__tests__/node/harness';
import { pyEngine } from '../py/index';
import { loadTracer, runProgram } from '../py/run';
import { getTracerCode } from '../py/tracer';
import { loadNodePyodide } from '../py/__tests__/cpython/pyodideNode';

/** The last step's variables as text, and its output. */
function outcome(reply: WorkerMessage) {
  if (reply.type !== 'result') throw new Error(reply.message);
  expect(reply.error).toBeUndefined();
  const last = reply.snapshots.at(-1)!;
  const variables = last.callStack.flatMap(f => f.variables).map(v => `${v.name} = ${v.value.type === 'ref' ? '→' : primitiveText(v.value)}`);
  return { variables, stdout: last.stdout };
}

describe('the program each site opens with', () => {
  it('runs in JSTutor', async () => {
    expect(outcome(await runJsTutor(jsEngine.sandboxCode))).toEqual({ variables: ['x = 1'], stdout: [] });
  });

  it('runs in JavaTutor', () => {
    const { variables, stdout } = outcome(runJava(javaEngine.sandboxCode, ''));
    expect([variables.includes('x = 1'), stdout]).toEqual([true, ['1']]);
  });

  it('runs in PyTutor', { timeout: 60_000 }, async () => {
    const pyodide = await loadNodePyodide();
    loadTracer(pyodide, getTracerCode());
    expect(outcome(runProgram(pyodide, pyEngine.sandboxCode))).toEqual({ variables: ['x = 1'], stdout: ['1'] });
  });
});
