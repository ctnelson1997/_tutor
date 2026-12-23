/**
 * Random calls of the emulated Java library, compared with JDK 21: it finds
 * what nobody thought to write a case for (#104, #107, #114, #115 and #117
 * were found this way).
 *
 *   npx tsx scripts/java-fuzz.ts                    # seed 1, every kind, about 20 s
 *   npx tsx scripts/java-fuzz.ts 7                  # another seed, other programs
 *   npx tsx scripts/java-fuzz.ts 7 list,scanner 20  # these kinds, 20 programs each
 *
 * A program is some 50 statements, each filled in from a template: `{small}`
 * is a random value of the pool of that name. Its output is compared
 * statement by statement, and the first difference of each program is printed
 * with the statement that made it (what follows a wrong state is wrong too).
 * The same seed gives the same programs. Exits 1 if anything differs. A real
 * difference belongs in the corpus or the snippets, with an issue.
 *
 * Needs JDK 21 (JAVA_BIN).
 */
import { runJava } from '../src/engines/java/run';
import { checkJdk21, runJavaBatch } from './java-batch';

/** Values a template's `{name}` stands for. They may have placeholders themselves. */
const POOLS: Record<string, readonly (string | number)[]> = {
  small: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  index: [-1, 0, 1, 2, 3, 4, 5, 6, 7],
  near: [0, 1, 2, 3],
  wide: [-1, 0, 1, 2, 3, 4, 5, 6, 8, 11, 13],
  bit: [-1, 0, 1, 2, 3, 7, 8, 31, 32, 63, 64, 65, 100, 127, 128, 130, 200],
  bits: [0, 1, 10, 64, 65, 200, -1],
  tens: [0, 2, 5, 9, 10, 11, 14, 17, 20, 23, 28, 30],
  int: [0, 1, -1, 7, -13, 100, 2147483647, '-2147483648', 65, 31, 1000000, '0x7f', -999, 512],
  long: ['0L', '1L', '-1L', '9223372036854775807L', '-9223372036854775808L', '4294967296L', '1234567890123L', '-77L'],
  double: ['0.0', '-0.0', '1.5', '-2.5', '0.1', '1e10', '1e-5', '1.0/3', '123456.789', 'Double.NaN', 'Double.POSITIVE_INFINITY', '3.0', '1e300', '100.0', '0.001', '1e7', '12345678.9'],
  float: ['0f', '1.5f', '0.1f', '-3.7f', '1e10f', '16777217f', '3f', '0.3f'],
  char: [`'a'`, `'Z'`, `'0'`, `' '`, `'\\n'`, `'z'`],
  anyChar: [`'a'`, `'Z'`, `'5'`, `' '`, `'_'`, `'é'`, `'ß'`, `'\\t'`, `'\\u0000'`, `'Σ'`, `'$'`, `'٣'`, `'Ⅷ'`, `'中'`, `'ǅ'`],
  radix: [2, 8, 10, 16, 36],
  text: ['"Hello, World"', '""', '" "', '"a,b,,c,,"', '"aaa"', '"  pad  "', '"Mississippi"', '"ÀÉ straße"', '"x"', '"12abc34"', '"a.b.c"', '"TAB\\tNL\\n"', '"😀ok"'],
  part: ['"a"', '"l"', '"ss"', '"b"', '"ab"', '""', '"x"', '","', '{text}'],
  regex: ['","', '""', '"a"', '"\\\\s+"', '"[aeiou]"', '"\\\\d+"', '"."', '"(a)(b)?"', '"s+"', '"\\\\."', '"^"', '"$"', '"\\\\b"', '"x*"', '"(?i)A"', '"{atom}{times}{atom}{times}"', '"{atom}{times}{atom}"'],
  atom: ['a', 'b', '.', '\\\\d', '\\\\w', '\\\\s', '[abc]', '[^a]', '(a|b)', '(?:ab)', '(b)', '\\\\b', '[0-9]', 'x', '\\\\W', '[\\\\w.]', '(?<n>a)', '\\\\.', '-', '\\\\D', '(?=b)', '(?!a)', '(?<=a)', '\\\\p{Upper}', '\\\\p{L}', '\\\\t', '$', '^', '[a-z&&[^aeiou]]', '[^\\\\w ]', '[a-c[x-z]]', '\\\\Z', '\\\\S', '\\\\R', '(?>a+)', '(?i:A)', '(?m)$', '(?s).', '😀', '[^,]', '\\\\B', '(?<!a)', '\\\\p{Punct}', '\\\\Qa.\\\\E', '[-a]', '{2}'],
  times: ['', '', '', '*', '+', '?', '{1,2}', '*?', '+?', '{2}', '*+', '?+', '{1,}', '??'],
  number: ['"12"', '"-0"', '"+5"', '""', '" 7"', '"2147483648"', '"-2147483648"', '"1e3"', '"1.5"', '"ff"', '"0x1F"', '"-7f"', '"NaN"', '"true"', '"TRUE "', '"1_000"', '"9223372036854775807"', '"zz"', '"101"', '".5"', '"5."', '"-.5e-3"', '"128"', '"0.1f"', '"010"'],
  flags: ['', '', '-', '0', '+', ',', ' ', '(', '#', '+0', '-,', '0,', '+,', '(,', '-+', '+ ', '-0', '#,', '-(,+'],
  width: ['', '', 5, 10, 12, 1],
  precision: ['', '', '.0', '.1', '.2', '.3', '.6'],
  conversion: ['d', 'x', 'o', 'f', 'e', 'g', 'a', 's', 'b', 'c', 'h', 'X', 'E', 'G', 'A', 'S', 'B', 'C', 'H', '%', 'n', 'y', 'D', 'F', '-', ' ', '1$s', '<d'],
  value: [5, -5, 0, "'c'", '"str"', 2.5, -0.0, 0.05, 1234567.891, 'true', '(Object) null', '5L', '-77L', '1.5f', 'Double.NaN', '-1.0 / 0', '(byte) -3', '(short) 300', 128512, 1e-7],
  key: ['"a"', '"b"', '"Aa"', '"BB"', '"zeta"', '"k1"', '"k2"', '"key17"', '"C#"', '"Bb"', '"hello"', '""'],
  token: [12, -3, '+7', 4.5, '1e3', 'abc', 'true', 'FALSE', 9999999999, '1,234', '.5', '0x1F', '007', '-', 'a1', '3.', '12abc', '1_0', '99999999999999999999'],
  gap: [' ', ' ', '\\n', '\\n', '  ', '\\n\\n', '\\t', ' \\n'],
  List: ['ArrayList', 'LinkedList', 'Vector', 'CopyOnWriteArrayList'],
  Map: ['HashMap', 'TreeMap', 'LinkedHashMap', 'Hashtable', 'ConcurrentHashMap', 'ConcurrentHashMap'],
  Queue: ['ArrayBlockingQueue<>(5)', 'LinkedBlockingQueue<>()', 'ConcurrentLinkedQueue<>()', 'LinkedBlockingQueue<>(4)'],
  Deque: ['ArrayDeque', 'LinkedList'],
  big: ['BigInteger.ZERO', 'BigInteger.ONE', 'BigInteger.TEN', 'new BigInteger("123456789012345678901234567890")', 'BigInteger.valueOf({int})', 'BigInteger.valueOf({long})', 'BigInteger.TWO.pow({tens})', 'new BigInteger("-98765432109876543210")', 'BigInteger.valueOf({small})', 'BigInteger.valueOf(-{small})'],
  dec: ['new BigDecimal("{digits}")', 'new BigDecimal("-{digits}")', 'new BigDecimal("{digits}")', 'new BigDecimal("{digits}E{exp}")', 'BigDecimal.valueOf({double})', 'BigDecimal.valueOf({small})', 'BigDecimal.ZERO', 'new BigDecimal("0.00")', 'BigDecimal.TEN', 'new BigDecimal(0.1)', 'BigDecimal.valueOf({int}, {near})'],
  digits: ['0', '1', '2', '3', '7', '0.1', '0.5', '1.5', '2.50', '9.99', '99.995', '100', '1000.00', '0.000001', '0.00000012', '123.456', '19.99', '3.14159265358979', '12345678901234567890.123', '0.3333', '8', '1.10', '250', '0.125'],
  exp: ['-10', '-3', '0', '1', '3', '12', '-7'],
  mode: ['RoundingMode.UP', 'RoundingMode.DOWN', 'RoundingMode.CEILING', 'RoundingMode.FLOOR', 'RoundingMode.HALF_UP', 'RoundingMode.HALF_DOWN', 'RoundingMode.HALF_EVEN', 'RoundingMode.HALF_UP'],
  mc: ['MathContext.DECIMAL32', 'MathContext.DECIMAL64', 'new MathContext({few})', 'new MathContext({few}, {mode})', 'MathContext.DECIMAL128', 'new MathContext(1, {mode})'],
  few: [1, 2, 3, 4, 5, 8, 12],
  pattern: ['0.00', '#.##', '#,##0.00', '0', '#', '000.0', '$#,##0.00', '0.0%', '#%', '0.###E0', '##0.##E0', '00.##E00', '0.00;(0.00)', '#,###', '.00', '0.0000', '#,##0.###', "'n'0.0", '0.00E0', '#0.0#', '##,##0', '#.#####', '0E0', '###0.0E0', '#.##E0'],
  date: ['LocalDate.of(2024, 1, 31)', 'LocalDate.of(2023, 12, 31)', 'LocalDate.of(2024, 2, 29)', 'LocalDate.of(1999, 3, 1)', 'LocalDate.of(1900, 2, 28)', 'LocalDate.EPOCH', 'LocalDate.of(2000, {month}, 28)', 'LocalDate.ofYearDay(2020, {yearDay})', 'LocalDate.ofEpochDay({int})', 'LocalDate.of({year}, {month}, {small} + 1)', 'LocalDate.of({year}, {month}, {small} + 1)', 'd'],
  time: ['LocalTime.NOON', 'LocalTime.MIDNIGHT', 'LocalTime.MAX', 'LocalTime.of({small}, {tens})', 'LocalTime.of(23, 59, 59)', 'LocalTime.of({small}, {tens}, {tens}, {nano})', 'LocalTime.ofSecondOfDay({tens} * 997)', 't'],
  moment: ['LocalDateTime.of({date}, {time})', 'LocalDateTime.of({date}, {time})', '{date}.atStartOfDay()', 'LocalDateTime.of({year}, {month}, {small} + 1, {small}, {tens})', 'n'],
  month: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  yearDay: [1, 59, 60, 61, 366, 200],
  year: [2024, 2023, 1999, 2000, 1900, 1, 0, -44, 9999, 12024, 2100],
  nano: [0, 1, 999999999, 500000000, 120000000, 123456000, 7000],
  amount: [0, 1, -1, 2, 7, 11, 13, 25, 30, 59, 61, 100, 365, -40, 1000, 86400, 5000, 2147483647, '9999999999L', '{long}'],
  few2: [0, 1, -1, 2, 3, -5, 12, 14, 30, 400],
  dateUnit: ['ChronoUnit.DAYS', 'ChronoUnit.WEEKS', 'ChronoUnit.MONTHS', 'ChronoUnit.YEARS', 'ChronoUnit.DECADES', 'ChronoUnit.CENTURIES'],
  timeUnit: ['ChronoUnit.NANOS', 'ChronoUnit.MICROS', 'ChronoUnit.MILLIS', 'ChronoUnit.SECONDS', 'ChronoUnit.MINUTES', 'ChronoUnit.HOURS', 'ChronoUnit.HALF_DAYS'],
  unit: ['{dateUnit}', '{timeUnit}', '{dateUnit}', '{timeUnit}', 'ChronoUnit.ERAS', 'ChronoUnit.FOREVER', 'ChronoUnit.MILLENNIA'],
  weekday: ['DayOfWeek.MONDAY', 'DayOfWeek.TUESDAY', 'DayOfWeek.WEDNESDAY', 'DayOfWeek.THURSDAY', 'DayOfWeek.FRIDAY', 'DayOfWeek.SATURDAY', 'DayOfWeek.SUNDAY'],
  adjuster: ['firstDayOfMonth()', 'lastDayOfMonth()', 'firstDayOfNextMonth()', 'firstDayOfYear()', 'lastDayOfYear()', 'firstDayOfNextYear()', 'firstInMonth({weekday})', 'lastInMonth({weekday})', 'dayOfWeekInMonth({near}, {weekday})', 'dayOfWeekInMonth(-{near}, {weekday})', 'next({weekday})', 'nextOrSame({weekday})', 'previous({weekday})', 'previousOrSame({weekday})'],
  dateField: ['DAY_OF_WEEK', 'DAY_OF_MONTH', 'DAY_OF_YEAR', 'MONTH_OF_YEAR', 'YEAR', 'YEAR_OF_ERA', 'ERA', 'ALIGNED_WEEK_OF_MONTH', 'ALIGNED_WEEK_OF_YEAR', 'ALIGNED_DAY_OF_WEEK_IN_MONTH', 'ALIGNED_DAY_OF_WEEK_IN_YEAR', 'EPOCH_DAY', 'PROLEPTIC_MONTH', 'HOUR_OF_DAY', 'CLOCK_HOUR_OF_AMPM', 'AMPM_OF_DAY', 'MINUTE_OF_DAY', 'MILLI_OF_SECOND', 'NANO_OF_DAY', 'SECOND_OF_DAY', 'OFFSET_SECONDS'],
  period: ['Period.of({few2}, {few2}, {few2})', 'Period.ofDays({few2})', 'Period.ofWeeks({few2})', 'Period.ofMonths({few2})', 'Period.ofYears({few2})', 'Period.between({date}, {date})', 'p'],
  span: ['Duration.ofSeconds({amount}, {nano})', 'Duration.ofMillis({amount})', 'Duration.ofMinutes({few2})', 'Duration.ofHours({few2})', 'Duration.ofDays({few2})', 'Duration.ofNanos({amount})', 'Duration.between({moment}, {moment})', 'Duration.between({time}, {time})', 'Duration.ZERO', 's'],
  letters: ['yyyy', 'yy', 'y', 'uuuu', 'u', 'yyyyy', 'M', 'MM', 'MMM', 'MMMM', 'MMMMM', 'L', 'LLLL', 'd', 'dd', 'D', 'DDD', 'E', 'EEE', 'EEEE', 'EEEEE', 'e', 'ee', 'eeee', 'H', 'HH', 'h', 'hh', 'K', 'k', 'kk', 'm', 'mm', 's', 'ss', 'S', 'SSS', 'SSSSSSSSS', 'n', 'N', 'A', 'a', 'G', 'GGGG', 'Q', 'QQQ', 'QQQQ', 'YYYY', 'ww', 'W', 'F'],
  between: ['-', '/', ' ', ':', ', ', "'T'", "' of '", '', '.', "''"],
  dateFormat: ['{letters}{between}{letters}{between}{letters}', '{letters}{between}{letters}[{between}{letters}]', 'yyyy-MM-dd HH:mm:ss', 'MM/dd/yyyy', 'EEE, d MMM yyyy h:mm a', 'yyyyMMddHHmmss', 'd MMMM uuuu', 'HH:mm[:ss[.SSS]]', 'ppH:mm ppppd', '{letters}'],
  dateText: ['2024-01-31', '2024-02-30', '1/5/2024', '01/05/2024', '20240105103000', '10:15', '10:15:30', '2:05 PM', '12:00 AM', '2024-01-05 10:15:30', '2024-01-05T10:15', 'Fri, 5 Jan 2024 2:05 PM', 'Mon, 5 Jan 2024 2:05 PM', '5 January 2024', '+12024-01-01', '-0044-03-15', '24:00', '25:61', '1/5/24', '{small}/{tens}/2024', '{tens}:{tens}', '2024-{small}-{tens}', '2023-02-29', '31 Dec 1999', '', 'x'],
  day: ['Day.MON', 'Day.TUE', 'Day.WED', 'Day.THU', 'Day.FRI', 'Day.SAT', 'Day.SUN'],

  HashMap: ['HashMap', 'HashMap', 'ConcurrentHashMap'], // (not a LinkedHashMap: compute() puts a key at its bucket's head, which only equals() calls show)
  HashSet: ['HashSet', 'LinkedHashSet'],
  order: ['', 'Collections.reverseOrder()', '(a, b) -> a % 5 - b % 5'],
  source: ['Stream.of(5, 3, 8, 3, 1)', 'List.of(4, 9, 2, 7).stream()', 'IntStream.range(1, 9).boxed()', 'Stream.iterate(1, q -> q * 3).limit(6)', 'Arrays.stream(new Integer[]{2, 2, 1})', 'new TreeSet<>(List.of(8, 3, 5)).stream()', 'new TreeSet<>(List.of(8, 3, 5)).descendingSet().stream()', 'new TreeMap<>(Map.of(4, "d", 1, "a", 9, "z")).keySet().stream()', 'new ArrayDeque<>(List.of(7, 1, 7)).stream()', 'new HashSet<>(List.of(17, 1, 33)).stream()', 'Stream.concat(Stream.of(6, 2), List.of(2, 5).stream())', '"hello".chars().boxed()', 'Stream.<Integer>empty()'],
  stage: ['', '', '.filter(q -> q % 2 != 0)', '.filter(q -> q % 3 != 0)', '.map(q -> q * 2)', '.map(q -> q * -1)', '.distinct()', '.sorted()', '.sorted(Comparator.reverseOrder())', '.skip({near})', '.limit({near})', '.peek(q -> System.out.print(q + ";"))', '.takeWhile(q -> q < {small})', '.dropWhile(q -> q > {near})', '.flatMap(q -> Stream.of(q, -q))', '.mapToInt(q -> q).boxed()'],
  end: ['.collect(Collectors.toList())', '.count()', '.reduce(0, Integer::sum)', '.reduce(Integer::max)', '.map(String::valueOf).collect(Collectors.joining("|", "<", ">"))', '.collect(Collectors.groupingBy(q -> q % 3))', '.collect(Collectors.partitioningBy(q -> q > 3))', '.findFirst()', '.anyMatch(q -> q == {near})', '.allMatch(q -> q > {near})', '.max(Comparator.naturalOrder())', '.min(Comparator.comparing(q -> -q))', '.mapToInt(q -> q).average()', '.mapToDouble(q -> q / 2.0).sum()', '.collect(Collectors.toSet())', '.collect(Collectors.averagingInt(q -> q))', '.collect(Collectors.toMap(q -> q, q -> q * q, (x, y) -> x))', '.toArray().length', '.noneMatch(q -> q < 0)'],
};

