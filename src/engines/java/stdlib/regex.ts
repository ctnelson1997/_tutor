/**
 * Java regular expressions (java.util.regex) on JavaScript's RegExp, for
 * String.split, matches, replaceAll and replaceFirst, Scanner's (#20), and
 * Pattern and Matcher (matcher.ts, #118).
 *
 * `Translator` reads a pattern as Java's Pattern does and writes it as one
 * for JavaScript's `v` mode, which matches code points as Java does (#117: an
 * emoji is one `.`). So everything the two languages write or mean
 * differently is written out: `$` also matches before a final line break, `.`
 * stops at Java's line terminators, `\s`, `\w` and `(?i)` are about ASCII,
 * classes can be nested and intersected (`[a-z&&[^aeiou]]`), flags can change
 * inside a pattern, quantifiers can be possessive. A pattern Java refuses is
 * its PatternSyntaxException, with Java's description, index and message
 * (#66: `split("+")` is "Dangling meta character '+' near index 0"). What
 * JavaScript can't match the same way is an UnsupportedFeatureError: `\G`,
 * `\X`, Unicode blocks (`\p{InGreek}`), case-insensitive backreferences.
 */
import { UnsupportedFeatureError } from '../errors';
import { javaInt, javaString } from '../types';
import { StdlibError } from './context';

function unsupported(what: string): never {
  throw new UnsupportedFeatureError(`Regular expressions with ${what}`, 0);
}

/** PatternSyntaxException.getMessage(): the description, ` near index n`, the pattern, and a caret under the index when it is inside the pattern. */
export function patternSyntaxMessage(desc: string, pattern: string, index: number): string {
  const near = index >= 0 ? ` near index ${index}` : '';
  const caret = index >= 0 && index < pattern.length ? `\n${' '.repeat(index)}^` : '';
  return `${desc}${near}\n${pattern}${caret}`;
}

/** A PatternSyntaxException the stdlib raises, with the parts its getDescription(), getIndex() and getPattern() return. */
export class PatternSyntaxError extends StdlibError {
  readonly desc: string;
  readonly pattern: string;
  readonly index: number;
  constructor(desc: string, pattern: string, index: number) {
    super(`PatternSyntaxException: ${patternSyntaxMessage(desc, pattern, index)}`);
    this.desc = desc;
    this.pattern = pattern;
    this.index = index;
    this.details = { description: javaString(desc), index: javaInt(index), pattern: javaString(pattern) };
  }
}

/** What Java's Pattern refuses in a pattern, as it reports it (#66); undefined if Java compiles it. */
export function patternError(pattern: string): { desc: string; index: number } | undefined {
  try {
    compile(pattern);
  } catch (e) {
    if (e instanceof PatternSyntaxError) return { desc: e.desc, index: e.index };
    if (!(e instanceof UnsupportedFeatureError)) throw e;
  }
  return undefined;
}

/** A compiled pattern: the RegExp (global, v mode), its number of groups, each of which is JavaScript's group `g1`, `g2`, …, and the named ones' numbers. */
export interface JavaPattern {
  re: RegExp;
  groups: number;
  names: Map<string, number>;
  /** The flags it has: those given, and the pattern's own, `(?i)`. */
  flags: number;
  /** The same, saying where each group is; made when a Matcher needs it. */
  indexed?: { find: RegExp; whole: RegExp; start: RegExp };
}

const compiled = new Map<string, JavaPattern>();

/** A pattern compiled with Pattern's flags (none unless given). */
export function compile(pattern: string, flags = 0): JavaPattern {
  const key = flags ? `${flags}:${pattern}` : pattern;
  let result = compiled.get(key);
  if (!result) {
    if (flags & ~0x1ff) throw new StdlibError(`IllegalArgumentException: Unknown flag 0x${(flags >>> 0).toString(16)}`);
    const has = (bit: number) => (flags & bit) !== 0;
    if (has(1) || has(128) || has(256)) unsupported(`the flag Pattern.${has(1) ? 'UNIX_LINES' : has(128) ? 'CANON_EQ' : 'UNICODE_CHARACTER_CLASS'}`);
    result = new Translator(pattern, { i: has(2), m: has(8), s: has(32), x: has(4), u: has(64) }).pattern(has(16));
    if (compiled.size > 200) compiled.clear();
    compiled.set(key, result);
  }
  return result;
}

