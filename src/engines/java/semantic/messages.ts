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
 *
 * Classes are marked too (#140), since what javac calls one depends on the
 * others in the message: by its simple name, unless two of them share it,
 * then by its full one (`Main.MyList.Node`, `java.util.Stack<Integer>`).
 * An inner class (one that isn't static) is always written after its
 * enclosing class: `Main.Node`.
 */

import { classType, type ClassT, type JType, type TypeVarT } from './types';
import type { ClassSymbol, MethodSymbol } from './symbols';
import { kindWord } from './symbols';

const OPEN = '\uE000', CLOSE = '\uE001';
/** What is around text that isn't shown, but whose types are explained. */
const UNSEEN = '\uE002';
/** A type variable (T), a captured wildcard (F, a fresh type variable), an intersection (I), or a class: as a type (C), after its enclosing class's type (N), or as a symbol (S). */
const MARK = /\uE000([TFICNS]\d+)\uE001/g;

/** What each mark stands for, while a program is bound. */
const variables = new Map<string, TypeVarT>();
const intersections: ClassT[] = [];
const classes: ClassSymbol[] = [];
const classIds = new Map<ClassSymbol, number>();

/** Forget the last program's types. */
export function resetMessages(): void {
  variables.clear();
  intersections.length = 0;
  classes.length = 0;
  classIds.clear();
}

function classMark(kind: 'C' | 'N' | 'S', sym: ClassSymbol): string {
  let id = classIds.get(sym);
  if (id === undefined) classIds.set(sym, (id = classes.push(sym) - 1));
  return `${OPEN}${kind}${id}${CLOSE}`;
}

/** A class javac names as a symbol rather than as a type: `method g() in class Main.Node`, `<anonymous Main$1>`. */
export function classText(sym: ClassSymbol): string {
  return sym.isAnonymous ? `<anonymous ${sym.binaryName}>` : classMark('S', sym);
}

/** Text that isn't shown, but whose type variables are explained, in their place among the others. */
export function unseen(text: string): string {
  return text.includes(OPEN) ? UNSEEN + text.replaceAll(UNSEEN, '') + UNSEEN : '';
}

/** A type as javac writes it, for a message that `finishMessage` finishes. */
export function typeText(t: JType): string {
  switch (t.tag) {
    case 'typevar': {
      const key = `${t.captured ? 'F' : 'T'}${t.id}`;
      variables.set(key, t);
      return `${OPEN}${key}${CLOSE}`;
    }
    case 'class': {
      if (t.symbol.intersection) {
        let i = intersections.findIndex(x => x.symbol === t.symbol);
        if (i < 0) i = intersections.push(t) - 1;
        return `${OPEN}I${i}${CLOSE}`;
      }
      if (t.symbol.isAnonymous) return `<anonymous ${typeText(t.symbol.interfaces[0] ?? t.symbol.superclass!)}>`;
      const args = t.args.length ? `<${t.args.map(typeText).join(',')}>` : '';
      if (!t.symbol.isInner) return classMark('C', t.symbol) + args;
      // javac explains its own type variables before its enclosing class's.
      return `${unseen(args)}${typeText(t.outer ?? classType(t.symbol.outer!))}.${classMark('N', t.symbol)}${args}`;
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
 * its result too, though it doesn't show that (unless `types` aren't those it
 * was declared with).
 */
export function signatureText(m: MethodSymbol, types: JType[] = m.params.map(p => p.type), withResult = true): string {
  const params = types.map((t, i) => (m.varargs && i === types.length - 1 && t.tag === 'array' ? `${typeText(t.component)}...` : typeText(t)));
  const typeParams = m.typeParams.length ? `<${m.typeParams.map(typeText).join(',')}>` : '';
  return `${typeParams}${m.isConstructor ? classText(m.owner) : m.name}(${params.join(',')})${withResult ? unseen(typeText(m.returnType)) : ''}`;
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
  const vars: string[] = [], caps: string[] = [], ints: string[] = [];
  const see = (text: string) => {
    for (const [, key] of text.matchAll(MARK)) {
      const list = { T: vars, F: caps, I: ints }[key[0]];
      if (list && !list.includes(key)) list.push(key);
    }
    return text;
  };
  see(message);
  const varLines: string[] = [], capLines: string[] = [], intLines: string[] = [];
  while (varLines.length < vars.length || capLines.length < caps.length || intLines.length < ints.length) {
    if (capLines.length < caps.length) {
      const key = caps[capLines.length];
      const v = variables.get(key)!, wildcard = v.captured!;
      const lower = wildcard.kind === 'super' ? ` super: ${typeText(wildcard.bound!)}` : '';
      capLines.push(see(`    ${OPEN}${key}${CLOSE} extends ${typeText(v.bound)}${lower} from capture of ${typeText(wildcard)}`));
    } else if (varLines.length < vars.length) {
      const key = vars[varLines.length];
      const v = variables.get(key)!;
      const owner = v.owner;
      const where = !owner ? '' : 'returnType' in owner
        ? ` declared in ${owner.isConstructor ? 'constructor' : 'method'} ${signatureText(owner)}` : ` declared in ${kindWord(owner)} ${classText(owner)}`;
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
  caps.forEach((key, i) => names.set(key, `CAP#${i + 1}`));
  ints.forEach((key, i) => names.set(key, `INT#${i + 1}`));
  const clause = (keys: string[], lines: string[], one: string, many: string) =>
    (keys.length ? [`  where ${keys.map(k => names.get(k)).join(',')} ${keys.length > 1 ? many : one}:`, ...lines] : []);
  const text = [
    message,
    ...clause(vars, varLines, 'is a type-variable', 'are type-variables'),
    ...clause(caps, capLines, 'is a fresh type-variable', 'are fresh type-variables'),
    ...clause(ints, intLines, 'is an intersection type', 'are intersection types'),
  ].join('\n');
  // Classes that share a simple name with another in the message.
  const named = new Map<string, Set<ClassSymbol>>();
  for (const [, key] of text.matchAll(MARK)) {
    if (names.has(key)) continue;
    const sym = classes[Number(key.slice(1))];
    const same = named.get(sym.name);
    if (same) same.add(sym); else named.set(sym.name, new Set([sym]));
  }
  return text.replace(/\uE002[^\uE002]*\uE002/g, '').replace(MARK, (_, key: string) => names.get(key) ?? classNamed(key[0], classes[Number(key.slice(1))], named));
}

function classNamed(kind: string, sym: ClassSymbol, named: Map<string, Set<ClassSymbol>>): string {
  if (kind === 'N') return sym.name;
  if (named.get(sym.name)!.size > 1) return sym.qualifiedName;
  let text = sym.name;
  for (let c = sym; c.isInner; c = c.outer!) text = `${c.outer!.name}.${text}`;
  return text;
}