interface Kind {
  /** Members of the class: an enum the statements use. */
  members?: string;
  /** Declarations before the statements. */
  setup?: string;
  /** What to print after each statement: the state the statements change. */
  state?: string;
  statements?: readonly string[];
  /** Expressions, each printed; for a kind without state. */
  expressions?: readonly string[];
}

const KINDS: Record<string, Kind> = {
  string: {
    expressions: [
      '{text}.substring({wide})', '{text}.substring({wide}, {wide})', '{text}.indexOf({part})', '{text}.indexOf({part}, {wide})', '{text}.lastIndexOf({part})', '{text}.lastIndexOf({part}, {wide})',
      '{text}.replace({part}, "-")', '{text}.compareTo({text})', '{text}.compareToIgnoreCase({text})', '{text}.toUpperCase() + {text}.toLowerCase()', '"[" + {text}.trim() + "|" + {text}.strip() + "]"',
      '{text}.charAt({wide})', '{text}.contains({part}) + " " + {text}.startsWith({part}) + {text}.endsWith({part})', '{text}.startsWith({part}, {wide})', '{text}.hashCode()', '{text}.chars().sum()',
      '{text}.codePointCount(0, {near})', '{text}.repeat({index})', '{text}.regionMatches(true, {wide}, {part}, 0, {near})', 'String.join({part}, {text}, "q", {text})', '{text}.isBlank() + "" + {text}.isEmpty()',
      'new StringBuilder({text}).reverse()', '{text}.subSequence({near}, {small})', '{text}.lines().count()', '{text}.equalsIgnoreCase({text})', '{text}.codePointAt({wide})', '{text}.indent({near})',
    ],
  },
  regex: {
    expressions: ['{text}.matches({regex})', '{text}.replaceAll({regex}, "<$0>")', '{text}.replaceFirst({regex}, "_")', 'Arrays.toString({text}.split({regex}))', 'Arrays.toString({text}.split({regex}, {index}))', '{text}.replaceAll({regex}, "$1")'],
  },
  format: {
    expressions: [
      ...['int', 'long'].flatMap(v => ['d', 'x', 'o', 'X'].map(c => `"[" + String.format("%{flags}{width}${c}", {${v}}) + "]"`)),
      ...['double', 'float'].flatMap(v => ['f', 'e', 'g', 'E'].map(c => `"[" + String.format("%{flags}{width}{precision}${c}", {${v}}) + "]"`)),
      ...['int', 'double', 'text', 'char'].map(v => `"[" + String.format("%{flags}{width}{precision}s", {${v}}) + "]"`),
      '"[" + String.format("%{flags}{width}{precision}b", {near} > 1) + "]"', '"[" + String.format("%{flags}{width}c", {char}) + "]"', '"[" + String.format("%{flags}{width}{precision}{conversion}", {value}) + "]"', '"[" + String.format("%2$s %{flags}{width}{precision}{conversion} %<s %s", {value}, {value}) + "]"', 'String.format("%d", {double})', 'String.format("%f", {int})', 'String.format("%{width}s|%{width}d", {text}, {int})',
    ],
  },
  parse: {
    expressions: [
      'Integer.parseInt({number})', 'Integer.parseInt({number}, {radix})', 'Long.parseLong({number})', 'Double.parseDouble({number})', 'Float.parseFloat({number})', 'Boolean.parseBoolean({number})', 'Byte.parseByte({number})', 'Integer.decode({number})',
      'Integer.toString({int}, {radix})', 'Integer.toBinaryString({int})', 'Integer.toHexString({int})', 'Long.toHexString({long})', 'Long.toString({long}, {radix})', 'Integer.reverse({int})', 'Integer.bitCount({int}) + " " + Integer.numberOfLeadingZeros({int})',
      'Double.compare({double}, {double})', 'Double.toString({double})', 'Float.toString({float})', 'Double.hashCode({double}) + " " + Long.hashCode({long})', 'Integer.parseUnsignedInt({number})', 'Integer.divideUnsigned({int}, 7)', 'Integer.rotateLeft({int}, {small})',
    ],
  },
  math: {
    expressions: [
      'Math.abs({int}) + " " + Math.abs({double})', 'Math.max({int}, {double})', 'Math.min({double}, {double})', 'Math.floorDiv({int}, {int})', 'Math.floorMod({int}, {int})', 'Math.round({double})', 'Math.round({float})',
      'Math.ceil({double}) + " " + Math.floor({double}) + " " + Math.rint({double})', 'Math.sqrt({double})', 'Math.cbrt({double})', 'Math.pow({double}, 2)', 'Math.signum({double})', 'Math.addExact({int}, {int})', 'Math.multiplyExact({int}, {int})',
      'Math.toIntExact({long})', 'Math.hypot({double}, {double})', 'Math.atan2({double}, {double})', 'Math.clamp({long}, -5, 5)', 'Math.ceilDiv({int}, {int})', 'Math.toRadians({double})', 'Math.ulp({double})', '(byte) {int} + (short) {int} + (char) {near}', '{int} * {int} >> {small}', '{long} * {int} % 7',
    ],
  },
  char: {
    expressions: [
      'Character.isLetter({anyChar}) + " " + Character.isDigit({anyChar}) + " " + Character.isAlphabetic({anyChar})', 'Character.isUpperCase({anyChar}) + " " + Character.isLowerCase({anyChar})', 'Character.isWhitespace({anyChar}) + " " + Character.isSpaceChar({anyChar})',
      '(int) Character.toUpperCase({anyChar}) + " " + (int) Character.toLowerCase({anyChar})', 'Character.getNumericValue({anyChar})', 'Character.digit({anyChar}, {radix})', '{anyChar} + 1', '(char) ({anyChar} + 1)', 'Character.forDigit({tens}, {radix}) + "|"', 'Character.isJavaIdentifierPart({anyChar})',
    ],
  },
  stream: { expressions: ['{source}{stage}{stage}{stage}{end}', '{source}{stage}{end}'] },
  scanner: {
    setup: `Scanner in = new Scanner("${'{token}{gap}'.repeat(12)}");`,
    statements: [
      'System.out.println(in.next());', 'System.out.println(in.nextInt());', 'System.out.println(in.nextDouble());', 'System.out.println("[" + in.nextLine() + "]");', 'System.out.println(in.nextLong());', 'System.out.println(in.nextBoolean());',
      'System.out.println(in.hasNext() + " " + in.hasNextInt() + " " + in.hasNextDouble() + " " + in.hasNextLine());', 'if (in.hasNextInt()) System.out.println(in.nextInt()); else System.out.println("no: " + in.next());',
    ],
  },
  list: {
    setup: 'List<Integer> a = new {List}<>(List.of(5, 3, 9));',
    state: 'a',
    statements: [
      'a.add({small});', 'a.add({small});', 'a.add({index}, {small});', 'a.remove({index});', 'a.remove(Integer.valueOf({small}));', 'a.set({index}, {small});', 'System.out.println(a.get({index}));', 'System.out.println(a.indexOf({small}) + " " + a.lastIndexOf({small}));',
      'Collections.sort(a);', 'Collections.reverse(a);', 'Collections.shuffle(a, new Random({small}));', 'Collections.rotate(a, {index});', 'Collections.swap(a, {index}, {near});', 'a.addAll(List.of({small}, {small}));', 'a.addAll({index}, List.of({small}));',
      'System.out.println(a.subList({index}, {small}));', 'a.subList({near}, {near}).clear();', 'a.removeIf(q -> q % 3 == {near});', 'a.replaceAll(q -> q + {near});', 'System.out.println(a.contains({small}) + " " + a.hashCode());', 'a.retainAll(List.of(1, 2, 3, 5, 7, 8));', 'a.removeAll(List.of({small}, {small}));',
      'for (Integer q : a) if (q == {small}) a.remove(q);', 'Iterator<Integer> it = a.iterator(); while (it.hasNext()) if (it.next() > {small}) it.remove();', 'System.out.println(Collections.max(a) + " " + Collections.min(a));', 'a.sort(Comparator.comparing(q -> q % 3));', 'a.sort(Collections.reverseOrder());',
      'System.out.println(a.reversed());', 'System.out.println(a.getFirst() + " " + a.getLast());', 'a.addFirst({small});', 'a.removeLast();',
    ],
  },
  map: {
    setup: 'Map<String, Integer> m = new {Map}<>();',
    state: 'm',
    statements: [
      'System.out.println(m.put({key}, {small}));', 'm.put({key} + {small}, {small});', 'm.put({key} + {small}, {small});', 'System.out.println(m.remove({key}));', 'm.merge({key}, {small}, Integer::sum);', 'm.merge({key}, {small}, (o, n) -> o > 5 ? null : o + n);',
      'System.out.println(m.computeIfAbsent({key}, z -> z.length()));', 'System.out.println(m.computeIfPresent({key}, (z, v) -> v > 4 ? null : v + 1));', 'm.compute({key}, (z, v) -> v == null ? 0 : v + 1);', 'System.out.println(m.getOrDefault({key}, -1) + " " + m.containsValue({small}));', 'm.putIfAbsent({key}, {small});',
      'm.replaceAll((z, v) -> v + z.length());', 'm.keySet().removeIf(z -> z.length() == {near});', 'm.values().remove({small});', 'System.out.println(m.keySet() + " " + m.values() + " " + m.hashCode());', 'for (String z : m.keySet()) if (z.length() > 3) m.remove(z);',
      'for (Map.Entry<String, Integer> e : m.entrySet()) if (e.getValue() == {small}) e.setValue(100);', 'm.putAll(Map.of({key}, {small}));', 'm = new HashMap<>(m);', 'm.put(null, {small});', 'System.out.println(new HashSet<>(m.values()));',
    ],
  },
  queue: {
    setup: 'Queue<Integer> a = new {Queue}; Iterator<Integer> it;',
    state: 'a',
    statements: [
      'System.out.println(a.offer({small}));', 'a.add({small});', 'a.add({small});', 'System.out.println(a.poll());', 'System.out.println(a.remove());', 'System.out.println(a.remove({small}) + " " + a.peek());',
      'it = a.iterator(); System.out.println(it.next()); a.offer({small}); System.out.println(it.next()); it.remove(); System.out.println(it.hasNext());', 'it = a.iterator(); it.next(); a.poll(); System.out.println(it.next()); it.remove(); it.remove();', 'it = a.iterator(); a.offer({small}); while (it.hasNext()) if (it.next() % 2 == 0) it.remove();',
      'for (Integer q : a) { System.out.print(q + ","); if (q % 3 == {near}) a.remove(q); }', 'for (Integer q : a) { System.out.print(q + ","); if (a.size() < 7) a.offer(q + 1); }', 'a.removeIf(q -> q > {small});', 'a.addAll(List.of({small}, {small}));',
      'System.out.println(a.contains({small}) + " " + a.size() + a.isEmpty());', 'a.retainAll(List.of(1, 2, 3, 5, 7, 8));', 'a.clear();', 'if (a instanceof BlockingQueue<Integer> b) { List<Integer> into = new ArrayList<>(); System.out.println(b.remainingCapacity() + " " + b.drainTo(into, {near}) + into); }',
    ],
  },
  cursor: {
    setup: 'List<Integer> a = new {List}<>(List.of(5, 3, 9, 1)); List<Integer> v = {near} > 0 ? a : a.subList(1, 3); ListIterator<Integer> it = v.listIterator();',
    state: 'a + " " + it.nextIndex()',
    statements: [
      'System.out.println(it.next());', 'System.out.println(it.next());', 'System.out.println(it.hasPrevious() ? it.previous() : it.hasNext());', 'System.out.println(it.previous());', 'it.set({small});', 'it.add({small});', 'it.remove();',
      'it = v.listIterator({index});', 'a.set({near}, 7);', 'a.add({small}); it = a.listIterator(a.size());', 'while (it.hasPrevious()) if (it.previous() % 2 == 0) it.remove();', 'while (it.hasNext()) it.set(it.next() + 1);', 'a.add(0);',
    ],
  },
  enums: {
    members: 'enum Day { MON, TUE, WED, THU, FRI, SAT, SUN }',
    setup: 'EnumMap<Day, Integer> m = new EnumMap<>(Day.class); EnumSet<Day> s = EnumSet.noneOf(Day.class);',
    state: 'm + " " + s',
    statements: [
      'm.put({day}, {small}); s.add({day});', 'System.out.println(m.put({day}, {small}) + " " + s.add({day}));', 'System.out.println(m.remove({day}) + " " + s.remove({day}));', 'm.merge({day}, {small}, Integer::sum);', 'm.computeIfAbsent({day}, d -> d.ordinal());',
      'System.out.println(m.containsKey({day}) + " " + m.get({day}) + " " + s.contains({day}) + m.containsValue({small}));', 's = EnumSet.complementOf(s);', 's = EnumSet.range({day}, {day});', 's.addAll(List.of({day}, {day}));', 's.retainAll(EnumSet.of({day}, {day}, {day}));',
      'for (Day d : m.keySet()) if (d.ordinal() % 3 == {near}) m.remove(d);', 'for (Day d : s) if (d.ordinal() % 2 == 0) s.remove(d); else s.add({day});', 's.removeIf(d -> d.ordinal() > {small});', 'for (Map.Entry<Day, Integer> e : m.entrySet()) e.setValue(e.getValue() + 1);',
      'Iterator<Day> i = m.keySet().iterator(); while (i.hasNext()) if (i.next().ordinal() > {small}) i.remove();', 'm.values().remove({small});', 'System.out.println(m.equals(new HashMap<>(m)) + " " + s.equals(new HashSet<>(s)) + s.size());', 'm.keySet().removeAll(s);', 's.removeAll(m.keySet());',
    ],
  },
  random: {
    setup: 'Random r = new Random({int});',
    statements: [
      'System.out.println(r.nextInt({int}));', 'System.out.println(r.nextInt({int}, {int}));', 'System.out.println(r.nextLong({long}));', 'System.out.println(r.nextLong({long}, {long}));', 'System.out.println(r.nextDouble({double}));', 'System.out.println(r.nextDouble({double}, {double}));',
      'System.out.println(r.ints(3).sum() + " " + r.longs(2).sum());', 'System.out.println(r.ints(4, {near}, {tens}).boxed().toList());', 'System.out.println(r.longs(3, -7, {tens}).boxed().toList());', 'System.out.println(r.doubles(2, {near}, {small}).boxed().toList());',
      'byte[] b = new byte[{small}]; r.nextBytes(b); System.out.println(Arrays.toString(b));', 'System.out.println(r.nextGaussian() + " " + r.nextBoolean() + r.nextFloat());', 'r.setSeed({long});',
    ],
  },
  matcher: {
    setup: 'Pattern p = Pattern.compile({regex}); Matcher m = p.matcher({text}); StringBuilder sb = new StringBuilder();',
    state: 'm + " " + sb',
    statements: [
      'System.out.println(m.find());', 'System.out.println(m.find());', 'System.out.println(m.find() ? m.group() + m.start() + "," + m.end() : "none");', 'System.out.println(m.groupCount() + " " + m.group());', 'System.out.println(m.group({near}));', 'System.out.println(m.start({near}) + " " + m.end({near}));',
      'System.out.println(m.matches());', 'System.out.println(m.lookingAt());', 'm.reset();', 'm.reset({text});', 'm = Pattern.compile({regex}).matcher({text});', 'm = Pattern.compile({regex}).matcher({text});', 'm = Pattern.compile({regex}, Pattern.CASE_INSENSITIVE | Pattern.MULTILINE).matcher({text});', 'm = Pattern.compile({text}, Pattern.LITERAL).matcher({text});', 'm = Pattern.compile("{atom}{times}", Pattern.DOTALL).matcher({text});',
      'System.out.println(m.find({wide}));', 'm.region({near}, {small});', 'System.out.println(m.replaceAll("[$0]"));', 'System.out.println(m.replaceFirst("-"));', 'System.out.println(m.replaceAll(r -> r.group().toUpperCase() + r.start()));', 'if (m.find()) m.appendReplacement(sb, "<$0>");', 'm.appendTail(sb);', 'sb.setLength(0);',
      'System.out.println(m.results().map(r -> r.start() + ":" + r.group()).collect(Collectors.joining("|")));', 'System.out.println(Arrays.toString(Pattern.compile({regex}).split({text})));', 'System.out.println(Pattern.matches({regex}, {text}));', 'System.out.println(Pattern.compile(Pattern.quote({part})).matcher({text}).find());', 'System.out.println(Stream.of({text}, {text}, {text}).filter(Pattern.compile({regex}).asPredicate()).count());', 'MatchResult r = m.toMatchResult(); System.out.println(r.groupCount() + (r.hasMatch() ? r.group() : "-"));',
    ],
  },
  bigint: {
    expressions: [
      ...['add', 'subtract', 'multiply', 'divide', 'remainder', 'mod', 'gcd', 'modInverse', 'min', 'max', 'and', 'or', 'xor', 'andNot', 'compareTo', 'equals'].map(m => `{big}.${m}({big})`),
      '{big}.pow({small})', '{big}.negate() + " " + {big}.abs() + " " + {big}.signum()', '{big}.shiftLeft({tens}) + " " + {big}.shiftRight({tens})', '{big}.shiftLeft(-{small})', '{big}.toString({radix})', '{big}.hashCode()', '{big}.bitLength() + " " + {big}.bitCount() + " " + {big}.getLowestSetBit()',
      '{big}.sqrt()', '{big}.modPow({big}, {big})', '{big}.testBit({tens})', '{big}.setBit({tens}) + " " + {big}.clearBit({tens}) + " " + {big}.flipBit({tens})', '{big}.intValue() + " " + {big}.longValue() + " " + {big}.doubleValue() + " " + {big}.floatValue() + " " + {big}.byteValue()', '{big}.intValueExact()', '{big}.longValueExact()',
      'Arrays.toString({big}.divideAndRemainder({big}))', 'Arrays.toString({big}.toByteArray())', 'new BigInteger({big}.toByteArray())', '{big}.not()', 'new BigInteger({number})', 'new BigInteger({number}, {radix})', '{big}.isProbablePrime(20)', '{big}.nextProbablePrime()', 'new BigInteger({tens}, new Random({small}))', 'String.format("%{flags}{width}d|%x", {big}, {big})',
    ],
  },
  bigdec: {
    expressions: [
      ...['add', 'subtract', 'multiply', 'divide', 'remainder', 'divideToIntegralValue', 'min', 'max', 'compareTo', 'equals'].map(m => `{dec}.${m}({dec})`),
      ...['add', 'subtract', 'multiply', 'divide', 'divide'].map(m => `{dec}.${m}({dec}, {mc})`),
      '{dec}.divide({dec}, {small}, {mode})', '{dec}.divide({dec}, {mode})', '{dec}.setScale({near}, {mode})', '{dec}.setScale({small})', '{dec}.setScale(-{near}, {mode})', '{dec}.round({mc})', '{dec}.negate() + " " + {dec}.abs() + " " + {dec}.signum()', '{dec}.scale() + " " + {dec}.precision() + " " + {dec}.unscaledValue()',
      '{dec}.pow({small})', '{dec}.pow({small}, {mc})', '{dec}.pow(-{near}, {mc})', '{dec}.sqrt({mc})', '{dec}.sqrt({mc})', '{dec}.stripTrailingZeros()', '{dec}.toPlainString() + " " + {dec}.toEngineeringString()', '{dec}.movePointLeft({near}) + " " + {dec}.movePointRight({small}) + " " + {dec}.scaleByPowerOfTen({small})', '{dec}.hashCode()',
      '{dec}.intValue() + " " + {dec}.longValue() + " " + {dec}.doubleValue() + " " + {dec}.floatValue()', '{dec}.intValueExact()', '{dec}.toBigInteger()', '{dec}.toBigIntegerExact()', 'new BigDecimal({number})', 'new BigDecimal({double})', 'new BigDecimal({double}, {mc})', 'BigDecimal.valueOf({float})', '{dec}.ulp()', '{dec}.plus({mc})', 'new BigDecimal({big}, {near})',
      'String.format("%{flags}{width}{precision}f", {dec})', 'String.format("%{flags}{width}{precision}e", {dec})', 'String.format("%{flags}{width}{precision}g", {dec})', 'String.format("%s", {dec})', 'Arrays.toString({dec}.divideAndRemainder({dec}))',
    ],
  },
  numfmt: {
    setup: 'DecimalFormat f = new DecimalFormat("{pattern}"); NumberFormat n = NumberFormat.getInstance(Locale.US);',
    state: 'f.toPattern()',
    statements: [
      ...['double', 'double', 'long', 'int', 'dec', 'big'].map(v => `System.out.println(f.format({${v}}) + " " + n.format({${v}}));`),
      'f.applyPattern("{pattern}");', 'f.applyPattern("{pattern}");', 'f.applyPattern("{pattern}"); System.out.println(f.format({double} / 3));', 'f.setRoundingMode({mode});', 'n.setRoundingMode({mode});', 'n.setMaximumFractionDigits({small});', 'n.setMinimumFractionDigits({near});', 'f.setMaximumFractionDigits({small});', 'f.setMinimumIntegerDigits({near});',
      'n.setGroupingUsed({near} > 1);', 'System.out.println(NumberFormat.getCurrencyInstance(Locale.US).format({double}) + " " + NumberFormat.getPercentInstance(Locale.US).format({double}) + " " + NumberFormat.getIntegerInstance(Locale.US).format({double}));', 'System.out.println(n.parse({number}));', 'System.out.println(f.parse(f.format({int})));',
    ],
  },
  atomic: {
    setup: 'AtomicInteger i = new AtomicInteger({small}); AtomicLong l = new AtomicLong({long}); AtomicReference<String> r = new AtomicReference<>("a"); AtomicBoolean b = new AtomicBoolean();',
    state: 'i + " " + l + " " + r + " " + b',
    statements: [
      'System.out.println(i.incrementAndGet() + " " + l.getAndIncrement());', 'System.out.println(i.getAndAdd({int}) + " " + l.addAndGet({long}));', 'System.out.println(i.compareAndSet({small}, {small}) + " " + b.compareAndSet(false, true));', 'System.out.println(i.updateAndGet(x -> x * 2) + " " + l.getAndUpdate(x -> x - 3));', 'System.out.println(i.accumulateAndGet({small}, Math::max));',
      'i.set({small});', 'System.out.println(i.getAndSet({small}) + " " + b.getAndSet({near} > 1));', 'System.out.println(r.updateAndGet(s -> s.length() > 5 ? "" : s + "b"));', 'System.out.println(i.doubleValue() + " " + l.intValue());', 'l.decrementAndGet();',
    ],
  },
  date: {
    setup: 'LocalDate d = LocalDate.of({year}, {month}, {small} + 1); LocalTime t = LocalTime.of({small}, {tens}, {tens}); LocalDateTime n = d.atTime(t); Period p = Period.of(1, 2, 3); Duration s = Duration.ofMinutes(90);',
    state: 'd + " " + t + " " + n',
    statements: [
      'd = {date};', 't = {time};', 'n = {moment};', 'd = d.plusDays({amount});', 'd = d.plusMonths({few2});', 'd = d.plusYears({few2});', 'd = d.minusWeeks({few2});', 'd = d.minusMonths({few2});', 'd = d.plus({period});', 'd = d.minus({period});', 'd = d.plus({few2}, {unit});', 'd = d.with(TemporalAdjusters.{adjuster});', 'd = d.with(TemporalAdjusters.{adjuster});', 'd = d.withDayOfMonth({tens});', 'd = d.withMonth({small});', 'd = d.withYear({year});', 'd = d.withDayOfYear({yearDay});', 'd = d.with({weekday});',
      't = t.plusHours({amount});', 't = t.plusMinutes({amount});', 't = t.minusSeconds({amount});', 't = t.plusNanos({amount});', 't = t.plus({few2}, {unit});', 't = t.truncatedTo({unit});', 't = t.withMinute({tens});', 't = t.plus({span});',
      'n = n.plusHours({few2});', 'n = n.minusMinutes({amount});', 'n = n.plusSeconds({amount});', 'n = n.minusMonths({few2});', 'n = n.plus({few2}, {unit});', 'n = n.plus({span});', 'n = n.minus({period});', 'n = n.with({time});', 'n = n.with({date});', 'n = n.truncatedTo({unit});', 'n = n.with(TemporalAdjusters.{adjuster});',
      'System.out.println(d.compareTo({date}) + " " + d.isBefore({date}) + " " + d.equals({date}) + " " + d.hashCode());', 'System.out.println(t.compareTo({time}) + " " + t.isAfter({time}) + " " + t.hashCode());', 'System.out.println(n.compareTo({moment}) + " " + n.isEqual({moment}) + " " + n.hashCode());',
      'System.out.println(Period.between(d, {date}) + " " + d.until({date}));', 'System.out.println({unit}.between(d, {date}));', 'System.out.println({dateUnit}.between(d, {date}) + " " + {timeUnit}.between(t, {time}));', 'System.out.println({unit}.between(n, {moment}));', 'System.out.println({unit}.between(n, {moment}));', 'System.out.println({unit}.between(t, {time}));',
      'System.out.println(d.get(ChronoField.{dateField}));', 'System.out.println(n.getLong(ChronoField.{dateField}));', 'System.out.println(t.getLong(ChronoField.{dateField}));', 'System.out.println(d.getDayOfWeek() + " " + d.getDayOfYear() + " " + d.lengthOfMonth() + d.isLeapYear() + d.toEpochDay() + d.getMonth());', 'System.out.println(t.toSecondOfDay() + " " + t.toNanoOfDay() + " " + n.toLocalDate() + n.toLocalTime());', 'System.out.println(LocalDate.of({year}, {month}, {tens}));',
      'System.out.println({weekday}.plus({few2}) + " " + Month.of({month}).minus({few2}) + " " + Month.of({month}).length(d.isLeapYear()) + Month.from(d).firstMonthOfQuarter());', 'System.out.println(YearMonth.from(d).plusMonths({few2}).atEndOfMonth() + " " + Year.from(n).isLeap());',
    ],
  },
  span: {
    setup: 'Duration s = Duration.ofSeconds({amount}, {nano}); Period p = Period.of({few2}, {few2}, {few2}); Instant i = Instant.ofEpochMilli({amount}); LocalDate d = LocalDate.of({year}, {month}, {small} + 1); LocalTime t = LocalTime.NOON; LocalDateTime n = d.atTime(t);',
    state: 's + " " + p + " " + i',
    statements: [
      's = {span};', 's = {span};', 's = s.plus({span});', 's = s.minus({span});', 's = s.multipliedBy({few2});', 's = s.dividedBy({few2});', 's = s.negated();', 's = s.abs();', 's = s.plusMinutes({amount});', 's = s.minusMillis({amount});', 's = s.plus({few2}, {unit});', 's = s.truncatedTo({unit});', 's = s.withNanos({nano});', 's = Duration.of({few2}, {unit});', 's = Duration.parse("PT{small}H{tens}M{tens}.{small}S");', 's = Duration.parse("-P{small}DT-{tens}M");', 's = Duration.parse({part});',
      'p = {period};', 'p = p.plus({period});', 'p = p.minus({period});', 'p = p.normalized();', 'p = p.negated();', 'p = p.multipliedBy({few2});', 'p = p.withDays({few2}).plusMonths({few2});', 'p = Period.parse("P{small}Y{tens}M{small}W{tens}D");', 'p = Period.parse("P{small}{small}");',
      'i = i.plus({span});', 'i = i.plusSeconds({amount});', 'i = i.minusMillis({amount});', 'i = i.plus({few2}, {unit});', 'i = i.truncatedTo({unit});', 'i = Instant.ofEpochSecond({amount}, {nano});', 'i = Instant.parse({date} + "T" + {time} + "Z");',
      'System.out.println(s.toDays() + " " + s.toHours() + " " + s.toMinutes() + " " + s.toSeconds() + " " + s.toMillis());', 'System.out.println(s.toNanos());', 'System.out.println(s.toDaysPart() + " " + s.toHoursPart() + ":" + s.toMinutesPart() + ":" + s.toSecondsPart() + "." + s.toMillisPart() + " " + s.toNanosPart() + " " + s.getSeconds() + " " + s.getNano());', 'System.out.println(s.isZero() + " " + s.isNegative() + s.isPositive() + s.compareTo({span}) + s.equals({span}) + s.hashCode());', 'System.out.println(s.dividedBy({span}));',
      'System.out.println(p.toTotalMonths() + " " + p.getYears() + p.getMonths() + p.getDays() + p.isNegative() + p.isZero() + p.equals({period}) + p.hashCode());', 'System.out.println(i.toEpochMilli() + " " + i.getEpochSecond() + " " + i.getNano() + " " + i.compareTo(Instant.EPOCH) + i.isAfter(Instant.EPOCH) + i.hashCode());', 'System.out.println({unit}.between(Instant.EPOCH, i));', 'System.out.println({unit}.getDuration());',
    ],
  },
  dateformat: {
    setup: 'LocalDate d = LocalDate.of({year}, {month}, {small} + 1); LocalTime t = LocalTime.of({small}, {tens}, {tens}, {nano}); LocalDateTime n = d.atTime(t);',
    state: 'd + " " + t + " " + n',
    statements: [
      'd = {date};', 't = {time};', 'n = {moment};', 'n = {moment};', 'System.out.println(n.format(DateTimeFormatter.ofPattern("{dateFormat}")));', 'System.out.println(n.format(DateTimeFormatter.ofPattern("{dateFormat}")));', 'System.out.println(d.format(DateTimeFormatter.ofPattern("{dateFormat}")));', 'System.out.println(t.format(DateTimeFormatter.ofPattern("{dateFormat}")));', 'System.out.println(DateTimeFormatter.ofPattern("{dateFormat}"));', 'System.out.println(n.format(DateTimeFormatter.ofPattern("{letters}{letters}")));', 'System.out.println(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).format(n));',
      'd = LocalDate.parse("{dateText}");', 't = LocalTime.parse("{dateText}");', 'n = LocalDateTime.parse("{dateText}");', 'd = LocalDate.parse("{dateText}", DateTimeFormatter.ofPattern("MM/dd/yyyy"));', 'd = LocalDate.parse("{dateText}", DateTimeFormatter.ofPattern("M/d/yyyy"));', 'd = LocalDate.parse("{dateText}", DateTimeFormatter.ofPattern("yyyy-MM-dd"));', 't = LocalTime.parse("{dateText}", DateTimeFormatter.ofPattern("h:mm a"));', 't = LocalTime.parse("{dateText}", DateTimeFormatter.ofPattern("HH:mm[:ss]"));', 'n = LocalDateTime.parse("{dateText}", DateTimeFormatter.ofPattern("yyyyMMddHHmmss"));', 'n = LocalDateTime.parse("{dateText}", DateTimeFormatter.ofPattern("EEE, d MMM yyyy h:mm a"));', 'd = LocalDate.parse("{dateText}", DateTimeFormatter.ofPattern("d MMMM yyyy"));',
      'n = LocalDateTime.parse(n.format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss.SSS")), DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss.SSS"));', 'd = LocalDate.parse(d.format(DateTimeFormatter.BASIC_ISO_DATE), DateTimeFormatter.BASIC_ISO_DATE);', 'n = LocalDateTime.parse(n.format(DateTimeFormatter.ISO_DATE_TIME));', 'System.out.println(DateTimeFormatter.ISO_ORDINAL_DATE.format(d) + DateTimeFormatter.ISO_LOCAL_TIME.format(t));',
    ],
  },
  bitset: {
    setup: 'BitSet b = new BitSet({bits}), c = new BitSet(); c.set({small}, {bit});',
    state: 'b + " " + b.length() + " " + b.size() + " " + b.hashCode()',
    statements: [
      'b.set({bit});', 'b.set({bit});', 'c.set({bit});', 'b.set({bit}, {bit});', 'b.set({bit}, {near} > 1);', 'b.set({small}, {bit}, {near} > 0);', 'b.clear({bit});', 'b.clear({small}, {bit});', 'b.flip({bit});', 'b.flip({small}, {bit});',
      'b.and(c);', 'b.or(c);', 'b.xor(c);', 'b.andNot(c);', 'System.out.println(b.intersects(c) + " " + b.equals(c) + " " + b.cardinality() + " " + b.isEmpty());',
      'System.out.println(b.nextSetBit({bit}) + " " + b.nextClearBit({bit}));', 'System.out.println(b.previousSetBit({bit}) + " " + b.previousClearBit({bit}));', 'System.out.println(b.get({bit}) + " " + b.get({small}, {bit}));',
      'System.out.println(Arrays.toString(b.toLongArray()) + " " + BitSet.valueOf(new long[]{{long}, {near}}));', 'System.out.println(b.stream().sum() + " " + b.clone());', 'c = BitSet.valueOf(b.toLongArray());', 'c.clear();',
    ],
  },
  tree: {
    setup: 'TreeMap<Integer, String> m = new TreeMap<>({order}); TreeSet<Integer> t = new TreeSet<>(); NavigableMap<Integer, String> mv = m.descendingMap(), mh = m.headMap(40, true); NavigableSet<Integer> tv = t.tailSet(30, true), td = tv.descendingSet();',
    state: 'm + " " + t + " " + mv + mh + tv + td',
    statements: [
      'm.put({tens}, "v{small}"); t.add({tens});', 'm.put({tens}, "w"); System.out.println(t.add({tens}));', 'System.out.println(m.floorKey({tens}) + " " + m.ceilingKey({tens}) + " " + m.lowerKey({tens}) + " " + m.higherKey({tens}));', 'System.out.println(t.floor({tens}) + " " + t.ceiling({tens}) + " " + t.lower({tens}) + " " + t.higher({tens}));',
      'System.out.println(m.headMap({tens}) + " " + m.tailMap({tens}) + " " + m.headMap({tens}, true));', 'System.out.println(m.subMap({tens}, {tens}));', 'System.out.println(t.subSet({tens}, true, {tens}, true));', 'System.out.println(m.firstKey() + " " + m.lastEntry());', 'System.out.println(t.pollFirst() + " " + t.pollLast());',
      'mh.put({tens}, "h");', 'System.out.println(tv.add({tens}) + " " + td.pollFirst());', 'System.out.println(mh.pollLastEntry() + " " + mv.firstEntry() + mh.size());', 'tv.removeIf(q -> q % 3 == {near});', 'mh.replaceAll((k, v) -> v + k % 7);', 'System.out.println(tv.headSet({tens}) + " " + td.ceiling({tens}) + mh.floorKey({tens}));', 'mh.keySet().remove({tens});', 'for (Iterator<Integer> it = td.iterator(); it.hasNext(); ) if (it.next() > {tens}) it.remove();', 'mh.tailMap({tens}).clear();',
      'System.out.println(m.pollFirstEntry());', 'System.out.println(m.descendingMap() + " " + t.descendingSet());', 'System.out.println(m.remove({tens}) + " " + t.remove({tens}));', 'System.out.println(t.first() + " " + t.last());',
    ],
  },
  // The same with comparators and a compareTo that print each comparison (#165)
  treecalls: {
    members: 'static int cmp(Integer a, Integer b) { System.out.print(a + ":" + b + " "); return Integer.compare(a, b); } record K(int v) implements Comparable<K> { public int compareTo(K o) { System.out.print(v + "?" + o.v + " "); return v - o.v; } }',
    setup: 'TreeMap<Integer, String> m = new TreeMap<>(Main::cmp); TreeSet<K> t = new TreeSet<>(); NavigableMap<Integer, String> mv = m.descendingMap(), mh = m.headMap(20, true), mm = m.subMap(5, false, 23, true); NavigableSet<K> tv = t.tailSet(new K(9), true), td = tv.descendingSet();',
    state: 'm + " " + t + " " + mv + mh + mm + tv + td',
    statements: [
      'm.put({tens}, "v{small}"); t.add(new K({tens}));', 'm.put({tens}, "w"); System.out.println(t.add(new K({tens})));', 'm.put({tens}, "x"); m.put({tens}, "y"); m.put({tens}, "z");', 'System.out.println(m.floorKey({tens}) + " " + m.ceilingKey({tens}) + " " + m.lowerKey({tens}) + " " + m.higherEntry({tens}));',
      'System.out.println(t.floor(new K({tens})) + " " + t.ceiling(new K({tens})) + " " + t.lower(new K({tens})) + " " + t.higher(new K({tens})));', 'System.out.println(m.headMap({tens}) + " " + m.tailMap({tens}, false));', 'System.out.println(m.get({tens}) + m.containsKey({tens}) + m.getOrDefault({tens}, "d"));',
      'System.out.println(m.pollFirstEntry() + " " + t.pollLast());', 'System.out.println(m.remove({tens}) + " " + t.remove(new K({tens})));', 'System.out.println(m.remove({tens}) + " " + t.remove(new K({tens})));', 'm.merge({tens}, "+", String::concat); m.computeIfAbsent({tens}, z -> "n" + z); m.compute({tens}, (z, v) -> v == null ? "c" : null);', 'm.putIfAbsent({tens}, "p"); m.computeIfPresent({tens}, (z, v) -> null);',
      'mh.put({tens}, "h");', 'mm.put({tens}, "h");', 'System.out.println(mm.get({tens}) + mm.containsKey({tens}) + mm.remove({tens}));', 'System.out.println(mm.firstKey() + " " + mm.lastEntry() + mm.size() + mm.isEmpty());', 'System.out.println(tv.add(new K({tens})) + " " + td.pollFirst());', 'System.out.println(td.first() + " " + td.last() + td.size());',
      'System.out.println(mm.floorKey({tens}) + " " + mm.ceilingKey({tens}) + mm.lowerKey({tens}) + mm.higherKey({tens}));', 'System.out.println(td.floor(new K({tens})) + " " + td.ceiling(new K({tens})) + td.lower(new K({tens})) + td.higher(new K({tens})));', 'for (Integer q : mm.keySet()) System.out.print(q + ";"); System.out.println();', 'for (K q : td) System.out.print(q + ";"); System.out.println();',
      'mm.keySet().remove({tens});', 'System.out.println(mm.headMap({tens}) + " " + td.headSet(new K({tens})));', 'm = new TreeMap<>(m); t = new TreeSet<>(t);', 'TreeMap<Integer, String> n = new TreeMap<>(Main::cmp); n.putAll(m); System.out.println(n.size() + " " + n.equals(m));', 'mm.clear();', 'System.out.println(mm.values() + " " + mm.entrySet());', 'System.out.println(mm.descendingMap() + " " + mh.reversed() + td.descendingSet() + mm.descendingKeySet());', 'for (Iterator<K> i = tv.descendingIterator(); i.hasNext();) if (i.next().v < 12) i.remove();',
    ],
  },
  // A key whose hashCode() and equals() print (#165)
  hashcalls: {
    members: 'static class P { final int v; P(int v) { this.v = v; } public boolean equals(Object o) { System.out.print(v + "=" + (o instanceof P p ? p.v : "?") + " "); return o instanceof P p && p.v == v; } public int hashCode() { System.out.print("h" + v + " "); return v % 8; } public String toString() { return "P" + v; } }',
    setup: 'Map<P, Integer> m = new {HashMap}<>(); Set<P> s = new {HashSet}<>(); List<P> l = new ArrayList<>();',
    state: 'm + " " + s + " " + l',
    statements: [
      'm.put(new P({tens}), {small}); s.add(new P({tens})); l.add(new P({small}));', 'System.out.println(m.put(new P({tens}), {small}) + " " + s.add(new P({tens})));', 'System.out.println(m.merge(new P({tens}), {small}, Integer::sum));', 'System.out.println(m.merge(new P({tens}), {small}, (a, b) -> null));',
      'System.out.println(m.computeIfAbsent(new P({tens}), z -> z.v));', 'System.out.println(m.computeIfPresent(new P({tens}), (z, v) -> v > 4 ? null : v + 1));', 'System.out.println(m.compute(new P({tens}), (z, v) -> v == null ? 1 : v > 4 ? null : v + 1));', 'System.out.println(m.putIfAbsent(new P({tens}), {small}));', 'System.out.println(m.get(new P({tens})) + " " + m.containsKey(new P({tens})) + m.getOrDefault(new P({tens}), -1));',
      'System.out.println(m.remove(new P({tens})) + " " + s.remove(new P({tens})));', 'System.out.println(m.equals(new HashMap<>(m)) + " " + s.equals(new HashSet<>(s)));', 'System.out.println(s.contains(new P({tens})) + " " + l.contains(new P({small})) + l.indexOf(new P({small})));', 'System.out.println(l.stream().distinct().count());', 'System.out.println(l.stream().collect(Collectors.groupingBy(z -> z, Collectors.counting())));',
      'l.removeAll(List.of(new P({small}), new P({small})));', 'l.retainAll(Set.of(new P({small})));', 's.removeAll(l);', 's.retainAll(l);', 'System.out.println(m.keySet().contains(new P({tens})) + " " + s.containsAll(l));', 'System.out.println(m.replace(new P({tens}), {small}));', 's.addAll(l);', 'System.out.println(m.hashCode() + " " + s.hashCode() + " " + l.hashCode());',
    ],
  },
  deque: {
    setup: 'Deque<Integer> d = new {Deque}<>(); PriorityQueue<Integer> p = new PriorityQueue<>({order}); Stack<Integer> s = new Stack<>();',
    state: 'd + " " + p + " " + s',
    statements: [
      'd.push({tens}); p.add({tens}); s.push({tens});', 'd.addLast({tens}); p.offer({tens}); s.push({tens});', 'd.offerFirst({tens}); p.add({tens});', 'System.out.println(d.pop());', 'System.out.println(d.poll() + " " + p.poll());', 'System.out.println(d.pollLast() + " " + s.pop());', 'System.out.println(d.peekFirst() + " " + d.peekLast() + " " + p.peek());',
      'System.out.println(p.remove({tens}) + " " + d.remove({tens}) + " " + s.search({tens}));', 'System.out.println(d.getFirst() + " " + p.element());', 'd.removeFirstOccurrence({tens});', 'p.removeIf(q -> q % 3 == {near});', 's.remove({near});', 'Iterator<Integer> it = p.iterator(); it.next(); it.next(); it.remove();', 'd.add(null);', 'System.out.println(new PriorityQueue<>(p));',
    ],
  },
  sb: {
    setup: 'StringBuilder sb = new StringBuilder("hello");',
    state: 'sb',
    statements: [
      'sb.append({int});', 'sb.append({double});', 'sb.append({char});', 'sb.append({text});', 'sb.append((String) null);', 'sb.insert({index}, {int});', 'sb.insert({index}, {text});', 'sb.delete({index}, {wide});', 'sb.deleteCharAt({index});', 'sb.replace({index}, {wide}, "XY");', 'sb.reverse();', `sb.setCharAt({index}, '*');`, 'sb.setLength({wide});',
      'System.out.println(sb.indexOf("l") + " " + sb.lastIndexOf("l"));', 'System.out.println(sb.substring({index}, {wide}));', 'System.out.println(sb.length() + " " + sb.capacity());', 'System.out.println(sb.compareTo(new StringBuilder("hello")));',
    ],
  },
};