/** A Java regex as a JavaScript RegExp; `extraFlags` are added (g for a global search). */
export function javaRegex(pattern: string, extraFlags = ''): RegExp {
  return new RegExp(compile(pattern).re.source, `v${extraFlags}`);
}

/** Java's line terminators but \r\n, as members of a class. */
const TERMINATORS = '\\n\\r\\u{85}\\u{2028}\\u{2029}';
/** Before a final line break, or at the end: Java's $ and \Z (not between \r and \n). */
const END = `(?:$|(?=(?:\\r\\n|[${TERMINATORS}])$)(?<!\\r(?=\\n)))`;
/** (?m)'s $ and ^: before each line break or at the end, and after each but one that ends the text. */
const LINE_END = `(?:$|(?=[${TERMINATORS}])(?<!\\r(?=\\n)))`;
const LINE_START = `(?!$)(?:^|(?<=[${TERMINATORS}])(?<!\\r(?=\\n)))`;
const LINE_BREAK = `(?:\\r\\n|[\\n\\v\\f\\r\\u{85}\\u{2028}\\u{2029}])`;

/** The predefined classes, as classes. */
const CLASSES: Record<string, string> = {
  d: '\\d', D: '\\D', w: '\\w', W: '\\W',
  s: '[ \\t\\n\\v\\f\\r]', S: '[^ \\t\\n\\v\\f\\r]',
  h: '[ \\t\\u{a0}\\u{1680}\\u{180e}\\u{2000}-\\u{200a}\\u{202f}\\u{205f}\\u{3000}]', H: '[^ \\t\\u{a0}\\u{1680}\\u{180e}\\u{2000}-\\u{200a}\\u{202f}\\u{205f}\\u{3000}]',
  v: '[\\n\\v\\f\\r\\u{85}\\u{2028}\\u{2029}]', V: '[^\\n\\v\\f\\r\\u{85}\\u{2028}\\u{2029}]',
};
const PUNCTUATION = '\\u{21}-\\u{2f}\\u{3a}-\\u{40}\\u{5b}-\\u{60}\\u{7b}-\\u{7e}';
/** The POSIX classes (`\p{Alpha}`), ASCII only. */
const POSIX: Record<string, string> = {
  Lower: '[a-z]', Upper: '[A-Z]', ASCII: '[\\u{0}-\\u{7f}]', Alpha: '[a-zA-Z]', Digit: '[0-9]', Alnum: '[a-zA-Z0-9]', Punct: `[${PUNCTUATION}]`,
  Graph: `[a-zA-Z0-9${PUNCTUATION}]`, Print: '[\\u{20}-\\u{7e}]', Blank: '[ \\t]', Cntrl: '[\\u{0}-\\u{1f}\\u{7f}]', XDigit: '[0-9a-fA-F]', Space: '[ \\t\\n\\v\\f\\r]',
};
const CATEGORIES = new Set('L Lu Ll Lt Lm Lo LC M Mn Mc Me N Nd Nl No P Pc Pd Ps Pe Pi Pf Po S Sm Sc Sk So Z Zs Zl Zp C Cc Cf Co Cs Cn'.split(' '));
/** `\p{Is…}`'s binary properties, by Java's names without their underscores. */
const PROPERTIES: Record<string, string> = {
  ALPHABETIC: 'Alphabetic', LETTER: 'L', IDEOGRAPHIC: 'Ideographic', LOWERCASE: 'Lowercase', UPPERCASE: 'Uppercase', TITLECASE: 'Lt', WHITESPACE: 'White_Space', CONTROL: 'Cc',
  PUNCTUATION: 'P', HEXDIGIT: 'Hex_Digit', DIGIT: 'Nd', EMOJI: 'Emoji', EMOJIPRESENTATION: 'Emoji_Presentation', EMOJIMODIFIER: 'Emoji_Modifier', JOINCONTROL: 'Join_Control',
};
/** `\p{java…}`: Character's tests. */
const JAVA_TESTS: Record<string, string> = {
  LowerCase: '\\p{Lowercase}', UpperCase: '\\p{Uppercase}', TitleCase: '\\p{Lt}', Digit: '\\p{Nd}', Letter: '\\p{L}', LetterOrDigit: '[\\p{L}\\p{Nd}]', Alphabetic: '\\p{Alphabetic}',
  Ideographic: '\\p{Ideographic}', SpaceChar: '\\p{Z}', Whitespace: '[\\t-\\r\\u{1c}-\\u{1f}[\\p{Z}--[\\u{a0}\\u{2007}\\u{202f}]]]', Defined: '\\P{Cn}',
};

const isLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
/** A character as itself, in a pattern or a class: letters and digits as they are, others by number, as `v` mode refuses some of them bare. */
const literal = (c: number) => (isLetter(c) || (c >= 48 && c <= 57) ? String.fromCharCode(c) : `\\u{${c.toString(16)}}`);
const negate = (cls: string) => (cls.startsWith('\\p') ? `\\P${cls.slice(2)}` : cls.startsWith('\\P') ? `\\p${cls.slice(2)}` : `[^${cls}]`);

interface Flags { i: boolean; m: boolean; s: boolean; x: boolean; u: boolean }
const bits = (f: Flags) => (f.i ? 2 : 0) | (f.x ? 4 : 0) | (f.m ? 8 : 0) | (f.s ? 32 : 0) | (f.u ? 64 : 0);

class Translator {
  private readonly p: string;
  private i = 0;
  private groups = 0;
  private atomics = 0;
  private readonly names = new Map<string, number>();
  private flags: Flags;
  /** The flags at the end of the group read last. */
  private last: Flags;

  constructor(pattern: string, flags: Flags) {
    this.p = pattern;
    this.flags = this.last = flags;
  }

  /** The whole pattern; a `literal` one is just its characters. */
  pattern(literal: boolean): JavaPattern {
    if (literal) return { re: new RegExp([...this.p].map(c => this.character(c.codePointAt(0)!)).join(''), 'gv'), groups: 0, names: this.names, flags: 16 | bits(this.flags) };
    const source = this.alternatives();
    if (this.i < this.p.length) this.refuse("Unmatched closing ')'", this.i - 1);
    return { re: new RegExp(source, 'gv'), groups: this.groups, names: this.names, flags: bits(this.last) };
  }

  /** How much longer Java makes the pattern when it replaces \\Q…\\E by escapes, which its later indexes count. */
  private shift = 0;

  private refuse(desc: string, index: number): never {
    throw new PatternSyntaxError(desc, this.p, index + this.shift);
  }

  /** What is left to read starts with this? */
  private at(text: string): boolean {
    return this.p.startsWith(text, this.i);
  }

  private take(regex: RegExp): string {
    regex.lastIndex = this.i;
    const m = regex.exec(this.p);
    if (m) this.i += m[0].length;
    return m ? m[0] : '';
  }

