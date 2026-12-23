import { useEffect, useRef } from 'react';
import { EditorView, keymap } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { indentWithTab } from '@codemirror/commands';
import { basicSetup } from '@uiw/codemirror-extensions-basic-setup';
import { useStore } from '../store/useStore';
import { useEngine } from '../engines/useEngine';
import StdinPanel from './StdinPanel';
import { errorTitle, errorLines, moreErrorsNote } from '../utils/runError';
import { stepMarkers } from '../utils/stepMarkers';
import { fromStore, isStudentEdit } from '../utils/editorSync';
import { editorMarks, setErrorLines, setStepMarks } from '../utils/editorMarks';

// ── Static extensions (never change at runtime) ──

const staticExtensions = [
  basicSetup({ lineNumbers: true, foldGutter: true, highlightActiveLine: false, drawSelection: false  }),
  keymap.of([indentWithTab]),
  editorMarks,
  EditorView.theme({
    '&': { height: '100%', backgroundColor: '#fff' },
    '& .cm-scroller': { height: '100% !important' },
  }),
];

// ── Editor component ──

export default function EditorPanel() {
  const code = useStore((s) => s.code);
  const editCode = useStore((s) => s.editCode);
  const snapshots = useStore((s) => s.snapshots);
  const currentStep = useStore((s) => s.currentStep);
  const error = useStore((s) => s.error);
  const language = useStore((s) => s.language);
  const engine = useEngine(language);

  // Refs so the CM6 updateListener always reads current values without
  // needing to reconfigure extensions (which would destroy selection state).
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const codeRef = useRef(code);
  const editCodeRef = useRef(editCode);

  // Keep refs current every render
  codeRef.current = code;
  editCodeRef.current = editCode;

  // ── Mount / unmount the EditorView ──
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !engine) return;

    const listener = EditorView.updateListener.of((vu) => {
      if (isStudentEdit(vu.transactions)) editCodeRef.current(vu.state.doc.toString());
    });

    const state = EditorState.create({
      doc: codeRef.current,
      extensions: [...staticExtensions, engine.editorExtension(), listener],
    });

    const view = new EditorView({ state, parent: container });
    viewRef.current = view;
    (window as unknown as Record<string, unknown>).__cmView = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Re-create only when the language engine changes (once per page load).
  }, [engine]);

  // ── The step's and the error's marks ──
  // ▶ the step's line, about to run; ✓ the line that just ran (#24). A run that
  // stopped early keeps its steps; its error belongs to the last one.
  const atEnd = snapshots.length === 0 || currentStep === snapshots.length - 1;
  const marks = {
    step: { ...stepMarkers(snapshots, currentStep, error), condition: snapshots[currentStep]?.condition ?? null },
    errorLines: error && atEnd ? errorLines(error) : [],
  };
  const markEffects = () => [setStepMarks.of(marks.step), setErrorLines.of(marks.errorLines)];

  // ── Sync external value changes (example load, share link) into CM ──
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc.toString();
    if (code !== currentDoc) {
      // not the student's edit: the steps loaded with this code stay (#100),
      // and so do their marks, which the old code's text leaving takes along
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: code },
        annotations: fromStore.of(true),
        effects: markEffects(),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  // By what they are, not by which objects: marks that stay the same keep
  // following their lines while the student edits (#124).
  const marksKey = JSON.stringify(marks);
  useEffect(() => {
    viewRef.current?.dispatch({ effects: markEffects() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marksKey, engine]);

  const moreErrors = error ? moreErrorsNote(error) : '';

  return (
    <div className="d-flex flex-column h-100">
      {/* Error display */}
      {error && atEnd && (
        <div
          className={`alert ${error.kind === 'limit' ? 'alert-warning' : 'alert-danger'} m-2 py-1 px-2 mb-0`}
          role="alert"
          style={{ fontSize: '0.85rem' }}
        >
          <strong>{errorTitle(error.kind)}{error.line ? ` (line ${error.line})` : ''}:</strong>{' '}
          {/* A compile error's details (`symbol:   variable z`) keep javac's line breaks. */}
          <span style={{ whiteSpace: 'pre-wrap' }}>{error.message}</span>
          {moreErrors && <span className="ms-1 fst-italic">({moreErrors})</span>}
        </div>
      )}

      {/* Direct CM6 editor — container div fills remaining space via flexbox */}
      <div
        ref={containerRef}
        className="flex-grow-1"
        style={{ minHeight: 0 }}
      />

      {/* Standard input, for an engine whose programs read it (Java's Scanner, Python's input()) */}
      {engine?.stdin && <StdinPanel {...engine.stdin} />}
    </div>
  );
}
