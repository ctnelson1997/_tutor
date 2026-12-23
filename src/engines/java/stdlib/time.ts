/**
 * java.time (#118): LocalDate, LocalTime, LocalDateTime, Instant, Duration,
 * Period, Year, YearMonth, DayOfWeek, Month, ChronoUnit, ChronoField,
 * TemporalAdjusters and DateTimeFormatter, on calendar.ts's arithmetic and
 * timeFormat.ts's formats. Time zones aren't supported. `now()` is the
 * browser's clock, moved by what the program slept (clock.ts).
 */

import {
  type JavaObject, type JavaObjectRef, type JavaValue,
  javaBool, javaInt, javaLong, javaString, javaValueToNumber, javaValueToString,
} from '../types';
import {
  type DateTime, type Day, type Moment, DAY, FIELDS, MAX_YEAR, MONTHS, SECOND, UNITS, WEEKDAYS,
  checked, compareDates, dateError, dateOf, dateOfEpochDay, dateOfYearDay, dateText, dateTimesBetween, datesBetween, dayOfYear, durationText,
  epochDay, fieldOf, inEra, instantText, isLeap, isTimeUnit, long, monthLength, monthsAndDays, periodText, plusMonths, plusToDate, plusToDateTime, plusToTime,
  timeText, timesBetween, unsupportedField, unsupportedUnit, weekday, yearText,
} from './calendar';
import { currentMillis } from './clock';
import { type StdlibContext, StdlibError } from './context';
import { applyFunction } from './functional';
import { type LibraryClass, defineClass, defineEnum, enumValue, makeObject, objectOfClass } from './registry';
import { streamOf } from './streams';
import { type Formatter, type Parsed, ISO, PARSERS, format, formatterText, names, ofLocalized, ofPattern, parse } from './timeFormat';

interface PeriodValue { years: number; months: number; days: number }

const nanoseconds = BigInt(SECOND);
const npe = (what = '') => new StdlibError(what ? `NullPointerException: ${what}` : 'NullPointerException');
const big = (v: JavaValue): bigint => (v.kind === 'primitive' && typeof v.value === 'bigint' ? v.value : BigInt(Math.trunc(javaValueToNumber(v))));
const num = javaValueToNumber;
const int = (n: number | bigint) => javaInt(Number(n));
const text = (v: JavaValue | undefined, what: string, ctx: StdlibContext): string => {
  if (!v || v.kind === 'null') throw npe(what);
  return ctx.stringify?.(v) ?? javaValueToString(v, ctx.heap);
};
const floorDivide = (a: bigint, b: bigint) => (a - ((a % b) + b) % b) / b;
const hashLong = (n: bigint) => Number(BigInt.asIntN(32, n ^ (BigInt.asUintN(64, n) >> 32n)));

const date = (d: Day, ctx: StdlibContext) => makeObject('LocalDate', d, ctx);
const time = (t: number, ctx: StdlibContext) => makeObject('LocalTime', t, ctx);
const dateTime = (t: DateTime, ctx: StdlibContext) => makeObject('LocalDateTime', t, ctx);
const FIRST_INSTANT = -31_557_014_167_219_200n * nanoseconds, LAST_INSTANT = 31_556_889_864_403_200n * nanoseconds - 1n;
const instant = (n: bigint, ctx: StdlibContext) => {
  if (n < FIRST_INSTANT || n > LAST_INSTANT) throw dateError('Instant exceeds minimum or maximum instant');
  return makeObject('Instant', n, ctx);
};
const duration = (n: bigint, ctx: StdlibContext) => { long(floorDivide(n, nanoseconds)); return makeObject('Duration', n, ctx); };
const period = (p: PeriodValue, ctx: StdlibContext) => makeObject('Period', p, ctx);
const weekdayOf = (n: number, ctx: StdlibContext) => enumValue('DayOfWeek', n - 1, ctx);
const monthOf = (n: number, ctx: StdlibContext) => enumValue('Month', n - 1, ctx);

/** What an argument of one of java.time's classes holds. */
function native<T>(v: JavaValue | undefined, cls: string, ctx: StdlibContext, what = ''): T {
  const obj = objectOfClass(v, cls, ctx);
  if (!obj) throw npe(what);
  return obj.native as T;
}
const ordinal = (v: JavaValue | undefined, cls: string, ctx: StdlibContext, what = '') => {
  const obj = objectOfClass(v, cls, ctx);
  if (!obj) throw npe(what);
  return obj.enumConstant!.ordinal;
};
/** A unit, by its name; for null, the NullPointerException of what the JDK calls on it. */
const unitOf = (v: JavaValue | undefined, ctx: StdlibContext, calls = 'addTo(java.time.temporal.Temporal, long)') => { ordinal(v, 'ChronoUnit', ctx, `Cannot invoke "java.time.temporal.TemporalUnit.${calls}" because "unit" is null`); return objectOfClass(v, 'ChronoUnit', ctx)!.enumConstant!.name; };
const fieldName = (v: JavaValue | undefined, ctx: StdlibContext) => { ordinal(v, 'ChronoField', ctx, 'field'); return objectOfClass(v, 'ChronoField', ctx)!.enumConstant!.name; };
/** A month given by its number or as a Month. */
const monthArgument = (v: JavaValue, ctx: StdlibContext) => (v.kind === 'primitive' ? num(v) : ordinal(v, 'Month', ctx, 'month') + 1);

/** The fields a temporal has. */
function momentOf(obj: JavaObject): Moment {
  switch (obj.className) {
    case 'LocalDate': return obj.native as Day;
    case 'LocalTime': return { time: obj.native as number };
    case 'LocalDateTime': return { ...(obj.native as DateTime).date, time: (obj.native as DateTime).time };
    case 'YearMonth': return obj.native as Moment;
    case 'Year': return { year: obj.native as number };
    case 'Month': return { month: obj.enumConstant!.ordinal + 1 };
    case 'DayOfWeek': return { weekday: obj.enumConstant!.ordinal + 1 };
  }
  return {};
}
const TEMPORALS = new Set(['LocalDate', 'LocalTime', 'LocalDateTime', 'YearMonth', 'Year', 'Month', 'DayOfWeek', 'Instant']);
function temporal(v: JavaValue | undefined, ctx: StdlibContext, what = 'temporal'): { obj: JavaObject; moment: Moment; text: string } {
  const obj = v?.kind === 'objectRef' ? ctx.heap.get(v.heapId) as JavaObject : undefined;
  if (!obj || !TEMPORALS.has(obj.className)) throw npe(what);
  return { obj, moment: momentOf(obj), text: textOf(obj) };
}
const textOf = (obj: JavaObject): string => obj.enumConstant?.name ?? TEXTS[obj.className](obj.native as never);
const TEXTS: Record<string, (v: never) => string> = {
  LocalDate: dateText,
  LocalTime: timeText,
  LocalDateTime: (t: DateTime) => `${dateText(t.date)}T${timeText(t.time)}`,
  Instant: instantText,
  Duration: durationText,
  Period: periodText,
  YearMonth: (m: Day) => `${yearText(m.year)}-${String(m.month).padStart(2, '0')}`,
  Year: (y: number) => String(y),
};

