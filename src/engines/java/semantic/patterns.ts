/**
 * What patterns match (#118): whether a switch's patterns cover every value
 * of its selector (JLS §14.11.1.1), and whether one label leaves another
 * nothing to match (§14.11.1).
 */

import { asSuper, classType, erasure, isSubtype, sameType } from './types';
import type { Builtins, ClassT, JType } from './types';
import type { ClassSymbol } from './symbols';
import type { BPattern, BRecordPattern } from './bound';

const ANY: BPattern = { kind: 'any' };

/** Does a pattern match every value of a type (null aside)? A record pattern never does: a component may be null. */
function matchesAll(p: BPattern, t: JType, b: Builtins): boolean {
  return p.kind === 'any' || (p.kind === 'type' && isSubtype(erasure(t), erasure(p.type), b));
}

/** Does a pattern match everything another does, so that a label after it never matches? */
export function dominates(p: BPattern, q: BPattern, b: Builtins): boolean {
  if (p.kind === 'any') return true;
  if (q.kind === 'any') return false;
  if (p.kind === 'type') return isSubtype(erasure(q.type), erasure(p.type), b);
  return q.kind === 'record' && q.type.symbol === p.type.symbol && p.parts.length === q.parts.length
    && p.parts.every((part, i) => dominates(part.pattern, q.parts[i].pattern, b));
}

/** The record patterns inside a pattern, itself included. */
export function recordPatterns(p: BPattern | undefined): BRecordPattern[] {
  return p?.kind === 'record' ? [p, ...p.parts.flatMap(part => recordPatterns(part.pattern))] : [];
}

/**
 * Do these rows of patterns, one pattern for each type, match every
 * combination of values of the types? The first type decides: where a pattern
 * tests it further, each case of it is looked at in turn (a sealed class's
 * permitted ones, a record's components in its place), else the rows that
 * match all of it go on to the other types. `enums` are the enums whose every
 * constant has a label.
 */
export function covers(rows: BPattern[][], types: JType[], b: Builtins, enums: ClassSymbol[] = [], within: ClassSymbol[] = []): boolean {
  const [t, ...rest] = types;
  if (!t) return rows.length > 0;
  if (t.tag === 'class' && enums.includes(t.symbol)) return true;
  if (rows.length === 0 && enums.length === 0) return false;
  const all = rows.filter(r => matchesAll(r[0], t, b)).map(r => r.slice(1));
  if (covers(all, rest, b)) return true;
  if (t.tag === 'typevar') return covers(rows, [t.bound, ...rest], b, enums, within);
  if (t.tag !== 'class') return false;
  if (t.symbol.intersection) return t.symbol.intersection.some(c => covers(rows, [c, ...rest], b, enums, within));
  const { symbol } = t;
  if (symbol.modifiers.has('sealed') && symbol.isAbstract && !within.includes(symbol)) {
    return symbol.permitted.length > 0 && symbol.permitted.filter(p => mayBe(p, t)).every(p => covers(rows, [classType(p), ...rest], b, enums, [...within, symbol]));
  }
  // A record: its patterns' components in its place.
  const whole = rows.map(r => r[0]).find((p): p is BRecordPattern => p.kind === 'record' && p.type.symbol === symbol);
  if (!whole) return false;
  const expanded = rows.flatMap(([first, ...others]) => {
    if (first.kind === 'record') return first.type.symbol === symbol ? [[...first.parts.map(part => part.pattern), ...others]] : [];
    return matchesAll(first, t, b) ? [[...whole.parts.map(() => ANY), ...others]] : [];
  });
  return covers(expanded, [...whole.parts.map(part => part.type), ...rest], b);
}

/** Can a value of a type be of a class it permits? A Shape<String> is no Round where Round is a Shape<Integer>. */
function mayBe(sub: ClassSymbol, t: ClassT): boolean {
  const view = asSuper(classType(sub, sub.typeParams), t.symbol);
  if (!view || view.args.length !== t.args.length) return true;
  const known = (a: JType) => a.tag === 'class' || a.tag === 'array';
  return view.args.every((a, i) => !known(a) || !known(t.args[i]) || sameType(a, t.args[i]));
}

/**
 * A generic record named without type arguments in a pattern (`case Box(var
 * t)`), with those the matched value's type says (JLS §18.5.5): `Box<String>`
 * for a value of type Box<String>, or of an interface Box<T> implements as
 * such. An argument nothing says is its parameter's bound.
 */
export function inferRecordType(raw: ClassT, own: ClassT, from: JType): ClassT {
  const args = own.args.map((a): JType => (a.tag === 'typevar' ? erasure(a.bound) : a));
  const sources = from.tag === 'class' ? (from.symbol.intersection ?? [from]) : from.tag === 'typevar' && from.bound.tag === 'class' ? [from.bound] : [];
  for (const source of sources) {
    const view = asSuper(own, source.symbol);
    if (!view || view.args.length !== source.args.length) continue;
    view.args.forEach((a, i) => {
      const k = own.args.findIndex(o => o.tag === 'typevar' && a.tag === 'typevar' && o.id === a.id);
      if (k >= 0) args[k] = source.args[i];
    });
  }
  return { ...raw, args };
}
