/**
 * java.time.format.DateTimeFormatter (#118): its pattern letters, the ISO
 * formats, formatting a temporal's fields and parsing a text back into them,
 * from the Javadoc, in English. A formatter is a list of parts, which its
 * toString() writes out as Java's does.
 */

import { javaInt, javaString } from '../types';
import { StdlibError } from './context';
import { UnsupportedFeatureError } from '../errors';
import {
  type Day, type Moment, DAY, FIELDS, MONTHS, SECOND, WEEKDAYS,
  checked, clamped, dateError, dateOf, dateOfEpochDay, dateOfYearDay, dateText, epochDay, fieldOf, timeText, unsupportedField, weekday,
} from './calendar';

type Style = 'FULL' | 'SHORT' | 'NARROW';
type Sign = 'NORMAL' | 'NOT_NEGATIVE' | 'EXCEEDS_PAD';
type Part =
  | { kind: 'number'; field: string; min: number; max: number; sign: Sign; /** Digits the numbers right after it need (adjacent values). */ after: number; fixed?: boolean }
  | { kind: 'reduced'; field: string }
  | { kind: 'text'; field: string; style: Style; alone: boolean }
  | { kind: 'fraction'; min: number; max: number; point: boolean }
  | { kind: 'literal'; text: string }
  | { kind: 'optional'; parts: Part[] }
  | { kind: 'pad'; width: number; part: Part }
  | { kind: 'week'; letter: string; count: number }
  | { kind: 'zone'; letter: string; count: number };

export interface Formatter {
  parts: Part[];
  /** The pattern or the constant's name it was made from. */
  source: string;
  /** Its text, for a constant or a localized one. */
  text?: string;
  /** The locale's tag: only English ones exist here. */
  locale: string;
  strict: boolean;
  anyCase?: boolean;
}

const bad = (message: string) => new StdlibError(`IllegalArgumentException: ${message}`);
const number = (field: string, min = 1, max = 19, sign: Sign = 'NORMAL'): Part => ({ kind: 'number', field, min, max, sign, after: 0 });
const two = (field: string) => number(field, 2, 2, 'NOT_NEGATIVE');
const literal = (text: string): Part => ({ kind: 'literal', text });

/** The letters that are a number, plain for one and of two digits for two. */
const NUMBERS: Record<string, string> = { d: 'DAY_OF_MONTH', H: 'HOUR_OF_DAY', h: 'CLOCK_HOUR_OF_AMPM', K: 'HOUR_OF_AMPM', k: 'CLOCK_HOUR_OF_DAY', m: 'MINUTE_OF_HOUR', s: 'SECOND_OF_MINUTE' };
const COUNTS: Record<string, string> = { n: 'NANO_OF_SECOND', N: 'NANO_OF_DAY', A: 'MILLI_OF_DAY' };
const TEXTS: Record<string, string> = { M: 'MONTH_OF_YEAR', L: 'MONTH_OF_YEAR', Q: 'QUARTER', q: 'QUARTER', E: 'DAY_OF_WEEK', G: 'ERA', e: 'DAY_OF_WEEK', c: 'DAY_OF_WEEK' };

