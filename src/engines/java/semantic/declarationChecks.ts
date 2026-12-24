/**
 * javac's checks of declarations that need no types (#111): modifiers
 * (`public private int x`, a top-level `static class`), annotations
 * (`@Overide`, `@Override` on a field), and what a record or a sealed class
 * may declare. The binder calls them and reports what they find; the
 * messages and their order of preference are javac 21's (`Check.checkFlags`,
 * `Check.validateAnnotation`, `Attr.attribClass`, `Attr.visitMethodDef`).
 */

import type * as A from '../ast/ast';
import type { ClassKind, ClassSymbol, MethodSymbol } from './symbols';
import { classText } from './messages';
import { erasure, sameType } from './types';

/** Something javac refuses: its message, and where it points. */
export interface Problem {
  message: string;
  range: A.Range;

}

// ── Modifiers ──

/** A flag javac checks: a modifier, or `interface` (an interface is implicitly abstract). */
type Flag = A.Modifier | 'interface';

/** In the order of javac's flag bits, by which it names the first of several. */
const FLAGS: Flag[] = [
  'public', 'private', 'protected', 'static', 'final', 'synchronized', 'volatile', 'transient', 'native',
  'interface', 'abstract', 'strictfp', 'default', 'sealed', 'non-sealed',
];
const ACCESS: Flag[] = ['public', 'private', 'protected'];

/** Where a declaration is: what decides which modifiers it may have. */
export interface Place {
  kind: 'field' | 'method' | 'constructor' | 'type';
  /** What kind of class a member is in, or a type is itself. */
  of: ClassKind;
  /** Inside another class. */
  nested: boolean;
}

function allowed({ kind, of, nested }: Place, flags: Set<Flag>): Flag[] {
  const inInterface = of === 'interface' || of === 'annotation';
  if (kind === 'field') return inInterface ? ['public', 'static', 'final'] : [...ACCESS, 'final', 'static', 'volatile', 'transient'];
  if (kind === 'constructor') return of === 'enum' ? ['private'] : ACCESS;
  if (kind === 'method') {
    if (inInterface) {
      return flags.has('default') || flags.has('static') || flags.has('private')
        ? ['abstract', 'private', 'static', 'public', 'strictfp', 'default'] : ['abstract', 'public'];
    }
    return [...ACCESS, 'abstract', 'static', 'synchronized', 'final', 'strictfp', ...(of === 'record' ? [] : ['native' as const])];
  }
  const ok: Flag[] = ['final', 'abstract', 'strictfp', 'interface', 'public', 'sealed', 'non-sealed', ...(nested ? [...ACCESS, 'static' as const] : [])];
  const never = of === 'enum' ? ['abstract', 'final', 'sealed', 'non-sealed'] : of === 'record' ? ['abstract'] : [];
  return ok.filter(f => !never.includes(f));
}

/** What is wrong with a declaration's modifiers together, as `Check.checkFlags` says it. */
export function modifierProblem(modifiers: A.ModifierItem[], place: Place): string | undefined {
  const flags = new Set<Flag>(modifiers.filter((m): m is A.Modifier => typeof m === 'string'));
  const isType = place.kind === 'type';
  if (isType && (place.of === 'interface' || place.of === 'annotation')) flags.add('interface');
  const ok = allowed(place, flags);
  const illegal = FLAGS.filter(f => flags.has(f) && !ok.includes(f));
  if (illegal.length) return `modifier ${illegal.join(',')} not allowed here`;
  const both = (a: Flag[], b: Flag[]): string | undefined => {
    const first = (set: Flag[]) => FLAGS.find(f => flags.has(f) && set.includes(f));
    const x = first(a), y = first(b);
    return x && y ? `illegal combination of modifiers: ${x} and ${y}` : undefined;
  };
  return (isType ? undefined : both(['abstract'], ['private', 'static', 'default']))
    ?? both(['static', 'private'], ['default'])
    ?? both(['abstract', 'interface'], ['final', 'native', 'synchronized'])
    ?? both(['public'], ['private', 'protected'])
    ?? both(['private'], ['public', 'protected'])
    ?? both(['final'], ['volatile'])
    ?? (isType ? undefined : both(['abstract', 'native'], ['strictfp']))
    ?? both(['final'], ['sealed', 'non-sealed'])
    ?? both(['sealed'], ['final', 'non-sealed']);
}

// ── Annotations ──

export type AnnotationTarget = 'type' | 'field' | 'method' | 'constructor' | 'param' | 'local';

/** Where java.lang's annotations may be written. */
const TARGETS: Record<string, AnnotationTarget[]> = {
  Override: ['method'],
  FunctionalInterface: ['type'],
  SafeVarargs: ['constructor', 'method'],
  SuppressWarnings: ['type', 'field', 'method', 'param', 'constructor', 'local'],
  Deprecated: ['type', 'field', 'method', 'param', 'constructor', 'local'],
};

