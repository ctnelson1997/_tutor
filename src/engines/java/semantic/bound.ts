/**
 * The bound tree (#13): the program after name resolution and typing, which
 * the evaluator (#14) runs without guessing. Every name is resolved to what it
 * means (a local, a field with its class, a method with its overload), every
 * expression has its static type, and conversions are explicit nodes.
 */

import type * as A from '../ast/ast';
import type { JType, ArrayT, ClassT } from './types';
import type { ClassSymbol, FieldSymbol, MethodSymbol, LocalSymbol, ConstValue } from './symbols';

interface BNode {
  range: A.Range;
}

interface BTyped extends BNode {
  type: JType;
}

// ── Expressions ──

export type BExpr =
  | BConst | BLocal | BStaticField | BField | BArrayLength | BArrayElement | BThis | BOuterThis
  | BCall | BDynamicCall | BNew | BNewArray | BArrayLiteral
  | BUnary | BIncDec | BBinary | BLogical | BRefEquals | BConcat
  | BAssign | BCompoundAssign | BConditional | BConvert | BInstanceOf
  | BSwitchExpr | BLambda | BClassLiteral | BUnsupportedExpr;

/** An expression that names a variable: what assignment, `++` and compound assignment write. */
export type BLValue = BLocal | BStaticField | BField | BArrayElement;

/** A literal or a constant expression (JLS §15.29), folded: a String constant is interned. */
export interface BConst extends BTyped {
  kind: 'Const';
  /** null for the null literal. */
  value: ConstValue | null;
}

export interface BLocal extends BTyped {
  kind: 'Local';
  local: LocalSymbol;
}

/** A static field. Reading it initializes its class, unless it is a constant. */
export interface BStaticField extends BTyped {
  kind: 'StaticField';
  field: FieldSymbol;
  /** The value it is reached through, `make().count`: evaluated first, and dropped (#150). */
  through?: BExpr;
}

export interface BField extends BTyped {
  kind: 'Field';
  target: BExpr;
  field: FieldSymbol;
  /** Named by its simple name: a constant variable's name is then a constant expression (#76). */
  byName?: boolean;
}

export interface BArrayLength extends BTyped {
  kind: 'ArrayLength';
  array: BExpr;
}

export interface BArrayElement extends BTyped {
  kind: 'ArrayElement';
  array: BExpr;
  index: BExpr;
}

export interface BThis extends BTyped {
  kind: 'This';
  cls: ClassSymbol;
}

/**
 * The enclosing instance of class `cls` (#16): `Outer.this`, or what an inner,
 * local or anonymous class's code reaches the enclosing object's members
 * through. Reached from `this` through each object's `this$0`.
 */
export interface BOuterThis extends BTyped {
  kind: 'OuterThis';
  cls: ClassSymbol;
}

/**
 * A lambda expression or method reference (#16): a function object of a
 * functional interface `type`, whose single abstract method `sam` runs
 * `body`. `captures` are the enclosing locals the body reads (effectively
 * final, copied when the lambda is evaluated); `usesThis` that it reaches
 * the enclosing object. A method reference is a lambda whose body calls the
 * method (`methodRef`); its frame isn't shown, only the method's. A bound
 * receiver (`System.out::println`) is evaluated once, when the reference
 * is, into `receiver`.
 */
export interface BLambda extends BTyped {
  kind: 'Lambda';
  sam: MethodSymbol;
  params: LocalSymbol[];
  body: BExpr | BBlock;
  captures: LocalSymbol[];
  usesThis: boolean;
  /** Its method, with the name javac gives it, `lambda$main$0`, once its class is bound: an object, as copies of the node share it (#167). A method reference has none. */
  impl?: { name: string };
  /** The class whose code it is in (its frame's class in a stack trace). */
  owner: ClassSymbol;
  /** The function type's result type: what a call returns, boxed or unboxed to fit. */
  samReturn: JType;
  /** The source, for drawing the function object. */
  text: string;
  methodRef?: boolean;
  receiver?: { local: LocalSymbol; value: BExpr };
}

