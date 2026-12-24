/**
 * What declarations declare (#13): classes (the program's and the library's),
 * their fields and methods, and local variables. The binder builds these
 * first, then binds the code against them.
 */

import type * as A from '../ast/ast';
import type { BExpr } from './bound';
import type { JType, ClassT, TypeVarT } from './types';

export type ClassKind = 'class' | 'interface' | 'enum' | 'record' | 'annotation';

/** A compile-time constant's value (JLS §15.29): numbers as the interpreter represents them, booleans, strings. */
export type ConstValue = number | bigint | boolean | string;

export class ClassSymbol {
  readonly name: string;
  readonly kind: ClassKind;
  /** `java.lang` for String; '' for the program's own classes. */
  readonly packageName: string;
  readonly isLibrary: boolean;
  /** The class it is nested in. */
  readonly outer?: ClassSymbol;
  modifiers = new Set<string>();
  typeParams: TypeVarT[] = [];
  superclass?: ClassT;
  interfaces: ClassT[] = [];
  readonly fields = new Map<string, FieldSymbol>();
  readonly methods = new Map<string, MethodSymbol[]>();
  readonly constructors: MethodSymbol[] = [];
  readonly memberTypes = new Map<string, ClassSymbol>();
  /** The program's declaration (none for a library class). */
  decl?: A.TypeDecl;
  /** Declared in a block (a local class). */
  isLocal = false;
  /** For a local class: the method it is declared in, as javac names it in "already defined in …". */
  declaredIn?: string;
  /**
   * What the running program knows the class by: its simple name, or where
   * another class of the program has that too, one that tells them apart
   * (`MyList.Node`, `MyTree.Node`, #140). Objects, arrays and exceptions
   * carry it, and cards and frames show it. The binder decides once it has
   * seen every class (`nameClasses`).
   */
  runtimeName: string;
  /** An anonymous class (#16), named `Main$1` as javac numbers them. */
  isAnonymous = false;
  /** The binary name of a local or anonymous class (`Main$1Helper`, `Main$1`), which isn't its outer's name plus its own. */
  flatName?: string;
  /** A local or anonymous class declared where there is no `this` (a static method): it has no enclosing instance. */
  staticContext = false;
  /** A local or anonymous class's copies of the enclosing locals it reads, as javac's `val$x` fields. */
  readonly captures = new Map<LocalSymbol, FieldSymbol>();
  /** Its objects have an enclosing one: an inner class, or a local or anonymous one outside a static context. */
  get hasEnclosingInstance(): boolean {
    return this.isLocal || this.isAnonymous ? !this.staticContext : this.isInner;
  }

  /** What javac calls the field holding the enclosing instance: `this$0`, and `this$1` in an inner class of an inner class. */
  get outerFieldName(): string {
    let level = 0;
    for (let c = this.outer; c?.hasEnclosingInstance; c = c.outer) level++;
    return `this$${level}`;
  }

  /** The field holding the enclosing instance (`this$0`) of an inner class, or of a local or anonymous class that uses it. */
  outerField?: FieldSymbol;
  /**
   * An intersection type's components (JLS §4.9, #103): the type of
   * `flag ? new Circle(1) : new Square(1)` for two records that implement
   * Shape is `Record & Shape`. It is a class of no program, with the first
   * component (if a class) as its superclass and the others as interfaces, so
   * its members and supertypes are found as any class's.
   */
  intersection?: ClassT[];
  /** A sealed class's permitted direct subclasses: its `permits` clause's, else those of its compilation unit (#111). */
  permitted: ClassSymbol[] = [];
  /** It extends or implements a class JavaTutor lacks, whose methods it doesn't know: `@Override` isn't checked (#111). */
  extendsGap = false;
  /** An anonymous class's body, at whose `{` javac points at the class. */
  bodyRange?: A.Range;
  /** The type an anonymous class is made of, in its `new`. */
  superRange?: A.Range;
  /** What its declaration extends and can't: an enum, Enum or Record (#153). */
  badSuper?: ClassSymbol;
  /** An anonymous class made with `<>`: each of its methods that isn't private must override one (#111). */
  fromDiamond = false;
  /** For naming the anonymous classes declared in this class. */
  anonymousCount = 0;
  /** How many local classes of each name: `Main$1A`, `Main$1B`, then another method's `Main$2A`. */
  readonly localCounts = new Map<string, number>();

  constructor(name: string, kind: ClassKind, packageName: string, isLibrary: boolean, outer?: ClassSymbol) {
    this.name = name;
    this.runtimeName = name;
    this.kind = kind;
    this.packageName = packageName;
    this.isLibrary = isLibrary;
    this.outer = outer;
  }

  get isInterface(): boolean { return this.kind === 'interface' || this.kind === 'annotation'; }
  get isFinal(): boolean { return this.modifiers.has('final') || (this.kind === 'enum' && !this.hasConstantBodies) || this.kind === 'record'; }
  /** An enum some of whose constants have class bodies: they extend it. */
  get hasConstantBodies(): boolean { return this.decl?.kind === 'EnumDecl' && this.decl.constants.some(c => c.body); }
  get isAbstract(): boolean { return this.modifiers.has('abstract') || this.isInterface; }
  /** A nested class that isn't static: its objects belong to an object of the enclosing class (an inner class). */
  get isInner(): boolean {
    return this.outer !== undefined && !this.modifiers.has('static') && this.kind === 'class' && !this.outer.isInterface && !this.isLocal && !this.isAnonymous;
  }

  /** The name Java prints: `Main$Point` for a nested class, `java.lang.String` for a library one. */
  get binaryName(): string {
    if (this.flatName) return this.flatName;
    if (this.outer) return `${this.outer.binaryName}$${this.name}`;
    return this.packageName ? `${this.packageName}.${this.name}` : this.name;
  }