/** The elements of java.lang's annotations: `value` must be given to a SuppressWarnings, the others have defaults. */
const ELEMENTS: Record<string, string[]> = { SuppressWarnings: ['value'], Deprecated: ['since', 'forRemoval'] };

/** What is wrong with what one of java.lang's annotations is given (#153): `@SuppressWarnings` with no warning named, `@Override("x")`. */
function elementProblems(a: A.Annotation, name: string): Problem[] {
  const open = a.source.indexOf('(');
  const elements = ELEMENTS[name] ?? [];
  const lines = (at: number) => a.source.slice(0, at).split('\n');
  const rangeAt = (at: number): A.Range => {
    const before = lines(at);
    return { ...a.range, start: a.range.start + at, line: a.range.line + before.length - 1, column: before.length > 1 ? before[before.length - 1].length + 1 : a.range.column + at };
  };
  const out: Problem[] = [];
  const given = new Set<string>();
  // Each `name = value`, or a value alone, which is `value`'s.
  for (const m of open < 0 ? [] : a.source.slice(0, -1).matchAll(/([(,]\s*)(?:([A-Za-z_$][\w$]*)\s*=(?!=)\s*)?((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\{[^}]*\}|[^,])+)/g)) {
    if (m.index < open) continue;
    const element = m[2] ?? 'value', at = m.index + m[1].length;
    if (!m[3].trim()) continue;
    given.add(element);
    if (!elements.includes(element)) {
      out.push({ message: `cannot find symbol\n  symbol:   method ${element}()\n  location: @interface ${name}`, range: rangeAt(at) });
    } else if (element === 'value') {
      const wrong = /^(?:(\d+)|('.*')|(true|false))\s*$/.exec(m[3]);
      if (wrong) out.push({ message: `incompatible types: ${wrong[1] ? 'int' : wrong[2] ? 'char' : 'boolean'} cannot be converted to String`, range: rangeAt(m.index + m[0].length - m[3].length) });
    }
  }
  if (elements.includes('value') && !given.has('value')) out.push({ message: `annotation @${name} is missing a default value for the element 'value'`, range: a.range });
  return out;
}

/** An annotation by its simple name (`java.lang.Override` is `Override`). */
export function annotationNamed(modifiers: A.ModifierItem[], name: string): A.Annotation | undefined {
  return modifiers.find((m): m is A.Annotation => typeof m === 'object' && m.name.replace(/^java\.lang\./, '') === name);
}

/** The annotations that aren't any annotation Java has (`known` tells the program's own and the imported), or don't go here. */
export function annotationProblems(modifiers: A.ModifierItem[], target: AnnotationTarget, location: string, known: (name: string) => boolean): Problem[] {
  const out: Problem[] = [];
  for (const a of modifiers) {
    if (typeof a !== 'object' || a.name.startsWith('@')) continue;
    const name = a.name.replace(/^java\.lang\./, '');
    const targets = Object.hasOwn(TARGETS, name) ? TARGETS[name] : undefined;
    if (targets) {
      if (!targets.includes(target)) out.push({ message: 'annotation interface not applicable to this kind of declaration', range: a.range });
      out.push(...elementProblems(a, name));
    } else if (!known(a.name)) {
      // javac points at the name, after the @.
      const range = { ...a.range, start: a.range.start + 1, column: a.range.column + 1 };
      out.push({ message: `cannot find symbol\n${location ? `  symbol:   class ${a.name}\n  location: ${location}` : `  symbol: class ${a.name}`}`, range });
    }
  }
  return out;
}

// ── Sealed classes ──

const isSealed = (c: ClassSymbol) => c.modifiers.has('sealed');

/**
 * What javac requires of a sealed class and of the classes that extend one
 * (JLS §8.1.1.2, §8.1.6). `at` is where it points at the class, its keyword.
 */
export function sealedProblems(cls: ClassSymbol, at: A.Range): Problem[] {
  const out: Problem[] = [];
  const supers = [cls.superclass?.symbol, ...cls.interfaces.map(i => i.symbol)].filter(s => s !== undefined);
  const permits = cls.decl && 'permits' in cls.decl ? cls.decl.permits : [];
  if (isSealed(cls) && cls.permitted.length === 0) out.push({ message: 'sealed class must have subclasses', range: at });
  if (isSealed(cls)) {
    cls.permitted.forEach((p, i) => {
      const extendsIt = [p.superclass?.symbol, ...p.interfaces.map(x => x.symbol)].includes(cls);
      if (!extendsIt && permits[i]) out.push({ message: `invalid permits clause\n  (subclass ${classText(p)} must extend sealed class)`, range: permits[i].range });
    });
  }
  const sealedSupers = supers.filter(isSealed);
  if (sealedSupers.length === 0) {
    if (cls.modifiers.has('non-sealed')) out.push({ message: `non-sealed modifier not allowed here\n  (class ${classText(cls)} does not have any sealed supertypes)`, range: at });
    return out;
  }
  if (cls.isLocal || cls.isAnonymous) {
    // An enum constant's body is the enum's own.
    if (!supers.some(s => s.kind === 'enum')) out.push({ message: `${cls.isAnonymous ? 'anonymous' : 'local'} classes must not extend sealed classes`, range: at });
    return out;
  }
  for (const s of sealedSupers) {
    if (!s.permitted.includes(cls)) out.push({ message: `class is not allowed to extend sealed class: ${classText(s)} (as it is not listed in its 'permits' clause)`, range: at });
  }
  if (!cls.isFinal && !isSealed(cls) && !cls.modifiers.has('non-sealed')) {
    out.push({ message: cls.isInterface ? 'sealed or non-sealed modifiers expected' : 'sealed, non-sealed or final modifiers expected', range: at });
  }
  return out;
}