/** `String.class`, `int.class`: the Class object of a type. */
export interface BClassLiteral extends BTyped {
  kind: 'ClassLiteral';
  /** The class's name as Class.getName() gives it: `java.lang.String`, `Main$Point`, `int`, `[I`. */
  name: string;
  simpleName: string;
}

/**
 * A method call, its overload chosen. `static` calls have no target;
 * `virtual` ones dispatch on the receiver's class; `special` ones (private
 * methods, `super.m()`) don't. Arguments are converted to the parameter
 * types, and a variable-arity call's trailing arguments are packed into an
 * array.
 */
export interface BCall extends BTyped {
  kind: 'Call';
  method: MethodSymbol;
  dispatch: 'static' | 'virtual' | 'special';
  target?: BExpr;
  /** The value a static method is called through, `make().count()`: evaluated first, and dropped (#150). */
  through?: BExpr;
  args: BExpr[];
  /** What it throws, where the method's `throws` clause names a type variable. */
  throws?: JType[];
}

/** A call of a library method the stubs don't describe: the stdlib finds it by name when the program runs. */
export interface BDynamicCall extends BTyped {
  kind: 'DynamicCall';
  owner?: ClassSymbol;
  name: string;
  target?: BExpr;
  args: BExpr[];
}

/**
 * `new C(args)`, its constructor chosen. An inner class's object gets its
 * enclosing instance from `outer` (`this`, an enclosing `Outer.this`, or the
 * `o` of `o.new Inner()`). An anonymous class's constructor is its
 * superclass's (`ctor`), which receives the arguments.
 */
export interface BNew extends BTyped {
  kind: 'New';
  cls: ClassSymbol;
  ctor?: MethodSymbol;
  args: BExpr[];
  outer?: BExpr;
  anonymous?: boolean;
}

/** `new int[3][4][]`: `dims` are the sized dimensions. */
export interface BNewArray extends BTyped {
  kind: 'NewArray';
  type: ArrayT;
  dims: BExpr[];
}

/** `{1, 2, 3}` or `new int[] {1, 2, 3}`, each element converted to the component type. */
export interface BArrayLiteral extends BTyped {
  kind: 'ArrayLiteral';
  type: ArrayT;
  elements: BExpr[];
}

export interface BUnary extends BTyped {
  kind: 'Unary';
  op: '+' | '-' | '~' | '!';
  operand: BExpr;
}

/** `++x` or `x--`, computed in the variable's type (a boxed variable is unboxed and boxed again). */
export interface BIncDec extends BTyped {
  kind: 'IncDec';
  op: '++' | '--';
  prefix: boolean;
  target: BLValue;
}

/** Arithmetic, shifts, bitwise and numeric comparisons, on operands already unboxed and promoted. */
export interface BBinary extends BTyped {
  kind: 'Binary';
  op: A.BinaryOp;
  left: BExpr;
  right: BExpr;
}

export interface BLogical extends BTyped {
  kind: 'Logical';
  op: '&&' | '||';
  left: BExpr;
  right: BExpr;
}

/** `==` or `!=` on references: the same object (or both null). */
export interface BRefEquals extends BTyped {
  kind: 'RefEquals';
  negate: boolean;
  left: BExpr;
  right: BExpr;
}

/** String concatenation; each side becomes a String by string conversion. */
export interface BConcat extends BTyped {
  kind: 'Concat';
  left: BExpr;
  right: BExpr;
}

export interface BAssign extends BTyped {
  kind: 'Assign';
  target: BLValue;
  value: BExpr;
}

/**
 * `x op= v`: read x, apply op (string concatenation for `+=` on a String),
 * and convert back to x's type (JLS §15.26.2).
 */
export interface BCompoundAssign extends BTyped {
  kind: 'CompoundAssign';
  op: A.BinaryOp;
  concat: boolean;
  target: BLValue;
  value: BExpr;
}

export interface BConditional extends BTyped {
  kind: 'Conditional';
  cond: BExpr;
  then: BExpr;
  else: BExpr;
}

/**
 * A conversion (JLS chapter 5): primitive widening or narrowing, boxing,
 * unboxing (a NullPointerException for null), or a checked reference cast
 * (ClassCastException).
 */
