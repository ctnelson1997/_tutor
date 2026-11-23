import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { fromStore, isStudentEdit } from '../editorSync';

describe('isStudentEdit (#100)', () => {
  const state = EditorState.create({ doc: 'let x = 1;' });
  const typed = state.update({ changes: { from: 10, insert: '\nx++;' } });
  const loaded = state.update({ changes: { from: 0, to: 10, insert: 'let y = 2;' }, annotations: fromStore.of(true) });
  const moved = state.update({ selection: { anchor: 3 } });

  it("is the student's typing, which ends the steps shown", () => {
    expect(isStudentEdit([typed])).toBe(true);
  });

  it("isn't the store's code copied in (an example picked), so its steps stay", () => {
    expect(isStudentEdit([loaded])).toBe(false);
  });

  it("isn't an update that changes no code, and is one when any transaction in it is typing", () => {
    expect(isStudentEdit([moved])).toBe(false);
    expect(isStudentEdit([])).toBe(false);
    expect(isStudentEdit([loaded, typed])).toBe(true);
  });
});
