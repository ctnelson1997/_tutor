// #75: streams and collectors that took lambdas JavaTutor rejected, and the JDK's compensated (Kahan) sums of doubles.
import java.util.*;
import java.util.stream.*;

public class Main {
  public static void main(String[] args) {
    System.out.println(Stream.of(1, 2, 3, 4).collect(Collectors.partitioningBy(x -> x % 2 == 0)) + " " + Stream.of(1, 2, 3).collect(Collectors.partitioningBy(x -> x > 1, Collectors.counting())));
    System.out.println(Stream.of(1, 2, 4).collect(Collectors.averagingDouble(x -> x * 1.5)) + " " + Stream.of(0.1, 0.2, 0.3).collect(Collectors.summingDouble(x -> x)) + " " + Stream.of(0.1, 0.2, 0.3).collect(Collectors.averagingDouble(x -> x)));
    System.out.println(Stream.of(1, 2, 5, 1).takeWhile(x -> x < 3).toList() + " " + Stream.of(1, 2, 5, 1).dropWhile(x -> x < 3).toList() + " " + IntStream.range(0, 10).takeWhile(i -> i < 4).sum() + " " + IntStream.of(5, 1, 7, 2).dropWhile(x -> x != 7).boxed().toList());
    System.out.println(Stream.iterate(1, x -> x * 2).takeWhile(x -> x < 100).toList());
    Optional.of(5).ifPresentOrElse(v -> System.out.println("got " + v), () -> System.out.println("none"));
    Optional.empty().ifPresentOrElse(v -> System.out.println("got " + v), () -> System.out.println("none"));
    System.out.println(Optional.of(3).or(() -> Optional.of(4)).get() + " " + Optional.empty().or(() -> Optional.of(4)).get() + " " + Optional.of(2).stream().count() + " " + Optional.ofNullable(null).isEmpty());
    System.out.println(Optional.of(2).flatMap(x -> Optional.of(x * 3)).get() + " " + Optional.<Integer>empty().flatMap(x -> Optional.of(x)).isPresent() + " " + Optional.of("a").stream().toList());
    OptionalInt.of(3).ifPresentOrElse(v -> System.out.println("int " + v), () -> System.out.println("none"));
    OptionalInt.empty().ifPresentOrElse(v -> System.out.println("int " + v), () -> System.out.println("none"));
    OptionalDouble.of(1.5).ifPresent(v -> System.out.println("double " + v));
    "hé😀".codePoints().forEach(c -> System.out.print(c + " "));
    System.out.println();

    System.out.println(Stream.concat(Stream.of(1, 2), Stream.of(3)).collect(Collectors.toList()) + " " + IntStream.concat(IntStream.of(1), IntStream.of(2, 3)).sum() + " " + DoubleStream.concat(DoubleStream.of(0.1), DoubleStream.of(0.2, 0.3)).sum());
    Stream<Integer> a = Stream.of(1, 2);
    Stream<Integer> c = Stream.concat(a, Stream.of(3));
    try { a.count(); } catch (IllegalStateException e) { System.out.println(e.getMessage()); }
    System.out.println(c.map(x -> x * 10).toList() + " " + Stream.ofNullable(null).count() + " " + Stream.ofNullable("x").count());

    List<Integer> u = Stream.of(3, 1).collect(Collectors.toUnmodifiableList());
    System.out.println(u + " " + Stream.of(1, 1).collect(Collectors.toUnmodifiableSet()) + " " + Stream.of("a").collect(Collectors.toUnmodifiableMap(x -> x, String::length)));
    try { u.add(1); } catch (UnsupportedOperationException e) { System.out.println("UnsupportedOperationException"); }

    List<String> words = List.of("apple", "bob", "cat", "avocado", "banana", "cherry");
    Map<Character, List<Integer>> byFirst = words.stream().collect(Collectors.groupingBy(w -> w.charAt(0), TreeMap::new, Collectors.mapping(String::length, Collectors.toList())));
    System.out.println(byFirst);
    Map<Integer, Long> byLength = words.stream().collect(Collectors.groupingBy(String::length, TreeMap::new, Collectors.filtering(w -> w.contains("a"), Collectors.counting())));
    System.out.println(byLength);
    System.out.println(words.stream().collect(Collectors.minBy(Comparator.comparing(String::length))).get() + " " + words.stream().collect(Collectors.maxBy(Comparator.comparing(String::length))).get());
    System.out.println(words.stream().collect(Collectors.collectingAndThen(Collectors.toList(), List::size)) + " " + words.stream().collect(Collectors.toCollection(TreeSet::new)));
    System.out.println(words.stream().collect(Collectors.summingLong(String::length)) + " " + words.stream().collect(Collectors.averagingLong(String::length)));
    System.out.println(words.stream().collect(Collectors.partitioningBy(w -> w.length() > 4, Collectors.joining("/"))));

    // Compensated sums: 0.6, not 0.6000000000000001
    System.out.println(DoubleStream.of(0.1, 0.2, 0.3).sum() + " " + DoubleStream.of(0.1, 0.2, 0.3).average().getAsDouble() + " " + Stream.of(0.1, 0.2, 0.3).mapToDouble(x -> x).sum() + " " + DoubleStream.of(1e100, 1.0, -1e100).sum());
    double[] tenths = new double[10];
    Arrays.fill(tenths, 0.1);
    System.out.println(Arrays.stream(tenths).sum() + " " + Arrays.stream(tenths).average().getAsDouble() + " " + DoubleStream.of(1e16, 1.0, 1.0).sum() + " " + DoubleStream.of(Double.NaN, 1.0).sum() + " " + DoubleStream.of(Double.POSITIVE_INFINITY, 1.0).sum());
  }
}