/** `LocalDate.from(temporal)`: its own part of a temporal, or Java's complaint. */
function from(cls: string, v: JavaValue | undefined, ctx: StdlibContext): Moment {
  const { obj, moment, text: shown } = temporal(v, ctx);
  const needs: Record<string, (keyof Moment)[]> = { LocalDate: ['year', 'month', 'day'], LocalTime: ['time'], LocalDateTime: ['year', 'month', 'day', 'time'], YearMonth: ['year', 'month'], Year: ['year'], Month: ['month'], DayOfWeek: [] };
  const lacks = needs[cls].some(k => moment[k] === undefined) || (cls === 'DayOfWeek' && fieldOf(moment, 'DAY_OF_WEEK') === undefined);
  if (lacks) throw dateError(`Unable to obtain ${cls} from TemporalAccessor: ${shown} of type java.time.${obj.className}`);
  return moment;
}

// ── Units and amounts ──

const AMOUNTS: Record<string, string> = { Years: 'YEARS', Months: 'MONTHS', Weeks: 'WEEKS', Days: 'DAYS', Hours: 'HOURS', Minutes: 'MINUTES', Seconds: 'SECONDS', Millis: 'MILLIS', Nanos: 'NANOS' };

/** Adding so many of a unit, for each class that has units. */
function plusUnit(obj: JavaObject, amount: bigint, unit: string, ctx: StdlibContext): JavaObjectRef {
  switch (obj.className) {
    case 'LocalDate': return date(plusToDate(obj.native as Day, amount, unit), ctx);
    case 'LocalTime': return time(plusToTime(obj.native as number, amount, unit), ctx);
    case 'LocalDateTime': return dateTime(plusToDateTime(obj.native as DateTime, amount, unit), ctx);
    case 'Instant':
      if (!isTimeUnit(unit) && unit !== 'DAYS') throw unsupportedUnit(unit);
      {
        const all = (obj.native as bigint) + amount * UNITS[unit].nanos;
        long(floorDivide(all, nanoseconds));
        return instant(all, ctx);
      }
    case 'YearMonth': {
      const { months } = UNITS[unit];
      if (unit === 'ERAS') return makeObject('YearMonth', { ...(obj.native as Day), year: inEra((obj.native as Day).year, amount) }, ctx);
      if (!months) throw unsupportedUnit(unit);
      const { year, month } = plusMonths({ ...(obj.native as Day), day: 1 }, amount * months);
      return makeObject('YearMonth', { year, month }, ctx);
    }
    default: {
      const { months } = UNITS[unit];
      if (unit === 'ERAS') return makeObject('Year', inEra(obj.native as number, amount), ctx);
      if (!months || months < 12n) throw unsupportedUnit(unit);
      return makeObject('Year', checked('YEAR', BigInt(obj.native as number) + amount * (months / 12n)), ctx);
    }
  }
}

/** plus(amount): a Period's months, then its days; a Duration's seconds, then its nanoseconds. */
function plusAmount(ref: JavaObjectRef, amount: JavaValue | undefined, sign: bigint, ctx: StdlibContext): JavaObjectRef {
  let result = ref;
  const add = (n: bigint, unit: string) => { if (n) result = plusUnit(ctx.heap.get(result.heapId) as JavaObject, sign * n, unit, ctx); };
  const p = objectOfClass(amount, 'Period', ctx)?.native as PeriodValue | undefined;
  if (p) {
    if (p.months) add(BigInt(p.years) * 12n + BigInt(p.months), 'MONTHS');
    else add(BigInt(p.years), 'YEARS');
    add(BigInt(p.days), 'DAYS');
    return result;
  }
  const n = native<bigint>(amount, 'Duration', ctx, 'amountToAdd');
  add(floorDivide(n, nanoseconds), 'SECONDS');
  add(((n % nanoseconds) + nanoseconds) % nanoseconds, 'NANOS');
  return result;
}

/** start.until(end, unit): whole units from one to the other. */
function between(start: JavaValue | undefined, end: JavaValue | undefined, unit: string, ctx: StdlibContext): bigint {
  const { obj } = temporal(start, ctx, `${UNTIL} "temporal1Inclusive" is null`);
  switch (obj.className) {
    case 'LocalDate': return datesBetween(obj.native as Day, from('LocalDate', end, ctx) as Day, unit);
    case 'LocalTime': return timesBetween(obj.native as number, from('LocalTime', end, ctx).time!, unit);
    case 'LocalDateTime': {
      const { time: t, ...d } = from('LocalDateTime', end, ctx);
      return dateTimesBetween(obj.native as DateTime, { date: d as Day, time: t! }, unit);
    }
    case 'Instant': {
      const other = temporal(end, ctx).obj;
      if (other.className !== 'Instant') throw dateError(`Unable to obtain Instant from TemporalAccessor: ${textOf(other)} of type java.time.${other.className}`);
      if (!isTimeUnit(unit) && unit !== 'DAYS') throw unsupportedUnit(unit);
      return ((other.native as bigint) - (obj.native as bigint)) / UNITS[unit].nanos;
    }
    case 'YearMonth': {
      const a = obj.native as Day, b = from('YearMonth', end, ctx), { months } = UNITS[unit];
      if (!months) throw unsupportedUnit(unit);
      return BigInt((b.year! - a.year) * 12 + b.month! - a.month) / months;
    }
    case 'Year': {
      const { months } = UNITS[unit];
      if (!months || months < 12n) throw unsupportedUnit(unit);
      return BigInt(from('Year', end, ctx).year! - (obj.native as number)) / (months / 12n);
    }
  }
  throw npe();
}

/** The nanoseconds a time of day has left once cut to a unit. */
function truncated(t: number, unit: string): number {
  const size = UNITS[unit].nanos;
  if (size > BigInt(DAY)) throw new StdlibError('UnsupportedTemporalTypeException: Unit is too large to be used for truncation');
  return t - t % Number(size);
}

// ── Formatters ──

const formatterOf = (v: JavaValue | undefined, ctx: StdlibContext) => native<Formatter>(v, 'DateTimeFormatter', ctx, 'formatter');
const ENGLISH = new Set(['', 'en', 'en_US', 'en_GB', 'en_CA']);
/** A Locale's tag; the default one's for none. */
const localeTag = (v: JavaValue | undefined, ctx: StdlibContext): string => {
  if (!v) return 'en_US';
  const obj = objectOfClass(v, 'Locale', ctx);
  if (!obj) throw npe('locale');
  const tag = javaValueToString(obj.fields.get('tag')!, ctx.heap);
  return ENGLISH.has(tag) ? tag : 'en_US';
};

/** `parse(text)` and `parse(text, formatter)`. */
function parsed(cls: string, args: JavaValue[], ctx: StdlibContext, complete: (p: Parsed) => boolean): Parsed {
  return parse(args[1] ? formatterOf(args[1], ctx) : PARSERS[cls], text(args[0], 'text', ctx), cls, complete);
}

// ── What the classes share ──