export interface BConvert extends BTyped {
  kind: 'Convert';
  conversion: 'widen' | 'narrow' | 'box' | 'unbox' | 'checkcast';
  expr: BExpr;
}

export interface BInstanceOf extends BTyped {
  kind: 'InstanceOf';
  expr: BExpr;
  target: JType;
  /** The variable a pattern binds (`o instanceof String s`). */
  binding?: LocalSymbol;
  /** A record pattern (`o instanceof Point(int x, int y)`), whose type is the target. */
  pattern?: BRecordPattern;
}

/** What a value is matched against (JLS §14.30): a type, a record's components, or (`_`) anything. */
export type BPattern =
  | { kind: 'any' }
  /** `total`: it takes every value of the component it is matched against, null too. */
  | { kind: 'type'; type: JType; binding?: LocalSymbol; total: boolean }
  | BRecordPattern;

/** `Point(int x, var y)`: a record of the type whose components, read by their accessors, match in turn. */
export interface BRecordPattern {
  kind: 'record';
  type: ClassT;
  parts: { method: MethodSymbol; type: JType; pattern: BPattern }[];
}

export interface BSwitchExpr extends BTyped {
  kind: 'SwitchExpr';
  switch: BSwitch;
}

/** A construct JavaTutor can't run yet: running it is an UnsupportedFeatureError, so the steps before it remain. */
export interface BUnsupportedExpr extends BTyped {
  kind: 'Unsupported';
  construct: string;
  /** "isn't supported" rather than "aren't supported". */
  singular?: boolean;
}

// ── Statements ──

export type BStmt =
  | BBlock | BLocalDecl | BExprStmt | BIf | BWhile | BDoWhile | BFor | BForEach | BLabeled
  | BSwitchStmt | BBreak | BContinue | BReturn | BThrow | BYield | BTry | BSynchronized
  | BAssert | BEmpty | BUnsupportedStmt;

export interface BBlock extends BNode {
  kind: 'Block';
  statements: BStmt[];
}

export interface BLocalDecl extends BNode {
  kind: 'LocalDecl';
  declarators: { local: LocalSymbol; init?: BExpr; range: A.Range }[];
  patterns?: LocalSymbol[];
}

export interface BExprStmt extends BNode {
  kind: 'ExprStmt';
  expr: BExpr;
  patterns?: LocalSymbol[];
}

/**
 * The variables the patterns of a statement's expression declare
 * (`o instanceof String s`): in scope where the pattern has matched (JLS
 * §6.3), and after the statement only those of `kept`.
 */
export interface BPatternScope {
  patterns?: LocalSymbol[];
  kept?: LocalSymbol[];
}

export interface BIf extends BNode, BPatternScope {
  kind: 'If';
  cond: BExpr;
  then: BStmt;
  else?: BStmt;
}

export interface BWhile extends BNode, BPatternScope {
  kind: 'While';
  cond: BExpr;
  body: BStmt;
}

export interface BDoWhile extends BNode, BPatternScope {
  kind: 'DoWhile';
  body: BStmt;
  cond: BExpr;
}

export interface BFor extends BNode, BPatternScope {
  kind: 'For';
  init: BStmt[];
  cond?: BExpr;
  update: BExpr[];
  body: BStmt;
}

/**
 * `for (T x : xs)` over an array or an Iterable. Each element is converted
 * to the variable's type (`element` is that conversion applied to a
 * placeholder Local of the element type).
 */
export interface BForEach extends BNode {
  kind: 'ForEach';
  local: LocalSymbol;
  iterable: BExpr;
  overArray: boolean;
  element: BExpr;
  elementSource: LocalSymbol;
  body: BStmt;
}

export interface BLabeled extends BNode {
  kind: 'Labeled';
  label: string;
  body: BStmt;
}

/** What a case label matches. */
export type BCaseLabel =
  | { kind: 'default' }
  | { kind: 'null' }
  | { kind: 'constant'; value: ConstValue }
  /** An enum's constant, by its name; `owner` is its enum where the selector's type isn't (a sealed interface, `case Suit.CLUBS`). */
  | { kind: 'enum'; name: string; owner?: ClassSymbol }
  | { kind: 'pattern'; pattern: BPattern }
  | { kind: 'unsupported'; construct: string };

