/**
 * Syntax errors as javac finds them (#116). java-parser says that a program
 * doesn't parse, but where it gives up and what it then expected is its own;
 * a student's first look at a mistake is javac's words at javac's place, and
 * javac goes on after an error to report others. So this reads a program
 * that java-parser refused as javac does: a recursive-descent recognizer of
 * the grammar (JLS ch. 19) that builds no tree, reports what javac reports
 * where it reports it, and recovers as it does. It was fitted to javac 21 by
 * comparing thousands of broken programs (scripts/java-syntax-fuzz.ts).
 *
 * What makes a parser's errors its own:
 *
 * - A missing token is reported just after the token before it (`accept`), an
 *   unexpected one where it is (`illegal`).
 * - An error no further on than the last one isn't reported again
 *   (`errorAt`), and there is one error at most at any place.
 * - After an error a list of statements or members goes on at the next token
 *   that can start one (`skip`), if the error reached the token now read
 *   (`reached`).
 * - `a < b`, `(a)` and `a b` are read by looking ahead, or as either an
 *   expression or a type until a token decides (`mode`).
 */

import type { CompileError } from './compileErrors';
import { floatingLiteralValue, integerLiteralValue } from './literals';
import { hexFloatingValue } from './numeric';
import type { Place } from './semantic/declarationChecks';
import type { Modifier } from './ast/ast';

type Kind = string;

interface Token {
  /** A keyword's or operator's text; IDENT, LITERAL, ERROR or EOF. */
  kind: Kind;
  text: string;
  start: number;
  end: number;
  /** What the scanner found wrong here, reported when the token is read. */
  problems?: { message: string; at: number }[];
}

const KEYWORDS = new Set(('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally '
  + 'float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super '
  + 'switch synchronized this throw throws transient try void volatile while _').split(' '));
const LITERAL_WORDS = new Set(['true', 'false', 'null']);
const PRIMITIVES = new Set(['byte', 'short', 'char', 'int', 'long', 'float', 'double', 'boolean']);
const OPERATORS = ['>>>=', '<<=', '>>=', '>>>', '...', '->', '::', '++', '--', '&&', '||', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '&=', '|=', '^=', '%=', '<<', '>>',
  '(', ')', '{', '}', '[', ']', ';', ',', '.', '@', '=', '>', '<', '!', '~', '?', ':', '+', '-', '*', '/', '&', '|', '^', '%'];
/** Tokens javac quotes in "… expected"; it writes the others as they are. */
const QUOTED = new Set(['.', ',', ';', '(', ')', '[', ']', '{', '}']);
const ASSIGNMENT = new Set(['=', '+=', '-=', '*=', '/=', '&=', '|=', '^=', '%=', '<<=', '>>=', '>>>=']);
const PRECEDENCE: Record<string, number> = {
  '||': 4, '&&': 5, '|': 6, '^': 7, '&': 8, '==': 9, '!=': 9, '<': 10, '>': 10, '<=': 10, '>=': 10, 'instanceof': 10,
  '<<': 11, '>>': 11, '>>>': 11, '+': 12, '-': 12, '*': 13, '/': 13, '%': 13,
};
const MODIFIERS = new Set(['public', 'protected', 'private', 'static', 'final', 'abstract', 'default', 'synchronized', 'native', 'transient', 'volatile', 'strictfp']);

/** Names no class can have, and the release that took each. */
const RESTRICTED: Record<string, number> = { var: 10, yield: 14, record: 14, sealed: 15, permits: 15 };

/** A character as javac's "illegal character" shows it: `\uXXXX` outside ASCII's printable ones. */
export function javacChar(ch: string): string {
  const code = ch.charCodeAt(0);
  return code <= 0x20 || code > 0x7e ? `\\u${code.toString(16).padStart(4, '0')}` : ch;
}

// ── Tokens ──

const SPACE = /(?:[ \t\f\r\n]+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)*/y;
const WORD = /(?:[\p{L}\p{Nl}\p{Sc}\p{Pc}]|\\u+[\da-fA-F]{4})(?:[\p{L}\p{Nl}\p{Sc}\p{Pc}\p{Nd}\p{Mn}\p{Mc}]|\\u+[\da-fA-F]{4})*/uy;
const HEX = /0[xX]([\da-fA-F_]*)(\.[\da-fA-F_]*)?(?:([pP][+-]?)([\d_]*)[fFdD]?|[lL]?)/y;
const BINARY = /0[bB]([01_]*)[lL]?/y;
const OCTAL = /0[0-7_]*(?=[89])(?![\d_]*(?:\.|[eE][+-]?\d|[fFdD]))/y;
const DECIMAL = /(\d[\d_]*)?(\.(?!\.)[\d_]*)?(?:([eE][+-]?)([\d_]*)[fFdD]?|[lLfFdD]?)/y;

/** A number at `i`: where it ends, and what is wrong with how it is written. */
function number(source: string, i: number): { end: number; problems?: Token['problems'] } {
  const match = (re: RegExp) => {
    re.lastIndex = i;
    return re.exec(source);
  };
  const binary = match(BINARY);
  const m = match(HEX) ?? binary ?? match(OCTAL) ?? match(DECIMAL)!;
  const end = i + m[0].length;
  const problem = (message: string, at = i) => ({ end, problems: [{ message, at }] });
  const prefixed = /^0[xXbB]/.test(m[0]);
  const [whole = '', fraction = '', exponent, power = ''] = prefixed || m[1] !== undefined || m[2] !== undefined ? m.slice(1) : [m[0]];
  // An underscore only between digits.
  let at = i + (prefixed ? 2 : 0);
  for (const [digits, skipped] of [[whole, 0], [fraction.slice(1), fraction ? 1 : 0], [power, exponent?.length ?? 0]] as const) {
    at += skipped;
    if (digits.startsWith('_')) return problem('illegal underscore', at);
    if (digits.endsWith('_')) return problem('illegal underscore', at + digits.length - 1);
    at += digits.length;
  }
  if (prefixed && whole === '' && fraction.length < 2) return problem(binary ? 'binary numbers must contain at least one binary digit' : 'hexadecimal numbers must contain at least one hexadecimal digit');
  if ((exponent !== undefined && power === '') || (prefixed && fraction && exponent === undefined)) return problem('malformed floating-point literal');
  return { end };
}

/** A number too large or too small for its type; `negative` after a minus sign, which an int's smallest value needs. */
function rangeProblem(text: string, negative: boolean): string | undefined {
  const hex = hexFloatingValue(text.replace(/_/g, ''), /[fF]$/.test(text) ? 'float' : 'double');
  if (!hex && (/^0[xXbB]/.test(text) || !/[.eEfFdD]/.test(text))) {
    const value = integerLiteralValue(text);
    const smallest = value !== undefined && /^[1-9]/.test(text) && value.value < 0;
    return value === undefined || (smallest && !negative) ? 'integer number too large' : undefined;
  }
  let value: number, zero = false;
  if (hex) ({ value, zero } = hex);
  else {
    if (floatingLiteralValue(text)) return undefined;
    value = Number(text.replace(/_/g, '').replace(/[fFdD]$/, ''));
    if (/[fF]$/.test(text)) value = Math.fround(value);
  }
  return value === Infinity ? 'floating-point number too large' : value === 0 && !zero ? 'floating-point number too small' : undefined;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const at = (re: RegExp): string => {
    re.lastIndex = i;
    return re.exec(source)?.[0] ?? '';
  };
  for (;;) {
    i += at(SPACE).length;
    const start = i;
    const add = (kind: Kind, end: number, problems?: Token['problems']) => {
      tokens.push({ kind, text: source.slice(start, end), start, end, ...(problems ? { problems } : {}) });
      i = end;
    };
    if (i >= source.length) {
      add('EOF', source.length);
      return tokens;
    }
    const ch = source[i];
    if (source.startsWith('/*', i)) {
      // Nothing closes the comment: it is all that is left.
      add('ERROR', source.length, [{ message: 'unclosed comment', at: start }]);
      tokens[tokens.length - 1].text = '';
      continue;
    }
    const word = at(WORD);
    if (word) {
      add(LITERAL_WORDS.has(word) ? 'LITERAL' : KEYWORDS.has(word) ? word : 'IDENT', i + word.length);
      continue;
    }
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(source[i + 1] ?? ''))) {
      const { end, problems } = number(source, i);
      add(problems ? 'ERROR' : 'LITERAL', end, problems);
      continue;
    }
    if (ch === '"') {
      const { end, problems } = source.startsWith('"""', i) ? textBlock(source, i) : quoted(source, i);
      add(problems.length ? 'ERROR' : 'LITERAL', end, problems.length ? problems : undefined);
      continue;
    }
    if (ch === "'") {
      const { end, problems } = character(source, i);
      add(problems.length ? 'ERROR' : 'LITERAL', end, problems.length ? problems : undefined);
      continue;
    }
    if (source.startsWith('..', i) && source[i + 2] !== '.') {
      add('ERROR', i + 2, [{ message: "illegal '.'", at: i + 1 }]);
      continue;
    }
    const op = OPERATORS.find(o => source.startsWith(o, i));
    if (op) add(op, i + op.length);
    else add('ERROR', i + 1, [{ message: `illegal character: '${javacChar(ch)}'`, at: i }]);
  }
}

