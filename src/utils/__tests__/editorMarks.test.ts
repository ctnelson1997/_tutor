import { describe, expect, it } from 'vitest';
import { EditorState, type StateEffect, type TransactionSpec } from '@codemirror/state';
import { arrowField, editorMarks, errorField, setErrorLines, setStepMarks, stepField, type StepMarks } from '../editorMarks';

const CODE = 'let a = 1;\nlet b = 2;\nif (a < b) {\n  a = 3;\n}';
const NONE: StepMarks = { current: null, previous: null, condition: null };

/** An editor over CODE, with these effects. */
const editor = (...effects: StateEffect<unknown>[]) =>
  EditorState.create({ doc: CODE, extensions: editorMarks }).update({ effects }).state;

/** The marks as `line:what`, in the text's order. */
function marksOf(state: EditorState): string[] {
  const marks: [number, string][] = [];
  const line = (at: number) => state.doc.lineAt(at).number;
  state.field(arrowField).between(0, state.doc.length, (from, _to, arrow) => {
    marks.push([line(from), (arrow as unknown as { text: string }).text]);
  });
  for (const field of [stepField, errorField]) {
    state.field(field).between(0, state.doc.length, (from, to, { spec }) => {
      const what = spec.class?.replace('cm-', '') ?? `badge ${spec.widget.condition.result}`;
      marks.push([line(from), to > from ? `${what} ${state.sliceDoc(from, to)}` : what]);
    });
  }
  return marks.sort((a, b) => a[0] - b[0]).map(([at, what]) => `${at}:${what}`);
}

const after = (state: EditorState, spec: TransactionSpec) => marksOf(state.update(spec).state);
const at = (line: number) => EditorState.create({ doc: CODE }).doc.line(line);

describe('the editor marks (#24)', () => {
  it('mark the line about to run, the line that just ran and a condition\'s result', () => {
    const state = editor(setStepMarks.of({ current: { line: 3 }, previous: 2, condition: { expression: 'a < b', result: true, line: 3 } }));
    expect(marksOf(state)).toEqual(['2:✓', '2:previous-step-line', '3:▶', '3:current-step-line', '3:badge true']);
  });

  it('mark the part of the line that runs next, when the step gives it', () => {
    const state = editor(setStepMarks.of({ current: { line: 3, columnRange: { startCol: 4, endCol: 9 } }, previous: null, condition: null }));
    expect(marksOf(state)).toEqual(['3:▶', '3:current-step-highlight a < b']);
  });

  it('show one arrow for a line that runs again', () => {
    expect(marksOf(editor(setStepMarks.of({ current: { line: 3 }, previous: 3, condition: null }))).filter(m => !m.includes('-line'))).toEqual(['3:▶']);
  });

  it('leave out a line the code does not have', () => {
    expect(marksOf(editor(setStepMarks.of({ current: { line: 9 }, previous: 0, condition: null }), setErrorLines.of([7, 2])))).toEqual(['2:error-line']);
  });
});

describe('the marks between steps (#124)', () => {
  const stepping = editor(setStepMarks.of({ current: { line: 3 }, previous: 2, condition: null }));
  const arrows = (marks: string[]) => marks.filter(m => !m.includes('-line'));

  it('are gone once a step has none: after Stop Visualization, an edit, another example', () => {
    expect(after(stepping, { effects: setStepMarks.of(NONE) })).toEqual([]);
    expect(after(editor(setErrorLines.of([1, 4])), { effects: setErrorLines.of([]) })).toEqual([]);
  });

  it('stay when nothing is said about them', () => {
    expect(after(stepping, { selection: { anchor: 3 } })).toEqual(marksOf(stepping));
    expect(after(stepping, { effects: setErrorLines.of([]) })).toEqual(marksOf(stepping));
  });

  it('follow their lines through an edit', () => {
    expect(arrows(after(stepping, { changes: { from: 0, insert: '// first\n' } }))).toEqual(['3:✓', '4:▶']);
    expect(after(editor(setErrorLines.of([4])), { changes: { from: at(2).from, insert: '\n\n' } })).toEqual(['6:error-line']);
    expect(after(editor(setErrorLines.of([4])), { changes: { from: at(4).from, insert: '  ' } })).toEqual(['4:error-line']);
    const tested = editor(setStepMarks.of({ current: null, previous: null, condition: { expression: 'a < b', result: false, line: 3 } }));
    const longer = tested.update({ changes: { from: at(3).to, insert: ' // why' } }).state;
    expect(marksOf(longer)).toEqual(['3:badge false']);
    longer.field(stepField).between(0, longer.doc.length, from => expect(from).toBe(longer.doc.line(3).to));
  });

  it('go with a line deleted whole, not to the line after it', () => {
    expect(arrows(after(stepping, { changes: { from: at(2).from, to: at(3).from } }))).toEqual(['2:▶']);
    expect(after(editor(setErrorLines.of([5])), { changes: { from: at(4).to, to: at(5).to } })).toEqual([]);
  });

  it('stay on a line joined to the one above it', () => {
    expect(after(editor(setErrorLines.of([4])), { changes: { from: at(3).to, to: at(4).from } })).toEqual(['3:error-line']);
  });

  it('are the new text\'s when a program is loaded with its step', () => {
    const load = { changes: { from: 0, to: CODE.length, insert: 'one\ntwo' }, effects: setStepMarks.of({ current: { line: 2 }, previous: 1, condition: null }) };
    expect(arrows(after(stepping, load))).toEqual(['1:✓', '2:▶']);
  });
});
