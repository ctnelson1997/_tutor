// #134: compute, computeIfAbsent, computeIfPresent and merge refuse a function that changes the map (the recursive
// memo), and groupingBy, which collects through computeIfAbsent, grows a table over its threshold as they do.
import java.util.*;
import java.util.stream.*;

public class Main {
    static Map<Integer, Long> memo = new HashMap<>();

    static long fib(int n) {
        if (n < 2) return n;
        return memo.computeIfAbsent(n, k -> fib(k - 1) + fib(k - 2));
    }

    static void attempt(String name, Runnable r) {
        try {
            r.run();
            System.out.println(name + " finished");
        } catch (RuntimeException e) {
            System.out.println(name + " " + e);
        }
    }

    public static void main(String[] args) {
        attempt("fib(2)", () -> System.out.println(fib(2)));
        attempt("fib(10)", () -> System.out.println(fib(10)));
        memo = new TreeMap<>();
        attempt("fib(10) in a TreeMap", () -> System.out.println(fib(10)));
        Map<String, Integer> map = new HashMap<>(Map.of("a", 1));
        attempt("merge", () -> map.merge("a", 1, (x, y) -> map.put("b", 2) == null ? x + y : 0));
        attempt("compute", () -> map.compute("a", (k, v) -> map.remove("b")));
        attempt("computeIfPresent", () -> map.computeIfPresent("a", (k, v) -> map.put("a", 5)));
        attempt("null function", () -> map.computeIfAbsent("zz", null));
        System.out.println(map);

        List<String> words = List.of("the quick brown fox jumps over the lazy dog while seven wizards box fast the".split(" "));
        System.out.println(words.stream().collect(Collectors.groupingBy(w -> w)));
        System.out.println(words.stream().collect(Collectors.groupingBy(w -> w, Collectors.counting())));
        System.out.println(words.stream().collect(Collectors.toMap(w -> w, String::length, Integer::sum)));
    }
}