/** The methods of every temporal: fields, plus/minus, until, format, order. */
function common(self: { ref: JavaObjectRef; obj: JavaObject }, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const { ref, obj } = self;
  const { className } = obj;
  const change = /^(plus|minus)([A-Z][a-z]+)$/.exec(method);
  if (change) return plusUnit(obj, change[1] === 'plus' ? big(args[0]) : -big(args[0]), AMOUNTS[change[2]], ctx);
  switch (method) {
    case 'plus': case 'minus': {
      const sign = method === 'plus' ? 1n : -1n;
      return args.length === 2 ? plusUnit(obj, sign * big(args[0]), unitOf(args[1], ctx), ctx) : plusAmount(ref, args[0], sign, ctx);
    }
    case 'until':
      if (args.length === 2) return javaLong(long(between(ref, args[0], unitOf(args[1], ctx, 'between(java.time.temporal.Temporal, java.time.temporal.Temporal)'), ctx)));
      return periodBetween(obj.native as Day, native<Day>(args[0], 'LocalDate', ctx, 'temporal'), ctx);
    case 'isBefore': case 'isAfter': case 'isEqual': {
      const other = objectOfClass(args[0], className, ctx);
      if (!other) throw npe(NULL_OTHER[className]);
      const order = ORDER[className](obj.native as never, other.native as never);
      return javaBool(method === 'isBefore' ? order < 0 : method === 'isAfter' ? order > 0 : order === 0);
    }
    case 'format': return javaString(format(formatterOf(args[0], ctx), momentOf(obj), textOf(obj)));
    case 'isSupported': {
      if (args[0].kind === 'null') return javaBool(false);
      if (objectOfClass(args[0], 'ChronoField', ctx)) return javaBool(fieldOf(momentOf(obj), fieldName(args[0], ctx)) !== undefined);
      try {
        plusUnit(obj, 0n, unitOf(args[0], ctx), ctx);
        return javaBool(true);
      } catch {
        return javaBool(false);
      }
    }
    case 'get': case 'getLong': {
      const field = fieldName(args[0], ctx);
      const value = obj.className === 'Instant' ? instantField(obj.native as bigint, field) : fieldOf(momentOf(obj), field);
      if (value === undefined) throw unsupportedField(field);
      if (method === 'getLong') return javaLong(BigInt(value));
      if (['NANO_OF_DAY', 'MICRO_OF_DAY', 'EPOCH_DAY', 'PROLEPTIC_MONTH', 'INSTANT_SECONDS'].includes(field)) throw new StdlibError(`UnsupportedTemporalTypeException: Invalid field '${FIELDS[field].text}' for get() method, use getLong() instead`);
      return int(value);
    }
    case 'with':
      // An adjuster: the library's, the program's, or a temporal that sets its own part.
      if (args.length === 1) return adjusted(ref, args[0], ctx);
      return withField(self, fieldName(args[0], ctx), big(args[1]), ctx);
  }
  return undefined;
}
const instantField = (n: bigint, field: string): number | undefined => {
  const nanos = Number(((n % nanoseconds) + nanoseconds) % nanoseconds);
  return field === 'INSTANT_SECONDS' ? Number(floorDivide(n, nanoseconds)) : fieldOf({ time: nanos }, ['NANO_OF_SECOND', 'MICRO_OF_SECOND', 'MILLI_OF_SECOND'].includes(field) ? field : '');
};

/** By the seconds, then the difference of the nanoseconds. */
function compareSeconds(x: bigint, y: bigint): number {
  const [s, t] = [floorDivide(x, nanoseconds), floorDivide(y, nanoseconds)];
  return s < t ? -1 : s > t ? 1 : Number(x - s * nanoseconds) - Number(y - t * nanoseconds);
}

const ORDER: Record<string, (a: never, b: never) => number> = {
  LocalDate: compareDates,
  LocalTime: (a: number, b: number) => Math.sign(a - b),
  LocalDateTime: (a: DateTime, b: DateTime) => compareDates(a.date, b.date) || Math.sign(a.time - b.time),
  Instant: compareSeconds,
  YearMonth: (a: Day, b: Day) => a.year - b.year || a.month - b.month,
  Year: (a: number, b: number) => a - b,
};

function adjusted(ref: JavaObjectRef, adjuster: JavaValue, ctx: StdlibContext): JavaValue {
  const obj = ctx.heap.get(ref.heapId) as JavaObject;
  const by = adjuster.kind === 'objectRef' ? ctx.heap.get(adjuster.heapId) as JavaObject : undefined;
  if (adjuster.kind === 'null') throw npe('Cannot invoke "java.time.temporal.TemporalAdjuster.adjustInto(java.time.temporal.Temporal)" because "adjuster" is null');
  const isDateTime = obj.className === 'LocalDateTime', t = obj.native as DateTime;
  if (typeof by?.native === 'function') {
    const { month, year, day } = momentOf(obj);
    if (day === undefined) throw unsupportedField(/^(?:next|prev|dayOfWeek|firstIn|lastIn)/.test(javaValueToString(by.fields.get('kind')!, ctx.heap)) ? 'DAY_OF_WEEK' : 'DAY_OF_MONTH');
    const d = (by.native as (d: Day) => Day)({ year: year!, month: month!, day });
    return isDateTime ? dateTime({ date: d, time: t.time }, ctx) : date(d, ctx);
  }
  if (by && TEMPORALS.has(by.className)) {
    if (by.className === obj.className) return adjuster;
    if (isDateTime && by.className === 'LocalDate') return dateTime({ date: by.native as Day, time: t.time }, ctx);
    if (isDateTime && by.className === 'LocalTime') return dateTime({ date: t.date, time: by.native as number }, ctx);
    const field = { Month: 'MONTH_OF_YEAR', DayOfWeek: 'DAY_OF_WEEK' }[by.className];
    if (field) return withField({ ref, obj }, field, BigInt(by.enumConstant!.ordinal + 1), ctx)!;
    if (by.className === 'Year') return withField({ ref, obj }, 'YEAR', BigInt(by.native as number), ctx)!;
    throw unsupportedField(by.className === 'LocalTime' ? 'NANO_OF_DAY' : 'EPOCH_DAY');
  }
  return applyFunction(adjuster, 'adjustInto', [ref], ctx);
}

/** withDayOfMonth(3) and with(DAY_OF_MONTH, 3); undefined for a field that isn't supported. */
function withField({ obj }: { ref: JavaObjectRef; obj: JavaObject }, field: string, value: bigint, ctx: StdlibContext): JavaValue | undefined {
  const m = momentOf(obj);
  if (fieldOf(m, field) === undefined) throw unsupportedField(field);
  const { className } = obj;
  if (className === 'Year' || className === 'YearMonth') {
    if (field === 'YEAR') return className === 'Year' ? makeObject('Year', checked('YEAR', value), ctx) : makeObject('YearMonth', { year: checked('YEAR', value), month: m.month }, ctx);
    return field === 'MONTH_OF_YEAR' ? makeObject('YearMonth', { year: m.year, month: checked(field, value) }, ctx) : undefined;
  }
  const setDate = (d: Day) => (className === 'LocalDate' ? date(d, ctx) : dateTime({ date: d, time: (obj.native as DateTime).time }, ctx));
  const setTime = (t: number) => (className === 'LocalTime' ? time(t, ctx) : dateTime({ date: (obj.native as DateTime).date, time: t }, ctx));
  const d = m as Day;
  const clamp = (year: number, month: number) => setDate({ year, month, day: Math.min(d.day, monthLength(year, month)) });
  switch (field) {
    case 'DAY_OF_MONTH': return setDate(dateOf(d.year, d.month, value));
    case 'DAY_OF_YEAR': return setDate(dateOfYearDay(d.year, value));
    case 'MONTH_OF_YEAR': return clamp(d.year, checked(field, value));
    case 'YEAR': return clamp(checked(field, value), d.month);
    case 'DAY_OF_WEEK': return setDate(plusToDate(d, BigInt(checked(field, value) - weekday(epochDay(d))), 'DAYS'));
    case 'EPOCH_DAY': return setDate(dateOfEpochDay(value));
    case 'NANO_OF_DAY': return setTime(checked(field, value));
    case 'SECOND_OF_DAY': return setTime(checked(field, value) * SECOND + m.time! % SECOND);
    case 'HOUR_OF_DAY': case 'MINUTE_OF_HOUR': case 'SECOND_OF_MINUTE': case 'NANO_OF_SECOND': {
      const size = { HOUR_OF_DAY: 3600 * SECOND, MINUTE_OF_HOUR: 60 * SECOND, SECOND_OF_MINUTE: SECOND, NANO_OF_SECOND: 1 }[field];
      return setTime(m.time! + (checked(field, value) - fieldOf(m, field)!) * size);
    }
  }
  return undefined;
}
const WITH: Record<string, string> = { withDayOfMonth: 'DAY_OF_MONTH', withDayOfYear: 'DAY_OF_YEAR', withMonth: 'MONTH_OF_YEAR', withYear: 'YEAR', withHour: 'HOUR_OF_DAY', withMinute: 'MINUTE_OF_HOUR', withSecond: 'SECOND_OF_MINUTE', withNano: 'NANO_OF_SECOND' };
const GET: Record<string, string> = { getYear: 'YEAR', getMonthValue: 'MONTH_OF_YEAR', getDayOfMonth: 'DAY_OF_MONTH', getDayOfYear: 'DAY_OF_YEAR', getHour: 'HOUR_OF_DAY', getMinute: 'MINUTE_OF_HOUR', getSecond: 'SECOND_OF_MINUTE', getNano: 'NANO_OF_SECOND' };