// ── Records ──

/** public 0, protected 1, package 2, private 3: a higher one is stricter. */
function strictness(modifiers: Set<string>): number {
  return modifiers.has('public') ? 0 : modifiers.has('protected') ? 1 : modifiers.has('private') ? 3 : 2;
}

const ACCESS_NAMES = ['public', 'protected', 'package', 'private'];

/** What javac refuses in a record's constructor or accessor (JLS §8.10.3, §8.10.4). */
export function recordMemberProblems(m: MethodSymbol): Problem[] {
  const decl = m.decl;
  const cls = m.owner;
  if (!decl || cls.kind !== 'record') return [];
  const at = decl.nameRange;
  const components = [...cls.fields.values()].filter(f => f.recordComponent);
  if (decl.kind === 'MethodDecl') {
    const component = m.arity === 0 ? components.find(f => f.name === m.name) : undefined;
    if (!component) return [];
    const invalid = (why: string): Problem => ({ message: `invalid accessor method in record ${classText(cls)}\n  (${why})`, range: at });
    return [
      ...(m.modifiers.has('public') ? [] : [invalid('accessor method must be public')]),
      ...(sameType(m.returnType, component.type) ? [] : [invalid(`return type of accessor method ${m.name}() must match the type of record component ${component.name}`)]),
      ...(m.throws.length ? [invalid('throws clause not allowed for accessor method')] : []),
      ...(m.typeParams.length ? [invalid('accessor method must not be generic')] : []),
      ...(m.isStatic ? [invalid('accessor method must not be static')] : []),
    ];
  }
  const canonical = decl.compact || (m.arity === components.length && m.params.every((p, i) => sameType(erasure(p.type), erasure(components[i].type))));
  if (!canonical) {
    if (decl.explicitCall?.target === 'this') return [];
    return [{ message: `constructor is not canonical, so its first statement must invoke another constructor of class ${classText(cls)}`, range: at }];
  }
  const kind = decl.compact ? 'compact' : 'canonical';
  const invalid = (why: string, what = 'canonical'): Problem => ({ message: `invalid ${what} constructor in record ${classText(cls)}\n  (${why})`, range: at });
  const out: Problem[] = [];
  if (strictness(m.modifiers) > strictness(cls.modifiers)) {
    out.push(invalid(`attempting to assign stronger access privileges; was ${ACCESS_NAMES[strictness(cls.modifiers)]}`));
  }
  if (decl.explicitCall) out.push(invalid('canonical constructor must not contain explicit constructor invocation'));
  if (!decl.compact && decl.params.some((p, i) => p.name !== components[i].name)) out.push(invalid('invalid parameter names in canonical constructor'));
  if (m.typeParams.length) out.push(invalid('canonical constructor must not declare type variables'));
  if (decl.throws.length) out.push(invalid(`throws clause not allowed for ${kind} constructor`, kind));
  // javac names the constructor by its internal name here.
  if (decl.compact && returns(decl.body)) out.push({ message: 'invalid compact constructor in record <init>\n  (compact constructor must not have return statements)', range: at });
  return out;
}

/** Does a block have a `return` of its own (a lambda's or a class's inside it aside)? */
function returns(b: A.Block): boolean {
  const visit = (s: A.Stmt | undefined): boolean => {
    if (!s) return false;
    switch (s.kind) {
      case 'Return': return true;
      case 'Block': return s.statements.some(visit);
      case 'If': return visit(s.then) || visit(s.else);
      case 'While': case 'DoWhile': case 'For': case 'ForEach': case 'Labeled': case 'Synchronized': return visit(s.body);
      case 'Try': return visit(s.block) || s.catches.some(c => visit(c.body)) || visit(s.finally);
      case 'SwitchStmt': return s.body.kind === 'rules'
        ? s.body.rules.some(r => r.body.kind === 'Block' && visit(r.body)) : s.body.groups.some(g => g.statements.some(visit));
      default: return false;
    }
  };
  return visit(b);
}
