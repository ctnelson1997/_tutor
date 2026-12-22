// #115: count() doesn't run a pipeline whose size is known, and sorted() is skipped for sorted elements.
import java.util.*;
import java.util.stream.*;

public class Main {
    public static void main(String[] args) {
        System.out.println(List.of(4, 9, 2, 7).stream().peek(q -> System.out.print(q + ";")).count());
        System.out.println(List.of(4, 9, 2, 7).stream().peek(q -> System.out.print(q + ";")).filter(q -> q > 3).count());
        System.out.println(Stream.of(3, 1, 2).sorted().peek(q -> System.out.print(q + ";")).map(q -> q * 2).count());
        System.out.println(IntStream.range(1, 9).boxed().peek(q -> System.out.print(q + ";")).sorted().limit(3).toList());
    }
}