/** What `count` times `letter` stands for. */
function letterPart(letter: string, count: number): Part {
  const tooMany = () => bad(`Too many pattern letters: ${letter}`);
  if (letter === 'u' || letter === 'y') {
    const field = letter === 'u' ? 'YEAR' : 'YEAR_OF_ERA';
    return count === 2 ? { kind: 'reduced', field } : number(field, count, 19, count < 4 ? 'NORMAL' : 'EXCEEDS_PAD');
  }
  if (letter in NUMBERS) {
    if (count > 2) throw tooMany();
    return count === 1 ? number(NUMBERS[letter]) : two(NUMBERS[letter]);
  }
  if (letter in COUNTS) return number(COUNTS[letter], count, 19, 'NOT_NEGATIVE');
  if (letter in TEXTS) {
    const field = TEXTS[letter];
    if (count > 5) throw tooMany();
    if (letter === 'e' || letter === 'c') {
      if (letter === 'c' && count === 2) throw bad('Invalid pattern "cc"');
      if (count < 3) return { kind: 'week', letter, count };
    } else if (count < 3 && letter !== 'E' && letter !== 'G') return count === 1 ? number(field) : two(field);
    return { kind: 'text', field, style: count < 4 ? 'SHORT' : count === 4 ? 'FULL' : 'NARROW', alone: letter === 'L' || letter === 'q' || letter === 'c' };
  }
  switch (letter) {
    case 'a':
      if (count > 1) throw tooMany();
      return { kind: 'text', field: 'AMPM_OF_DAY', style: 'SHORT', alone: false };
    case 'D':
      if (count > 3) throw tooMany();
      return count === 1 ? number('DAY_OF_YEAR') : number('DAY_OF_YEAR', count, 3, 'NOT_NEGATIVE');
    case 'S':
      if (count > 9) throw bad(`Minimum width must be from 0 to 9 inclusive but was ${count}`);
      return { kind: 'fraction', min: count, max: count, point: false };
    case 'F':
      if (count > 1) throw tooMany();
      return number('ALIGNED_WEEK_OF_MONTH');
    case 'Y': case 'w': case 'W':
      if (letter !== 'Y' && count > (letter === 'w' ? 2 : 1)) throw tooMany();
      return { kind: 'week', letter, count };
    case 'V':
      if (count !== 2) throw bad(`Pattern letter count must be 2: ${letter}`);
      break;
    case 'B': case 'g': case 'v': throw new UnsupportedFeatureError(`The pattern letter ${letter}`, 0, true);
  }
  if ('zOXxZV'.includes(letter)) return { kind: 'zone', letter, count };
  throw bad(`Unknown pattern letter: ${letter}`);
}

/** The parts of a pattern, those in `[…]` optional. */
function patternParts(pattern: string): Part[] {
  const open: Part[][] = [[]];
  const top = () => open[open.length - 1];
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (/[A-Za-z]/.test(c)) {
      const run = (letter: string, from: number) => { let end = from; while (pattern[end] === letter) end++; return end - from; };
      let letter = c, count = run(c, i), width = 0;
      i += count;
      if (letter === 'p') {
        // ppH: the hour padded to two characters with spaces.
        width = count;
        letter = pattern[i] ?? '';
        if (!/[A-Za-z]/.test(letter)) throw bad(`Pad letter 'p' must be followed by valid pad pattern: ${pattern}`);
        count = run(letter, i);
        i += count;
      }
      i--;
      const part = letterPart(letter, count);
      top().push(width ? { kind: 'pad', width, part } : part);
    } else if (c === "'") {
      let text = '';
      let end = i + 1;
      for (; end < pattern.length; end++) {
        if (pattern[end] !== "'") text += pattern[end];
        else if (pattern[end + 1] === "'") { text += "'"; end++; } else break;
      }
      if (end >= pattern.length) throw bad(`Pattern ends with an incomplete string literal: ${pattern}`);
      top().push(literal(end === i + 1 ? "'" : text));
      i = end;
    } else if (c === '[') {
      open.push([]);
    } else if (c === ']') {
      if (open.length === 1) throw bad('Pattern invalid as it contains ] without previous [');
      const parts = open.pop()!;
      if (parts.length) top().push({ kind: 'optional', parts: adjacent(parts) });
    } else if ('{}#'.includes(c)) {
      throw bad(`Pattern includes reserved character: '${c}'`);
    } else {
      top().push(literal(c));
    }
  }
  while (open.length > 1) {
    const parts = open.pop()!;
    if (parts.length) top().push({ kind: 'optional', parts: adjacent(parts) });
  }
  return adjacent(open[0]);
}

/** Numbers right after one another (`yyyyMMdd`): the first leaves the later ones of a fixed width their digits. */
function adjacent(parts: Part[]): Part[] {
  let first: Extract<Part, { kind: 'number' }> | undefined;
  for (const part of parts) {
    const fixed = part.kind === 'reduced' || (part.kind === 'number' && part.min === part.max && part.sign === 'NOT_NEGATIVE');
    if (part.kind !== 'number' && part.kind !== 'reduced') first = undefined;
    else if (first && fixed) {
      first.after += part.kind === 'number' ? part.max : 2;
      if (part.kind === 'number') part.fixed = true;
    } else if (part.kind === 'number') first = part;
    else first = undefined;
  }
  return parts;
}

export function ofPattern(pattern: string, locale: string): Formatter {
  return { parts: patternParts(pattern), source: pattern, locale, strict: false };
}