  /** Its canonical name: `Main.Point`, `java.util.Map.Entry`; a local class has only its own. */
  get qualifiedName(): string {
    if (this.outer && !this.isLocal) return `${this.outer.qualifiedName}.${this.name}`;
    return this.packageName ? `${this.packageName}.${this.name}` : this.name;
  }

  addMethod(m: MethodSymbol): void {
    const list = this.methods.get(m.name);
    if (list) list.push(m); else this.methods.set(m.name, [m]);
  }
}

export class FieldSymbol {
  readonly name: string;
  readonly owner: ClassSymbol;
  type: JType;
  readonly isStatic: boolean;
  readonly isFinal: boolean;
  readonly decl?: A.VarDeclarator;
  /** The value of a constant variable (a final field with a constant initializer). */
  constant?: ConstValue;
  /** An enum constant's position (#16). */
  enumOrdinal?: number;
  /** A record component's field. */
  recordComponent?: boolean;
  /** Who can't see it (JLS §6.6, #110): a private field's other top-level classes, a library class's package-private field's every program. */
  hidden?: 'private' | 'package';

  constructor(name: string, owner: ClassSymbol, type: JType, isStatic: boolean, isFinal: boolean, decl?: A.VarDeclarator) {
    this.name = name;
    this.owner = owner;
    this.type = type;
    this.isStatic = isStatic;
    this.isFinal = isFinal;
    this.decl = decl;
  }
}

export interface ParamSymbol {
  name: string;
  type: JType;
}

export class MethodSymbol {
  readonly name: string;
  readonly owner: ClassSymbol;
  params: ParamSymbol[] = [];
  /** The last parameter is `T...` (its type is the array type). */
  varargs = false;
  returnType: JType;
  typeParams: TypeVarT[] = [];
  readonly isConstructor: boolean;
  modifiers = new Set<string>();
  readonly decl?: A.MethodDecl | A.ConstructorDecl;
  /** Locals of the body, filled in when it is bound (parameters first). */
  locals: LocalSymbol[] = [];
  /** The exceptions its `throws` clause declares (#23). */
  throws: JType[] = [];
  /**
   * A method javac generates (#16): an enum's `values()`/`valueOf(String)`, a
   * record's accessors, `equals`, `hashCode` and `toString`, and its
   * canonical constructor. The evaluator runs them itself, taking no steps.
   */
  synthetic?: 'values' | 'valueOf' | 'accessor' | 'recordEquals' | 'recordHashCode' | 'recordToString' | 'canonical';
  /** For an accessor or canonical constructor: the record's component fields. */
  components?: FieldSymbol[];

  constructor(name: string, owner: ClassSymbol, returnType: JType, isConstructor: boolean, decl?: A.MethodDecl | A.ConstructorDecl) {
    this.name = name;
    this.owner = owner;
    this.returnType = returnType;
    this.isConstructor = isConstructor;
    this.decl = decl;
  }

  get isStatic(): boolean { return this.modifiers.has('static'); }
  get isAbstract(): boolean { return this.modifiers.has('abstract') || (this.owner.isInterface && !this.modifiers.has('default') && !this.modifiers.has('static') && !this.modifiers.has('private') && !this.decl?.body); }
  get arity(): number { return this.params.length; }

  /** `name(int, String)`, as javac shows a method. */
  get signature(): string {
    return `${this.isConstructor ? this.owner.name : this.name}(${this.params.map((p, i) => paramTypeText(p.type, this.varargs && i === this.params.length - 1)).join(',')})`;
  }
}

function paramTypeText(t: JType, varargs: boolean): string {
  const text = (x: JType): string => {
    switch (x.tag) {
      case 'primitive': return x.name;
      case 'class': return x.symbol.name + (x.args.length ? `<${x.args.map(text).join(',')}>` : '');
      case 'array': return `${text(x.component)}[]`;
      case 'typevar': return x.name;
      case 'wildcard': return x.kind === 'unbounded' ? '?' : `? ${x.kind} ${text(x.bound!)}`;
      case 'dynamic': return 'Object';
      default: return x.tag;
    }
  };
  if (varargs && t.tag === 'array') return `${text(t.component)}...`;
  return text(t);
}

export type LocalKind = 'local' | 'param' | 'catch' | 'pattern' | 'foreach' | 'resource';

let nextLocalId = 1;

/** A local variable or parameter. */
export class LocalSymbol {
  readonly id = nextLocalId++;
  readonly name: string;
  type: JType;
  readonly kind: LocalKind;
  readonly isFinal: boolean;
  /** Where it is declared. */
  readonly range: A.Range;
  /** The value of a final local with a constant initializer. */
  constant?: ConstValue;
  /** Declared with an initializer (or a parameter, catch or for-each variable, which always has a value). */
  hasInit = false;
  /** A pattern's variable in scope after its statement (`if (!(o instanceof String s)) return;`), as a declared local is. */
  introduced = false;
  /** Assignments to it after its declaration: a captured local must be effectively final (#16). */
  assignments = 0;

  /** What a for-each loop takes its next element as, before the loop's variable has it: the array it is from, if it is one. */
  elementOf?: { array?: BExpr };

  constructor(name: string, type: JType, kind: LocalKind, isFinal: boolean, range: A.Range) {
    this.name = name;
    this.type = type;
    this.kind = kind;
    this.isFinal = isFinal;
    this.range = range;
  }
}

/** How javac names a class's kind in messages: `class Main`, `enum Color`, `interface Shape`. */
export function kindWord(sym: ClassSymbol): string {
  return sym.kind === 'annotation' ? '@interface' : sym.kind;
}
