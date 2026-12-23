/**
 * java.util.regex's Pattern, Matcher and MatchResult (#118), on regex.ts's
 * translation of Java's patterns. A Matcher keeps the text, the part of it
 * it looks in, its last match and where the next find() starts, and shows
 * them.
 */

import {
  type JavaObject, type JavaObjectRef, type JavaValue,
  javaBool, javaInt, javaNull, javaString, javaValueToNumber, javaValueToString,
} from '../types';
import { type StdlibContext, StdlibError } from './context';
import { applyFunction, libraryFunctionObject } from './functional';
import { type JavaMatch, type JavaPattern, compile, expandReplacement, javaSplit, matchFrom, matchWhole } from './regex';
import { defineClass, makeObject, objectOfClass } from './registry';
import { generatedStream, streamOf } from './streams';
import { stringBuilderMethod } from './strings';

const NULL_PATTERN = '"String.isEmpty()" because "this.pattern"';
const NULL_TEXT = '"java.lang.CharSequence.length()" because "this.text"';
const NULL_REPLACEMENT = '"String.length()" because "replacement"';

const FLAGS = { UNIX_LINES: 1, CASE_INSENSITIVE: 2, COMMENTS: 4, MULTILINE: 8, LITERAL: 16, DOTALL: 32, UNICODE_CASE: 64, CANON_EQ: 128, UNICODE_CHARACTER_CLASS: 256 };

interface CompiledPattern { source: string; compiled: JavaPattern }

interface MatcherState {
  pattern: CompiledPattern;
  patternRef: JavaValue;
  text: string;
  /** The part it looks in. */
  from: number;
  to: number;
  match?: JavaMatch;
  /**
   * Where the last match started (-1 without one) and ended. They stay when
   * find() has reached the end of the text and when the pattern is replaced,
   * though the groups are gone then: group() is null.
   */
  first: number;
  last: number;
  /** Up to where appendReplacement() has copied. */
  appended: number;
}

/** A text argument; for null, the NullPointerException the JDK has when it `calls` something on it. */
const text = (v: JavaValue, ctx: StdlibContext, calls?: string): string => {
  if (v.kind === 'null') throw new StdlibError(`NullPointerException${calls ? `: Cannot invoke ${calls} is null` : ''}`);
  return ctx.stringify?.(v) ?? javaValueToString(v, ctx.heap);
};

function newPattern(source: string, flags: number, ctx: StdlibContext): JavaObjectRef {
  return makeObject('Pattern', { source, compiled: compile(source, flags) } satisfies CompiledPattern, ctx);
}

const patternOf = (obj: JavaObject) => obj.native as CompiledPattern;

/** The pattern a method takes as a Pattern or as its text (Scanner's). */
export function patternArgument(v: JavaValue, ctx: StdlibContext): JavaPattern {
  const p = objectOfClass(v, 'Pattern', ctx);
  return p ? patternOf(p).compiled : compile(text(v, ctx, NULL_PATTERN));
}
const quote = (s: string) => (s.includes('\\E') ? `\\Q${s.split('\\E').join('\\E\\\\E\\Q')}\\E` : `\\Q${s}\\E`);

function newMatcher(patternRef: JavaValue, pattern: CompiledPattern, input: string, ctx: StdlibContext): JavaObjectRef {
  return makeObject('Matcher', { pattern, patternRef, text: input, from: 0, to: input.length, first: -1, last: 0, appended: 0 } satisfies MatcherState, ctx);
}