const ISO_DATE: Part[] = [number('YEAR', 4, 10, 'EXCEEDS_PAD'), literal('-'), two('MONTH_OF_YEAR'), literal('-'), two('DAY_OF_MONTH')];
const ISO_TIME: Part[] = [
  two('HOUR_OF_DAY'), literal(':'), two('MINUTE_OF_HOUR'),
  { kind: 'optional', parts: [literal(':'), two('SECOND_OF_MINUTE'), { kind: 'optional', parts: [{ kind: 'fraction', min: 0, max: 9, point: true }] }] },
];
const iso = (source: string, parts: Part[], anyCase = false): Formatter => ({ parts, source, locale: '', strict: true, anyCase, text: `${anyCase ? 'ParseCaseSensitive(false)' : ''}${partsText(parts)}` });
const DATE_TIME = [...ISO_DATE, literal('T'), ...ISO_TIME];
/** DateTimeFormatter's constants, for temporals without an offset. */
export const ISO: Record<string, Formatter> = {
  ISO_LOCAL_DATE: iso('ISO_LOCAL_DATE', ISO_DATE),
  ISO_LOCAL_TIME: iso('ISO_LOCAL_TIME', ISO_TIME),
  ISO_LOCAL_DATE_TIME: { ...iso('ISO_LOCAL_DATE_TIME', DATE_TIME, true), text: `ParseCaseSensitive(false)(${partsText(ISO_DATE)})'T'(${partsText(ISO_TIME)})` },
  ISO_DATE: { ...iso('ISO_DATE', ISO_DATE, true), text: `ParseCaseSensitive(false)(${partsText(ISO_DATE)})[Offset(+HH:MM:ss,'Z')]` },
  ISO_TIME: { ...iso('ISO_TIME', ISO_TIME, true), text: `ParseCaseSensitive(false)(${partsText(ISO_TIME)})[Offset(+HH:MM:ss,'Z')]` },
  ISO_DATE_TIME: { ...iso('ISO_DATE_TIME', DATE_TIME, true), text: `(ParseCaseSensitive(false)(${partsText(ISO_DATE)})'T'(${partsText(ISO_TIME)}))[Offset(+HH:MM:ss,'Z')['['ParseCaseSensitive(true)ZoneRegionId()']']]` },
  BASIC_ISO_DATE: { ...iso('BASIC_ISO_DATE', [{ ...two('YEAR'), min: 4, max: 4, after: 4 } as Part, two('MONTH_OF_YEAR'), two('DAY_OF_MONTH')], true), text: "ParseCaseSensitive(false)Value(Year,4)Value(MonthOfYear,2)Value(DayOfMonth,2)[ParseStrict(false)Offset(+HHMMss,'Z')ParseStrict(true)]" },
  ISO_ORDINAL_DATE: { ...iso('ISO_ORDINAL_DATE', [ISO_DATE[0], literal('-'), number('DAY_OF_YEAR', 3, 3, 'NOT_NEGATIVE')], true), text: "ParseCaseSensitive(false)Value(Year,4,10,EXCEEDS_PAD)'-'Value(DayOfYear,3)[Offset(+HH:MM:ss,'Z')]" },
};

/** What LocalDate.parse(text) and the others' read. */
export const PARSERS: Record<string, Formatter> = {
  LocalDate: ISO.ISO_LOCAL_DATE,
  LocalTime: ISO.ISO_LOCAL_TIME,
  LocalDateTime: ISO.ISO_LOCAL_DATE_TIME,
  YearMonth: { ...iso('uuuu-MM', ISO_DATE.slice(0, 3)), strict: false },
  // With its seconds, unlike LocalDateTime's.
  Instant: iso('ISO_INSTANT', [...ISO_DATE, literal('T'), two('HOUR_OF_DAY'), literal(':'), two('MINUTE_OF_HOUR'), literal(':'), two('SECOND_OF_MINUTE'), { kind: 'fraction', min: 0, max: 9, point: true }, literal('Z')], true),
  Year: { ...iso('uuuu', [number('YEAR', 1, 10)]), strict: false },
};

