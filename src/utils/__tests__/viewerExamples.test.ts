import { beforeEach, describe, expect, it } from 'vitest';
import { exampleSnapshots, loadExample } from '../viewerExamples';
import { packSnapshots } from '../snapshotPacking';
import { useStore } from '../../store/useStore';
import type { ExecutionSnapshot } from '../../types/snapshot';
import type { ViewerExample } from '../../types/viewer';

const STEPS: ExecutionSnapshot[] = [
  { step: 0, line: 1, callStack: [], heap: [], stdout: [] },
  { step: 1, line: 2, callStack: [], heap: [], stdout: ['hi'] },
];

const example = (rest: Partial<ViewerExample>): ViewerExample => ({ title: 't', language: 'js', code: 'let x = 1;', ...rest });

describe('exampleSnapshots (#55)', () => {
  it("reads a v3 file's packed steps and a v2 file's plain list", () => {
    const packed = JSON.parse(JSON.stringify(packSnapshots(STEPS)));
    expect(exampleSnapshots(example({ schemaVersion: 3, packedSnapshots: packed }))).toEqual(STEPS);
    expect(exampleSnapshots(example({ schemaVersion: 2, snapshots: STEPS }))).toEqual(STEPS);
    expect(exampleSnapshots(example({}))).toEqual([]);
  });

  it('throws for damaged packed steps', () => {
    expect(() => exampleSnapshots(example({ packedSnapshots: { table: [[5]] } }))).toThrow(/refers to 5/);
  });
});

describe('loadExample', () => {
  beforeEach(() => useStore.getState().reset());

  it('puts the code, input, steps and how the run ended in the store, at the first step', () => {
    useStore.setState({ currentStep: 7 });
    const error = { kind: 'exception' as const, message: 'boom', line: 2 };
    loadExample(example({ packedSnapshots: packSnapshots(STEPS), stdin: '5\n', error }));
    const state = useStore.getState();
    expect(state.code).toBe('let x = 1;');
    expect(state.stdin).toBe('5\n');
    expect(state.snapshots).toEqual(STEPS);
    expect(state.currentStep).toBe(0);
    expect(state.error).toEqual(error);
  });

  it("keeps the code and says so when the steps can't be read, instead of throwing", () => {
    loadExample(example({ code: 'kept', packedSnapshots: { table: ['not steps'] } }));
    const state = useStore.getState();
    expect(state.code).toBe('kept');
    expect(state.snapshots).toEqual([]);
    expect(state.error?.kind).toBe('error');
    expect(state.error?.message).toMatch(/couldn't be read \(The packed steps are not a list of steps\)/);
  });
});