/** getYear(), withYear(2000), getMonth(), getDayOfWeek(), then `common`. */
function parts(self: { ref: JavaObjectRef; obj: JavaObject }, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const m = momentOf(self.obj);
  if (Object.hasOwn(GET, method)) return int(fieldOf(m, GET[method])!);
  if (Object.hasOwn(WITH, method)) return withField(self, WITH[method], big(args[0]), ctx);
  if (method === 'getMonth') return monthOf(m.month!, ctx);
  if (method === 'getDayOfWeek') return weekdayOf(fieldOf(m, 'DAY_OF_WEEK')!, ctx);
  return common(self, method, args, ctx);
}

/** A class whose card is its text, equal and ordered by what it holds. */
function defineValue(name: string, definition: Omit<LibraryClass, 'package'>, hash: (v: never) => number): void {
  defineClass(name, {
    package: 'java.time',
    immutable: true,
    value: true,
    text: obj => TEXTS[name](obj.native as never),
    equals: (a, b) => TEXTS[name](a.native as never) === TEXTS[name](b.native as never),
    hash: obj => hash(obj.native as never),
    ...definition,
  });
}
/** What the JDK does with the null a comparison is given, for its NullPointerException. */
const NULL_OTHER: Record<string, string> = {
  LocalDate: 'Cannot invoke "java.time.chrono.ChronoLocalDate.toEpochDay()" because "other" is null',
  LocalTime: 'Cannot read field "hour" because "other" is null',
  LocalDateTime: 'Cannot invoke "java.time.chrono.ChronoLocalDateTime.toLocalDate()" because "other" is null',
  Instant: 'Cannot read field "seconds" because "otherInstant" is null',
  Year: 'Cannot read field "year" because "other" is null',
  YearMonth: 'Cannot read field "year" because "other" is null',
};
const order = (name: string) => ({ nullCompared: NULL_OTHER[name], compare: (a: JavaObject, b: JavaObject) => ORDER[name](a.native as never, b.native as never) });
const UNTIL = 'Cannot invoke "java.time.temporal.Temporal.until(java.time.temporal.Temporal, java.time.temporal.TemporalUnit)" because';
const TEMPORAL = ['Temporal', 'TemporalAccessor', 'TemporalAdjuster', 'Comparable', 'Serializable'];

// ── LocalDate, LocalTime, LocalDateTime ──

function periodBetween(a: Day, b: Day, ctx: StdlibContext): JavaValue {
  const { months, days } = monthsAndDays(a, b);
  return period({ years: Math.trunc(months / 12), months: months % 12, days }, ctx);
}

/** A time from its hour, minute and, where given, second and nanosecond. */
function timeOf(args: JavaValue[]): number {
  const fields = ['HOUR_OF_DAY', 'MINUTE_OF_HOUR', 'SECOND_OF_MINUTE', 'NANO_OF_SECOND'];
  const [hour, minute, second = 0, nano = 0] = args.map((a, i) => checked(fields[i], num(a)));
  return ((hour * 60 + minute) * 60 + second) * SECOND + nano;
}

/** The browser's clock, as the date and time where it is. */
function here(ctx: StdlibContext): DateTime {
  const now = new Date(currentMillis(ctx));
  return {
    date: { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() },
    time: ((now.getHours() * 60 + now.getMinutes()) * 60 + now.getSeconds()) * SECOND + now.getMilliseconds() * 1_000_000,
  };
}

const hashDate = ({ year, month, day }: Day) => (year & 0xfffff800) ^ ((year << 11) + (month << 6) + day);
const hashTime = (t: number) => hashLong(BigInt(t));

defineValue('LocalDate', {
  supertypes: ['ChronoLocalDate', ...TEMPORAL],
  ...order('LocalDate'),
  constants: {
    MIN: ctx => date({ year: -MAX_YEAR, month: 1, day: 1 }, ctx),
    MAX: ctx => date({ year: MAX_YEAR, month: 12, day: 31 }, ctx),
    EPOCH: ctx => date({ year: 1970, month: 1, day: 1 }, ctx),
  },
  statics: {
    of: ([year, month, day], ctx) => date(dateOf(num(year), monthArgument(month, ctx), num(day)), ctx),
    ofYearDay: ([year, day], ctx) => date(dateOfYearDay(num(year), num(day)), ctx),
    ofEpochDay: ([n], ctx) => date(dateOfEpochDay(big(n)), ctx),
    now: (_args, ctx) => date(here(ctx).date, ctx),
    from: ([t], ctx) => { const { year, month, day } = from('LocalDate', t, ctx) as Day; return date({ year, month, day }, ctx); },
    parse: (args, ctx) => date(parsed('LocalDate', args, ctx, p => p.date !== undefined).date!, ctx),
  },
  call(self, method, args, ctx) {
    const d = self.obj.native as Day;
    switch (method) {
      case 'lengthOfMonth': return int(monthLength(d.year, d.month));
      case 'lengthOfYear': return int(isLeap(d.year) ? 366 : 365);
      case 'isLeapYear': return javaBool(isLeap(d.year));
      case 'toEpochDay': return javaLong(BigInt(epochDay(d)));
      case 'atStartOfDay': return dateTime({ date: d, time: 0 }, ctx);
      case 'atTime': return dateTime({ date: d, time: args.length === 1 ? native<number>(args[0], 'LocalTime', ctx, 'time') : timeOf(args) }, ctx);
      case 'datesUntil': return datesUntil(self.ref, d, args, ctx);
    }
    return parts(self, method, args, ctx);
  },
}, hashDate);

/** datesUntil(end) and datesUntil(end, step), as a stream. */
function datesUntil(ref: JavaObjectRef, start: Day, args: JavaValue[], ctx: StdlibContext): JavaValue {
  const end = native<Day>(args[0], 'LocalDate', ctx, 'endExclusive');
  const step = args[1] ? native<PeriodValue>(args[1], 'Period', ctx, 'step') : { years: 0, months: 0, days: 1 };
  const months = step.years * 12 + step.months;
  const bad = (message: string) => new StdlibError(`IllegalArgumentException: ${message}`);
  if (!months && !step.days) throw bad('step is zero');
  const sign = Math.sign(months) || Math.sign(step.days);
  if (Math.sign(months) * Math.sign(step.days) < 0) throw bad(`period months and days are of opposite sign`);
  if (epochDay(end) < epochDay(start) && (sign > 0 || !args[1])) throw bad(args[1] ? `end < start` : `${dateText(end)} < ${dateText(start)}`);
  const dates = () => {
    const all: JavaValue[] = [];
    for (let n = 0; ; n++) {
      const d = plusToDate(plusMonths(start, BigInt(months * n)), BigInt(step.days * n), 'DAYS');
      if (compareDates(d, end) * sign >= 0) return all;
      all.push(date(d, ctx));
    }
  };
  return streamOf('ref', dates, 'date.datesUntil()', ref, ctx, { sized: false });
}