const LOCAL_DATES: Record<string, string> = { FULL: 'EEEE, MMMM d, y', LONG: 'MMMM d, y', MEDIUM: 'MMM d, y', SHORT: 'M/d/yy' };
const LOCAL_TIMES: Record<string, string> = { FULL: 'h:mm:ss\u202fa zzzz', LONG: 'h:mm:ss\u202fa z', MEDIUM: 'h:mm:ss\u202fa', SHORT: 'h:mm\u202fa' };
/** ofLocalizedDate(style) and its kin, as they are in the US. */
export function ofLocalized(date: string | undefined, time: string | undefined): Formatter {
  const pattern = [date && LOCAL_DATES[date], time && LOCAL_TIMES[time]].filter(Boolean).join(', ');
  return { ...ofPattern(pattern, 'en_US'), text: `Localized(${date ?? ''},${time ?? ''})`, source: `Localized(${date ?? ''},${time ?? ''})` };
}

/** DateTimeFormatter.toString(). */
export function formatterText(f: Formatter): string {
  return f.text ?? partsText(f.parts);
}
function partsText(parts: Part[]): string {
  const name = (field: string) => (field === 'QUARTER' ? 'QuarterOfYear' : FIELDS[field].text);
  const digits = (p: Extract<Part, { kind: 'number' }>): string =>
    p.min === 1 && p.max === 19 && p.sign === 'NORMAL' ? '' : p.min === p.max && p.sign === 'NOT_NEGATIVE' ? `,${p.min}` : `,${p.min},${p.max},${p.sign}`;
  return parts.map((p): string => {
    switch (p.kind) {
      case 'number': return `Value(${name(p.field)}${digits(p)})`;
      case 'reduced': return `ReducedValue(${name(p.field)},2,2,2000-01-01)`;
      case 'text': return `Text(${name(p.field)}${p.style === 'FULL' && !p.alone ? '' : `,${p.style}${p.alone ? '_STANDALONE' : ''}`})`;
      case 'fraction': return `Fraction(NanoOfSecond,${p.min},${p.max}${p.point ? ',DecimalPoint' : ''})`;
      case 'literal': return p.text === "'" ? "''" : `'${p.text.replace(/'/g, "''")}'`;
      case 'optional': return `[${partsText(p.parts)}]`;
      case 'pad': return `Pad(${partsText([p.part])},${p.width})`;
      case 'week': return p.letter !== 'Y' ? `Localized(${p.letter === 'w' ? 'WeekOfWeekBasedYear' : p.letter === 'W' ? 'WeekOfMonth' : 'DayOfWeek'},${p.count})`
        : p.count === 2 ? 'Localized(ReducedValue(WeekBasedYear,2,2,2000-01-01))' : `Localized(WeekBasedYear${p.count === 1 ? '' : `,${p.count},19,${p.count < 4 ? 'NORMAL' : 'EXCEEDS_PAD'}`})`;
      case 'zone': return p.letter === 'V' ? 'ZoneId()' : p.letter === 'z' ? `ZoneText(${p.count === 4 ? 'FULL' : 'SHORT'})` : `Offset(${p.letter})`;
    }
  }).join('');
}

// ── Names ──

const word = (name: string) => name[0] + name.slice(1).toLowerCase();
/** A field's values in words, from its smallest. */
export function names(field: string, style: Style, locale: string): string[] {
  // The root locale has only short names, and numbers for narrow months.
  const root = locale === '';
  const british = locale === 'en_GB';
  switch (field) {
    case 'MONTH_OF_YEAR':
      if (style === 'NARROW') return MONTHS.map((m, i) => (root ? String(i + 1) : m[0]));
      return MONTHS.map(m => (style === 'FULL' && !root ? word(m) : british && m === 'SEPTEMBER' ? 'Sept' : word(m).slice(0, 3)));
    case 'DAY_OF_WEEK': return WEEKDAYS.map(d => (style === 'NARROW' ? d[0] : style === 'FULL' && !root ? word(d) : word(d).slice(0, 3)));
    case 'AMPM_OF_DAY': return british ? ['am', 'pm'] : locale === 'en_CA' ? ['a.m.', 'p.m.'] : ['AM', 'PM'];
    case 'ERA': return style === 'NARROW' ? ['B', 'A'] : style === 'SHORT' ? ['BC', 'AD'] : root ? ['BCE', 'CE'] : ['Before Christ', 'Anno Domini'];
    case 'QUARTER': return style === 'NARROW' ? ['1', '2', '3', '4'] : style === 'FULL' && !root ? ['1st quarter', '2nd quarter', '3rd quarter', '4th quarter'] : ['Q1', 'Q2', 'Q3', 'Q4'];
  }
  return [];
}
const textStart = (field: string) => (field === 'ERA' || field === 'AMPM_OF_DAY' ? 0 : 1);

