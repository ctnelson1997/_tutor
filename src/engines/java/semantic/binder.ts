/**
 * Name resolution and static types (#13): binds a program's AST into the
 * bound tree (bound.ts) that the evaluator runs.
 *
 * 1. The library: stubs.ts parsed into ClassSymbols, once.
 * 2. Declarations: a ClassSymbol per class (nested ones too), then their
 *    type parameters, supertypes, fields, methods and constructors.
 * 3. Bodies: every name classified as JLS §6.5 does (a local, a field of
 *    which class, a type, a package), every expression typed, overloads
 *    chosen as JLS §15.12.2 does (strict, then loose, then variable arity;
 *    the most specific wins), and conversions made explicit (§5).
 *
 * Problems are diagnostics: `error` is what javac would reject (the program
 * doesn't run), `unsupported` a declaration JavaTutor can't run yet (also
 * before anything runs). A construct inside code that JavaTutor can't run yet
 * becomes an Unsupported node instead, so the steps before it still show.
 */

import type * as A from '../ast/ast';
import { parseAst } from '../ast/convert';
import { expr as printExpr, stmt as printStmt, type as printType } from '../ast/print';
import { MASKED_PRIMITIVES } from '../parser';
import { libraryStubs } from './stubs';
import { checkFlow, completesNormally } from './flow';
import { JDK_METHODS, JDK_OVERLOADS, JDK_REDECLARED, JDK_PACKAGES, JDK_CLASSES } from './jdkMembers';
import { ClassSymbol, FieldSymbol, MethodSymbol, LocalSymbol, kindWord, type ClassKind, type ConstValue, type LocalKind, type ParamSymbol } from './symbols';
import {
  type JType, type ClassT, type ArrayT, type PrimitiveT, type TypeVarT, type Builtins,
  primitive, classType, arrayOf, INT, LONG, BOOLEAN, CHAR, NULL, VOID, DYNAMIC, ERROR,
  isPrimitive, isNumeric, isIntegral, isReference, isLoose, unboxedType, primitiveOf, erasedSimpleName,
  erasure, sameType, substitute, typeArgMap, asSuper, directSupertypes, readType, isSubtype, invocable, assignable,
  castable, contains, unaryPromote, binaryPromote, widensTo, BOX_OF,
  extendsInterface, upward,
} from './types';
import { lambdaShape } from './lambdaShapes';
import { covers, dominates, inferRecordType } from './patterns';
import type * as B from './bound';
import { typeText, classText, signatureText, finishMessage, resetMessages, unseen } from './messages';
import {
  modifierProblem, annotationProblems, annotationNamed, sealedProblems, recordMemberProblems,
  type AnnotationTarget, type Place, type Problem,
} from './declarationChecks';
import { LIST_LIKE, SET_LIKE, MAP_LIKE } from '../stdlib/classNames';
import { integerLiteralValue, floatingLiteralValue, stringLiteralValue, charLiteralValue, textBlockValue } from '../literals';
import { binaryOperation, unaryOperation, castPrimitive, doubleToString, floatToString } from '../numeric';
import type { JavaPrimitive, JavaPrimitiveType } from '../types';

export interface Diagnostic {
  kind: 'error' | 'unsupported';
  message: string;
  range: A.Range;
  /** For `unsupported`: the construct, and whether its message is singular ("isn't supported"). */
  construct?: string;
  singular?: boolean;

  /** An error javac simplified (one method's argument mismatch as the argument's own error): its listing then ends with a note. */
  simplified?: boolean;
  /** A flow check's error javac makes while attributing (a lambda missing its return value): a type error, which stops flow analysis (#74). */
  attribution?: boolean;
  /** An error javac finds while declaring classes, before it checks any code (#111). */
  stage?: Stage;
  /** One it finds analyzing the flow, though the binder can tell (a switch that doesn't cover every value). */
  inFlow?: boolean;
  /** Where it comes among the others, if not where it points (a method's `@Override` is checked after the method). */
  order?: number;
}

/**
 * The steps javac declares classes in, which order its errors (#111): it
 * enters every class (duplicates, modifiers), then completes each one, its
 * header (supertypes, type parameters) and its members' types, then the
 * annotations. Code comes after all of them (`javacOrder`).
 */
interface Stage {
  part: 'enter' | 'header' | 'members' | 'annotation';
  cls?: ClassSymbol;
}

export interface BindResult {
  program: B.BProgram;
  diagnostics: Diagnostic[];
  /** The program does what javac warns of as unchecked (a raw type used as a generic one, #74): its listing ends with javac's notes. */
  unchecked?: boolean;
}

// ── Packages and the library ──

/** Packages a program can name; their classes come from the stubs. */
const LIBRARY_PACKAGES = ['java.lang', 'java.util', 'java.io', 'java.util.function', 'java.util.stream', 'java.util.regex'];
const PACKAGE_PREFIXES = new Set(['java', ...LIBRARY_PACKAGES]);

export interface Library {
  packages: Map<string, Map<string, ClassSymbol>>;
  builtins: Builtins;
  /** A library class by simple name, from any package (java.lang first). */
  byName(name: string): ClassSymbol | undefined;
}

let cachedLibrary: Library | undefined;

/** The library's ClassSymbols, built from the stubs the first time. */
export function library(): Library {
  if (cachedLibrary) return cachedLibrary;
  const packages = new Map<string, Map<string, ClassSymbol>>();
  const parsed = libraryStubs().map(({ packageName, source }) => ({ packageName, unit: parseAst(source) }));
  const byName = (name: string): ClassSymbol | undefined => {
    for (const p of LIBRARY_PACKAGES) {
      const found = packages.get(p)?.get(name);
      if (found) return found;
    }
    return undefined;
  };
  // Builtins resolve lazily, since the type system needs them while the library itself is being declared.
  const builtins: Builtins = {
    get object() { return byName('Object')!; },
    get string() { return byName('String')!; },
    get cloneable() { return byName('Cloneable')!; },
    get serializable() { return byName('Serializable')!; },
    box: p => byName(BOX_OF[p])!,
  };
  const lib: Library = { packages, builtins, byName };
  const declarer = new Declarer(lib, [], true);
  for (const { packageName, unit } of parsed) {
    const classes = new Map<string, ClassSymbol>();
    packages.set(packageName, classes);
    for (const t of unit.types) {
      if (t.kind !== 'Unsupported') classes.set(t.name, declarer.enter(t, packageName, undefined));
    }
  }
  for (const { packageName } of parsed) for (const sym of packages.get(packageName)!.values()) declarer.resolveHeaders(sym, { packageName });
  for (const { packageName } of parsed) for (const sym of packages.get(packageName)!.values()) declarer.resolveMembers(sym, { packageName });
  cachedLibrary = lib;
  return lib;
}

// ── Where a type name is looked up ──

interface Imports {
  /** `import java.util.List;`: simple name → class. */
  single: Map<string, ClassSymbol>;
  /** `import java.util.*;`: packages. */
  onDemand: string[];
  /** `import java.util.concurrent.ExecutorService;`, a class the stubs lack: simple name → package. */
  gaps: Map<string, string>;
}

interface TypeContext {
  cls?: ClassSymbol;
  method?: MethodSymbol;
  /** For a library stub: its package, whose classes come first. */
  packageName?: string;
  imports?: Imports;
  /** The blocks around the type, for the local classes in scope there (#16). */
  scope?: Scope;
  /** For a class's header: the class around it, where javac looks (and says it looked), if any (#111). */
  headerOf?: ClassSymbol;
}

let nextTypeVarId = 1;

/** Builds ClassSymbols from declarations: the library's (from the stubs) and the program's. */
class Declarer {
  readonly lib: Library;
  readonly diagnostics: Diagnostic[];
  readonly isLibrary: boolean;
  /** The program's top-level classes, by name. */
  readonly topLevel = new Map<string, ClassSymbol>();
  /** Every class the program declares, local and anonymous ones as they are reached. */
  readonly programClasses: ClassSymbol[] = [];
  /** The library classes the program names. */
  readonly libraryClassesNamed = new Set<ClassSymbol>();
  /** The program's source, for where javac points (a class's keyword). */
  source = '';
  /** Classes javac refuses as duplicates (#74): not entered, nor bound. */
  readonly duplicates = new Set<ClassSymbol>();
  /** Declaring the program's classes, before any code is bound: errors get their stage. */
  staging = false;
  private stage?: Stage;
  /** Parameterized types as written, whose arguments are checked against their bounds once every class is declared (#111). */
  readonly boundChecks: { type: ClassT; args: A.TypeNode[] }[] = [];

  constructor(lib: Library, diagnostics: Diagnostic[], isLibrary: boolean) {
    this.lib = lib;
    this.diagnostics = diagnostics;
    this.isLibrary = isLibrary;
  }

  private enterStage(part: Stage['part'], cls?: ClassSymbol): void {
    this.stage = this.staging ? { part, cls } : undefined;
  }

  beginDeclaring(): void {
    this.staging = true;
    this.enterStage('enter');
  }

  /** Declaring is over: later errors are the code's. */
  doneDeclaring(): void {
    this.staging = false;
    this.stage = undefined;
  }

  report(p: Problem, stage = this.stage): void {
    this.diagnostics.push({ kind: 'error', message: p.message, range: p.range, ...(stage ? { stage } : {}) });
  }

  /** A declaration's modifiers that don't go there or don't go together (#111). */
  private checkModifiers(decl: { modifiers: A.ModifierItem[] }, place: Place, at: A.Range[]): void {
    if (this.isLibrary || !decl.modifiers.some(m => typeof m === 'string')) return;
    const problem = modifierProblem(decl.modifiers, place);
    if (problem) for (const range of at) this.error(problem, range);
  }

  /** Annotations that don't exist or don't go there (#111). */
  checkAnnotations(modifiers: A.ModifierItem[], target: AnnotationTarget, cls: ClassSymbol | undefined, ctx: TypeContext): void {
    if (this.isLibrary) return;
    const known = (name: string) => this.findType(name.split('.')[0], ctx) !== undefined || isLibraryGap(name.split('.'), ctx.imports);
    const stage: Stage | undefined = this.staging ? { part: 'annotation' } : undefined;
    for (const p of annotationProblems(modifiers, target, cls ? `${kindOf(cls)} ${classText(cls)}` : '', known)) this.report(p, stage);
  }

  /**
   * The class whose name a nested or local class can't take (JLS §8.1, §8.5,
   * §14.3): one around it, a member of the same class, or a local class in
   * scope that the same method declares. Any other class may share its name
   * (#140).
   */
  private sameNamed(sym: ClassSymbol, scope: Scope | undefined): ClassSymbol | undefined {
    for (let s = scope; s && s.boundary?.kind !== 'class'; s = s.parent) {
      const local = s.types.get(sym.name);
      if (local) return local;
    }
    for (let c = sym.outer; c; c = c.outer) if (c.name === sym.name) return c;
    return scope ? undefined : sym.outer?.memberTypes.get(sym.name);
  }

  /** `scope` is where a local class is declared. */
  enter(decl: A.TypeDecl, packageName: string, outer: ClassSymbol | undefined, scope?: Scope): ClassSymbol {
    const kind: ClassKind = decl.kind === 'ClassDecl' ? 'class' : decl.kind === 'InterfaceDecl' ? 'interface'
      : decl.kind === 'EnumDecl' ? 'enum' : decl.kind === 'RecordDecl' ? 'record' : 'annotation';
    const sym = new ClassSymbol(decl.name, kind, packageName, this.isLibrary, outer);
    sym.decl = decl;
    for (const m of decl.modifiers) if (typeof m === 'string') sym.modifiers.add(m);
    // Members of an interface are implicitly static, and so are nested enums, records and interfaces.
    if (outer?.isInterface || (outer && kind !== 'class')) sym.modifiers.add('static');
    if (!this.isLibrary) {
      const other = this.sameNamed(sym, scope);
      if (other || (!outer && this.topLevel.has(decl.name))) {
        this.error(other ? `${kindWord(other)} ${classText(other)} is already defined in ${placeOf(other)}` : `duplicate class: ${decl.name}`, classKeywordRange(decl, this.source));
        this.duplicates.add(sym);
        // javac doesn't look inside it.
        return sym;
      }
      this.programClasses.push(sym);
      if (!scope) this.checkModifiers(decl, { kind: 'type', of: kind, nested: outer !== undefined }, [classKeywordRange(decl, this.source)]);
    }
    if (decl.kind !== 'AnnotationTypeDecl') {
      for (const m of decl.members) {
        if (m.kind === 'ClassDecl' || m.kind === 'InterfaceDecl' || m.kind === 'EnumDecl' || m.kind === 'RecordDecl' || m.kind === 'AnnotationTypeDecl') {
          const member = this.enter(m, packageName, sym);
          if (!this.duplicates.has(member)) sym.memberTypes.set(m.name, member);
        }
      }
    }
    return sym;
  }

  unsupported(construct: string, range: A.Range, singular = false): void {
    this.diagnostics.push({ kind: 'unsupported', construct, singular, range, message: `${construct} ${singular ? "isn't" : "aren't"} supported in JavaTutor yet` });
  }

  error(message: string, range: A.Range): void {
    this.report({ message, range });
  }

  /** Type parameters and supertypes of a class and its member classes. */
  resolveHeaders(sym: ClassSymbol, where: TypeContext): void {
    const decl = sym.decl!;
    const ctx: TypeContext = { ...where, cls: sym, headerOf: sym };
    this.enterStage('header', sym);
    if ('typeParams' in decl) sym.typeParams = this.typeVars(decl.typeParams, sym);
    const object = this.lib.builtins.object;
    if (decl.kind === 'ClassDecl') {
      if (decl.superclass) {
        const sup = this.resolveType(decl.superclass, ctx);
        if (sup.tag === 'dynamic') {
          this.unsupported(`Inheritance (class ${decl.name} extends ${decl.superclass.parts[decl.superclass.parts.length - 1].name})`, decl.superclass.range, true);
          sym.superclass = classType(object);
        } else if (sup.tag === 'class') {
          const name = decl.superclass.parts[decl.superclass.parts.length - 1].name;
          if (sup.symbol.isInterface) {
            this.error('no interface expected here', decl.superclass.range);
            sym.superclass = classType(object);
          } else if (!this.isLibrary && (sup.symbol === this.lib.byName('Enum') || sup.symbol === this.lib.byName('Record') || sup.symbol.hasConstantBodies)) {
            // (Said of the class once its code is looked at: `checkClass`.)
            sym.badSuper = sup.symbol;
            sym.superclass = classType(object);
          } else if (!this.isLibrary && sup.symbol.isFinal) {
            this.error(`cannot inherit from final ${classText(sup.symbol)}`, decl.superclass.range);
            if (sup.symbol.kind === 'enum') sym.badSuper = sup.symbol;
            sym.superclass = classType(object);
          } else if (!this.isLibrary && !isExtensible(sup.symbol)) {
            this.unsupported(`Inheritance (class ${decl.name} extends ${name})`, decl.superclass.range, true);
            sym.superclass = classType(object);
          } else {
            sym.superclass = sup;
          }
        }
      } else if (sym !== object) {
        sym.superclass = classType(object);
      }
      sym.interfaces = this.interfaceTypes(decl.interfaces, ctx);
    } else if (decl.kind === 'InterfaceDecl') {
      sym.interfaces = this.interfaceTypes(decl.extends, ctx);
    } else if (decl.kind === 'EnumDecl') {
      // enum E is a final class E extends Enum<E> (JLS §8.9).
      sym.superclass = classType(this.lib.byName('Enum')!, [classType(sym)]);
      sym.interfaces = this.interfaceTypes(decl.interfaces, ctx);
    } else if (decl.kind === 'RecordDecl') {
      sym.superclass = classType(this.lib.byName('Record')!);
      sym.interfaces = this.interfaceTypes(decl.interfaces, ctx);
    } else if (!this.isLibrary) {
      this.unsupported('Annotation types (@interface)', decl.range);
      sym.superclass = classType(object);
    }
    if ('permits' in decl) {
      for (const p of decl.permits) {
        const t = this.resolveType(p, ctx);
        if (t.tag === 'class') sym.permitted.push(t.symbol);
      }
    }
    // javac looks at the bounds of a class's type parameters after its supertypes.
    if ('typeParams' in decl) this.resolveBounds(decl.typeParams, sym.typeParams, ctx);
    for (const m of sym.memberTypes.values()) this.resolveHeaders(m, where);
  }

  /** A sealed class without a permits clause permits the classes of its file that extend it (JLS §8.1.6). */
  permitSubclasses(): void {
    const all = this.programClasses;
    for (const c of all) {
      if (!c.modifiers.has('sealed') || (c.decl && 'permits' in c.decl && c.decl.permits.length)) continue;
      c.permitted = all.filter(x => x.superclass?.symbol === c || x.interfaces.some(i => i.symbol === c));
    }
  }

  /** The interfaces a class implements (or an interface extends); a class there is javac's error. */
  private interfaceTypes(list: A.ClassType[], ctx: TypeContext): ClassT[] {
    const out: ClassT[] = [];
    for (const node of list) {
      const t = this.resolveType(node, ctx);
      if (t.tag === 'dynamic' && ctx.cls) ctx.cls.extendsGap = true;
      if (t.tag !== 'class') continue;
      if (!t.symbol.isInterface) this.error('interface expected here', node.range);
      else out.push(t);
    }
    return out;
  }

  /**
   * A class that is (indirectly) its own superclass, or its own superinterface,
   * is javac's "cyclic inheritance" error; the cycle is cut so binding can go on.
   */
  checkCycles(classes: Iterable<ClassSymbol>): void {
    const object = this.lib.builtins.object;
    for (const sym of classes) {
      const seen = new Set<ClassSymbol>([sym]);
      for (let c = sym.superclass?.symbol; c && !c.isLibrary; c = c.superclass?.symbol) {
        if (!seen.has(c)) { seen.add(c); continue; }
        this.error(`cyclic inheritance involving ${classText(c)}`, sym.decl!.range);
        sym.superclass = classType(object);
        break;
      }
      const reaches = (from: ClassSymbol, visited: Set<ClassSymbol>): boolean =>
        from.interfaces.some(i => i.symbol === sym || (!visited.has(i.symbol) && (visited.add(i.symbol), reaches(i.symbol, visited))));
      if (sym.isInterface && reaches(sym, new Set())) {
        this.error(`cyclic inheritance involving ${classText(sym)}`, sym.decl!.range);
        sym.interfaces = [];
      }
    }
  }

  private readonly intersections: ClassT[] = [];

  /** The intersection of these types, a class first: the same symbol each time, so equal intersections are the same type. */
  intersection(components: ClassT[]): ClassT {
    const ordered = [...components.filter(c => !c.symbol.isInterface), ...components.filter(c => c.symbol.isInterface)];
    const known = this.intersections.find(t => t.symbol.intersection!.length === ordered.length && t.symbol.intersection!.every((c, i) => sameType(c, ordered[i])));
    if (known) return known;
    const symbol = new ClassSymbol(`INT#${this.intersections.length + 1}`, 'class', '', false);
    symbol.intersection = ordered;
    const classFirst = !ordered[0].symbol.isInterface;
    symbol.superclass = classFirst ? ordered[0] : classType(this.lib.builtins.object);
    symbol.interfaces = classFirst ? ordered.slice(1) : ordered;
    const type = classType(symbol);
    this.intersections.push(type);
    return type;
  }

  /** A class's or method's type parameters, their bounds still to be resolved. */
  private typeVars(params: A.TypeParam[], owner: ClassSymbol | MethodSymbol): TypeVarT[] {
    return params.map(p => ({ tag: 'typevar' as const, name: p.name, bound: classType(this.lib.builtins.object) as JType, id: nextTypeVarId++, owner }));
  }

  /** Type parameters' bounds, which may mention the parameters themselves (T extends Comparable<T>). */
  private resolveBounds(params: A.TypeParam[], vars: TypeVarT[], ctx: TypeContext): void {
    const scoped: TypeContext = { ...ctx, method: ctx.method };
    const extra = new Map(vars.map(v => [v.name, v]));
    params.forEach((p, i) => {
      const bounds = p.bounds.map(b => this.resolveType(b, scoped, extra));
      const classes = bounds.filter((b): b is ClassT => b.tag === 'class');
      // `T extends Number & Comparable<T>` has the members of both (#103).
      if (bounds.length) vars[i].bound = classes.length > 1 ? this.intersection(classes) : bounds[0];
    });
  }

  /** Fields, methods and constructors of a class and its member classes. */
  resolveMembers(sym: ClassSymbol, where: TypeContext): void {
    const decl = sym.decl!;
    const ctx: TypeContext = { ...where, cls: sym };
    if (decl.kind === 'AnnotationTypeDecl') return;
    this.enterStage('members', sym);
    this.checkAnnotations(decl.modifiers, 'type', sym.isLocal ? undefined : sym.outer, ctx);
    // A record's components are its fields, first (#16).
    const components: FieldSymbol[] = [];
    if (decl.kind === 'RecordDecl') {
      for (const p of decl.components) {
        let t = this.resolveType(p.type, ctx);
        for (let i = 0; i < p.dims; i++) t = arrayOf(t);
        if (p.varargs) t = arrayOf(t);
        if (!this.isLibrary && sym.fields.has(p.name)) {
          // javac refuses the component, then the accessor it would generate for it.
          const name = { ...p.range, start: p.range.end - p.name.length, line: p.range.endLine, column: p.range.endColumn - p.name.length + 1 };
          this.error(`record component ${p.name} is already defined in record ${classText(sym)}`, name);
          this.error(`method ${p.name}() is already defined in record ${classText(sym)}`, decl.components[0].range);
        }
        const field = new FieldSymbol(p.name, sym, t, false, true);
        field.recordComponent = true;
        field.hidden = 'private';
        sym.fields.set(p.name, field);
        components.push(field);
      }
    }
    // An enum's constants are its first static fields.
    if (decl.kind === 'EnumDecl') {
      decl.constants.forEach((c, i) => {
        const field = new FieldSymbol(c.name, sym, classType(sym), true, true);
        field.enumOrdinal = i;
        sym.fields.set(c.name, field);
      });
    }
    for (const m of decl.members) {

      if (m.kind === 'FieldDecl') {
        const isStatic = sym.isInterface || m.modifiers.includes('static');
        const isFinal = sym.isInterface || m.modifiers.includes('final');
        this.checkAnnotations(m.modifiers, 'field', sym, ctx);
        const base = this.resolveType(m.type, ctx);
        this.checkModifiers(m, { kind: 'field', of: sym.kind, nested: true }, m.declarators.map(d => d.range));
        if (isStatic && !sym.isInterface) this.checkStaticTypeVar(sym, base, m.type.range);
        for (const d of m.declarators) {
          let t = base;
          for (let i = 0; i < d.dims; i++) t = arrayOf(t);
          // Two fields of one name: javac's error, and the first one stays (#72).
          if (!this.isLibrary && sym.fields.has(d.name)) {
            this.error(`variable ${d.name} is already defined in ${kindWord(sym)} ${classText(sym)}`, d.range);
            continue;
          }
          const field = new FieldSymbol(d.name, sym, t, isStatic, isFinal, d);
          if (m.modifiers.includes('private')) field.hidden = 'private';
          else if (this.isLibrary && !sym.isInterface && !m.modifiers.includes('public')) field.hidden = 'package';
          sym.fields.set(d.name, field);
        }
      } else if (m.kind === 'MethodDecl') {
        this.checkModifiers(m, { kind: 'method', of: sym.kind, nested: true }, [m.nameRange]);
        this.checkAnnotations(m.modifiers, 'method', sym, ctx);
        for (const p of m.params) this.checkAnnotations(p.modifiers, 'param', sym, ctx);
        const method = this.method(sym, m, ctx);
        if (!this.isLibrary && !this.checkMethodDecl(sym, method, m)) continue;
        sym.addMethod(method);
      } else if (m.kind === 'ConstructorDecl') {
        this.checkModifiers(m, { kind: 'constructor', of: sym.kind, nested: true }, [m.nameRange]);
        this.checkAnnotations(m.modifiers, 'constructor', sym, ctx);
        for (const p of m.params) this.checkAnnotations(p.modifiers, 'param', sym, ctx);
        const ctor = this.constructor_(sym, m, ctx);
        if (!this.isLibrary && sym.constructors.some(c => sameParams(c, ctor))) {
          this.error(alreadyDefined(ctor, sym.constructors), m.nameRange);
          continue;
        }
        sym.constructors.push(ctor);
      }
    }
    // A class without a constructor gets the default one (an enum's is private).
    if (!sym.isInterface && sym.constructors.length === 0 && (decl.kind === 'ClassDecl' || decl.kind === 'EnumDecl')) {
      const ctor = new MethodSymbol('<init>', sym, VOID, true);
      ctor.modifiers.add(decl.kind === 'EnumDecl' ? 'private' : 'public');
      sym.constructors.push(ctor);
    }
    if (decl.kind === 'EnumDecl' && !this.isLibrary) this.enumMembers(sym);
    if (decl.kind === 'RecordDecl') this.recordMembers(sym, components);
    // An inner class's objects hold their enclosing instance.
    if (!this.isLibrary && sym.isInner && !sym.outerField) {
      sym.outerField = new FieldSymbol(sym.outerFieldName, sym, classType(sym.outer!, sym.outer!.typeParams), false, true);
      sym.fields.set(sym.outerField.name, sym.outerField);
    }
    for (const m of sym.memberTypes.values()) this.resolveMembers(m, where);
  }

  /**
   * javac's checks of a method's declaration (#72): another method with its
   * signature, a body where there must be none (abstract) or none where
   * there must be one, a static method using the class's type variables.
   * False when it is a duplicate, which isn't declared.
   */
  private checkMethodDecl(sym: ClassSymbol, method: MethodSymbol, m: A.MethodDecl): boolean {
    if ((sym.methods.get(method.name) ?? []).some(x => sameParams(x, method))) {
      this.error(alreadyDefined(method, sym.methods.get(method.name)!), m.nameRange);
      return false;
    }
    const mods = method.modifiers;
    const concrete = mods.has('default') || mods.has('static') || mods.has('private');
    // javac looks at the body with the code.
    const body = (message: string, range = m.nameRange) => this.diagnostics.push({ kind: 'error', message, range });
    if (sym.isInterface && m.body && !concrete) body('interface abstract methods cannot have body', m.body.range);
    else if (!m.body && (sym.isInterface ? concrete : !mods.has('abstract') && !mods.has('native'))) body('missing method body, or declare abstract');
    else if (!sym.isInterface && m.body && mods.has('abstract')) body('abstract methods cannot have a body');
    if (mods.has('static') && sym.typeParams.length > 0) {
      this.checkStaticTypeVar(sym, method.returnType, m.result.range);
      m.params.forEach((p, i) => this.checkStaticTypeVar(sym, method.params[i].type, p.type.range));
    }
    return true;
  }

  /** A static member's type that names one of its class's type variables: javac's error (#72). */
  private checkStaticTypeVar(sym: ClassSymbol, t: JType, range: A.Range): void {
    if (this.isLibrary) return;
    const find = (x: JType): TypeVarT | undefined => {
      if (x.tag === 'typevar') return sym.typeParams.find(v => v.id === x.id);
      if (x.tag === 'array') return find(x.component);
      if (x.tag === 'class') for (const a of x.args) { const f = find(a); if (f) return f; }
      if (x.tag === 'wildcard' && x.bound) return find(x.bound);
      return undefined;
    };
    const v = find(t);
    if (v) this.error(`non-static type variable ${v.name} cannot be referenced from a static context`, range);
  }

  /** An enum's implicit `values()` and `valueOf(String)` (JLS §8.9.3). */
  private enumMembers(sym: ClassSymbol): void {
    const self = classType(sym);
    const values = new MethodSymbol('values', sym, arrayOf(self), false);
    values.modifiers.add('public').add('static');
    values.synthetic = 'values';
    const valueOf = new MethodSymbol('valueOf', sym, self, false);
    valueOf.modifiers.add('public').add('static');
    valueOf.params = [{ name: 'name', type: classType(this.lib.builtins.string) }];
    valueOf.synthetic = 'valueOf';
    sym.addMethod(values);
    sym.addMethod(valueOf);
  }

  /**
   * A record's implicit members (JLS §8.10.3): an accessor per component,
   * `equals`, `hashCode` and `toString`, and the canonical constructor, each
   * unless the record declares it. A compact constructor takes the
   * components as its parameters.
   */
  private recordMembers(sym: ClassSymbol, components: FieldSymbol[]): void {
    for (const f of components) {
      if ((sym.methods.get(f.name) ?? []).some(m => m.arity === 0)) continue;
      const accessor = new MethodSymbol(f.name, sym, f.type, false);
      accessor.modifiers.add('public');
      accessor.synthetic = 'accessor';
      accessor.components = [f];
      sym.addMethod(accessor);
    }
    const object = classType(this.lib.builtins.object);
    const generated: [string, JType, ParamSymbol[], 'recordEquals' | 'recordHashCode' | 'recordToString'][] = [
      ['equals', primitive('boolean'), [{ name: 'o', type: object }], 'recordEquals'],
      ['hashCode', primitive('int'), [], 'recordHashCode'],
      ['toString', classType(this.lib.builtins.string), [], 'recordToString'],
    ];
    for (const [name, result, params, kind] of generated) {
      const declared = (sym.methods.get(name) ?? []).some(m => m.arity === params.length && m.params.every((p, i) => sameType(erasure(p.type), erasure(params[i].type))));
      if (declared) continue;
      const m = new MethodSymbol(name, sym, result, false);
      m.modifiers.add('public');
      m.params = params;
      m.synthetic = kind;
      m.components = components;
      sym.addMethod(m);
    }
    const compact = sym.constructors.find(c => c.decl?.kind === 'ConstructorDecl' && c.decl.compact);
    if (compact) {
      compact.params = components.map(f => ({ name: f.name, type: f.type }));
      compact.components = components;
      return;
    }
    const canonical = sym.constructors.some(c => c.arity === components.length && c.params.every((p, i) => sameType(erasure(p.type), erasure(components[i].type))));
    if (canonical) return;
    const ctor = new MethodSymbol('<init>', sym, VOID, true);
    ctor.modifiers.add('public');
    ctor.params = components.map(f => ({ name: f.name, type: f.type }));
    ctor.synthetic = 'canonical';
    ctor.components = components;
    sym.constructors.push(ctor);
  }

  private method(sym: ClassSymbol, m: A.MethodDecl, ctx: TypeContext): MethodSymbol {
    const method = new MethodSymbol(m.name, sym, VOID, false, m);

    for (const mod of m.modifiers) if (typeof mod === 'string') method.modifiers.add(mod);
    if (sym.isInterface && !method.modifiers.has('static') && !method.modifiers.has('private') && !method.modifiers.has('default')) method.modifiers.add('abstract');
    const mctx: TypeContext = { ...ctx, method };
    method.typeParams = this.typeVars(m.typeParams, method);
    this.resolveBounds(m.typeParams, method.typeParams, mctx);
    this.params(method, m.params, mctx);
    let result = this.resolveType(m.result, mctx);
    for (let i = 0; i < m.dims; i++) result = arrayOf(result);
    method.returnType = result;
    method.throws = m.throws.map(t => this.resolveType(t, mctx));
    return method;
  }

  private constructor_(sym: ClassSymbol, c: A.ConstructorDecl, ctx: TypeContext): MethodSymbol {
    const ctor = new MethodSymbol('<init>', sym, VOID, true, c);
    for (const mod of c.modifiers) if (typeof mod === 'string') ctor.modifiers.add(mod);
    const mctx: TypeContext = { ...ctx, method: ctor };
    ctor.typeParams = this.typeVars(c.typeParams, ctor);
    this.resolveBounds(c.typeParams, ctor.typeParams, mctx);
    this.params(ctor, c.params, mctx);
    ctor.throws = c.throws.map(t => this.resolveType(t, mctx));
    return ctor;
  }

  private params(method: MethodSymbol, params: A.Param[], ctx: TypeContext): void {
    method.params = params.map(p => {
      let t = this.resolveType(p.type, ctx);
      for (let i = 0; i < p.dims; i++) t = arrayOf(t);
      if (p.varargs) t = arrayOf(t);
      return { name: p.name, type: t };
    });
    method.varargs = params.length > 0 && params[params.length - 1].varargs;
  }

  // ── Type names ──

  /** A type as declared. Unknown names are reported (once) and become the error type. */
  resolveType(t: A.TypeNode, ctx: TypeContext, extraVars?: Map<string, TypeVarT>): JType {
    switch (t.kind) {
      case 'PrimitiveType': return primitive(t.name);
      case 'VoidType': return VOID;
      case 'VarType': return DYNAMIC;
      case 'ArrayType': return arrayOf(this.resolveType(t.component, ctx, extraVars));
      case 'Wildcard':
        return t.bound
          ? { tag: 'wildcard', kind: t.bound.kind, bound: this.resolveType(t.bound.type, ctx, extraVars) }
          : { tag: 'wildcard', kind: 'unbounded' };
      case 'ClassType': {
        if (!this.isLibrary && t.parts.length === 1) {
          // `var` is no type's name (JLS §14.4.1): only a local's type is inferred (#74).
          if (t.parts[0].name === 'var') {
            this.error("'var' is not allowed here", t.range);
            return ERROR;
          }
          // A primitive type argument (List<int>), masked so that it parses (parser.ts): javac's error, and its box meanwhile.
          const primitiveName = MASKED_PRIMITIVES.get(t.parts[0].name);
          if (primitiveName) {
            this.error(`unexpected type\n  required: reference\n  found:    ${primitiveName}`, t.range);
            return classType(this.lib.builtins.box(primitiveName as A.PrimitiveName));
          }
        }
        const resolved = this.resolveClassType(t, ctx, extraVars);
        if (resolved) return resolved;
        // A class the JDK has and JavaTutor lacks (Thread, LocalDate, …): what uses it is reported when it runs.
        if (isLibraryGap(t.parts.map(p => p.name), ctx.imports)) return { tag: 'dynamic', gap: t.parts[t.parts.length - 1].name };
        this.noSuchClass(t, ctx);
        return { tag: 'error', name: t.parts.map(p => p.name).join('.') };
      }
    }
  }

  /**
   * javac's "cannot find symbol": what, and where it looked. A class without
   * a name (an anonymous one) is no location, and neither is `this` (#116).
   */
  notFound(symbol: string, location: ClassSymbol | string | undefined, range: A.Range): void {
    const where = typeof location === 'object' ? classLocation(location) : location;
    this.error(`cannot find symbol\n${where ? `  symbol:   ${symbol}\n  location: ${where}` : `  symbol: ${symbol}`}`, range);
  }

  /** javac's error for a type name that is no class: at the part it can't find, whose location is what comes before it (#109). */
  private noSuchClass(t: A.ClassType, ctx: TypeContext): void {
    const names = t.parts.map(p => p.name);
    const dot = (i: number): A.Range => { const r = t.parts[i].range; return { ...r, start: r.start - 1, column: r.column - 1 }; };
    let outer: ClassSymbol | undefined = this.findType(names[0], ctx);
    let i = 1;
    if (!outer && names.length > 1) {
      let k = names.length - 1;
      while (k > 0 && !isJdkPackage(names.slice(0, k).join('.'))) k--;
      const pkg = names.slice(0, k || names.length - 1).join('.');
      if (k === 0) return this.error(`package ${pkg} does not exist`, dot(names.length - 1));
      outer = this.lib.packages.get(pkg)?.get(names[k]);
      if (!outer) return this.notFound(`class ${names[k]}`, `package ${pkg}`, dot(k));
      i = k + 1;
    }
    for (; outer && i < names.length; i++) {
      const member = this.memberType(outer, names[i]);
      if (!member) return this.notFound(`class ${names[i]}`, `${kindOf(outer)} ${classText(outer)}`, dot(i));
      outer = member;
    }
    // A class's header is outside the class: the location is what is around it, none for a top-level one.
    this.notFound(`class ${names.join('.')}`, ctx.headerOf ? ctx.headerOf.outer : ctx.cls, t.range);
  }

  /**
   * A class with the type arguments written after its name: javac's error
   * if it takes another number of them, or none (#111).
   */
  private parameterized(sym: ClassSymbol, part: A.ClassTypePart, ctx: TypeContext, extraVars?: Map<string, TypeVarT>): JType {
    if (!part.typeArgs) return classType(sym);
    const args = part.typeArgs.map(a => this.resolveType(a, ctx, extraVars));
    if (this.isLibrary) return classType(sym, args);
    // The declaration's, as a class's header may be read before the header of the class it names.
    const takes = sym.decl && 'typeParams' in sym.decl ? sym.decl.typeParams.length : 0;
    if (takes !== args.length) {
      const at = typeArgsRange(part, this.source);
      this.error(takes ? `wrong number of type arguments; required ${takes}` : `type ${classText(sym)} does not take parameters`, at);
      return ERROR;
    }
    const type = classType(sym, args);
    this.boundChecks.push({ type, args: part.typeArgs });
    return type;
  }

  /**
   * The type arguments written that aren't within their type parameters'
   * bounds (JLS §4.5): `Box<String>` for `class Box<T extends Number>`.
   */
  checkBounds(): void {
    const b = this.lib.builtins;
    for (const { type, args } of this.boundChecks) {
      const formals = type.symbol.typeParams;
      const upper = (t: JType, i: number): JType => (t.tag !== 'wildcard' ? t : t.kind === 'extends' ? t.bound! : erasure(formals[i].bound));
      const map = new Map(formals.map((f, i) => [f.id, upper(type.args[i], i)]));
      const within = (a: JType, i: number): boolean => {
        const bound = substitute(formals[i].bound, map);
        if (a.tag !== 'wildcard') return withinBound(a, bound, b);
        if (a.kind === 'unbounded') return true;
        return a.kind === 'extends' ? castable(bound, a.bound!, b) : withinBound(a.bound!, bound, b) || castable(a.bound!, bound, b);
      };
      const i = type.args.findIndex((a, k) => !within(a, k));
      if (i >= 0) this.report({ message: `type argument ${typeText(type.args[i])} is not within bounds of type-variable ${typeText(formals[i])}`, range: typeRange(args[i], this.source) }, undefined);
    }
    this.boundChecks.length = 0;
  }

  private resolveClassType(t: A.ClassType, ctx: TypeContext, extraVars?: Map<string, TypeVarT>): JType | undefined {
    const first = t.parts[0];
    if (t.parts.length === 1) {
      if (first.name === '$any') return DYNAMIC;
      const v = extraVars?.get(first.name) ?? this.typeVar(first.name, ctx);
      if (v) return v;
    }
    let sym: ClassSymbol | undefined = this.findType(first.name, ctx);
    let pkg: string | undefined = sym ? undefined : first.name;
    let i = 1;
    if (!sym) {
      // A package name, then a class in it: java.util.List.
      for (; i < t.parts.length && !sym; i++) {
        const cls = this.lib.packages.get(pkg!)?.get(t.parts[i].name);
        if (cls) sym = cls;
        else pkg = `${pkg}.${t.parts[i].name}`;
      }
      if (!sym) return undefined;
    }
    if (!this.isLibrary && sym!.isLibrary) this.libraryClassesNamed.add(sym!);
    const named = this.parameterized(sym!, t.parts[i - 1], ctx, extraVars);
    if (named.tag !== 'class') return named;
    let type = named;
    // An inner class named in its generic class's code (Cursor in Ring<T>) is seen through Ring<T> (#76).
    if (t.parts.length === 1) {
      const outer = this.enclosingGeneric(sym!, ctx);
      if (outer) type = { ...type, outer };
    }
    for (; i < t.parts.length; i++) {
      const member: ClassSymbol | undefined = this.memberType(type.symbol, t.parts[i].name);
      if (!member) return undefined;
      if (member.modifiers.has('private') && ctx.cls && outermost(member) !== outermost(ctx.cls)) {
        const r = t.parts[i].range;
        this.error(`${classText(member)} has private access in ${classText(member.outer!)}`, { ...r, start: r.start - 1, column: r.column - 1 });
        return ERROR;
      }
      if (!this.isLibrary && member.isLibrary) this.libraryClassesNamed.add(member);
      const next = this.parameterized(member, t.parts[i], ctx, extraVars);
      if (next.tag !== 'class') return next;
      // An inner class named through a parameterized class (Ring<String>.Cursor) keeps its type arguments (#76).
      type = member.isInner && (type.args.length || type.outer) ? { ...next, outer: type } : next;
    }
    return type;
  }

  /**
   * The generic class an inner class's code sees it through, where that
   * class's type variables are in scope: `Ring<T>` for `Cursor` named in
   * Ring<T>'s code (#76). Its members' T then stands for the type arguments
   * of the object they are reached through.
   */
  private enclosingGeneric(sym: ClassSymbol, ctx: TypeContext): ClassT | undefined {
    if (!sym.isInner || !sym.outer) return undefined;
    const outer = sym.outer;
    const params = outer.typeParams;
    const inScope = params.length > 0 && params.every(p => this.typeVar(p.name, ctx) === p);
    const further = this.enclosingGeneric(outer, ctx);
    if (!inScope && !further) return undefined;
    const type = classType(outer, inScope ? params : []);
    return further ? { ...type, outer: further } : type;
  }

  private typeVar(name: string, ctx: TypeContext): TypeVarT | undefined {
    const fromMethod = ctx.method?.typeParams.find(v => v.name === name);
    if (fromMethod) return fromMethod;
    for (let c: ClassSymbol | undefined = ctx.cls; c; c = c.outer) {
      const v = c.typeParams.find(p => p.name === name);
      if (v) return v;
      if (c.modifiers.has('static')) break;
    }
    return undefined;
  }

  /** A member class of a class or of its supertypes. */
  memberType(sym: ClassSymbol, name: string): ClassSymbol | undefined {
    const seen = new Set<ClassSymbol>();
    const search = (c: ClassSymbol): ClassSymbol | undefined => {
      if (seen.has(c)) return undefined;
      seen.add(c);
      const own = c.memberTypes.get(name);
      if (own) return own;
      for (const s of [c.superclass, ...c.interfaces]) {
        const found = s && search(s.symbol);
        if (found) return found;
      }
      return undefined;
    };
    return search(sym);
  }

  /** A simple type name (JLS §6.5.5.1): local classes, member classes in scope, the program's classes, imports, java.lang, then the library. */
  findType(name: string, ctx: TypeContext): ClassSymbol | undefined {
    // From the inside out: the blocks of a class's own code, its members, then what is around a local class.
    let scope = ctx.scope;
    const inBlocks = (): ClassSymbol | undefined => {
      for (; scope && scope.boundary?.kind !== 'class'; scope = scope.parent) {
        const local = scope.types.get(name);
        if (local) return local;
      }
      return undefined;
    };
    const local = inBlocks();
    if (local) return local;
    for (let c: ClassSymbol | undefined = ctx.cls; c; c = c.outer) {
      const member = this.memberType(c, name);
      if (member) return member;
      if (c.name === name) return c;
      if (scope?.boundary?.kind === 'class' && scope.boundary.cls === c) {
        scope = scope.parent;
        const around = inBlocks();
        if (around) return around;
      }
    }
    if (ctx.packageName) {
      const same = this.lib.packages.get(ctx.packageName)?.get(name);
      if (same) return same;
    }
    const top = this.topLevel.get(name);
    if (top) return top;
    const imported = ctx.imports?.single.get(name);
    if (imported) return imported;
    const lang = this.lib.packages.get('java.lang')?.get(name);
    if (lang) return lang;
    for (const p of ctx.imports?.onDemand ?? []) {
      const found = this.lib.packages.get(p)?.get(name);
      if (found) return found;
    }
    // JavaTutor is lenient: a library class needs no import.
    return this.lib.byName(name);
  }
}

/** The `<` of a class type's arguments, where javac points at one with the wrong number of them (#111). */
function typeArgsRange(part: A.ClassTypePart, source: string): A.Range {
  let at = part.range.start + part.name.length, line = part.range.line, column = part.range.column + part.name.length;
  for (; at < source.length && source[at] !== '<'; at++) {
    if (source[at] === '\n') { line++; column = 1; } else column++;
  }
  return { start: at, end: at + 1, line, column, endLine: line, endColumn: column };
}

/** Where javac points at a type: its type arguments' `<`, a qualified name's last `.`, else its start. */
function typeRange(t: A.TypeNode, source: string): A.Range {
  if (t.kind !== 'ClassType') return t.range;
  const last = t.parts[t.parts.length - 1];
  if (last.typeArgs || source.slice(last.range.start + last.name.length, t.range.end).trim().startsWith('<')) return typeArgsRange(last, source);
  return t.parts.length > 1 ? { ...last.range, start: last.range.start - 1, column: last.range.column - 1 } : t.range;
}

/** Is a type argument a subtype of its bound? A raw one isn't (`class P implements Comparable` isn't a Comparable<P>). */
function withinBound(a: JType, bound: JType, b: Builtins): boolean {
  if (isLoose(a) || isLoose(bound)) return true;
  if (bound.tag === 'class' && bound.args.length && !bound.symbol.intersection) {
    const view = asSuper(a.tag === 'typevar' ? a.bound : a, bound.symbol);
    if (view && !view.args.length) return false;
  }
  return isSubtype(a, bound, b);
}

/** The top-level class a class is declared in (itself, if it is one). */
function outermost(cls: ClassSymbol): ClassSymbol {
  while (cls.outer) cls = cls.outer;
  return cls;
}

/** Is `sym` the class `target` or one of its subclasses (or implementations)? */
function isSubclassSym(sym: ClassSymbol, target: ClassSymbol): boolean {
  if (sym === target) return true;
  const supers = [sym.superclass?.symbol, ...sym.interfaces.map(i => i.symbol)];
  return supers.some(s => s !== undefined && isSubclassSym(s, target));
}

function isThrowableClass(sym: ClassSymbol): boolean {
  for (let c: ClassSymbol | undefined = sym; c; c = c.superclass?.symbol) if (c.name === 'Throwable' && c.isLibrary) return true;
  return false;
}

// ── Binding a program ──

/** Bind a program: its classes, then every body. */
/** Bind a program. `source` is the text it was parsed from (for drawing lambdas as written). */
export function bindProgram(unit: A.CompilationUnit, source = ''): BindResult {
  resetMessages();
  const result = new Binder(unit, source).bind();
  return { ...result, diagnostics: result.diagnostics.map(d => ({ ...d, message: finishMessage(d.message) })) };
}

/** By where javac finds them; of two in one statement (`asFound`), in the order they were found, or by place for one that flow analysis found. */
const byOrder = (a: Diagnostic, b: Diagnostic) =>
  (a.order ?? a.range.start) - (b.order ?? b.range.start) || (a.attribution || b.attribution ? a.range.start - b.range.start : 0);

/**
 * Diagnostics in the order javac reports them (#23, #111), at most one at a place. It declares every class (`Stage`),
 * then checks the code of one top-level class at a time, in source order, a superclass's before its subclass's; after
 * each it checks the class's flow, but only while it has found no error.
 */
function javacOrder(all: Diagnostic[], allFlow: Diagnostic[], tops: ClassSymbol[]): Diagnostic[] {
  const once = (list: Diagnostic[]) => {
    const places = new Set<string>();
    return list.filter(d => {
      const place = `${d.range.line}:${d.range.column}`;
      return !places.has(place) && places.add(place);
    });
  };

  const inside = (d: Diagnostic, c: ClassSymbol) => d.range.start >= c.decl!.range.start && d.range.start < c.decl!.range.end;
  const result = all.filter(d => !d.stage && !tops.some(c => inside(d, c))).sort(byOrder);
  // Declaring: entering every class, each class's header and members, then the annotations.
  const steps = declarationSteps(tops);
  const step = ({ part, cls }: Stage) => (part === 'enter' ? -1 : part === 'annotation' ? steps.length : steps.findIndex(s => s.part === part && s.cls === cls));
  const declaring = all.filter(d => d.stage).map(d => ({ d, at: step(d.stage!) }));
  declaring.sort((a, b) => a.at - b.at || (a.d.stage!.part === 'annotation' ? byOrder(a.d, b.d) : 0));
  result.push(...declaring.map(x => x.d));
  // The code, class by class.
  const code = [...all.filter(d => !d.stage && !d.inFlow), ...allFlow.filter(d => d.attribution)].sort(byOrder);
  const flow = [...allFlow.filter(d => !d.attribution), ...all.filter(d => d.inFlow)];
  const checked = new Set<ClassSymbol>();
  const check = (c: ClassSymbol): void => {
    if (checked.has(c) || c.isLibrary) return;
    checked.add(c);
    if (c.superclass) check(c.superclass.symbol);
    if (c.outer) check(c.outer);
    const nested = [...c.memberTypes.values()].sort((x, y) => x.decl!.range.start - y.decl!.range.start);
    const own = code.filter(d => inside(d, c) && !nested.some(n => inside(d, n)));
    for (const n of nested) {
      while (own.length && (own[0].order ?? own[0].range.start) < n.decl!.range.start) result.push(own.shift()!);
      check(n);
    }
    result.push(...own);
  };
  for (const c of tops) {
    check(c);
    if (result.length === 0) result.push(...inFlowOrder(flow.filter(d => inside(d, c)), c));
  }
  return once(result);
}

/**
 * Flow errors as javac finds them (#118): what can't run or complete in the
 * whole class, then what isn't assigned, then exceptions nobody handles; in
 * each of these, a class's `static` fields, blocks and classes come first,
 * then the other fields, blocks and classes, then its methods.
 */
function inFlowOrder(errors: Diagnostic[], top: ClassSymbol): Diagnostic[] {
  const pass = ({ message }: Diagnostic) => (/^(?:unreachable statement|missing return statement|initializer must be able)/.test(message) ? 0
    : /^(?:unreported exception|exception .* (?:is never thrown|has already been caught))/.test(message) ? 2 : 1);
  const key = (d: Diagnostic, found: number): number[] => {
    const at = d.range.start;
    const path = [pass(d)];
    for (let decl = top.decl; decl && 'members' in decl;) {
      // An error at a class's end (a field no constructor assigns) comes after its members'.
      const member: A.Member | undefined = decl.members.find((m: A.Member) => m.range.start <= at && at < m.range.end);
      if (!member) { path.push(3); break; }
      const isStatic = 'isStatic' in member ? member.isStatic : 'modifiers' in member && member.modifiers.includes('static');
      path.push(member.kind === 'MethodDecl' || member.kind === 'ConstructorDecl' ? 2 : isStatic ? 0 : 1, member.range.start);
      decl = member.kind === 'ClassDecl' || member.kind === 'InterfaceDecl' || member.kind === 'EnumDecl' || member.kind === 'RecordDecl' ? member : undefined;
    }
    // What a method or lambda leaves unhandled is reported at its end (`order`).
    return pass(d) === 2 ? [...path, d.order ?? at, found] : [...path, found];
  };
  const compare = (a: number[], b: number[]) => { const i = a.findIndex((n, j) => n !== b[j]); return i < 0 ? 0 : a[i] - (b[i] ?? -1); };
  return errors.map((d, i) => ({ d, key: key(d, i) })).sort((a, b) => compare(a.key, b.key)).map(e => e.d);
}

/** The order javac completes classes in: a class's header after its superclasses', then their members, then its nested classes. */
function declarationSteps(tops: ClassSymbol[]): Stage[] {
  const steps: Stage[] = [];
  const done = new Set<ClassSymbol>();
  const complete = (c: ClassSymbol): void => {
    if (done.has(c)) return;
    const group: ClassSymbol[] = [];
    const add = (x: ClassSymbol) => {
      if (done.has(x) || x.isLibrary) return;
      done.add(x);
      group.push(x);
      for (const s of [x.superclass, ...x.interfaces]) if (s) add(s.symbol);
    };
    add(c);
    steps.push(...[...group].reverse().map(cls => ({ part: 'header' as const, cls })), ...group.map(cls => ({ part: 'members' as const, cls })));
    for (const x of group) for (const n of x.memberTypes.values()) complete(n);
  };
  tops.forEach(complete);
  return steps;
}

/** A conversion's kind, for BConvert. */
type ConversionKind = B.BConvert['conversion'];

/**
 * Where a lambda's or a local or anonymous class's code begins (#16): an
 * enclosing local read from inside it is captured (copied when the lambda or
 * object is made), so it must be effectively final.
 */
type Boundary =
  | { kind: 'class'; cls: ClassSymbol }
  | { kind: 'lambda'; captures: Set<LocalSymbol>; usesThis: boolean };

class Scope {
  readonly parent?: Scope;
  readonly vars = new Map<string, LocalSymbol>();
  /** Local classes declared in this block. */
  readonly types = new Map<string, ClassSymbol>();
  boundary?: Boundary;
  constructor(parent?: Scope, boundary?: Boundary) {
    this.parent = parent;
    this.boundary = boundary;
  }
  lookup(name: string): LocalSymbol | undefined {
    return this.vars.get(name) ?? this.parent?.lookup(name);
  }
}

/** Where code is being bound: its class, its method, and whether `this` exists. */
interface CodeContext {
  cls: ClassSymbol;
  method?: MethodSymbol;
  isStatic: boolean;
  returnType: JType;
  locals: LocalSymbol[];
  /** In a lambda body whose return type is still being inferred: the types its `return`s give. */
  lambdaReturns?: JType[];
  /** In a lambda's body, whose `return`s are the lambda's. */
  inLambda?: boolean;
  /** The labels of the statements around the one being bound. */
  labels?: string[];
  /** Where the lambda or method reference being bound, an argument, doesn't fit its parameter: its errors about that. */
  misfits?: Diagnostic[];
}

/** What a name means (JLS §6.5.2). */
type NameMeaning =
  | { kind: 'expr'; expr: B.BExpr }
  | { kind: 'type'; type: ClassT }
  | { kind: 'package'; name: string }
  | { kind: 'error' };

class Binder {
  private readonly unit: A.CompilationUnit;
  private readonly diagnostics: Diagnostic[] = [];
  private readonly lib = library();
  private readonly declarer = new Declarer(this.lib, this.diagnostics, false);
  private readonly b = this.lib.builtins;
  private imports: Imports = { single: new Map(), onDemand: [], gaps: new Map() };
  private ctx!: CodeContext;
  private scope = new Scope();
  /** The scope a local or anonymous class's members see (the enclosing method's), while its body is bound. */
  private lexicalScope?: Scope;
  /** Local, anonymous and enum-constant classes, bound where they appear. */
  private readonly extraClasses: B.BClass[] = [];
  /** Every enclosing local a lambda or inner class reads, checked to be effectively final once the program is bound. */
  private readonly captureChecks: { local: LocalSymbol; range: A.Range; from: 'a lambda expression' | 'an inner class' | 'a guard' }[] = [];
  /** The guard being bound (`case Circle c when c.r() > limit`): the variables declared before it can't change (JLS §14.11.1). */
  private guard?: A.Range;
  private readonly source: string;
  /** Each expression bound, by its range, for where javac points at it (`preferred`, #74). */
  private readonly exprAt = new WeakMap<A.Range, A.Expr>();
  /** Something javac warns of as unchecked: a raw type converted to a parameterized one, a raw receiver's generic method called, a cast to a parameterized type (#74). */
  private unchecked = false;
  /** A conditional's branches as bound, before their conversion to its type: a reference conditional's are each checked against its target (#74). */
  private readonly branches = new WeakMap<B.BExpr, [B.BExpr, B.BExpr]>();

  constructor(unit: A.CompilationUnit, source = '') {
    this.unit = unit;
    this.source = source;
    this.declarer.source = source;
  }

  bind(): BindResult {
    for (const i of this.unit.imports) this.addImport(i);
    this.declarer.beginDeclaring();
    const classes: ClassSymbol[] = [];
    for (const t of this.unit.types) {

      if (t.kind === 'Unsupported') {
        this.declarer.unsupported(t.construct, t.range);
        continue;
      }
      const sym = this.declarer.enter(t, '', undefined);
      if (this.declarer.duplicates.has(sym)) continue;
      this.declarer.topLevel.set(t.name, sym);
      classes.push(sym);
    }
    const where: TypeContext = { imports: this.imports };
    for (const c of classes) this.declarer.resolveHeaders(c, where);
    this.declarer.checkCycles(this.declarer.programClasses);
    this.declarer.permitSubclasses();
    for (const c of classes) this.declarer.resolveMembers(c, where);
    this.declarer.doneDeclaring();
    const program: B.BProgram = { classes: [] };
    if (this.diagnostics.some(d => d.kind === 'unsupported')) return { program, diagnostics: this.diagnostics };
    const all: ClassSymbol[] = [];
    const collect = (c: ClassSymbol) => { all.push(c); for (const m of c.memberTypes.values()) collect(m); };
    classes.forEach(collect);
    for (const c of all) this.checkClass(c);
    for (const c of all) program.classes.push(this.bindClass(c));
    this.declarer.checkBounds();
    program.classes.push(...this.extraClasses);
    nameClasses(this.declarer.programClasses, this.declarer.libraryClassesNamed);
    this.nameLambdas();
    for (const bc of program.classes) this.checkCyclicConstructors(bc);
    this.checkEffectivelyFinal();
    // javac's flow checks (#23): reachability, definite assignment, final variables, checked exceptions.
    const flow = checkFlow(program, this.flowClasses(), this.source);
    for (const c of classes) {
      const main = (c.methods.get('main') ?? []).find(m => m.isStatic && (m.arity === 0 || (m.arity === 1 && m.params[0].type.tag === 'array')));
      if (main) {
        program.entry = c;
        program.main = main;
        break;
      }
    }
    if (!program.main && classes.length > 0) {
      // The launcher runs the first class: an instance main(String[]) it refuses as such, and anything else it can't find (#74).
      const first = classes[0];
      const instanceMain = (first.methods.get('main') ?? []).some(m => !m.isStatic && m.arity === 1 && m.params[0].type.tag === 'array');
      program.noMain = instanceMain ? "'main' method is not declared 'public static'" : `can't find main(String[]) method in class: ${first.name}`;
    }
    return { program, diagnostics: javacOrder(this.diagnostics, flow, classes), unchecked: this.unchecked };
  }

  private addImport(i: A.ImportDecl): void {
    if (!i.isStatic) this.checkImport(i);
    const parts = i.name.parts;
    if (i.isStatic) {
      // `import static java.lang.Math.*;` or `import static java.lang.Math.max;`
      const cls = this.libraryClass(i.onDemand ? parts : parts.slice(0, -1));
      if (cls) this.staticImports.push({ cls, member: i.onDemand ? undefined : parts[parts.length - 1] });
      return;
    }
    if (i.onDemand) {
      this.imports.onDemand.push(parts.join('.'));
      return;
    }
    const cls = this.libraryClass(parts);
    if (cls) this.imports.single.set(cls.name, cls);
    else this.imports.gaps.set(parts[parts.length - 1], parts.slice(0, -1).join('.'));
  }

  private readonly staticImports: { cls: ClassSymbol; member?: string }[] = [];

  /**
   * javac's checks of an import (#72): a package the JDK doesn't have is
   * "package … does not exist", and a class a checked package doesn't have
   * (JDK_CLASSES: java.util, java.io, …) is "cannot find symbol", so a typo
   * (`java.util.Scaner`, `java.util.scanner`) isn't silently dropped. A real
   * class JavaTutor lacks is fine here; using it says it isn't supported.
   */
  private checkImport(i: A.ImportDecl): void {
    const names = i.name.parts;
    const ranges = i.name.partRanges;
    const packages = ` ${JDK_PACKAGES} `;
    let k = i.onDemand ? names.length : names.length - 1;
    while (k > 0 && !packages.includes(` ${names.slice(0, k).join('.')} `)) k--;
    // The `.` before a name, where javac points.
    const dotBefore = (r: A.Range): A.Range => ({ start: r.start - 1, end: r.start, line: r.line, column: r.column - 1, endLine: r.line, endColumn: r.column - 1 });
    if (k === 0) {
      const pkg = names.slice(0, i.onDemand ? names.length : names.length - 1).join('.');
      this.error(`package ${pkg} does not exist`, i.onDemand ? i.range : dotBefore(ranges[ranges.length - 1]));
      return;
    }
    if (k === names.length) return;
    const pkg = names.slice(0, k).join('.');
    const known = JDK_CLASSES[pkg];
    if (known !== undefined && !` ${known} `.includes(` ${names[k]} `)) {
      this.declarer.notFound(`class ${names[k]}`, `package ${pkg}`, dotBefore(ranges[k]));
    }
  }

  /** A library class by qualified name: java.util.Map.Entry. */
  private libraryClass(parts: string[]): ClassSymbol | undefined {
    for (let i = parts.length - 1; i > 0; i--) {
      const pkg = this.lib.packages.get(parts.slice(0, i).join('.'));
      if (!pkg) continue;
      let sym = pkg.get(parts[i]);
      for (let j = i + 1; sym && j < parts.length; j++) sym = sym.memberTypes.get(parts[j]);
      return sym;
    }
    return undefined;
  }

  // ── Diagnostics ──

  private error(message: string, range: A.Range): void {
    this.diagnostics.push({ kind: 'error', message, range });
  }

  /**
   * An expression used as a statement: an assignment, `++`/`--`, a call or `new` (JLS §14.8; the parser refuses others).
   */
  private statementExpr(e: A.Expr): B.BExpr {
    const misplaced = misplacedConstructorCall(e);
    if (misplaced) {
      // javac 21 takes super(…) and this(…) only as a constructor's first statement (#74), and points at the call's `(`.
      this.error(`call to ${misplaced} must be first statement in constructor`, this.after({ ...e.range, end: e.range.start + misplaced.length, endColumn: e.range.column + misplaced.length - 1 }, 1, '(') ?? e.range);
      return this.errorExpr(e.range);
    }
    return this.expr(e);
  }

  /** Where javac points at a member it can't find after a `.`: the dot, if it is on the name's line. */
  private selectRange(nameRange: A.Range): A.Range {
    for (let i = nameRange.start - 1, column = nameRange.column - 1; i >= 0 && column >= 1; i--, column--) {
      const ch = this.source[i];
      if (ch === '.') return { start: i, end: i + 1, line: nameRange.line, column, endLine: nameRange.line, endColumn: column };
      if (ch !== ' ' && ch !== '\t') break;
    }
    return nameRange;
  }

  /**
   * Where javac points at an expression in a diagnostic (#74), the position
   * its parser gives the tree (`TreeInfo.diagnosticPositionFor`): an
   * operator (`total / 2.0` at `/`, `x = 5` at `=`, `s++` at `++`, `c ? a : b`
   * at `?`), a call's `(` (`Math.sqrt(16)`), a member's `.`, an array
   * access's `[`, `new`, `instanceof`, a lambda's `->`; a name, a literal or a
   * cast at its start. The expression is found by its range (`exprAt`), as
   * a bound expression keeps the range of the one it was bound from; a range
   * of anything else is as it is.
   */
  private preferred(range: A.Range): A.Range {
    const e = this.exprAt.get(range);
    if (!e) return range;
    switch (e.kind) {
      case 'Binary': case 'Assign': return this.operatorRange(e);
      case 'Parens': return this.preferred(e.expr.range);
      case 'MethodCall': return this.after(e.nameRange, 1) ?? e.nameRange;
      case 'FieldAccess': return this.selectRange(e.nameRange);
      case 'Name': return e.parts.length > 1 ? this.selectRange(e.parts[e.parts.length - 1].range) : range;
      case 'ArrayAccess': return this.after(e.array.range, 1) ?? range;
      case 'IncDec': return e.prefix ? this.token(range, 2) : this.after(e.operand.range, 2) ?? range;
      case 'Unary': return this.token(range, 1);
      case 'This': return e.qualifier ? this.after(e.qualifier.range, 1, '.') ?? range : range;
      case 'NewObject': return e.outer ? this.after(e.outer.range, 3, 'new') ?? range : this.token(range, 3);
      case 'NewArray': return this.token(range, 3);
      case 'Conditional': return this.between(e.cond.range, e.then.range, 1) ?? range;
      case 'InstanceOf': return this.after(e.expr.range, 10) ?? range;
      case 'Lambda': return this.between({ ...range, end: range.start, endLine: range.line, endColumn: range.column - 1 }, e.body.range, 2, '->') ?? range;
      default: return range;
    }
  }

  /** The first `length` characters of a range. */
  private token(range: A.Range, length: number): A.Range {
    return { start: range.start, end: range.start + length, line: range.line, column: range.column, endLine: range.line, endColumn: range.column + length - 1 };
  }

  /** The first token (of this length, starting with `text` if given) after a range. */
  private after(range: A.Range, length: number, text?: string): A.Range | undefined {
    return this.between(range, { ...range, start: this.source.length }, length, text);
  }

  /** A binary expression's or compound assignment's operator, where javac points, found in the source between its operands; other expressions as they are. */
  private operatorRange(e: A.Expr): A.Range {
    if (e.kind === 'Binary') return this.between(e.left.range, e.right.range, e.op.length) ?? e.range;
    if (e.kind === 'Assign') return this.between(e.target.range, e.value.range, e.op.length) ?? e.range;
    return e.range;
  }

  /** The first token (of this length, starting with `text` if given) in the source between two ranges. */
  private between(left: A.Range, right: A.Range, length: number, text?: string): A.Range | undefined {
    let line = left.endLine, column = left.endColumn;
    for (let i = left.end; i < right.start && i < this.source.length; i++) {
      const ch = this.source[i];
      if (ch === '\n') {
        line++;
        column = 0;
        continue;
      }
      column++;
      if (ch.trim() !== '' && (text === undefined || this.source.startsWith(text, i))) return { start: i, end: i + length, line, column, endLine: line, endColumn: column + length - 1 };
    }
    return undefined;
  }

  /** A construct the evaluator can't run yet, reported when (and only if) it is reached. */
  private unsupportedExpr(construct: string, range: A.Range, singular = false): B.BUnsupportedExpr {
    return { kind: 'Unsupported', construct, singular, type: ERROR, range } as B.BUnsupportedExpr;
  }

  private errorExpr(range: A.Range): B.BExpr {
    return { kind: 'Const', value: null, type: ERROR, range };
  }

  // ── Types ──

  private typeContext(): TypeContext {
    const scope = this.scope;
    return { cls: this.ctx?.cls, method: this.ctx?.method, imports: this.imports, scope };
  }

  // ── Enclosing instances and captured locals (#16) ──

  /** Does a class's object have an enclosing instance: an inner member class, or a local or anonymous class made where `this` exists? */

  /** The field holding a class's enclosing instance (`this$0`), made the first time it is needed. */
  private outerFieldOf(c: ClassSymbol): FieldSymbol {
    if (!c.outerField) {
      c.outerField = new FieldSymbol(c.outerFieldName, c, this.thisType(c.outer!), false, true);
      c.fields.set(c.outerField.name, c.outerField);
    }
    return c.outerField;
  }

  /**
   * `this` of class `target` (the current class, a superclass of it, or a
   * class enclosing it), from the current code: `This`, or `OuterThis`
   * through each enclosing instance. Undefined (after javac's error) where
   * there is none, as in a static context.
   */
  private enclosingThis(target: ClassSymbol, range: A.Range, what: string): B.BExpr | undefined {
    if (this.ctx.isStatic) {
      this.error(`non-static ${what} cannot be referenced from a static context`, range);
      return undefined;
    }
    this.markThisUse();
    let c: ClassSymbol | undefined = this.ctx.cls;
    if (isSubclassSym(c, target)) return { kind: 'This', cls: c, type: this.thisType(c), range };
    const path: ClassSymbol[] = [];
    while (c && !isSubclassSym(c, target)) {
      if (!c.hasEnclosingInstance) {
        this.error(`non-static ${what} cannot be referenced from a static context`, range);
        return undefined;
      }
      path.push(c);
      c = c.outer;
    }
    if (!c) return undefined;
    for (const p of path) this.outerFieldOf(p);
    return { kind: 'OuterThis', cls: c, type: this.thisType(c), range };
  }

  /** `this` is used here: every lambda between this code and its class captures it. */
  private markThisUse(): void {
    for (let s: Scope | undefined = this.scope; s; s = s.parent) {
      if (s.boundary?.kind === 'class') return;
      if (s.boundary?.kind === 'lambda') s.boundary.usesThis = true;
    }
  }

  /** A local by name; reading one declared outside a lambda or a local or anonymous class captures it. */
  private lookupLocal(name: string, range: A.Range): LocalSymbol | undefined {
    const crossed: Boundary[] = [];
    for (let s: Scope | undefined = this.scope; s; s = s.parent) {
      const local = s.vars.get(name);
      if (local) {
        for (const b of crossed) {
          if (b.kind === 'lambda') b.captures.add(local);
          else if (!b.cls.captures.has(local)) {
            const field = new FieldSymbol(`val$${local.name}`, b.cls, local.type, false, true);
            b.cls.captures.set(local, field);
            b.cls.fields.set(field.name, field);
          }
        }
        if (crossed.length) this.captureChecks.push({ local, range, from: crossed[0].kind === 'lambda' ? 'a lambda expression' : 'an inner class' });
        else if (this.outsideGuard(local)) this.captureChecks.push({ local, range, from: 'a guard' });
        return local;
      }
      if (s.boundary) crossed.push(s.boundary);
    }
    return undefined;
  }

  /** Is a local declared before the guard being bound? */
  private outsideGuard(local: LocalSymbol): boolean {
    return this.guard !== undefined && local.range.start < this.guard.start;
  }

  /** An assignment to a local (`target`), counted; a guard can't assign what is declared outside it. */
  private assigns(target: B.BLocal, range: A.Range): void {
    if (this.outsideGuard(target.local)) this.error(`cannot assign to ${target.local.name}, as it was not declared inside the guard`, range);
    else target.local.assignments++;
  }

  /** A captured local must be final or effectively final (JLS §4.12.4): never assigned after its declaration (or assigned once if it had no initializer). */
  private checkEffectivelyFinal(): void {
    const reported = new Set<LocalSymbol>();
    for (const { local, range, from } of this.captureChecks) {
      if (reported.has(local)) continue;
      const effectivelyFinal = local.kind === 'local' && !local.hasInit ? local.assignments <= 1 : local.assignments === 0;
      if (effectivelyFinal) continue;
      reported.add(local);
      this.diagnostics.push({ kind: 'error', message: `local variables referenced from ${from} must be final or effectively final`, range, inFlow: from === 'a guard' });
    }
  }

  /** javac's location line for a simple name it can't find: the class whose code names it. */


  private resolveType(t: A.TypeNode): JType {
    return this.declarer.resolveType(t, this.typeContext());
  }

  /** A primitive's wrapper class; any other type as it is. */
  private boxed(t: JType): JType {
    return t.tag === 'primitive' ? classType(this.b.box(t.name)) : t;
  }

  private get objectType(): ClassT {
    return classType(this.b.object);
  }

  private get stringType(): ClassT {
    return classType(this.b.string);
  }

  private isString(t: JType): boolean {
    return t.tag === 'class' && t.symbol === this.b.string;
  }

  /** `this`'s type inside a class: the class with its own type parameters as arguments. */
  private thisType(cls: ClassSymbol): ClassT {
    return ownType(cls);
  }

  // ── Classes ──

  private bindClass(sym: ClassSymbol): B.BClass {
    const decl = sym.decl!;
    const result: B.BClass = { symbol: sym, staticInit: [], instanceInit: [], methods: [], constructors: [] };
    if (decl.kind === 'AnnotationTypeDecl') return result;
    // An enum's constants are made first, in order, each by the constructor its arguments choose (JLS §8.9.1).
    if (decl.kind === 'EnumDecl') {
      decl.constants.forEach((c, ordinal) => {
        this.enterCode(sym, undefined, true, VOID);
        const field = sym.fields.get(c.name)!;
        const args = (c.args ?? []).map(a => this.argExpr(a));
        // javac points at a constant's arguments, if it has any.
        const name = { ...c.range, end: c.range.start + c.name.length, endLine: c.range.line, endColumn: c.range.column + c.name.length - 1 };
        const chosen = this.chooseMethod(sym.constructors, args, (c.args && this.after(name, 1, '(')) ?? c.range, `constructor ${sym.name}`, classType(sym));
        const cls = c.body ? this.newAnonymousClass(classType(sym), c) : sym;
        result.staticInit.push({ kind: 'enumConstant', field, ordinal, cls, ctor: chosen?.method, args: chosen?.args ?? args, range: c.range });
      });
    }
    for (const m of decl.members) {
      if (m.kind === 'FieldDecl') {
        const isStatic = sym.isInterface || m.modifiers.includes('static');
        for (const d of m.declarators) {
          const field = sym.fields.get(d.name)!;
          this.enterCode(sym, undefined, isStatic, VOID);
          if (d.init) {
            const value = this.asFound(d.range.start, () => this.initializer(d.init!, field.type));
            if (field.isFinal) field.constant = constantOf(value);
            (isStatic ? result.staticInit : result.instanceInit).push({ kind: 'field', field, value, range: d.range });
          }
        }
      } else if (m.kind === 'Initializer') {
        this.enterCode(sym, undefined, m.isStatic, VOID);
        const body = this.block(m.body);
        (m.isStatic ? result.staticInit : result.instanceInit).push({ kind: 'block', body, range: m.range });
      }
    }
    for (const list of sym.methods.values()) for (const method of list) result.methods.push(this.bindMethod(method));
    for (const ctor of sym.constructors) result.constructors.push(this.bindMethod(ctor));
    return result;
  }

  /** javac's checks of a class as a whole, at its keyword or its methods' names. */
  private checkClass(cls: ClassSymbol): void {
    if (cls.badSuper) {
      const sup = cls.badSuper;
      this.error(sup.hasConstantBodies ? 'sealed, non-sealed or final modifiers expected' : sup.kind === 'enum' ? 'enum classes are not extensible'
        : `classes cannot directly extend ${sup.name === 'Enum' ? 'java.lang.Enum' : 'Record'}`, this.keywordRange(cls));
    }
    if (cls.kind !== 'annotation') for (const p of sealedProblems(cls, this.keywordRange(cls))) this.error(p.message, p.range);
    this.checkFunctionalInterface(cls);
    this.checkImplemented(cls);
    this.checkResults(cls);
    this.checkDefaultConflicts(cls);
    this.checkThrowable(cls);
    this.checkOverrides(cls);
    for (const m of [...[...cls.methods.values()].flat(), ...cls.constructors]) for (const p of recordMemberProblems(m)) this.error(p.message, p.range);
  }

  /** A class with type parameters, its own or those of one around it, can't be an exception (JLS §8.1.2, #153): a catch can't tell their type arguments. */
  private checkThrowable(cls: ClassSymbol): void {
    let generic = cls.typeParams.length > 0;
    for (let c = cls; !generic && c.hasEnclosingInstance && c.outer; c = c.outer) generic = c.outer.typeParams.length > 0;
    if (!generic || !isThrowableClass(cls)) return;
    const sup = cls.isAnonymous ? undefined : (cls.decl as A.ClassDecl).superclass;
    const at = sup ? (sup.parts[sup.parts.length - 1].typeArgs ? typeArgsRange(sup.parts[sup.parts.length - 1], this.source) : sup.range) : cls.superRange;
    this.diagnostics.push({ kind: 'error', message: 'a generic class may not extend java.lang.Throwable', range: at ?? this.keywordRange(cls), order: this.keywordRange(cls).start + 0.05 });
  }

  /** `@FunctionalInterface` on what isn't one (JLS §9.6.4.9, #111). */
  private checkFunctionalInterface(cls: ClassSymbol): void {
    const annotation = annotationNamed(cls.decl!.modifiers, 'FunctionalInterface');
    if (!annotation || cls.extendsGap) return;
    const count = cls.isInterface ? this.abstractMethods(this.thisType(cls)).length : undefined;
    if (count === 1) return;
    const why = count === undefined ? '' : `\n    ${count === 0 ? 'no abstract method' : 'multiple non-overriding abstract methods'} found in interface ${classText(cls)}`;
    this.error(`Unexpected @FunctionalInterface annotation\n  ${classText(cls)} is not a functional interface${why}`, annotation.range);
  }

  /** What the checks of the methods a class inherits share: its supertypes (depth first, and as javac checks what they declare), and what a member is to it. */
  private inheritance(cls: ClassSymbol) {
    const self = this.thisType(cls);
    /** A type of a method's signature as the class has it. */
    const seen = (m: MethodSymbol, t: JType) => {
      const view = asSuper(self, m.owner);
      return view ? substitute(t, typeArgMap(view)) : t;
    };
    const supertypes: ClassSymbol[] = [];
    const visit = (c: ClassSymbol) => {
      for (const s of [c.superclass?.symbol, ...c.interfaces.map(i => i.symbol)]) {
        if (s && !supertypes.includes(s)) { supertypes.push(s); visit(s); }
      }
    };
    visit(cls);
    const height = (c: ClassSymbol): number => 1 + Math.max(0, ...[c.superclass?.symbol, ...c.interfaces.map(i => i.symbol)].map(s => (s ? height(s) : 0)));
    // Those with the most above them before others.
    const byHeight = supertypes.map(s => ({ s, rank: height(s) })).sort((a, b) => b.rank - a.rank).map(x => x.s);
    return { seen, supertypes, byHeight };
  }

  /**
   * The method a class has where it inherits (or declares) `m`: the first of
   * its own and its superclasses' that overrides it, a static one too, which
   * is an error of its own; `m` itself if that is what is found.
   * `withResult`: only one whose result does for m's.
   */
  private implementationOf(cls: ClassSymbol, m: MethodSymbol, seen: (m: MethodSymbol, t: JType) => JType, withResult: boolean): MethodSymbol | undefined {
    for (let c: ClassSymbol | undefined = cls; c; c = c.superclass?.symbol) {
      for (const x of lastFirst(c.methods.get(m.name) ?? [])) {
        if (x === m) return m;
        if (x.arity !== m.arity || !isSubsignature(x, m, seen, t => seen(x, t))) continue;
        // (A superclass that knows nothing of m implements it only with a method that is inherited, and has code.)
        if ((isAbstractMethod(x) || x.modifiers.has('private')) && !isSubclassSym(c, m.owner)) continue;
        if (withResult && !this.resultFits(seen(x, x.returnType), seen(m, m.returnType))) continue;
        return x;
      }
    }
    return undefined;
  }

  /** Can a method with one result override a method with the other (JLS §8.4.5)? */
  private resultFits(got: JType, want: JType): boolean {
    if (isLoose(want) || isLoose(got)) return true;
    if (want.tag === 'void' || want.tag === 'primitive' || got.tag === 'void' || got.tag === 'primitive') return sameType(got, want);
    return isSubtype(got, want, this.b) || isSubtype(erasure(got), erasure(want), this.b);
  }

  /**
   * A class that isn't abstract must implement every abstract method it
   * inherits or declares (JLS §8.1.1.1), else javac's "is not abstract and
   * does not override abstract method" error, which names the last one the
   * first of its supertypes declares. An implementation is a method of the
   * class or a superclass, or a default method of an interface that extends
   * the abstract method's (one that overrides it: an unrelated interface's
   * default doesn't, #76), with the abstract method's parameter types as seen
   * from the class.
   */
  private checkImplemented(cls: ClassSymbol): void {
    if (cls.isAbstract || cls.kind === 'interface' || cls.kind === 'annotation') return;
    // An enum whose constants have class bodies may leave methods to them.
    if (cls.hasConstantBodies) return;
    const { seen, supertypes: all } = this.inheritance(cls);
    // What a superclass that isn't abstract lacks is its own error.
    const above = new Set<ClassSymbol>();
    const visit = (c: ClassSymbol) => {
      if (c !== cls && !c.isAbstract && !c.hasConstantBodies) return;
      above.add(c);
      for (const s of [c.superclass, ...c.interfaces]) if (s) visit(s.symbol);
    };
    visit(cls);
    const supertypes = all.filter(s => above.has(s) || s.isLibrary);
    // A library class it extends has what that class's interfaces declare (#118), which the stubs leave in them.
    const concrete = supertypes.find(c => c.isLibrary && !c.isInterface && !c.isAbstract && c !== this.b.object);
    for (const owner of [cls, ...supertypes]) {
      if (concrete && isSubclassSym(concrete, owner)) continue;
      for (const m of lastFirst([...owner.methods.values()].flat())) {
        if (!m.isAbstract || m.isStatic) continue;
        const wanted = m.params.map(p => seen(m, p.type));
        if (wanted.some(t => t.tag === 'dynamic')) continue; // a stub's $any parameter
        const found = this.implementationOf(cls, m, seen, true);
        if (found && found !== m) continue;
        const byDefault = owner.isInterface && supertypes.some(c => c.isInterface && extendsInterface(c, owner) && (c.methods.get(m.name) ?? []).some(x =>
          x.modifiers.has('default') && x.arity === m.arity && x.params.every((p, i) => sameType(erasure(seen(x, p.type)), erasure(wanted[i])))));
        if (byDefault) continue;
        // The first to declare it, which may do so where the stubs leave it to one above (List's size()).
        const named = !owner.isLibrary ? owner : supertypes.find(t => t !== owner && isSubclassSym(t, owner) && ` ${JDK_REDECLARED[t.binaryName] ?? ''} `.includes(` ${m.name} `)) ?? owner;
        return this.error(`${classText(cls)} is not abstract and does not override abstract method ${signatureText(m, wanted, false)} in ${classText(named)}`, this.keywordRange(cls));
      }
    }
  }

  /** Two supertypes with a method of one signature whose results can't be one method's (JLS §9.4.1.3): "types J and I are incompatible" (#153). */
  private checkResults(cls: ClassSymbol): void {
    const { seen } = this.inheritance(cls);
    const direct = [cls.superclass, ...cls.interfaces].filter((t): t is ClassT => t !== undefined && t.symbol.isAbstract);
    const closure = (t: ClassT) => { const out: ClassSymbol[] = []; const visit = (c: ClassSymbol) => { if (out.includes(c)) return; out.push(c); if (c.superclass) visit(c.superclass.symbol); for (const i of c.interfaces) visit(i.symbol); }; visit(t.symbol); return out; };
    for (const [i, later] of direct.entries()) {
      for (const earlier of direct.slice(0, i)) {
        for (const a of closure(later)) {
          for (const x of lastFirst([...a.methods.values()].flat())) {
            if (x.isStatic || x.modifiers.has('private') || a === this.b.object) continue;
            const own = this.implementationOf(cls, x, seen, false);
            if (own && !isAbstractMethod(own)) continue;
            for (const b of closure(earlier)) {
              if (b === a || (a.isLibrary && b.isLibrary)) continue;
              const y = (b.methods.get(x.name) ?? []).find(m => m !== x && !m.isStatic && !m.modifiers.has('private') && m.arity === x.arity
                && m.params.every((p, k) => sameType(erasure(seen(m, p.type)), erasure(seen(x, x.params[k].type)))));
              if (!y) continue;
              const [rx, ry] = [seen(x, x.returnType), seen(y, y.returnType)];
              if (this.resultFits(rx, ry) || this.resultFits(ry, rx)) continue;
              return this.error(`types ${typeText(later)} and ${typeText(earlier)} are incompatible;\n  both define ${x.name}(${x.params.map(p => typeText(seen(x, p.type))).join(',')}), but with unrelated return types`, this.keywordRange(cls));
            }
          }
        }
      }
    }
  }

  /**
   * A method a class or interface inherits from two unrelated interfaces,
   * one of them a default, with nothing overriding both (JLS §8.4.8.4,
   * §9.4.1.3): javac's "types A and B are incompatible;" with why, unrelated
   * defaults or an abstract method and a default (#76). Only methods the
   * class and its superclasses don't declare count; a concrete class left
   * with an abstract method gets checkImplemented's error instead.
   */
  private checkDefaultConflicts(cls: ClassSymbol): void {
    if (cls.kind === 'annotation') return;
    const interfaces: ClassSymbol[] = [];
    const chain: ClassSymbol[] = [];
    for (let c: ClassSymbol | undefined = cls; c && !c.isLibrary; c = c.superclass?.symbol) {
      chain.push(c);
      for (const i of c.interfaces) if (!interfaces.includes(i.symbol)) interfaces.push(i.symbol);
    }
    for (let i = 0; i < interfaces.length; i++) {
      for (const s of interfaces[i].interfaces) if (!interfaces.includes(s.symbol)) interfaces.push(s.symbol);
    }
    const self = this.thisType(cls);
    const paramsSeen = (m: MethodSymbol) => {
      const view = asSuper(self, m.owner);
      const map = view ? typeArgMap(view) : new Map<number, JType>();
      return m.params.map(p => erasure(substitute(p.type, map)));
    };
    const sameParams = (a: JType[], b: JType[]) => a.length === b.length && a.every((t, i) => sameType(t, b[i]));
    const checked = new Set<string>();
    for (const iface of interfaces) {
      if (iface.isLibrary) continue;
      for (const list of iface.methods.values()) {
        for (const m of list) {
          if (m.isStatic || m.modifiers.has('private')) continue;
          const params = paramsSeen(m);
          const signature = `${m.name}(${params.map(typeText).join(',')})`;
          if (checked.has(signature)) continue;
          checked.add(signature);
          if (chain.some(c => (c.methods.get(m.name) ?? []).some(x => !x.isStatic && sameParams(paramsSeen(x), params)))) continue;
          const same = interfaces.flatMap(i => (i.methods.get(m.name) ?? []).filter(x => !x.isStatic && !x.modifiers.has('private') && sameParams(paramsSeen(x), params)));
          const specific = same.filter(x => !same.some(o => o.owner !== x.owner && extendsInterface(o.owner, x.owner)));
          const defaults = specific.filter(x => x.modifiers.has('default'));
          if (specific.length < 2 || defaults.length === 0) continue;
          const unrelated = defaults.length === specific.length;
          if (!unrelated && !cls.isInterface && !cls.isAbstract) continue;
          const [a, b] = specific;
          const why = unrelated ? 'unrelated defaults' : 'abstract and default';
          this.error(`types ${classText(a.owner)} and ${classText(b.owner)} are incompatible;\n  ${kindWord(cls)} ${classText(cls)} inherits ${why} for ${signature} from types ${classText(a.owner)} and ${classText(b.owner)}`, this.keywordRange(cls));
        }
      }
    }
  }

  /** Where javac reports a class's own errors: at its `class` (`interface`, `enum`, `record`) keyword, after its modifiers. */
  private keywordRange(cls: ClassSymbol): A.Range {
    return cls.isAnonymous ? cls.bodyRange ?? cls.decl!.range : classKeywordRange(cls.decl!, this.source);
  }

  /**
   * Constructors that call each other with this(…) in a cycle: javac's
   * "recursive constructor invocation" (#72), at the this(…) of the cycle's
   * last constructor in the source, where javac 21 reports it.
   */
  private checkCyclicConstructors(bc: B.BClass): void {
    const calls = new Map<MethodSymbol, { callee: MethodSymbol; range: A.Range }>();
    for (const c of bc.constructors) {
      const call = c.explicitCall;
      if (call?.target === 'this' && call.ctor) calls.set(c.symbol, { callee: call.ctor, range: call.range });
    }
    const reported = new Set<MethodSymbol>();
    for (const c of [...bc.constructors].reverse()) {
      const cycle = new Set([c.symbol]);
      let next = calls.get(c.symbol)?.callee;
      while (next && !cycle.has(next)) {
        cycle.add(next);
        next = calls.get(next)?.callee;
      }
      if (next !== c.symbol || [...cycle].some(x => reported.has(x))) continue;
      // (Found once the class's code has been looked at.)
      this.diagnostics.push({ kind: 'error', message: 'recursive constructor invocation', range: calls.get(c.symbol)!.range, order: bc.symbol.decl!.range.end - 0.5 });
      for (const x of cycle) reported.add(x);
    }
  }

  /**
   * A method that overrides another (same name, same parameter types as seen
   * from its class) must be an instance method overriding an instance
   * method, not override a final one, not give weaker access (#72), and
   * return a compatible type (JLS §8.4.8.3): the same primitive or void, or a
   * subtype of the overridden method's reference type. It may throw only
   * checked exceptions the overridden method declares (#111). Else javac's
   * "cannot override" error ("cannot implement" for an interface's method,
   * "cannot hide" for a static one's result), at the method's name. Then a
   * method with `@Override` must override one (JLS §9.6.4.4).
   */
  private checkOverrides(cls: ClassSymbol): void {
    const { seen, supertypes, byHeight } = this.inheritance(cls);
    // public 3, protected 2, package 1, private 0; an interface's members are public.
    const access = (m: MethodSymbol) => (m.modifiers.has('public') || (m.owner.isInterface && !m.modifiers.has('private')) ? 3
      : m.modifiers.has('protected') ? 2 : m.modifiers.has('private') ? 0 : 1);
    const accessName = ['private', 'package', 'protected', 'public'];
    const nameOf = (m: MethodSymbol) => (m.decl?.kind === 'MethodDecl' ? m.decl.nameRange : m.decl?.range ?? this.keywordRange(cls));
    const check = (m: MethodSymbol, over: MethodSymbol, order?: number) => {
      const s = over.owner;
      const verb = !s.isInterface ? 'cannot override' : m.owner.isInterface ? 'clashes with' : 'cannot implement';
      const problem = this.overrideProblem(m, over, seen, access(m) < access(over) ? accessName[access(over)] : undefined);
      if (!problem) return;
      // The interface javac names may declare it again where the stubs leave it to one above.
      const named = order === undefined ? s : byHeight.find(t => t.isInterface && t !== s && isSubclassSym(t, s) && ` ${JDK_REDECLARED[t.binaryName] ?? ''} `.includes(` ${m.name} `)) ?? s;
      const view = named === s ? undefined : asSuper(this.thisType(named), s);
      const shown = view ? { ...over, params: over.params.map(p => ({ ...p, type: substitute(p.type, typeArgMap(view)) })), returnType: substitute(over.returnType, typeArgMap(view)) } as MethodSymbol : over;
      // One it inherits is reported at the class.
      const range = m.owner === cls && !m.synthetic ? nameOf(m) : this.keywordRange(cls);
      this.diagnostics.push({
        kind: 'error', range, order,
        message: `${signatureText(m)} in ${classText(m.owner)} ${problem.hides ? 'cannot hide' : verb} ${signatureText(shown)} in ${classText(named)}\n  ${problem.reason}`,
      });
    };
    // What it has for each abstract or default method, its own or one it inherits (#153), before anything in the class.
    let order = this.keywordRange(cls).start + 0.1;
    for (const s of byHeight) {
      for (const over of lastFirst([...s.methods.values()].flat())) {
        if (!isAbstractMethod(over) || over.isStatic || over.modifiers.has('private')) continue;
        const m = this.implementationOf(cls, over, seen, false);
        if (!m || m === over || m.owner.isInterface !== cls.isInterface || (m.owner.isLibrary && s.isLibrary)) continue;
        check(m, over, (order += 1e-6));
      }
    }
    for (const list of cls.methods.values()) {
      for (const m of list) {
        if (m.synthetic) continue;
        const at = nameOf(m);
        for (const s of supertypes) {
          // An interface's static methods aren't inherited, nor are private methods.
          const candidates = (s.methods.get(m.name) ?? []).filter(x => !x.modifiers.has('private') && !(x.isStatic && s.isInterface) && x.arity === m.arity);
          const over = candidates.find(x => x.params.every((p, i) => sameType(erasure(seen(x, p.type)), erasure(m.params[i].type))));
          // Methods the JVM can't tell apart, of which neither overrides the other: f(List<Integer>) and f(List<String>).
          const clash = [over, ...candidates].find(x => x !== undefined && !isSubsignature(m, x, seen)
            && x.params.every((p, i) => sameType(erasure(p.type), erasure(m.params[i].type)) || (x === over && !isLoose(p.type))));
          if (clash && !list.some(o => isSubsignature(o, clash, seen))) {
            const params = clash.params.map(p => typeText(seen(clash, p.type))).join(',');
            this.error(`name clash: ${signatureText(m)} in ${classText(cls)} and ${clash.name}(${params}) in ${classText(s)} have the same erasure, yet neither overrides the other`, at);
          } else if (over && !isAbstractMethod(over)) check(m, over);
        }
        this.checkOverrideAnnotation(cls, m, supertypes, seen, at);
      }
    }
  }

  /** Why a method can't override (or hide) another: `weaker` is the other's access, if it gives less. */
  private overrideProblem(m: MethodSymbol, over: MethodSymbol, seen: (m: MethodSymbol, t: JType) => JType, weaker: string | undefined): { reason: string; hides?: boolean } | undefined {
    if (m.isStatic && !over.isStatic) return { reason: 'overriding method is static' };
    const fixed = [...(over.isStatic ? ['static'] : []), ...(over.modifiers.has('final') ? ['final'] : [])];
    if (over.modifiers.has('final') || (over.isStatic && !m.isStatic)) return { reason: `overridden method is ${fixed.join(',')}` };
    if (weaker) return { reason: `attempting to assign weaker access privileges; was ${weaker}` };
    const want = seen(over, over.returnType), got = seen(m, m.returnType);
    if (!this.resultFits(got, want)) return { reason: `return type ${typeText(got)} is not compatible with ${typeText(want)}`, hides: m.isStatic };
    const undeclared = m.throws.find(t => t.tag === 'class' && this.isCheckedException(t.symbol)
      && !over.throws.some(o => isLoose(o) || isSubtype(t, erasure(seen(over, o)), this.b)));
    return undeclared && { reason: `overridden method does not throw ${typeText(undeclared)}` };
  }

  /**
   * `@Override` on a method that overrides none (#111), such as
   * `@Override public String tostring()` or an `equals(Point)`: javac's
   * error at the annotation. A record's accessor counts as overriding, and
   * a method of an anonymous class made with `<>` must override without
   * being asked to.
   */
  private checkOverrideAnnotation(cls: ClassSymbol, m: MethodSymbol, supertypes: ClassSymbol[], seen: (m: MethodSymbol, t: JType) => JType, at: A.Range): void {
    const annotation = m.decl && annotationNamed(m.decl.modifiers, 'Override');
    const mustOverride = cls.fromDiamond && !m.modifiers.has('private');
    if ((!annotation && !mustOverride) || cls.extendsGap || supertypes.some(s => s.extendsGap)) return;
    if (m.isStatic && annotation) return this.error('static methods cannot be annotated with @Override', annotation.range);
    if (cls.kind === 'record' && m.arity === 0 && cls.fields.get(m.name)?.recordComponent) return;
    const overrides = (x: MethodSymbol) => !x.isStatic && !x.modifiers.has('private') && x.arity === m.arity && isSubsignature(m, x, seen);
    // A method the stubs lack may be the JDK's (Iterator.forEachRemaining), or Object's protected finalize().
    const inJdk = (s: ClassSymbol) => (m.name === 'finalize' && m.arity === 0)
      || jdkOverloads(s).some(o => o.name === m.name && o.params.length === m.arity && o.params.every((p, i) => erasedSimpleName(m.params[i].type) === p.replace('...', '[]')));
    const object = this.b.object;
    if ([...supertypes, ...(supertypes.includes(object) ? [] : [object])].some(s => (s.methods.get(m.name) ?? []).some(overrides) || (s.isLibrary && inJdk(s)))) return;
    this.diagnostics.push({
      kind: 'error', range: annotation?.range ?? at, order: at.start + 0.5,
      message: `method does not override or implement a method from a supertype${annotation ? ''
        : '\n  (due to <>, every non-private method declared in this anonymous class must override or implement a method from a supertype)'}`,
    });
  }

  /** A checked exception (JLS §11.1.1): a Throwable that is no RuntimeException or Error. */
  private isCheckedException(c: ClassSymbol): boolean {
    return isThrowableClass(c) && !['RuntimeException', 'Error'].some(n => isSubclassSym(c, this.lib.byName(n)!));
  }

  /** The library classes flow analysis needs. */
  private flowClasses() {
    const byName = (n: string) => this.lib.byName(n)!;
    return { throwable: byName('Throwable'), runtimeException: byName('RuntimeException'), error: byName('Error'), exception: byName('Exception') };
  }

  private enterCode(cls: ClassSymbol, method: MethodSymbol | undefined, isStatic: boolean, returnType: JType): void {
    this.ctx = { cls, method, isStatic, returnType, locals: method?.locals ?? [] };
    // A local or anonymous class's code sees the enclosing method's locals, behind its boundary.
    this.scope = new Scope(this.lexicalScope);
  }

  private bindMethod(method: MethodSymbol): B.BMethod {
    this.enterCode(method.owner, method, method.isStatic, method.returnType);
    const decl = method.decl;
    const params = method.params.map((p, i) => this.declareLocal(p.name, p.type, 'param', decl?.params[i]?.modifiers.includes('final') ?? false, decl?.params[i]?.range ?? method.owner.decl!.range, method));
    const result: B.BMethod = { symbol: method, params };
    // A variable arity of a generic type may be given an array of another: "unchecked" where it is declared.
    const spread = method.varargs ? params[params.length - 1].type : undefined;
    if (spread?.tag === 'array' && !isReifiable(spread) && !(decl && annotationNamed(decl.modifiers, 'SafeVarargs'))) this.unchecked = true;
    if (decl?.kind === 'ConstructorDecl' && decl.compact) result.compact = true;
    if (method.isConstructor && decl?.kind !== 'MethodDecl') {
      if (decl?.explicitCall) result.explicitCall = this.explicitCall(decl.explicitCall);
      // javac 21 adds no super() to a constructor calling super(…) or this(…) later, which is its error (#74).
      else if (!decl?.body.statements.some(st => st.kind === 'ExprStmt' && misplacedConstructorCall(st.expr))) {
        result.explicitCall = this.implicitSuper(method, decl?.kind === 'ConstructorDecl' ? decl.body.range : method.owner.decl!.range);
      }
    }
    if (!decl) return result;
    if (decl.kind === 'ConstructorDecl') {
      result.body = this.block(decl.body);
    } else if (decl.body) {
      result.body = this.block(decl.body);
    }
    return result;
  }

  /** The `super()` a constructor without `this(…)` or `super(…)` begins with; none when the superclass is Object. */
  private implicitSuper(ctor: MethodSymbol, range: A.Range): B.BMethod['explicitCall'] {
    const sup = ctor.owner.superclass;
    // An anonymous class's constructor passes its arguments to the superclass's (BNew.anonymous), so it has no super() of its own.
    if (!sup || sup.symbol === this.b.object || ctor.owner.isInterface || ctor.owner.kind === 'enum' || ctor.owner.kind === 'record' || ctor.owner.isAnonymous) return undefined;
    const chosen = this.chooseMethod(sup.symbol.constructors, [], ctor.decl ? range : this.keywordRange(ctor.owner), `constructor ${sup.symbol.name}`, sup);
    if (!chosen) return undefined;
    return { target: 'super', ctor: chosen.method, args: [], range, implicit: true };
  }

  private explicitCall(c: A.ExplicitConstructorCall): B.BMethod['explicitCall'] {
    const args = c.args.map(a => this.argExpr(a));
    if (c.qualifier) {
      this.error('qualified superclass constructor calls are not supported', c.range);
      return { target: c.target, args: this.resolveLoose(args), range: c.range };
    }
    const cls = c.target === 'this' ? this.ctx.cls : this.ctx.cls.superclass?.symbol;
    if (c.target === 'super' && this.ctx.cls.kind === 'enum') {
      this.error('call to super not allowed in enum constructor', c.range);
      return { target: c.target, args: this.resolveLoose(args), range: c.range };
    }
    if (!cls) return { target: c.target, args: this.resolveLoose(args), range: c.range };
    const chosen = this.chooseMethod(cls.constructors, args, c.range, `constructor ${cls.name}`, c.target === 'this' ? this.thisType(cls) : this.ctx.cls.superclass);
    if (!chosen) return { target: c.target, args: [], range: c.range };
    return { target: c.target, ctor: chosen.method, args: chosen.args, range: c.range };
  }

  /** `declaring` is the method whose parameters are being declared, which javac names without them. */
  private declareLocal(name: string, type: JType, kind: LocalKind, isFinal: boolean, range: A.Range, declaring?: MethodSymbol): LocalSymbol {
    const local = new LocalSymbol(name, type, kind, isFinal, range);
    if (kind !== 'local') local.hasInit = true;
    if (name !== '_') {
      // A lambda's parameters and locals can't shadow the enclosing method's; a local or anonymous class's can.
      let taken: LocalSymbol | undefined;
      for (let s: Scope | undefined = this.scope; s && !taken; s = s.boundary?.kind === 'class' ? undefined : s.parent) taken = s.vars.get(name);
      // A pattern variable can't take a local's name (#72), nor another pattern's while that is in scope.
      // javac doesn't report one whose type it has reported an error for, or a record's component, reported already.
      if (taken && !this.ctx.method?.synthetic && taken.type.tag !== 'error' && type.tag !== 'error') {
        // javac points at the name, which ends a pattern or parameter (`String s`).
        const at = kind !== 'pattern' && !declaring ? range : this.lastName(range, name);
        if (kind === 'pattern' && taken.kind === 'pattern' && !taken.introduced) this.error('illegal attempt to redefine an existing match binding', at);
        else this.error(`variable ${name} is already defined in ${declaring ? `${declaring.isConstructor ? 'constructor' : 'method'} ${declaring.isConstructor ? classText(declaring.owner) : declaring.name}` : this.placeName()}`, at);
      }
      this.scope.vars.set(name, local);
    }
    this.ctx.locals.push(local);
    return local;
  }

  /** The `(` before a parenthesized expression, where javac points at a switch's selector (#72); the expression's own range if none. */
  private openParenBefore(r: A.Range): A.Range {
    const open = this.source.lastIndexOf('(', r.start);
    if (open < 0 || /\n/.test(this.source.slice(open, r.start)) || this.source.slice(open + 1, r.start).trim() !== '') return r;
    const column = r.column - (r.start - open);
    return { start: open, end: open + 1, line: r.line, column, endLine: r.line, endColumn: column };
  }

  /** Where code is, as javac names it in "already defined in …": `method main(String[])`, `constructor Main(int)`. */
  private placeName(): string {
    const m = this.ctx.method;
    if (!m) return 'initializer';
    const params = m.params.map(p => typeText(p.type)).join(',');
    return m.isConstructor ? `constructor ${classText(m.owner)}(${params})` : `method ${m.name}(${params})`;
  }

  private inScope<T>(f: () => T): T {
    const saved = this.scope;
    this.scope = new Scope(saved);
    try {
      return f();
    } finally {
      this.scope = saved;
    }
  }

  // ── Statements ──

  private block(b: A.Block): B.BBlock {
    return this.inScope(() => ({ kind: 'Block', statements: b.statements.map(s => this.stmt(s)), range: b.range }));
  }

  /** What each bound condition's patterns declare where it is true, and where it is false (JLS §6.3.1). */
  private readonly matched = new WeakMap<B.BExpr, { t: LocalSymbol[]; f: LocalSymbol[] }>();

  private matchedBy(cond: B.BExpr | undefined): { t: LocalSymbol[]; f: LocalSymbol[] } {
    return (cond && this.matched.get(cond)) ?? { t: [], f: [] };
  }

  /** Bind with these pattern variables in scope. */
  private seeing<T>(locals: LocalSymbol[], bind: () => T): T {
    if (locals.length === 0) return bind();
    return this.inScope(() => {
      for (const l of locals) this.scope.vars.set(l.name, l);
      return bind();
    });
  }

  /** What `bind` binds, and the pattern variables declared in it. */
  private withPatterns<T extends object>(bind: () => T): T & { patterns?: LocalSymbol[] } {
    const from = this.ctx.locals.length;
    const node = bind();
    const patterns = this.ctx.locals.slice(from).filter(l => l.kind === 'pattern');
    return patterns.length ? { ...node, patterns } : node;
  }

  /** A condition's patterns' variables in scope in what follows its statement, if any. */
  private keep(locals: LocalSymbol[]): B.BPatternScope {
    for (const l of locals) {
      l.introduced = true;
      this.scope.vars.set(l.name, l);
    }
    return locals.length ? { kept: locals } : {};
  }

  private completes(s: B.BStmt): boolean {
    return completesNormally({ kind: 'Block', statements: [s], range: s.range }, this.flowClasses());
  }

  /**
   * Bind a statement or an initializer. javac reports what is wrong in one as
   * it finds it, the parts of an expression before the whole, wherever they
   * are in it (#157), so its errors go where it starts, in that order.
   */
  private asFound<T>(start: number, bind: () => T): T {
    const before = this.diagnostics.length;
    const result = bind();
    for (const d of this.diagnostics.slice(before)) if (d.kind === 'error' && !d.stage && !d.inFlow) d.order ??= start;
    return result;
  }

  /** Bind a lambda, a switch or an anonymous class, whose own statements are in an expression: found where it is. */
  private within<T>(bind: () => T): T {
    const before = this.diagnostics.length;
    const result = bind();
    const found = this.diagnostics.splice(before).sort(byOrder);
    for (const d of found) d.order = undefined;
    this.diagnostics.push(...found);
    return result;
  }

  private stmt(s: A.Stmt): B.BStmt {
    return this.asFound(s.range.start, () => this.statement(s));
  }

  private statement(s: A.Stmt): B.BStmt {
    const range = s.range;
    switch (s.kind) {
      case 'Block': return this.block(s);
      case 'LocalVarDecl': return this.withPatterns(() => this.localDecl(s));
      case 'LocalClassDecl': return this.localClass(s.decl, range);
      case 'ExprStmt': return this.withPatterns(() => ({ kind: 'ExprStmt', expr: this.statementExpr(s.expr), range }));
      case 'If': return this.ifStmt(s);
      case 'While': {
        const cond = this.withPatterns(() => ({ cond: this.inScope(() => this.condition(s.cond)) }));
        const { t, f } = this.matchedBy(cond.cond);
        const body = this.seeing(t, () => this.inScope(() => this.stmt(s.body)));
        // `while (!(o instanceof T t)) { … }` with no break out of it leaves t in scope after the loop (JLS §6.3.2.3, #70).
        return { kind: 'While', ...cond, body, ...(breaksOut(s.body) ? {} : this.keep(f)), range };
      }
      case 'DoWhile': {
        const body = this.inScope(() => this.stmt(s.body));
        const cond = this.withPatterns(() => ({ cond: this.inScope(() => this.condition(s.cond)) }));
        return { kind: 'DoWhile', body, ...cond, ...(breaksOut(s.body) ? {} : this.keep(this.matchedBy(cond.cond).f)), range };
      }
      case 'For': {
        const { loop, f } = this.inScope(() => {
          const init: B.BStmt[] = s.init === undefined ? []
            : Array.isArray(s.init) ? s.init.map(e => ({ kind: 'ExprStmt' as const, expr: this.statementExpr(e), range: e.range }))
            : [this.localDecl(s.init)];
          const cond = this.withPatterns(() => ({ cond: s.cond ? this.inScope(() => this.condition(s.cond!)) : undefined }));
          const { t, f } = this.matchedBy(cond.cond);
          return this.seeing(t, () => ({
            loop: { kind: 'For' as const, init, ...cond, update: s.update.map(e => this.statementExpr(e)), body: this.inScope(() => this.stmt(s.body)), range }, f,
          }));
        });
        return { ...loop, ...(breaksOut(s.body) ? {} : this.keep(f)) };
      }
      case 'ForEach': return this.forEach(s);
      case 'Labeled': {
        const { labels } = this.ctx;
        if (labels?.includes(s.label)) this.error(`label ${s.label} already in use`, range);
        this.ctx.labels = [...(labels ?? []), s.label];
        const body = this.stmt(s.body);
        this.ctx.labels = labels;
        return { kind: 'Labeled', label: s.label, body, range };
      }
      case 'SwitchStmt': return { kind: 'SwitchStmt', switch: this.switch_(s.selector, s.body, false, range).sw, range };
      case 'Break': return { kind: 'Break', label: s.label, range };
      case 'Continue': return { kind: 'Continue', label: s.label, range };
      case 'Return': return this.returnStmt(s);
      case 'Throw': return { kind: 'Throw', value: this.throwable(s.value, range), range };
      case 'Yield': return { kind: 'Yield', value: this.expr(s.value, this.yieldTarget), range };
      case 'Try': return this.tryStmt(s);
      case 'Synchronized': {
        const lock = this.expr(s.lock);
        if (!isLoose(lock.type) && (!isReference(lock.type) || lock.type.tag === 'null')) {
          this.error(`unexpected type\n  required: reference\n  found:    ${typeText(lock.type)}`, range);
        }
        return { kind: 'Synchronized', lock, body: this.block(s.body), range };
      }
      case 'Assert': return { kind: 'Assert', cond: this.condition(s.cond), message: s.message ? this.expr(s.message) : undefined, range };
      case 'Empty': return { kind: 'Empty', range };
      case 'Unsupported': return { kind: 'Unsupported', construct: s.construct, range } as B.BUnsupportedStmt;
    }
  }

  private ifStmt(s: A.If): B.BStmt {
    const cond = this.withPatterns(() => ({ cond: this.inScope(() => this.condition(s.cond)) }));
    const { t, f } = this.matchedBy(cond.cond);
    const then = this.seeing(t, () => this.inScope(() => this.stmt(s.then)));
    const otherwise = s.else ? this.seeing(f, () => this.inScope(() => this.stmt(s.else!))) : undefined;
    // After `if (!(o instanceof T t)) return;` t stays in scope: only there can the if end normally (JLS §6.3.2.2).
    let kept: LocalSymbol[] = [];
    if (t.length + f.length > 0) {
      const afterThen = this.completes(then), afterElse = !otherwise || this.completes(otherwise);
      if (afterThen !== afterElse) kept = afterThen ? t : f;
    }
    return { kind: 'If', ...cond, then, else: otherwise, ...this.keep(kept), range: s.range };
  }

  private localDecl(s: A.LocalVarDecl): B.BLocalDecl {
    const isFinal = s.modifiers.includes('final');
    this.declarer.checkAnnotations(s.modifiers, 'local', this.ctx.cls, this.typeContext());

    const declarators = s.declarators.map(d => {
      let declared: JType = s.type.kind === 'VarType' ? DYNAMIC : this.resolveType(s.type);
      for (let i = 0; i < d.dims; i++) declared = arrayOf(declared);
      if (s.type.kind === 'VarType') {
        if (!d.init) this.error("cannot infer type for local variable " + d.name + "\n  (cannot use 'var' on variable without initializer)", d.range);
        if (d.init?.kind === 'ArrayInit') this.error(`cannot infer type for local variable ${d.name}\n  (array initializer needs an explicit target-type)`, d.range);
        if (d.init?.kind === 'Literal' && d.init.type === 'null') this.error(`cannot infer type for local variable ${d.name}\n  (variable initializer is 'null')`, d.range);
        if (d.init?.kind === 'Lambda' || d.init?.kind === 'MethodRef') {
          this.error(`cannot infer type for local variable ${d.name}\n  (${d.init.kind === 'Lambda' ? 'lambda expression' : 'method reference'} needs an explicit target-type)`, d.range);
          return { local: this.declareLocal(d.name, ERROR, 'local', isFinal, d.range), range: d.range };
        }
      }
      // A variable is in scope in its own initializer (where reading it is javac's "might not have been initialized").
      const local = this.declareLocal(d.name, declared, 'local', isFinal, d.range);
      local.hasInit = d.init !== undefined;
      let init: B.BExpr | undefined;
      if (d.init) {
        if (s.type.kind === 'VarType' && d.init.kind !== 'ArrayInit') {
          init = this.expr(d.init);
          local.type = init.type.tag === 'null' ? ERROR : upward(init.type);
        } else {
          init = this.initializer(d.init, declared);
        }
        if (isFinal) local.constant = constantOf(init);
      }
      return { local, init, range: d.range };
    });
    return { kind: 'LocalDecl', declarators, range: s.range };
  }

  /** A variable's initializer: an array initializer, or an expression converted to the variable's type. */
  private initializer(init: A.Expr | A.ArrayInit, type: JType): B.BExpr {
    if (init.kind === 'ArrayInit') return this.arrayLiteral(init, type);
    return this.assignConvert(this.expr(init, type), type, init.range, 'assignment');
  }

  private arrayLiteral(init: A.ArrayInit, type: JType): B.BExpr {
    if (type.tag !== 'array') {
      if (!isLoose(type)) this.error(`illegal initializer for ${typeText(type)}`, init.range);
      return this.errorExpr(init.range);
    }
    const elements = init.elements.map(e => (e.kind === 'ArrayInit' ? this.arrayLiteral(e, type.component) : this.assignConvert(this.expr(e, type.component), type.component, e.range, 'assignment')));
    return { kind: 'ArrayLiteral', type, elements, range: init.range };
  }

  private forEach(s: A.ForEach): B.BStmt {
    return this.inScope(() => {
      const iterable = this.expr(s.iterable);
      const t = this.receiving(actualType(iterable));
      let element: JType;
      let overArray = false;
      if (t.tag === 'array') {
        element = t.component;
        overArray = true;
      } else if (isLoose(t)) {
        element = DYNAMIC;
      } else {
        const it = asSuper(t, this.lib.byName('Iterable')!);
        if (!it) {
          this.error(`for-each not applicable to expression type\n  required: array or java.lang.Iterable\n  found:    ${typeText(t)}`, s.iterable.range);
          element = ERROR;
        } else {
          element = it.args.length ? readType(it.args[0], this.objectType) : this.objectType;
        }
      }
      const d = s.variable.declarators[0];
      let declared: JType = s.variable.type.kind === 'VarType' ? upward(element) : this.resolveType(s.variable.type);
      for (let i = 0; i < d.dims; i++) declared = arrayOf(declared);
      const source = new LocalSymbol('$element', element, 'foreach', false, s.iterable.range);
      source.elementOf = { array: overArray ? iterable : undefined };
      const given: B.BExpr = { kind: 'Local', local: source, type: element, range: d.range };
      const cast = !overArray && !isLoose(element) && assignable(element, declared, this.b);
      const conv = this.assignConvert(cast ? this.castFrom(this.objectType, given, declared) : given, declared, s.iterable.range, 'assignment');
      const local = this.declareLocal(d.name, declared, 'foreach', s.variable.modifiers.includes('final'), d.range);
      const body = this.inScope(() => this.stmt(s.body));
      return { kind: 'ForEach', local, iterable, overArray, element: conv, elementSource: source, body, range: s.range };
    });
  }

  private returnStmt(s: A.Return): B.BStmt {
    const expected = this.ctx.returnType;
    // In a lambda whose result type is being inferred: its returns' types are what it gives.
    const inLambda = this.ctx.inLambda ? 'bad return type in lambda expression\n    ' : '';
    if (this.ctx.lambdaReturns && s.value) {
      const value = this.expr(s.value);
      this.ctx.lambdaReturns.push(value.type);
      return { kind: 'Return', value, range: s.range };
    }
    if (!s.value) {
      if (expected.tag !== 'void' && !isLoose(expected)) this.misfits(`${inLambda}missing return value`, s.range);
      return { kind: 'Return', range: s.range };
    }
    if (expected.tag === 'void') {
      const value = this.expr(s.value);
      this.misfits(`${inLambda}unexpected return value`, this.preferred(s.value.range));
      return { kind: 'Return', value, range: s.range };
    }
    const value = this.expr(s.value, expected);
    return { kind: 'Return', value: inLambda ? this.lambdaResult(value, expected, s.value.range) : this.assignConvert(value, expected, s.value.range, 'return'), range: s.range };
  }

  private throwable(e: A.Expr, statement: A.Range): B.BExpr {
    const value = this.expr(e);
    const throwable = this.lib.byName('Throwable')!;
    if (!isLoose(value.type) && value.type.tag !== 'null' && !isSubtype(value.type, classType(throwable), this.b)) {
      this.error(`incompatible types: ${typeText(value.type)} cannot be converted to Throwable`, statement);
    }
    return value;
  }

  private tryStmt(s: A.Try): B.BStmt {
    return this.inScope(() => {
      const closeable = classType(this.lib.byName('AutoCloseable')!);
      const resources = s.resources.map(r => {
        const resource = 'declarators' in r ? this.localDecl(r) : this.expr(r);
        const [type, at] = 'declarators' in resource ? [resource.declarators[0].local.type, resource.declarators[0].range] : [resource.type, this.preferred(r.range)];
        if (!isLoose(type) && !isSubtype(type, closeable, this.b)) {
          this.error(`incompatible types: try-with-resources not applicable to variable type\n    (${typeText(type)} cannot be converted to AutoCloseable)`, at);
        }
        return resource;
      });
      const block = this.block(s.block);
      const catches = s.catches.map(c => this.inScope(() => {
        const types: ClassT[] = [];
        for (const node of c.types) {
          const t = this.resolveType(node);
          if (isLoose(t)) continue;
          if (t.tag === 'typevar') {
            this.error(`unexpected type\n  required: class\n  found:    type parameter ${typeText(t)}`, typeRange(node, this.source));
            continue;
          }
          if (t.tag !== 'class' || !isThrowableClass(t.symbol)) {
            this.error(`incompatible types: ${typeText(t)} cannot be converted to Throwable`, typeRange(node, this.source));
            continue;
          }
          // The alternatives of a multi-catch must be unrelated (JLS §14.20).
          const other = types.find(o => isSubclassSym(t.symbol, o.symbol) || isSubclassSym(o.symbol, t.symbol));
          if (other) {
            const [sub, sup] = isSubclassSym(t.symbol, other.symbol) ? [t, other] : [other, t];
            this.error(`Alternatives in a multi-catch statement cannot be related by subclassing\n  Alternative ${typeText(sub)} is a subclass of alternative ${typeText(sup)}`, typeRange(node, this.source));
          }
          types.push(t);
        }
        const caught = types.length === 1 ? types[0] : this.lub(types);
        // javac points at the parameter's name.
        const local = this.declareLocal(c.name, caught, 'catch', c.modifiers.includes('final'), this.after(c.types[c.types.length - 1].range, c.name.length, c.name) ?? c.range);
        return { types: types.map(t => t.symbol), local, body: this.block(c.body), range: c.range };
      }));
      return { kind: 'Try', resources, block, catches, finally: s.finally ? this.block(s.finally) : undefined, range: s.range };
    });
  }

  /** What the enclosing switch expression's values are converted to, for its `yield`s. */
  private yieldTarget?: JType;

  private switch_(selectorNode: A.Expr, body: A.SwitchBody, isExpression: boolean, range: A.Range, target?: JType): { sw: B.BSwitch; type: JType; results: JType[] } {
    const outer = this.yieldTarget;
    if (isExpression) this.yieldTarget = target;
    try {
      return this.switchBody(selectorNode, body, isExpression, range, target);
    } finally {
      this.yieldTarget = outer;
    }
  }

  private switchBody(selectorNode: A.Expr, body: A.SwitchBody, isExpression: boolean, range: A.Range, target?: JType): { sw: B.BSwitch; type: JType; results: JType[] } {
    return this.inScope(() => {
      let selector = this.expr(selectorNode);
      const st = selector.type;
      const labels = body.kind === 'rules' ? body.rules.map(r => r.label) : body.groups.map(g => g.label);
      const patterns = labels.some(l => l.patterns.length > 0 || l.isNull);
      let selectorKind: B.BSwitch['selectorKind'];
      const unboxed = primitiveOf(st);
      if (this.isString(st)) selectorKind = 'string';
      else if (!patterns && unboxed && ['int', 'char', 'short', 'byte'].includes(unboxed.name)) {
        selectorKind = 'number';
        selector = this.convertTo(selector, unboxed, 'unbox');
      } else if (st.tag === 'class' && st.symbol.kind === 'enum') selectorKind = 'enum';
      else if (isLoose(st) && !patterns) selectorKind = 'number';
      else selectorKind = 'pattern';
      // javac's checks of a switch (#72): the selector's type, labels of its type, no label twice, and (below) exhaustiveness.
      const badSelector = st.tag === 'primitive' && ['long', 'float', 'double', 'boolean'].includes(st.name);
      if (badSelector) this.error(`selector type ${typeText(st)} is not allowed`, this.openParenBefore(selectorNode.range));
      const seen = new Set<string>();
      let defaults = 0;
      const caseOf = (label: A.SwitchLabel): { labels: B.BCaseLabel[]; guard?: B.BExpr } => {
        const out: B.BCaseLabel[] = [];
        if (label.isDefault || label.nullDefault) {
          if (defaults++ > 0) this.error('duplicate default label', label.range);
        }
        if (label.isDefault) out.push({ kind: 'default' });
        if (label.isNull) {
          if (st.tag === 'primitive') this.error(`incompatible types: ${this.mismatch(NULL, st)}`, this.inside(label.range, 'null'));
          out.push({ kind: 'null' });
        }
        if (label.nullDefault) out.push({ kind: 'default' });
        for (const c of label.constants) {
          // `case RED`, or (Java 21) `case Color.RED`.
          if (selectorKind === 'enum' && c.kind === 'Name') {
            const name = c.parts[c.parts.length - 1].name;
            const enumCls = (st as ClassT).symbol;
            const constant = enumCls.fields.get(name)?.enumOrdinal !== undefined;
            // Any other name, or another class's constant, is looked up as an expression of the enum's type.
            const value = constant && c.parts.length === 1 ? undefined : this.expr(c);
            if (value && !isLoose(value.type) && !assignable(value.type, st, this.b)) this.error(`incompatible types: ${this.mismatch(value.type, st)}`, this.preferred(c.range));
            else if (!constant && value?.type.tag !== 'error') this.error('an enum switch constant case label must be an enumeration constant', this.preferred(c.range));
            else if (constant && seen.has(`enum:${name}`)) this.error('duplicate case label', c.range);
            seen.add(`enum:${name}`);
            out.push({ kind: 'enum', name });
            continue;
          }
          const bound = this.expr(c, selectorKind === 'number' && unboxed ? unboxed : undefined);
          const value = constantOf(bound);
          if (selectorKind === 'pattern' && bound.kind === 'StaticField' && bound.field.enumOrdinal !== undefined && assignable(bound.type, st, this.b)) {
            // `case Suit.CLUBS` of an interface the enum implements (Java 21).
            const { name, owner } = bound.field;
            if (seen.has(`enum:${owner.binaryName}.${name}`)) this.error('duplicate case label', c.range);
            seen.add(`enum:${owner.binaryName}.${name}`);
            out.push({ kind: 'enum', name, owner });
          } else if (value === undefined) this.error(selectorKind === 'string' ? 'constant string expression required' : 'constant expression required', c.range);
          else {
            if (!badSelector && !isLoose(st) && !isLoose(bound.type) && !assignable(bound.type, st, this.b, typeof value === 'boolean' ? undefined : value)) {
              this.error(`incompatible types: ${this.mismatch(bound.type, st)}`, c.range);
            } else if (selectorKind === 'pattern' && !badSelector && !(unboxed && ['int', 'char', 'short', 'byte'].includes(unboxed.name))) {
              this.error(`constant label of type ${typeText(bound.type)} is not compatible with switch selector type ${typeText(st)}`, c.range);
            } else if (seen.has(`${typeof value}:${value}`)) {
              this.error('duplicate case label', label.range);
            }
            seen.add(`${typeof value}:${value}`);
            out.push({ kind: 'constant', value });
          }
        }
        for (const p of label.patterns) out.push({ kind: 'pattern', pattern: this.pattern(p, badSelector ? ERROR : st, p.range, true) });
        if (!label.guard) return { labels: out };
        const outerGuard = this.guard;
        this.guard = label.guard.range;
        const guard = this.condition(label.guard);
        this.guard = outerGuard;
        for (const l of this.matchedBy(guard).t) this.scope.vars.set(l.name, l);
        if (constantOf(guard) === false) this.error("this case label has a guard that is a constant expression with value 'false'", this.preferred(label.guard.range));
        return { labels: out, guard };
      };
      const cases: B.BSwitchCase[] = [];
      const values: B.BExpr[] = [];
      if (body.kind === 'rules') {
        for (const r of body.rules) {
          this.inScope(() => {
            const { labels: ls, guard } = caseOf(r.label);
            if (r.body.kind === 'Block') {
              cases.push({ labels: ls, guard, body: [this.block(r.body)], range: r.range });
            } else if (r.body.kind === 'Throw') {
              cases.push({ labels: ls, guard, body: [{ kind: 'Throw', value: this.throwable(r.body.value, r.body.range), range: r.body.range }], range: r.range });
            } else {
              const value = this.expr(r.body, isExpression ? target : undefined);
              if (isExpression) {
                values.push(value);
                cases.push({ labels: ls, guard, body: [], value, range: r.range });
              } else {
                cases.push({ labels: ls, guard, body: [{ kind: 'ExprStmt', expr: value, range: r.body.range }], range: r.range });
              }
            }
          });
        }
      } else {
        // A switch block's groups share one scope.
        for (const g of body.groups) {
          // What its patterns declare is in scope in its own statements only.
          const { node: { labels: ls, guard }, locals } = this.matching(() => caseOf(g.label));
          for (const l of locals) this.scope.vars.set(l.name, l);
          cases.push({ labels: ls, guard, body: g.statements.map(st2 => this.stmt(st2)), range: g.range });
          for (const l of locals) if (this.scope.vars.get(l.name) === l) this.scope.vars.delete(l.name);
        }
        this.checkFallThrough(body.groups);
      }
      if (!badSelector && !isLoose(st)) this.checkCaseOrder(labels, cases, st);
      // A switch expression, or a switch with patterns or an Object-like selector, must cover every value (JLS §14.11.1.1).
      const enhanced = patterns || selectorKind === 'pattern';
      if (isExpression && labels.length === 0) this.error('switch expression does not have any case clauses', range);
      else if ((isExpression || enhanced) && !badSelector && !isLoose(st) && !labels.some(l => l.isDefault || l.nullDefault)) {
        const rows = cases.filter(c => !isGuarded(c)).flatMap(c => c.labels.flatMap(l => (l.kind === 'pattern' ? [[l.pattern]] : [])));
        const enums = [...new Set(cases.flatMap(c => c.labels.flatMap(l => (l.kind === 'enum' && l.owner ? [l.owner] : []))))];
        const named = (e: ClassSymbol, prefix: string) => [...e.fields.values()].every(x => x.enumOrdinal === undefined || seen.has(`enum:${prefix}${x.name}`));
        if (st.tag === 'class' && st.symbol.kind === 'enum' && named(st.symbol, '')) enums.push(st.symbol);
        const covered = covers(rows, [st], this.b, enums.filter(e => e === (st as ClassT).symbol || named(e, `${e.binaryName}.`)));
        if (!covered) this.diagnostics.push({ kind: 'error', message: `the switch ${isExpression ? 'expression' : 'statement'} does not cover all possible input values`, range, inFlow: true });
      }
      // A switch expression's type (JLS §15.28.1): in an assignment context, its target's (a poly expression, so
      // `Object o = switch … { case 1 -> 3; default -> 2.5; }` keeps the Integer, #76, and each value of a
      // `byte b = switch …` may be a constant that fits, #111); else its values', as for ?: (yields are typed when bound).
      let type: JType = VOID;
      let results: JType[] = [];
      if (isExpression) {
        const yielded = collectYields(cases);
        const all = [...values, ...yielded];
        results = all.flatMap(v => this.switchResults.get(v) ?? [v.type]);
        const poly = target && !isLoose(target) && target.tag !== 'void' && all.length > 0;
        if (all.length === 0 && labels.length > 0) this.error('switch expression does not have any result expressions', range);
        type = poly ? target : all.length ? all.slice(1).reduce<JType>((t, v) => this.conditionalType(t, v.type, undefined), all[0].type) : ERROR;
        const convert = (v: B.BExpr) => this.assignConvert(v, type, v.range, 'assignment', poly ? 'bad type in switch expression' : undefined);
        for (const c of cases) if (c.value) c.value = convert(c.value);
        convertYields(cases, convert);
      }
      return { sw: { selector, selectorKind, arrow: body.kind === 'rules', cases, exhaustive: isExpression || enhanced, range }, type, results };
    });
  }

  /** A pattern's variables are set only where it matched: code can't be reached from a label with other variables (JLS §14.11.1). */
  private checkFallThrough(groups: A.SwitchGroup[]): void {
    let fallsIn = false;
    groups.forEach((g, i) => {
      const first = g.label.patterns[0];
      if (first && patternNames(first).length > 0) {
        if (fallsIn && g.statements.length > 0) this.error('illegal fall-through to a pattern', first.range);
        else if (g.statements.length === 0 && groups.slice(i + 1).some(x => x.statements.length > 0)) this.error('illegal fall-through from a pattern', first.range);
      }
      fallsIn = g.statements.length === 0 || canCompleteNormally(g.statements[g.statements.length - 1]);
    });
  }

  /** A label an earlier one leaves nothing to match, and more than one that matches everything (JLS §14.11.1). */
  private checkCaseOrder(labels: A.SwitchLabel[], cases: B.BSwitchCase[], st: JType): void {
    const dominated = 'this case label is dominated by a preceding case label';
    const before: B.BPattern[] = [];
    let byDefault = false, byNullDefault = false, total = false;
    labels.forEach((label, i) => {
      const { labels: bound } = cases[i];
      if (label.patterns.length > 1) {
        const other = label.patterns.slice(1).find(p => patternNames(p).length > 0) ?? (patternNames(label.patterns[0]).length > 0 ? label.patterns[1] : undefined);
        if (other) this.error('illegal fall-through from a pattern', other.range);
      }
      if (label.isDefault || label.nullDefault) {
        if (total) this.error('switch has both an unconditional pattern and a default label', label.isDefault ? label.range : this.inside(label.range, 'default'));
        byDefault = true;
        byNullDefault ||= label.nullDefault;
      }
      label.constants.forEach(c => {
        if (byNullDefault || before.some(p => p.kind === 'type' && isSubtype(erasure(this.boxed(st)), erasure(p.type), this.b))) this.error(dominated, c.range);
      });
      const patterns = bound.flatMap(l => (l.kind === 'pattern' ? [l.pattern] : []));
      patterns.forEach((p, k) => {
        const { range } = label.patterns[k];
        const guarded = isGuarded(cases[i]);
        const matchesAll = !guarded && p.kind === 'type' && !isLoose(p.type) && isSubtype(erasure(this.boxed(st)), erasure(p.type), this.b);
        if (matchesAll && total) this.error('duplicate unconditional pattern', range);
        else if (matchesAll && byDefault) this.error('switch has both an unconditional pattern and a default label', range);
        else if (byDefault || before.some(q => dominates(q, p, this.b))) this.error(dominated, range);
        total ||= matchesAll;
        if (!guarded) before.push(p);
      });
    });
  }

  /**
   * A pattern a value of type `from` is matched against (JLS §14.30), its
   * variables declared; `at` is where javac points if it can't be one.
   */
  private pattern(p: A.Pattern | A.MatchAllPattern, from: JType, at: A.Range, isTopLevel = false): B.BPattern {
    if (p.kind === 'MatchAllPattern') return { kind: 'any' };
    if (p.kind === 'TypePattern') {
      const inferred = p.type.kind === 'VarType';
      const type = inferred ? upward(readType(from, this.objectType)) : this.resolveType(p.type);
      if (!inferred && isPrimitive(type) && isTopLevel) this.error(`unexpected type\n  required: class or array\n  found:    ${typeText(type)}`, at);
      else if (!inferred) this.checkPattern(from, type, at);
      return { kind: 'type', type, binding: this.declareLocal(p.name, type, 'pattern', p.modifiers.includes('final'), p.range), total: !(type.tag === 'dynamic' && type.gap) && isSubtype(erasure(from), erasure(type), this.b) };
    }
    let type = this.resolveType(p.type);
    if (type.tag === 'class' && type.symbol.kind !== 'record') {
      this.error(`deconstruction patterns can only be applied to records, ${typeText(type)} is not a record`, p.range);
      type = ERROR;
    } else if (type.tag !== 'class' && !isLoose(type)) {
      this.error(`deconstruction patterns can only be applied to records, ${typeText(type)} is not a record`, p.range);
      type = ERROR;
    }
    if (type.tag !== 'class') {
      for (const c of p.components) this.pattern(c, ERROR, c.range);
      return { kind: 'any' };
    }
    // Named without its type arguments, a generic record has those the value's type says.
    const record: ClassT = type.args.length === 0 && type.symbol.typeParams.length > 0 ? inferRecordType(type, this.thisType(type.symbol), upward(from)) : type;
    this.checkPattern(from, type, at);
    const fields = [...record.symbol.fields.values()].filter(f => f.recordComponent);
    const types = fields.map(f => this.memberType(record, record.symbol, f.type));
    const patterns = p.components.map((c, i) => this.pattern(c, types[i] ?? ERROR, c.range));
    if (patterns.length !== fields.length) {
      const found = patterns.map(q => (q.kind === 'any' ? ERROR : q.type));
      this.error(`incorrect number of nested patterns\n  required: ${types.map(typeText).join(',')}\n  found: ${found.map(typeText).join(',')}`, p.range);
      return { kind: 'any' };
    }
    return {
      kind: 'record',
      type: record,
      parts: fields.map((f, i) => ({ method: record.symbol.methods.get(f.name)!.find(m => m.arity === 0)!, type: types[i], pattern: patterns[i] })),
    };
  }

  /** Can a value of a type be matched against another (JLS §14.30.3)? A primitive only against its own type. */
  private checkPattern(from: JType, to: JType, at: A.Range): void {
    if (isLoose(from) || isLoose(to)) return;
    if (!castable(from, to, this.b)) this.error(`incompatible types: ${typeText(from)} cannot be converted to ${typeText(to)}`, at);
    else if ((isPrimitive(from) || isPrimitive(to)) && !sameType(from, to)) this.error(`incompatible types: pattern of type ${typeText(to)} is not applicable at ${typeText(from)}`, at);
    else if (!isReifiable(to) && this.isUncheckedCast(from, to)) this.error(`${typeText(from)} cannot be safely cast to ${typeText(to)}`, at);
  }

  /** The first place a word is in a range of the source, else the range itself. */
  private inside(range: A.Range, word: string): A.Range {
    const at = this.source.indexOf(word, range.start);
    return at < range.start || at >= range.end ? range : this.between({ ...range, end: range.start, endLine: range.line, endColumn: range.column - 1 }, range, word.length, word) ?? this.between({ ...range, end: range.start, endLine: range.line, endColumn: range.column - 1 }, { ...range, start: range.end }, word.length, word) ?? range;
  }

  /** A name that ends a range (`String s`). */
  private lastName(range: A.Range, name: string): A.Range {
    return { start: range.end - name.length, end: range.end, line: range.endLine, column: range.endColumn - name.length + 1, endLine: range.endLine, endColumn: range.endColumn };
  }


  // ── Expressions ──

  /** A boolean condition (a Boolean is unboxed). */
  private condition(e: A.Expr): B.BExpr {
    const bound = this.expr(e, BOOLEAN);
    return this.assignConvert(bound, BOOLEAN, e.range, 'condition');
  }

  /** Bind an expression; `expected` is the type its context wants (for `new ArrayList<>()` and generic results). */
  expr(e: A.Expr, expected?: JType): B.BExpr {
    return this.valueOf(this.uncaptured(e, expected));
  }

  /** An expression whose value is taken, which captures its type. */
  private valueOf(e: B.BExpr): B.BExpr {
    if (CAPTURED.has(e.kind)) e.type = this.capture(e.type);
    return e;
  }

  /** The type of a value whose member is used: a type variable's is its bound's (`T extends List<? extends Number>`). */
  private receiving(t: JType): JType {
    if (t.tag !== 'typevar') return this.capture(t);
    const bound = this.capture(t.bound);
    return bound === t.bound ? t : bound;
  }

  /**
   * Capture conversion (JLS §5.1.10, #149): the type of a value of type
   * `List<? extends Number>` is a List of some one type, a fresh type
   * variable with the wildcard's bound and its parameter's. So its elements
   * can be read as Numbers, and nothing but null can be added to it.
   */
  private capture(t: JType): JType {
    if (t.tag !== 'class' || t.args.length !== t.symbol.typeParams.length) return t;
    const outer = t.outer && (this.capture(t.outer) as ClassT);
    if (!t.args.some(a => a.tag === 'wildcard')) return outer === t.outer ? t : { ...t, outer };
    const args = t.args.map((a): JType => (a.tag === 'wildcard' ? { tag: 'typevar', name: 'CAP', bound: this.objectType, id: nextTypeVarId++, captured: a } : a));
    const map = new Map(t.symbol.typeParams.map((p, i) => [p.id, args[i]]));
    args.forEach((a, i) => {
      if (a.tag !== 'typevar' || t.args[i].tag !== 'wildcard') return;
      const declared = substitute(t.symbol.typeParams[i].bound, map), own = a.captured!.kind === 'extends' ? a.captured!.bound! : declared;
      a.bound = isSubtype(own, declared, this.b) || own.tag !== 'class' || declared.tag !== 'class' ? own
        : isSubtype(declared, own, this.b) ? declared : this.declarer.intersection([own, declared]);
    });
    return { ...classType(t.symbol, args), ...(outer ? { outer } : {}) };
  }

  /** An expression with its type as declared: what can be assigned to a variable is its type's, wildcards and all. */
  private uncaptured(e: A.Expr, expected?: JType): B.BExpr {
    const range = e.range;
    this.exprAt.set(range, e);
    switch (e.kind) {
      case 'Literal': return this.literal(e);
      case 'Name': {
        // A field of a class JavaTutor lacks (BigInteger.ONE, #71): unsupported, not "cannot find symbol".
        const unsupported = this.unsupportedLibrary(e);
        if (unsupported) return unsupported;
        const m = this.name(e);
        if (m.kind === 'expr') return Object.assign(m.expr, { range });
        if (m.kind !== 'error') this.declarer.notFound(`variable ${e.parts[e.parts.length - 1].name}`, this.ctx.cls, range);
        return this.errorExpr(range);
      }
      case 'This': {
        if (e.qualifier) {
          // Outer.this: the enclosing instance of class Outer.
          const q = this.name(e.qualifier);
          if (q.kind !== 'type') {
            if (q.kind !== 'error') this.declarer.notFound(`class ${e.qualifier.parts.map(p => p.name).join('.')}`, undefined, e.qualifier.range);
            return this.errorExpr(range);
          }
          return this.enclosingThis(q.type.symbol, range, 'variable this') ?? this.errorExpr(range);
        }
        if (this.ctx.isStatic) {
          this.error('non-static variable this cannot be referenced from a static context', range);
        }
        this.markThisUse();
        return { kind: 'This', cls: this.ctx.cls, type: this.thisType(this.ctx.cls), range };
      }
      case 'Super': return this.unsupportedExpr("Members reached through 'super' (super.name)", range);
      case 'Parens': return this.uncaptured(e.expr, expected);
      case 'FieldAccess': return this.fieldAccess(e);
      case 'ArrayAccess': {
        const array = this.expr(e.array);
        const index = this.index(e.index);
        if (array.type.tag !== 'array') {
          if (!isLoose(array.type)) this.diagnostics.push({ kind: 'error', message: `array required, but ${typeText(array.type)} found`, range: this.preferred(range) });
          return { kind: 'ArrayElement', array, index, type: isLoose(array.type) ? DYNAMIC : ERROR, range };
        }

        return { kind: 'ArrayElement', array: this.used(array, array.type), index, type: array.type.component, range };
      }
      case 'MethodCall': return this.call(e, expected);
      case 'NewObject': return this.newObject(e, expected);
      case 'NewArray': return this.newArray(e);
      case 'ArrayInit':
        if (expected && expected.tag === 'array') return this.arrayLiteral(e, expected);
        this.error('illegal start of expression', range);
        return this.errorExpr(range);
      case 'Unary': return this.unary(e);
      case 'IncDec': return this.incDec(e);
      case 'Binary': return this.binary(e);
      case 'Assign': return this.assign(e);
      case 'Conditional': return this.conditional(e, expected);
      case 'Cast': return this.cast(e);
      case 'InstanceOf': return this.instanceOf(e);
      case 'Lambda': case 'MethodRef': {
        const what = e.kind === 'Lambda' ? 'lambda expression' : 'method reference';
        if (!expected) {
          this.error(`${what} not expected here`, range);
          return this.errorExpr(range);
        }
        if (isLoose(expected)) return this.notFunctional(expected, range).node;
        return this.bindFunctional(e, expected, false).node;
      }
      case 'ClassLiteral': return this.classLiteral(e);
      case 'SwitchExpr': {
        const { sw, type, results } = this.within(() => this.switch_(e.selector, e.body, true, range, expected));
        const node: B.BExpr = { kind: 'SwitchExpr', switch: sw, type, range };
        if (results.some(t => !sameType(t, results[0]))) this.switchResults.set(node, results);
        return node;
      }
      case 'Unsupported': return this.unsupportedExpr(e.construct === 'string templates' ? 'String templates' : e.construct, range);
    }
  }

  private literal(e: A.Literal): B.BExpr {
    const range = e.range;
    switch (e.type) {
      case 'int': case 'long': {
        const parsed = integerLiteralValue(e.text);
        if (!parsed) {
          this.error(`integer number too large`, range);
          return this.errorExpr(range);
        }
        return { kind: 'Const', value: parsed.value, type: parsed.type === 'int' ? INT : LONG, range };
      }
      case 'float': case 'double': {
        const parsed = floatingLiteralValue(e.text);
        if (!parsed) {
          // Out of range: infinite as a float or double, or a nonzero literal that rounds to zero.
          const large = /^0[xX]/.test(e.text) ? !/[pP]-/.test(e.text) : Math.abs(Number(e.text.replace(/_/g, '').replace(/[fFdD]$/, ''))) >= 1;
          this.error(`floating-point number too ${large ? 'large' : 'small'}`, range);
          return this.errorExpr(range);
        }
        return { kind: 'Const', value: parsed.value, type: primitive(parsed.type), range };
      }
      case 'boolean': return { kind: 'Const', value: e.text === 'true', type: BOOLEAN, range };
      case 'char': return { kind: 'Const', value: charLiteralValue(e.text), type: CHAR, range };
      case 'String': return { kind: 'Const', value: e.textBlock ? textBlockValue(e.text) : stringLiteralValue(e.text), type: this.stringType, range };
      case 'null': return { kind: 'Const', value: null, type: NULL, range };
    }
  }

  private index(e: A.Expr): B.BExpr {
    return this.assignConvert(this.expr(e, INT), INT, e.range, 'index');
  }

  // ── Names ──

  /** Classify a (possibly dotted) name, JLS §6.5.2: left to right, each part a variable, a field, a type or a package. */
  private name(n: A.Name, qualifier = false): NameMeaning {
    // javac takes an unknown first name for a package's, and what must then be a type in it (the qualifier of a field
    // or a method, two names or more) for a class in a package that doesn't exist (#74): `system.out.println`.
    const typeParts = qualifier ? n.parts.length : n.parts.length - 1;
    let meaning = typeParts >= 2 ? this.lookupSimple(n.parts[0]) : this.simpleName(n.parts[0]);
    if (!meaning) {
      this.error(`package ${n.parts.slice(0, typeParts - 1).map(p => p.name).join('.')} does not exist`, this.selectRange(n.parts[typeParts - 1].range));
      return { kind: 'error' };
    }
    for (let i = 1; i < n.parts.length && meaning.kind !== 'error'; i++) {
      const part = n.parts[i];
      const range = { ...n.range, end: part.range.end, endLine: part.range.endLine, endColumn: part.range.endColumn };
      meaning = this.memberOf(meaning, part, range);
    }
    return meaning;
  }

  private simpleName(part: A.NamePart): NameMeaning {
    const meaning = this.lookupSimple(part);
    if (meaning) return meaning;
    this.declarer.notFound(`variable ${part.name}`, this.ctx.cls, part.range);
    return { kind: 'error' };
  }

  /** What a simple name names, if anything: a local, a field, a statically imported field, a type or a package. */
  private lookupSimple(part: A.NamePart): NameMeaning | undefined {
    const range = part.range;
    const local = this.lookupLocal(part.name, range);
    if (local) return { kind: 'expr', expr: { kind: 'Local', local, type: local.type, range } };
    const field = this.fieldInScope(part.name, range);
    if (field) return field;
    for (const imp of this.staticImports) {
      if (imp.member && imp.member !== part.name) continue;
      const f = imp.cls.fields.get(part.name);
      if (f?.isStatic) return { kind: 'expr', expr: { kind: 'StaticField', field: f, type: f.type, range } };
    }
    const type = this.declarer.findType(part.name, this.typeContext());
    if (type) return { kind: 'type', type: classType(type) };
    if (PACKAGE_PREFIXES.has(part.name)) return { kind: 'package', name: part.name };
    return undefined;
  }

  /** A field named by a simple name: of this class (or a supertype), else of an enclosing class, through its enclosing instance. */
  private fieldInScope(name: string, range: A.Range, from: ClassSymbol = this.ctx.cls): NameMeaning | undefined {
    for (let c: ClassSymbol | undefined = from; c; c = c.outer) {
      const found = this.fieldOf(c, name);
      if (!found) continue;
      const { field, denied, ambiguous } = found;
      if (denied) {
        // javac goes on to look in the enclosing classes, and reports this one if they have none.
        if (!ambiguous) for (let o = c.outer; o; o = o.outer) if (findField(o, name)) return this.fieldInScope(name, range, o);
        this.error(denied, range);
        return { kind: 'error' };
      }
      if (field.isStatic) return { kind: 'expr', expr: { kind: 'StaticField', field, type: field.type, range } };
      const self = this.enclosingThis(c, range, `variable ${name}`);
      if (!self) return { kind: 'error' };
      return { kind: 'expr', expr: { kind: 'Field', target: self, field, type: this.memberType(self.type, field.owner, field.type), range, byName: true } };
    }
    return undefined;
  }

  /** `part` as a member of what came before it in a name. */
  private memberOf(prefix: NameMeaning, part: A.NamePart, range: A.Range): NameMeaning {
    if (prefix.kind === 'package') {
      const cls = this.lib.packages.get(prefix.name)?.get(part.name);
      if (cls) return { kind: 'type', type: classType(cls) };
      return { kind: 'package', name: `${prefix.name}.${part.name}` };
    }
    if (prefix.kind === 'type') {
      const found = this.fieldOf(prefix.type.symbol, part.name);
      if (found) {
        const { field, denied } = found;
        if (denied) {
          this.error(denied, this.selectRange(part.range));
          return { kind: 'error' };
        }
        if (!field.isStatic) {
          this.error(`non-static variable ${part.name} cannot be referenced from a static context`, this.selectRange(part.range));
          return { kind: 'error' };
        }
        return { kind: 'expr', expr: { kind: 'StaticField', field, type: field.type, range } };
      }
      const member = this.declarer.memberType(prefix.type.symbol, part.name);
      if (member && member.modifiers.has('private') && !this.sameNest(member)) {
        this.error(`${classText(member)} has private access in ${classText(member.outer!)}`, this.selectRange(part.range));
        return { kind: 'error' };
      }
      if (member) return { kind: 'type', type: classType(member) };
      this.declarer.notFound(`variable ${part.name}`, `${kindOf(prefix.type.symbol)} ${classText(prefix.type.symbol)}`, this.selectRange(part.range));
      return { kind: 'error' };
    }
    if (prefix.kind === 'expr') return { kind: 'expr', expr: this.fieldOfValue(this.valueOf(prefix.expr), part.name, range, part.range) };
    return prefix;
  }

  /** `value.name`: an array's length, or a field of the value's class. */
  private fieldOfValue(target: B.BExpr, name: string, range: A.Range, nameRange: A.Range): B.BExpr {
    const t = actualType(target);
    if (t.tag === 'array') {
      if (name === 'length') return { kind: 'ArrayLength', array: this.used(target, t), type: INT, range };
    } else if (t.tag === 'class' || t.tag === 'typevar') {
      const cls = t.tag === 'class' ? t.symbol : (erasure(t) as ClassT).symbol;
      const found = this.fieldOf(cls, name);
      if (found) {
        const { field, denied } = found;
        if (denied) {
          this.error(denied, this.selectRange(nameRange));
          return this.errorExpr(range);
        }
        if (field.isStatic) return { kind: 'StaticField', field, ...through(target), type: field.type, range };
        return { kind: 'Field', target: this.used(target, t), field, type: this.memberType(this.receiving(t), field.owner, field.type), range };
      }
    } else if (isLoose(t)) {
      return this.unsupportedExpr('Fields of a value whose type JavaTutor doesn\'t know', range);
    }
    if (t.tag === 'primitive' || t.tag === 'void') this.error(`${typeText(t)} cannot be dereferenced`, this.selectRange(nameRange));
    else this.declarer.notFound(`variable ${name}`, this.locationIn(target, t), this.selectRange(nameRange));
    return this.errorExpr(range);
  }

  /** Where javac says it looked for a member of a value: in the variable, if it is one, with the type it is declared with; else in its class. */
  private locationIn(target: B.BExpr | undefined, t: JType): string | undefined {
    if (target?.kind === 'This' || target?.kind === 'OuterThis') return undefined;
    if (target?.kind === 'Local') return `variable ${target.local.name} of type ${typeText(t)}`;
    if (target?.kind === 'Field' || target?.kind === 'StaticField') return `variable ${target.field.name} of type ${typeText(target.field.type)}`;
    if (t.tag === 'class') return t.symbol.isAnonymous ? undefined : `${kindOf(t.symbol)} ${typeText(t)}`;
    return t.tag === 'array' ? 'array' : `class ${typeText(t)}`;
  }

  /** Is a class declared in the same top-level class as the code being bound? They see each other's private members (JLS §6.6.1, #110). */
  private sameNest(cls: ClassSymbol): boolean {
    return outermost(cls) === outermost(this.ctx.cls);
  }

  /**
   * The field a class has by a name: its own, else its superclass's or an
   * interface's, one that this code can use before one it can't. `denied` is
   * javac's error for the one found: it can't be used, or both a superclass
   * and an interface, or two interfaces, have one (`ambiguous`, #153).
   */
  private fieldOf(site: ClassSymbol, name: string): { field: FieldSymbol; denied?: string; ambiguous?: boolean } | undefined {
    const usable = (f: FieldSymbol | undefined) => f !== undefined && !this.fieldDenied(f, site);
    let rivals: [FieldSymbol, FieldSymbol] | undefined;
    const search = (c: ClassSymbol): FieldSymbol | undefined => {
      const own = c.fields.get(name);
      if (own) return own;
      let best = c.superclass && search(c.superclass.symbol);
      for (const i of c.interfaces) {
        if (rivals) break;
        const found = search(i.symbol);
        if (best && found && usable(best) && usable(found) && best.owner !== found.owner) rivals ??= [best, found];
        else if (!usable(best)) best = usable(found) ? found : best ?? found;
      }
      return best;
    };
    const field = search(site);
    if (!field) return undefined;
    if (!rivals) return { field, denied: this.fieldDenied(field, site) };
    const [a, b] = rivals.map(f => `variable ${name} in ${classText(f.owner)}`);
    return { field, denied: `reference to ${name} is ambiguous\n  both ${a} and ${b} match`, ambiguous: true };
  }

  /** javac's error for a field found in `site` that this code can't use (#110): one private to another top-level class, or inherited by a subclass in name only. */
  private fieldDenied(field: FieldSymbol, site: ClassSymbol): string | undefined {
    if (field.hidden === 'package') return `${field.name} is not public in ${classText(field.owner)}; cannot be accessed from outside package`;
    if (field.hidden !== 'private' || (this.sameNest(field.owner) && field.owner === site)) return undefined;
    return `${field.name} has private access in ${classText(field.owner)}`;
  }

  /** Why this code can't call a method or constructor of `site` (#110), or undefined: a private one of another top-level class, or Object's protected clone() on another class's object. */
  private methodDenied(m: MethodSymbol, site?: JType): string | undefined {
    if (m.modifiers.has('private')) return this.sameNest(m.owner) ? undefined : `${signatureText(m)} has private access in ${classText(m.owner)}`;
    if (!m.modifiers.has('protected') || !m.owner.isLibrary || m.isStatic || !site || site.tag === 'array') return undefined;
    // A library class's protected method: on an object of this class (or an enclosing one), or its subclasses.
    const cls = this.classOf(site);
    for (let c: ClassSymbol | undefined = this.ctx.cls; c; c = c.outer) if (cls && isSubclassSym(cls, c)) return undefined;
    return `${signatureText(m)} has protected access in ${classText(m.owner)}`;
  }

  /** The methods of a name a class has: its own and those it inherits, which a superclass's private ones and an interface's static ones aren't (JLS §8.4.8, #110). */
  private methodsOf(cls: ClassSymbol, name: string, extra?: ClassSymbol): MethodSymbol[] {
    // A class that isn't abstract implements what its interfaces ask for, so javac looks there for default methods only.
    let concrete = cls;
    while (concrete.isAbstract && concrete.superclass) concrete = concrete.superclass.symbol;
    let base = concrete;
    while (!base.isLibrary && base.superclass) base = base.superclass.symbol;
    const own = !concrete.isLibrary && !concrete.isAbstract && concrete.kind !== 'enum' && base === this.b.object;
    const missing = (m: MethodSymbol) => own && !cls.intersection && m.isAbstract && m.owner.isInterface && ![...m.owner.methods.values()].flat().some(x => x.modifiers.has('default')) && isSubclassSym(concrete, m.owner);
    return methodsNamed(cls, name, extra).filter(m => !missing(m)).filter(m => m.owner === cls || !(m.modifiers.has('private') || (m.isStatic && m.owner.kind === 'interface')));
  }

  /** A member's declared type as seen through a receiver type (type arguments substituted). */
  private memberType(receiver: JType, owner: ClassSymbol, declared: JType): JType {
    const sup = asSuper(receiver, owner);
    if (!sup) return declared;
    if (sup.args.length === 0 && owner.typeParams.length > 0) return erasure(declared);
    return substitute(declared, typeArgMap(sup));
  }

  private fieldAccess(e: A.FieldAccess): B.BExpr {
    if (e.target.kind === 'Super') {
      const self = this.superReceiver(e.target);
      return isSelf(self) ? this.fieldOfValue(self, e.name, e.range, e.nameRange) : self;
    }
    return this.fieldOfValue(this.expr(e.target), e.name, e.range, e.nameRange);
  }

  // ── Method calls ──

  private call(e: A.MethodCall, expected?: JType): B.BExpr {
    const range = e.range;
    const options: CallOptions = { typeArgs: e.typeArgs?.map(t => this.resolveType(t)), nested: this.nestedCalls.has(e) };
    if (e.target?.kind === 'Super') {
      const self = this.superReceiver(e.target);
      if (!isSelf(self)) return self;
      const args = e.args.map(a => this.argExpr(a));
      const candidates = this.methodsOf((self.type as ClassT).symbol, e.name);
      if (!candidates.length) {
        this.methodNotFound(e.name, args, undefined, this.selectRange(e.nameRange));
        return this.errorExpr(range);
      }
      const chosen = this.chooseMethod(candidates, args, this.selectRange(e.nameRange), e.name, self.type, expected, { ...options, viaSuper: true });
      if (!chosen) return this.errorExpr(range);
      const superclass = (self.type as ClassT).symbol;
      if (chosen.method.isAbstract && !(superclass.isLibrary && !superclass.isAbstract && !superclass.isInterface)) {
        this.error(`abstract method ${signatureText(chosen.method)} in ${classText(chosen.method.owner)} cannot be accessed directly`, this.selectRange(e.nameRange));
        return this.errorExpr(range);
      }
      this.checkStaticReceiver(chosen.method, self.type, range);
      // super.m() runs the superclass's method itself: no virtual dispatch.
      if (chosen.method.isStatic) return this.callNode(chosen.method, undefined, chosen, range);
      return { kind: 'Call', method: chosen.method, dispatch: 'special', target: self, args: chosen.args, type: chosen.returnType, range };
    }
    const args = e.args.map(a => this.argExpr(a));

    // Unqualified: the innermost class (this one, then enclosing ones) with a method of that name.
    if (!e.target) {
      for (let c: ClassSymbol | undefined = this.ctx.cls; c; c = c.outer) {
        const candidates = this.methodsOf(c, e.name);
        if (!candidates.length) continue;
        const receiverType = this.thisType(c);
        const chosen = this.chooseMethod(candidates, args, e.nameRange, e.name, receiverType, expected, options);
        if (!chosen) return this.errorExpr(range);
        const { method } = chosen;
        if (method.isStatic) return this.callNode(method, undefined, chosen, range);
        const self = this.enclosingThis(c, e.nameRange, `method ${signatureText(method)}`);
        if (!self) return this.errorExpr(range);
        return this.callNode(method, self, chosen, range);
      }
      for (const imp of this.staticImports) {
        if (imp.member && imp.member !== e.name) continue;
        const candidates = methodsNamed(imp.cls, e.name).filter(m => m.isStatic);
        if (candidates.length) {
          const chosen = this.chooseMethod(candidates, args, e.nameRange, e.name, classType(imp.cls), expected);
          return chosen ? this.callNode(chosen.method, undefined, chosen, range) : this.errorExpr(range);
        }
      }
      this.methodNotFound(e.name, args, this.ctx.cls, e.nameRange);
      return this.errorExpr(range);
    }

    // On a type (a static method) or on a value.
    let receiver: B.BExpr | undefined;
    let receiverType: JType;
    let staticOnly = false;
    if (e.target.kind === 'Name') {
      const unsupported = this.unsupportedLibrary(e.target);
      if (unsupported) return unsupported;
      const m = this.name(e.target, true);
      if (m.kind === 'error') return this.errorExpr(range);
      if (m.kind === 'package') {
        const names = m.name.split('.');
        this.declarer.notFound(`class ${names[names.length - 1]}`, `package ${names.slice(0, -1).join('.')}`, this.selectRange(e.target.parts[e.target.parts.length - 1].range));
        return this.errorExpr(range);
      }
      if (m.kind === 'type') {
        receiverType = m.type;
        staticOnly = true;
      } else {
        receiver = this.valueOf(m.expr);
        receiverType = receiver.type;
      }
    } else {
      receiver = this.expr(e.target);
      receiverType = actualType(receiver);
    }

    if (isLoose(receiverType)) return { kind: 'DynamicCall', name: e.name, target: receiver, args: this.resolveLoose(args), type: receiverType.tag === 'error' ? ERROR : DYNAMIC, range };
    const cls = this.classOf(receiverType);
    if (!cls) {
      this.error(`${typeText(receiverType)} cannot be dereferenced`, this.selectRange(e.nameRange));
      return this.errorExpr(range);
    }
    // An array's clone() returns its own type (JLS §10.7), and can't fail.
    if (receiverType.tag === 'array' && e.name === 'clone' && args.length === 0) {
      // An array's clone() is public and throws no checked exception (unlike Object's).
      const clone = (this.arrayClone ??= Object.assign(new MethodSymbol('clone', this.b.object, this.objectType, false), { throws: [] }));
      clone.modifiers.add('public');
      return { kind: 'Call', method: clone, dispatch: 'virtual', target: receiver, args: [], type: receiverType, range };
    }
    const candidates = this.methodsOf(cls, e.name, receiverType.tag === 'array' ? this.b.object : undefined);
    if (!candidates.length) {
      // A library method the stubs lack is found by name when it runs, if the JDK class has one of that name.
      if (cls.isLibrary && jdkHasMethod(cls, e.name) && args.some(isDeferred)) return this.unsupportedExpr(`${cls.name}.${e.name}()`, e.nameRange, true);
      if (cls.isLibrary && jdkHasMethod(cls, e.name)) return { kind: 'DynamicCall', owner: cls, name: e.name, target: receiver, args: this.resolveLoose(args), type: DYNAMIC, range };
      this.methodNotFound(e.name, args, receiver ? this.locationIn(receiver, receiverType) : `${kindOf(cls)} ${classText(cls)}`, this.selectRange(e.nameRange));
      return this.errorExpr(range);
    }
    const before = this.diagnostics.length;
    const chosen = this.chooseMethod(candidates, args, this.selectRange(e.nameRange), e.name, this.receiving(receiverType), expected, options);
    if (!chosen) {
      // No stub overload takes these arguments, but one of the JDK class's would (Random.nextLong(long)): JavaTutor's gap, not the
      // program's mistake, so it is reported as unsupported where it runs (#71), never run as another overload. Math.sqrt("x") is
      // still javac's error.
      const gap = cls.isLibrary ? this.jdkOverloadTakes(cls, e.name, args, candidates) : undefined;
      if (gap) {
        this.diagnostics.length = before;
        return this.unsupportedExpr(`${cls.name}.${gap}`, e.nameRange, true);
      }
      return this.errorExpr(range);
    }
    if (staticOnly && !chosen.method.isStatic) {
      this.error(`non-static method ${signatureText(chosen.method)} cannot be referenced from a static context`, e.target ? this.selectRange(e.nameRange) : e.nameRange);
      return this.errorExpr(range);
    }
    if (receiver) this.checkStaticReceiver(chosen.method, receiverType, range);
    if (!chosen.method.isStatic) return this.callNode(chosen.method, receiver, chosen, range);
    return Object.assign(this.callNode(chosen.method, undefined, chosen, range), through(receiver));
  }

  /**
   * The JDK class's overload of a method the stubs lack that would take these
   * arguments (jdkMembers.ts, erased parameter types by simple name; #71): a
   * primitive by widening or boxing, a class the stubs know by subtyping, a
   * class they don't by any reference; a lambda or method reference by any
   * interface. Loose on purpose: only a call no JDK overload could take is
   * javac's error. An overload the stubs declare (the same erased parameters)
   * isn't asked: the stubs' answer is javac's (Collections.sort(List<S>) for
   * an S that isn't Comparable).
   */
  private jdkOverloadTakes(cls: ClassSymbol, name: string, args: B.BExpr[], stubs: MethodSymbol[]): string | undefined {
    let binary = cls.name;
    for (let c = cls.outer; c; c = c.outer) binary = `${c.name}$${binary}`;
    const overloads = JDK_OVERLOADS[`${cls.packageName}.${binary}`];
    if (overloads === undefined) return undefined;
    const takes = (param: string, arg: B.BExpr): boolean => {
      const t = isDeferred(arg) ? undefined : arg.type;
      if (t === undefined) return !PRIMITIVE_NAMES.has(param) && param !== 'String' && !param.endsWith('[]');
      if (isLoose(t) || t.tag === 'null') return t.tag !== 'null' || !PRIMITIVE_NAMES.has(param);
      if (PRIMITIVE_NAMES.has(param)) return invocable(t, primitive(param as A.PrimitiveName), true, this.b);
      if (param === 'Object') return true;
      if (param.endsWith('[]')) return t.tag === 'array';
      const known = this.lib.byName(param);
      if (known) return invocable(t, erasure(classType(known, known.typeParams)), true, this.b);
      return t.tag !== 'primitive';
    };
    for (const sig of overloads.split(' ')) {
      const open = sig.indexOf('(');
      if (sig.slice(0, open) !== name) continue;
      const params = sig.slice(open + 1, -1) ? sig.slice(open + 1, -1).split(',') : [];
      const varargs = params.length > 0 && params[params.length - 1].endsWith('...');
      const fixed = varargs ? params.length - 1 : params.length;
      if (varargs ? args.length < fixed : args.length !== params.length) continue;
      const rest = varargs ? params[params.length - 1].slice(0, -3) : '';
      const erased = params.map(x => (x.endsWith('...') ? `${x.slice(0, -3)}[]` : x));
      const declared = stubs.some(m => m.params.length === erased.length && m.params.every((q, i) => erasedSimpleName(q.type) === erased[i] || erasedSimpleName(q.type) === '$any'));
      if (!declared && args.every((a, i) => takes(i < fixed ? params[i] : rest, a))) return sig.replace(/,/g, ', ');
    }
    return undefined;
  }

  /**
   * `super` as a receiver: `this`, typed as the superclass. Qualified (JLS
   * §15.12.1), `Shape.super` is `this` typed as an interface the class names
   * itself, for its default method, and `Outer.super` the enclosing
   * instance, typed as its superclass.
   */
  private superReceiver(s: A.Super): B.BExpr {
    if (s.qualifier) {
      const q = this.name(s.qualifier);
      if (q.kind !== 'type') {
        if (q.kind !== 'error') this.declarer.notFound(`class ${s.qualifier.parts.map(p => p.name).join('.')}`, undefined, s.qualifier.range);
        return this.errorExpr(s.range);
      }
      const { symbol } = q.type, { cls } = this.ctx;
      if (symbol.kind === 'interface' && symbol !== cls) {
        const direct = cls.interfaces.find(i => i.symbol === symbol);
        const at = this.selectRange({ ...s.range, start: s.range.end - 5, line: s.range.endLine, column: s.range.endColumn - 4 });
        if (!direct || this.ctx.isStatic) {
          this.error(`not an enclosing class: ${classText(symbol)}`, at);
          return this.errorExpr(s.range);
        }
        const other = [cls.superclass, ...cls.interfaces].find(t => t && t.symbol !== symbol && isSubclassSym(t.symbol, symbol));
        if (other) {
          this.error(`bad type qualifier ${classText(symbol)} in default super call\n  redundant interface ${classText(symbol)} is extended by ${classText(other.symbol)}`, at);
          return this.errorExpr(s.range);
        }
        this.markThisUse();
        return { kind: 'This', cls, type: direct, range: s.range };
      }
      if (symbol !== cls) {
        const outer = this.enclosingThis(symbol, s.range, 'variable super');
        return outer?.kind === 'OuterThis' && symbol.superclass ? { ...outer, type: symbol.superclass } : this.errorExpr(s.range);
      }
    }
    const sup = this.ctx.cls.superclass;
    if (this.ctx.isStatic || !sup) {
      this.error('non-static variable super cannot be referenced from a static context', s.range);
      // (Its member is looked for all the same.)
      return sup ? { kind: 'This', cls: this.ctx.cls, type: sup, range: s.range } : this.errorExpr(s.range);
    }
    this.markThisUse();
    return { kind: 'This', cls: this.ctx.cls, type: sup, range: s.range };
  }

  /** An interface's static method is called on the interface only, never on a value (JLS §15.12.3). */
  private checkStaticReceiver(method: MethodSymbol, receiver: JType, range: A.Range): void {
    if (!method.isStatic || method.owner.kind !== 'interface') return;
    this.error(`illegal static interface method call\n  the receiver expression should be replaced with the type qualifier '${typeText(receiver)}'`, this.preferred(range));
  }

  private callNode(method: MethodSymbol, target: B.BExpr | undefined, chosen: Chosen, range: A.Range): B.BCall {
    const dispatch: B.BCall['dispatch'] = method.isStatic ? 'static' : method.modifiers.has('private') ? 'special' : 'virtual';
    // x.getClass() is a Class<? extends X's class> (JLS §4.3.2).
    const type: JType = method.name === 'getClass' && method.owner === this.b.object && target && isReference(target.type) && !isLoose(target.type)
      ? classType(this.lib.byName('Class')!, [{ tag: 'wildcard', kind: 'extends', bound: erasure(target.type) }])
      : chosen.returnType;
    const node: B.BCall = { kind: 'Call', method, dispatch, target: target && this.used(target, target.type), args: chosen.args, type, range, ...(chosen.throws ? { throws: chosen.throws } : {}) };
    for (const d of this.outerErrors.splice(0)) d.range = this.preferred(range);
    if (chosen.poly) this.polyNodes.add(node);
    if (chosen.waitingArgs) this.waitingArgs.set(node, chosen.waitingArgs);
    if (chosen.waits) this.openResults.set(node, { kind: 'Deferred', ast: this.exprAt.get(range)!, type: DYNAMIC, range, result: chosen.waits });
    if (chosen.generic) this.genericNodes.add(node);
    if (chosen.inference) this.inferences.set(node, chosen.inference);
    return node;
  }

  /**
   * Why a generic call's type arguments can't be inferred (JLS §18.4), as
   * javac says it: a variable whose bounds, from the arguments, its
   * declaration and the target `to` (if given), contradict each other.
   * `indent` is where the bounds go.
   */
  private inferenceProblem({ vars, bounds, result }: Inference, to?: JType, indent = '    '): string | undefined {
    const merged: Bounds = new Map(vars.map(v => {
      const b = bounds.get(v.id);
      return [v.id, { eq: [...(b?.eq ?? [])], lower: [...(b?.lower ?? [])], upper: [...(b?.upper ?? [])] }];
    }));
    if (to && !isLoose(to)) {
      if (result.tag === 'class' && (to.tag === 'primitive' || !isSubtype(erasure(result), erasure(to), this.b))) return noInstance(vars, result, to);
      const target = to.tag === 'primitive' ? classType(this.b.box(to.name)) : to;
      // `boolean b = id(5)`: what a boxed argument gives is settled first, then converted.
      const own = result.tag === 'typevar' ? bounds.get(result.id) : undefined;
      if (to.tag === 'primitive' && own?.lower.some(t => unboxedType(t))) {
        const inferred = this.lub(own.lower);
        const upper = [target, ...boundsOf(vars.find(v => v.id === (result as TypeVarT).id)!)];
        return `inferred type does not conform to upper bound(s)\n${indent}inferred: ${typeText(inferred)}\n${indent}upper bound(s): ${upper.map(typeText).join(',')}`;
      }
      this.inferTypeArgs(vars, [], [], 'strict', result, target);
      for (const [id, b] of this.targetBounds) {
        const m = merged.get(id);
        for (const how of ['eq', 'lower', 'upper'] as const) m?.[how].push(...b[how]);
      }
    }
    const distinct = (list: JType[]) => list.filter((t, i) => list.findIndex(x => sameType(x, t)) === i);
    for (const v of vars) {
      const b = merged.get(v.id)!;
      // What a bound that mentions the variable makes of a type (JLS §18.3): an Integer that is a `Comparable<T>` says T is Integer.
      const implied: { eq: JType[]; upper: JType[] } = { eq: [], upper: [] };
      for (const bound of boundsOf(v)) {
        if (bound.tag !== 'class') continue;
        for (const t of [...b.eq, ...b.lower]) {
          const seen = isPrimitive(t) ? undefined : asSuper(t, bound.symbol);
          bound.args.forEach((arg, i) => {
            const said = seen?.args[i];
            if (!said || said.tag === 'wildcard') return;
            if (arg.tag === 'typevar' && arg.id === v.id) implied.eq.push(said);
            else if (arg.tag === 'wildcard' && arg.kind === 'super' && arg.bound?.tag === 'typevar' && arg.bound.id === v.id) implied.upper.push(said);
          });
        }
      }
      const eq = distinct([...b.eq, ...implied.eq]), lower = distinct([...b.lower].reverse()), upper = distinct([...b.upper, ...implied.upper, ...boundsOf(v)]);
      const own = new Map(vars.map(x => [x.id, x.id === v.id ? eq[0] ?? this.lub(b.lower.length ? b.lower : [erasure(v.bound)]) : DYNAMIC]));
      const fits = (s: JType, t: JType) => isSubtype(s, substitute(t, own), this.b);
      // An int[] for a T[]: T would have to be int.
      const primitive = eq.find(isPrimitive);
      const say = (...lists: [string, JType[]][]) => `inference variable ${typeText(v)} has incompatible bounds${lists.map(([what, types]) => `\n${indent}${what}: ${types.map(typeText).join(',')}`).join('')}`;
      if (implied.eq.length && lower.some(l => b.upper.some(t => !fits(l, t)))) return say(['upper bounds', distinct([...b.upper, ...boundsOf(v)])], ['lower bounds', lower]);
      if (primitive) return say(['equality constraints', [...distinct([...eq.filter(t => t !== primitive), ...lower]), primitive]], ['upper bounds', upper]);
      if (eq.length > 1 && !(implied.eq.length && lower.length)) return `inference variable ${typeText(v)} has incompatible equality constraints ${[...eq].reverse().map(typeText).join(',')}`;
      if (eq.length && lower.some(t => !fits(t, eq[0]))) return say(['equality constraints', eq], ['lower bounds', lower]);
      if (eq.length && upper.some(t => !fits(eq[0], t))) return say(['equality constraints', eq], ['upper bounds', upper]);
      if (lower.some(l => upper.some(t => !fits(l, t)))) return say(['upper bounds', upper], ['lower bounds', lower]);
    }
    return undefined;
  }

  /** No method of a name; nothing to say when an argument is wrong already, as it is unknown which was meant. */
  private methodNotFound(name: string, args: B.BExpr[], location: ClassSymbol | string | undefined, range: A.Range): void {
    if (args.some(a => a.type.tag === 'error')) return;
    this.declarer.notFound(`method ${name}(${args.map(a => typeText(a.type)).join(',')})`, location, range);
  }

  /** The class whose members a value of this type has (an array's are Object's). */
  private classOf(t: JType): ClassSymbol | undefined {
    if (t.tag === 'class') return t.symbol;
    if (t.tag === 'typevar') return this.classOf(t.bound);
    if (t.tag === 'array') return this.b.object;
    return undefined;
  }

  // ── Overload resolution (JLS §15.12.2) ──

  /**
   * The method among `candidates` that the arguments select: those
   * applicable by strict invocation (no boxing, fixed arity), else by loose
   * invocation (boxing), else by variable arity; then the most specific.
   */
  /** Has an argument an error of its own, reported already (not just something JavaTutor lacks)? */
  private hasError(e: B.BExpr): boolean {
    return e.type.tag === 'error' && this.diagnostics.some(d => d.kind === 'error' && d.range.start >= e.range.start && d.range.start < e.range.end);
  }

  /**
   * The method javac chooses for an argument whose type waits for a lambda
   * in it (#152): `println(apply(1, x -> x + 1))`, where apply gives a B that
   * only the lambda's result says. Any reference type may be B's, so
   * println(char[]) and println(String) both do, and neither is the more
   * specific. Undefined when there is no such argument, or nothing to choose.
   */
  private chooseOpen(candidates: MethodSymbol[], args: B.BExpr[], range: A.Range, what: string, receiver: JType | undefined, options: CallOptions): Chosen | undefined {
    const open = args.map(a => this.openResults.get(a));
    if (!open.some(Boolean) || candidates.length < 2 || args.some((a, i) => !open[i] && isDeferred(a))) return undefined;
    const argTypes = args.map((a, i) => (open[i] ? WAITING : actualType(a)));
    for (const phase of ['strict', 'loose', 'varargs'] as const) {
      const list = candidates.filter(m => !this.methodDenied(m, receiver)).map(m => this.applicable(m, argTypes, phase, receiver, undefined, options, open)).filter(a => a !== undefined);
      if (!list.length) continue;
      const best = this.mostSpecific(list, phase);
      if (best.length === 1 && best[0].vars.length) return undefined;
      const [a, b] = best.length > 1 ? this.rivals(best, phase) : best;
      if (b) this.error(`reference to ${what.replace(/^constructor /, '')} is ambiguous\n  ${[a, b].map((x, i) => `${i ? 'and' : 'both'} ${x.method.isConstructor ? 'constructor' : 'method'} ${signatureText(x.method)} in ${classText(x.method.owner)}`).join(' ')} match`, range);
      // What the lambda gives may not be what that one takes, which is said of the argument.
      const placed = this.outerErrors.length;
      const chosen = this.finishCall(a, args, phase);
      for (const d of [...this.outerErrors.splice(placed), ...this.argumentErrors.splice(0)]) d.simplified = true;
      return chosen;
    }
    return undefined;
  }

  private chooseMethod(candidates: MethodSymbol[], args: B.BExpr[], range: A.Range, what: string, receiver?: JType, expected?: JType, options: CallOptions = {}): Chosen | undefined {
    const waiting = this.chooseOpen(candidates, args, range, what, receiver, options);
    if (waiting) return waiting;
    // Deferred arguments say nothing about type arguments yet (DYNAMIC is ignored by inference).
    const deferred = args.map(a => (isDeferred(a) ? (a as unknown as Deferred) : undefined));
    const argTypes = args.map((a, i) => (deferred[i] ? WAITING : actualType(a)));
    const voidArg = args.find((a, i) => !deferred[i] && a.type.tag === 'void');
    if (voidArg) {
      // javac checks an argument has a value before it chooses a method (#74).
      this.error("'void' type not allowed here", this.preferred(voidArg.range));
      return undefined;
    }
    const generic = args.some(a => !isDeferred(a) && this.softPoly.has(a));
    // Methods that would take the arguments but that this code can't call aren't chosen (JLS §15.12.2.1, #110).
    const denied = new Map(candidates.map(m => [m, options.viaSuper && !m.modifiers.has('private') ? undefined : this.methodDenied(m, receiver)]));
    this.accessError = undefined;
    for (const phase of ['strict', 'loose', 'varargs'] as const) {
      const applicable: Applicable[] = [];
      for (const m of candidates) {
        let a = this.applicable(m, argTypes, phase, receiver, expected, options, deferred);
        if (generic && (!a || a.conflict)) {
          const typed = this.applicableByTarget(m, args, phase, receiver, expected, options);
          if (typed && (!a || !typed.conflict)) a = typed;
        }
        if (a && denied.get(m)) this.accessError ??= denied.get(m);
        else if (a) applicable.push(a);
      }
      if (!applicable.length) continue;
      // `new Thread(() -> 5)`: no Runnable's body, and there is another constructor it might have been for.
      if (applicable.every(a => !this.lambdasFit(a, deferred, phase)) && candidates.filter(m => m.arity === args.length || m.varargs).length > 1) break;
      const best = this.mostSpecific(this.byLambdas(this.takingAnything(applicable, argTypes, deferred, phase), deferred, phase), phase);
      // An argument with an error of its own fits any of them. Of the library's, only what null can't tell apart (#153): the stubs don't have every overload.
      if (best.length > 1 && (argTypes.some(t => t.tag === 'null') || deferred.some(d => d?.results) || !best.every(x => x.method.owner.isLibrary)) && !argTypes.some(t => t.tag === 'error')) {
        const [a, b] = this.rivals(best, phase).map(x => `${x.method.isConstructor ? 'constructor' : 'method'} ${signatureText(x.method)} in ${classText(x.method.owner)}`);
        this.error(`reference to ${what.replace(/^constructor /, '')} is ambiguous\n  both ${a} and ${b} match`, range);
      }
      if (best.length > 1 && args.some(a => this.hasError(a))) {
        // Which one is for the argument's error to say.
        this.resolveLoose(args);
        return undefined;
      }
      const placed = this.argumentErrors.length, before = this.diagnostics.length;
      const chosen = this.finishCall(best[0], best[0].args ?? args, phase, options.nested);
      for (const d of this.argumentErrors.splice(placed)) Object.assign(d, { range, simplified: true });
      if (chosen) return chosen;
      // A function whose type is known says a type argument that isn't within its bound: the method takes no such thing.
      this.diagnostics.length = before;
      break;
    }
    if (this.accessError && candidates.length === 1) {
      this.error(this.accessError, range);
      return undefined;
    }
    // No method fits: report the deferred arguments' own errors too, as they bind alone.
    this.resolveLoose(args);
    // With an argument that has an error, javac says no more.
    if (args.some(a => this.hasError(a))) return undefined;
    const why = this.misfit(candidates, args, receiver, denied);
    if (why.kind === 'argument') this.diagnostics.push({ kind: 'error', message: `incompatible types: ${why.problem}`, range: why.at ?? range, simplified: true });
    else {
      const message = [why.kind === 'none' ? why.head : `${why.head};`, ...why.details].join('\n');
      this.diagnostics.push({ kind: 'error', message, range, ...(why.simplified ? { simplified: true } : {}) });
      // The only method there is takes another number of arguments: javac still says which calls among these don't give its parameters' types.
      const params = candidates.length === 1 && !candidates[0].varargs && !candidates[0].typeParams.length && candidates[0].arity !== args.length ? this.paramsSeen(candidates[0], receiver) : [];
      args.slice(0, params.length).forEach((arg, i) => {
        const ast = this.exprAt.get(arg.range);
        if (isDeferred(arg) || ast?.kind !== 'MethodCall' || ast.typeArgs) return;
        const problem = this.argumentProblem(arg, params[i], new Set());
        if (problem) this.diagnostics.push({ kind: 'error', message: `incompatible types: ${problem.problem}`, range: problem.at ?? range, simplified: true });
      });
    }
    return undefined;
  }

  /**
   * Why none of a name's methods takes these arguments, as javac says it.
   * It leaves out the methods that take another number of arguments (#74:
   * names.add(5)), if any takes this many. One left alone is explained: a
   * wrong argument as that argument's own error, anything else by what the
   * method requires, what it found, and why. Of several, each is listed with
   * its reason; the library's aren't, as the stubs don't have all of them.
   */
  private misfit(candidates: MethodSymbol[], args: B.BExpr[], receiver: JType | undefined, denied?: Map<MethodSymbol, string | undefined>): Misfit {
    const views = candidates.map(m => ({ m, params: this.paramsSeen(m, receiver) }));
    // A method an override replaces (CharSequence's charAt beside String's) isn't one of them.
    const own = views.filter((v, i) => !views.slice(0, i).some(o => o.params.length === v.params.length && !o.m.isConstructor && o.m.owner !== v.m.owner && isSubclassSym(o.m.owner, v.m.owner)
      && o.params.every((p, k) => sameType(erasure(p), erasure(v.params[k])))));
    const reasons = own.map(v => {
      const why = this.whyNot(v.m, v.m.typeParams, v.params, args, '        ');
      const private_ = denied?.get(v.m);
      return private_ && why.reason === FITS ? { reason: private_ } : why;
    });
    const taking = own.map((v, i) => ({ ...v, why: reasons[i] })).filter(v => !v.why.count);
    const left = taking.length ? taking : own.map((v, i) => ({ ...v, why: reasons[i] }));
    const simplified = left.length < own.length;
    const { m, params, why } = left[0];
    const found = args.map(a => {
      const d = isDeferred(a) ? (a as unknown as Deferred) : undefined;
      const ast = d?.ast ?? this.exprAt.get(a.range), type = d ? d.first?.type ?? DYNAMIC : a.type;
      // What takes its type from where it is has none to show: its text does, the middle left out.
      const untyped = (d && (ast?.kind === 'Lambda' || ast?.kind === 'MethodRef')) || (ast?.kind === 'Conditional' && type.tag === 'class' && !primitiveOf(type));
      if (!untyped) return typeText(type);
      const typed = ast.kind === 'Lambda' && ast.params.some(p => p.type);
      const text = (ast.kind !== 'Lambda' ? printExpr(ast)
        : `(${ast.params.map(p => (p.type ? `${printType(p.type)} ` : '') + p.name).join(typed ? ', ' : ',')})->${ast.body.kind === 'Block' ? printStmt(ast.body, '') : printExpr(ast.body)}`).replace(/\s+/g, ' ').replace(/\{\}/g, '{ }');
      return text.length > 20 ? `${text.slice(0, 10)}[...]${text.slice(-5)}` : text;
    }).join(',') || 'no arguments';
    const what = m.isConstructor ? 'constructor' : 'method', name = m.isConstructor ? m.owner.name : m.name;
    if (left.length > 1 || (m.owner.isLibrary && why.reason.includes(`(${FITS})`))) {
      // A superclass's methods first, each class's in the order it declares them.
      const owners = [...new Set(left.map(v => v.m.owner))].reverse();
      const listed = left.some(v => v.m.owner.isLibrary) ? [] : owners.flatMap(owner => left.filter(v => v.m.owner === owner));
      return {
        kind: 'none', head: `no suitable ${what} found for ${name}(${found})`, simplified,
        details: listed.map(v => `    ${what} ${classText(v.m.owner)}.${signatureText(v.m, v.params)} is not applicable\n      (${v.why.reason})`),
      };
    }
    if (why.argument) return { kind: 'argument', method: m, ...why.argument };
    const owner = this.declaringClass(m, receiver);
    return {
      kind: 'apply', head: `${what} ${name} in ${kindWord(owner)} ${typeText(this.thisType(owner))} cannot be applied to given types`, simplified,
      details: [`  required: ${params.map(typeText).join(',') || 'no arguments'}`, `  found:    ${found}`, `  reason: ${this.whyNot(m, m.typeParams, params, args, '    ').reason}`],
    };
  }

  /**
   * Why one method, whose type parameters are `vars` (a diamond's constructor
   * has its class's too), can't take these arguments: another number of them
   * (`count`), the first that doesn't convert to its parameter's type
   * (`argument`, where javac makes that the whole error: not among a variable
   * arity's elements, nor for a parameter whose type is being inferred), or
   * type arguments that nothing fits, also for the target `to`.
   */
  private whyNot(m: MethodSymbol, vars: TypeVarT[], params: JType[], args: B.BExpr[], indent: string, to?: JType): { reason: string; count?: boolean; argument?: { problem: string; at?: A.Range } } {
    const ids = new Set(vars.map(v => v.id));
    const say = (why: string) => (vars.length ? `cannot infer type-variable(s) ${vars.map(typeText).join(',')}\n${indent}(${why})` : why);
    const count = { reason: say('actual and formal argument lists differ in length'), count: !vars.length };
    const fixed = m.varargs ? params.length - 1 : params.length;
    if (!m.varargs && args.length !== fixed) return count;
    const last = params[params.length - 1];
    for (let i = 0; i < args.length; i++) {
      const spread = i >= fixed;
      const param = spread && last.tag === 'array' ? last.component : params[i];
      const argument = this.argumentProblem(args[i], param, ids);
      if (argument) return { reason: say(`${spread ? 'varargs' : 'argument'} mismatch; ${argument.problem.replace(/\n {4}(?! )/g, `\n${indent}  `)}`), ...(spread || mentionsAny(param, ids) ? {} : { argument }) };
    }
    if (args.length < fixed) return count;
    if (!vars.length) return { reason: FITS };
    const result = m.isConstructor ? this.thisType(m.owner) : m.returnType;
    this.inferTypeArgs(vars, params, args.map(a => (isDeferred(a) ? WAITING : actualType(a))), m.varargs ? 'varargs' : 'loose', result);
    return { reason: this.inferenceProblem({ vars, bounds: this.lastBounds, result }, to, indent) ?? say('argument mismatch') };
  }

  /** Why an argument isn't one of its parameter's type, some of whose type variables may still be open. */
  private argumentProblem(arg: B.BExpr, to: JType, open: Set<number>): { problem: string; at?: A.Range } | undefined {
    if (to.tag === 'typevar' && open.has(to.id)) return undefined;
    if (isDeferred(arg)) {
      const { ast } = arg as unknown as Deferred;
      if (ast.kind !== 'Lambda' && ast.kind !== 'MethodRef') return undefined;
      const fn = this.functionType(to);
      if (!fn) return isLoose(to) ? undefined : { problem: `${typeText(to)} is not a functional interface` };
      if (ast.kind === 'Lambda' && fn.params.length !== ast.params.length) return { problem: 'incompatible parameter types in lambda expression', at: ast.range };
      if (mentionsAny(to, open)) return undefined;
      const before = this.diagnostics.length;
      this.bindFunctional(ast, to, false);
      const own = this.diagnostics.splice(before).find(d => d.kind === 'error' && d.message.startsWith('incompatible types: '));
      return own && { problem: own.message.slice('incompatible types: '.length), at: own.range };
    }
    const type = actualType(arg);
    if (invocable(type, mentionsAny(to, open) ? erasure(to) : to, true, this.b)) return undefined;
    // An int[] for a T[]: T would have to be int, which is for inference to say (#157).
    let [p, a] = [to, type];
    while (p.tag === 'array' && a.tag === 'array') [p, a] = [p.component, a.component];
    if (p !== to && p.tag === 'typevar' && open.has(p.id)) return undefined;
    const branch = this.badBranch(arg, to, true);
    if (branch) return { problem: `bad type in conditional expression\n    ${branch[0].problem}`, at: branch[0].range };
    const inference = this.inferences.get(arg);
    const problem = inference && this.inferenceProblem(inference, to);
    // javac points a nested call's inference problem at the call it is an argument of.
    return problem ? { problem } : { problem: this.mismatch(type, to), at: this.preferred(arg.range) };
  }

  /** The class whose method javac names: for a library method, the nearest that declares it in the JDK, though the stubs leave it to a supertype. */
  private declaringClass(m: MethodSymbol, receiver: JType | undefined): ClassSymbol {
    if (!m.owner.isLibrary || m.isConstructor || receiver?.tag !== 'class') return m.owner;
    for (let c: ClassSymbol | undefined = receiver.symbol; c && c !== m.owner; c = c.superclass?.symbol) {
      if (c.isLibrary && ` ${JDK_REDECLARED[c.binaryName] ?? ''} `.includes(` ${m.name} `)) return c;
    }
    return m.owner;
  }

  /** A method's parameter types as its receiver has them: a List<String>'s add takes a String, a raw List's an Object. */
  private paramsSeen(m: MethodSymbol, receiver: JType | undefined): JType[] {
    if (!receiver || m.isStatic || (m.isConstructor && receiver.tag !== 'class')) return m.params.map(p => p.type);
    if (receiverIsRaw(receiver, m.owner)) return m.params.map(p => erasure(p.type));
    const map = receiverMap(receiver, m.owner);
    return m.params.map(p => substitute(p.type, map));
  }

  /** Whether a method is applicable in a phase, with its parameter types after inferring its type arguments. */
  private applicable(m: MethodSymbol, argTypes: JType[], phase: 'strict' | 'loose' | 'varargs', receiver: JType | undefined, expected: JType | undefined, options: CallOptions, deferred: (Deferred | undefined)[] = []): Applicable | undefined {
    const n = m.params.length;
    if (phase === 'varargs' ? !m.varargs || argTypes.length < n - 1 : argTypes.length !== n) return undefined;
    // Parameter types seen from the receiver (List<String>'s add takes a String; a raw List's, Object), then
    // with the method's type arguments, given or inferred. A diamond infers the class's type arguments too.
    const raw = receiver !== undefined && !m.isStatic && !options.diamond && receiverIsRaw(receiver, m.owner);
    const classMap = receiver && !m.isStatic && !options.diamond ? receiverMap(receiver, m.owner) : new Map<number, JType>();
    const viewed = m.params.map(p => (raw ? erasure(p.type) : substitute(p.type, classMap)));
    const vars = options.diamond ? [...m.typeParams, ...m.owner.typeParams] : m.typeParams;
    let inferred: Map<number, JType>;
    this.lastConflict = false;
    if (options.typeArgs && options.typeArgs.length === m.typeParams.length) {
      inferred = new Map(m.typeParams.map((v, i) => [v.id, options.typeArgs![i]]));
    } else {
      inferred = this.inferTypeArgs(vars, viewed, argTypes, phase, substitute(m.returnType, classMap), expected);
    }
    const explicit = options.typeArgs !== undefined && options.typeArgs.length === m.typeParams.length;
    // No type argument is a primitive type: an int[] isn't a T[].
    if (!explicit && [...inferred.values()].some(isPrimitive)) return undefined;
    let open = explicit ? new Set<number>() : new Set(this.lastOpen);
    let conflict = this.lastConflict;
    let bounds = this.lastBounds;
    let params = viewed.map(p => substitute(p, inferred));
    // A type argument must be within its bound (#62): what rejects Collections.sort(List<S>) for a class S that
    // doesn't implement Comparable (`T extends Comparable<? super T>`).
    if (this.outOfBounds(m.typeParams, inferred, open)) {
      if (explicit || !expected) return undefined;
      // What the target makes of it is no reason not to choose the method (`Comparator<S> c = Comparator.naturalOrder()`):
      // its result doesn't fit then.
      inferred = this.inferTypeArgs(vars, viewed, argTypes, phase, substitute(m.returnType, classMap));
      open = new Set(this.lastOpen);
      bounds = this.lastBounds;
      conflict = true;
      if (this.outOfBounds(m.typeParams, inferred, open)) return undefined;
      params = viewed.map(p => substitute(p, inferred));
    }
    const loose = phase !== 'strict';
    for (let i = 0; i < argTypes.length; i++) {
      let pt: JType;
      if (phase === 'varargs' && i >= n - 1) {
        const last = params[n - 1];
        pt = last.tag === 'array' ? last.component : last;
      } else {
        pt = params[i];
      }
      // A lambda or method reference only needs to fit the parameter's shape (JLS §15.12.2.1); a poly call isn't checked yet.
      const d = deferred[i];
      if (d?.result) {
        // Any reference type its bounds allow may be the one.
        if (phase === 'strict' && isPrimitive(pt)) return undefined;
        if (!isPrimitive(pt) && !isLoose(pt) && !boundsOf(d.result).every(b => castable(erasure(pt), erasure(b), this.b))) return undefined;
        continue;
      }
      if (d?.results) {
        if (!isLoose(pt) && !d.results.every(t => invocable(t, pt, loose, this.b))) return undefined;
        continue;
      }
      if (d) {
        if (!this.potentiallyCompatible(d.ast, pt)) return undefined;
        // A generic call's type arguments may change with the target, its class can't: check it erased.
        if (d.first && !isLoose(pt) && !invocable(erasure(d.first.type), erasure(pt), loose, this.b)) return undefined;
        if (!d.first && d.erased && !isLoose(pt) && !invocable(d.erased, erasure(pt), loose, this.b)) return undefined;
        continue;
      }
      if (!invocable(argTypes[i], pt, loose, this.b)) return undefined;
    }
    let returnType = substitute(substitute(m.returnType, classMap), inferred);
    if (raw) returnType = erasure(returnType);
    // A diamond whose arguments say nothing about the class's type arguments stays raw (it converts to any parameterization).
    const informed = options.diamond && m.owner.typeParams.some(v => !open.has(v.id));
    const classArgs = informed ? m.owner.typeParams.map(v => inferred.get(v.id) ?? erasure(v.bound)) : undefined;
    return { method: m, params, returnType, classArgs, viewed, viewedReturn: substitute(m.returnType, classMap), vars, inferred, open, raw, expected, diamond: options.diamond, conflict, explicit, bounds };
  }

  /** The first of a method's type parameters whose type argument, if anything said it, isn't within its bound. */
  private outOfBounds(vars: TypeVarT[], inferred: Map<number, JType>, open: Set<number>): TypeVarT | undefined {
    return vars.find(v => {
      const t = inferred.get(v.id);
      if (t === undefined || (t.tag !== 'class' && t.tag !== 'typevar') || open.has(v.id)) return false;
      // (One that names other variables, `M extends Map<K, V>`, is for them to fit, which they may still do.)
      const others = new Set(vars.filter(x => x !== v).map(x => x.id));
      return boundsOf(v).some(b => (mentionsAny(b, others) ? !isSubtype(erasure(t), erasure(b), this.b) : !isSubtype(t, substitute(b, inferred), this.b)));
    });
  }

  /**
   * Whether a method takes generic calls as arguments once each is typed by
   * its parameter (JLS §15.12.2.2): alone, `List.of(1)` is a List<Integer>,
   * but `List.of(List.of(1))` for a List<List<Object>>, or a List<Object>
   * parameter, makes it a List<Object> (#103). The arguments that wait for
   * their parameter's type come back as `args`.
   */
  private applicableByTarget(m: MethodSymbol, args: B.BExpr[], phase: 'strict' | 'loose' | 'varargs', receiver: JType | undefined, expected: JType | undefined, options: CallOptions): Applicable | undefined {
    const waiting = args.map(a => {
      const ast = isDeferred(a) ? undefined : this.softPoly.get(a);
      return ast ? ({ kind: 'Deferred', ast, first: a, type: a.type, range: a.range } as unknown as B.BExpr) : a;
    });
    const deferred = waiting.map(a => (isDeferred(a) ? (a as unknown as Deferred) : undefined));
    const found = this.applicable(m, waiting.map((a, i) => (deferred[i] ? WAITING : actualType(a))), phase, receiver, expected, options, deferred);
    if (!found) return undefined;
    const known = new Map([...found.inferred].map(([id, t]) => [id, found.open.has(id) ? DYNAMIC : t]));
    const n = found.viewed.length;
    for (let i = 0; i < args.length; i++) {
      if (waiting[i] === args[i]) continue;
      const last = found.viewed[n - 1];
      const param = substitute(phase === 'varargs' && i >= n - 1 ? (last.tag === 'array' ? last.component : last) : found.viewed[i], known);
      if (invocable(args[i].type, param, phase !== 'strict', this.b)) continue;
      const before = this.diagnostics.length;
      const bound = this.expr(deferred[i]!.ast, param);
      const failed = this.diagnostics.length > before;
      this.diagnostics.length = before;
      if (failed || !invocable(bound.type, param, phase !== 'strict', this.b)) return undefined;
    }
    return { ...found, args: waiting };
  }

  /**
   * Infer type arguments by matching parameter types against argument types,
   * and the result type against the expected type (JLS §18.5.2): an exact
   * match inside a type argument (List<T> against List<String>) fixes T; an
   * argument for T or `? extends T` is a lower bound, one for `? super T` an
   * upper bound. `List<Object> o = List.of("a")` has the lower bound String
   * and, from its target, exactly Object (#103). If the target contradicts
   * the arguments (`lastConflict`), only what they leave open comes from it,
   * and the assignment reports the mismatch.
   */
  private inferTypeArgs(vars: TypeVarT[], params: JType[], argTypes: JType[], phase: string, returnType: JType, expected?: JType, extra: [JType, JType][] = []): Map<number, JType> {
    const map = new Map<number, JType>();
    this.lastOpen = new Set();
    this.lastBounds = new Map();
    if (!vars.length) return map;
    const ids = new Set(vars.map(v => v.id));
    const bounds: Bounds = new Map();
    // A variable matched only against `?` (A in collect(Collector<T, ?, R>)) stands for that wildcard, as its capture would.
    const wildcards = new Map<number, JType>();
    const add = (id: number, t: JType, how: 'eq' | 'lower' | 'upper') => {
      if (t.tag === 'null' || isLoose(t) || t.tag === 'wildcard') return;
      const boxed = t.tag === 'primitive' ? classType(this.b.box(t.name)) : t;
      const entry = bounds.get(id) ?? bounds.set(id, { eq: [], lower: [], upper: [] }).get(id)!;
      entry[how].push(boxed);
    };
    const match = (p: JType, a: JType, how: 'eq' | 'lower' | 'upper'): void => {
      if (p.tag === 'typevar' && ids.has(p.id)) return add(p.id, a, how);
      if (p.tag === 'wildcard' && p.bound) return match(p.bound, a, p.kind === 'super' ? 'upper' : 'lower');
      if (p.tag === 'array' && a.tag === 'array') {
        if (p.component.tag === 'typevar' && ids.has(p.component.id) && isPrimitive(a.component)) {
          (bounds.get(p.component.id) ?? bounds.set(p.component.id, { eq: [], lower: [], upper: [] }).get(p.component.id)!).eq.push(a.component);
          return;
        }
        return match(p.component, a.component, how);
      }
      if (p.tag === 'class' && p.args.length) {
        const boxedArg = a.tag === 'primitive' ? classType(this.b.box(a.name)) : a;
        const sup = how === 'upper' ? undefined : asSuper(boxedArg, p.symbol);
        if (sup && sup.args.length === p.args.length) {
          p.args.forEach((pa, i) => {
            const aa = sup.args[i];
            if (aa.tag === 'wildcard') {
              if (aa.bound) match(pa, aa.bound, aa.kind === 'super' ? 'upper' : 'lower');
              else if (pa.tag === 'typevar' && ids.has(pa.id)) wildcards.set(pa.id, aa);
            }
            else match(pa, aa, pa.tag === 'wildcard' ? (pa.kind === 'super' ? 'upper' : 'lower') : 'eq');
          });
        }
      }
    };
    // What only an argument of unknown type says (R in collect(Collectors.summarizingInt(f))) is unknown too (#109).
    const untyped = new Set<number>();
    argTypes.forEach((a, i) => {
      const n = params.length;
      const p = params[Math.min(i, n - 1)];
      if (isLoose(a) && a !== WAITING && p) for (const id of ids) if (mentionsAny(p, new Set([id]))) untyped.add(id);
      if (phase === 'varargs' && i >= n - 1 && params[n - 1].tag === 'array') match((params[n - 1] as ArrayT).component, a, 'lower');
      else if (i < n) match(params[i], a, 'lower');
    });
    // A lambda's result type: a lower bound for its function type's result (#16).
    for (const [p, a] of extra) match(p, a, 'lower');
    this.lastBounds = new Map([...bounds].map(([id, b]) => [id, { eq: [...b.eq], lower: [...b.lower], upper: [...b.upper] }]));
    this.lastConflict = false;
    const matchTarget = (expected: JType, open: (id: number) => boolean) => {
      const r = returnType;
      // That it is an Object says nothing: what the arguments, functions among them, make of it does.
      if (r.tag === 'typevar' && expected.tag === 'class' && expected.symbol === this.b.object) return;
      if (r.tag === 'typevar' && ids.has(r.id) && open(r.id)) add(r.id, expected, 'upper');
      else if (r.tag === 'array' && expected.tag === 'array' && r.component.tag === 'typevar' && !isPrimitive(expected.component) && ids.has(r.component.id) && open(r.component.id)) add(r.component.id, expected.component, 'upper');
      else if (r.tag === 'class' && expected.tag === 'class') {
        const target = asSuper(classType(r.symbol, r.symbol.typeParams), expected.symbol);
        if (target && expected.args.length === target.args.length) {
          target.args.forEach((ta, i) => {
            const idx = r.symbol.typeParams.findIndex(tp => ta.tag === 'typevar' && tp.id === ta.id);
            const rarg = idx >= 0 ? r.args[idx] : undefined;
            if (rarg?.tag === 'typevar' && ids.has(rarg.id) && open(rarg.id)) {
              // `? super X` in the target is a lower bound (Collector<? super Integer, …> makes T Integer), `? extends X` an upper one.
              const ea = expected.args[i];
              if (ea.tag !== 'wildcard') add(rarg.id, ea, 'eq');
              else if (ea.bound) add(rarg.id, ea.bound, ea.kind === 'super' ? 'lower' : 'upper');
            } else if (rarg?.tag === 'class' && mentionsAny(rarg, new Set([...ids].filter(open)))) {
              // A type argument that is a generic class of open variables, Entry<K, V> in Comparator<Entry<K, V>>, matches the target's
              // structurally (#70: Map.Entry.comparingByValue() as an argument for Comparator<? super Entry<String, Integer>>).
              const ea = expected.args[i];
              if (ea.tag === 'class' && ea.symbol === rarg.symbol && ea.args.length === rarg.args.length) {
                // Its own arguments are contained in the target's: `? super X` is a lower bound again.
                rarg.args.forEach((x, k) => { const w = ea.args[k]; if (w.tag !== 'wildcard') match(x, w, 'eq'); else if (w.bound) match(x, w.bound, w.kind === 'super' ? 'lower' : 'upper'); });
              } else if (ea.tag !== 'wildcard') match(rarg, ea, 'eq');
              else if (ea.bound) match(rarg, ea.bound, 'lower');
            }
          });
        }
      }
    };
    if (expected && !isLoose(expected) && expected.tag !== 'void') {
      const own = new Map([...bounds].map(([id, b]) => [id, { eq: [...b.eq], lower: [...b.lower], upper: [...b.upper] }]));
      const unbounded = (id: number) => !own.has(id);
      // A primitive target only says what the arguments leave open (`double d = max(1, 2)` widens the Integer).
      matchTarget(expected, isPrimitive(expected) ? unbounded : () => true);
      const consistent = [...bounds.values()].every(b => b.eq.every(t => sameType(t, b.eq[0]) || isLoose(t))
        && b.lower.every(l => [...b.eq.slice(0, 1), ...b.upper].every(u => isSubtype(l, u, this.b))));
      this.targetBounds = own.size ? new Map() : new Map(bounds);
      if (!consistent) {
        this.lastConflict = true;
        bounds.clear();
        for (const [id, b] of own) bounds.set(id, b);
        matchTarget(expected, unbounded);
      }
    }
    // (That one is an Object says nothing.)
    const says = (b: { eq: JType[]; lower: JType[]; upper: JType[] } | undefined) => b !== undefined
      && (b.eq.length > 0 || b.lower.length > 0 || b.upper.some(t => t.tag !== 'class' || t.symbol !== this.b.object));
    this.lastOpen = new Set(vars.filter(v => !says(bounds.get(v.id)) && !wildcards.has(v.id) && !untyped.has(v.id)).map(v => v.id));
    for (const v of vars) {
      const b = bounds.get(v.id);
      if (b?.eq.length) map.set(v.id, b.eq[0]);
      else if (b?.lower.length) map.set(v.id, this.lub(b.lower));
      else if (b?.upper.length) map.set(v.id, b.upper[0]);
      else if (wildcards.has(v.id)) map.set(v.id, wildcards.get(v.id)!);
      else if (untyped.has(v.id)) map.set(v.id, DYNAMIC);
      else map.set(v.id, erasure(v.bound));
    }
    return map;
  }

  /**
   * An argument whose type JavaTutor doesn't know (the result of a method the
   * stubs lack) fits every overload, and none is the more specific for it:
   * those that take it as an Object, if any, since a cast to another's type
   * could fail where Java has no error (`println(x)` as println(boolean), #108).
   */
  private takingAnything(applicable: Applicable[], argTypes: JType[], deferred: (Deferred | undefined)[], phase: string): Applicable[] {
    const untyped = argTypes.map((t, i) => (t.tag === 'dynamic' && !deferred[i] ? i : -1)).filter(i => i >= 0);
    if (applicable.length < 2 || !untyped.length) return applicable;
    const general = applicable.filter(a => untyped.every(i => {
      const p = paramAt(a, i, phase);
      return p?.tag === 'dynamic' || (p?.tag === 'class' && p.symbol === this.b.object);
    }));
    return general.length ? general : applicable;
  }

  /** Could each lambda argument's body be its parameter's function, by its form: one with a result, or without? */
  private lambdasFit(a: Applicable, deferred: (Deferred | undefined)[], phase: string): boolean {
    return deferred.every((d, i) => {
      const type = d?.ast.kind === 'Lambda' ? paramAt(a, i, phase) : undefined;
      const result = type && !isLoose(type) ? this.functionType(type)?.returnType : undefined;
      if (!result) return true;
      const shape = lambdaShape(d!.ast as A.Lambda);
      return (!shape.void && !shape.value) || (result.tag === 'void' ? shape.void : shape.value);
    });
  }

  /**
   * Of the applicable methods, those a lambda argument's body suits: with a
   * result or without (JLS §15.12.2.1), and where it could be either, as
   * `() -> { throw e; }` or `() -> f()`, the one with a result if there is
   * one (§15.12.2.5: Callable rather than Runnable).
   */
  private byLambdas(applicable: Applicable[], deferred: (Deferred | undefined)[], phase: string): Applicable[] {
    let left = applicable;
    deferred.forEach((d, i) => {
      if (left.length < 2 || d?.ast.kind !== 'Lambda') return;
      const ast = d.ast;
      const wants = new Map(left.map(a => {
        const type = paramAt(a, i, phase);
        const result = type && !isLoose(type) ? this.functionType(type)?.returnType : undefined;
        return [a, result && { type: type!, isVoid: result.tag === 'void' }];
      }));
      const value = left.find(a => wants.get(a)?.isVoid === false);
      if (!value || !left.some(a => wants.get(a)?.isVoid)) return;
      const shape = lambdaShape(ast);
      if (!shape.void && !shape.value) return;
      let isVoid = !shape.value;
      if (shape.void && shape.value) {
        // One whose parameters have no types says no more.
        if (ast.params.some(p => !p.type || p.type.kind === 'VarType')) return;
        isVoid = ast.body.kind !== 'Block' && this.givesNothing(ast, wants.get(value)!.type);
      }
      left = left.filter(a => wants.get(a)?.isVoid === isVoid);
    });
    return left;
  }

  /** Is a lambda's expression a call without a result? It is bound to tell, and forgotten. */
  private givesNothing(ast: A.Lambda, target: JType): boolean {
    const before = this.diagnostics.length, failed = this.failedCall;
    try {
      return this.bindFunctional(ast, target, true).bodyType?.tag === 'void';
    } finally {
      this.diagnostics.length = before;
      this.failedCall = failed;
    }
  }

  /** The most specific of the applicable methods (JLS §15.12.2.5): each of its parameter types is a subtype of the others'. */
  private mostSpecific(list: Applicable[], phase: string): Applicable[] {
    const moreSpecific = (a: Applicable, b: Applicable): boolean => {
      const n = Math.max(a.params.length, b.params.length);
      for (let i = 0; i < n; i++) {
        const pa = paramAt(a, i, phase), pb = paramAt(b, i, phase);
        if (!pa || !pb) continue;
        if (isLoose(pa) || isLoose(pb)) continue;
        // f(T... all) beside f(T one), given an array: the array is the closer fit (JLS §18.5.4).
        if (phase !== 'varargs' && sameType(pa, pb) && isOwnVariable(a, i) && !isOwnVariable(b, i)) return false;
        if (!isSubtype(pa, pb, this.b) && !(pa.tag === 'primitive' && pb.tag === 'primitive' && widensTo(pa, pb))) return false;
      }
      return true;
    };
    const maximal = list.filter(a => list.every(b => a === b || moreSpecific(a, b)));
    if (maximal.length) {
      // Of methods with the same signature (an override and the method it overrides), the one in the subclass.
      return dedupeBySignature(maximal);
    }
    return dedupeBySignature(list);
  }

  /** Of methods none of which is the most specific, the two javac names: the first it can't choose between, going through each class's from the last declared. */
  private rivals(list: Applicable[], phase: string): Applicable[] {
    const owners = [...new Set(list.map(a => a.method.owner))];
    const at = (a: Applicable) => a.method.decl?.range.start ?? 0;
    let best: Applicable | undefined;
    for (const a of [...list].sort((x, y) => owners.indexOf(x.method.owner) - owners.indexOf(y.method.owner) || at(y) - at(x))) {
      const better: Applicable[] = best ? this.mostSpecific([a, best], phase) : [a];
      if (better.length > 1) return [a, best!];
      best = better[0];
    }
    return list;
  }

  /** The chosen method's arguments, converted to its parameter types (variable-arity arguments packed into an array). */
  private finishCall(applicable: Applicable, args: B.BExpr[], phase: string, nested = false): Chosen | undefined {
    // A raw receiver's method whose parameters use the class's type variables: javac's "unchecked call".
    if (applicable.raw && applicable.method.params.some(p => !sameType(erasure(p.type), p.type))) this.unchecked = true;
    const outer = this.failedCall;
    this.failedCall = false;
    const { a, args: resolved, unfit } = this.resolveDeferred(applicable, args, phase, nested);
    const failed = this.failedCall;
    this.failedCall = outer;
    if (unfit) return undefined;
    const originals = args;
    args = resolved;
    const n = a.params.length;
    const converted: B.BExpr[] = [];
    const fixed = phase === 'varargs' ? n - 1 : n;
    for (let i = 0; i < fixed; i++) converted.push(this.invocationConvert(args[i], a.params[i], a.vars.length > 0));
    if (phase === 'varargs') {
      const arrayType = a.params[n - 1] as ArrayT;
      const rest = args.slice(n - 1).map(x => this.invocationConvert(x, arrayType.component, a.vars.length > 0));
      const start = rest[0]?.range ?? args[args.length - 1]?.range;
      const range = start ? { ...start, end: rest[rest.length - 1]?.range.end ?? start.end } : (args[0]?.range ?? emptyRange());
      converted.push({ kind: 'ArrayLiteral', type: arrayType, elements: rest, range });
    }
    const poly = (a.open.size > 0 && mentionsAny(a.viewedReturn, a.open)) || (a.diamond === true && !a.classArgs);
    const generic = !a.explicit && (a.diamond === true || mentionsAny(a.viewedReturn, new Set(a.vars.map(v => v.id))));
    const inference = generic && !a.diamond ? { vars: a.vars, bounds: a.bounds, result: a.viewedReturn } : undefined;
    // `orElseThrow(() -> new IOException())` throws what its type argument is (JLS §18.1.3: RuntimeException, if nothing says).
    const thrown = new Map([...a.inferred].map(([id, t]) => [id, a.open.has(id) ? classType(this.lib.byName('RuntimeException')!) : t]));
    const throws_ = a.method.throws.some(t => t.tag === 'typevar') ? a.method.throws.map(t => substitute(t, thrown)) : undefined;
    // The result is a type variable only what a lambda gives says.
    const waits = (t: JType): t is TypeVarT => t.tag === 'typevar' && !a.explicit && this.waitsForFunction(applicable, originals, t, phase);
    const r = applicable.viewedReturn;
    return {
      // (Of a call with an argument that has an error, javac says no more.)
      method: a.method, args: converted, returnType: failed || originals.some(x => this.hasError(x)) ? ERROR : a.returnType, classArgs: a.classArgs, poly, generic, inference, throws: throws_,
      ...(waits(r) ? { waits: r } : r.tag === 'class' && r.args.some(waits) ? { waitingArgs: r.args.map(waits) } : {}),
    };
  }

  /**
   * Is what a type variable is said only by a lambda whose parameters have no
   * types, a reference to a method that is overloaded, generic, of variable
   * arity or of a raw class (JLS §15.12.2.2: not pertinent to applicability),
   * or by a call that waits for one (`collect(collectingAndThen(toList(),
   * List::size))`)?
   */
  private waitsForFunction(a: Applicable, args: B.BExpr[], v: TypeVarT, phase: string): boolean {
    const only = new Set([v.id]);
    let said = false;
    const waits = args.filter((x, i) => {
      const param = paramAt(a, i, phase) && a.viewed[Math.min(i, a.viewed.length - 1)];
      const deferred = isDeferred(x) ? (x as unknown as Deferred) : undefined;
      const waiting = this.waitingArgs.get(deferred?.first ?? x);
      if (waiting) return param?.tag === 'class' && param.args.some((p, k) => waiting[k] && mentionsAny(p, only)) && !a.viewed.some((p, k) => k !== i && mentionsAny(p, only));
      if (!a.open.has(v.id)) return false;
      const ast = deferred?.ast;
      const fn = param && (ast?.kind === 'Lambda' || ast?.kind === 'MethodRef') && this.functionType(param);
      if (!fn || ![fn.returnType, ...fn.params].some(t => mentionsAny(t, only))) return false;
      // Any other function says it.
      if (!this.waitsForTarget(ast as A.Lambda | A.MethodRef)) said = true;
      return !said && mentionsAny(fn.returnType, only);
    });
    return waits.length > 0 && !said;
  }

  /** Has a function no type until its target gives it one: a lambda whose parameters have none, a reference to one of several methods? */
  private waitsForTarget(ast: A.Lambda | A.MethodRef): boolean {
    if (ast.kind === 'Lambda') return ast.params.length > 0 && !ast.params[0].type;
    const onType = this.refTargetIsType(ast);
    const type = onType ? this.typeOfRefTarget(ast) : ast.target.kind === 'This' ? this.thisType(this.ctx.cls) : undefined, cls = type && this.classOf(type);
    if (!cls) return false;
    const methods = ast.name === 'new' ? cls.constructors : methodsNamed(cls, ast.name);
    const signatures = new Set(methods.map(m => m.params.map(p => typeText(erasure(p.type))).join()));
    return signatures.size > 1 || (onType && isRawType(type)) || methods.some(m => m.typeParams.length > 0 || m.varargs);
  }

  /**
   * Bind the deferred arguments of a chosen method (#16), refining its
   * inferred type arguments as each is bound: first the poly calls, re-bound
   * with their parameter type as target, then the lambdas and method
   * references, each against its parameter's function type (what is still
   * unknown in it standing for its bound), whose result types are lower
   * bounds for what is left (Comparator.comparing(p -> p.name) gets U).
   */
  private resolveDeferred(a: Applicable, args: B.BExpr[], phase: string, nested = false): { a: Applicable; args: B.BExpr[]; unfit?: boolean } {
    if (!args.some(isDeferred)) return { a, args };
    const n = a.viewed.length;
    const out = [...args];
    const argTypes = args.map(x => (isDeferred(x) ? WAITING : actualType(x)));
    const extra: [JType, JType][] = [];
    let { inferred, bounds } = a;
    let open = new Set(a.open);
    const paramFor = (i: number): JType => {
      if (phase === 'varargs' && i >= n - 1) {
        const last = a.viewed[n - 1];
        return last.tag === 'array' ? last.component : last;
      }
      return a.viewed[i];
    };
    const known = (t: JType): JType => substitute(t, new Map([...inferred].filter(([id]) => !open.has(id))));
    const varsOf = new Map(a.vars.map(v => [v.id, v]));
    // One still open is known by its bound: M extends Map<K, D> is a Map<C, Long> once K and D are (#152: `() -> new EnumMap<>(C.class)`).
    const bounded = (id: number) => { const bound = known(varsOf.get(id)!.bound); return mentionsAny(bound, open) ? erasure(bound) : bound; };
    const closed = (t: JType, toDynamic: boolean): JType =>
      substitute(known(t), new Map([...open].map(id => [id, toDynamic ? DYNAMIC : bounded(id)])));
    const reinfer = () => {
      inferred = a.vars.length ? this.inferTypeArgs(a.vars, a.viewed, argTypes, phase, a.viewedReturn, a.expected, extra) : inferred;
      open = new Set(a.vars.length ? this.lastOpen : []);
      if (a.vars.length) bounds = this.lastBounds;
    };
    const order = args.map((_arg, i) => i).filter(i => isDeferred(args[i]));
    // An explicitly typed lambda's parameters, and an exact `Type::method`'s receiver, fix type arguments (JLS §18.2.1), before what waits for them.
    const isFunction = (i: number) => ['Lambda', 'MethodRef'].includes((args[i] as unknown as Deferred).ast.kind);
    for (const i of order.filter(isFunction)) {
      const d = args[i] as unknown as Deferred & { ast: A.Lambda | A.MethodRef };
      const pattern = paramFor(i);
      const fnPattern0 = this.functionType(pattern);
      if (fnPattern0 && fnPattern0.params.some(p => mentionsAny(p, open))) {
        const before = extra.length;
        if (d.ast.kind === 'Lambda') {
          d.ast.params.forEach((p, k) => {
            if (p.type && p.type.kind !== 'VarType' && k < fnPattern0.params.length) extra.push([fnPattern0.params[k], this.resolveType(p.type)]);
          });
        } else if (d.ast.name !== 'new' && fnPattern0.params.length > 0 && this.refTargetIsType(d.ast)) {
          const type = this.typeOfRefTarget(d.ast);
          const cls = type && this.classOf(type);
          const methods = cls ? methodsNamed(cls, d.ast.name) : [];
          const n2 = fnPattern0.params.length;
          if (type && methods.some(m => !m.isStatic && m.arity === n2 - 1) && !methods.some(m => m.isStatic && m.arity === n2)) extra.push([fnPattern0.params[0], type]);
        }
        if (extra.length > before) reinfer();
      }
    }
    // Poly calls first: their types may fix what the lambdas' parameters are. But one that takes what a function gives goes
    // after it (`mapping(String::length, toList())`: a List<Integer>, #152).
    const takesResult = (i: number) => {
      const param = paramFor(i);
      return order.filter(isFunction).some(j => {
        const fn = this.functionType(paramFor(j));
        return fn !== undefined && a.vars.some(v => {
          const only = new Set([v.id]);
          return open.has(v.id) && mentionsAny(param, only) && mentionsAny(fn.returnType, only);
        }) && !fn.params.some(p => a.vars.some(v => open.has(v.id) && mentionsAny(p, new Set([v.id])) && mentionsAny(param, new Set([v.id]))));
      });
    };
    const calls = order.filter(i => !isFunction(i));
    const later = calls.filter(takesResult);
    const bindCall = (i: number) => {
      const d = args[i] as unknown as Deferred;
      const target = closed(paramFor(i), true);
      // One typed by its own arguments keeps that type where it fits.
      const fits = d.first && !this.polyNodes.has(d.first) && (!d.results || isLoose(target)) && invocable(d.first.type, target, true, this.b);
      const placed = this.callErrors.length;
      if (!a.vars.length) this.nestedCalls.add(d.ast);
      out[i] = fits ? d.first! : this.expr(d.ast, target);
      this.nestedCalls.delete(d.ast);
      if (a.vars.length) this.outerErrors.push(...this.callErrors.slice(placed));
      else this.callErrors.length = placed;
      argTypes[i] = actualType(out[i]);
      reinfer();
    };
    for (const i of calls) if (!later.includes(i)) bindCall(i);
    // The functions in their order, but one whose parameters wait for what a later one gives goes after it (JLS §18.5.2.2:
    // `map.reduce(1, (k, v) -> v * 2, Integer::sum)`).
    const functions = order.filter(isFunction);
    const waitsFor = (i: number, j: number) => {
      const [mine, other] = [this.functionType(paramFor(i)), this.functionType(paramFor(j))];
      const { ast } = args[j] as unknown as Deferred;
      if (!mine || !other || (!other.params.length && ast.kind === 'MethodRef')) return false;
      // (Its own parameters are known, or it says what they are.)
      if (other.params.some(p => mentionsAny(p, open)) && this.waitsForTarget(ast as A.Lambda | A.MethodRef)) return false;
      return mine.params.some(p => a.vars.some(v => open.has(v.id) && mentionsAny(p, new Set([v.id])) && mentionsAny(other.returnType, new Set([v.id]))));
    };
    // An error of the call itself, which javac says of a method that isn't generic when the call is its argument.
    const ownResult = mentionsAny(a.viewedReturn, new Set(a.vars.map(v => v.id)));
    const isArgument = nested;
    nested &&= ownResult;
    const fail = (problem: string, inLambda?: string) => {
      this.error(`incompatible types: ${nested && inLambda ? `cannot infer type-variable(s) ${a.vars.map(typeText).join(',')}\n    (argument mismatch; ${inLambda.replace(/\n/g, '\n  ')})` : problem}`, emptyRange());
      const d = this.diagnostics[this.diagnostics.length - 1];
      if (isArgument) d.simplified = true;
      this.outerErrors.push(d);
      if (ownResult) this.callErrors.push(d);
      this.failedCall = true;
    };
    const contradiction = a.conflict && functions.length ? this.inferenceProblem({ vars: a.vars, bounds, result: a.viewedReturn }, a.expected) : undefined;
    if (contradiction) {
      // What the target asks for can't be, whatever the functions are: `Map<Integer, List<Integer>> m = words.collect(groupingBy(w -> w.length()))`.
      fail(contradiction);
      for (const i of functions.splice(0)) out[i] = this.errorExpr(args[i].range);
    }
    while (functions.length) {
      const sooner = functions.slice(1).find(j => waitsFor(functions[0], j));
      const [i] = functions.splice(sooner === undefined ? 0 : functions.indexOf(sooner), 1);
      const d = args[i] as unknown as Deferred & { ast: A.Lambda | A.MethodRef };
      const pattern = paramFor(i);
      const target = closed(pattern, false);
      const fnNow = this.functionType(known(pattern));
      const inferReturn = !!fnNow && mentionsAny(fnNow.returnType, open);
      const before = this.diagnostics.length;
      const { node, bodyType, misfits } = this.bindArgument(d.ast, target, inferReturn);
      out[i] = node;
      if (misfits.length) {
        // What only the call's target says of its result is no reason for a function not to fit: the two contradict each other.
        const fn = this.functionType(pattern);
        const told = a.vars.filter(v => fn && mentionsAny(fn.returnType, new Set([v.id])));
        const free = told.length > 0 && !told.some(v => bounds.has(v.id) || (this.waitsForTarget(d.ast) && fn!.params.some(p => mentionsAny(p, new Set([v.id])))));
        const errors = this.diagnostics.splice(before);
        const alone = free ? this.bindArgument(d.ast, target, true) : undefined;
        if (alone?.bodyType && alone.bodyType.tag !== 'void' && this.diagnostics.length === before) {
          this.inferTypeArgs(a.vars, a.viewed, argTypes, phase, a.viewedReturn, undefined, [...extra, [fn!.returnType, alone.bodyType]]);
          const problem = this.inferenceProblem({ vars: a.vars, bounds: this.lastBounds, result: a.viewedReturn }, a.expected);
          if (problem) {
            fail(problem);
            continue;
          }
        }
        this.diagnostics.length = before;
        this.diagnostics.push(...errors);
        if (nested && a.vars.length && misfits.length === 1 && errors.length === 1) {
          this.diagnostics.length = before;
          fail('', misfits[0].message.slice('incompatible types: '.length));
        }
        continue;
      }
      if (inferReturn && bodyType && bodyType.tag !== 'void') {
        const fnPattern = this.functionType(pattern);
        if (fnPattern) {
          extra.push([fnPattern.returnType, bodyType.tag === 'primitive' ? classType(this.b.box(bodyType.name)) : bodyType]);
          reinfer();
        }
      }
    }
    for (const i of later) bindCall(i);
    const beyond = this.failedCall ? undefined : this.outOfBounds(a.vars, inferred, open);
    if (beyond) {
      const waiting = order.some(i => {
        const fn = isFunction(i) && this.waitsForTarget((args[i] as unknown as { ast: A.Lambda | A.MethodRef }).ast) ? this.functionType(paramFor(i)) : undefined;
        return fn && mentionsAny(fn.returnType, new Set([beyond.id]));
      });
      if (!waiting) return { a, args: out, unfit: true };
      const problem = this.inferenceProblem({ vars: a.vars, bounds, result: a.viewedReturn });
      if (problem) fail(problem, 'incompatible parameter types in lambda expression');
    }
    let params = a.viewed.map(p => substitute(p, inferred));
    let returnType = substitute(a.viewedReturn, inferred);
    if (a.raw) {
      params = params.map(erasure);
      returnType = erasure(returnType);
    }
    // A lambda bound before everything was known takes its final parameter type.
    for (const i of order) if (out[i].kind === 'Lambda') out[i] = { ...out[i], type: substitute(paramFor(i), inferred) } as B.BExpr;
    const classArgs = a.diamond && a.method.owner.typeParams.some(v => !open.has(v.id))
      ? a.method.owner.typeParams.map(v => inferred.get(v.id) ?? erasure(v.bound)) : a.classArgs;
    return { a: { ...a, params, returnType, classArgs, inferred, open, bounds }, args: out };
  }

  /** Deferred arguments bound without a target (for a method JavaTutor doesn't know, or to report their errors). */
  private resolveLoose(args: B.BExpr[]): B.BExpr[] {
    return args.map(x => {
      if (!isDeferred(x)) return x;
      const d = x as unknown as Deferred;
      if (d.ast.kind === 'Lambda' || d.ast.kind === 'MethodRef') {
        return this.unsupportedExpr(d.ast.kind === 'Lambda' ? 'Lambda expressions passed to a method JavaTutor doesn\'t know' : 'Method references passed to a method JavaTutor doesn\'t know', d.range);
      }
      return d.first ?? this.expr(d.ast);
    });
  }

  /** The type variables the last inference found nothing about. */
  private lastOpen = new Set<number>();

  /** Did the last inference find a target that contradicts the arguments? */
  private lastConflict = false;
  /** What the target alone said, in an inference without arguments. */
  private targetBounds: Bounds = new Map();
  /** What the last inference knew of each type variable, but for its target. */
  private lastBounds: Bounds = new Map();
  private readonly diamonds = new WeakMap<B.BExpr, A.NewObject>();
  /** Errors of a call's arguments that javac points at the call. */
  private readonly outerErrors: Diagnostic[] = [];
  /** And those that say why the method, which isn't generic, doesn't take them. */
  private readonly argumentErrors: Diagnostic[] = [];
  /** Errors of generic calls, for the generic call one is an argument of to place, since they are inferred together. */
  private readonly callErrors: Diagnostic[] = [];
  /** Generic calls that are arguments of a method that isn't generic, as they are bound with its parameter's type. */
  private readonly nestedCalls = new Set<A.Expr>();
  /** How the type arguments of a generic call were inferred, for saying why its result doesn't fit (#116). */
  private readonly inferences = new WeakMap<B.BExpr, Inference>();

  /** Why the last method found couldn't be called from here, if that is what stopped it (#110). */
  private accessError?: string;

  /** The method an array's clone() calls. */
  private arrayClone?: MethodSymbol;

  /** Calls and diamonds whose type arguments only a target type can give (they're re-bound as arguments). */
  private readonly polyNodes = new WeakSet<B.BExpr>();

  /** Calls whose result is a type variable that only a lambda among their arguments says (`waitsForFunction`), as arguments that wait. */
  private readonly openResults = new WeakMap<B.BExpr, Deferred>();
  /** A switch expression whose cases give different types: those types. As an argument it is of none of them, each of its values must fit the parameter. */
  private readonly switchResults = new WeakMap<B.BExpr, JType[]>();
  private readonly waitingArgs = new WeakMap<B.BExpr, boolean[]>();

  /** Generic calls and diamonds (and conditionals of them) whose own arguments type them, though a target may type them otherwise (#103). */
  private readonly genericNodes = new WeakSet<B.BExpr>();

  /** Those among a call's arguments, with their source, to bind again where their type alone doesn't fit the parameter. */
  private readonly softPoly = new WeakMap<B.BExpr, A.Expr>();

  /** An argument: a lambda or method reference waits for its parameter type, and so may a generic call or a diamond. */
  private argExpr(a: A.Expr): B.BExpr {
    let e = a;
    while (e.kind === 'Parens') e = e.expr;
    if (e.kind === 'Lambda' || e.kind === 'MethodRef') return { kind: 'Deferred', ast: e, type: DYNAMIC, range: a.range } as unknown as B.BExpr;
    if (e.kind === 'MethodCall' || (e.kind === 'NewObject' && e.diamond && !e.body)) {
      const before = this.diagnostics.length;
      const bound = this.expr(e);
      // It failed alone (a lambda in it needs the target's types), or it left type arguments open: bind it again with the target.
      if (this.diagnostics.length > before) {
        // What isn't there, no target gives: an argument with an error of its own.
        const lambdas = functionsIn(e);
        const inLambda = (d: Diagnostic) => lambdas.some(l => d.range.start >= l.start && d.range.start < l.end);
        if ((!lambdas.length && this.diagnostics.slice(before).every(d => d.kind === 'error')) || this.diagnostics.slice(before).some(d => d.message.startsWith('cannot find symbol') && !inLambda(d))) return this.errorExpr(a.range);
        this.diagnostics.length = before;
        // The method itself was found (comparingInt's Comparator): its erased class still rules out a parameter it can't be (#70).
        const found = bound.kind === 'Call' || bound.kind === 'New' ? erasure(bound.type) : undefined;
        const erased = found?.tag === 'class' ? found : undefined;
        return { kind: 'Deferred', ast: e, type: DYNAMIC, erased, range: a.range } as unknown as B.BExpr;
      }
      if (this.polyNodes.has(bound)) return { kind: 'Deferred', ast: e, first: bound, type: bound.type, range: a.range } as unknown as B.BExpr;
      if (this.genericNodes.has(bound)) this.softPoly.set(bound, e);
      return bound;
    }
    const bound = this.expr(a);
    const results = this.switchResults.get(bound);
    if (results && bound.type.tag !== 'error') return { kind: 'Deferred', ast: e, first: bound, results, type: bound.type, range: a.range } as unknown as B.BExpr;
    if (this.genericNodes.has(bound)) this.softPoly.set(bound, e);
    return bound;
  }

  // ── Lambdas and method references (#16) ──

  /**
   * The function type of a functional interface (JLS §9.9): its single
   * abstract method (Object's public methods aside), with its parameter and
   * result types as seen through `t` (a wildcard argument standing for its
   * bound). Undefined for any other type.
   */
  functionType(t: JType): { sam: MethodSymbol; params: JType[]; returnType: JType } | undefined {
    if (t.tag !== 'class' || !t.symbol.isInterface) return undefined;
    const found = this.abstractMethods(t);
    if (found.length !== 1) return undefined;
    return { sam: found[0].m, params: found[0].params, returnType: found[0].returnType };
  }

  /** An interface's abstract methods (Object's public methods aside), each once, seen through `t`. */
  private abstractMethods(t: ClassT): { m: MethodSymbol; params: JType[]; returnType: JType }[] {
    const args = t.args.map((x, i) => (x.tag !== 'wildcard' ? x : x.bound ?? erasure(t.symbol.typeParams[i]?.bound ?? this.objectType)));
    const target = classType(t.symbol, args);
    const found: { m: MethodSymbol; params: JType[]; returnType: JType }[] = [];
    const seen = new Set<ClassSymbol>();
    const visit = (c: ClassSymbol) => {
      if (seen.has(c)) return;
      seen.add(c);
      for (const list of c.methods.values()) {
        for (const m of list) {
          if (!m.isAbstract || m.isStatic || isObjectMethod(m)) continue;
          const view = asSuper(target, m.owner);
          const map = view ? typeArgMap(view) : new Map<number, JType>();
          const params = m.params.map(p => substitute(p.type, map));
          if (found.some(f => f.m.name === m.name && f.params.length === params.length && f.params.every((p, i) => sameType(erasure(p), erasure(params[i]))))) continue;
          found.push({ m, params, returnType: substitute(m.returnType, map) });
        }
      }
      for (const i of c.interfaces) visit(i.symbol);
    };
    visit(t.symbol);
    return found;
  }

  /** Could this lambda or method reference fit a parameter of this type (JLS §15.12.2.1)? */
  private potentiallyCompatible(ast: A.Expr, t: JType): boolean {
    if (ast.kind !== 'Lambda' && ast.kind !== 'MethodRef') return true;
    if (t.tag === 'typevar') return false;
    if (isLoose(t)) return true;
    const fn = this.functionType(t);
    if (!fn) return false;
    if (ast.kind === 'Lambda') return ast.params.length === fn.params.length;
    return this.methodRefArities(ast).some(k => k === fn.params.length);
  }

  /** The numbers of arguments a method reference could take: n for a static method or a bound receiver, n + 1 for an unbound one. */
  private methodRefArities(ast: A.MethodRef): number[] {
    if (ast.name === 'new') {
      const t = ast.target;
      if (t.kind === 'ArrayType') return [1];
      const type = this.typeOfRefTarget(ast);
      return type?.tag === 'class' ? type.symbol.constructors.map(c => c.arity) : [];
    }
    const type = this.typeOfRefTarget(ast);
    const cls = type && this.classOf(type);
    if (!cls) return [];
    const methods = methodsNamed(cls, ast.name);
    if (this.refTargetIsType(ast)) return methods.flatMap(m => (m.isStatic ? [m.arity] : [m.arity + 1]));
    return methods.filter(m => !m.isStatic).map(m => m.arity);
  }

  private refTargetIsType(ast: A.MethodRef): boolean {
    const t = ast.target;
    if (t.kind === 'ClassType' || t.kind === 'ArrayType' || t.kind === 'PrimitiveType') return true;
    if (t.kind !== 'Name') return false;
    const local = t.parts.length === 1 && this.scope.lookup(t.parts[0].name);
    if (local) return false;
    const before = this.diagnostics.length;
    const m = this.name(t);
    this.diagnostics.length = before;
    return m.kind === 'type';
  }

  /** The type a method reference's target names or has (without binding it for good). */
  private typeOfRefTarget(ast: A.MethodRef): JType | undefined {
    const t = ast.target;
    const before = this.diagnostics.length;
    try {
      if (t.kind === 'ClassType' || t.kind === 'ArrayType' || t.kind === 'PrimitiveType') return this.resolveType(t as A.TypeNode);
      if (t.kind === 'Name') {
        const m = this.name(t);
        return m.kind === 'type' ? m.type : m.kind === 'expr' ? m.expr.type : undefined;
      }
      if (t.kind === 'Super') return this.ctx.cls.superclass;
      return this.expr(t as A.Expr).type;
    } finally {
      this.diagnostics.length = before;
    }
  }

  /** A lambda or method reference against a target type; `inferReturn` binds a body whose result type is still being inferred, unconverted. */
  private bindFunctional(ast: A.Lambda | A.MethodRef, target: JType, inferReturn: boolean, misfits?: Diagnostic[]): { node: B.BExpr; bodyType?: JType } {
    const saved = this.ctx;
    this.ctx = { ...saved, misfits };
    const bound = this.within(() => (ast.kind === 'Lambda' ? this.bindLambda(ast, target, inferReturn) : this.bindMethodRef(ast, target, inferReturn)));
    this.ctx = saved;
    return bound;
  }

  /** A lambda or method reference that isn't of its function type: as an argument, it makes the call one that fits no method. */
  private misfits(problem: string, range: A.Range): void {
    this.error(`incompatible types: ${problem}`, range);
    this.ctx.misfits?.push(this.diagnostics[this.diagnostics.length - 1]);
  }

  /** Bind a call's functional argument; what doesn't fit is the call's own error, whose result then has no type to complain about. */
  private bindArgument(ast: A.Lambda | A.MethodRef, target: JType, inferReturn: boolean): { node: B.BExpr; bodyType?: JType; misfits: Diagnostic[] } {
    const misfits: Diagnostic[] = [];
    const bound = this.bindFunctional(ast, target, inferReturn, misfits);
    for (const d of misfits) {
      d.simplified = true;
      if (ast.kind === 'Lambda' && d.message.endsWith('missing return value')) d.range = ast.range;
      if (!d.message.endsWith('unexpected return value') || ast.kind !== 'Lambda') continue;
      // What the block returns is no error of its own then; one whose parameters have no types was never tried further.
      d.range = ast.range;
      if (ast.params.some(p => !p.type)) d.message = 'incompatible types: unexpected return value';
    }
    if (misfits.length) this.failedCall = true;
    return { ...bound, misfits };
  }

  /** Did a functional argument of the call being bound not fit? */
  private failedCall = false;

  private notFunctional(target: JType, range: A.Range): { node: B.BExpr } {
    // For a class JavaTutor lacks there is nothing to run it as, so it stops there, never a value that isn't one (#118).
    if (target.tag === 'dynamic') return { node: target.gap ? this.unsupportedExpr(`The ${target.gap} class`, range, true) : this.unsupportedExpr('A function for a parameter whose type is unknown', range, true) };
    if (target.tag !== 'error') this.error(`incompatible types: ${typeText(target)} is not a functional interface`, range);
    return { node: this.errorExpr(range) };
  }

  private bindLambda(ast: A.Lambda, target: JType, inferReturn: boolean): { node: B.BExpr; bodyType?: JType } {
    const fn = this.functionType(target);
    if (!fn) return this.notFunctional(target, ast.range);
    if (ast.params.length !== fn.params.length) {
      this.misfits('incompatible parameter types in lambda expression', ast.range);
      return { node: this.errorExpr(ast.range) };
    }
    const boundary: Boundary = { kind: 'lambda', captures: new Set(), usesThis: false };
    const saved = { scope: this.scope, ctx: this.ctx };
    const returns: JType[] = [];
    const resultType = inferReturn ? DYNAMIC : fn.returnType;
    this.scope = new Scope(saved.scope, boundary);
    this.ctx = { ...saved.ctx, returnType: resultType, lambdaReturns: inferReturn ? returns : undefined, inLambda: true };
    try {
      let differ = false;
      const params = ast.params.map((p, i) => {
        const declared = p.type && p.type.kind !== 'VarType';
        let t = declared ? this.resolveType(p.type!) : fn.params[i];
        for (let k = 0; k < p.dims; k++) t = arrayOf(t);
        // A type written is the function type's own; a wildcard of the target's leaves it open (JLS §15.27.3, §18.5.3).
        const open = target.tag === 'class' && target.args.some(a => a.tag === 'wildcard');
        const fits = (a: JType, b: JType) => a.tag !== 'primitive' && b.tag !== 'primitive' && isSubtype(erasure(a), erasure(b), this.b);
        if (declared && !isLoose(t) && !isLoose(fn.params[i]) && !sameType(erasure(t), erasure(fn.params[i])) && !(open && (fits(t, fn.params[i]) || fits(fn.params[i], t)))) differ = true;
        return this.declareLocal(p.name, t, 'param', p.modifiers.includes('final'), p.range);
      });
      if (differ) {
        this.misfits('incompatible parameter types in lambda expression', ast.range);
        return { node: this.errorExpr(ast.range) };
      }
      let body: B.BExpr | B.BBlock;
      let bodyType: JType | undefined;
      if (ast.body.kind === 'Block') {
        body = this.block(ast.body);
        bodyType = returns.length ? this.lub(returns.map(t => (t.tag === 'primitive' ? classType(this.b.box(t.name)) : t))) : VOID;
      } else if (inferReturn) {
        // What is known of the result says what a `<>` leaves out.
        body = this.expr(ast.body, ast.body.kind === 'NewObject' && ast.body.diamond && fn.returnType.tag === 'class' && fn.returnType.args.length ? fn.returnType : undefined);
        bodyType = body.type;
      } else if (fn.returnType.tag === 'void') {
        body = this.expr(ast.body);
        if (!isStatementExpression(ast.body)) {
          this.misfits('lambda body is not compatible with a void functional interface\n    (consider using a block lambda body, or use a statement expression instead)', ast.body.range);
        }
      } else {
        const value = this.expr(ast.body, fn.returnType);
        body = this.lambdaResult(value, fn.returnType, ast.body.range);
      }
      if (body.kind === 'Block' && fn.returnType.tag !== 'void' && !isLoose(fn.returnType) && completesNormally(body, this.flowClasses())) {
        this.misfits('bad return type in lambda expression\n    missing return value', ast.range);
      }
      const node: B.BLambda = {
        kind: 'Lambda', type: target, sam: fn.sam, params, body, captures: [...boundary.captures], usesThis: boundary.usesThis,
        impl: this.numbered(ast.range), owner: this.ctx.cls, samReturn: fn.returnType, text: this.sourceText(ast.range), range: ast.range,
      };
      return { node, bodyType };
    } finally {
      this.scope = saved.scope;
      this.ctx = saved.ctx;
    }
  }

  /** What a lambda gives, converted to its function type's result. */
  private lambdaResult(value: B.BExpr, to: JType, range: A.Range): B.BExpr {
    const before = this.diagnostics.length;
    const converted = this.assignConvert(value, to, range, 'return', 'bad return type in lambda expression');
    this.ctx.misfits?.push(...this.diagnostics.slice(before));
    return converted;
  }

  /**
   * A method reference (JLS §15.13), as a lambda whose body calls the method:
   * `Type::staticMethod`, `Type::instanceMethod` (the first argument is the
   * receiver), `expr::method` (the receiver evaluated once, now),
   * `this::method`, `super::method`, `Type::new` and `int[]::new`.
   */
  private bindMethodRef(ast: A.MethodRef, target: JType, inferReturn: boolean): { node: B.BExpr; bodyType?: JType } {
    const fn = this.functionType(target);
    if (!fn) return this.notFunctional(target, ast.range);
    const range = ast.range;
    const params = fn.params.map((t, i) => {
      const local = new LocalSymbol(`arg${i}`, t, 'param', true, range);
      local.hasInit = true;
      return local;
    });
    const arg = (i: number): B.BExpr => ({ kind: 'Local', local: params[i], type: params[i].type, range });
    const invalid = (detail: string) => {
      this.misfits(`invalid ${ast.name === 'new' ? 'constructor' : 'method'} reference\n    ${detail}`, range);
      return { node: this.errorExpr(range) };
    };
    /** Why none of these takes the function type's parameters: there is none, or as for a call. */
    const unfit = (methods: MethodSymbol[], cls: ClassSymbol, from: B.BExpr[] = params.map((_, i) => arg(i)), receiverType?: JType) => {
      if (this.accessError) return invalid(this.accessError);
      if (!methods.length) {
        this.error(`invalid method reference\n  cannot find symbol\n    symbol:   method ${ast.name}(${from.map(a => typeText(a.type)).join(',')})\n    location: ${classLocation(cls) ?? 'class'}`, range);
        return { node: this.errorExpr(range) };
      }
      const why = this.misfit(methods, from, receiverType);
      if (why.kind !== 'argument') return invalid([why.head, ...why.details].join('\n').replace(/\n/g, '\n    '));
      // (javac's message is about the method, and explains its types too.)
      const owner = this.declaringClass(why.method, receiverType);
      return invalid(`${unseen((owner === why.method.owner ? signatureText(why.method) : '') + typeText(this.thisType(owner)))}incompatible types: ${why.problem}`);
    };
    let body: B.BExpr | undefined;
    let receiver: B.BLambda['receiver'];
    let usesThis = false;
    if (ast.name === 'new') {
      const t = this.typeOfRefTarget(ast) ?? ERROR;
      if (t.tag === 'array') {
        this.numbered(range);
        body = { kind: 'NewArray', type: t, dims: params.length === 1 ? [this.assignConvert(arg(0), INT, range, 'index')] : [], range };
      } else if (t.tag === 'class') {
        if (t.symbol.isAbstract) return invalid(`${classText(t.symbol)} is abstract; cannot be instantiated`);
        const diamond = t.args.length === 0 && t.symbol.typeParams.length > 0;
        const type = diamond ? this.diamond(t.symbol, fn.returnType, false) : t;
        const chosen = this.chooseQuietly(t.symbol.constructors, params.map((_, i) => arg(i)), range, `constructor ${t.symbol.name}`, type, undefined, { diamond: diamond && type.args.length === 0 });
        if (!chosen) return unfit(t.symbol.constructors, t.symbol, undefined, type);
        let outer: B.BExpr | undefined;
        if (t.symbol.isInner) outer = this.enclosingThis(t.symbol.outer!, range, 'variable this');
        usesThis = outer !== undefined;
        if (t.symbol.isInner) this.numbered(range);
        body = { kind: 'New', cls: t.symbol, ctor: chosen.method, args: chosen.args, outer, type, range };
      }
    } else if (ast.target.kind === 'Super') {
      const self = this.superReceiver(ast.target);
      if (!isSelf(self)) return { node: self };
      usesThis = true;
      const methods = this.methodsOf((self.type as ClassT).symbol, ast.name).filter(m => !m.isStatic);
      const chosen = this.chooseQuietly(methods, params.map((_, i) => arg(i)), range, ast.name, self.type);
      if (!chosen) return unfit(methods, (self.type as ClassT).symbol, undefined, self.type);
      this.numbered(range);
      body = { kind: 'Call', method: chosen.method, dispatch: 'special', target: self, args: chosen.args, type: chosen.returnType, range };
    } else if (this.refTargetIsType(ast)) {
      const type = this.typeOfRefTarget(ast)!;
      const cls = this.classOf(type);
      if (!cls) return invalid(`${typeText(type)} has no methods`);
      const methods = this.methodsOf(cls, ast.name, type.tag === 'array' ? this.b.object : undefined);
      const asStatic = this.chooseQuietly(methods.filter(m => m.isStatic), params.map((_, i) => arg(i)), range, ast.name, type);
      // The first parameter is the receiver only if it is a subtype of the class (JLS §15.13.1), which a primitive isn't: mapToObj(Integer::toString) can only be toString(int) (#112).
      const unboundOk = params.length > 0 && params[0].type.tag !== 'primitive' && (isLoose(params[0].type) || isSubtype(params[0].type, erasure(type), this.b));
      const asInstance = unboundOk ? this.chooseQuietly(methods.filter(m => !m.isStatic), params.slice(1).map((_, i) => arg(i + 1)), range, ast.name, params[0].type) : undefined;
      if (asStatic && asInstance) {
        const [s, i] = [asStatic.method, asInstance.method];
        return invalid(`reference to ${ast.name} is ambiguous\n      both method ${signatureText(s)} in ${classText(s.owner)} and method ${signatureText(i)} in ${classText(i.owner)} match`);
      }
      if (asStatic) body = this.callNode(asStatic.method, undefined, asStatic, range);
      else if (asInstance) body = this.callNode(asInstance.method, arg(0), asInstance, range);
      else {
        // A method of an object named through its class, with no parameter to be the object.
        const instance = methods.length && !this.accessError ? this.chooseQuietly(methods.filter(m => !m.isStatic), params.map((_, i) => arg(i)), range, ast.name, type) : undefined;
        if (instance) return invalid(`unexpected instance method ${signatureText(instance.method)} found in unbound lookup`);
        return unfit(methods, cls, undefined, type);
      }
    } else {
      // expr::method: the receiver is evaluated once, when the reference is.
      const recv = this.expr(ast.target as A.Expr);
      let targetExpr = recv;
      if (recv.kind === 'This' || recv.kind === 'OuterThis') usesThis = true;
      else {
        const local = new LocalSymbol('$receiver', recv.type, 'param', true, range);
        local.hasInit = true;
        receiver = { local, value: recv };
        targetExpr = { kind: 'Local', local, type: recv.type, range };
      }
      const cls = this.classOf(recv.type);
      if (!cls) return invalid(`${typeText(recv.type)} cannot be dereferenced`);
      const methods = this.methodsOf(cls, ast.name);
      const chosen = this.chooseQuietly(methods, params.map((_, i) => arg(i)), range, ast.name, recv.type);
      if (!chosen) return unfit(methods, cls, undefined, recv.type);
      if (chosen.method.isStatic) return invalid(`unexpected static method ${signatureText(chosen.method)} found in bound lookup`);
      body = this.callNode(chosen.method, targetExpr, chosen, range);
    }
    if (!body) return invalid('the target is not a class');
    let bodyType: JType | undefined;
    if (inferReturn) bodyType = body.type;
    else if (fn.returnType.tag !== 'void') {
      const before = this.diagnostics.length;
      body = this.assignConvert(body, fn.returnType, range, 'return', 'bad return type in method reference');
      this.ctx.misfits?.push(...this.diagnostics.slice(before));
    }
    const node: B.BLambda = {
      kind: 'Lambda', type: target, sam: fn.sam, params, body, captures: [], usesThis, owner: this.ctx.cls, samReturn: fn.returnType, text: this.sourceText(range), range,
      methodRef: true, receiver,
    };
    if (usesThis) this.markThisUse();
    return { node, bodyType };
  }

  /** chooseMethod, without reporting anything when no method fits. */
  private chooseQuietly(candidates: MethodSymbol[], args: B.BExpr[], range: A.Range, what: string, receiver?: JType, expected?: JType, options: CallOptions = {}): Chosen | undefined {
    if (!candidates.length) return undefined;
    const before = this.diagnostics.length;
    const chosen = this.chooseMethod(candidates, args, range, what, receiver, expected, options);
    if (!chosen) this.diagnostics.length = before;
    return chosen;
  }

  /** The lambdas of each class by where they are in the source: a generic call binds its lambdas again with its target. */
  private readonly lambdas = new Map<ClassSymbol, Map<string, { range: A.Range; where: string; impl: { name: string } }>>();

  /** The method of a lambda, or of a method reference javac makes one of (its frame isn't shown), to be numbered in its class. */
  private numbered(range: A.Range): { name: string } {
    const { cls, method: m, isStatic } = this.ctx;
    let known = this.lambdas.get(cls);
    if (!known) this.lambdas.set(cls, known = new Map());
    const key = `${range.start}-${range.end}`;
    const where = m ? (m.isConstructor ? 'new' : m.name) : isStatic ? 'static' : 'new';
    const lambda = known.get(key) ?? { range, where, impl: { name: '' } };
    known.set(key, lambda);
    return lambda.impl;
  }

  /** Name each lambda's method as javac does, `lambda$main$0`: numbered in its class once everything has a type, in the source's order, one inside another before it (#167). */
  private nameLambdas(): void {
    for (const known of this.lambdas.values()) {
      const inOrder = [...known.values()].sort((a, b) => a.range.end - b.range.end || b.range.start - a.range.start);
      inOrder.forEach(({ where, impl }, i) => { impl.name = `lambda$${where}$${i}`; });
    }
  }

  /** A piece of the source on one line, for drawing a lambda. */
  private sourceText(range: A.Range): string {
    const text = this.source.slice(range.start, range.end).replace(/\s+/g, ' ').trim();
    return text.length > 60 ? `${text.slice(0, 57)}…` : text;
  }

  private unsupportedLibrary(n: A.Name): B.BExpr | undefined {
    // The class's simple name first (BigInteger.valueOf), or after its package (java.math.BigInteger.ONE, #71).
    let i = 0;
    if (n.parts[0].name === 'java' || n.parts[0].name === 'javax') while (i < n.parts.length - 1 && /^[a-z]/.test(n.parts[i].name)) i++;
    const names = n.parts.slice(0, i + 1).map(p => p.name);
    if (!isLibraryGap(names, this.imports)) return undefined;
    if (i === 0) {
      if (this.scope.lookup(names[0]) || this.declarer.findType(names[0], this.typeContext())) return undefined;
      for (let c: ClassSymbol | undefined = this.ctx.cls; c; c = c.outer) if (findField(c, names[0])) return undefined;
    } else if (this.libraryClass(names)) return undefined;
    return this.unsupportedExpr(`The ${names[i]} class`, n.parts[i].range, true);
  }

  // ── Object creation ──

  // ── Local and anonymous classes (#16) ──

  /** A class declared in a block: bound where it appears, so its code sees the enclosing locals (captured) and `this`. */
  private localClass(decl: A.TypeDecl, range: A.Range): B.BStmt {
    const host = this.ctx.cls;

    const sym = this.declarer.enter(decl, '', host, this.scope);
    if (this.declarer.duplicates.has(sym)) return { kind: 'Empty', range };
    sym.isLocal = true;
    sym.declaredIn = this.placeName();
    const count = (host.localCounts.get(decl.name) ?? 0) + 1;
    host.localCounts.set(decl.name, count);
    sym.flatName = `${host.binaryName}$${count}${decl.name}`;
    // Local enums, records and interfaces are static; a local class has an enclosing instance where `this` exists.
    sym.staticContext = this.ctx.isStatic || decl.kind !== 'ClassDecl';
    this.scope.types.set(decl.name, sym);
    this.bindInCode(sym);
    return { kind: 'Empty', range };
  }

  /** An anonymous class's symbol, `Host$1` as javac numbers them, extending (or implementing) `base`, its body bound here. */
  private newAnonymousClass(base: ClassT, { body, bodyRange, range, type }: { body?: A.Member[]; bodyRange?: A.Range; range: A.Range; type?: A.TypeNode }, fromDiamond = false): ClassSymbol {
    const host = this.ctx.cls;
    const name = `${host.binaryName}$${++host.anonymousCount}`;
    const decl: A.ClassDecl = { kind: 'ClassDecl', modifiers: [], name, typeParams: [], interfaces: [], permits: [], members: body ?? [], range };
    const sym = this.declarer.enter(decl, '', host);
    sym.isAnonymous = true;
    sym.bodyRange = bodyRange;
    sym.superRange = type?.range;
    sym.fromDiamond = fromDiamond;
    sym.flatName = name;
    sym.modifiers.add('final');
    sym.staticContext = this.ctx.isStatic;
    this.bindInCode(sym, () => {
      if (base.symbol.isInterface) sym.interfaces = [base];
      else sym.superclass = base;
    });
    return sym;
  }

  /** Declare and bind a local or anonymous class (and its member classes) behind a capture boundary in the current scope. */
  private bindInCode(sym: ClassSymbol, adjustSupertypes?: () => void): void {
    const lexicalScope = new Scope(this.scope, { kind: 'class', cls: sym });
    const where: TypeContext = { ...this.typeContext(), scope: lexicalScope };
    this.declarer.resolveHeaders(sym, where);
    adjustSupertypes?.();
    this.declarer.checkCycles([sym]);
    this.declarer.resolveMembers(sym, where);
    const saved = { ctx: this.ctx, scope: this.scope, lexical: this.lexicalScope };
    this.lexicalScope = lexicalScope;
    try {
      const all: ClassSymbol[] = [];
      const collect = (c: ClassSymbol) => { all.push(c); for (const m of c.memberTypes.values()) collect(m); };
      collect(sym);
      for (const c of all) this.checkClass(c);
      for (const c of all) this.extraClasses.push(this.bindClass(c));
    } finally {
      this.ctx = saved.ctx;
      this.scope = saved.scope;
      this.lexicalScope = saved.lexical;
    }
  }

  /** `new T(…) { … }`: an anonymous class's object, made by its superclass's constructor. */
  private anonymous(e: A.NewObject, expected?: JType): B.BExpr {
    const range = e.range;
    const resolved = this.declarer.resolveType(e.type, this.typeContext());
    if (resolved.tag !== 'class') {
      if (resolved.tag === 'dynamic') return this.unsupportedExpr(`The ${e.type.parts[e.type.parts.length - 1].name} class`, range, true);
      return this.errorExpr(range); // reported: no such class (#109)
    }
    const base = e.diamond ? this.diamond(resolved.symbol, expected, false) : resolved;
    const baseSym = base.symbol;
    if (baseSym.kind === 'enum') this.error('enum classes may not be instantiated', range);
    if (baseSym.isFinal) this.error(`cannot inherit from final ${classText(baseSym)}`, e.type.range);
    if (baseSym.kind === 'enum') this.error('enum classes are not extensible', e.bodyRange ?? range);
    if (baseSym.isFinal || baseSym.kind === 'enum') return this.errorExpr(range);
    if (!baseSym.isInterface && !isExtensible(baseSym)) {
      return this.unsupportedExpr(`Anonymous subclasses of library classes (${baseSym.name})`, range);
    }
    const args = e.args.map(a => this.argExpr(a));
    let ctor: MethodSymbol | undefined;
    let converted = args;
    if (baseSym.isInterface) {
      if (args.length) this.error('anonymous class implements interface; cannot have arguments', args[0].range);
    } else {
      const before = this.diagnostics.length;
      const chosen = this.chooseMethod(baseSym.constructors, args, this.preferred(e.range), `constructor ${baseSym.name}`, base);
      if (!chosen) {
        // Of an argument that doesn't fit, javac says two things: that, and that there is no such constructor, once it has looked at the body.
        if (this.diagnostics.slice(before).some(d => d.simplified && d.message.startsWith('incompatible types'))) {
          this.within(() => this.newAnonymousClass(base, e, e.diamond));
          this.diagnostics.push({ kind: 'error', message: `cannot find symbol\n  symbol: constructor (${args.map(a => typeText(a.type)).join(',')})`, range });
        }
        return this.errorExpr(range);
      }
      ctor = chosen.method;
      converted = chosen.args;
    }
    const sym = this.within(() => this.newAnonymousClass(base, e, e.diamond));
    const outer = sym.outerField ? this.enclosingThis(this.ctx.cls, range, 'variable this') : undefined;
    return { kind: 'New', cls: sym, ctor, args: converted, outer, anonymous: true, type: classType(sym), range };
  }

  private newObject(e: A.NewObject, expected?: JType): B.BExpr {
    const range = e.range;
    if (e.body) return this.anonymous(e, expected);
    // `o.new Inner()`: Inner is a member class of o's type (JLS §15.9.1), however deeply nested (#76).
    const qualifier = e.outer ? this.expr(e.outer) : undefined;
    const args = e.args.map(a => this.argExpr(a));
    if (qualifier?.type.tag === 'error') return this.errorExpr(range);
    const resolved = (qualifier && this.memberOfQualifier(e.type, qualifier.type)) ?? this.declarer.resolveType(e.type, this.typeContext());
    if (resolved.tag !== 'class') {
      if (resolved.tag === 'dynamic') return this.unsupportedExpr(`The ${e.type.parts[e.type.parts.length - 1].name} class`, range, true);
      // An object doesn't know its type arguments, so `new T()` has no class to make.
      if (resolved.tag === 'typevar') this.error(`unexpected type\n  required: class\n  found:    type parameter ${typeText(resolved)}`, e.type.range);
      return this.errorExpr(range); // reported: no such class (#109)
    }
    let type = resolved;
    const cls = type.symbol;
    if (cls.kind === 'enum') {
      this.error('enum classes may not be instantiated', range);
      return this.errorExpr(range);
    }
    if (cls.isAbstract) {
      this.error(`${classText(cls)} is abstract; cannot be instantiated`, this.preferred(e.range));
      return this.errorExpr(range);
    }
    if (cls.isLibrary && !cls.constructors.length) return this.unsupportedExpr(`The ${cls.name} class`, range, true);
    // An inner class's object needs its enclosing instance: `o.new Inner()`, or `this` (or an enclosing one).
    let outer: B.BExpr | undefined;
    if (qualifier) {
      if (!cls.isInner) {
        this.error(`qualified new of static class`, range);
        return this.errorExpr(range);
      }
      outer = qualifier;
    } else if (cls.isInner || ((cls.isLocal || cls.isAnonymous) && !cls.staticContext && cls.outerField)) {
      outer = this.enclosingThis(cls.outer!, range, 'variable this');
      if (!outer) return this.errorExpr(range);
    }
    let diamond = false;
    if (e.diamond && cls.typeParams.length === 0) {
      this.error(`cannot infer type arguments for ${classText(cls)}\n  reason: cannot use '<>' with non-generic class ${classText(cls)}`, typeRange(e.type, this.source));
      return this.errorExpr(range);
    }
    if (e.diamond) {
      type = this.diamond(cls, expected, args.length > 0);
      diamond = type.args.length === 0 && cls.typeParams.length > 0;
    }
    const before = this.diagnostics.length;
    const chosen = this.chooseMethod(cls.constructors, args, this.preferred(e.range), `constructor ${cls.name}`, type, undefined, { diamond });
    if (!chosen) {
      // A constructor the JDK class has and the stubs lack: JavaTutor's gap, as for a method (#109).
      const gap = cls.isLibrary ? this.jdkOverloadTakes(cls, 'new', args, cls.constructors) : undefined;
      if (!gap && e.diamond && this.diagnostics.slice(before).some(d => /^(?:no suitable|constructor|incompatible types)/.test(d.message))) {
        this.diagnostics.length = before;
        this.diamondProblem(e, cls, args, expected);
      }
      if (!gap) return this.errorExpr(range);
      this.diagnostics.length = before;
      return this.unsupportedExpr(`new ${cls.name}${gap.slice(3)}`, range, true);
    }
    if (diamond && chosen.classArgs) {
      type = classType(cls, chosen.classArgs);
      if (expected?.tag === 'class' && expected.args.length && isSubtype(erasure(type), erasure(expected), this.b) && !isSubtype(type, expected, this.b)) {
        this.diamondProblem(e, cls, args, expected);
        return this.errorExpr(range);
      }
    }
    const node: B.BExpr = { kind: 'New', cls, ctor: chosen.method, args: chosen.args, outer, type, range };
    if (diamond && !chosen.classArgs) this.polyNodes.add(node);
    if (diamond) this.genericNodes.add(node);
    if (e.diamond) this.diamonds.set(node, e);
    return node;
  }

  /** `new Box<>(5)` for a Box<String>, or one no constructor takes: why Box's type arguments can't be inferred. */
  private diamondProblem(e: A.NewObject, cls: ClassSymbol, args: B.BExpr[], expected: JType | undefined): void {
    const head = `cannot infer type arguments for ${classText(cls)}<>`;
    // The constructor the arguments alone choose is the one whose result the target refuses.
    const fitting = this.chooseQuietly(cls.constructors, args, e.range, cls.name, classType(cls), undefined, { diamond: true });
    const ctor = fitting?.method ?? (cls.constructors.length === 1 ? cls.constructors[0] : undefined);
    if (!ctor) return this.error(head, this.preferred(e.range));
    const why = this.whyNot(ctor, [...cls.typeParams, ...ctor.typeParams], ctor.params.map(p => p.type), args, fitting ? '      ' : '    ', fitting && expected);
    if (fitting) this.error(`incompatible types: ${head}\n    reason: ${why.reason}`, typeRange(e.type, this.source));
    else if (why.argument) this.diagnostics.push({ kind: 'error', message: `incompatible types: ${why.argument.problem}`, range: why.argument.at ?? this.preferred(e.range), simplified: true });
    else this.error(`${head}\n  reason: ${why.reason}`, this.preferred(e.range));
  }

  /** The member class `o.new Name<…>()` names, seen through o's type (its type arguments kept, #76). */
  private memberOfQualifier(t: A.ClassType, qualifier: JType): ClassT | undefined {
    if (t.parts.length !== 1 || qualifier.tag !== 'class') return undefined;
    const part = t.parts[0];
    const member = this.declarer.memberType(qualifier.symbol, part.name);
    if (!member) return undefined;
    const type = classType(member, part.typeArgs?.map(a => this.resolveType(a)) ?? []);
    const outer = member.outer && asSuper(qualifier, member.outer);
    return outer && (outer.args.length || outer.outer) ? { ...type, outer } : type;
  }

  /** `T.class`: the Class object of a type, named as Class.getName() names it. */
  private classLiteral(e: A.ClassLiteral): B.BExpr {
    const t = e.type.kind === 'VoidType' ? VOID : this.resolveType(e.type);
    const binary = (x: JType): string => {
      if (x.tag === 'primitive') return x.name;
      if (x.tag === 'void') return 'void';
      if (x.tag === 'class') return x.symbol.binaryName;
      return '?';
    };
    const descriptor = (x: JType): string => {
      if (x.tag === 'array') return `[${descriptor(x.component)}`;
      if (x.tag === 'primitive') return { int: 'I', long: 'J', double: 'D', float: 'F', char: 'C', byte: 'B', short: 'S', boolean: 'Z' }[x.name];
      return `L${binary(x)};`;
    };
    const simple = (x: JType): string => (x.tag === 'array' ? `${simple(x.component)}[]` : x.tag === 'class' ? x.symbol.name : binary(x));
    const name = t.tag === 'array' ? descriptor(t) : binary(t);
    const boxed = t.tag === 'primitive' ? classType(this.b.box(t.name)) : t.tag === 'void' ? this.objectType : t;
    const classSym = this.lib.byName('Class')!;
    return { kind: 'ClassLiteral', name, simpleName: simple(t), type: classType(classSym, [boxed]), range: e.range };
  }

  /** `new ArrayList<>()`: the type arguments the target type implies, else none (raw). An Object, or a `Collection<?>`, leaves them to the constructor's arguments, if it has any. */
  private diamond(cls: ClassSymbol, expected: JType | undefined, hasArgs: boolean): ClassT {
    if (!expected || expected.tag !== 'class' || !cls.typeParams.length) return classType(cls);
    if (hasArgs && (!expected.args.length || expected.args.some(a => a.tag === 'wildcard' && a.kind !== 'super'))) return classType(cls);
    const generic = asSuper(classType(cls, cls.typeParams), expected.symbol);
    if (!generic || generic.args.length !== expected.args.length) return classType(cls);
    const args = cls.typeParams.map(tp => {
      const i = generic.args.findIndex(a => a.tag === 'typevar' && a.id === tp.id);
      return i >= 0 ? readType(expected.args[i], this.objectType) : this.objectType;
    });
    return classType(cls, args);
  }

  private newArray(e: A.NewArray): B.BExpr {
    let type: JType = this.resolveType(e.elementType);
    if (type.tag === 'error') return this.errorExpr(e.range);
    const dims = e.dimExprs.length + e.extraDims;
    for (let i = 0; i < dims; i++) type = arrayOf(type);
    if (type.tag !== 'array') return this.errorExpr(e.range);
    // An array checks what is stored in it, which it couldn't against a type its objects don't know.
    if (!isReifiable(type)) this.error('generic array creation', e.range);
    if (e.init) return { ...this.arrayLiteral(e.init, type), range: e.range } as B.BExpr;
    return { kind: 'NewArray', type, dims: e.dimExprs.map(d => this.index(d)), range: e.range };
  }

  // ── Operators ──

  private unary(e: A.Unary): B.BExpr {
    const operand = this.expr(e.operand);
    const range = e.range;
    if (operand.type.tag === 'error') return { kind: 'Unary', op: e.op, operand, type: ERROR, range };
    if (e.op === '!') {
      if (!isLoose(operand.type) && primitiveOf(operand.type)?.name !== 'boolean') {
        this.error(`bad operand type ${typeText(operand.type)} for unary operator '!'`, this.preferred(range));
        return this.errorExpr(range);
      }
      const v = this.assignConvert(operand, BOOLEAN, range, 'operand', undefined, `bad operand type ${typeText(operand.type)} for unary operator '!'`);
      const not = this.fold({ kind: 'Unary', op: '!', operand: v, type: BOOLEAN, range });
      const m = this.matched.get(operand);
      if (m) this.matched.set(not, { t: m.f, f: m.t });
      return not;
    }
    if (isLoose(operand.type)) return { kind: 'Unary', op: e.op, operand, type: DYNAMIC, range };
    const p = primitiveOf(operand.type);
    if (!p || p.name === 'boolean' || (e.op === '~' && !isIntegral(p))) {
      this.error(`bad operand type ${typeText(operand.type)} for unary operator '${e.op}'`, this.preferred(range));
      return this.errorExpr(range);
    }
    const promoted = unaryPromote(p);
    return this.fold({ kind: 'Unary', op: e.op, operand: this.convertTo(this.unbox(operand), promoted, 'widen'), type: promoted, range });
  }

  private incDec(e: A.IncDec): B.BExpr {
    const target = this.expr(e.operand);
    if (target.kind === 'ArrayLength') {
      this.error('cannot assign a value to final variable length', this.preferred(e.operand.range));
      return this.errorExpr(e.range);
    }
    if (!isLValue(target)) {
      if (target.type.tag !== 'error') this.error(`unexpected type\n  required: variable\n  found:    value`, this.preferred(e.operand.range));
      return this.errorExpr(e.range);
    }
    const p = primitiveOf(target.type);
    if (!isLoose(target.type) && (!p || p.name === 'boolean')) {
      this.error(`bad operand type ${typeText(target.type)} for unary operator '${e.op}'`, this.preferred(e.range));
      return this.errorExpr(e.range);
    }
    if (target.kind === 'Local') this.assigns(target, target.range);
    this.checkFinal(target, this.preferred(e.operand.range));
    return { kind: 'IncDec', op: e.op, prefix: e.prefix, target, type: target.type, range: e.range };
  }

  private binary(e: A.Binary): B.BExpr {
    if (e.op === '&&' || e.op === '||') return this.logical(e);
    const left = this.expr(e.left);
    const right = this.expr(e.right);
    return this.binaryOp(e.op, left, right, e.range, this.operatorRange(e));
  }

  /** `&&` and `||`: the right operand sees the variables of the left one's patterns, matched or not as it is evaluated (JLS §6.3.1). */
  private logical(e: A.Binary): B.BExpr {
    const and = e.op === '&&';
    const left = this.expr(e.left);
    const l = this.matchedBy(left);
    const right = this.seeing(and ? l.t : l.f, () => this.expr(e.right));
    const r = this.matchedBy(right);
    const node = this.binaryOp(e.op, left, right, e.range, this.operatorRange(e));
    // `a || b` true, or `a && b` false, doesn't say which matched: neither's variable is in scope, and the two can't share a name.
    const [one, other] = and ? [l.f, r.f] : [l.t, r.t];
    if (one.some(x => other.some(y => x.name === y.name))) this.error('illegal attempt to redefine an existing match binding', this.operatorRange(e));
    if (l.t.length + l.f.length + r.t.length + r.f.length > 0) {
      this.matched.set(node, and ? { t: [...l.t, ...r.t], f: [] } : { t: [], f: [...l.f, ...r.f] });
    }
    return node;
  }

  /** `left op right`; javac reports bad operands at the operator (`opRange`). */
  private binaryOp(op: A.BinaryOp, left: B.BExpr, right: B.BExpr, range: A.Range, opRange = range): B.BExpr {
    const lt = left.type, rt = right.type;
    const voidOperand = lt.tag === 'void' ? left : rt.tag === 'void' ? right : undefined;
    if (voidOperand) {
      this.error("'void' type not allowed here", this.preferred(voidOperand.range));
      return this.errorExpr(range);
    }
    if (lt.tag === 'error' || rt.tag === 'error') return { kind: 'Binary', op, left, right, type: ERROR, range };
    const bad = () => {
      this.error(`bad operand types for binary operator '${op}'\n  first type:  ${typeText(lt)}\n  second type: ${typeText(rt)}`, opRange);
      return this.errorExpr(range);
    };
    if (op === '&&' || op === '||') {
      const isBoolean = (t: JType) => isLoose(t) || primitiveOf(t)?.name === 'boolean';
      if (!isBoolean(lt) || !isBoolean(rt)) return bad();
      const l = this.assignConvert(left, BOOLEAN, left.range, 'operand', undefined, `bad operand types for binary operator '${op}'`);
      const r = this.assignConvert(right, BOOLEAN, right.range, 'operand', undefined, `bad operand types for binary operator '${op}'`);
      return this.fold({ kind: 'Logical', op, left: l, right: r, type: BOOLEAN, range });
    }
    if (op === '+' && (this.isString(lt) || this.isString(rt))) {
      if (lt.tag === 'void' || rt.tag === 'void') return bad();
      // (A String is taken as one, anything else as an Object.)
      const operand = (e: B.BExpr) => (this.isString(e.type) ? this.used(e, this.stringType) : e);
      return this.fold({ kind: 'Concat', left: operand(left), right: operand(right), type: this.stringType, range });
    }
    if (isLoose(lt) || isLoose(rt)) {
      // Compared with null or an object, or of a class JavaTutor lacks: which object it is, nothing to unbox (#159).
      const isObject = (t: JType) => t.tag === 'null' || (t.tag === 'dynamic' && t.gap !== undefined) || (isReference(t) && !isLoose(t) && !primitiveOf(t));
      if ((op === '==' || op === '!=') && (isObject(lt) || isObject(rt))) return { kind: 'RefEquals', negate: op === '!=', left, right, type: BOOLEAN, range };
      const type = ['==', '!=', '<', '>', '<=', '>='].includes(op) ? BOOLEAN : DYNAMIC;
      return { kind: 'Binary', op, left, right, type, range };
    }
    const lp = primitiveOf(lt), rp = primitiveOf(rt);
    if (op === '==' || op === '!=') {
      // Numeric or boolean equality when either side is primitive (the other is unboxed); otherwise identity.
      if ((isPrimitive(lt) || isPrimitive(rt)) && lp && rp) {
        if ((lp.name === 'boolean') !== (rp.name === 'boolean')) {
          this.error(`incomparable types: ${typeText(lt)} and ${typeText(rt)}`, opRange);
          return this.errorExpr(range);
        }
        if (lp.name === 'boolean') return this.fold({ kind: 'Binary', op, left: this.unbox(left), right: this.unbox(right), type: BOOLEAN, range });
        const t = binaryPromote(lp, rp);
        return this.fold({ kind: 'Binary', op, left: this.promote(left, t), right: this.promote(right, t), type: BOOLEAN, range });
      }
      if (isReference(lt) && isReference(rt)) {
        if (!castable(lt, rt, this.b) && !castable(rt, lt, this.b)) {
          this.error(`incomparable types: ${typeText(lt)} and ${typeText(rt)}`, opRange);
          return this.errorExpr(range);
        }
        return { kind: 'RefEquals', negate: op === '!=', left, right, type: BOOLEAN, range };
      }
      return bad();
    }
    if (!lp || !rp) return bad();
    if (op === '&' || op === '|' || op === '^') {
      if (lp.name === 'boolean' && rp.name === 'boolean') return this.fold({ kind: 'Binary', op, left: this.unbox(left), right: this.unbox(right), type: BOOLEAN, range });
      if (!isIntegral(lp) || !isIntegral(rp)) return bad();
      const t = binaryPromote(lp, rp);
      return this.fold({ kind: 'Binary', op, left: this.promote(left, t), right: this.promote(right, t), type: t, range });
    }
    if (lp.name === 'boolean' || rp.name === 'boolean') return bad();
    if (op === '<<' || op === '>>' || op === '>>>') {
      if (!isIntegral(lp) || !isIntegral(rp)) return bad();
      const t = unaryPromote(lp);
      return this.fold({ kind: 'Binary', op, left: this.promote(left, t), right: this.promote(right, unaryPromote(rp)), type: t, range });
    }
    const t = binaryPromote(lp, rp);
    const comparison = op === '<' || op === '>' || op === '<=' || op === '>=';
    return this.fold({ kind: 'Binary', op, left: this.promote(left, t), right: this.promote(right, t), type: comparison ? BOOLEAN : t, range });
  }

  private assign(e: A.Assign): B.BExpr {
    const target = this.uncaptured(e.target);
    const range = e.range;
    if (target.kind === 'ArrayLength') {
      this.error('cannot assign a value to final variable length', this.preferred(e.target.range));
      this.expr(e.value);
      return { kind: 'Const', value: null, type: INT, range };
    }
    if (!isLValue(target)) {
      if (target.kind === 'This') this.error("cannot assign to 'this'", e.target.range);
      else if (target.type.tag !== 'error') this.error('unexpected type\n  required: variable\n  found:    value', this.preferred(e.target.range));
      this.expr(e.value);
      return this.errorExpr(range);
    }
    const tt = target.type;
    if (target.kind === 'Local') this.assigns(target, target.range);
    this.checkFinal(target, this.preferred(e.target.range));
    if (e.op === '=') {
      const value = this.initializerExpr(e.value, tt);
      return { kind: 'Assign', target, value, type: tt, range };
    }
    const op = e.op.slice(0, -1) as A.BinaryOp;
    const value = this.expr(e.value);
    if (op === '+' && this.isString(tt)) return { kind: 'CompoundAssign', op, concat: true, target, value, type: tt, range };
    if (isLoose(tt) || isLoose(value.type)) return { kind: 'CompoundAssign', op, concat: false, target, value, type: tt, range };
    // Checked as `target op value` would be, then narrowed back to the target's type.
    const check = this.binaryOp(op, target, value, range, this.operatorRange(e));
    // (It has the target's type even so.)
    if (check.type.tag === 'error') return { kind: 'CompoundAssign', op, concat: false, target, value, type: tt, range };
    // `n += s` is `n = (int) (n + s)`: a String result can't be cast back (JLS §15.26.2).
    if (!isLoose(check.type) && !castable(check.type, tt, this.b)) {
      this.diagnostics.push({
        kind: 'error', message: `incompatible types: ${typeText(check.type)} cannot be converted to ${typeText(tt)}`,
        range: this.preferred(e.value.range),
      });
      return { kind: 'CompoundAssign', op, concat: false, target, value, type: tt, range };
    }
    const rp = primitiveOf(value.type);
    const operand = op === '<<' || op === '>>' || op === '>>>' ? this.promote(value, unaryPromote(rp!)) : this.unbox(value);
    return { kind: 'CompoundAssign', op, concat: false, target, value: operand, type: tt, range };
  }

  /**
   * An assignment to a final variable that can't be its first: one with an
   * initializer, or a field outside its own class's constructors and
   * initializers, or of another object. Whether another is assigned once is
   * flow's to say.
   */
  private checkFinal(target: B.BLValue, range: A.Range): void {
    if (target.kind === 'Local') {
      const { name, kind, isFinal, hasInit } = target.local;
      if (kind === 'resource') this.error(`auto-closeable resource ${name} may not be assigned`, range);
      else if (isFinal && hasInit && (kind === 'local' || kind === 'pattern')) this.error(`cannot assign a value to final variable ${name}`, range);
      return;
    }
    if (target.kind !== 'Field' && target.kind !== 'StaticField') return;
    const f = target.field;
    if (!f.isFinal) return;
    const { method, cls, isStatic } = this.ctx;
    const initializing = cls === f.owner && isStatic === f.isStatic && (!method || (method.isConstructor && !(method.decl?.kind === 'ConstructorDecl' && method.decl.compact)));
    // Its own name, or `this.` before it: `Main.MAX = 1` isn't an initialization either.
    const own = target.kind === 'Field' ? target.target.kind === 'This' : this.source[range.start] !== '.';
    if (initializing && own && f.decl?.init === undefined && f.enumOrdinal === undefined) return;
    this.error(`cannot assign a value to ${f.isStatic ? 'static final' : 'final'} variable ${f.name}`, range);
  }

  /** An expression converted to a type by assignment conversion (also `{…}` for an array type). */
  private initializerExpr(e: A.Expr, type: JType): B.BExpr {
    if (e.kind === 'ArrayInit') return this.arrayLiteral(e, type);
    return this.assignConvert(this.expr(e, type), type, e.range, 'assignment');
  }

  private conditional(e: A.Conditional, expected?: JType): B.BExpr {
    const cond = this.condition(e.cond);
    const { t, f } = this.matchedBy(cond);
    const a = this.seeing(t, () => this.expr(e.then, expected)), b = this.seeing(f, () => this.expr(e.else, expected));
    let type = this.conditionalType(a.type, b.type, [constantOf(a), constantOf(b)]);
    // A reference conditional has its target's type (a poly expression, JLS §15.25.3) when both branches fit it.
    if (expected && isReference(expected) && !isPrimitive(type) && [a, b].every(x => !isLoose(x.type) && assignable(x.type, expected, this.b, constantOf(x)))) type = expected;
    const conv = (x: B.BExpr) => (type.tag === 'error' ? x : this.assignConvert(x, type, x.range, 'assignment'));
    const node = this.fold({ kind: 'Conditional', cond, then: conv(a), else: conv(b), type, range: e.range });
    this.branches.set(node, [a, b]);
    if ([a, b].some(x => this.genericNodes.has(x) || this.polyNodes.has(x))) this.genericNodes.add(node);
    return node;
  }

  /** The type of `c ? a : b` (JLS §15.25), also used for a switch expression's results. */
  private conditionalType(a: JType, b: JType, constants?: (ConstValue | undefined)[]): JType {
    if (isLoose(a)) return b.tag === 'null' ? DYNAMIC : isLoose(b) ? DYNAMIC : a;
    if (isLoose(b)) return b;
    if (sameType(a, b)) return a;
    const pa = primitiveOf(a), pb = primitiveOf(b);
    if (pa && pb && pa.name === 'boolean' && pb.name === 'boolean') return BOOLEAN;
    // A numeric conditional (JLS §15.25.2), boxed operands too: Integer and Double make a double, so 1 prints as 1.0 (#76).
    if (pa && pb && pa.name !== 'boolean' && pb.name !== 'boolean') {
      if (sameType(pa, pb)) return pa;
      const narrow = ['byte', 'short', 'char'];
      if ((pa.name === 'short' && pb.name === 'byte') || (pa.name === 'byte' && pb.name === 'short')) return primitive('short');
      // byte, short or char (or their boxes) against an int constant that fits: the narrower type.
      const fits = (t: PrimitiveT, c: ConstValue | undefined) => typeof c === 'number' && assignable(INT, t, this.b, c);
      if (narrow.includes(pa.name) && pb.name === 'int' && isPrimitive(b) && fits(pa, constants?.[1])) return pa;
      if (narrow.includes(pb.name) && pa.name === 'int' && isPrimitive(a) && fits(pb, constants?.[0])) return pb;
      return binaryPromote(pa, pb);
    }
    if (a.tag === 'null' && b.tag === 'primitive') return classType(this.b.box(b.name));
    if (b.tag === 'null' && a.tag === 'primitive') return classType(this.b.box(a.name));
    if (a.tag === 'null') return b;
    if (b.tag === 'null') return a;
    const box = (t: JType) => (t.tag === 'primitive' ? classType(this.b.box(t.name)) : t);
    return this.lub([box(a), box(b)]);
  }

  /**
   * The least upper bound of reference types (JLS §4.10.4): one that is a
   * supertype of the others, else the classes and interfaces they all have
   * that no other shared one extends, as an intersection if several (two
   * records implementing Shape: `Record & Shape`, #103), with type arguments
   * that contain each one's (`lcta`).
   */
  private lub(types: JType[], depth = 0): JType {
    const refs = types.filter(t => !isLoose(t) && t.tag !== 'null');
    if (!refs.length) return types[0] ?? this.objectType;
    const top = refs.find(t => refs.every(s => isSubtype(s, t, this.b)));
    if (top) return top;
    if (refs.every(t => t.tag === 'array')) {
      const components = refs.map(t => (t as ArrayT).component);
      return components.some(isPrimitive) ? this.objectType : arrayOf(this.lub(components, depth));
    }
    // Every class and interface the first has (its superclasses first), kept if the others have it too.
    const shared: ClassSymbol[] = [];
    const visit = (t: JType) => {
      if (t.tag === 'typevar') return visit(t.bound);
      if (t.tag !== 'class') return;
      if (!t.symbol.intersection && !shared.includes(t.symbol) && refs.every(r => asSuper(r, t.symbol))) shared.push(t.symbol);
      directSupertypes(t).forEach(visit);
    };
    visit(refs[0]);
    const extendsOther = (a: ClassSymbol, b: ClassSymbol) => a !== b && (b === this.b.object || asSuper(classType(a), b) !== undefined);
    const minimal = shared.filter(s => !shared.some(other => extendsOther(other, s)));
    if (!minimal.length) return this.objectType;
    const components = minimal.map(symbol => {
      if (!symbol.typeParams.length) return classType(symbol);
      const seen = refs.map(r => asSuper(r, symbol)!);
      if (seen.some(s => s.args.length !== symbol.typeParams.length)) return classType(symbol);
      return classType(symbol, symbol.typeParams.map((_, i) => seen.map(s => s.args[i]).reduce((a, b) => this.lcta(a, b, depth))));
    });
    return components.length === 1 ? components[0] : this.declarer.intersection(components);
  }

  /** The least type argument containing two (JLS §4.10.4): themselves if the same, else a wildcard bounded by what they share (`?` once that repeats, as for Comparable). */
  private lcta(a: JType, b: JType, depth: number): JType {
    if (sameType(a, b)) return a;
    const upper = (t: JType) => (t.tag === 'wildcard' ? (t.kind === 'extends' ? t.bound : undefined) : t);
    const ua = upper(a), ub = upper(b);
    const bound = ua && ub && depth < 2 ? this.lub([ua, ub], depth + 1) : undefined;
    return bound && !(bound.tag === 'class' && bound.symbol === this.b.object) ? { tag: 'wildcard', kind: 'extends', bound } : { tag: 'wildcard', kind: 'unbounded' };
  }

  private cast(e: A.Cast): B.BExpr {
    const target = this.resolveType(e.type);
    // (Runnable) () -> …: the cast gives the lambda its target type.
    if (e.expr.kind === 'Lambda' || e.expr.kind === 'MethodRef') return this.bindFunctional(e.expr, target, false).node;
    const value = this.expr(e.expr);
    const range = e.range;
    const s = value.type;
    if (isLoose(s) || isLoose(target)) return { kind: 'Convert', conversion: 'checkcast', expr: value, type: target, range };
    if (!castable(s, target, this.b)) {
      this.error(`incompatible types: ${typeText(s)} cannot be converted to ${typeText(target)}`, e.expr.kind === 'Parens' ? e.expr.range : this.preferred(e.expr.range));
      return this.errorExpr(range);
    }
    if (target.tag === 'primitive') {
      const p = primitiveOf(s);
      let v = value;
      if (!p) v = this.convertTo({ kind: 'Convert', conversion: 'checkcast', expr: value, type: classType(this.b.box(target.name)), range }, target, 'unbox');
      else if (!isPrimitive(s)) v = this.unbox(value);
      const vp = primitiveOf(v.type)!;
      if (sameType(vp, target)) return { ...v, range } as B.BExpr;
      return this.fold({ kind: 'Convert', conversion: widensTo(vp, target) ? 'widen' : 'narrow', expr: v, type: target, range });
    }
    // (With the cast's own range, for the caret of an error about it.)
    if (s.tag === 'primitive') return { ...this.assignConvert(value, target, e.expr.range, 'cast'), range } as B.BExpr;
    if (isSubtype(s, target, this.b)) return { kind: 'Convert', conversion: 'widen', expr: value, type: target, range };
    // To a type whose type arguments the value's doesn't say: javac's "unchecked cast".
    if (!isReifiable(target) && this.isUncheckedCast(s, target)) this.unchecked = true;
    return { kind: 'Convert', conversion: 'checkcast', expr: value, type: target, range };
  }

  /**
   * Is a cast to a type the runtime can't check unchecked (JLS §5.5.2)? Not
   * where the value's type says the type arguments: a List<String> is an
   * ArrayList<String> or no ArrayList.
   */
  private isUncheckedCast(from: JType, to: JType): boolean {
    if (isSubtype(from, to, this.b) && !isRawType(from)) return false;
    if (to.tag === 'array' && from.tag === 'array') return this.isUncheckedCast(from.component, to.component);
    if (to.tag !== 'class' || from.tag !== 'class') return true;
    const view = asSuper(this.thisType(to.symbol), from.symbol);
    if (!view || view.args.length !== from.args.length) return true;
    return !to.symbol.typeParams.every((p, i) => {
      const k = view.args.findIndex(a => a.tag === 'typevar' && a.id === p.id);
      return k >= 0 && contains(to.args[i], from.args[k], this.b);
    });
  }

  private instanceOf(e: A.InstanceOf): B.BExpr {
    const value = this.expr(e.expr);
    if (e.pattern?.kind === 'RecordPattern') {
      const primitive = isPrimitive(value.type);
      if (primitive) this.error(`unexpected type\n  required: reference\n  found:    ${typeText(value.type)}`, this.preferred(e.expr.range));
      const { node: pattern, locals } = this.matching(() => this.pattern(e.pattern!, primitive ? ERROR : value.type, e.range));
      const test: B.BExpr = pattern.kind === 'record' ? { kind: 'InstanceOf', expr: value, target: pattern.type, pattern, type: BOOLEAN, range: e.range } : this.errorExpr(e.range);
      this.matched.set(test, { t: locals, f: [] });
      return test;
    }
    const typeNode = e.pattern ? e.pattern.type : e.type!;
    const target = this.resolveType(typeNode);
    if (!isLoose(value.type) && !isLoose(target)) {
      if (!isReference(value.type)) {
        this.error(`unexpected type\n  required: reference\n  found:    ${typeText(value.type)}`, e.expr.kind === 'Parens' ? e.expr.range : this.preferred(e.expr.range));
      } else if (!castable(value.type, target, this.b)) {
        this.error(`incompatible types: ${typeText(value.type)} cannot be converted to ${typeText(target)}`, this.preferred(e.expr.range));
      } else if (!isReifiable(target) && this.isUncheckedCast(value.type, target)) {
        // The object doesn't know its type arguments: `o instanceof List<String>` can't be tested (JLS §15.20.2, #111).
        this.error(`${typeText(value.type)} cannot be safely cast to ${typeText(target)}`, this.preferred(e.expr.range));
      }
    }
    const p = e.pattern;
    const { node: binding, locals } = this.matching(() => (p ? this.declareLocal(p.name, target, 'pattern', p.modifiers.includes('final'), p.range) : undefined));
    const test: B.BExpr = { kind: 'InstanceOf', expr: value, target, binding, type: BOOLEAN, range: e.range };
    if (locals.length) this.matched.set(test, { t: locals, f: [] });
    return test;
  }

  /** A pattern as bound, and the variables it declares, which aren't in scope yet. */
  private matching<T>(bind: () => T): { node: T; locals: LocalSymbol[] } {
    return this.inScope(() => {
      const node = bind();
      return { node, locals: [...this.scope.vars.values()] };
    });
  }

  // ── Conversions ──

  private unbox(e: B.BExpr): B.BExpr {
    if (isPrimitive(e.type) || isLoose(e.type)) return e;
    const p = unboxedType(e.type);
    return p ? this.convertTo(this.used(e, p), p, 'unbox') : e;
  }

  /**
   * An expression where a value of a type is needed. A method or field whose
   * type is a type variable gives an Object once generics are erased, so
   * javac casts it to what the variable stands for where that is needed
   * (`Integer i = li.get(0)`, not `Object o = li.get(0)`): what shows that a
   * raw type put something else there (#156).
   */
  private used(e: B.BExpr, as: JType): B.BExpr {
    const declared = e.kind === 'Call' ? e.method.returnType : e.kind === 'Field' ? e.field.type : undefined;
    return declared ? this.castFrom(declared, e, as) : e;
  }

  /** `e`, which is of the type `declared` once erased, cast to the type it is used as if that isn't one of its supertypes. */
  private castFrom(declared: JType, e: B.BExpr, as: JType): B.BExpr {
    if (isLoose(declared) || isLoose(e.type) || isLoose(as) || !isReference(e.type) || e.type.tag === 'null') return e;
    const needed = as.tag === 'primitive' ? e.type : as, target = erasure(needed);
    if (isLoose(target) || isSubtype(erasure(declared), target, this.b)) return e;
    return { kind: 'Convert', conversion: 'checkcast', expr: e, type: as.tag === 'primitive' || sameType(erasure(e.type), target) ? e.type : needed, range: e.range };
  }

  /** Unbox, then widen to a promoted type. */
  private promote(e: B.BExpr, t: PrimitiveT): B.BExpr {
    const u = this.unbox(e);
    return sameType(u.type, t) ? u : this.fold({ kind: 'Convert', conversion: 'widen', expr: u, type: t, range: e.range });
  }

  private convertTo(e: B.BExpr, to: JType, conversion: ConversionKind): B.BExpr {
    if (sameType(e.type, to)) return e;
    return this.fold({ kind: 'Convert', conversion, expr: e, type: to, range: e.range });
  }

  /** Why a value of one type isn't one of another, as javac says it. */
  private mismatch(from: JType, to: JType): string {
    const lossy = from.tag === 'primitive' && to.tag === 'primitive' && isNumeric(from) && isNumeric(to) && !widensTo(from, to);
    return lossy ? `possible lossy conversion from ${typeText(from)} to ${typeText(to)}` : `${typeText(from)} cannot be converted to ${typeText(to)}`;
  }
  /**
   * The branches of a reference conditional (not both numeric, nor both
   * boolean) that don't convert to `to`, with javac's reason; undefined for
   * any other expression, or when they all do.
   */
  private badBranch(e: B.BExpr, to: JType, argument = false): { problem: string; range: A.Range }[] | undefined {
    const branches = this.branches.get(e);
    if (!branches || isLoose(to)) return undefined;
    const numeric = (t: JType) => { const p = primitiveOf(t); return p !== undefined && isNumeric(p); };
    const bool = (t: JType) => primitiveOf(t)?.name === 'boolean';
    const [a, b] = branches;
    if ([a, b].every(x => numeric(x.type) || bool(x.type))) return undefined;
    const bad = branches.filter(x => !isLoose(x.type) && !assignable(x.type, to, this.b, constantOf(x)));
    if (bad.length === 0) return undefined;
    return bad.map(x => ({ problem: this.mismatch(argument ? actualType(x) : x.type, to), range: this.preferred(x.range) }));
  }

  private invocationConvert(e: B.BExpr, to: JType, generic: boolean): B.BExpr {
    const before = this.diagnostics.length;
    const converted = this.assignConvert(e, to, e.range, 'invocation');
    // Type arguments that can't be inferred are the outer call's error, as it is what they are inferred for: callNode places it.
    if (this.inferences.has(e)) (generic ? this.outerErrors : this.argumentErrors).push(...this.diagnostics.slice(before));
    return converted;
  }

  /**
   * Convert an expression to a type in an assignment-like context (JLS §5.2):
   * widening, boxing (then widening), unboxing (then widening), and a
   * constant narrowed to byte, short or char. Reports javac's error otherwise:
   * `within` says what the value is of ("bad return type in lambda
   * expression"), and `message` is the whole error instead.
   */
  private assignConvert(e: B.BExpr, to: JType, range: A.Range, context: string, within?: string, message?: string): B.BExpr {
    const incompatible = (problem: string) => `incompatible types: ${within ? `${within}\n    ` : ''}${problem}`;
    const from = e.type;
    if (isLoose(to) || from.tag === 'error') return e;
    if (isLoose(from)) return to.tag === 'void' ? e : { kind: 'Convert', conversion: 'checkcast', expr: e, type: to, range: e.range };
    if (sameType(from, to) || from.tag === 'void') {
      if (from.tag === 'void' && to.tag !== 'void') this.error(incompatible(`void cannot be converted to ${typeText(to)}`), this.preferred(range));
      return from.tag === 'void' ? e : this.used(e, to);
    }
    const constant = constantOf(e);
    if (!assignable(from, to, this.b, context === 'assignment' || context === 'return' ? constant : undefined)) {
      const branch = message || within ? undefined : this.badBranch(e, to);
      if (branch) {
        // A reference conditional in an assignment context is a poly expression: each branch must fit the target (JLS §15.25.3).
        for (const b of branch) this.error(`incompatible types: bad type in conditional expression\n    ${b.problem}`, b.range);
        return { kind: 'Convert', conversion: 'checkcast', expr: e, type: to, range: e.range };
      }
      // A generic call's type arguments come from its target too: javac says which bounds they can't meet.
      const inference = this.inferences.get(e);
      const diamond = this.diamonds.get(e);
      if (diamond && !message && e.type.tag === 'class' && (to.tag === 'primitive' || !isSubtype(erasure(e.type), erasure(to), this.b))) {
        const cls = e.type.symbol;
        this.error(incompatible(`cannot infer type arguments for ${classText(cls)}<>\n    reason: ${noInstance(cls.typeParams, this.thisType(cls), to)}`), typeRange(diamond.type, this.source));
      } else this.error(message ?? incompatible((inference && this.inferenceProblem(inference, to)) ?? this.mismatch(from, to)), this.preferred(range));
      return { kind: 'Convert', conversion: 'checkcast', expr: e, type: to, range: e.range };
    }
    if (isRawType(from) && isParameterized(to)) this.unchecked = true;
    if (to.tag !== 'primitive') e = this.used(e, to);
    if (from.tag === 'primitive' && to.tag === 'primitive') {
      return this.fold({ kind: 'Convert', conversion: widensTo(from, to) ? 'widen' : 'narrow', expr: e, type: to, range: e.range });
    }
    if (from.tag === 'primitive') {
      // Boxing: to the primitive's box (a constant narrowed first: Character c = 65), then widening to the target.
      const targetPrim = unboxedType(to);
      const boxPrim = targetPrim && !sameType(targetPrim, from) && constant !== undefined ? targetPrim : from;
      const prim = sameType(boxPrim, from) ? e : this.fold({ kind: 'Convert', conversion: 'narrow', expr: e, type: boxPrim, range: e.range });
      const boxed: B.BExpr = { kind: 'Convert', conversion: 'box', expr: prim, type: classType(this.b.box(boxPrim.name)), range: e.range };
      return sameType(boxed.type, to) ? boxed : { kind: 'Convert', conversion: 'widen', expr: boxed, type: to, range: e.range };
    }
    if (to.tag === 'primitive') {
      const u = this.unbox(e);
      return sameType(u.type, to) ? u : this.fold({ kind: 'Convert', conversion: 'widen', expr: u, type: to, range: e.range });
    }
    return { kind: 'Convert', conversion: 'widen', expr: e, type: to, range: e.range };
  }

  // ── Constant folding (JLS §15.29) ──

  /** Replace a constant expression by its value: literals, constant variables, and operators on them. */
  private fold(e: B.BExpr): B.BExpr {
    const v = foldValue(e);
    if (v === undefined) return e;
    return { kind: 'Const', value: v, type: e.type, range: e.range };
  }
}

// ── Helpers ──

/** `ArrayList<String> l = List.of("a")`: whatever E is, a List isn't an ArrayList. */
const noInstance = (vars: TypeVarT[], result: JType, to: JType) =>
  `no instance(s) of type variable(s) ${vars.map(typeText).join(',')} exist so that ${typeText(result)} conforms to ${typeText(to)}`;

/** Is a parameter's type just one of the method's type variables? */
const isOwnVariable = (a: Applicable, i: number) => {
  const t = a.method.params[i]?.type;
  return t?.tag === 'typevar' && a.vars.some(v => v.id === t.id);
};

/** What is known of each type variable (by id) while type arguments are inferred: exactly these types, supertypes of these, subtypes of these. */
type Bounds = Map<number, { eq: JType[]; lower: JType[]; upper: JType[] }>;

interface Inference {
  vars: TypeVarT[];
  bounds: Bounds;
  /** The method's result, with its type variables. */
  result: JType;
}

interface Applicable {
  method: MethodSymbol;
  /** Parameter types after substitution. */
  params: JType[];
  returnType: JType;
  /** For a diamond: the class's inferred type arguments. */
  classArgs?: JType[];
  /** What finishing the call needs to infer again with the deferred arguments (#16). */
  viewed: JType[];
  viewedReturn: JType;
  vars: TypeVarT[];
  inferred: Map<number, JType>;
  open: Set<number>;
  raw: boolean;
  expected?: JType;
  diamond?: boolean;
  /** The target type contradicts the arguments (List<Integer> l = List.of("a")). */
  conflict: boolean;
  /** The call gives its type arguments. */
  explicit: boolean;
  /** The arguments, where some wait for their parameter's type (applicableByTarget). */
  args?: B.BExpr[];
  bounds: Bounds;
}

/** `whyNot` found nothing wrong: the method is kept from the call by something else, such as its access. */
const FITS = 'argument mismatch';

/** Why no method of a name takes a call's arguments (`misfit`): one argument's own error, what the only one left requires, or that there is none. */
type Misfit =
  | { kind: 'argument'; method: MethodSymbol; problem: string; at?: A.Range }
  | { kind: 'apply'; head: string; details: string[]; simplified: boolean }
  | { kind: 'none'; head: string; details: string[]; simplified: boolean };

interface Chosen {
  method: MethodSymbol;
  args: B.BExpr[];
  returnType: JType;
  classArgs?: JType[];
  /** Its result type has type arguments only a target type could give (Collectors.toList(), a raw diamond). */
  poly?: boolean;
  /** A generic method or diamond whose result type depends on what is inferred. */
  generic?: boolean;
  inference?: Inference;
  /** What a method throws, where its `throws` clause names a type variable. */
  throws?: JType[];
  /** Its result, a type variable whose type only a lambda says (#152). */
  waits?: TypeVarT;
  /** Or which of its result's type arguments are. */
  waitingArgs?: boolean[];
}

/**
 * An argument whose type depends on the method it's passed to (#16): a lambda
 * or method reference (bound once its target type is known), or a generic
 * call or diamond whose type arguments only the target can give (`first` is
 * how it bound without one). Never reaches the evaluator.
 */
interface Deferred {
  kind: 'Deferred';
  ast: A.Expr;
  first?: B.BExpr;
  /** For a call that failed alone (a lambda in it needing the target's types): the erased class it returns, if the method was found (#70). */
  erased?: JType;
  /** For a call whose result only a lambda in it says: the type variable it is. */
  result?: TypeVarT;
  /** For a switch expression: the types of its values, where they differ. */
  results?: JType[];
  type: JType;
  range: A.Range;
}

function isDeferred(e: B.BExpr): boolean {
  return (e as unknown as Deferred).kind === 'Deferred';
}

interface CallOptions {
  /** Type arguments given explicitly: `Comparator.<String>naturalOrder()`. */
  typeArgs?: JType[];
  /** `new C<>(…)` without a target type: infer C's type arguments from the constructor's arguments. */
  diamond?: boolean;
  /** Called through `super`, which reaches a library superclass's protected methods. */
  viaSuper?: boolean;
  /** The argument of a method that isn't generic. */
  nested?: boolean;
}

/** `super(…)` or `this(…)` as a statement anywhere but a constructor's first (java-parser's Unsupported node): which one. */
function misplacedConstructorCall(e: A.Expr): 'super' | 'this' | undefined {
  if (e.kind !== 'Unsupported') return undefined;
  if (e.construct === "super(…) outside a constructor's first statement") return 'super';
  if (e.construct === "this(…) outside a constructor's first statement") return 'this';
  if (e.construct === "a call of something that isn't a method" && /^this\s*\(/.test(e.source)) return 'this';
  return undefined;
}

/** A class declaration's `class` (`interface`, `enum`, `record`) keyword, after its annotations and modifiers: where javac points at the class. */
function classKeywordRange(decl: A.TypeDecl | A.Member, source: string): A.Range {
  if (!('modifiers' in decl)) return decl.range;
  const from = Math.max(decl.range.start, ...decl.modifiers.filter(m => typeof m === 'object' && 'range' in m).map(m => (m as A.Annotation).range.end));
  const match = /\b(class|interface|enum|record)\b/.exec(source.slice(from, decl.range.end));
  if (!match) return decl.range;
  const at = from + match.index;
  const before = source.slice(decl.range.start, at);
  const newline = before.lastIndexOf('\n');
  const line = decl.range.line + (before.match(/\n/g)?.length ?? 0);
  const column = newline < 0 ? decl.range.column + before.length : before.length - newline;
  return { start: at, end: at + match[1].length, line, column, endLine: line, endColumn: column + match[1].length - 1 };
}

/** A type an object knows it has (JLS §4.7): no type arguments but `?`, and no type variable. */
function isReifiable(t: JType): boolean {
  if (t.tag === 'array') return isReifiable(t.component);
  return t.tag !== 'typevar' && !isParameterized(t);
}

/** A generic class's type without type arguments (`List`). */
function isRawType(t: JType): boolean {
  return t.tag === 'class' && t.args.length === 0 && t.symbol.typeParams.length > 0;
}

/** A class type with a type argument that isn't `?` (`List<String>`). */
function isParameterized(t: JType): boolean {
  return t.tag === 'class' && t.args.some(a => a.tag !== 'wildcard' || a.kind !== 'unbounded');
}

/** Does `m` have the parameters of `x`, as its class sees them, or their erasures (JLS §8.4.2), so that it overrides it? */
function isSubsignature(m: MethodSymbol, x: MethodSymbol, seen: (m: MethodSymbol, t: JType) => JType, own: (t: JType) => JType = t => t): boolean {
  // (A generic method overrides only one with as many type parameters.)
  if (m.typeParams.length && m.typeParams.length !== x.typeParams.length) return false;
  const vars = new Map(x.typeParams.slice(0, m.typeParams.length).map((v, i) => [v.id, m.typeParams[i] as JType]));
  const wanted = x.params.map(p => substitute(seen(x, p.type), vars));
  const same = (f: (t: JType) => JType) => wanted.every((t, i) => isLoose(t) || isLoose(m.params[i].type) || sameType(f(t), own(m.params[i].type)));
  return same(t => t) || same(erasure);
}

/** javac's words for a second method (or constructor) of one signature. */
function alreadyDefined(m: MethodSymbol, others: MethodSymbol[]): string {
  const { owner } = m, first = others.find(o => o !== m && sameParams(o, m));
  if (first && first.varargs !== m.varargs) return `cannot declare both ${signatureText(m)} and ${signatureText(first)} in ${classText(owner)}`;
  const params = m.params.map(p => typeText(p.type)).join(',');
  return `${m.isConstructor ? `constructor ${classText(owner)}` : `method ${m.name}`}(${params}) is already defined in ${kindWord(owner)} ${classText(owner)}`;
}

/** Where the lambdas and method references are in a call's arguments, and in those of the calls among them. */
function functionsIn(e: A.Expr): A.Range[] {
  if (e.kind === 'Lambda' || e.kind === 'MethodRef') return [e.range];
  if (e.kind === 'Parens') return functionsIn(e.expr);
  if (e.kind === 'MethodCall') return [...e.args, ...(e.target && e.target.kind !== 'Super' ? [e.target as A.Expr] : [])].flatMap(functionsIn);
  return e.kind === 'NewObject' ? e.args.flatMap(functionsIn) : [];
}

/** Members as javac goes through them: the last declared first. */
function lastFirst(methods: MethodSymbol[]): MethodSymbol[] {
  const at = (m: MethodSymbol) => m.decl?.range.start ?? 0;
  return [...methods].sort((a, b) => at(b) - at(a));
}

/** What javac marks as abstract: an interface's default methods too. */
const isAbstractMethod = (m: MethodSymbol) => m.isAbstract || m.modifiers.has('default');

/** Whether two methods (or constructors) have the same parameter types: one would be "already defined". */
function sameParams(a: MethodSymbol, b: MethodSymbol): boolean {
  return a.arity === b.arity && a.params.every((p, i) => sameType(p.type, b.params[i].type));
}

/** The expressions whose type is captured where their value is taken (#149), as javac's Attr does. */
const CAPTURED = new Set<B.BExpr['kind']>(['Local', 'Field', 'StaticField', 'ArrayElement', 'Call', 'Assign', 'Convert']);

const PRIMITIVE_NAMES = new Set(['int', 'long', 'short', 'byte', 'char', 'float', 'double', 'boolean']);

/** The type of an argument that waits for its parameter's (a lambda), apart from one whose type isn't known. */
const WAITING: JType = { tag: 'dynamic' };

/**
 * Is this name a class of the JDK's that the file's imports reach
 * (java.lang's needs none), or that its package names (#109)? For one the
 * library doesn't have, that tells JavaTutor's gap (`LocalDate`: "isn't
 * supported") from the program's mistake (`Strin`, `dog`, or a missing
 * import: "cannot find symbol"). A package whose classes aren't listed may
 * have any.
 */
function isLibraryGap(names: string[], imports?: Imports): boolean {
  const has = (pkg: string, cls: string) => (JDK_CLASSES[pkg] === undefined ? isJdkPackage(pkg) : ` ${JDK_CLASSES[pkg]} `.includes(` ${cls} `));
  for (let k = names.length - 1; k > 0; k--) {
    const pkg = names.slice(0, k).join('.');
    if (isJdkPackage(pkg)) return has(pkg, names.slice(k).join('.'));
  }
  const name = names.join('.');
  const imported = imports?.gaps.get(names[0]);
  return has('java.lang', name) || (imported !== undefined && has(imported, name)) || (imports?.onDemand.some(pkg => has(pkg, name)) ?? false);
}

/** Where a class is declared, in "already defined in …". */
function placeOf(cls: ClassSymbol): string {
  return cls.declaredIn ?? (cls.outer ? `${kindWord(cls.outer)} ${classText(cls.outer)}` : 'package unnamed package');
}

/**
 * Give classes that share a simple name each a name of its own for when the
 * program runs (#140): `MyList.Node` and `MyTree.Node`, with as many of the
 * classes around them as it takes; a top-level one keeps its simple name,
 * and local ones have only their binary names (`Main$1Node`) apart. A nested
 * class named as one of the library's that the program names too is told
 * apart from that (`MyMap.Entry` beside `Map.Entry`).
 */
function nameClasses(classes: ClassSymbol[], libraryClasses: Iterable<ClassSymbol>): void {
  const byName = new Map<string, ClassSymbol[]>();
  for (const c of classes) byName.set(c.name, [...(byName.get(c.name) ?? []), c]);
  const taken = new Set([...libraryClasses].map(c => c.name));
  for (const [name, same] of byName) {
    if (same.length === 1 && !taken.has(name)) continue;
    // `Node`, `MyTree.Node`, `Main.MyTree.Node`.
    const names = same.map(c => {
      const out = [c.name];
      for (let o = c.isLocal ? undefined : c.outer; o; o = o.isLocal || o.isAnonymous ? undefined : o.outer) out.push(`${o.isLocal || o.isAnonymous ? o.binaryName : o.name}.${out[out.length - 1]}`);
      return out;
    });
    same.forEach((c, i) => {
      const own = names[i].slice(1).find(n => !names.some((others, k) => k !== i && others.includes(n)));
      c.runtimeName = own ?? (c.outer ? c.binaryName : c.name);
    });
  }
}

/** How javac names a class as a symbol's location: an enum or a record is a class there. */
const kindOf = (cls: ClassSymbol) => (cls.isInterface ? 'interface' : 'class');

/** A type parameter's declared bounds, `Object` when it has none; an interface alone or first comes after Object only in an intersection. */
function boundsOf(v: TypeVarT): JType[] {
  return v.bound.tag === 'class' && v.bound.symbol.intersection ? v.bound.symbol.intersection : [v.bound];
}

/** A class's type in its own code: `Box<T>`, and an inner class's seen through its enclosing class's, `Ring<T>.Cursor`. */
function ownType(cls: ClassSymbol): ClassT {
  const type = classType(cls, cls.typeParams);
  const outer = cls.isInner ? ownType(cls.outer!) : undefined;
  return outer && (outer.args.length || outer.outer) ? { ...type, outer } : type;
}

/** The class a name was looked up in, as javac writes it: `class Box<T>`; an anonymous class has no name to write. */
function classLocation(cls: ClassSymbol): string | undefined {
  return cls.isAnonymous ? undefined : `${kindOf(cls)} ${typeText(ownType(cls))}`;
}

/** `this`, or an enclosing instance: what `super`, qualified or not, stands for. */
const isSelf = (e: B.BExpr) => e.kind === 'This' || e.kind === 'OuterThis';

const isJdkPackage = (name: string) => ` ${JDK_PACKAGES} `.includes(` ${name} `);

function emptyRange(): A.Range {
  return { start: 0, end: 0, line: 0, column: 0, endLine: 0, endColumn: 0 };
}

function paramAt(a: Applicable, i: number, phase: string): JType | undefined {
  const n = a.params.length;
  if (phase === 'varargs' && i >= n - 1 && a.method.varargs) {
    const last = a.params[n - 1];
    return last.tag === 'array' ? last.component : last;
  }
  return a.params[i];
}

/** Of applicable methods with the same parameter types, keep the first (the subclass's override comes first). */
function dedupeBySignature(list: Applicable[]): Applicable[] {
  const out: Applicable[] = [];
  for (const a of list) {
    if (!out.some(o => o.params.length === a.params.length && o.params.every((p, i) => sameType(erasure(p), erasure(a.params[i]))))) out.push(a);
  }
  return out;
}

/** A field of a class or of its supertypes. */
function findField(cls: ClassSymbol, name: string): FieldSymbol | undefined {
  const seen = new Set<ClassSymbol>();
  const search = (c: ClassSymbol): FieldSymbol | undefined => {
    if (seen.has(c)) return undefined;
    seen.add(c);
    const own = c.fields.get(name);
    if (own) return own;
    for (const s of [c.superclass, ...c.interfaces]) {
      const found = s && search(s.symbol);
      if (found) return found;
    }
    return undefined;
  };
  return search(cls);
}

/** The JDK class's public methods as jdkMembers.ts has them: names and erased parameter types. */
function jdkOverloads(cls: ClassSymbol): { name: string; params: string[] }[] {
  let binary = cls.name;
  for (let c = cls.outer; c; c = c.outer) binary = `${c.name}$${binary}`;
  return (JDK_OVERLOADS[`${cls.packageName}.${binary}`] ?? '').split(' ').filter(Boolean).map(sig => {
    const open = sig.indexOf('(');
    const params = sig.slice(open + 1, -1);
    return { name: sig.slice(0, open), params: params ? params.split(',') : [] };
  });
}

/** Does the JDK class have a public method of this name (jdkMembers.ts)? A class missing from the table might. */
function jdkHasMethod(cls: ClassSymbol, name: string): boolean {
  let binary = cls.name;
  for (let c = cls.outer; c; c = c.outer) binary = `${c.name}$${binary}`;
  const methods = JDK_METHODS[`${cls.packageName}.${binary}`];
  return methods === undefined || ` ${methods} `.includes(` ${name} `);
}

/** The methods of a class with a name, its own first, then its supertypes' (and Object's, for an interface). */
function methodsNamed(cls: ClassSymbol, name: string, extra?: ClassSymbol): MethodSymbol[] {
  const out: MethodSymbol[] = [];
  const seen = new Set<ClassSymbol>();
  const visit = (c: ClassSymbol) => {
    if (seen.has(c)) return;
    seen.add(c);
    out.push(...(c.methods.get(name) ?? []));
    if (c.superclass) visit(c.superclass.symbol);
    for (const i of c.interfaces) visit(i.symbol);
  };
  visit(cls);
  if (extra) visit(extra);
  if (cls.isInterface) {
    // An interface has Object's public methods (JLS §9.2), so no clone().
    const object = cachedLibrary?.byName('Object');
    if (object) out.push(...(object.methods.get(name) ?? []).filter(m => !m.modifiers.has('protected')));
  }
  return out;
}

/** The type a method takes an argument for: what a wildcard stands for, by its bound (javac too says `Number cannot be converted to CAP#1`). */
function actualType(arg: B.BExpr): JType {
  let t = arg.type;
  while (t.tag === 'typevar' && t.captured) t = t.bound;
  return t;
}

/** The type arguments a receiver type gives a member's class (empty for raw types). */
function receiverMap(receiver: JType, owner: ClassSymbol): Map<number, JType> {
  const sup = asSuper(receiver, owner);
  return sup ? typeArgMap(sup) : new Map();
}

function receiverIsRaw(receiver: JType, owner: ClassSymbol): boolean {
  const sup = asSuper(receiver, owner);
  return !!sup && sup.args.length === 0 && owner.typeParams.length > 0;
}

/** equals(Object), hashCode() or toString(): methods every object has, so an interface's abstract declaration of them doesn't count (JLS §9.8). */
function isObjectMethod(m: MethodSymbol): boolean {
  if (m.name === 'equals') return m.arity === 1 && m.params[0].type.tag === 'class' && m.params[0].type.symbol.name === 'Object';
  return (m.name === 'hashCode' || m.name === 'toString') && m.arity === 0;
}

/** Does a type mention any of these type variables? */
function mentionsAny(t: JType, ids: Set<number>): boolean {
  switch (t.tag) {
    case 'typevar': return ids.has(t.id);
    case 'class': return t.args.some(a => mentionsAny(a, ids));
    case 'array': return mentionsAny(t.component, ids);
    case 'wildcard': return t.bound !== undefined && mentionsAny(t.bound, ids);
    default: return false;
  }
}

/** Can this expression be a statement (JLS §14.8): an assignment, ++/--, a call or an object creation? */
function isStatementExpression(e: A.Expr): boolean {
  return e.kind === 'Assign' || e.kind === 'IncDec' || e.kind === 'MethodCall' || e.kind === 'NewObject';
}

function isLValue(e: B.BExpr): e is B.BLValue {
  return e.kind === 'Local' || e.kind === 'StaticField' || e.kind === 'Field' || e.kind === 'ArrayElement';
}

/** The library classes a program's class may extend besides Object and the exceptions (#118): the collections, whose contents its objects then have too, and Number. */
const EXTENSIBLE = new Set([...LIST_LIKE, ...SET_LIKE, ...MAP_LIKE, 'Random', 'Number', 'Thread']);

/** May a program's class extend this one? Its own classes, and the library's that the stdlib can work on when extended. */
function isExtensible(sym: ClassSymbol): boolean {
  return !sym.isLibrary || sym.name === 'Object' || isThrowableClass(sym) || EXTENSIBLE.has(sym.name);
}

/** The names of the variables a pattern declares. */
function patternNames(p: A.Pattern | A.MatchAllPattern): string[] {
  return p.kind === 'RecordPattern' ? p.components.flatMap(patternNames) : p.kind === 'TypePattern' ? [p.name] : [];
}

/** Has a case a guard that may be false? */
function isGuarded(c: B.BSwitchCase): boolean {
  return c.guard !== undefined && constantOf(c.guard) !== true;
}

/** Whether a loop's body has a break that leaves the loop: an unlabeled one outside the loops and switches inside it, or any labeled one. */
function breaksOut(s: A.Stmt, nested = false): boolean {
  switch (s.kind) {
    case 'Break': return s.label !== undefined || !nested;
    case 'Block': return s.statements.some(x => breaksOut(x, nested));
    case 'If': return breaksOut(s.then, nested) || (s.else !== undefined && breaksOut(s.else, nested));
    case 'While': case 'DoWhile': case 'For': case 'ForEach': return breaksOut(s.body, true);
    case 'Labeled': return breaksOut(s.body, nested);
    case 'SwitchStmt': {
      // An unlabeled break in a switch leaves the switch.
      const body = s.body.kind === 'groups' ? s.body.groups.flatMap(g => g.statements) : s.body.rules.flatMap(r => (r.body.kind === 'Block' ? [r.body] : []));
      return body.some(x => breaksOut(x, true));
    }
    case 'Try': return breaksOut(s.block, nested) || s.catches.some(c => breaksOut(c.body, nested)) || (s.finally !== undefined && breaksOut(s.finally, nested));
    case 'Synchronized': return breaksOut(s.body, nested);
    default: return false;
  }
}

/** Whether a statement can finish normally (JLS §14.22, roughly): not if it always returns, throws, breaks or continues. */
function canCompleteNormally(s: A.Stmt): boolean {
  switch (s.kind) {
    case 'Return': case 'Throw': case 'Break': case 'Continue': case 'Yield': return false;
    case 'Block': return s.statements.length === 0 || canCompleteNormally(s.statements[s.statements.length - 1]);
    case 'If': return !s.else || canCompleteNormally(s.then) || canCompleteNormally(s.else);
    default: return true;
  }
}

/** The value a static member is reached through, kept for what evaluating it does: a variable does nothing (#150). */
function through(value: B.BExpr | undefined): { through?: B.BExpr } {
  return value && value.kind !== 'Local' && value.kind !== 'This' && value.kind !== 'OuterThis' ? { through: value } : {};
}

/** The constant value of a bound expression, if it is one: a folded constant, or a constant variable named by its simple name. */
function constantOf(e: B.BExpr | undefined): ConstValue | undefined {
  if (!e) return undefined;
  if (e.kind === 'Const') return e.value === null ? undefined : e.value;
  if (e.kind === 'Local') return e.local.isFinal ? e.local.constant : undefined;
  if (e.kind === 'StaticField') return e.field.isFinal && !e.through ? e.field.constant : undefined;
  if (e.kind === 'Field') return instanceConstant(e);
  return undefined;
}

/**
 * A final instance field with a constant initializer, named by its simple
 * name: a constant variable, so the name is a constant expression (JLS
 * §4.12.4, §15.29), even in a constructor that runs before the field is set
 * (#76). `this.fixed` isn't one, though javac inlines it too.
 */
function instanceConstant(e: B.BField): ConstValue | undefined {
  return e.byName && e.field.isFinal && !e.field.isStatic ? e.field.constant : undefined;
}

/** The value of a constant expression whose parts are constants, computed as Java does. */
function foldValue(e: B.BExpr): ConstValue | undefined {
  const prim = (x: B.BExpr): JavaPrimitive | undefined => {
    const v = constantOf(x);
    if (v === undefined || typeof v === 'string' || x.type.tag !== 'primitive') return undefined;
    return { kind: 'primitive', javaType: x.type.name as JavaPrimitiveType, value: v };
  };
  const value = (p: JavaPrimitive): ConstValue => p.value;
  try {
    switch (e.kind) {
      case 'Local': return e.local.isFinal ? e.local.constant : undefined;
      case 'StaticField': return e.field.isFinal && e.field.isStatic && !e.through ? e.field.constant : undefined;
      case 'Field': return instanceConstant(e);
      case 'Unary': {
        const p = prim(e.operand);
        return p ? value(unaryOperation(e.op, p)) : undefined;
      }
      case 'Binary': {
        const l = prim(e.left), r = prim(e.right);
        if (!l || !r) return undefined;
        // Division by zero isn't a constant (it throws when the program runs).
        if ((e.op === '/' || e.op === '%') && e.type.tag === 'primitive' && isIntegral(e.type) && (r.value === 0 || r.value === 0n)) return undefined;
        return value(binaryOperation(e.op, l, r));
      }
      case 'Logical': {
        const l = constantOf(e.left), r = constantOf(e.right);
        if (typeof l !== 'boolean' || typeof r !== 'boolean') return undefined;
        return e.op === '&&' ? l && r : l || r;
      }
      case 'Concat': {
        const l = constantText(e.left), r = constantText(e.right);
        return l !== undefined && r !== undefined ? l + r : undefined;
      }
      case 'Convert': {
        if (e.conversion !== 'widen' && e.conversion !== 'narrow') return undefined;
        const p = prim(e.expr);
        if (!p || e.type.tag !== 'primitive') return undefined;
        return value(castPrimitive(p, e.type.name as JavaPrimitiveType));
      }
      case 'Conditional': {
        const c = constantOf(e.cond);
        if (typeof c !== 'boolean') return undefined;
        return constantOf(c ? e.then : e.else);
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** A constant as string conversion prints it (`'a'` as a, 1.0 as 1.0), for folding a constant concatenation. */
function constantText(e: B.BExpr): string | undefined {
  const v = constantOf(e);
  if (v === undefined) return undefined;
  if (typeof v === 'string' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  if (e.type.tag !== 'primitive') return undefined;
  if (e.type.name === 'char') return String.fromCharCode(v);
  if (e.type.name === 'double') return doubleToString(v);
  if (e.type.name === 'float') return floatToString(v);
  return String(v);
}

/** The yields inside a switch expression's cases (not in nested switch expressions). */
function collectYields(cases: B.BSwitchCase[]): B.BExpr[] {
  const out: B.BExpr[] = [];
  const visit = (s: B.BStmt): void => {
    switch (s.kind) {
      case 'Yield': out.push(s.value); break;
      case 'Block': s.statements.forEach(visit); break;
      case 'If': visit(s.then); if (s.else) visit(s.else); break;
      case 'While': case 'DoWhile': case 'For': case 'ForEach': case 'Labeled': visit(s.body); break;
      case 'Try': visit(s.block); s.catches.forEach(c => visit(c.body)); if (s.finally) visit(s.finally); break;
      case 'Synchronized': visit(s.body); break;
      case 'SwitchStmt': s.switch.cases.forEach(c => c.body.forEach(visit)); break;
    }
  };
  for (const c of cases) c.body.forEach(visit);
  return out;
}

function convertYields(cases: B.BSwitchCase[], convert: (v: B.BExpr) => B.BExpr): void {
  const visit = (s: B.BStmt): void => {
    switch (s.kind) {
      case 'Yield': s.value = convert(s.value); break;
      case 'Block': s.statements.forEach(visit); break;
      case 'If': visit(s.then); if (s.else) visit(s.else); break;
      case 'While': case 'DoWhile': case 'For': case 'ForEach': case 'Labeled': visit(s.body); break;
      case 'Try': visit(s.block); s.catches.forEach(c => visit(c.body)); if (s.finally) visit(s.finally); break;
      case 'Synchronized': visit(s.body); break;
      case 'SwitchStmt': s.switch.cases.forEach(c => c.body.forEach(visit)); break;
    }
  };
  for (const c of cases) c.body.forEach(visit);
}