export interface BSwitchCase extends BNode {
  labels: BCaseLabel[];
  guard?: BExpr;
  /** A colon group's statements (falling through to the next group), or an arrow rule's body. */
  body: BStmt[];
  /** For an arrow rule whose body is an expression: its value (a switch expression's result). */
  value?: BExpr;
}

export interface BSwitch extends BNode {
  selector: BExpr;
  /** How the selector is compared: as a number (int, char, …, unboxed), a String, an enum constant, or by patterns. */
  selectorKind: 'number' | 'string' | 'enum' | 'pattern';
  arrow: boolean;
  cases: BSwitchCase[];
  /** It must have a case for every value (JLS §14.11.2): a switch expression, or one with patterns, `case null` or a selector of another type. */
  exhaustive: boolean;
}

export interface BSwitchStmt extends BNode {
  kind: 'SwitchStmt';
  switch: BSwitch;
}

export interface BBreak extends BNode {
  kind: 'Break';
  label?: string;
}

export interface BContinue extends BNode {
  kind: 'Continue';
  label?: string;
}

/** `return v`, v converted to the method's return type. */
export interface BReturn extends BNode {
  kind: 'Return';
  value?: BExpr;
}

export interface BThrow extends BNode {
  kind: 'Throw';
  value: BExpr;
}

export interface BYield extends BNode {
  kind: 'Yield';
  value: BExpr;
}

export interface BCatch extends BNode {
  types: ClassSymbol[];
  local: LocalSymbol;
  body: BBlock;
}

export interface BTry extends BNode {
  kind: 'Try';
  /** try-with-resources: declarations, or existing variables. */
  resources: (BLocalDecl | BExpr)[];
  block: BBlock;
  catches: BCatch[];
  finally?: BBlock;
}

export interface BSynchronized extends BNode {
  kind: 'Synchronized';
  lock: BExpr;
  body: BBlock;
}

export interface BAssert extends BNode {
  kind: 'Assert';
  cond: BExpr;
  message?: BExpr;
}

export interface BEmpty extends BNode {
  kind: 'Empty';
}

export interface BUnsupportedStmt extends BNode {
  kind: 'Unsupported';
  construct: string;
  singular?: boolean;
}

// ── Classes and methods ──

/** A field initializer or initializer block, in the order the class runs them. */
export type BInitializer =
  | { kind: 'field'; field: FieldSymbol; value: BExpr; range: A.Range }
  | { kind: 'block'; body: BBlock; range: A.Range }
  /** An enum constant (#16), created first: an object of `cls` (the enum, or the constant's own class body) built by `ctor`. */
  | { kind: 'enumConstant'; field: FieldSymbol; ordinal: number; cls: ClassSymbol; ctor?: MethodSymbol; args: BExpr[]; range: A.Range };

export interface BMethod {
  symbol: MethodSymbol;
  params: LocalSymbol[];
  /** A record's compact constructor: its body runs, then the fields are assigned from the parameters. */
  compact?: boolean;
  /**
   * A constructor's `this(…)` or `super(…)`. A constructor without one calls
   * its superclass's no-argument constructor (`implicit`, at the
   * constructor's own line), except when the superclass is Object.
   */
  explicitCall?: { target: 'this' | 'super'; ctor?: MethodSymbol; args: BExpr[]; range: A.Range; implicit?: boolean };
  body?: BBlock;
}

export interface BClass {
  symbol: ClassSymbol;
  /** Static field initializers and static blocks, in textual order. */
  staticInit: BInitializer[];
  /** Instance field initializers and instance blocks, in textual order. */
  instanceInit: BInitializer[];
  methods: BMethod[];
  constructors: BMethod[];
}

export interface BProgram {
  classes: BClass[];
  /** The first class declaring `static void main(String[])`. */
  entry?: ClassSymbol;
  main?: MethodSymbol;
  /** Without one, why `java` wouldn't run the program, in its launcher's words (#74). */
  noMain?: string;
}