defineValue('LocalTime', {
  supertypes: TEMPORAL,
  ...order('LocalTime'),
  constants: {
    MIN: ctx => time(0, ctx),
    MAX: ctx => time(DAY - 1, ctx),
    MIDNIGHT: ctx => time(0, ctx),
    NOON: ctx => time(DAY / 2, ctx),
  },
  statics: {
    of: (args, ctx) => time(timeOf(args), ctx),
    ofSecondOfDay: ([n], ctx) => time(checked('SECOND_OF_DAY', big(n)) * SECOND, ctx),
    ofNanoOfDay: ([n], ctx) => time(checked('NANO_OF_DAY', big(n)), ctx),
    now: (_args, ctx) => time(here(ctx).time, ctx),
    from: ([t], ctx) => time(from('LocalTime', t, ctx).time!, ctx),
    parse: (args, ctx) => time(parsed('LocalTime', args, ctx, p => p.time !== undefined).time!, ctx),
  },
  call(self, method, args, ctx) {
    const t = self.obj.native as number;
    switch (method) {
      case 'toSecondOfDay': return int(Math.floor(t / SECOND));
      case 'toNanoOfDay': return javaLong(BigInt(t));
      case 'atDate': return dateTime({ date: native<Day>(args[0], 'LocalDate', ctx, 'date'), time: t }, ctx);
      case 'truncatedTo': return time(truncated(t, unitOf(args[0], ctx)), ctx);
    }
    return parts(self, method, args, ctx);
  },
}, hashTime);

defineValue('LocalDateTime', {
  supertypes: ['ChronoLocalDateTime', ...TEMPORAL],
  ...order('LocalDateTime'),
  constants: {
    MIN: ctx => dateTime({ date: { year: -MAX_YEAR, month: 1, day: 1 }, time: 0 }, ctx),
    MAX: ctx => dateTime({ date: { year: MAX_YEAR, month: 12, day: 31 }, time: DAY - 1 }, ctx),
  },
  statics: {
    of(args, ctx) {
      if (args.length === 2) return dateTime({ date: native<Day>(args[0], 'LocalDate', ctx, 'date'), time: native<number>(args[1], 'LocalTime', ctx, 'time') }, ctx);
      const d = dateOf(num(args[0]), monthArgument(args[1], ctx), num(args[2]));
      return dateTime({ date: d, time: timeOf(args.slice(3)) }, ctx);
    },
    now: (_args, ctx) => dateTime(here(ctx), ctx),
    from: ([t], ctx) => { const { time: at, ...d } = from('LocalDateTime', t, ctx); return dateTime({ date: d as Day, time: at! }, ctx); },
    parse(args, ctx) {
      const { date: d, time: t } = parsed('LocalDateTime', args, ctx, p => p.date !== undefined && p.time !== undefined);
      return dateTime({ date: d!, time: t! }, ctx);
    },
  },
  call(self, method, args, ctx) {
    const { date: d, time: t } = self.obj.native as DateTime;
    switch (method) {
      case 'toLocalDate': return date(d, ctx);
      case 'toLocalTime': return time(t, ctx);
      case 'truncatedTo': return dateTime({ date: d, time: truncated(t, unitOf(args[0], ctx)) }, ctx);
    }
    return parts(self, method, args, ctx);
  },
}, (t: DateTime) => hashDate(t.date) ^ hashTime(t.time));

// ── Instant, Duration, Period ──

const secondsHash = (n: bigint) => (hashLong(floorDivide(n, nanoseconds)) + 51 * Number(((n % nanoseconds) + nanoseconds) % nanoseconds)) | 0;

defineValue('Instant', {
  supertypes: TEMPORAL,
  ...order('Instant'),
  constants: { EPOCH: ctx => instant(0n, ctx), MIN: ctx => instant(FIRST_INSTANT, ctx), MAX: ctx => instant(LAST_INSTANT, ctx) },
  statics: {
    now: (_args, ctx) => instant(BigInt(Math.round(currentMillis(ctx))) * 1_000_000n, ctx),
    ofEpochMilli: ([n], ctx) => instant(big(n) * 1_000_000n, ctx),
    ofEpochSecond: ([n, nanos], ctx) => instant(big(n) * nanoseconds + (nanos ? big(nanos) : 0n), ctx),
    parse(args, ctx) {
      const source = text(args[0], 'text', ctx);
      const p = parse(PARSERS.Instant, source, 'Instant', q => q.date !== undefined && q.time !== undefined);
      return instant(BigInt(epochDay(p.date!)) * BigInt(DAY) + BigInt(p.time!), ctx);
    },
  },
  call(self, method, args, ctx) {
    const n = self.obj.native as bigint;
    switch (method) {
      case 'toEpochMilli': return javaLong(long(floorDivide(n, 1_000_000n)));
      case 'getEpochSecond': return javaLong(floorDivide(n, nanoseconds));
      case 'getNano': return int(((n % nanoseconds) + nanoseconds) % nanoseconds);
      case 'truncatedTo': { const day = floorDivide(n, BigInt(DAY)) * BigInt(DAY); return instant(day + BigInt(truncated(Number(n - day), unitOf(args[0], ctx))), ctx); }
      case 'format': return undefined;
    }
    return common(self, method, args, ctx);
  },
}, secondsHash);

const DURATION = /^([-+]?)P(?:([-+]?\d+)D)?(T(?:([-+]?\d+)H)?(?:([-+]?\d+)M)?(?:([-+]?\d+)(?:[.,](\d{0,9}))?S)?)?$/i;
function parseDuration(source: string): bigint {
  const m = DURATION.exec(source);
  const parts = m && [m[2], m[4], m[5], m[6]];
  if (!m || m[3]?.toUpperCase() === 'T' || !parts!.some(p => p !== undefined)) throw new StdlibError(`DateTimeParseException: Text cannot be parsed to a Duration`);
  const whole = (p: string | undefined, seconds: bigint) => BigInt((p ?? '0').replace('+', '')) * seconds * nanoseconds;
  const fraction = BigInt((m[7] ?? '').padEnd(9, '0')) * (m[6]?.startsWith('-') ? -1n : 1n);
  const n = whole(m[2], 86_400n) + whole(m[4], 3600n) + whole(m[5], 60n) + whole(m[6], 1n) + fraction;
  return m[1] === '-' ? -n : n;
}

/** toHours(), toMinutes(), …: a Duration's seconds, rounded down, in whole larger units. */
const WHOLE: Record<string, bigint> = { toDays: 86_400n, toHours: 3600n, toMinutes: 60n, toSeconds: 1n };