defineClass('Pattern', {
  package: 'java.util.regex',
  supertypes: ['Serializable'],
  immutable: true,
  value: true,
  statics: {
    compile: (args, ctx) => newPattern(text(args[0], ctx, NULL_PATTERN), args[1] ? javaValueToNumber(args[1]) : 0, ctx),
    matches: (args, ctx) => javaBool(matchWhole(compile(text(args[0], ctx, NULL_PATTERN)), text(args[1], ctx, NULL_TEXT)) !== undefined),
    quote: (args, ctx) => javaString(quote(text(args[0], ctx, '"String.indexOf(String)" because "s"'))),
  },
  constants: Object.fromEntries(Object.entries(FLAGS).map(([name, n]) => [name, () => javaInt(n)])),
  call({ ref, obj }, method, args, ctx) {
    const p = patternOf(obj);
    /** A Predicate that tests a text with this pattern. */
    const predicate = (kind: string, test: (s: string) => boolean) => {
      const fn = libraryFunctionObject('Predicate', kind, { pattern: ref }, 1, ctx);
      (ctx.heap.get((fn as JavaObjectRef).heapId) as JavaObject).native = (a: JavaValue[]) => javaBool(test(text(a[0], ctx)));
      return fn;
    };
    switch (method) {
      case 'matcher': return newMatcher(ref, p, text(args[0], ctx, NULL_TEXT), ctx);
      case 'pattern': return javaString(p.source);
      case 'flags': return javaInt(p.compiled.flags);
      case 'split': {
        const input = text(args[0], ctx, NULL_TEXT);
        return { kind: 'arrayRef', heapId: ctx.allocArray('String', javaSplit(input, p.compiled, args[1] ? javaValueToNumber(args[1]) : 0).map(s => javaString(s))) };
      }
      case 'splitAsStream': {
        const parts = javaSplit(text(args[0], ctx, NULL_TEXT), p.compiled);
        return streamOf('ref', () => parts.map(s => javaString(s)), 'pattern.splitAsStream()', ref, ctx, { sized: false });
      }
      case 'asPredicate': return predicate('find', s => matchFrom(p.compiled, s, 0) !== undefined);
      case 'asMatchPredicate': return predicate('matches', s => matchWhole(p.compiled, s) !== undefined);
    }
    return undefined;
  },
  text: obj => patternOf(obj).source,
});

/** A MatchResult's methods, which a Matcher has too. */
function matchMethod(method: string, args: JavaValue[], m: MatcherState): JavaValue | undefined {
  const { names, groups: count } = m.pattern.compiled;
  if (method === 'groupCount') return javaInt(count);
  if (method === 'hasMatch') return javaBool(m.first >= 0);
  if (method !== 'group' && method !== 'start' && method !== 'end') return undefined;
  if (m.first < 0) throw new StdlibError(`IllegalStateException: No match found`);
  if (args.length === 0 && method !== 'group') return javaInt(method === 'start' ? m.first : m.last);
  let n = 0;
  if (args[0]?.kind === 'string') {
    const named = names.get(args[0].value);
    if (named === undefined) throw new StdlibError(`IllegalArgumentException: No group with name <${args[0].value}>`);
    n = named;
  } else if (args[0]?.kind === 'null') {
    throw new StdlibError('NullPointerException: Group name');
  } else if (args[0]) {
    n = javaValueToNumber(args[0]);
    if (n < 0 || n > count) throw new StdlibError(`IndexOutOfBoundsException: No group ${n}`);
  }
  const group = m.match?.groups[n];
  if (method === 'group') return group === undefined ? javaNull() : javaString(group);
  const span = m.match?.spans?.[n];
  return javaInt(span ? span[method === 'start' ? 0 : 1] : -1);
}

const matcherOf = (obj: JavaObject) => obj.native as MatcherState;

/** Each method in the part of the text the Matcher looks in, whose ends `^`, `$` and `\b` take for the text's. */
function within(m: MatcherState, find: (s: string) => JavaMatch | undefined): boolean {
  const found = find(m.text.slice(m.from, m.to));
  const move = (at: number) => at + m.from;
  m.match = found && { ...found, start: move(found.start), end: move(found.end), spans: found.spans?.map(s => s && [move(s[0]), move(s[1])]) };
  m.first = m.match?.start ?? -1;
  if (m.match) m.last = m.match.end;
  return m.match !== undefined;
}

function findNext(m: MatcherState): boolean {
  // After an empty match, from the next character.
  const at = Math.max(m.last === m.first ? m.last + 1 : m.last, m.from);
  if (at > m.to) { m.match = undefined; return false; }
  return within(m, s => matchFrom(m.pattern.compiled, s, at - m.from));
}

function reset(m: MatcherState, input?: string): void {
  if (input !== undefined) m.text = input;
  Object.assign(m, { from: 0, to: m.text.length, match: undefined, first: -1, last: 0, appended: 0 });
}

const result = (m: MatcherState, ctx: StdlibContext): JavaValue => makeObject('MatchResult', { ...m }, ctx);