/** One character of a literal at `i`, or its escape: where it ends, and what is wrong with it. */
function literalChar(source: string, i: number): { end: number; problem?: { message: string; at: number } } {
  if (source[i] !== '\\') return { end: i + ((source.codePointAt(i) ?? 0) > 0xffff ? 2 : 1) };
  const unicode = /\\u+([\da-fA-F]{0,4})/y;
  unicode.lastIndex = i;
  const u = unicode.exec(source);
  if (u) return { end: i + u[0].length, ...(u[1].length < 4 ? { problem: { message: 'illegal unicode escape', at: i + u[0].length } } : {}) };
  const escape = /\\(?:[0-3][0-7]{0,2}|[4-7][0-7]?|[btnfrs'"\\])/y;
  escape.lastIndex = i;
  const m = escape.exec(source);
  return m ? { end: i + m[0].length } : { end: i + 1, problem: { message: 'illegal escape character', at: i + 1 } };
}

function quoted(source: string, start: number): { end: number; problems: { message: string; at: number }[] } {
  const problems: { message: string; at: number }[] = [];
  let i = start + 1;
  while (i < source.length && source[i] !== '"' && source[i] !== '\n' && source[i] !== '\r') {
    const { end, problem } = literalChar(source, i);
    if (problem) problems.push(problem);
    i = end;
  }
  if (source[i] === '"') return { end: i + 1, problems };
  problems.push({ message: 'unclosed string literal', at: start });
  return { end: i, problems };
}

function textBlock(source: string, start: number): { end: number; problems: { message: string; at: number }[] } {
  let i = start + 3;
  while (i < source.length && !source.startsWith('"""', i)) i += source[i] === '\\' ? 2 : 1;
  if (i < source.length) return { end: i + 3, problems: [] };
  const eol = source.indexOf('\n', start);
  return { end: eol < 0 ? source.length : eol, problems: [{ message: 'unclosed text block', at: start }] };
}

function character(source: string, start: number): { end: number; problems: { message: string; at: number }[] } {
  const next = source[start + 1];
  if (next === "'") return { end: start + 2, problems: [{ message: 'empty character literal', at: start }] };
  if (next === undefined) return { end: start + 1, problems: [{ message: 'unclosed character literal', at: start }] };
  if (next === '\n' || next === '\r') return { end: start + 1, problems: [{ message: 'illegal line end in character literal', at: start }] };
  const { end, problem } = literalChar(source, start + 1);
  // A bad Unicode escape is no character.
  if (problem?.message === 'illegal unicode escape' && source[end] === "'") return { end: end + 1, problems: [problem, { message: 'empty character literal', at: start }] };
  if (source[end] === "'") return { end: end + 1, problems: problem ? [problem] : [] };
  return { end, problems: [...(problem ? [problem] : []), { message: 'unclosed character literal', at: start }] };
}

// ── The recognizer ──

/** What an expression may still turn out to be. */
const EXPR = 1, TYPE = 2, NO_ARGS = 4, TYPE_ARG = 8, DIAMOND = 16, NO_LAMBDA = 32;

/** What was read, as far as errors depend on it: its kind, and where javac points at it. */
interface Node {
  tag: 'name' | 'select' | 'call' | 'new' | 'assign' | 'incDec' | 'array type' | 'generic' | 'primitive' | 'error' | 'other';
  at: number;
  name?: string;
}

type ParameterKind = 'typed' | 'var' | 'implicit';

type Statement = { tag: 'class' | 'variable' | 'expression' | 'block' | 'throw' | 'other'; at: number; init?: boolean };

/** A declaration as its modifiers are checked (declarationChecks.ts), and where javac points at it. */
export interface ModifiedDeclaration {
  place: Place;
  modifiers: Modifier[];
  at: number;
}

const STARTS_STATEMENT = new Set(['case', 'default', 'if', 'for', 'while', 'do', 'try', 'switch', 'return', 'throw', 'break', 'continue', 'else', 'finally', 'catch', 'this', 'super', 'new', 'assert']);
const STARTS_MEMBER = new Set(['{', '}', 'private', 'protected', 'static', 'transient', 'native', 'volatile', 'synchronized', 'strictfp', '<', 'void', ...PRIMITIVES]);
const ALWAYS_STOPS = new Set(['public', 'final', 'abstract', '@', 'EOF', 'class', 'interface', 'enum']);
const NAMES = new Set(['IDENT', '_', 'assert', 'enum']);

export interface SyntaxResult {
  errors: CompileError[];
  /** What javac objects to only after parsing, though java-parser may not read it: modifiers, a switch with both kinds of cases, `catch (int e)`. */
  declarations: (Omit<ModifiedDeclaration, 'at'> & { line: number; column: number })[];
  later: CompileError[];
}

/** Read a program as javac's parser does, for its errors. */
export function readSyntax(source: string): SyntaxResult {
  return new Reader(source).program();
}

class Reader {
  private readonly tokens: Token[];
  private readonly lineStarts: number[] = [0];
  private i = 0;
  private token: Token;
  private previous: Token;
  /** How far tokens have been read, for reporting the scanner's errors as javac meets them. */
  private scanned = -1;
  private readonly errors: { message: string; at: number }[] = [];
  private readonly places = new Set<number>();
  /** The last error's place: one no further on isn't reported. */
  private lastError = -1;
  /** How far an error reached: a list whose next token is no further on skips ahead. */
  private reached = -1;
  private lastSkip = -1;
  private mode = 0;
  private lastMode = 0;
  private readonly declarations: ModifiedDeclaration[] = [];
  private readonly later: { message: string; at: number }[] = [];
  private unnamedClass = false;
  /** Reading ahead to see what a declaration outside every class is: javac's parser then keeps its own errors to itself, but not those it finds in what it read. */
  private speculating = false;

  constructor(source: string) {
    for (let k = source.indexOf('\n'); k >= 0; k = source.indexOf('\n', k + 1)) this.lineStarts.push(k + 1);
    this.tokens = tokenize(source);
    this.token = this.tokens[0];
    this.previous = { kind: 'START', text: '', start: 0, end: 0 };
    this.scan(0);
  }

  private position(at: number): { line: number; column: number } {
    let lo = 0, hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid] <= at) lo = mid; else hi = mid - 1;
    }
    return { line: lo + 1, column: at - this.lineStarts[lo] + 1 };
  }

  program(): SyntaxResult {
    this.compilationUnit();
    return {
      errors: this.placed(this.errors),
      declarations: this.declarations.map(({ at, ...d }) => ({ ...d, ...this.position(at) })),
      later: this.placed(this.later),
    };
  }

  private placed(list: { message: string; at: number }[]): CompileError[] {
    return list.map(({ message, at }) => ({ message, ...this.position(at) }));
  }

  // ── Tokens ──

  private scan(index: number): void {
    while (this.scanned < Math.min(index, this.tokens.length - 1)) {
      for (const p of this.tokens[++this.scanned].problems ?? []) {
        this.log(p.message, p.at);
        this.lastError = Math.max(this.lastError, p.at);
      }
    }
  }

  private peek(n: number): Kind {
    this.scan(this.i + n);
    return this.tokens[Math.min(this.i + n, this.tokens.length - 1)].kind;
  }

  private next(): void {
    this.previous = this.token;
    if (this.i < this.tokens.length - 1) this.i++;
    this.scan(this.i);
    this.token = this.tokens[this.i];
  }

  private is(kind: Kind): boolean {
    return this.token.kind === kind;
  }

  /** Is the token `offset` after the current one of these kinds, and those after it? */
  private follows(offset: number, ...kinds: (Kind | Set<Kind>)[]): boolean {
    return kinds.every((k, n) => (typeof k === 'string' ? this.peek(offset + 1 + n) === k : k.has(this.peek(offset + 1 + n))));
  }

  private isWord(text: string): boolean {
    return this.token.kind === 'IDENT' && this.token.text === text;
  }

  // ── Errors ──

  /** One error at a place. */
  private log(message: string, at: number): void {
    if (this.places.has(at)) return;
    this.places.add(at);
    this.errors.push({ message, at });
  }

  private errorAt(message: string, at: number): void {
    if (at > this.lastError && !this.speculating) this.log(this.is('EOF') ? 'reached end of file while parsing' : message, at);
    this.lastError = at;
  }

  private reach(at: number): void {
    this.reached = Math.max(this.reached, at);
  }

  private syntaxError(message: string, at: number): Node {
    this.reach(at);
    this.errorAt(message, at);
    return { tag: 'error', at };
  }

  private illegal(at = this.token.start): Node {
    return this.syntaxError(this.mode & EXPR ? 'illegal start of expression' : 'illegal start of type', at);
  }

  private accept(kind: Kind, message = `${shown(kind)} expected`): void {
    if (this.is(kind)) return this.next();
    this.reach(this.token.start);
    this.errorAt(message, this.previous.end);
  }

  /** After an error: go on to a token where a declaration (or a member, a name, a statement) can start. */
  private skip(stop: { imports?: boolean; members?: boolean; names?: boolean; statements?: boolean }): void {
    for (;;) {
      const { kind } = this.token;
      if (kind === ';') return this.next();
      if (ALWAYS_STOPS.has(kind) || (stop.imports && kind === 'import') || (stop.members && STARTS_MEMBER.has(kind))
        || (stop.names && (kind === 'IDENT' || kind === '_')) || (stop.statements && STARTS_STATEMENT.has(kind))) return;
      this.next();
    }
  }

  // ── Names and types ──

  private name(orClass = false): string {
    const { kind, text } = this.token;
    if (kind === 'IDENT') {
      this.next();
      return text;
    }
    const why = kind === 'assert' ? "as of release 1.4, 'assert' is a keyword, and may not be used as an identifier"
      : kind === 'enum' ? "as of release 5, 'enum' is a keyword, and may not be used as an identifier"
      : kind === 'this' ? "as of release 8, 'this' is allowed as the parameter name for the receiver type only\n  which has to be the first parameter, and cannot be a lambda parameter"
      : kind === '_' ? "as of release 9, '_' is a keyword, and may not be used as an identifier" : undefined;
    if (why) {
      this.log(why, this.token.start);
      this.next();
      return '';
    }
    this.accept('IDENT');
    if (orClass && this.is('class')) this.next();
    return '';
  }

  /** The name of a class being declared, or of a type parameter: not `var`. */
  private typeName(): string {
    const at = this.token.start;
    const name = this.name();
    const since = Object.hasOwn(RESTRICTED, name) ? RESTRICTED[name] : undefined;
    if (since) this.errorAt(`'${name}' not allowed here\n  as of release ${since}, '${name}' is a restricted type name and cannot be used for type declarations`, at);
    return name;
  }

  private qualifiedName(): Node {
    let node: Node = { tag: 'name', at: this.token.start, name: this.name() };
    while (this.is('.')) {
      const at = this.token.start;
      this.next();
      this.name();
      node = { tag: 'select', at };
    }
    return node;
  }

  private type(allowVar = false): Node {
    this.annotations();
    const t = this.term(TYPE);
    if (!allowVar && t.tag === 'name' && t.name !== undefined && Object.hasOwn(RESTRICTED, t.name)) {
      this.syntaxError(`'${t.name}' is not allowed here`, t.at);
    }
    return t;
  }

  private typeList(): void {
    this.type();
    while (this.is(',')) {
      this.next();
      this.type();
    }
  }

  private brackets(t: Node): Node {
    while (this.is('[') || (this.is('@') && this.peek(1) !== 'interface')) {
      const annotated = this.annotations();
      if (!this.is('[')) return this.illegal(annotated);
      const at = this.token.start;
      this.next();
      this.accept(']');
      t = { tag: 'array type', at };
    }
    return t;
  }

  /** `<` type arguments `>`; `<>` where a diamond may be. */
  private typeArguments(diamond: boolean): void {
    if (!this.is('<')) {
      this.syntaxError('< expected', this.token.start);
      return;
    }
    this.next();
    if (this.is('>') && diamond) {
      this.mode |= DIAMOND;
      this.next();
      return;
    }
    const one = () => (this.mode & EXPR ? void this.type() : this.typeArgument());
    one();
    while (this.is(',')) {
      this.next();
      one();
    }
    if (this.token.kind.startsWith('>')) {
      // `>>` closes two: the rest stays the token to read.
      if (this.token.kind === '>') this.next();
      else {
        const rest = this.token.kind.slice(1);
        this.previous = { ...this.token, kind: '>', text: '>', end: this.token.start + 1 };
        this.token = this.tokens[this.i] = { kind: rest, text: rest, start: this.token.start + 1, end: this.token.end };
      }
    } else {
      this.syntaxError("> or ',' expected", this.token.start);
    }
  }

  private typeArgument(): void {
    this.annotations();
    if (!this.is('?')) return void this.type();
    this.next();
    if (this.is('extends') || this.is('super')) {
      this.next();
      this.type();
    } else if (NAMES.has(this.token.kind)) {
      // `? T`: an error, then the bound.
      this.errorAt('>, extends, or super expected', this.token.start);
      this.name();
    }
  }

  private optionalTypeArguments(mode: number): boolean {
    if (!this.is('<')) return false;
    if (!(this.mode & mode) || this.mode & NO_ARGS) this.illegal();
    this.mode = mode;
    this.typeArguments(false);
    return true;
  }

  private withTypeArguments(t: Node): Node {
    if (!this.is('<') || !(this.mode & TYPE) || this.mode & NO_ARGS) return t;
    const at = this.token.start;
    this.selectType();
    this.typeArguments(false);
    return { tag: 'generic', at };
  }

  private typeParameters(): void {
    if (!this.is('<')) return;
    this.next();
    for (;;) {
      this.annotations();
      this.typeName();
      if (this.is('extends')) {
        do {
          this.next();
          this.type();
        } while (this.is('&'));
      }
      if (!this.is(',')) break;
      this.next();
    }
    this.accept('>');
  }

  // ── Expressions ──

  private selectExpr(): void {
    this.mode = (this.mode & NO_LAMBDA) | EXPR;
  }

  private selectType(): void {
    this.mode = (this.mode & NO_LAMBDA) | TYPE;
  }

  private expression(): Node {
    return this.term(EXPR);
  }

  private term(mode: number): Node {
    const outer = this.mode;
    this.mode = mode;
    const t = this.assignment();
    this.lastMode = this.mode;
    this.mode = outer;
    return t;
  }

  private wasType(): boolean {
    return (this.lastMode & TYPE) !== 0;
  }

  private assignment(): Node {
    return this.assignmentRest(this.conditional());
  }

  private assignmentRest(t: Node): Node {
    if (!(this.mode & EXPR) || !ASSIGNMENT.has(this.token.kind)) return t;
    const at = this.token.start;
    this.next();
    this.selectExpr();
    this.assignment();
    return { tag: 'assign', at };
  }

  private conditional(): Node {
    return this.conditionalRest(this.operation());
  }

  private conditionalRest(t: Node): Node {
    if (!(this.mode & EXPR) || !this.is('?')) return t;
    const at = this.token.start;
    this.next();
    this.selectExpr();
    this.assignment();
    this.accept(':');
    this.conditional();
    return { tag: 'other', at };
  }

  private operation(): Node {
    const t = this.operand();
    return this.mode & EXPR && (PRECEDENCE[this.token.kind] ?? 0) >= 4 ? this.operationRest(t) : t;
  }

  private operationRest(t: Node): Node {
    if ((PRECEDENCE[this.token.kind] ?? 0) < 4) return t;
    this.selectExpr();
    // The operator that binds loosest, the last of them, is the whole operation's.
    let loosest = Infinity, at = t.at;
    while ((PRECEDENCE[this.token.kind] ?? 0) >= 4) {
      const { kind, start } = this.token;
      if (PRECEDENCE[kind] <= loosest) {
        loosest = PRECEDENCE[kind];
        at = start;
      }
      this.next();
      if (kind === 'instanceof') this.typeOrPattern();
      else this.operand();
    }
    return { tag: 'other', at };
  }

  private typeOrPattern(): void {
    if (this.is('(')) return this.pattern();
    this.finalOnly();
    const t = this.type();
    if (this.is('IDENT') || this.is('_')) this.next();
    else if (this.is('(')) this.recordPattern();
    void t;
  }

  private pattern(allowVar = false): void {
    this.finalOnly();
    if (this.is('_')) {
      this.next();
      return this.log('unnamed variables are a preview feature and are disabled by default.\n  (use --enable-preview to enable unnamed variables)', this.token.start);
    }
    this.type(allowVar);
    if (this.is('(')) this.recordPattern();
    else this.name();
  }

  private recordPattern(): void {
    this.next();
    if (!this.is(')')) {
      for (;;) {
        this.pattern(true);
        if (!this.is(',')) break;
        this.next();
      }
    }
    this.accept(')');
  }

  private operand(): Node {
    const at = this.token.start;
    const typeArgs = this.optionalTypeArguments(EXPR);
    const { kind } = this.token;
    const isExpr = () => (this.mode & EXPR) !== 0;
    let t: Node;
    if (kind === '?') {
      if ((this.mode & (TYPE | TYPE_ARG)) === (TYPE | TYPE_ARG) && !(this.mode & NO_ARGS)) {
        this.selectType();
        this.typeArgument();
        return { tag: 'other', at };
      }
      return this.illegal();
    }
    if (kind === '++' || kind === '--' || kind === '!' || kind === '~' || kind === '+' || kind === '-') {
      if (typeArgs || !isExpr()) return this.illegal();
      this.next();
      this.selectExpr();
      if (kind === '-' && this.is('LITERAL') && /^\d/.test(this.token.text)) {
        this.literal(true);
        return this.selectors({ tag: 'other', at }, at);
      }
      this.operand();
      return { tag: kind === '++' || kind === '--' ? 'incDec' : 'other', at };
    }
    if (kind === '(') {
      if (typeArgs || !isExpr()) return this.illegal();
      const what = this.parentheses();
      if (what === 'cast') {
        this.accept('(');
        this.selectType();
        this.type();
        while (this.is('&')) {
          this.next();
          this.type();
        }
        this.accept(')');
        this.selectExpr();
        this.operand();
        return { tag: 'other', at };
      }
      if (what === 'parens') {
        this.accept('(');
        this.selectExpr();
        this.assignmentRest(this.conditionalRest(this.operationRest(this.operand())));
        this.accept(')');
        t = { tag: 'other', at };
      } else {
        t = this.lambda(true, what === 'typed lambda');
      }
    } else if (kind === 'this') {
      if (!isExpr()) return this.illegal();
      this.selectExpr();
      this.next();
      t = { tag: 'name', at };
      if (typeArgs || this.is('(')) t = this.call();
    } else if (kind === 'super') {
      if (!isExpr()) return this.illegal();
      this.selectExpr();
      t = this.superSuffix(typeArgs, { tag: 'name', at });
    } else if (kind === 'LITERAL') {
      if (typeArgs || !isExpr()) return this.illegal();
      this.selectExpr();
      this.literal();
      t = { tag: 'other', at };
    } else if (kind === 'new') {
      if (typeArgs || !isExpr()) return this.illegal();
      this.selectExpr();
      this.next();
      if (this.is('<')) this.typeArguments(false);
      t = this.creation(at);
    } else if (kind === '@') {
      this.annotations();
      return this.operand();
    } else if (NAMES.has(kind)) {
      if (typeArgs) return this.illegal();
      if (isExpr() && !(this.mode & NO_LAMBDA) && this.peek(1) === '->') t = this.lambda(false, false);
      else {
        const named = this.nameChain();
        if (named.done) return named.node;
        t = this.withTypeArguments(named.node);
      }
    } else if (PRIMITIVES.has(kind)) {
      if (typeArgs) this.illegal();
      this.next();
      t = this.classLiteral(this.brackets({ tag: 'primitive', at }));
    } else if (kind === 'void') {
      if (typeArgs) this.illegal();
      if (!isExpr()) {
        this.next();
        return { tag: 'primitive', at };
      }
      this.next();
      if (!this.is('.')) return this.illegal(at);
      t = this.classLiteral({ tag: 'primitive', at });
    } else if (kind === 'switch') {
      return this.switchExpression();
    } else {
      return this.illegal();
    }
    return this.selectors(t, at);
  }

  /** An identifier and what can follow it while it may be a type: `.name`, `[]`, `[i]`, `(…)`, `.class`. */
  private nameChain(): { node: Node; done?: boolean } {
    let t: Node = { tag: 'name', at: this.token.start, name: this.name() };
    let typeArgs = false;
    for (;;) {
      const at = this.token.start;
      const isExpr = (this.mode & EXPR) !== 0;
      if (this.is('@') && this.peek(1) !== 'interface') {
        const annotated = this.annotations();
        if (!this.is('[') && !this.is('...')) return { node: this.illegal(annotated), done: true };
      }
      if (this.is('[')) {
        this.next();
        if (this.is(']')) {
          this.next();
          t = this.classLiteral(this.brackets({ tag: 'array type', at }));
        } else {
          if (isExpr) {
            this.selectExpr();
            this.assignment();
            t = { tag: 'other', at };
          }
          this.accept(']');
        }
        break;
      }
      if (this.is('(')) {
        if (isExpr) {
          this.selectExpr();
          t = this.call();
          typeArgs = false;
        }
        break;
      }
      if (this.is('.')) {
        this.next();
        if (this.is('IDENT') && typeArgs) return { node: this.illegal(), done: true };
        const outer = this.mode;
        this.mode &= ~NO_ARGS;
        typeArgs = this.optionalTypeArguments(EXPR);
        this.mode = outer;
        if (this.mode & EXPR) {
          const { kind } = this.token;
          if (kind === 'class' || kind === 'this') {
            if (typeArgs) return { node: this.illegal(), done: true };
            this.selectExpr();
            this.next();
            t = { tag: 'select', at };
            break;
          }
          if (kind === 'super') {
            this.selectExpr();
            t = this.superSuffix(typeArgs, { tag: 'select', at });
            typeArgs = false;
            break;
          }
          if (kind === 'new') {
            if (typeArgs) return { node: this.illegal(), done: true };
            this.selectExpr();
            const newAt = this.token.start;
            this.next();
            if (this.is('<')) this.typeArguments(false);
            t = this.innerCreation(newAt);
            break;
          }
        }
        if (!typeArgs && this.mode & EXPR && this.isTemplate()) {
          t = { tag: 'other', at };
          break;
        }
        if (this.mode & TYPE && this.is('@')) this.annotations();
        this.name();
        t = { tag: 'select', at };
        continue;
      }
      if (this.is('<') && !(this.mode & TYPE) && this.genericReference()) {
        // List<String>::new
        this.typeArguments(false);
        while (this.is('.')) {
          this.next();
          this.name();
          if (this.is('<')) this.typeArguments(false);
        }
        t = this.brackets(t);
        if (!this.is('::')) this.illegal();
        this.selectExpr();
      }
      break;
    }
    if (typeArgs) this.illegal();
    return { node: t };
  }

  /** Is `a<…>` here the generic type of a method reference? */
  private genericReference(): boolean {
    let depth = 0;
    for (let n = 0; ; n++) {
      const k = this.peek(n);
      if (k === '<') depth++;
      else if (k === '>' || k === '>>' || k === '>>>') {
        depth -= k.length;
        if (depth <= 0) {
          const after = this.peek(n + 1);
          return depth === 0 && (after === '.' || after === '[' || after === '::');
        }
      } else if (!(k === 'IDENT' || k === '_' || k === '?' || k === '.' || k === ',' || k === '&' || k === 'extends' || k === 'super' || k === '[' || k === ']' || k === '@' || PRIMITIVES.has(k))) {
        return false;
      }
    }
  }

  /** What follows an array or primitive type: `.class` in an expression. */
  private classLiteral(t: Node): Node {
    if (this.mode & EXPR && this.is('.')) {
      this.selectExpr();
      const at = this.token.start;
      this.next();
      this.accept('class');
      if (this.token.start === this.reached) {
        if (NAMES.has(this.token.kind)) this.name();
        return { tag: 'error', at };
      }
      return { tag: 'select', at };
    }
    if (this.mode & TYPE) {
      if (!this.is('::')) this.selectType();
    } else if (!this.is('::')) {
      this.syntaxError("'.class' expected", this.token.start);
    }
    return t;
  }

  /** What follows an operand that starts at `start`: `[i]`, `.name`, `.name(…)`, `::name`, `++`. */
  private selectors(t: Node, start: number): Node {
    for (;;) {
      const at = this.token.start;
      if (this.is('@') && this.peek(1) !== 'interface') {
        const annotated = this.annotations();
        if (!this.is('[')) return this.illegal(annotated);
      }
      if (this.is('[')) {
        this.next();
        if (this.mode & TYPE) {
          const outer = this.mode;
          this.selectType();
          if (this.is(']')) {
            this.next();
            t = this.brackets({ tag: 'array type', at });
            if (this.is('::')) {
              this.selectExpr();
              continue;
            }
            return t;
          }
          this.mode = outer;
        }
        if (this.mode & EXPR) {
          this.selectExpr();
          this.assignment();
          t = { tag: 'other', at };
        }
        this.accept(']');
      } else if (this.is('.')) {
        this.next();
        const args = this.optionalTypeArguments(EXPR);
        if (this.is('super') && this.mode & EXPR) {
          this.selectExpr();
          this.next();
          t = this.call();
        } else if (this.is('new') && this.mode & EXPR) {
          if (args) return this.illegal();
          this.selectExpr();
          const newAt = this.token.start;
          this.next();
          if (this.is('<')) this.typeArguments(false);
          t = this.innerCreation(newAt);
        } else {
          if (!args && this.isTemplate()) {
            t = { tag: 'other', at };
            continue;
          }
          if (this.mode & TYPE) this.annotations();
          this.name(true);
          t = this.withTypeArguments({ tag: 'select', at });
          if (args || ((this.mode & EXPR) !== 0 && this.is('('))) {
            this.selectExpr();
            t = this.call();
          }
        }
      } else if (this.is('::') && this.mode & EXPR) {
        this.selectExpr();
        this.next();
        this.memberReference();
        t = { tag: 'other', at: start };
      } else {
        break;
      }
    }
    while ((this.is('++') || this.is('--')) && this.mode & EXPR) {
      this.selectExpr();
      t = { tag: 'incDec', at: this.token.start };
      this.next();
    }
    return t;
  }

  /** `name."text"`: a string template, which JDK 21 has only as a preview. */
  private isTemplate(): boolean {
    if (!this.is('LITERAL') || !this.token.text.startsWith('"')) return false;
    this.log('string templates are a preview feature and are disabled by default.\n  (use --enable-preview to enable string templates)', this.token.start);
    this.next();
    return true;
  }

  private memberReference(): void {
    this.selectExpr();
    if (this.is('<')) this.typeArguments(false);
    if (this.is('new')) this.next();
    else this.name();
  }

  private superSuffix(typeArgs: boolean, t: Node): Node {
    this.next();
    if (this.is('(') || typeArgs) return this.call();
    if (this.is('::')) return t;
    const at = this.token.start;
    this.accept('.');
    const args = this.is('<');
    if (args) this.typeArguments(false);
    this.name();
    return args || this.is('(') ? this.call() : { tag: 'select', at };
  }

  private literal(negative = false): void {
    const { text, start } = this.token;
    const problem = /^[.\d]/.test(text) ? rangeProblem(text, negative) : undefined;
    if (problem) this.log(problem, start);
    this.next();
  }

  /** `(…)` after a method's name: its arguments. */
  private call(): Node {
    const at = this.token.start;
    this.arguments();
    return { tag: 'call', at };
  }

  private arguments(): void {
    if (!this.is('(')) {
      this.syntaxError("'(' expected", this.token.start);
      return;
    }
    this.next();
    if (!this.is(')')) {
      this.expression();
      while (this.is(',')) {
        this.next();
        this.expression();
      }
    }
    this.accept(')', "')' or ',' expected");
  }

  /** What follows `new`. */
  private creation(newAt: number): Node {
    this.annotations();
    if (PRIMITIVES.has(this.token.kind)) {
      this.next();
      return this.arrayCreation(newAt);
    }
    this.qualifiedName();
    const outer = this.mode;
    this.selectType();
    let diamond = false, argsAt = -1;
    const args = () => {
      if (!this.is('<')) return;
      argsAt = this.token.start;
      this.typeArguments(true);
      diamond = (this.mode & DIAMOND) !== 0;
    };
    args();
    while (this.is('.')) {
      if (diamond) this.illegal();
      this.next();
      this.name();
      args();
    }
    this.mode = outer;
    if (this.is('[') || this.is('@')) {
      const t = this.arrayCreation(newAt);
      if (diamond) return this.syntaxError("cannot create array with '<>'", argsAt);
      return t;
    }
    if (this.is('(')) return this.objectCreation(newAt);
    this.reach(this.token.start);
    this.errorAt("'(' or '[' expected", this.token.start);
    return { tag: 'error', at: newAt };
  }

  private innerCreation(newAt: number): Node {
    this.annotations();
    this.name();
    if (this.is('<')) {
      const outer = this.mode;
      this.typeArguments(true);
      this.mode = outer;
    }
    return this.objectCreation(newAt);
  }

  private objectCreation(newAt: number): Node {
    this.arguments();
    if (this.is('{')) {
      this.saved(() => this.classBody('', 'class'));
    }
    return { tag: 'new', at: newAt };
  }

  private arrayCreation(newAt: number): Node {
    this.annotations();
    this.accept('[');
    if (this.is(']')) {
      this.next();
      this.brackets({ tag: 'other', at: newAt });
      if (this.is('{')) {
        this.arrayInitializer();
        return { tag: 'other', at: newAt };
      }
      return this.syntaxError('array dimension missing', this.token.start);
    }
    this.expression();
    this.accept(']');
    while (this.is('[') || this.is('@')) {
      this.annotations();
      this.next();
      if (this.is(']')) {
        this.next();
        this.brackets({ tag: 'other', at: newAt });
      } else {
        this.expression();
        this.accept(']');
      }
    }
    if (this.is('{')) {
      const at = this.token.start;
      this.arrayInitializer();
      return this.syntaxError('array creation with both dimension expression and initialization is illegal', at);
    }
    return { tag: 'other', at: newAt };
  }

  private arrayInitializer(): void {
    this.accept('{');
    if (this.is(',')) this.next();
    else if (!this.is('}')) {
      this.initializer();
      while (this.is(',')) {
        this.next();
        if (this.is('}')) break;
        this.initializer();
      }
    }
    this.accept('}');
  }

  private initializer(): void {
    if (this.is('{')) this.arrayInitializer();
    else this.expression();
  }

  /** Read a class body or block inside an expression, whose own modes don't matter to it. */
  private saved(read: () => void): void {
    const { mode, lastMode } = this;
    read();
    this.mode = mode;
    this.lastMode = lastMode;
  }

  private lambda(parens: boolean, typed: boolean): Node {
    const at = this.token.start;
    if (typed) {
      const kinds = this.parameters('lambda');
      const mixed = kinds.has('var') && kinds.has('implicit') ? "'var' and implicitly-typed" : kinds.has('var') && kinds.has('typed') ? "'var' and explicitly-typed"
        : kinds.has('implicit') && kinds.has('typed') ? 'implicitly-typed and explicitly-typed' : undefined;
      if (mixed) this.log(`invalid lambda parameter declaration\n  (cannot mix ${mixed} parameters)`, at);
    } else {
      if (parens) this.accept('(');
      if (!this.is(')') && !this.is('->')) {
        this.name();
        while (this.is(',')) {
          this.next();
          this.name();
        }
      }
      if (parens) this.accept(')');
    }
    this.accept('->');
    if (this.is('{')) this.saved(() => this.block());
    else this.expression();
    return { tag: 'other', at };
  }

  /** What `(` begins: a cast, a lambda's parameters (with types or without), or an expression in parentheses. */
  private parentheses(): 'cast' | 'parens' | 'lambda' | 'typed lambda' {
    let depth = 0;
    let type = false;
    let otherwise: 'parens' | 'lambda' = 'parens';
    for (let n = 0; ; n++) {
      const k = this.peek(n);
      if (k === ',') type = true;
      else if (k === 'extends' || k === 'super' || k === '.' || k === '&') continue;
      else if (k === '?') {
        if (this.follows(n, 'extends') || this.follows(n, 'super')) type = true;
      } else if (PRIMITIVES.has(k) || k === 'void') {
        if (this.follows(n, ')')) return 'cast';
        if (this.follows(n, NAMES)) return 'typed lambda';
      } else if (k === '(') {
        if (n !== 0) return 'parens';
        if (this.follows(n, ')')) return 'typed lambda';
      } else if (k === ')') {
        if (type) return 'cast';
        const after = this.peek(n + 1);
        return after === '!' || after === '~' || after === '(' || after === 'this' || after === 'super' || after === 'LITERAL' || after === 'new' || after === 'switch'
          || after === 'void' || NAMES.has(after) || PRIMITIVES.has(after) ? 'cast' : otherwise;
      } else if (NAMES.has(k)) {
        if (this.follows(n, NAMES)) return 'typed lambda';
        if (this.follows(n, ')', '->')) return this.mode & NO_LAMBDA ? 'parens' : 'lambda';
        if (depth === 0 && this.follows(n, ',')) otherwise = 'lambda';
        type = false;
      } else if (k === 'final' || k === '...') return 'typed lambda';
      else if (k === '@') {
        type = true;
        n = this.pastAnnotation(n);
      } else if (k === '[') {
        if (this.follows(n, ']', NAMES)) return 'typed lambda';
        if (this.follows(n, ']', ')') || this.follows(n, ']', '&')) return 'cast';
        if (!this.follows(n, ']')) return 'parens';
        type = true;
        n++;
      } else if (k === '<') depth++;
      else if (k === '>' || k === '>>' || k === '>>>') {
        depth -= k.length;
        if (depth === 0) {
          if (this.follows(n, ')') || this.follows(n, '&')) return 'cast';
          if (this.follows(n, NAMES, ',') || this.follows(n, NAMES, ')', '->') || this.follows(n, '...')) return 'typed lambda';
          type = true;
        } else if (depth < 0) return 'parens';
      } else return otherwise;
    }
  }

  /** The index (from the current token) of the last token of the annotation at `n`. */
  private pastAnnotation(n: number): number {
    n++;
    while (this.follows(n, '.')) n += 2;
    if (this.follows(n, '(')) {
      n++;
      for (let depth = 0; ; n++) {
        const k = this.peek(n);
        if (k === 'EOF') return n;
        if (k === '(') depth++;
        else if (k === ')' && --depth === 0) return n;
      }
    }
    return n;
  }

  // ── Statements ──

  private block(): void {
    this.accept('{');
    this.statements();
    while (this.is('case') || this.is('default')) {
      this.syntaxError(`orphaned ${this.token.kind}`, this.token.start);
      this.switchGroups();
    }
    this.accept('}');
  }

  private statements(): void {
    for (;;) {
      if (!this.statement()) return;
      if (this.token.start === this.lastSkip) return;
      if (this.token.start <= this.reached) {
        this.skip({ members: true, names: true, statements: true });
        this.lastSkip = this.token.start;
      }
    }
  }

  /** One statement, or undefined where none can start (the block's end, a case). */
  private statement(): Statement | undefined {
    const at = this.token.start;
    switch (this.token.kind) {
      case '}': case 'case': case 'default': case 'EOF': return undefined;
      case '{': case 'if': case 'for': case 'while': case 'do': case 'try': case 'switch': case 'synchronized': case 'return': case 'throw': case 'break':
      case 'continue': case ';': case 'else': case 'finally': case 'catch': case 'assert':
        return this.simpleStatement();
      case '@': case 'final': {
        const modifiers = this.modifiers();
        if (this.startsType()) return this.typeDeclaration(modifiers, true);
        return this.localVariables(this.type(true));
      }
      case 'abstract': case 'strictfp': return this.typeDeclaration(this.modifiers(), true);
      case 'interface': case 'class': case 'enum': return this.typeDeclaration(this.modifiers(), true);
    }
    if (this.isWord('yield') && this.isYield()) {
      this.next();
      this.expression();
      this.accept(';');
      return { tag: 'other', at };
    }
    if (this.startsSealed()) {
      this.log('sealed or non-sealed local classes are not allowed', at);
      return this.typeDeclaration(this.modifiers(), true);
    }
    if (this.startsRecord()) return this.typeDeclaration([], true);
    const t = this.term(EXPR | TYPE);
    if (this.is(':') && t.tag === 'name') {
      this.next();
      this.body();
      return { tag: 'other', at };
    }
    if (this.wasType() && NAMES.has(this.token.kind)) return this.localVariables(t);
    this.expressionStatement(t);
    this.accept(';');
    return { tag: 'expression', at };
  }

  /** `yield value;`, rather than an expression that begins with a variable or method called yield. */
  private isYield(): boolean {
    const k = this.peek(1);
    if (k === '+' || k === '-' || k === 'LITERAL' || k === 'IDENT' || k === '_' || k === 'new' || k === 'switch' || k === 'this' || k === 'super' || k === ';' || k === 'void' || PRIMITIVES.has(k)) return true;
    if (k === '!' || k === '~') return this.peek(2) !== ';';
    if (k === '++' || k === '--') return this.peek(2) !== ';';
    if (k !== '(') return false;
    let n = 2, depth = 1, comma = false, generic = false;
    for (; this.peek(n) !== 'EOF' && depth !== 0; n++) {
      const x = this.peek(n);
      if (x === '(') depth++;
      else if (x === ')') depth--;
      else if (x === ',' && depth === 1 && !generic) comma = true;
      else if (x === '<') generic = true;
      else if (x === '>') generic = false;
    }
    return !comma || this.peek(n) === '->';
  }

  private expressionStatement(t: Node): void {
    if (t.tag !== 'call' && t.tag !== 'new' && t.tag !== 'assign' && t.tag !== 'incDec' && t.tag !== 'error') this.log('not a statement', t.at);
  }

  private localVariables(type?: Node): Statement {
    const at = this.token.start;
    const init = this.declarators(type, false, true);
    this.accept(';');
    return { tag: 'variable', at, init };
  }

  /** The variables after a type; true if the first one has an initializer. */
  private declarators(type: Node | undefined, needInit: boolean, local: boolean): boolean {
    const at = this.token.start;
    const name = this.name();
    return this.declaratorsRest(type, needInit, local, { name, at });
  }

  private declaratorsRest(type: Node | undefined, needInit: boolean, local: boolean, first?: { name: string; at: number }): boolean {
    const isVar = local && type?.tag === 'name' && type.name === 'var';
    const array = this.is('[');
    const values = this.is('=') && this.peek(1) === '{';
    const init = this.declaratorRest(type, needInit, isVar);
    if (isVar && values && !array && first && !this.is(',')) this.log(`cannot infer type for local variable ${first.name}\n  (array initializer needs an explicit target-type)`, first.at);
    while (this.is(',')) {
      if (isVar) this.errorAt("'var' is not allowed in a compound declaration", type!.at);
      this.next();
      this.name();
      this.declaratorRest(type, needInit, false);
    }
    return init;
  }

  private declaratorRest(type: Node | undefined, needInit: boolean, isVar: boolean): boolean {
    const array = this.is('[');
    this.brackets({ tag: 'other', at: this.token.start });
    const init = this.is('=');
    if (init) {
      this.next();

      this.initializer();
    } else if (needInit) {
      this.syntaxError('= expected', this.token.start);
    }
    if (isVar && array) this.errorAt("'var' is not allowed as an element type of an array", type!.at);
    return init;
  }

  /** A statement as another's body. */
  private body(): Statement {
    const at = this.token.start;
    const s = this.statement();
    if (!s) {
      this.syntaxError('illegal start of statement', at);
      return { tag: 'expression', at };
    }
    if (s.tag === 'class') this.log('class, interface or enum declaration not allowed here', s.at);
    else if (s.tag === 'variable') this.log('variable declaration not allowed here', s.at);
    else return s;
    return { tag: 'expression', at: s.at };
  }

  private condition(): void {
    this.accept('(');
    this.expression();
    this.accept(')');
  }

  private simpleStatement(): Statement {
    const at = this.token.start;
    const { kind } = this.token;
    const other: Statement = { tag: 'other', at };
    switch (kind) {
      case '{':
        this.block();
        return { tag: 'block', at };
      case 'if':
        this.next();
        this.condition();
        this.body();
        if (this.is('else')) {
          this.next();
          this.body();
        }
        return other;
      case 'for':
        this.next();
        this.accept('(');
        this.forHead();
        this.accept(')');
        this.body();
        return other;
      case 'while':
        this.next();
        this.condition();
        this.body();
        return other;
      case 'do':
        this.next();
        this.body();
        this.accept('while');
        this.condition();
        this.accept(';');
        return other;
      case 'try': {
        this.next();
        const resources = this.is('(');
        if (resources) {
          this.next();
          this.resources();
          this.accept(')');
        }
        this.block();
        if (this.is('catch') || this.is('finally')) {
          while (this.is('catch')) this.catchClause();
          if (this.is('finally')) {
            this.next();
            this.block();
          }
        } else if (!resources) {
          this.log("'try' without 'catch', 'finally' or resource declarations", at);
        }
        return other;
      }
      case 'switch':
        this.next();
        this.condition();
        this.accept('{');
        this.switchGroups(at);
        this.accept('}');
        return other;
      case 'synchronized':
        this.next();
        this.condition();
        this.block();
        return other;
      case 'return':
        this.next();
        if (!this.is(';')) this.expression();
        this.accept(';');
        return other;
      case 'throw':
        this.next();
        this.expression();
        this.accept(';');
        return { tag: 'throw', at };
      case 'break': case 'continue':
        this.next();
        if (NAMES.has(this.token.kind)) this.name();
        this.accept(';');
        return other;
      case ';':
        this.next();
        return other;
      case 'assert':
        this.next();
        this.expression();
        if (this.is(':')) {
          this.next();
          this.expression();
        }
        this.accept(';');
        return other;
      case 'else': return this.without("'else' without 'if'", () => { this.next(); this.body(); });
      case 'finally': return this.without("'finally' without 'try'", () => { this.next(); this.body(); });
      default: return this.without("'catch' without 'try'", () => this.catchClause());
    }
  }

  /** The rest of a statement whose beginning is missing: read, then reported. */
  private without(message: string, read: () => void): Statement {
    const at = this.token.start;
    const last = this.lastError;
    read();
    this.lastError = last;
    this.syntaxError(message, at);
    return { tag: 'expression', at };
  }

  private forHead(): void {
    let each = false;
    if (!this.is(';')) {
      const at = this.token.start;
      if (this.is('final') || this.is('@')) {
        this.finalOnly();
        each = this.loopVariables(this.type(true));
      } else {
        const t = this.term(EXPR | TYPE);
        if (this.wasType() && NAMES.has(this.token.kind)) each = this.loopVariables(t);
        else if (this.wasType() && this.is(':')) {
          this.log('bad initializer for for-loop', at);
          each = true;
        } else this.expressionStatements(t);
      }
    }
    if (each) {
      this.accept(':');
      this.expression();
      return;
    }
    this.accept(';');
    if (!this.is(';')) this.expression();
    this.accept(';');
    if (!this.is(')')) this.expressionStatements(this.expression());
  }

  /** A for's variables; true for the one of a for-each. */
  private loopVariables(type: Node): boolean {
    this.name();
    const init = this.is('=') || this.is('[');
    const from = this.i;
    this.declaratorsRest(type, false, true);
    // `for (int x : xs)`: one variable, without a value.
    return this.is(':') && (!init || this.tokens.slice(from, this.i).every(t => t.kind !== '=')) && !this.tokens.slice(from, this.i).some(t => t.kind === ',');
  }

  private expressionStatements(first: Node): void {
    this.expressionStatement(first);
    while (this.is(',')) {
      this.next();
      this.expressionStatement(this.expression());
    }
  }

  private resources(): void {
    for (;;) {
      if (this.is('final') || this.is('@')) {
        this.finalOnly();
        this.type(true);
        this.name();
        this.declaratorRest(undefined, true, false);
      } else {
        const t = this.term(EXPR | TYPE);
        if (this.wasType() && NAMES.has(this.token.kind)) {
          this.name();
          this.declaratorRest(t, true, false);
        } else if (t.tag !== 'name' && t.tag !== 'select') {
          this.log('the try-with-resources resource must either be a variable declaration or an expression denoting a reference to a final or effectively final variable', t.at);
        }
      }
      if (!this.is(';')) return;
      this.next();
      if (this.is(')')) return;
    }
  }

  private catchClause(): void {
    this.accept('catch');
    this.accept('(');
    this.finalOnly();
    if (PRIMITIVES.has(this.token.kind) && this.peek(1) !== '[') this.later.push({ message: `unexpected type\n  required: class\n  found:    ${this.token.kind}`, at: this.token.start });
    this.type();
    while (this.is('|')) {
      this.next();
      this.type();
    }
    this.variableName();
    this.accept(')');
    this.block();
  }

  private variableName(): Node {
    const name = this.qualifiedName();
    this.brackets({ tag: 'other', at: this.token.start });
    return name;
  }

  private switchGroups(at?: number): void {
    const kinds = new Set<string>();
    for (;;) {
      const { kind, start } = this.token;
      if (kind === 'case' || kind === 'default') {
        const k = this.switchCase();
        if (kinds.size === 1 && !kinds.has(k) && at !== undefined) this.later.push({ message: 'different case kinds used in the switch', at: start });
        kinds.add(k);
      } else if (kind === '}' || kind === 'EOF') return;
      else {
        this.next();
        this.syntaxError("case, default, or '}' expected", start);
      }
    }
  }

  private switchCase(): 'arrow' | 'colon' {
    this.caseLabels();
    if (this.is('->')) {
      this.next();
      const s = this.body();
      if (s.tag !== 'expression' && s.tag !== 'block' && s.tag !== 'throw') {
        this.log('unexpected statement in case, expected is an expression, a block or a throw statement', s.at);
      }
      return 'arrow';
    }
    this.accept(':', ': or -> expected');
    this.statements();
    return 'colon';
  }

  private caseLabels(): void {
    let isPattern = false;
    if (this.is('default')) this.next();
    else {
      this.accept('case');
      let afterNull = false;
      for (;;) {
        if (this.is('default')) {
          this.next();
          if (!afterNull) this.errorAt('default label not allowed here', this.token.start);
        } else {
          const at = this.token.start;
          isPattern = this.is('final') || this.is('@') || this.isPattern();
          // `case null, String s`, which java-parser doesn't read either.
          if (afterNull) this.later.push({ message: 'invalid case label combination', at });
          afterNull = this.token.text === 'null';
          if (isPattern) this.pattern();
          else this.term(EXPR | NO_LAMBDA);
        }
        if (!this.is(',')) break;
        this.next();
      }
    }
    if (this.isWord('when')) {
      if (!isPattern) this.later.push({ message: 'guards are only allowed for case with a pattern', at: this.token.start });
      this.next();
      this.term(EXPR | NO_LAMBDA);
    }
  }

  /** Is a case's label a pattern (`Circle c`, `Point(int x, int y)`)? */
  private isPattern(): boolean {
    let generic = 0, parens = 0;
    let result = false;
    for (let n = 0; ; n++) {
      const k = this.peek(n);
      if (PRIMITIVES.has(k) || k === 'void' || NAMES.has(k)) {
        if (generic === 0 && this.follows(n, NAMES)) {
          if (parens === 0) return true;
          result = true;
        } else if (generic === 0 && parens === 0 && (this.follows(n, '->') || this.follows(n, ','))) return false;
      } else if (k === '.' || k === '?' || k === 'extends' || k === 'super' || k === ',') continue;
      else if (k === '<') generic++;
      else if (k === '>' || k === '>>' || k === '>>>') {
        generic -= k.length;
        // Type arguments, then a name or a record's components: `List<?> l`, `Box<String>(var s)`.
        if (generic === 0 && this.peek(n + 1) !== '.') return this.follows(n, NAMES) || this.follows(n, '(');
        if (generic < 0) return result;
      } else if (k === '@') n = this.pastAnnotation(n);
      else if (k === '[') {
        if (this.follows(n, ']', NAMES)) return true;
        if (!this.follows(n, ']')) return result;
        n++;
      } else if (k === '(') {
        if (this.peek(n + 1) === ')') return !(parens !== 0 && this.peek(n + 2) === '->');
        parens++;
      } else if (k === ')') parens--;
      else if (k === '->') return parens > 0 ? false : result;
      else if (k === 'final') { if (parens > 0) return true; return result; } else return result;
    }
  }

  private switchExpression(): Node {
    const at = this.token.start;
    this.next();
    this.condition();
    this.accept('{');
    const kinds = new Set<string>();
    for (;;) {
      const { kind, start } = this.token;
      if (kind === 'case' || kind === 'default') {
        this.caseLabels();
        const arrow = this.is('->');
        if (arrow) {
          this.next();
          if (this.is('throw') || this.is('{')) this.saved(() => void this.simpleStatement());
          else {
            this.expression();
            this.accept(';');
          }
        } else {
          this.accept(':', ': or -> expected');
          this.saved(() => this.statements());
        }
        const k = arrow ? 'arrow' : 'colon';
        if (kinds.size === 1 && !kinds.has(k)) this.later.push({ message: 'different case kinds used in the switch', at: start });
        kinds.add(k);
      } else if (kind === '}' || kind === 'EOF') {
        this.accept('}');
        return { tag: 'other', at };
      } else {
        this.next();
        this.syntaxError("case, default, or '}' expected", start);
      }
    }
  }

  // ── Declarations ──

  /** Annotations, if any: where the first one is. */
  private annotations(): number {
    const at = this.token.start;
    while (this.is('@') && this.peek(1) !== 'interface') {
      this.next();
      this.annotation();
    }
    return at;
  }

  /** What follows an annotation's `@`. */
  private annotation(): void {
    this.qualifiedName();
    if (!this.is('(')) return;
    this.next();
    if (!this.is(')')) {
      for (;;) {
        this.annotationArgument();
        if (!this.is(',')) break;
        this.next();
      }
    }
    this.accept(')', "')' or ',' expected");
  }

  private annotationArgument(): void {
    if (NAMES.has(this.token.kind) && this.peek(1) === '=') {
      this.next();
      this.next();
    }
    this.annotationValue();
  }

  private annotationValue(): void {
    if (this.is('@')) {
      this.next();
      this.annotation();
    } else if (this.is('{')) {
      this.next();
      if (this.is(',')) this.next();
      else if (!this.is('}')) {
        this.annotationValue();
        while (this.is(',')) {
          this.next();
          if (this.is('}')) break;
          this.annotationValue();
        }
      }
      this.accept('}');
    } else {
      const { mode, lastMode } = this;
      this.mode = EXPR;
      this.conditional();
      this.mode = mode;
      this.lastMode = lastMode;
    }
  }

  private modifiers(): Modifier[] {
    const found: Modifier[] = [];
    for (;;) {
      const { kind, start } = this.token;
      let word: Modifier | undefined;
      if (MODIFIERS.has(kind)) word = kind as Modifier;
      else if (kind === '@') {
        if (this.peek(1) === 'interface') {
          this.next();
          return found;
        }
        this.next();
        this.annotation();
        continue;
      } else if (kind === 'ERROR') {
        // javac passes over the token after it too.
        this.next();
        this.next();
        continue;
      } else if (this.startsSealed()) {
        word = this.token.text === 'sealed' ? 'sealed' : 'non-sealed';
        if (word === 'non-sealed') {
          this.next();
          this.next();
        }
      }
      if (word === undefined) return found;
      if (found.includes(word)) this.log('repeated modifier', start);
      found.push(word);
      this.next();
    }
  }

  /** `final` and annotations: all a parameter or pattern takes. */
  private finalOnly(): void {
    const other = this.modifiers().find(m => m !== 'final');
    if (other) this.log(`modifier ${other} not allowed here`, this.token.start);
  }

  private startsSealed(): boolean {
    const nonSealed = this.isWord('non') && this.peek(1) === '-' && this.tokens[this.i + 2]?.text === 'sealed';
    if (!nonSealed && !this.isWord('sealed')) return false;
    const k = this.peek(nonSealed ? 3 : 1);
    return k === 'class' || k === 'interface' || k === 'abstract' || k === 'enum' || k === '@' || MODIFIERS.has(k)
      || (k === 'IDENT' && ['record', 'sealed', 'non'].includes(this.tokens[this.i + (nonSealed ? 3 : 1)].text));
  }

  private startsRecord(): boolean {
    return this.isWord('record') && this.peek(1) === 'IDENT';
  }

  private startsType(): boolean {
    return this.is('class') || this.is('interface') || this.is('enum') || this.startsRecord();
  }

  private compilationUnit(): void {
    let first = true;
    if (this.is('@') && this.peek(1) !== 'interface') {
      // A package's annotations, or the first class's: either way, modifiers.
    }
    if (this.is('package')) {
      this.next();
      this.qualifiedName();
      this.accept(';');
    }
    while (!this.is('EOF')) {
      if (this.token.start <= this.reached) {
        this.skip({ imports: first });
        if (this.is('EOF')) break;
      }
      if (this.is('import') && first) {
        this.importDeclaration();
        continue;
      }
      if (this.is(';')) {
        this.next();
        continue;
      }
      const modifiers = this.modifiers();
      if (!this.startsType() && this.startsUnnamedMember()) {
        if (!this.unnamedClass) this.log('unnamed classes are a preview feature and are disabled by default.\n  (use --enable-preview to enable unnamed classes)', this.token.start);
        this.unnamedClass = true;
        this.unnamedMember();
      } else {
        this.typeDeclaration(modifiers, false, false);
      }
      first = false;
    }
  }

  private importDeclaration(): void {
    this.next();
    if (this.is('static')) this.next();
    this.name();
    do {
      this.accept('.');
      if (this.is('*')) {
        this.next();
        break;
      }
      this.name();
    } while (this.is('.'));
    this.accept(';');
  }

  /** Does a method or field begin here, outside every class? Read it, to see. */
  private startsUnnamedMember(): boolean {
    const { i, token, previous, scanned, lastError, reached, lastSkip, mode, lastMode } = this;
    const tokens = [...this.tokens];
    this.speculating = true;
    const found = this.unnamedMember();
    this.speculating = false;
    this.tokens.splice(0, this.tokens.length, ...tokens);
    Object.assign(this, { i, token, previous, scanned, lastError, reached, lastSkip, mode, lastMode });
    return found;
  }

  private unnamedMember(): boolean {
    this.typeParameters();
    let type: Node | undefined;
    const isVoid = this.is('void');
    if (isVoid) this.next();
    else type = this.type();
    if (!this.is('IDENT')) return false;
    this.next();
    if (this.is('(')) {
      this.methodRest(isVoid);
      return true;
    }
    if (isVoid || !(this.is('=') || this.is(';'))) return false;
    this.declaratorsRest(type, false, false);
    this.accept(';');
    return true;
  }

  private declare(place: Place, modifiers: Modifier[], at: number): void {
    if (!this.speculating) this.declarations.push({ place, modifiers, at });
  }

  private typeDeclaration(modifiers: Modifier[], local: boolean, nested = true): Statement {
    const at = this.token.start;
    const kind = this.token.kind;
    const annotation = this.previous.kind === '@' && kind === 'interface';
    const note = (of: Place['of']) => {
      if (!local) this.declare({ kind: 'type', of, nested }, modifiers, at);
    };
    if (kind === 'class') {
      this.next();
      note('class');
      const name = this.typeName();
      this.typeParameters();
      if (this.is('extends')) {
        this.next();
        this.type();
      }
      if (this.is('implements')) {
        this.next();
        this.typeList();
      }
      this.permits();
      this.classBody(name, 'class');
    } else if (this.startsRecord()) {
      this.next();
      note('record');
      const name = this.typeName();
      this.typeParameters();
      this.parameters('record');
      if (this.is('implements')) {
        this.next();
        this.typeList();
      }
      this.classBody(name, 'record');
    } else if (kind === 'interface') {
      this.next();
      note(annotation ? 'annotation' : 'interface');
      const name = this.typeName();
      this.typeParameters();
      if (this.is('extends')) {
        this.next();
        this.typeList();
      }
      this.permits();
      this.classBody(name, annotation ? 'annotation' : 'interface');
    } else if (kind === 'enum') {
      this.next();
      note('enum');
      const name = this.typeName();
      if (this.is('implements')) {
        this.next();
        this.typeList();
      }
      this.enumBody(name);
    } else {
      if (this.isWord('record')) this.syntaxError('record header expected', at);
      else {
        if (NAMES.has(kind)) {
          this.name();
          this.reach(this.token.start);
        }
        this.syntaxError('class, interface, enum, or record expected', at);
      }
      return { tag: 'expression', at };
    }
    return { tag: 'class', at };
  }

  private permits(): void {
    if (!this.isWord('permits')) return;
    this.next();
    this.typeList();
  }

  private classBody(name: string, owner: Place['of']): void {
    this.accept('{');
    if (this.token.start <= this.reached) {
      this.skip({ members: true });
      if (!this.is('{')) return;
      this.next();
    }
    while (!this.is('}') && !this.is('EOF')) {
      this.member(name, owner);
      if (this.token.start <= this.reached) this.skip({ members: true, names: true });
    }
    this.accept('}');
  }

  private member(className: string, owner: Place['of']): void {
    if (this.is(';')) return this.next();
    const modifiers = this.modifiers();
    if (this.startsType()) return void this.typeDeclaration(modifiers, false);
    if (this.is('{') && modifiers.every(m => m === 'static')) {
      if (owner === 'interface' || owner === 'annotation') this.log('initializers not allowed in interfaces', this.token.start);
      else if (owner === 'record' && !modifiers.length) this.log('instance initializers not allowed in records', this.token.start);
      return this.block();
    }
    const isInterface = owner === 'interface' || owner === 'annotation';
    const generic = this.is('<');
    this.typeParameters();
    this.annotations();
    const at = this.token.start;
    const { text } = this.token;
    const isVoid = this.is('void');
    let type: Node | undefined;
    if (isVoid) this.next();
    else type = this.type();
    const note = (kind: Place['kind'], place: number) => this.declare({ kind, of: owner, nested: true }, modifiers, place);
    if (((this.is('(') && !isInterface) || (this.is('{') && owner === 'record')) && type?.tag === 'name') {
      if (text !== className) this.log('invalid method declaration; return type required', at);
      else note('constructor', at);
      if (this.is('{')) return this.block();
      return this.methodRest(true);
    }
    const nameAt = this.token.start;
    this.name();
    if (this.is('(')) {
      note('method', nameAt);
      return this.methodRest(isVoid);
    }
    if (!isVoid && !generic) {
      note('field', nameAt);
      this.declaratorsRest(type, isInterface, false);
      this.accept(';');
      if (owner === 'record' && !modifiers.includes('static')) {
        this.syntaxError('field declaration must be static\n  (consider replacing field with record component)', nameAt);
      }
      return;
    }
    this.syntaxError("'(' expected", this.token.start);
  }

  private methodRest(isVoid: boolean): void {
    this.parameters('method');
    if (!isVoid) this.brackets({ tag: 'other', at: this.token.start });
    if (this.is('throws')) {
      this.next();
      this.annotations();
      this.qualifiedName();
      while (this.is(',')) {
        this.next();
        this.qualifiedName();
      }
    }
    if (this.is('{')) return this.block();
    if (this.is('default')) {
      this.next();
      this.annotationValue();
    }
    this.accept(';');
    if (this.token.start <= this.reached) {
      this.skip({ members: true });
      if (this.is('{')) this.block();
    }
  }

  /** `(…)` declaring parameters: how a lambda's are, with a type, `var` or a name alone. */
  private parameters(of: 'method' | 'lambda' | 'record'): Set<ParameterKind> {
    const kinds = new Set<ParameterKind>();
    this.accept('(');
    if (!this.is(')')) {
      for (;;) {
        kinds.add(this.parameter(of));
        if (!this.is(',')) break;
        this.next();
      }
    }
    if (this.is(')')) this.next();
    else {
      this.reach(this.token.start);
      this.errorAt("',', ')', or '[' expected", this.previous.end);
    }
    return kinds;
  }

  private parameter(of: 'method' | 'lambda' | 'record'): ParameterKind {
    if (of === 'record') {
      if (this.modifiers().length) this.log('record components cannot have modifiers', this.token.start);
    } else this.finalOnly();
    const type = this.type(of === 'lambda');
    const kind = type.tag === 'name' && type.name === 'var' ? 'var' : 'typed';
    if (this.is('...')) this.next();
    if (this.is('this') && of === 'method') this.next();
    else if (of === 'lambda' && !NAMES.has(this.token.kind)) return 'implicit';
    else if (this.variableName().tag === 'select' && of === 'method') this.log('wrong receiver parameter name', this.token.start);
    return kind;
  }

  private enumBody(name: string): void {
    this.accept('{');
    let semicolon = false, misplaced = false, wrong = false;
    if (this.is(',')) {
      this.next();
      if (this.is(';')) {
        semicolon = true;
        this.next();
      } else if (!this.is('}')) {
        this.errorAt("'}' or ';' expected", this.previous.end);
        wrong = true;
      }
    }
    while (!this.is('}') && !this.is('EOF')) {
      if (this.is(';')) {
        this.next();
        semicolon = true;
        if (this.is('}') || this.is('EOF')) break;
      }
      const constant = this.isEnumConstant(name) ?? !semicolon;
      if (constant) {
        wrong = false;
        if (semicolon && !misplaced) {
          this.errorAt('enum constant not expected here', this.token.start);
          misplaced = true;
        }
        this.enumConstant();
        if (this.token.start <= this.reached) this.skip({ members: true, names: true });
        else if (this.is(',')) this.next();
        else if (!this.is('}') && !this.is(';') && !this.is('EOF')) {
          this.reach(this.token.start);
          this.errorAt("',', '}', or ';' expected", this.previous.end);
          wrong = true;
        }
      } else {
        if (!semicolon && !misplaced && !wrong) {
          this.errorAt('enum constant expected here', this.token.start);
          misplaced = true;
        }
        wrong = false;
        this.member(name, 'enum');
        if (this.token.start <= this.reached) this.skip({ members: true, names: true });
      }
    }
    this.accept('}');
  }

  /** Is an enum's next item a constant? Undefined where only the `;` before it tells. */
  private isEnumConstant(name: string): boolean | undefined {
    const { kind, text } = this.token;
    if (kind === 'IDENT' && text === name && this.peek(1) === '(') return false;
    if (kind === 'IDENT' && this.startsRecord()) return false;
    if (kind === 'IDENT' || kind === '_') {
      const k = this.peek(1);
      if (k === '(' || k === '{' || k === ',' || k === ';') return true;
      return undefined;
    }
    return kind === '@' || kind === '<' ? undefined : false;
  }

  private enumConstant(): void {
    this.annotations();
    if (this.is('<')) this.typeArguments(false);
    this.name();
    if (this.is('(')) this.arguments();
    if (this.is('{')) this.classBody('', 'class');
  }
}

function shown(kind: Kind): string {
  return kind === 'IDENT' ? '<identifier>' : QUOTED.has(kind) ? `'${kind}'` : kind;
}
