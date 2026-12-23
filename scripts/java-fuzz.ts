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
  List: ['ArrayList', 'LinkedList', 'Vector'],
  Map: ['HashMap', 'TreeMap', 'LinkedHashMap', 'Hashtable'],
  Deque: ['ArrayDeque', 'LinkedList'],
  big: ['BigInteger.ZERO', 'BigInteger.ONE', 'BigInteger.TEN', 'new BigInteger("123456789012345678901234567890")', 'BigInteger.valueOf({int})', 'BigInteger.valueOf({long})', 'BigInteger.TWO.pow({tens})', 'new BigInteger("-98765432109876543210")', 'BigInteger.valueOf({small})', 'BigInteger.valueOf(-{small})'],
  dec: ['new BigDecimal("{digits}")', 'new BigDecimal("-{digits}")', 'new BigDecimal("{digits}")', 'new BigDecimal("{digits}E{exp}")', 'BigDecimal.valueOf({double})', 'BigDecimal.valueOf({small})', 'BigDecimal.ZERO', 'new BigDecimal("0.00")', 'BigDecimal.TEN', 'new BigDecimal(0.1)', 'BigDecimal.valueOf({int}, {near})'],
  digits: ['0', '1', '2', '3', '7', '0.1', '0.5', '1.5', '2.50', '9.99', '99.995', '100', '1000.00', '0.000001', '0.00000012', '123.456', '19.99', '3.14159265358979', '12345678901234567890.123', '0.3333', '8', '1.10', '250', '0.125'],
  exp: ['-10', '-3', '0', '1', '3', '12', '-7'],
  mode: ['RoundingMode.UP', 'RoundingMode.DOWN', 'RoundingMode.CEILING', 'RoundingMode.FLOOR', 'RoundingMode.HALF_UP', 'RoundingMode.HALF_DOWN', 'RoundingMode.HALF_EVEN', 'RoundingMode.HALF_UP'],
  mc: ['MathContext.DECIMAL32', 'MathContext.DECIMAL64', 'new MathContext({few})', 'new MathContext({few}, {mode})', 'MathContext.DECIMAL128', 'new MathContext(1, {mode})'],
  few: [1, 2, 3, 4, 5, 8, 12],
  pattern: ['0.00', '#.##', '#,##0.00', '0', '#', '000.0', '$#,##0.00', '0.0%', '#%', '0.###E0', '##0.##E0', '00.##E00', '0.00;(0.00)', '#,###', '.00', '0.0000', '#,##0.###', "'n'0.0", '0.00E0', '#0.0#', '##,##0', '#.#####', '0E0', '###0.0E0', '#.##E0'],
  day: ['Day.MON', 'Day.TUE', 'Day.WED', 'Day.THU', 'Day.FRI', 'Day.SAT', 'Day.SUN'],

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
  return { kind, statements: filled, source: `import java.math.*;\nimport java.text.*;\nimport java.util.*;\nimport java.util.concurrent.atomic.*;\nimport java.util.regex.*;\nimport java.util.stream.*;\n\npublic class Main {\n${members ? `  ${members}\n` : ''}  public static void main(String[] args) {\n    ${fill(setup ?? '')}\n${lines.join('\n')}\n  }\n}\n` };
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