// ── Formatting ──

/** The week a date is in, where weeks start on Sunday and the one with January 1 is the year's first, as in the US. */
function usWeek(d: Day): { year: number; week: number; ofMonth: number; day: number } {
  const n = epochDay(d);
  const day = weekday(n) % 7 + 1;
  const saturday = dateOfEpochDay(n + 7 - day);
  const first = (year: number, month: number) => { const start = epochDay({ year, month, day: 1 }); return start - weekday(start) % 7; };
  return { year: saturday.year, week: Math.floor((n - first(saturday.year, 1)) / 7) + 1, ofMonth: Math.floor((n - first(d.year, d.month)) / 7) + 1, day };
}

const signed = (value: number, min: number, max: number, sign: Sign, name: string): string => {
  const digits = String(Math.abs(value));
  if (digits.length > max) throw dateError(`Field ${name} cannot be printed as the value ${value} exceeds the maximum print width of ${max}`);
  if (value < 0 && sign === 'NOT_NEGATIVE') throw dateError(`Field ${name} cannot be printed as the value ${value} cannot be negative according to the SignStyle`);
  return `${value < 0 ? '-' : sign === 'EXCEEDS_PAD' && digits.length > min && min < 19 ? '+' : ''}${digits.padStart(min, '0')}`;
};

/** `shown` is the temporal's text, for the messages. */
export function format(f: Formatter, m: Moment, shown: string): string {
  const get = (field: string) => {
    const value = fieldOf(m, field);
    if (value === undefined) throw field === 'QUARTER' ? new StdlibError('UnsupportedTemporalTypeException: Unsupported field: QuarterOfYear') : unsupportedField(field);
    return value;
  };
  const part = (p: Part): string => {
    switch (p.kind) {
      case 'literal': return p.text;
      case 'number': return signed(get(p.field), p.min, p.max, p.sign, FIELDS[p.field]?.text ?? p.field);
      case 'reduced': return String(Math.abs(get(p.field)) % 100).padStart(2, '0');
      case 'text': return names(p.field, p.style, f.locale)[get(p.field) - textStart(p.field)];
      case 'fraction': {
        const digits = String(get('NANO_OF_SECOND')).padStart(9, '0');
        const shownDigits = p.min === p.max ? digits.slice(0, p.max) : digits.replace(/0+$/, '').padEnd(p.min, '0');
        return shownDigits && p.point ? `.${shownDigits}` : shownDigits;
      }
      case 'optional':
        try {
          return p.parts.map(part).join('');
        } catch (e) {
          if (e instanceof StdlibError && e.message.startsWith('UnsupportedTemporalTypeException')) return '';
          throw e;
        }
      case 'pad': {
        const text = part(p.part);
        if (text.length > p.width) throw dateError(`Cannot print as output of ${text.length} characters exceeds pad width of ${p.width}`);
        return text.padStart(p.width);
      }
      case 'week': {
        get('DAY_OF_WEEK');
        if (m.day === undefined) throw unsupportedField(p.letter === 'e' || p.letter === 'c' ? 'DAY_OF_WEEK' : 'DAY_OF_YEAR');
        const week = usWeek(m as Day);
        if (p.letter === 'Y') return p.count === 2 ? String(week.year % 100).padStart(2, '0') : signed(week.year, p.count, 19, p.count < 4 ? 'NORMAL' : 'EXCEEDS_PAD', 'WeekBasedYear');
        return String(p.letter === 'w' ? week.week : p.letter === 'W' ? week.ofMonth : week.day).padStart(p.count, '0');
      }
      case 'zone': throw p.letter === 'V' || p.letter === 'z' ? dateError(`Unable to extract ZoneId from temporal ${shown}${f.text && m.year === undefined ? ' with chronology ISO' : ''}`) : unsupportedField('OFFSET_SECONDS');
    }
  };
  return f.parts.map(part).join('');
}

// ── Parsing ──

export interface Parsed { date?: Day; time?: number; fields: Map<string, number> }

/** A DateTimeParseException, with what its getParsedString() and getErrorIndex() return. */
export class DateParseError extends StdlibError {
  constructor(text: string, why: string, index: number) {
    super(`DateTimeParseException: Text '${text.length > 64 ? `${text.slice(0, 64)}...` : text}' could not be parsed${why}`);
    this.details = { parsedString: javaString(text), errorIndex: javaInt(index) };
  }
}

