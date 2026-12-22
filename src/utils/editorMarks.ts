/**
 * What the editor marks on the code (#24): the line about to run (▶) and the
 * line that just ran (✓), in the gutter and as a tint, a condition's result,
 * and the lines of an error. EditorPanel sends them as effects; between
 * effects they stay with their lines while the text around them is edited,
 * and nothing is left once an effect has none (#124).
 */
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, type DecorationSet } from '@codemirror/view';
import { RangeSet, StateEffect, StateField, type Extension, type Range, type RangeValue, type StateEffectType, type Text, type Transaction } from '@codemirror/state';
import type { ColumnRange, ConditionResult } from '../types/snapshot';

/** The marks of the step shown, by 1-based line; all null when there is none. */
export interface StepMarks {
  current: { line: number; columnRange?: ColumnRange } | null;
  previous: number | null;
  condition: ConditionResult | null;
}

export const setStepMarks = StateEffect.define<StepMarks>();
export const setErrorLines = StateEffect.define<readonly number[]>();

class ArrowMarker extends GutterMarker {
  readonly name: string;
  readonly text: string;
  readonly title: string;

  constructor(name: string, text: string, title: string) {
    super();
    this.name = name;
    this.text = text;
    this.title = title;
  }

  toDOM() {
    const el = document.createElement('span');
    el.className = `cm-step-arrow cm-step-arrow-${this.name}`;
    el.textContent = this.text;
    el.title = this.title;
    return el;
  }
}

const currentArrow = new ArrowMarker('current', '▶', 'About to execute');
const previousArrow = new ArrowMarker('prev', '✓', 'Just executed');

class ConditionWidget extends WidgetType {
  readonly condition: ConditionResult;

  constructor(condition: ConditionResult) {
    super();
    this.condition = condition;
  }

  toDOM() {
    const { result, expression } = this.condition;
    const span = document.createElement('span');
    span.className = `condition-badge condition-${result}`;
    span.textContent = String(result);
    span.title = `${expression} → ${result}`;
    return span;
  }

  eq(other: ConditionWidget) {
    return this.condition.result === other.condition.result && this.condition.expression === other.condition.expression;
  }
}

const currentLine = Decoration.line({ class: 'cm-current-step-line' });
const currentPart = Decoration.mark({ class: 'cm-current-step-highlight' });
const previousLine = Decoration.line({ class: 'cm-previous-step-line' });
const errorLine = Decoration.line({ class: 'cm-error-line' });

const lineAt = (doc: Text, line: number | null | undefined) =>
  line && line >= 1 && line <= doc.lines ? doc.line(line) : null;

function stepDecorations(doc: Text, { current, previous, condition }: StepMarks): DecorationSet {
  const marks: Range<Decoration>[] = [];
  const before = lineAt(doc, previous);
  if (before) marks.push(previousLine.range(before.from));
  const now = lineAt(doc, current?.line);
  if (now) {
    // part of a line, such as a for loop's test, or all of it
    const part = current?.columnRange;
    const [from, to] = part ? [now.from + part.startCol, Math.min(now.from + part.endCol, now.to)] : [0, 0];
    marks.push(from < to ? currentPart.range(from, to) : currentLine.range(now.from));
  }
  const tested = lineAt(doc, condition?.line);
  if (tested) marks.push(Decoration.widget({ widget: new ConditionWidget(condition!), side: 1 }).range(tested.to));
  return Decoration.set(marks, true);
}

function stepArrows(doc: Text, { current, previous }: StepMarks): RangeSet<GutterMarker> {
  const arrows: Range<GutterMarker>[] = [];
  const now = lineAt(doc, current?.line);
  const before = lineAt(doc, previous);
  if (now) arrows.push(currentArrow.range(now.from));
  if (before && before.from !== now?.from) arrows.push(previousArrow.range(before.from));
  return RangeSet.of(arrows, true);
}

function errorDecorations(doc: Text, lines: readonly number[]): DecorationSet {
  return Decoration.set(lines.flatMap(line => lineAt(doc, line) ?? []).map(line => errorLine.range(line.from)), true);
}

/**
 * The marks moved with their lines through an edit. (RangeSet.map would drop
 * a line's mark when the line above it is deleted, and move a deleted line's
 * to the next.)
 */
function follow<T extends RangeValue>(marks: RangeSet<T>, tr: Transaction): RangeSet<T> {
  if (!tr.docChanged || marks.size === 0) return marks;
  const moved: Range<T>[] = [];
  for (const mark = marks.iter(); mark.value; mark.next()) {
    const line = tr.startState.doc.lineAt(mark.from);
    let deleted = false; // its text and a line break beside it
    tr.changes.iterChangedRanges((from, to) => {
      if (from <= line.from && to >= line.to && to - from > line.length) deleted = true;
    });
    if (deleted) continue;
    if (mark.from < mark.to) {
      const [from, to] = [tr.changes.mapPos(mark.from, 1), tr.changes.mapPos(mark.to, -1)];
      if (from < to) moved.push(mark.value.range(from, to) as Range<T>);
    } else {
      const now = tr.newDoc.lineAt(tr.changes.mapPos(line.from, 1));
      moved.push(mark.value.range(mark.from === line.from ? now.from : now.to) as Range<T>);
    }
  }
  return RangeSet.of(moved, true);
}

/** Marks an effect sets anew, to none if its value has none, and which otherwise follow the text. */
function marksOf<E, T extends RangeValue>(
  type: StateEffectType<E>,
  empty: RangeSet<T>,
  make: (doc: Text, value: E) => RangeSet<T>,
  show: (field: StateField<RangeSet<T>>) => Extension,
): StateField<RangeSet<T>> {
  return StateField.define<RangeSet<T>>({
    create: () => empty,
    update(marks, tr) {
      for (const effect of tr.effects) if (effect.is(type)) return make(tr.newDoc, effect.value);
      return follow(marks, tr);
    },
    provide: show,
  });
}

const decorate = (field: StateField<DecorationSet>) => EditorView.decorations.from(field);

export const stepField = marksOf(setStepMarks, Decoration.none, stepDecorations, decorate);
export const errorField = marksOf(setErrorLines, Decoration.none, errorDecorations, decorate);
export const arrowField = marksOf(setStepMarks, RangeSet.empty as RangeSet<GutterMarker>, stepArrows,
  (field) => gutter({ class: 'cm-step-gutter', markers: (view) => view.state.field(field) }));

export const editorMarks: Extension = [stepField, errorField, arrowField];