defineValue('Duration', {
  supertypes: ['TemporalAmount', 'Comparable', 'Serializable'],
  nullCompared: 'Cannot read field "seconds" because "otherDuration" is null',
  compare(a, b) {
    return compareSeconds(a.native as bigint, b.native as bigint);
  },
  constants: { ZERO: ctx => duration(0n, ctx) },
  statics: {
    ...Object.fromEntries((['Days', 'Hours', 'Minutes', 'Seconds', 'Millis', 'Nanos'] as const).map(u => [`of${u}`, (args: JavaValue[], ctx: StdlibContext) =>
      duration(big(args[0]) * UNITS[AMOUNTS[u]].nanos + (args[1] ? big(args[1]) : 0n), ctx)])),
    of: ([n, unit], ctx) => {
      const u = unitOf(unit, ctx);
      if (!isTimeUnit(u) && u !== 'DAYS') throw new StdlibError('UnsupportedTemporalTypeException: Unit must not have an estimated duration');
      return duration(big(n) * UNITS[u].nanos, ctx);
    },
    between(args, ctx) {
      const start = temporal(args[0], ctx, `${UNTIL} "startInclusive" is null`);
      if (start.obj.className === 'LocalDate') throw unsupportedUnit('SECONDS');
      return duration(between(args[0], args[1], 'NANOS', ctx), ctx);
    },
    parse: ([v], ctx) => duration(parseDuration(text(v, 'text', ctx)), ctx),
    from: ([v], ctx) => duration(native<bigint>(v, 'Duration', ctx), ctx),
  },
  call({ ref, obj }, method, args, ctx) {
    const n = obj.native as bigint;
    const seconds = floorDivide(n, nanoseconds), nanos = n - seconds * nanoseconds;
    const change = /^(plus|minus)([A-Z][a-z]+)$/.exec(method);
    if (change) return duration(n + (change[1] === 'plus' ? 1n : -1n) * big(args[0]) * UNITS[AMOUNTS[change[2]]].nanos, ctx);
    if (Object.hasOwn(WHOLE, method)) return javaLong(seconds / WHOLE[method]);
    switch (method) {
      case 'getSeconds': return javaLong(seconds);
      case 'getNano': case 'toNanosPart': return int(nanos);
      case 'toMillis': return javaLong(long(n / 1_000_000n));
      case 'toNanos': return javaLong(long(n));
      case 'toDaysPart': return javaLong(seconds / 86_400n);
      case 'toHoursPart': return int(seconds / 3600n % 24n);
      case 'toMinutesPart': return int(seconds / 60n % 60n);
      case 'toSecondsPart': return int(seconds % 60n);
      case 'toMillisPart': return int(nanos / 1_000_000n);
      case 'isZero': return javaBool(n === 0n);
      case 'isNegative': return javaBool(n < 0n);
      case 'isPositive': return javaBool(n > 0n);
      case 'negated': return duration(-n, ctx);
      case 'abs': return n < 0n ? duration(-n, ctx) : ref;
      case 'multipliedBy': return duration(n * big(args[0]), ctx);
      case 'dividedBy': {
        const other = objectOfClass(args[0], 'Duration', ctx);
        if (args[0].kind === 'null') throw npe('divisor');
        const by = other ? other.native as bigint : big(args[0]);
        if (by === 0n) throw new StdlibError(`ArithmeticException: ${!other ? 'Cannot divide by zero' : n === 0n ? 'Division undefined' : 'Division by zero'}`);
        return other ? javaLong(n / by) : duration(n / by, ctx);
      }
      case 'plus': case 'minus': {
        const sign = method === 'plus' ? 1n : -1n;
        if (args.length === 1) return duration(n + sign * native<bigint>(args[0], 'Duration', ctx, 'Cannot invoke "java.time.Duration.getSeconds()" because "duration" is null'), ctx);
        const unit = unitOf(args[1], ctx);
        if (!isTimeUnit(unit) && unit !== 'DAYS') throw new StdlibError('UnsupportedTemporalTypeException: Unit must not have an estimated duration');
        return duration(n + sign * big(args[0]) * UNITS[unit].nanos, ctx);
      }
      case 'withSeconds': return duration(big(args[0]) * nanoseconds + nanos, ctx);
      case 'withNanos': return duration(seconds * nanoseconds + BigInt(checked('NANO_OF_SECOND', big(args[0]))), ctx);
      case 'truncatedTo': {
        const unit = unitOf(args[0], ctx), size = UNITS[unit].nanos;
        if (size > BigInt(DAY)) throw new StdlibError('UnsupportedTemporalTypeException: Unit is too large to be used for truncation');
        return duration(n / size * size, ctx);
      }
      case 'addTo': return plusAmount(args[0] as JavaObjectRef, ref, 1n, ctx);
      case 'subtractFrom': return plusAmount(args[0] as JavaObjectRef, ref, -1n, ctx);
    }
    return undefined;
  },
}, secondsHash);

const PERIOD = /^([-+]?)P(?:([-+]?\d+)Y)?(?:([-+]?\d+)M)?(?:([-+]?\d+)W)?(?:([-+]?\d+)D)?$/i;
/** An int, or Java's overflow. */
const exact = (n: number) => { if (n !== (n | 0)) throw new StdlibError('ArithmeticException: integer overflow'); return n; };

defineValue('Period', {
  supertypes: ['ChronoPeriod', 'TemporalAmount', 'Serializable'],
  constants: { ZERO: ctx => period({ years: 0, months: 0, days: 0 }, ctx) },
  statics: {
    of: ([years, months, days], ctx) => period({ years: num(years), months: num(months), days: num(days) }, ctx),
    ofYears: ([n], ctx) => period({ years: num(n), months: 0, days: 0 }, ctx),
    ofMonths: ([n], ctx) => period({ years: 0, months: num(n), days: 0 }, ctx),
    ofWeeks: ([n], ctx) => period({ years: 0, months: 0, days: exact(num(n) * 7) }, ctx),
    ofDays: ([n], ctx) => period({ years: 0, months: 0, days: num(n) }, ctx),
    between: ([a, b], ctx) => periodBetween(native<Day>(a, 'LocalDate', ctx, 'Cannot invoke "java.time.LocalDate.until(java.time.chrono.ChronoLocalDate)" because "startDateInclusive" is null'), native<Day>(b, 'LocalDate', ctx, 'temporal'), ctx),
    parse([v], ctx) {
      const m = PERIOD.exec(text(v, 'text', ctx));
      if (!m || !m.slice(2).some(p => p !== undefined)) throw new StdlibError('DateTimeParseException: Text cannot be parsed to a Period');
      const [years, months, weeks, days] = m.slice(2).map(p => Number(p ?? 0) * (m[1] === '-' ? -1 : 1));
      return period({ years: years + 0, months: months + 0, days: weeks * 7 + days }, ctx);
    },
  },
  call({ ref, obj }, method, args, ctx) {
    const p = obj.native as PeriodValue;
    const change = /^(plus|minus|with)(Years|Months|Days)$/.exec(method);
    if (change) {
      const key = change[2].toLowerCase() as keyof PeriodValue, n = num(args[0]);
      return period({ ...p, [key]: change[1] === 'with' ? n : exact(p[key] + (change[1] === 'plus' ? n : -n)) }, ctx);
    }
    const times = (n: number) => period({ years: exact(p.years * n) + 0, months: exact(p.months * n) + 0, days: exact(p.days * n) + 0 }, ctx);
    switch (method) {
      case 'getYears': return int(p.years);
      case 'getMonths': return int(p.months);
      case 'getDays': return int(p.days);
      case 'toTotalMonths': return javaLong(BigInt(p.years) * 12n + BigInt(p.months));
      case 'isZero': return javaBool(!p.years && !p.months && !p.days);
      case 'isNegative': return javaBool(p.years < 0 || p.months < 0 || p.days < 0);
      case 'negated': return times(-1);
      case 'multipliedBy': return times(num(args[0]));
      case 'normalized': {
        const all = p.years * 12 + p.months;
        return period({ years: Math.trunc(all / 12), months: all % 12, days: p.days }, ctx);
      }
      case 'plus': case 'minus': {
        if (objectOfClass(args[0], 'Duration', ctx)) throw dateError('Unit must be Years, Months or Days, but was Seconds');
        const o = native<PeriodValue>(args[0], 'Period', ctx, 'amount'), s = method === 'plus' ? 1 : -1;
        return period({ years: exact(p.years + s * o.years), months: exact(p.months + s * o.months), days: exact(p.days + s * o.days) }, ctx);
      }
      case 'addTo': return plusAmount(args[0] as JavaObjectRef, ref, 1n, ctx);
      case 'subtractFrom': return plusAmount(args[0] as JavaObjectRef, ref, -1n, ctx);
    }
    return undefined;
  },
}, (p: PeriodValue) => (p.years + ((p.months << 8) | (p.months >>> 24)) + ((p.days << 16) | (p.days >>> 16))) | 0);