/** The text's fields, or where it doesn't match: -1 - index. */
function parseParts(f: Formatter, parts: Part[], text: string, start: number, fields: Map<string, number>): number {
  let at = start;
  /** The value, unless another part gave the field another one. */
  const put = (field: string, value: number, next: number, from: number): number => {
    if (fields.has(field) && fields.get(field) !== value) return -1 - from;
    fields.set(field, value);
    return next;
  };
  const same = (a: string, b: string) => (f.anyCase ? a.toLowerCase() === b.toLowerCase() : a === b);
  const digitsFrom = (from: number, most: number) => { let n = 0; while (n < most && /[0-9]/.test(text[from + n] ?? '')) n++; return n; };
  const one = (p: Part): number => {
    switch (p.kind) {
      case 'literal': return same(text.slice(at, at + p.text.length), p.text) ? at + p.text.length : -1 - at;
      case 'reduced': return digitsFrom(at, 2) < 2 ? -1 - at : put(p.field, 2000 + Number(text.slice(at, at + 2)), at + 2, at);
      case 'number': {
        let from = at;
        const sign = text[at];
        if (sign === '-' || sign === '+') {
          if (p.sign === 'NOT_NEGATIVE' || (sign === '+' && p.sign === 'NORMAL')) return -1 - at;
          from++;
        }
        // As many digits as may be, leaving the numbers right after it theirs.
        let count = digitsFrom(from, p.max + p.after);
        if (p.after) count = Math.max(Math.min(count, p.min), count - p.after);
        count = Math.min(count, p.max);
        if (count < p.min) return -1 - at;
        const value = Number(text.slice(from, from + count));
        if (sign === '-' && value === 0) return -1 - at;
        if (p.sign === 'EXCEEDS_PAD' && sign === '+' && count <= p.min) return -1 - at;
        if (p.sign === 'EXCEEDS_PAD' && sign !== '+' && sign !== '-' && count > p.min) return -1 - at;
        return put(p.field, sign === '-' ? -value : value, from + count, at);
      }
      case 'text': {
        let best = -1, length = 0;
        names(p.field, p.style, f.locale).forEach((name, i) => {
          if (name.length > length && same(text.slice(at, at + name.length), name)) { best = i; length = name.length; }
        });
        return best < 0 ? -1 - at : put(p.field, best + textStart(p.field), at + length, at);
      }
      case 'fraction': {
        let from = at;
        if (p.point) {
          if (text[at] !== '.') return p.min ? -1 - at : at;
          from++;
        }
        const count = digitsFrom(from, p.max);
        if (count < p.min) return -1 - from;
        return put('NANO_OF_SECOND', Number(text.slice(from, from + count).padEnd(9, '0')), from + count, at);
      }
      case 'optional': {
        const inner = new Map(fields);
        const end = parseParts(f, p.parts, text, at, inner);
        if (end < 0) return at;
        inner.forEach((v, k) => fields.set(k, v));
        return end;
      }
      case 'pad': {
        const end = at + p.width;
        if (end > text.length) return -1 - at;
        while (at < end && text[at] === ' ') at++;
        const next = one(p.part);
        return next !== end && next >= 0 ? -1 - at : next;
      }
      case 'week': throw new UnsupportedFeatureError(`Parsing a date with the pattern letter ${p.letter}`, 0, true);
      case 'zone': return -1 - at;
    }
  };
  for (const p of parts) {
    const next = one(p);
    if (next < 0) return next;
    at = next;
  }
  return at;
}

