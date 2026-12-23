/**
 * java.time's arithmetic (#118), on plain values: the ISO calendar's dates,
 * times of day as nanoseconds since midnight, their fields and units, and
 * Java's messages for the values it refuses. time.ts makes the library's
 * classes of them, timeFormat.ts formats and parses them.
 */

import { StdlibError } from './context';

export interface Day { year: number; month: number; day: number }
export interface DateTime { date: Day; time: number }
/** What a temporal object knows, for its fields: a LocalDate has the first three, a LocalTime `time`, a DayOfWeek `weekday`. */
export interface Moment { year?: number; month?: number; day?: number; time?: number; weekday?: number }

export const SECOND = 1_000_000_000;
export const DAY = 86_400 * SECOND;
export const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
export const WEEKDAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
export const MAX_YEAR = 999_999_999;

export const dateError = (message: string) => new StdlibError(`DateTimeException: ${message}`);

// ── Fields ──

/** ChronoField's constants, in order, as they print and the values each may have. */
export const FIELDS: Record<string, { text: string; min: number; max: number; range?: string }> = {
  NANO_OF_SECOND: { text: 'NanoOfSecond', min: 0, max: SECOND - 1 },
  NANO_OF_DAY: { text: 'NanoOfDay', min: 0, max: DAY - 1 },
  MICRO_OF_SECOND: { text: 'MicroOfSecond', min: 0, max: 999_999 },
  MICRO_OF_DAY: { text: 'MicroOfDay', min: 0, max: DAY / 1000 - 1 },
  MILLI_OF_SECOND: { text: 'MilliOfSecond', min: 0, max: 999 },
  MILLI_OF_DAY: { text: 'MilliOfDay', min: 0, max: DAY / 1_000_000 - 1 },
  SECOND_OF_MINUTE: { text: 'SecondOfMinute', min: 0, max: 59 },
  SECOND_OF_DAY: { text: 'SecondOfDay', min: 0, max: 86_399 },
  MINUTE_OF_HOUR: { text: 'MinuteOfHour', min: 0, max: 59 },
  MINUTE_OF_DAY: { text: 'MinuteOfDay', min: 0, max: 1439 },
  HOUR_OF_AMPM: { text: 'HourOfAmPm', min: 0, max: 11 },
  CLOCK_HOUR_OF_AMPM: { text: 'ClockHourOfAmPm', min: 1, max: 12 },
  HOUR_OF_DAY: { text: 'HourOfDay', min: 0, max: 23 },
  CLOCK_HOUR_OF_DAY: { text: 'ClockHourOfDay', min: 1, max: 24 },
  AMPM_OF_DAY: { text: 'AmPmOfDay', min: 0, max: 1 },
  DAY_OF_WEEK: { text: 'DayOfWeek', min: 1, max: 7 },
  ALIGNED_DAY_OF_WEEK_IN_MONTH: { text: 'AlignedDayOfWeekInMonth', min: 1, max: 7 },
  ALIGNED_DAY_OF_WEEK_IN_YEAR: { text: 'AlignedDayOfWeekInYear', min: 1, max: 7 },
  DAY_OF_MONTH: { text: 'DayOfMonth', min: 1, max: 31, range: '1 - 28/31' },
  DAY_OF_YEAR: { text: 'DayOfYear', min: 1, max: 366, range: '1 - 365/366' },
  EPOCH_DAY: { text: 'EpochDay', min: -365_243_219_162, max: 365_241_780_471 },
  ALIGNED_WEEK_OF_MONTH: { text: 'AlignedWeekOfMonth', min: 1, max: 5, range: '1 - 4/5' },
  ALIGNED_WEEK_OF_YEAR: { text: 'AlignedWeekOfYear', min: 1, max: 53 },
  MONTH_OF_YEAR: { text: 'MonthOfYear', min: 1, max: 12 },
  PROLEPTIC_MONTH: { text: 'ProlepticMonth', min: -MAX_YEAR * 12, max: MAX_YEAR * 12 + 11 },
  YEAR_OF_ERA: { text: 'YearOfEra', min: 1, max: 1_000_000_000, range: '1 - 999999999/1000000000' },
  YEAR: { text: 'Year', min: -MAX_YEAR, max: MAX_YEAR },
  ERA: { text: 'Era', min: 0, max: 1 },
  INSTANT_SECONDS: { text: 'InstantSeconds', min: -Infinity, max: Infinity },
  OFFSET_SECONDS: { text: 'OffsetSeconds', min: -64_800, max: 64_800 },
};