const STATEMENTS = 50;
const [seedText = '1', kindList = Object.keys(KINDS).join(), count = '6'] = process.argv.slice(2);
const kinds = kindList.split(',');
const unknown = kinds.filter(k => !(k in KINDS));
if (unknown.length || !/^\d+$/.test(seedText)) {
  console.error(`usage: java-fuzz.ts [seed] [kinds] [programs of each]\nkinds: ${Object.keys(KINDS).join(', ')}`);
  process.exit(1);
}

/** mulberry32: the same programs for the same seed. */
let state = Number(seedText) >>> 0;
function random(): number {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
}
const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)];

function fill(template: string): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in POOLS ? fill(String(pick(POOLS[name]))) : whole));
}

interface Program { kind: string; statements: string[]; source: string }

/** Each statement's output comes between `#<n> ` and `~`, so the two runs can be compared statement by statement. */
function program(kind: string): Program {
  const { members, setup, state: shown, statements, expressions } = KINDS[kind];
  const filled = Array.from({ length: STATEMENTS }, () => (statements ? fill(pick(statements)) : `System.out.println(${fill(pick(expressions!))});`));
  const lines = filled.map((s, i) => `    System.out.print("#${i} "); try { ${s} } catch (Exception e) { System.out.println(e); } ${shown ? `System.out.print(${shown}); ` : ''}System.out.println("~");`);
  return { kind, statements: filled, source: `import java.math.*;\nimport java.text.*;\nimport java.time.*;\nimport java.time.format.*;\nimport java.time.temporal.*;\nimport java.util.*;\nimport java.util.concurrent.*;\nimport java.util.concurrent.atomic.*;\nimport java.util.regex.*;\nimport java.util.stream.*;\n\npublic class Main {\n${members ? `  ${members}\n` : ''}  public static void main(String[] args) {\n    ${fill(setup ?? '')}\n${lines.join('\n')}\n  }\n}\n` };
}