// ── Year, YearMonth ──

defineValue('Year', {
  supertypes: TEMPORAL,
  ...order('Year'),
  statics: {
    of: ([n], ctx) => makeObject('Year', checked('YEAR', num(n)), ctx),
    now: (_args, ctx) => makeObject('Year', here(ctx).date.year, ctx),
    isLeap: ([n]) => javaBool(isLeap(Number(big(n)))),
    from: ([t], ctx) => makeObject('Year', from('Year', t, ctx).year!, ctx),
    parse: (args, ctx) => makeObject('Year', parsed('Year', args, ctx, p => p.fields.has('YEAR') || p.date !== undefined).fields.get('YEAR')!, ctx),
  },
  constants: { MIN_VALUE: () => javaInt(-MAX_YEAR), MAX_VALUE: () => javaInt(MAX_YEAR) },
  call(self, method, args, ctx) {
    const y = self.obj.native as number;
    switch (method) {
      case 'getValue': return int(y);
      case 'isLeap': return javaBool(isLeap(y));
      case 'length': return int(isLeap(y) ? 366 : 365);
      case 'atDay': return date(dateOfYearDay(y, num(args[0])), ctx);
      case 'atMonth': return makeObject('YearMonth', { year: y, month: checked('MONTH_OF_YEAR', monthArgument(args[0], ctx)) }, ctx);
    }
    return common(self, method, args, ctx);
  },
}, (y: number) => y);

defineValue('YearMonth', {
  supertypes: TEMPORAL,
  ...order('YearMonth'),
  statics: {
    of: ([year, month], ctx) => makeObject('YearMonth', { year: checked('YEAR', num(year)), month: checked('MONTH_OF_YEAR', monthArgument(month, ctx)) }, ctx),
    now: (_args, ctx) => { const { year, month } = here(ctx).date; return makeObject('YearMonth', { year, month }, ctx); },
    from: ([t], ctx) => { const { year, month } = from('YearMonth', t, ctx); return makeObject('YearMonth', { year, month }, ctx); },
    parse(args, ctx) {
      const { date: d, fields } = parsed('YearMonth', args, ctx, p => p.date !== undefined || (p.fields.has('YEAR') && p.fields.has('MONTH_OF_YEAR') && p.fields.get('MONTH_OF_YEAR')! >= 1 && p.fields.get('MONTH_OF_YEAR')! <= 12));
      return makeObject('YearMonth', { year: d?.year ?? fields.get('YEAR'), month: d?.month ?? fields.get('MONTH_OF_YEAR') }, ctx);
    },
  },
  call(self, method, args, ctx) {
    const { year, month } = self.obj.native as Day;
    switch (method) {
      case 'lengthOfMonth': return int(monthLength(year, month));
      case 'lengthOfYear': return int(isLeap(year) ? 366 : 365);
      case 'isLeapYear': return javaBool(isLeap(year));
      case 'isValidDay': return javaBool(num(args[0]) >= 1 && num(args[0]) <= monthLength(year, month));
      case 'atDay': return date(dateOf(year, month, num(args[0])), ctx);
      case 'atEndOfMonth': return date({ year, month, day: monthLength(year, month) }, ctx);
    }
    return parts(self, method, args, ctx);
  },
}, (m: Day) => m.year ^ (m.month << 27));

// ── DayOfWeek, Month ──

/** getDisplayName(style, locale), for both. */
function displayName(field: string, value: number, args: JavaValue[], ctx: StdlibContext): JavaValue {
  ordinal(args[0], 'TextStyle', ctx, 'style');
  const style = objectOfClass(args[0], 'TextStyle', ctx)!.enumConstant!.name.replace('_STANDALONE', '') as 'FULL' | 'SHORT' | 'NARROW';
  return javaString(names(field, style, localeTag(args[1], ctx))[value - 1]);
}
const turned = (at: number, by: bigint, size: number) => Number(((BigInt(at) + by) % BigInt(size) + BigInt(size)) % BigInt(size));

defineEnum('DayOfWeek', WEEKDAYS, {
  package: 'java.time',
  supertypes: ['TemporalAccessor', 'TemporalAdjuster'],
  statics: {
    of([n], ctx) {
      if (num(n) < 1 || num(n) > 7) throw dateError(`Invalid value for DayOfWeek: ${num(n)}`);
      return weekdayOf(num(n), ctx);
    },
    from: ([t], ctx) => weekdayOf(fieldOf(from('DayOfWeek', t, ctx), 'DAY_OF_WEEK')!, ctx),
  },
  call(self, method, args, ctx) {
    const at = self.obj.enumConstant!.ordinal;
    switch (method) {
      case 'getValue': return int(at + 1);
      case 'plus': case 'minus': return weekdayOf(turned(at, method === 'plus' ? big(args[0]) : -big(args[0]), 7) + 1, ctx);
      case 'getDisplayName': return displayName('DAY_OF_WEEK', at + 1, args, ctx);
      case 'get': case 'getLong': case 'isSupported': return common(self, method, args, ctx);
    }
    return undefined;
  },
});

defineEnum('Month', MONTHS, {
  package: 'java.time',
  supertypes: ['TemporalAccessor', 'TemporalAdjuster'],
  statics: {
    of([n], ctx) {
      if (num(n) < 1 || num(n) > 12) throw dateError(`Invalid value for MonthOfYear: ${num(n)}`);
      return monthOf(num(n), ctx);
    },
    from: ([t], ctx) => monthOf(from('Month', t, ctx).month!, ctx),
  },
  call(self, method, args, ctx) {
    const n = self.obj.enumConstant!.ordinal + 1;
    switch (method) {
      case 'getValue': return int(n);
      case 'plus': case 'minus': return monthOf(turned(n - 1, method === 'plus' ? big(args[0]) : -big(args[0]), 12) + 1, ctx);
      case 'length': return int(monthLength(args[0].kind === 'primitive' && args[0].value ? 2000 : 2001, n));
      case 'minLength': return int(monthLength(2001, n));
      case 'maxLength': return int(monthLength(2000, n));
      case 'firstDayOfYear': return int(dayOfYear({ year: args[0].kind === 'primitive' && args[0].value ? 2000 : 2001, month: n, day: 1 }));
      case 'firstMonthOfQuarter': return monthOf(n - (n - 1) % 3, ctx);
      case 'getDisplayName': return displayName('MONTH_OF_YEAR', n, args, ctx);
      case 'get': case 'getLong': case 'isSupported': return common(self, method, args, ctx);
    }
    return undefined;
  },
});

// ── java.time.temporal ──