/** The date and the time the fields make up, which they are then gone from. */
function resolve(f: Formatter, fields: Map<string, number>): Parsed {
  const take = (field: string) => { const v = fields.get(field); fields.delete(field); return v; };
  const has = (...names: string[]) => names.every(n => fields.has(n));
  let date: Day | undefined;
  let time: number | undefined;

  if (has('YEAR_OF_ERA') && (!f.strict || has('ERA'))) {
    const year = checked('YEAR_OF_ERA', take('YEAR_OF_ERA')!), era = take('ERA') ?? 1;
    fields.set('YEAR', era ? year : 1 - year);
  }
  if (has('YEAR', 'MONTH_OF_YEAR', 'DAY_OF_MONTH')) {
    const [year, month, day] = ['YEAR', 'MONTH_OF_YEAR', 'DAY_OF_MONTH'].map(take) as number[];
    // Unless strict, February 30 is the month's last day.
    date = f.strict ? dateOf(year, month, day) : clamped(checked('YEAR', year), checked('MONTH_OF_YEAR', month), checked('DAY_OF_MONTH', day));
  } else if (has('YEAR', 'DAY_OF_YEAR')) {
    date = dateOfYearDay(take('YEAR')!, take('DAY_OF_YEAR')!);
  }

  const toHour = (from: string, to: string, most: number) => {
    const hour = take(from);
    if (hour !== undefined) fields.set(to, (f.strict || hour !== 0 ? checked(from, hour) : 0) % most);
  };
  toHour('CLOCK_HOUR_OF_DAY', 'HOUR_OF_DAY', 24);
  toHour('CLOCK_HOUR_OF_AMPM', 'HOUR_OF_AMPM', 12);
  if (has('AMPM_OF_DAY', 'HOUR_OF_AMPM')) fields.set('HOUR_OF_DAY', take('AMPM_OF_DAY')! * 12 + checked('HOUR_OF_AMPM', take('HOUR_OF_AMPM')!));
  if (has('NANO_OF_DAY')) time = checked('NANO_OF_DAY', take('NANO_OF_DAY')!);
  else if (has('MILLI_OF_DAY')) time = checked('MILLI_OF_DAY', take('MILLI_OF_DAY')!) * 1_000_000;
  // A part of the time the smaller ones need is missing: not a time.
  const gap = (!has('MINUTE_OF_HOUR') && (has('SECOND_OF_MINUTE') || has('NANO_OF_SECOND'))) || (has('MINUTE_OF_HOUR') && !has('SECOND_OF_MINUTE') && has('NANO_OF_SECOND'));
  for (const field of ['MINUTE_OF_HOUR', 'HOUR_OF_DAY', 'SECOND_OF_MINUTE', 'NANO_OF_SECOND']) {
    const value = fields.get(field);
    // 24:00 is the end of the day.
    if (value !== undefined && !(field === 'HOUR_OF_DAY' && value === 24 && !f.strict)) checked(field, value);
  }
  if (has('HOUR_OF_DAY') && !gap) {
    const [hour, minute, second, nano] = ['HOUR_OF_DAY', 'MINUTE_OF_HOUR', 'SECOND_OF_MINUTE', 'NANO_OF_SECOND'].map(n => take(n) ?? 0);
    time = ((hour * 60 + minute) * 60 + second) * SECOND + nano;
    if (hour === 24) {
      if (time > DAY) checked('HOUR_OF_DAY', 24);
      time = 0;
      if (date) date = dateOfEpochDay(epochDay(date) + 1);
    }
  }
  if (date && has('DAY_OF_WEEK')) {
    const asked = take('DAY_OF_WEEK')!, actual = weekday(epochDay(date));
    if (asked !== actual) throw dateError(`Conflict found: Field DayOfWeek ${actual} differs from DayOfWeek ${asked} derived from ${dateText(date)}`);
  }
  return { date, time, fields };
}

/** What a formatter reads in the text; `target` is the class wanted, which `complete` tells whether there is enough for. */
export function parse(f: Formatter, text: string, target: string, complete: (p: Parsed) => boolean): Parsed {
  const fields = new Map<string, number>();
  const end = parseParts(f, f.parts, text, 0, fields);
  if (end < 0) throw new DateParseError(text, ` at index ${-1 - end}`, -1 - end);
  if (end < text.length) throw new DateParseError(text, `, unparsed text found at index ${end}`, end);
  try {
    const parsed = resolve(f, fields);
    if (complete(parsed)) return parsed;
    const { date, time } = parsed;
    const left = [...fields].map(([k, v]) => `${FIELDS[k]?.text ?? 'QuarterOfYear'}=${v}`).join(', ');
    const found = [date && dateText(date), time !== undefined && timeText(time)].filter(Boolean).join('T');
    throw dateError(`Unable to obtain ${target} from TemporalAccessor: {${left}},ISO${found ? ` resolved to ${found}` : ''} of type java.time.format.Parsed`);
  } catch (e) {
    if (e instanceof StdlibError && e.message.startsWith('DateTimeException: ')) throw new DateParseError(text, `: ${e.message.slice('DateTimeException: '.length)}`, 0);
    throw e;
  }
}