/** The value, if the field can have it. */
export function checked(field: string, value: number | bigint): number {
  const { text, min, max, range } = FIELDS[field];
  if (value < min || value > max) throw dateError(`Invalid value for ${text} (valid values ${range ?? `${min} - ${max}`}): ${value}`);
  return Number(value);
}

export const unsupportedField = (field: string) => new StdlibError(`UnsupportedTemporalTypeException: Unsupported field: ${FIELDS[field]?.text ?? field}`);

/** A field's value, undefined where the temporal has no such field. QUARTER is IsoFields'. */
export function fieldOf(m: Moment, field: string): number | undefined {
  const { year, month, day, time } = m;
  switch (field) {
    case 'YEAR': return year;
    case 'YEAR_OF_ERA': return year === undefined ? undefined : year >= 1 ? year : 1 - year;
    case 'ERA': return year === undefined ? undefined : year >= 1 ? 1 : 0;
    case 'MONTH_OF_YEAR': return month;
    case 'QUARTER': return month === undefined ? undefined : Math.ceil(month / 3);
    case 'PROLEPTIC_MONTH': return year === undefined || month === undefined ? undefined : year * 12 + month - 1;
    case 'DAY_OF_WEEK': return m.weekday ?? (day === undefined ? undefined : weekday(epochDay(m as Day)));
  }
  if (day !== undefined) {
    const date = m as Day;
    switch (field) {
      case 'DAY_OF_MONTH': return day;
      case 'DAY_OF_YEAR': return dayOfYear(date);
      case 'EPOCH_DAY': return epochDay(date);
      case 'ALIGNED_WEEK_OF_MONTH': return Math.floor((day - 1) / 7) + 1;
      case 'ALIGNED_WEEK_OF_YEAR': return Math.floor((dayOfYear(date) - 1) / 7) + 1;
      case 'ALIGNED_DAY_OF_WEEK_IN_MONTH': return (day - 1) % 7 + 1;
      case 'ALIGNED_DAY_OF_WEEK_IN_YEAR': return (dayOfYear(date) - 1) % 7 + 1;
    }
  }
  if (time === undefined) return undefined;
  const hour = Math.floor(time / (3600 * SECOND));
  switch (field) {
    case 'HOUR_OF_DAY': return hour;
    case 'CLOCK_HOUR_OF_DAY': return hour || 24;
    case 'HOUR_OF_AMPM': return hour % 12;
    case 'CLOCK_HOUR_OF_AMPM': return hour % 12 || 12;
    case 'AMPM_OF_DAY': return hour < 12 ? 0 : 1;
    case 'MINUTE_OF_HOUR': return Math.floor(time / (60 * SECOND)) % 60;
    case 'MINUTE_OF_DAY': return Math.floor(time / (60 * SECOND));
    case 'SECOND_OF_MINUTE': return Math.floor(time / SECOND) % 60;
    case 'SECOND_OF_DAY': return Math.floor(time / SECOND);
    case 'NANO_OF_SECOND': return time % SECOND;
    case 'MICRO_OF_SECOND': return Math.floor(time % SECOND / 1000);
    case 'MILLI_OF_SECOND': return Math.floor(time % SECOND / 1_000_000);
    case 'NANO_OF_DAY': return time;
    case 'MICRO_OF_DAY': return Math.floor(time / 1000);
    case 'MILLI_OF_DAY': return Math.floor(time / 1_000_000);
  }
  return undefined;
}

// ── Dates ──