defineEnum('ChronoUnit', Object.keys(UNITS), {
  package: 'java.time.temporal',
  supertypes: ['TemporalUnit'],
  text: obj => UNITS[obj.enumConstant!.name].text,
  call({ obj }, method, args, ctx) {
    const unit = obj.enumConstant!.name;
    switch (method) {
      case 'between': return javaLong(long(between(args[0], args[1], unit, ctx)));
      case 'getDuration': return duration(UNITS[unit].nanos, ctx);
      case 'isTimeBased': return javaBool(isTimeUnit(unit));
      case 'isDateBased': return javaBool(!isTimeUnit(unit) && unit !== 'FOREVER');
      case 'isDurationEstimated': return javaBool(!isTimeUnit(unit));
    }
    return undefined;
  },
});

const TIME_FIELDS = Object.keys(FIELDS).indexOf('AMPM_OF_DAY');
defineEnum('ChronoField', Object.keys(FIELDS), {
  package: 'java.time.temporal',
  supertypes: ['TemporalField'],
  text: obj => FIELDS[obj.enumConstant!.name].text,
  call({ obj }, method, args) {
    const { name, ordinal: at } = obj.enumConstant!;
    switch (method) {
      case 'isTimeBased': return javaBool(at <= TIME_FIELDS);
      case 'isDateBased': return javaBool(at > TIME_FIELDS && at < Object.keys(FIELDS).indexOf('INSTANT_SECONDS'));
      case 'checkValidValue': return javaLong(BigInt(checked(name, big(args[0]))));
      case 'checkValidIntValue': return int(checked(name, big(args[0])));
    }
    return undefined;
  },
});

/** A TemporalAdjuster of the library's: what it does to a date, and its card's text. */
function adjuster(kind: string, day: JavaValue | undefined, change: (d: Day) => Day, ctx: StdlibContext): JavaValue {
  return makeObject('TemporalAdjuster', change, ctx, [['kind', javaString(kind)], ...(day ? [['day', day] as [string, JavaValue]] : [])]);
}
const shift = (d: Day, days: number) => dateOfEpochDay(epochDay(d) + days);
const adjusters: Record<string, (d: Day) => Day> = {
  firstDayOfMonth: d => ({ ...d, day: 1 }),
  lastDayOfMonth: d => ({ ...d, day: monthLength(d.year, d.month) }),
  firstDayOfNextMonth: d => plusMonths({ ...d, day: 1 }, 1n),
  firstDayOfYear: d => ({ year: d.year, month: 1, day: 1 }),
  lastDayOfYear: d => ({ year: d.year, month: 12, day: 31 }),
  firstDayOfNextYear: d => ({ year: checked('YEAR', d.year + 1), month: 1, day: 1 }),
};
/** The nth such day of the month (from the end for a negative n; 0 is the last of the month before). */
const nthInMonth = (d: Day, n: number, day: number): Day => {
  if (n >= 0) {
    const first = { ...d, day: 1 };
    return shift(first, (day - weekday(epochDay(first)) + 7) % 7 + (n - 1) * 7);
  }
  const last = { ...d, day: monthLength(d.year, d.month) };
  return shift(last, -((weekday(epochDay(last)) - day + 7) % 7) + (n + 1) * 7);
};

defineClass('TemporalAdjusters', {
  package: 'java.time.temporal',
  statics: {
    ...Object.fromEntries(Object.entries(adjusters).map(([name, change]) => [name, (_args: JavaValue[], ctx: StdlibContext) => adjuster(name, undefined, change, ctx)])),
    ...Object.fromEntries(['next', 'nextOrSame', 'previous', 'previousOrSame', 'firstInMonth', 'lastInMonth'].map(name => [name, ([v]: JavaValue[], ctx: StdlibContext) => {
      const day = ordinal(v, 'DayOfWeek', ctx, 'Cannot invoke "java.time.DayOfWeek.getValue()" because "dayOfWeek" is null') + 1;
      return adjuster(name, v, d => {
        const today = weekday(epochDay(d));
        const ahead = (day - today + 7) % 7, back = (today - day + 7) % 7;
        switch (name) {
          case 'next': return shift(d, ahead || 7);
          case 'nextOrSame': return shift(d, ahead);
          case 'previous': return shift(d, -(back || 7));
          case 'previousOrSame': return shift(d, -back);
          default: return nthInMonth(d, name === 'firstInMonth' ? 1 : -1, day);
        }
      }, ctx);
    }])),
    dayOfWeekInMonth: ([n, v], ctx) => { const day = ordinal(v, 'DayOfWeek', ctx, 'Cannot invoke "java.time.DayOfWeek.getValue()" because "dayOfWeek" is null') + 1; return adjuster('dayOfWeekInMonth', v, d => nthInMonth(d, num(n), day), ctx); },
    ofDateAdjuster: ([fn], ctx) => adjuster('ofDateAdjuster', undefined, d => native<Day>(applyFunction(fn, 'apply', [date(d, ctx)], ctx), 'LocalDate', ctx), ctx),
  },
});
defineClass('TemporalAdjuster', {
  package: 'java.time.temporal',
  immutable: true,
  call: ({ ref }, method, args, ctx) => (method === 'adjustInto' ? adjusted(args[0] as JavaObjectRef, ref, ctx) : undefined),
});

// ── java.time.format ──

defineEnum('TextStyle', ['FULL', 'FULL_STANDALONE', 'SHORT', 'SHORT_STANDALONE', 'NARROW', 'NARROW_STANDALONE'], { package: 'java.time.format' });
defineEnum('FormatStyle', ['FULL', 'LONG', 'MEDIUM', 'SHORT'], { package: 'java.time.format' });
defineEnum('ResolverStyle', ['STRICT', 'SMART', 'LENIENT'], { package: 'java.time.format' });

const formatter = (f: Formatter, ctx: StdlibContext) => makeObject('DateTimeFormatter', f, ctx);
const styleName = (v: JavaValue | undefined, ctx: StdlibContext) => { ordinal(v, 'FormatStyle', ctx, 'style'); return objectOfClass(v, 'FormatStyle', ctx)!.enumConstant!.name; };

defineClass('DateTimeFormatter', {
  package: 'java.time.format',
  immutable: true,
  value: true,
  constants: Object.fromEntries(Object.entries(ISO).map(([name, f]) => [name, (ctx: StdlibContext) => formatter(f, ctx)])),
  statics: {
    ofPattern: ([pattern, locale], ctx) => formatter(ofPattern(text(pattern, 'pattern', ctx), localeTag(locale, ctx)), ctx),
    ofLocalizedDate: ([style], ctx) => formatter(ofLocalized(styleName(style, ctx), undefined), ctx),
    ofLocalizedTime: ([style], ctx) => formatter(ofLocalized(undefined, styleName(style, ctx)), ctx),
    ofLocalizedDateTime: ([d, t], ctx) => formatter(ofLocalized(styleName(d, ctx), styleName(t ?? d, ctx)), ctx),
  },
  text: obj => formatterText(obj.native as Formatter),
  label: obj => `DateTimeFormatter ${(obj.native as Formatter).source}`,
  call({ obj }, method, args, ctx) {
    const f = obj.native as Formatter;
    switch (method) {
      case 'format': {
        const t = temporal(args[0], ctx);
        return javaString(format(f, t.moment, t.text));
      }
      case 'withLocale': return formatter({ ...f, locale: localeTag(args[0], ctx) }, ctx);
      case 'withResolverStyle': {
        const style = ordinal(args[0], 'ResolverStyle', ctx, 'resolverStyle');
        return style === 2 ? undefined : formatter({ ...f, strict: style === 0 }, ctx);
      }
    }
    return undefined;
  },
});


