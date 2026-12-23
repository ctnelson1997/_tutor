/**
 * Library classes defined one at a time (#118): BigInteger, Matcher,
 * LocalDate, StringJoiner, … Each says how it is made, what its methods do,
 * how it prints, compares and is drawn; the stdlib's calls, `equals`,
 * `hashCode`, `instanceof`, printing and the drawing all ask here. (The
 * collections, strings, boxes, streams and Scanner, which need more, have
 * modules of their own.) An object keeps what isn't drawn in
 * `JavaObject.native`.
 */

import type { JavaObject, JavaObjectRef, JavaValue } from '../types';
import type { StdlibContext } from './context';

/** What printing needs of the context: `stringify`, where the program's own toString() may run. */
export type TextContext = Pick<StdlibContext, 'heap'> & Partial<StdlibContext>;

export interface LibraryClass {
  package: string;
  /** Its superclass and interfaces, for instanceof and casts. */
  supertypes?: readonly string[];
  /** `new X(…)`. */
  create?(args: JavaValue[], ctx: StdlibContext): JavaValue;
  statics?: Record<string, (args: JavaValue[], ctx: StdlibContext) => JavaValue>;
  /** Static fields, each made once in a run. */
  constants?: Record<string, (ctx: StdlibContext) => JavaValue>;
  /** An instance method; undefined for one JavaTutor lacks. `toString`, `equals`, `hashCode` and `compareTo` come from the functions below. */
  call?(self: { ref: JavaObjectRef; obj: JavaObject }, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined;
  text?(obj: JavaObject, ctx: TextContext): string;
  /** equals() to another object of the class; identity unless given. */
  equals?(a: JavaObject, b: JavaObject, ctx: StdlibContext): boolean;
  hash?(obj: JavaObject, ctx: StdlibContext): number;
  /** compareTo(), for a class that is Comparable. */
  compare?(a: JavaObject, b: JavaObject, ctx: StdlibContext): number;
  /** What its card is called; the class's name unless given. */
  label?(obj: JavaObject): string;
  /** What a step draws; the object's fields unless given. */
  draw?(obj: JavaObject): [string, JavaValue][];
  /** No method changes the object, so calling one draws nothing again (#98); else the methods that don't. */
  immutable?: boolean;
  queries?: ReadonlySet<string>;
}

const classes = new Map<string, LibraryClass>();

export function defineClass(name: string, definition: LibraryClass): void {
  classes.set(name, definition);
}

export function definedClass(name: string): LibraryClass | undefined {
  return classes.get(name);
}

/** An object of a defined class. */
export function makeObject(className: string, native: unknown, ctx: StdlibContext, fields: [string, JavaValue][] = []): JavaObjectRef {
  const heapId = ctx.allocObject(className, new Map(fields));
  if (native !== undefined) (ctx.heap.get(heapId) as JavaObject).native = native;
  return { kind: 'objectRef', heapId, className };
}

/** A static field's value: the same object each time it is read. */
export function constantOf(className: string, field: string, ctx: StdlibContext): JavaValue | undefined {
  const make = classes.get(className)?.constants?.[field];
  if (!make) return undefined;
  const made = (ctx.constants ??= new Map());
  const key = `${className}.${field}`;
  let value = made.get(key);
  if (!value) made.set(key, (value = make(ctx)));
  return value;
}

/** The argument's object, if it is of this class. */
export function objectOfClass(value: JavaValue | undefined, className: string, ctx: Pick<StdlibContext, 'heap'>): JavaObject | undefined {
  if (value?.kind !== 'objectRef' || value.className !== className) return undefined;
  return ctx.heap.get(value.heapId) as JavaObject | undefined;
}

/**
 * An enum of the library's (DayOfWeek, RoundingMode): its constants, each
 * one object in a run, `values()` and `valueOf()`, and its methods.
 */
export function defineEnum(name: string, constants: readonly string[], definition: LibraryClass): void {
  const constant = (ordinal: number) => (ctx: StdlibContext): JavaValue => {
    const ref = makeObject(name, undefined, ctx);
    (ctx.heap.get(ref.heapId) as JavaObject).enumConstant = { name: constants[ordinal], ordinal, enumName: name };
    return ref;
  };
  defineClass(name, {
    immutable: true,
    ...definition,
    supertypes: ['Enum', 'Comparable', 'Serializable', ...(definition.supertypes ?? [])],
    constants: { ...Object.fromEntries(constants.map((c, i) => [c, constant(i)])), ...definition.constants },
  });
  enums.set(name, constants);
}

const enums = new Map<string, readonly string[]>();

/** A library enum's constant by its position. */
export function enumValue(name: string, ordinal: number, ctx: StdlibContext): JavaValue {
  return constantOf(name, enums.get(name)![ordinal], ctx)!;
}

/** A library enum's constants, in order. */
export function enumValues(name: string, ctx: StdlibContext): JavaValue[] | undefined {
  return enums.get(name)?.map(c => constantOf(name, c, ctx)!);
}
