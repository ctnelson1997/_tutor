import java.util.*;
import java.util.function.*;
import java.util.stream.*;

// #118: streams of longs, summary statistics, Collectors.reducing and teeing, Random's streams, and what functions combine into.
public class Main {
    record Student(String name, Integer grade) {}

    public static void main(String[] args) {
        // Sorting where some have no grade yet.
        List<Student> students = new ArrayList<>(List.of(new Student("Ada", 91), new Student("Bo", null), new Student("Cy", 78), new Student("Di", 91)));
        students.sort(Comparator.comparing(Student::grade, Comparator.nullsLast(Comparator.reverseOrder())).thenComparing(Student::name));
        students.forEach(s -> System.out.print(s.name() + "=" + s.grade() + " "));
        System.out.println();
        List<String> words = Arrays.asList("pear", null, "Fig", "apple");
        words.sort(Comparator.nullsFirst(String.CASE_INSENSITIVE_ORDER));
        System.out.println(words);

        IntUnaryOperator inc = x -> x + 1, twice = x -> x * 2;
        System.out.println(inc.andThen(twice).applyAsInt(3) + " " + inc.compose(twice).applyAsInt(3));
        IntPredicate even = n -> n % 2 == 0;
        BiPredicate<String, Integer> longer = (s, n) -> s.length() > n;
        System.out.println(even.negate().and(n -> n > 5).test(7) + " " + longer.negate().or((s, n) -> n == 0).test("abc", 1));
        BiConsumer<String, Integer> show = (k, v) -> System.out.print(k + v);
        show.andThen((k, v) -> System.out.println("!")).accept("k", 1);

        int[] squares = new int[6];
        Arrays.setAll(squares, i -> i * i);
        System.out.println(Arrays.toString(squares));
        Arrays.parallelPrefix(squares, Integer::sum);
        System.out.println(Arrays.toString(squares) + " " + Arrays.compare(squares, new int[] {0, 1, 6}) + " " + Arrays.mismatch(squares, new int[] {0, 1, 6}));
        int[][] grid = {{1, 2}, {3, 4}};
        System.out.println(Arrays.deepHashCode(grid) + " " + Arrays.stream(grid).flatMapToInt(Arrays::stream).sum());

        IntSummaryStatistics stats = Stream.of("kiwi", "fig", "banana").mapToInt(String::length).summaryStatistics();
        System.out.println(stats);
        System.out.printf("%.2f %d %d%n", stats.getAverage(), stats.getMax(), stats.getSum());
        System.out.println(DoubleStream.of(1.5, 2.5, 0.1).summaryStatistics());
        System.out.println(students.stream().filter(s -> s.grade() != null).collect(Collectors.summarizingInt(Student::grade)).getMin());

        System.out.println(LongStream.rangeClosed(1, 20).reduce(1, (a, b) -> a * b) + " " + Stream.of(1, 2, 3).mapToLong(x -> x * 10_000_000_000L).max().getAsLong());
        System.out.println(Stream.of(1, 2, 3, 4).collect(Collectors.reducing(0, x -> x * x, Integer::sum)) + " " + Stream.of(3, 9, 4).collect(Collectors.reducing(Integer::max)).get());
        String range = Stream.of(5, 1, 9).collect(Collectors.teeing(Collectors.minBy(Integer::compare), Collectors.maxBy(Integer::compare), (lo, hi) -> lo.get() + ".." + hi.get()));
        System.out.println(range);

        Random r = new Random(7);
        System.out.println(Arrays.toString(r.ints(5, 0, 100).toArray()) + " " + r.nextInt(10));
        System.out.println(new Random(3).doubles(2, 1, 5).boxed().toList() + " " + new Random(3).longs(2, -5, 1000).boxed().toList());
        System.out.println(r.nextLong(100) + " " + r.nextDouble(2, 3));

        Iterator<Integer> it = Stream.iterate(1, x -> x * 3).peek(x -> System.out.print("<" + x + ">")).iterator();
        while (it.next() < 20);
        System.out.println();
        StringBuilder sb = Stream.of("a", "b").collect(StringBuilder::new, StringBuilder::append, StringBuilder::append);
        System.out.println(sb);
    }
}