export const isLeap = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
export const monthLength = (year: number, month: number) => (month === 2 ? (isLeap(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31);
/** Days from 1970-01-01, by years that start in March. */
export function epochDay({ year, month, day }: Day): number {
  const y = month > 2 ? year : year - 1;
  const m = (month + 9) % 12;
  return y * 365 + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) + Math.floor((m * 306 + 5) / 10) + day - 1 - 719_468;
}
export const dateOfEpochDay = (n: number | bigint): Day => civil(checked('EPOCH_DAY', n));
function civil(n: number): Day {
  const days = n + 719_468;
  let year = Math.floor((10_000 * days + 14_780) / 3_652_425);
  let rest = 0;
  // The estimate can be a year too late.
  for (; ; year--) {
    rest = days - (365 * year + Math.floor(year / 4) - Math.floor(year / 100) + Math.floor(year / 400));
    if (rest >= 0) break;
  }
  const m = Math.floor((100 * rest + 52) / 3060);
  const month = (m + 2) % 12 + 1;
  return { year: year + (month <= 2 ? 1 : 0), month, day: rest - Math.floor((m * 306 + 5) / 10) + 1 };
}
/** 1 (Monday) to 7. */
export const weekday = (epoch: number) => ((epoch + 3) % 7 + 7) % 7 + 1;
export const dayOfYear = (d: Day) => epochDay(d) - epochDay({ year: d.year, month: 1, day: 1 }) + 1;

/** LocalDate.of(…), which says what is wrong with a date there isn't. */
export function dateOf(year: number | bigint, month: number | bigint, day: number | bigint): Day {
  const d = { year: checked('YEAR', year), month: checked('MONTH_OF_YEAR', month), day: checked('DAY_OF_MONTH', day) };
  if (d.day > monthLength(d.year, d.month)) {
    throw dateError(d.day === 29 ? `Invalid date 'February 29' as '${d.year}' is not a leap year` : `Invalid date '${MONTHS[d.month - 1]} ${d.day}'`);
  }
  return d;
}
export function dateOfYearDay(year: number | bigint, day: number | bigint): Day {
  const y = checked('YEAR', year);
  if (checked('DAY_OF_YEAR', day) === 366 && !isLeap(y)) throw dateError(`Invalid date 'DayOfYear 366' as '${y}' is not a leap year`);
  return dateOfEpochDay(epochDay({ year: y, month: 1, day: 1 }) + Number(day) - 1);
}
/** The date, or the last day of the month where it hasn't so many. */
export const clamped = (year: number, month: number, day: number): Day => ({ year, month, day: Math.min(day, monthLength(year, month)) });
export function plusMonths(d: Day, months: bigint): Day {
  const all = BigInt(d.year) * 12n + BigInt(d.month - 1) + months;
  const month = ((all % 12n) + 12n) % 12n;
  return clamped(checked('YEAR', (all - month) / 12n), Number(month) + 1, d.day);
}

export function compareDates(a: Day, b: Day): number {
  return a.year - b.year || a.month - b.month || a.day - b.day;
}

/** The whole months and then the days from one date to another, as Period.between counts them. */
export function monthsAndDays(a: Day, b: Day): { months: number; days: number } {
  let months = (b.year - a.year) * 12 + b.month - a.month;
  let days = b.day - a.day;
  if (months > 0 && days < 0) {
    months--;
    days = epochDay(b) - epochDay(plusMonths(a, BigInt(months)));
  } else if (months < 0 && days > 0) {
    months++;
    days -= monthLength(b.year, b.month);
  }
  return { months, days };
}

// ── Units ──

const YEAR_SECONDS = 31_556_952n;
/** ChronoUnit's constants, in order: how each prints, its length in nanoseconds (estimated from a day on, but for DAYS and WEEKS), and its days or months. */
export const UNITS: Record<string, { text: string; nanos: bigint; days?: bigint; months?: bigint }> = (() => {
  const s = BigInt(SECOND);
  return {
    NANOS: { text: 'Nanos', nanos: 1n },
    MICROS: { text: 'Micros', nanos: 1000n },
    MILLIS: { text: 'Millis', nanos: 1_000_000n },
    SECONDS: { text: 'Seconds', nanos: s },
    MINUTES: { text: 'Minutes', nanos: 60n * s },
    HOURS: { text: 'Hours', nanos: 3600n * s },
    HALF_DAYS: { text: 'HalfDays', nanos: 43_200n * s },
    DAYS: { text: 'Days', nanos: BigInt(DAY), days: 1n },
    WEEKS: { text: 'Weeks', nanos: 7n * BigInt(DAY), days: 7n },
    MONTHS: { text: 'Months', nanos: YEAR_SECONDS / 12n * s, months: 1n },
    YEARS: { text: 'Years', nanos: YEAR_SECONDS * s, months: 12n },
    DECADES: { text: 'Decades', nanos: 10n * YEAR_SECONDS * s, months: 120n },
    CENTURIES: { text: 'Centuries', nanos: 100n * YEAR_SECONDS * s, months: 1200n },
    MILLENNIA: { text: 'Millennia', nanos: 1000n * YEAR_SECONDS * s, months: 12_000n },
    ERAS: { text: 'Eras', nanos: 1_000_000_000n * YEAR_SECONDS * s },
    FOREVER: { text: 'Forever', nanos: 9_223_372_036_854_775_807n * s + s - 1n },
  };
})();
export const isTimeUnit = (unit: string) => UNITS[unit].days === undefined && UNITS[unit].months === undefined && UNITS[unit].nanos < BigInt(DAY);
export const unsupportedUnit = (unit: string) => new StdlibError(`UnsupportedTemporalTypeException: Unsupported unit: ${UNITS[unit].text}`);

/** The amount, if it fits a Java long. */
export function long(n: bigint): bigint {
  if (n !== BigInt.asIntN(64, n)) throw new StdlibError('ArithmeticException: long overflow');
  return n;
}

/** A year so many eras later: the same year of the other era, or Java's complaint. */
export function inEra(year: number, eras: bigint): number {
  const era = year >= 1 ? 1n : 0n;
  return checked('ERA', era + eras) === Number(era) ? year : 1 - year;
}

export function plusToDate(d: Day, amount: bigint, unit: string): Day {
  const { days, months } = UNITS[unit];
  if (days) {
    const all = long(BigInt(epochDay(d)) + long(amount * days));
    // Java counts within the next month before it counts from 1970.
    if (all > FIELDS.EPOCH_DAY.max && BigInt(d.day) + amount * days < 60n) checked('YEAR', d.year + 1);
    return dateOfEpochDay(all);
  }
  if (months && months >= 12n) return clamped(checked('YEAR', BigInt.asIntN(64, BigInt(d.year) + long(amount * (months / 12n)))), d.month, d.day);
  if (months) return plusMonths(d, amount);
  if (unit === 'ERAS') return clamped(inEra(d.year, amount), d.month, d.day);
  throw unsupportedUnit(unit);
}
export function plusToTime(time: number, amount: bigint, unit: string): number {
  if (!isTimeUnit(unit)) throw unsupportedUnit(unit);
  const day = BigInt(DAY);
  return Number((((BigInt(time) + amount * UNITS[unit].nanos) % day) + day) % day);
}
const nanosOf = (t: DateTime) => BigInt(epochDay(t.date)) * BigInt(DAY) + BigInt(t.time);
export function plusToDateTime(t: DateTime, amount: bigint, unit: string): DateTime {
  if (!isTimeUnit(unit)) return { date: plusToDate(t.date, amount, unit), time: t.time };
  // As the JDK counts them: past 256 half-days it takes each 256 for one day.
  const n = unit === 'HALF_DAYS' ? amount / 256n * 2n + amount % 256n : amount;
  const all = nanosOf(t) + n * UNITS[unit].nanos;
  const time = ((all % BigInt(DAY)) + BigInt(DAY)) % BigInt(DAY);
  return { date: dateOfEpochDay((all - time) / BigInt(DAY)), time: Number(time) };
}

export function datesBetween(a: Day, b: Day, unit: string): bigint {
  const { days, months } = UNITS[unit];
  if (days) return BigInt(epochDay(b) - epochDay(a)) / days;
  // A month is whole once the same day of the month is reached.
  if (months) return BigInt(Math.trunc((((b.year - a.year) * 12 + b.month - a.month) * 32 + b.day - a.day) / 32)) / months;
  if (unit === 'ERAS') return BigInt((b.year >= 1 ? 1 : 0) - (a.year >= 1 ? 1 : 0));
  throw unsupportedUnit(unit);
}
export function timesBetween(a: number, b: number, unit: string): bigint {
  if (!isTimeUnit(unit)) throw unsupportedUnit(unit);
  return BigInt(b - a) / UNITS[unit].nanos;
}
export function dateTimesBetween(a: DateTime, b: DateTime, unit: string): bigint {
  if (isTimeUnit(unit)) return (nanosOf(b) - nanosOf(a)) / UNITS[unit].nanos;
  // A day is whole once the same time of day is reached.
  const order = compareDates(b.date, a.date);
  const short = order > 0 && b.time < a.time ? -1 : order < 0 && b.time > a.time ? 1 : 0;
  return datesBetween(a.date, short ? dateOfEpochDay(epochDay(b.date) + short) : b.date, unit);
}

// ── Text ──

const pad = (n: number, width: number) => String(n).padStart(width, '0');
export function dateText({ year, month, day }: Day): string {
  return `${yearText(year)}-${pad(month, 2)}-${pad(day, 2)}`;
}
export const yearText = (year: number) => (Math.abs(year) < 1000 ? `${year < 0 ? '-' : ''}${pad(Math.abs(year), 4)}` : `${year > 9999 ? '+' : ''}${year}`);
/** `10:15`, `10:15:30`, `10:15:30.123456`: what isn't zero, the fraction in groups of three. */
export function timeText(time: number): string {
  const seconds = Math.floor(time / SECOND), nanos = time % SECOND;
  let text = `${pad(Math.floor(seconds / 3600), 2)}:${pad(Math.floor(seconds / 60) % 60, 2)}`;
  if (seconds % 60 || nanos) text += `:${pad(seconds % 60, 2)}`;
  return nanos ? `${text}.${fraction(nanos)}` : text;
}
const fraction = (nanos: number) => pad(nanos, 9).replace(/(?:000)+$/, '');

/** PT8H6M12.345S: a Duration of so many nanoseconds. */
export function durationText(n: bigint): string {
  if (n === 0n) return 'PT0S';
  const size = n < 0n ? -n : n, sign = n < 0n ? '-' : '';
  const s = BigInt(SECOND);
  const seconds = size / s, nanos = Number(size % s);
  const part = (value: bigint, letter: string) => (value ? `${sign}${value}${letter}` : '');
  const rest = seconds % 60n;
  return `PT${part(seconds / 3600n, 'H')}${part(seconds / 60n % 60n, 'M')}${rest || nanos ? `${sign}${rest}${nanos ? `.${pad(nanos, 9).replace(/0+$/, '')}` : ''}S` : ''}`;
}
export function periodText(p: { years: number; months: number; days: number }): string {
  const text = `${p.years ? `${p.years}Y` : ''}${p.months ? `${p.months}M` : ''}${p.days ? `${p.days}D` : ''}`;
  return `P${text || '0D'}`;
}

/** 2024-01-05T14:03:09Z: an Instant, from its nanoseconds since 1970. */
export function instantText(n: bigint): string {
  const time = Number(((n % BigInt(DAY)) + BigInt(DAY)) % BigInt(DAY));
  // An instant can be a year before or after every LocalDate.
  const date = civil(Number((n - BigInt(time)) / BigInt(DAY)));
  const seconds = Math.floor(time / SECOND);
  return `${dateText(date)}T${pad(Math.floor(seconds / 3600), 2)}:${pad(Math.floor(seconds / 60) % 60, 2)}:${pad(seconds % 60, 2)}${time % SECOND ? `.${fraction(time % SECOND)}` : ''}Z`;
}