  /** With (?x), the spaces and comments between the parts of a pattern. */
  private skipComments(): void {
    if (this.flags.x) this.take(/(?:[ \t\n\v\f\r]|#[^\n\r\u0085\u2028\u2029]*)+/y);
  }

  /** `a|b|c`, to the end or the `)` that closes it; flags changed in it end with it. */
  private alternatives(): string {
    const saved = this.flags;
    let out = '';
    for (;;) {
      this.skipComments();
      if (this.i >= this.p.length || this.at(')')) break;
      if (this.at('|')) {
        out += '|';
        this.i++;
        continue;
      }
      out += this.repeated();
    }
    this.last = this.flags;
    this.flags = saved;
    return out;
  }

  /** An atom and the quantifier after it. */
  private repeated(): string {
    const c = this.p[this.i];
    if (c === '*' || c === '+' || c === '?') this.refuse(`Dangling meta character '${c}'`, this.i);
    // A { with nothing before it repeats nothing.
    const { before = '', atom, assertion } = c === '{' ? { atom: '(?:)', assertion: false } : this.atom();
    this.skipComments();
    const quantifier = atom === undefined ? '' : this.quantifier();
    if (!quantifier) return before + (atom ?? '');
    const what = assertion ? `(?:${atom})` : atom;
    const mode = this.p[this.i];
    if (mode === '?') {
      this.i++;
      return `${before}${what}${quantifier}?`;
    }
    if (mode === '+') {
      this.i++;
      return before + this.atomic(`${what}${quantifier}`);
    }
    return `${before}${what}${quantifier}`;
  }

  /** What, once matched, isn't tried another way: a lookahead that captures it, then the same text. */
  private atomic(source: string): string {
    const name = `a${++this.atomics}`;
    return `(?:(?=(?<${name}>${source}))\\k<${name}>)`;
  }

  private quantifier(): string {
    const c = this.p[this.i];
    if (c === '*' || c === '+' || c === '?') {
      this.i++;
      return c;
    }
    if (c !== '{') return '';
    this.i++;
    // A count's digits; Java stops where one is past an int's range.
    const count = (): number | undefined => {
      const start = this.i;
      let value = 0;
      for (; /[0-9]/.test(this.p[this.i] ?? ''); this.i++) {
        value = value * 10 + Number(this.p[this.i]);
        if (value > 0x7fffffff) this.refuse('Illegal repetition range', this.i);
      }
      return this.i > start ? value : undefined;
    };
    const min = count();
    if (min === undefined) this.refuse('Illegal repetition', this.i);
    let max: number | undefined = min;
    if (this.at(',')) {
      this.i++;
      max = count();
    }
    if (!this.at('}')) this.refuse('Unclosed counted closure', this.i);
    if (max !== undefined && max < min) this.refuse('Illegal repetition range', this.i);
    this.i++;
    return max === min ? `{${min}}` : `{${min},${max ?? ''}}`;
  }

  /** One thing a quantifier repeats; `before` is what comes before it (all but the last character of \Q…\E), and an `assertion` takes parentheses to be repeated. No atom after flags. */
  private atom(): { before?: string; atom?: string; assertion?: boolean } {
    const c = this.p.codePointAt(this.i)!;
    switch (this.p[this.i]) {
      case '.':
        this.i++;
        return { atom: this.flags.s ? '[^]' : `[^${TERMINATORS}]` };
      case '^':
        this.i++;
        return { atom: this.flags.m ? LINE_START : '^', assertion: true };
      case '$':
        this.i++;
        return { atom: this.flags.m ? LINE_END : END, assertion: true };
      case '[': return { atom: this.characterClass() };
      case '(': return this.group();
      case '\\': return this.escape();
    }
    this.i += c > 0xffff ? 2 : 1;
    return { atom: this.character(c) };
  }

  /** The other cases of a character: of an ASCII letter with (?i), of any with (?iu). */
  private cases(c: number): number[] {
    if (!this.flags.i) return [];
    if (isLetter(c)) return [c ^ 32];
    if (!this.flags.u || c < 128) return [];
    const text = String.fromCodePoint(c);
    return [...new Set([text.toLowerCase(), text.toUpperCase()])].filter(t => t !== text && [...t].length === 1).map(t => t.codePointAt(0)!);
  }

  private character(c: number): string {
    const cases = this.cases(c);
    return cases.length ? `[${[c, ...cases].map(literal).join('')}]` : literal(c);
  }

  private group(): { atom?: string; assertion?: boolean } {
    const close = (source: string) => {
      if (!this.at(')')) this.refuse('Unclosed group', this.p.length);
      this.i++;
      return source;
    };
    const saved = this.flags;
    this.i++;
    if (!this.at('?')) {
      const n = ++this.groups;
      return { atom: close(`(?<g${n}>${this.alternatives()})`) };
    }
    this.i++;
    const kind = this.take(/<[=!]|[:=!><]/y);
    switch (kind) {
      case ':': return { atom: close(`(?:${this.alternatives()})`) };
      case '=': case '!': case '<=': case '<!': return { atom: close(`(?${kind}${this.alternatives()})`), assertion: true };
      case '>': return { atom: this.atomic(close(this.alternatives())) };
      case '<': {
        const name = this.groupName();
        if (this.names.has(name)) this.refuse(`Named capturing group <${name}> is already defined`, this.i - 1);
        const n = ++this.groups;
        this.names.set(name, n);
        return { atom: close(`(?<g${n}>${this.alternatives()})`) };
      }
    }
    // (?i) changes the flags of what follows in this group, (?i:…) of its own part.
    let on = true;
    const flags = { ...this.flags };
    for (; ; this.i++) {
      const c = this.p[this.i];
      if (c === '-' && on) on = false;
      else if (c === 'i' || c === 'm' || c === 's' || c === 'x' || c === 'u') flags[c] = on;
      else if (c === 'U' || c === 'd') unsupported(c === 'U' ? 'the flag (?U)' : 'the flag (?d)');
      else break;
    }
    if (this.at(')')) {
      this.i++;
      this.flags = flags;
      return {};
    }
    if (!this.at(':')) this.refuse('Unknown inline modifier', this.i);
    this.i++;
    this.flags = flags;
    const source = this.alternatives();
    this.flags = saved;
    return { atom: close(`(?:${source})`) };
  }

  /** A group's name and the `>` after it. */
  private groupName(): string {
    if (!/[a-zA-Z]/.test(this.p[this.i] ?? '')) this.refuse('capturing group name does not start with a Latin letter', this.i);
    const name = this.take(/[a-zA-Z0-9]+/y);
    if (!this.at('>')) this.refuse("named capturing group is missing trailing '>'", this.i);
    this.i++;
    return name;
  }

  private escape(): { before?: string; atom?: string; assertion?: boolean } {
    const start = this.i;
    if (start + 1 >= this.p.length) this.refuse('Unescaped trailing backslash', this.p.length);
    const c = this.p[start + 1];
    if (c === 'Q') {
      const quoted = [...this.quoted()].map(q => this.character(q.codePointAt(0)!));
      return quoted.length ? { before: quoted.slice(0, -1).join(''), atom: quoted[quoted.length - 1] } : { atom: '(?:)' };
    }
    switch (c) {
      case 'A': this.i += 2; return { atom: '^', assertion: true };
      case 'z': this.i += 2; return { atom: '$', assertion: true };
      case 'Z': this.i += 2; return { atom: END, assertion: true };
      case 'b': case 'B':
        this.i += 2;
        if (this.at('{g}')) unsupported('\\b{g}');
        return { atom: `\\${c}`, assertion: true };
      case 'R': this.i += 2; return { atom: LINE_BREAK };
      case 'G': case 'X': return unsupported(`\\${c}`);
      case 'k': {
        if (this.p[start + 2] !== '<') this.refuse("\\k is not followed by '<' for named capturing group", start + 2);
        this.i += 3;
        const name = this.groupName();
        const n = this.names.get(name);
        if (n === undefined) this.refuse(`named capturing group <${name}> does not exist`, this.i - 1);
        return { atom: this.backreference(n) };
      }
    }
    if (/[1-9]/.test(c)) {
      // As many digits as still name a group; a group that isn't there never matches.
      let n = Number(c);
      for (this.i += 2; /[0-9]/.test(this.p[this.i] ?? '') && n * 10 + Number(this.p[this.i]) <= this.groups; this.i++) n = n * 10 + Number(this.p[this.i]);
      return { atom: n <= this.groups ? this.backreference(n) : '(?!)' };
    }
    const e = this.classEscape();
    return { atom: typeof e === 'string' ? e : this.character(e) };
  }

  private backreference(n: number): string {
    if (this.flags.i) unsupported('case-insensitive backreferences');
    return `\\k<g${n}>`;
  }

  /** \Q…\E's text, all of it literal. */
  private quoted(): string {
    const end = this.p.indexOf('\\E', this.i + 2);
    const text = this.p.slice(this.i + 2, end < 0 ? this.p.length : end);
    const start = this.i;
    this.i = end < 0 ? this.p.length : end + 2;
    // Every ASCII character but a letter or digit gets a backslash; a digit that comes first is written \\x3n.
    this.shift += text.length + (text.match(/[\0-/:-@[-`{-\x7f]/g)?.length ?? 0) + (/^[0-9]/.test(text) ? 3 : 0) - (this.i - start);
    return text;
  }

  /** An escape that a class can hold too: a character, by its number, or a class. */
  private classEscape(): number | string {
    const { p } = this;
    const at = this.i + 1;
    if (at >= p.length) this.refuse('Unescaped trailing backslash', p.length);
    const c = p[at];
    this.i += 2;
    if (Object.hasOwn(CLASSES, c)) return CLASSES[c];
    switch (c) {
      case 't': return 9;
      case 'n': return 10;
      case 'f': return 12;
      case 'r': return 13;
      case 'a': return 7;
      case 'e': return 27;
      case '0': {
        const digits = this.take(/[0-3][0-7]{0,2}|[4-7][0-7]?/y);
        if (!digits) this.refuse('Illegal octal escape sequence', this.i);
        return Number.parseInt(digits, 8);
      }
      case 'x': {
        if (this.at('{')) {
          this.i++;
          const digits = this.take(/[0-9a-fA-F]+/y);
          if (Number.parseInt(digits, 16) > 0x10ffff) this.refuse('Hexadecimal codepoint is too big', this.i - 1);
          if (!digits || !this.at('}')) this.refuse(digits ? 'Unclosed hexadecimal escape sequence' : 'Illegal hexadecimal escape sequence', this.i);
          this.i++;
          return Number.parseInt(digits, 16);
        }
        const digits = this.take(/[0-9a-fA-F]{1,2}/y);
        if (digits.length < 2) this.refuse('Illegal hexadecimal escape sequence', this.i);
        return Number.parseInt(digits, 16);
      }
      case 'u': {
        const unit = () => {
          const digits = this.take(/[0-9a-fA-F]{1,4}/y);
          if (digits.length < 4) this.refuse('Illegal Unicode escape sequence', this.i);
          return Number.parseInt(digits, 16);
        };
        const high = unit();
        // Two escapes can be one character's halves.
        if (high >= 0xd800 && high < 0xdc00 && /\\u[dD][c-fC-F]/y.test(p.slice(this.i))) {
          this.i += 2;
          return ((high - 0xd800) << 10) + (unit() - 0xdc00) + 0x10000;
        }
        return high;
      }
      case 'c':
        if (this.i >= p.length) this.refuse('Illegal control escape sequence', at);
        return p.charCodeAt(this.i++) ^ 64;
      case 'p': case 'P': {
        const set = this.property();
        return c === 'p' ? set : negate(set);
      }
      case 'N':
        if (!this.at('{')) this.refuse('Illegal character name escape sequence', this.i);
        return unsupported('\\N{…}');
    }
    if (/[a-zA-Z0-9]/.test(c)) this.refuse('Illegal/unsupported escape sequence', at);
    const code = p.codePointAt(at)!;
    if (code > 0xffff) this.i++;
    return code;
  }

  /** What follows \p: a letter, or a name in braces. */
  private property(): string {
    const { p } = this;
    if (!this.at('{')) {
      const name = p[this.i] ?? '\0';
      if (!CATEGORIES.has(name)) this.refuse(`Unknown character property name {${name}}`, this.i);
      this.i++;
      return `\\p{${name}}`;
    }
    const start = this.i + 1, close = p.indexOf('}', start);
    if (close < 0) this.refuse('Unclosed character family', p.length);
    if (close === start) this.refuse('Empty character family', close);
    const name = p.slice(start, close);
    this.i = close + 1;
    const unknown = () => this.refuse(`Unknown character property name {${name}}`, close);
    /** A script by its name, in any case: `\p{IsGreek}`. */
    const script = (s: string): string | undefined => {
      const set = `\\p{Script=${s.toLowerCase().replace(/(?:^|_)[a-z]/g, l => l.toUpperCase())}}`;
      try {
        new RegExp(set, 'v');
        return set;
      } catch {
        return undefined;
      }
    };
    const [key, value] = name.split('=');
    if (value !== undefined) {
      const found = /^(?:script|sc)$/i.test(key) ? script(value) : /^(?:general_category|gc)$/i.test(key) && CATEGORIES.has(value) ? `\\p{${value}}` : undefined;
      if (/^(?:block|blk)$/i.test(key)) unsupported(`the class \\p{${name}}`);
      return found ?? this.refuse(`Unknown Unicode property {name=<${key}>, value=<${value}>}`, close);
    }
    // With (?i), a class of one case has both.
    if (this.flags.i && /^(?:Is)?(?:Lower|Upper)$/.test(name)) return POSIX.Alpha;
    if (this.flags.i && /^(?:Is)?L[ult]$/.test(name)) return '\\p{LC}';
    if (Object.hasOwn(POSIX, name)) return POSIX[name];
    if (CATEGORIES.has(name)) return `\\p{${name}}`;
    if (name.startsWith('java')) {
      if (Object.hasOwn(JAVA_TESTS, name.slice(4))) return JAVA_TESTS[name.slice(4)];
      return /^java(?:Mirrored|IdentifierIgnorable|(?:Java|Unicode)Identifier(?:Start|Part)|ISOControl)$/.test(name) ? unsupported(`the class \\p{${name}}`) : unknown();
    }
    if (name.startsWith('In')) return unsupported(`the class \\p{${name}}`);
    if (!name.startsWith('Is')) return unknown();
    const bare = name.slice(2), property = PROPERTIES[bare.toUpperCase().replace(/_/g, '')];
    return property ? `\\p{${property}}` : CATEGORIES.has(bare) ? `\\p{${bare}}` : script(bare) ?? unknown();
  }

  /** `[…]` from its `[`: the union of its members, intersected at each && with what follows. */
  private characterClass(): string {
    this.i++;
    const negated = this.at('^');
    if (negated) this.i++;
    const unclosed = () => this.refuse('Unclosed character class', this.p.length - 1);
    let left: string | undefined;
    let members = '';
    let first = true; // a ] right after [ or [^ is itself
    const intersect = () => {
      if (members) left = left === undefined ? members : `[${left}]&&[${members}]`;
      members = '';
    };
    for (; ; first = false) {
      if (this.flags.x) this.skipComments();
      if (this.i >= this.p.length) unclosed();
      if (this.at(']') && !first) break;
      if (this.at('&&')) {
        this.i += 2;
        // Before another & or the end it intersects nothing.
        if (!this.at('&') && !this.at(']')) intersect();
        continue;
      }
      if (this.at('[')) {
        members += this.characterClass();
        continue;
      }
      if (this.at('\\Q')) {
        for (const q of this.quoted()) members += this.member(q.codePointAt(0)!, q.codePointAt(0)!);
        continue;
      }
      const from = this.classCharacter();
      if (typeof from === 'string') {
        members += from;
        continue;
      }
      // A - between two characters is a range; before the ] or another class it is itself.
      if (this.at('-') && this.p[this.i + 1] !== ']' && this.p[this.i + 1] !== '[') {
        this.i++;
        if (this.i >= this.p.length) this.refuse('Illegal character range', this.i);
        const to = this.classCharacter();
        if (typeof to === 'string' || to < from) this.refuse('Illegal character range', this.i - 1);
        members += this.member(from, to);
      } else {
        members += this.member(from, from);
      }
    }
    this.i++;
    intersect();
    return `[${negated ? '^' : ''}${left ?? ''}]`;
  }

  /** A character of a class, or a class named in it. */
  private classCharacter(): number | string {
    if (this.at('\\')) return this.classEscape();
    const c = this.p.codePointAt(this.i)!;
    this.i += c > 0xffff ? 2 : 1;
    return c;
  }

  /** A character or range of a class, with its other cases if they match. */
  private member(from: number, to: number): string {
    const range = (a: number, b: number) => (a > b ? '' : a === b ? literal(a) : `${literal(a)}-${literal(b)}`);
    if (from === to) return [from, ...this.cases(from)].map(literal).join('');
    if (!this.flags.i) return range(from, to);
    return range(from, to) + range(Math.max(from, 65) + 32, Math.min(to, 90) + 32) + range(Math.max(from, 97) - 32, Math.min(to, 122) - 32);
  }
}

/** A match: where it is, and its groups (0 the whole; undefined for one that took no part), with their places if asked for. */
export interface JavaMatch {
  start: number;
  end: number;
  groups: (string | undefined)[];
  spans?: ([number, number] | undefined)[];
}

/** The text a search from `from` looks at: in the middle of an emoji Java goes on with its second half, which v mode would never look at alone. */
function searched(text: string, from: number): string {
  const inside = from > 0 && /[\ud800-\udbff]/.test(text[from - 1]) && /[\udc00-\udfff]/.test(text[from] ?? '');
  return inside ? `${text.slice(0, from - 1)}\ue000${text.slice(from)}` : text;
}

function indexed(pattern: JavaPattern): NonNullable<JavaPattern['indexed']> {
  const { source } = pattern.re;
  return (pattern.indexed ??= { find: new RegExp(source, 'dgv'), whole: new RegExp(`^(?:${source})$`, 'dv'), start: new RegExp(`^(?:${source})`, 'dv') });
}

function placed(m: RegExpExecArray, groups: number): JavaMatch {
  const names = Array.from({ length: groups }, (_, i) => `g${i + 1}`);
  return {
    start: m.index, end: m.index + m[0].length,
    groups: [m[0], ...names.map(n => m.groups?.[n])],
    spans: [m.indices![0], ...names.map(n => m.indices!.groups?.[n])],
  };
}

/** The first match from an index on, with its groups' places (Matcher.find()). */
export function matchFrom(pattern: JavaPattern, text: string, from: number): JavaMatch | undefined {
  const { find } = indexed(pattern);
  find.lastIndex = from;
  const m = find.exec(searched(text, from));
  return m ? placed(m, pattern.groups) : undefined;
}

/** The whole text as a match (Matcher.matches()), or, for `start`, a match at its start (lookingAt()). */
export function matchWhole(pattern: JavaPattern, text: string, start = false): JavaMatch | undefined {
  const m = indexed(pattern)[start ? 'start' : 'whole'].exec(text);
  return m ? placed(m, pattern.groups) : undefined;
}

/** The matches Matcher.find() finds, one after another: after an empty one, from the next char. */
export function* findAll(pattern: JavaPattern, text: string): Generator<JavaMatch> {
  const { re, groups } = pattern;
  for (let from = 0; from <= text.length;) {
    re.lastIndex = from;
    const m = re.exec(searched(text, from));
    if (!m) return;
    const end = m.index + m[0].length;
    yield { start: m.index, end, groups: [m[0], ...Array.from({ length: groups }, (_, i) => m.groups?.[`g${i + 1}`])] };
    from = end > m.index ? end : end + 1;
  }
}

/** String.replaceAll, or replaceFirst: each match replaced, which is where Java reads the replacement (#117: a wrong one is no error if nothing matches). */
export function javaReplace(text: string, regex: string, replacement: string, all: boolean): string {
  const pattern = compile(regex);
  let out = '', last = 0;
  for (const m of findAll(pattern, text)) {
    out += text.slice(last, m.start) + expandReplacement(replacement, m.groups, pattern.names);
    last = m.end;
    if (!all) break;
  }
  return out + text.slice(last);
}

/** Does the whole text match? (String.matches; `(?m)` doesn't make it match a line.) */
export function javaMatches(text: string, regex: string): boolean {
  return new RegExp(`^(?:${compile(regex).re.source})$`, 'v').test(text);
}

/**
 * A Java replacement string for one match: `$1` and `${name}` insert a group,
 * `\x` is a literal x, and any other `$` is Java's "Illegal group reference".
 */
export function expandReplacement(replacement: string, groups: (string | undefined)[], names: Map<string, number> = new Map()): string {
  let out = '';
  for (let i = 0; i < replacement.length; i++) {
    const c = replacement[i];
    if (c === '\\') {
      if (i + 1 >= replacement.length) throw new StdlibError('IllegalArgumentException: character to be escaped is missing');
      out += replacement[++i];
    } else if (c !== '$') {
      out += c;
    } else if (i + 1 >= replacement.length) {
      throw new StdlibError('IllegalArgumentException: Illegal group reference: group index is missing');
    } else if (replacement[i + 1] === '{') {
      const name = /^[a-zA-Z0-9]*/.exec(replacement.slice(i + 2))![0];
      i += 2 + name.length;
      if (!name) throw new StdlibError('IllegalArgumentException: named capturing group has 0 length name');
      if (replacement[i] !== '}') throw new StdlibError("IllegalArgumentException: named capturing group is missing trailing '}'");
      if (/^[0-9]/.test(name)) throw new StdlibError(`IllegalArgumentException: capturing group name {${name}} starts with digit character`);
      const group = names.get(name);
      if (group === undefined) throw new StdlibError(`IllegalArgumentException: No group with name {${name}}`);
      out += groups[group] ?? '';
    } else {
      if (!/[0-9]/.test(replacement[i + 1])) throw new StdlibError('IllegalArgumentException: Illegal group reference');
      let group = Number(replacement[++i]);
      if (group >= groups.length) throw new StdlibError(`IndexOutOfBoundsException: No group ${group}`);
      // Take more digits while they still name a group, as Java does.
      while (/[0-9]/.test(replacement[i + 1] ?? '') && group * 10 + Number(replacement[i + 1]) < groups.length) group = group * 10 + Number(replacement[++i]);
      out += groups[group] ?? '';
    }
  }
  return out;
}

/**
 * String.split(regex, limit) with Java's rules: a zero-width match at the
 * start gives no leading empty string, a positive limit caps the number of
 * parts, and with limit 0 trailing empty strings are removed. A string with
 * no match splits into itself.
 */
export function javaSplit(text: string, pattern: string | JavaPattern, limit = 0): string[] {
  // java.util.regex.Pattern.split, step for step.
  const limited = limit > 0;
  const parts: string[] = [];
  let index = 0, count = 0;
  for (const { start, end } of findAll(typeof pattern === 'string' ? compile(pattern) : pattern, text)) {
    if (!limited || count < limit - 1) {
      if (index === 0 && start === 0 && end === 0) continue; // no empty leading part for a zero-width match at the start
      parts.push(text.slice(index, start));
      index = end;
      count++;
    } else if (count === limit - 1) {
      parts.push(text.slice(index)); // the last part: the rest of the text
      index = end;
      count++;
    }
  }
  if (index === 0) return [text];
  if (!limited || count < limit) parts.push(text.slice(index));
  if (limit === 0) while (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return parts;
}
