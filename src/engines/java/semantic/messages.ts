/**
 * Types in javac's messages (#103, #111): a type variable or an intersection
 * is only a name there, so javac says below the message what it stands for,
 *
 *     incompatible types: String cannot be converted to T
 *       where T is a type-variable:
 *         T extends Object declared in class Box
 *
 * and numbers two variables of one name (`E#1`, `E#2`). `typeText` writes a
 * type into a message with those names marked; `finishMessage` turns the
 * marks into names and adds the clauses, once the message is whole.
 */

import type { ClassT, JType, TypeVarT } from './types';
import type { MethodSymbol } from './symbols';
import { kindWord } from './symbols';

const OPEN = '\uE000', CLOSE = '\uE001';
/** What is around text that isn't shown, but whose types are explained. */
const UNSEEN = '\uE002';
const MARK = /\uE000([TI]\d+)\uE001/g;

/** What each mark stands for, while a program is bound. */
const variables = new Map<string, TypeVarT>();
const intersections: ClassT[] = [];

/** Forget the last program's types. */
export function resetMessages(): void {
  variables.clear();
  intersections.length = 0;
}

/** A type as javac writes it, for a message that `finishMessage` finishes. */
export function typeText(t: JType): string {
  switch (t.tag) {
    case 'typevar': {
      const key = `T${t.id}`;
      variables.set(key, t);
      return `${OPEN}${key}${CLOSE}`;
    }
    case 'class': {
      if (t.symbol.intersection) {
        let i = intersections.findIndex(x => x.symbol === t.symbol);
        if (i < 0) i = intersections.push(t) - 1;
        return `${OPEN}I${i}${CLOSE}`;
      }
      const own = t.args.length ? `${t.symbol.name}<${t.args.map(typeText).join(',')}>` : t.symbol.name;
      return t.outer?.args.length ? `${typeText(t.outer)}.${own}` : own;
    }
    case 'array': return `${typeText(t.component)}[]`;
    case 'wildcard': return t.kind === 'unbounded' ? '?' : `? ${t.kind} ${typeText(t.bound!)}`;
    case 'primitive': return t.name;
    case 'null': return '<null>';
    case 'void': return 'void';
    case 'dynamic': return 'Object';
    case 'error': return t.name ?? '<any>';
  }
}

/**
 * `<T>f(int,T...)`: a method or constructor in a message; `types` are its
 * parameters' as a receiver has them. javac explains the type variables of
 * its result too, though it doesn't show that.
 */
export function signatureText(m: MethodSymbol, types: JType[] = m.params.map(p => p.type)): string {
  const params = types.map((t, i) => (m.varargs && i === types.length - 1 && t.tag === 'array' ? `${typeText(t.component)}...` : typeText(t)));
  const typeParams = m.typeParams.length ? `<${m.typeParams.map(typeText).join(',')}>` : '';
  const result = typeText(m.returnType);
  return `${typeParams}${m.isConstructor ? m.owner.name : m.name}(${params.join(',')})${result.includes(OPEN) ? UNSEEN + result + UNSEEN : ''}`;
}

/** The parts of a bound or an intersection: `Number,Comparable<T>`. */
function parts(t: JType, withObject: boolean): string {
  if (t.tag !== 'class' || !t.symbol.intersection) return typeText(t);
  const components = t.symbol.intersection.map(typeText);
  return (withObject && t.symbol.intersection[0].symbol.isInterface ? ['Object', ...components] : components).join(',');
}

/** A whole message with its type variables and intersections named, and what each is below it. */
export function finishMessage(message: string): string {
  if (!message.includes(OPEN)) return message;
  // In the order they appear, those their own bounds and declarations mention after them.
  const vars: string[] = [], ints: string[] = [];
  const see = (text: string) => {
    for (const [, key] of text.matchAll(MARK)) {
      const list = key[0] === 'T' ? vars : ints;
      if (!list.includes(key)) list.push(key);
    }
    return text;
  };
  see(message);
  const varLines: string[] = [], intLines: string[] = [];
  while (varLines.length < vars.length || intLines.length < ints.length) {
    if (varLines.length < vars.length) {
      const key = vars[varLines.length];
      const v = variables.get(key)!;
      const owner = v.owner;
      const where = !owner ? '' : 'returnType' in owner
        ? ` declared in ${owner.isConstructor ? 'constructor' : 'method'} ${signatureText(owner)}` : ` declared in ${kindWord(owner)} ${owner.name}`;
      varLines.push(see(`    ${OPEN}${key}${CLOSE} extends ${parts(v.bound, false)}${where}`));
    } else {
      const key = ints[intLines.length];
      intLines.push(see(`    ${OPEN}${key}${CLOSE} extends ${parts(intersections[Number(key.slice(1))], true)}`));
    }
  }
  const names = new Map<string, string>();
  for (const key of vars) {
    const { name } = variables.get(key)!;
    const same = vars.filter(k => variables.get(k)!.name === name);
    names.set(key, same.length > 1 ? `${name}#${same.indexOf(key) + 1}` : name);
  }
  ints.forEach((key, i) => names.set(key, `INT#${i + 1}`));
  const clause = (keys: string[], lines: string[], one: string, many: string) =>
    (keys.length ? [`  where ${keys.map(k => names.get(k)).join(',')} ${keys.length > 1 ? many : one}:`, ...lines] : []);
  const text = [
    message,
    ...clause(vars, varLines, 'is a type-variable', 'are type-variables'),
    ...clause(ints, intLines, 'is an intersection type', 'are intersection types'),
  ].join('\n');
  return text.replace(/\uE002[^\uE002]*\uE002/g, '').replace(MARK, (_, key: string) => names.get(key)!);
}
