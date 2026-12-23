/**
 * What a lambda's body, before it is bound, says of the methods that could
 * take it (JLS §15.27.2, §15.12.2.1, #118): `() -> { x++; }` gives no value,
 * so it is no Callable, and `() -> 5` is no Runnable. A call, `() -> f()`,
 * may be either.
 */

import type * as A from '../ast/ast';

export interface LambdaShape {
  /** It can be the body of a function without a result, and of one with a result. */
  void: boolean;
  value: boolean;
}

export function lambdaShape(ast: A.Lambda): LambdaShape {
  const { body } = ast;
  if (body.kind !== 'Block') return { void: body.kind === 'Assign' || body.kind === 'IncDec' || body.kind === 'MethodCall' || body.kind === 'NewObject', value: true };
  const returns = returnsIn(body);
  return { void: returns.every(r => !r.value), value: returns.every(r => r.value) && !completes(body) };
}

/** The statements in a statement, those of classes and lambdas it declares left out. */
function inner(s: A.Stmt): A.Stmt[] {
  switch (s.kind) {
    case 'Block': return s.statements;
    case 'If': return s.else ? [s.then, s.else] : [s.then];
    case 'While': case 'DoWhile': case 'For': case 'ForEach': case 'Labeled': case 'Synchronized': return [s.body];
    case 'SwitchStmt': return s.body.kind === 'groups' ? s.body.groups.flatMap(g => g.statements) : s.body.rules.flatMap(r => (r.body.kind === 'Block' || r.body.kind === 'Throw' ? [r.body] : []));
    case 'Try': return [s.block, ...s.catches.map(c => c.body), ...(s.finally ? [s.finally] : [])];
    default: return [];
  }
}

function returnsIn(s: A.Stmt): A.Return[] {
  return s.kind === 'Return' ? [s] : inner(s).flatMap(returnsIn);
}

/** Is there a break out of this loop or switch in it: a plain one, or one naming its label? */
function broken(s: A.Stmt, label?: string): boolean {
  if (s.kind === 'Break') return s.label === label;
  if (label === undefined && ['While', 'DoWhile', 'For', 'ForEach', 'SwitchStmt'].includes(s.kind)) return false;
  return inner(s).some(x => broken(x, label));
}
const isTrue = (e: A.Expr | undefined) => !e || (e.kind === 'Literal' && e.text === 'true');

/** Can a statement complete normally (JLS §14.22), as far as its form tells? */
function completes(s: A.Stmt): boolean {
  switch (s.kind) {
    case 'Return': case 'Throw': case 'Break': case 'Continue': case 'Yield': return false;
    case 'Block': return s.statements.every(completes);
    case 'If': return !s.else || completes(s.then) || completes(s.else);
    case 'While': return !isTrue(s.cond) || broken(s.body);
    case 'For': return !isTrue(s.cond) || broken(s.body);
    case 'DoWhile': return (completes(s.body) && !isTrue(s.cond)) || broken(s.body);
    case 'Labeled': return completes(s.body) || broken(s.body, s.label);
    case 'Synchronized': return completes(s.body);
    case 'Try': return (!s.finally || completes(s.finally)) && (completes(s.block) || s.catches.some(c => completes(c.body)));
    case 'SwitchStmt': {
      if (inner(s).some(x => broken(x))) return true;
      const labels = s.body.kind === 'groups' ? s.body.groups.map(g => g.label) : s.body.rules.map(r => r.label);
      if (!labels.some(l => l.isDefault || l.nullDefault)) return true;
      if (s.body.kind === 'groups') return s.body.groups.at(-1)!.statements.every(completes);
      return s.body.rules.some(r => (r.body.kind !== 'Throw' && (r.body.kind !== 'Block' || completes(r.body))));
    }
    default: return true;
  }
}