function outputs(stdout: string): Map<number, string> {
  return new Map(stdout.split('~\n').flatMap(chunk => {
    const m = /^#(\d+) ([\s\S]*)$/.exec(chunk);
    return m ? [[Number(m[1]), m[2]] as const] : [];
  }));
}

checkJdk21();
const programs = kinds.flatMap(kind => Array.from({ length: Number(count) }, () => program(kind)));
const java = runJavaBatch(programs);
let same = 0;
let compared = 0;
programs.forEach((p, i) => {
  if (java[i].stdout === undefined) throw new Error(`a template makes invalid Java:\n${java[i].javac}`);
  const reply = runJava(p.source);
  const error = reply.type === 'result' ? reply.error?.message : reply.message;
  const tutor = outputs(`${(reply.type === 'result' ? reply.snapshots.at(-1)?.stdout ?? [] : []).join('\n')}\n`);
  // A lone surrogate is a `?` in Java's UTF-8 output.
  const plain = (text: string | undefined) => text?.replace(/[\ud800-\udfff]/g, '?').trimEnd();
  for (const [n, expected] of outputs(java[i].stdout!)) {
    if (plain(tutor.get(n)) === plain(expected)) { compared++; continue; }
    if (process.env.FUZZ_SHOW) console.log(p.source);
    console.log(`[${p.kind}] ${p.statements[n]}\n    java:  ${JSON.stringify(expected.trimEnd())}\n    tutor: ${tutor.has(n) ? JSON.stringify(tutor.get(n)!.trimEnd()) : `(stopped) ${error}`}`);
    return;
  }
  same++;
});
console.log(`== seed ${seedText}: ${same} of ${programs.length} programs the same, ${compared} statements compared ==`);
process.exit(same === programs.length ? 0 : 1);