function matcherMethod(ref: JavaObjectRef, m: MatcherState, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const { compiled } = m.pattern;
  const replacement = (r: JavaValue): string => {
    return text(r.kind === 'string' || r.kind === 'null' ? r : applyFunction(r, 'apply', [ref], ctx), ctx, NULL_REPLACEMENT);
  };
  /** What comes before the match since the last one, then its replacement. */
  const append = (r: string): string => {
    if (m.appended > m.first) throw new StdlibError(`IndexOutOfBoundsException: Range [${m.appended}, ${m.first}) out of bounds for length ${m.text.length}`);
    const more = m.text.slice(m.appended, m.first) + expandReplacement(r, m.match?.groups ?? Array.from({ length: compiled.groups + 1 }), compiled.names);
    m.appended = m.last;
    return more;
  };
  switch (method) {
    case 'find': {
      if (args.length === 0) return javaBool(findNext(m));
      const at = javaValueToNumber(args[0]);
      if (at < 0 || at > m.text.length) throw new StdlibError('IndexOutOfBoundsException: Illegal start index');
      reset(m);
      return javaBool(within(m, s => matchFrom(compiled, s, at)));
    }
    case 'matches': return javaBool(within(m, s => matchWhole(compiled, s)));
    case 'lookingAt': return javaBool(within(m, s => matchWhole(compiled, s, true)));
    case 'reset': reset(m, args[0] && text(args[0], ctx, NULL_TEXT)); return ref;
    case 'region': {
      const [from, to] = args.map(javaValueToNumber);
      if (from < 0 || from > m.text.length) throw new StdlibError('IndexOutOfBoundsException: start');
      if (to < 0 || to > m.text.length) throw new StdlibError('IndexOutOfBoundsException: end');
      if (from > to) throw new StdlibError('IndexOutOfBoundsException: start > end');
      reset(m);
      Object.assign(m, { from, to });
      return ref;
    }
    case 'regionStart': return javaInt(m.from);
    case 'regionEnd': return javaInt(m.to);
    case 'pattern': return m.patternRef;
    case 'usePattern': {
      const p = objectOfClass(args[0], 'Pattern', ctx);
      if (!p) throw new StdlibError('IllegalArgumentException: Pattern cannot be null');
      Object.assign(m, { pattern: patternOf(p), patternRef: args[0], match: undefined });
      return ref;
    }
    case 'replaceAll': case 'replaceFirst': {
      reset(m);
      let out = '';
      while (findNext(m)) {
        out += append(replacement(args[0]));
        if (method === 'replaceFirst') break;
      }
      return javaString(out + m.text.slice(m.appended));
    }
    case 'appendReplacement': case 'appendTail': {
      const sb = args[0];
      if (sb.kind !== 'objectRef') throw new StdlibError('NullPointerException');
      if (method === 'appendReplacement' && m.first < 0) throw new StdlibError('IllegalStateException: No match found');
      stringBuilderMethod(sb, 'append', [javaString(method === 'appendTail' ? m.text.slice(m.appended) : append(text(args[1], ctx, NULL_REPLACEMENT)))], ctx);
      return method === 'appendTail' ? sb : ref;
    }
    case 'results': {
      // It goes on from the last match, as find() does.
      return generatedStream('ref', 'matcher.results()', undefined, ref, () => (findNext(m) ? result(m, ctx) : undefined), ctx);
    }
    case 'toMatchResult':
      if (!m.match && m.first > 0) throw new StdlibError(`StringIndexOutOfBoundsException: Range [${m.first}, 0) out of bounds for length ${m.text.length}`);
      return result(m, ctx);
  }
  return matchMethod(method, args, m);
}

/** The last match and its groups, as properties. */
function matched(match: JavaMatch | undefined): [string, JavaValue][] {
  if (!match) return [];
  return [
    ['group()', javaString(match.groups[0]!)],
    ...match.groups.slice(1).map((g, i): [string, JavaValue] => [`group(${i + 1})`, g === undefined ? javaNull() : javaString(g)]),
    ['start()', javaInt(match.start)],
    ['end()', javaInt(match.end)],
  ];
}

defineClass('MatchResult', {
  package: 'java.util.regex',
  immutable: true,
  call: ({ obj }, method, args) => matchMethod(method, args, matcherOf(obj)),
  draw: obj => matched(matcherOf(obj).match),
});

defineClass('Matcher', {
  package: 'java.util.regex',
  supertypes: ['MatchResult'],
  statics: { quoteReplacement: (args, ctx) => javaString(text(args[0], ctx, '"String.indexOf(int)" because "s"').replace(/[\\$]/g, '\\$&')) },
  queries: new Set(['group', 'start', 'end', 'groupCount', 'hasMatch', 'toString', 'pattern', 'toMatchResult', 'regionStart', 'regionEnd']),
  call: ({ ref, obj }, method, args, ctx) => matcherMethod(ref, matcherOf(obj), method, args, ctx),
  text(obj) {
    const m = matcherOf(obj);
    return `java.util.regex.Matcher[pattern=${m.pattern.source} region=${m.from},${m.to} lastmatch=${m.match?.groups[0] ?? ''}]`;
  },
  draw(obj) {
    const m = matcherOf(obj);
    return [['pattern', javaString(m.pattern.source)], ['text', javaString(m.text)], ...matched(m.match)];
  },
});


