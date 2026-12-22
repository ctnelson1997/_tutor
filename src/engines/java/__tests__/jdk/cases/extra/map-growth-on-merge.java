// #134: HashMap's merge, compute and computeIfAbsent grow a table that is over its threshold before they look
// the key up, so counting a word again can change the order of a map with 13 keys.
import java.util.*;

public class Main {
    static void count(String text) {
        Map<String, Integer> counts = new HashMap<>();
        for (String word : text.split(" ")) counts.merge(word, 1, Integer::sum);
        System.out.println(counts.size() + " " + counts);
    }

    public static void main(String[] args) {
        String words = "the quick brown fox jumps over the lazy dog while seven wizards box fast";
        count(words);
        count(words + " the");
        Map<String, Integer> lengths = new HashMap<>();
        for (String word : words.split(" ")) lengths.computeIfAbsent(word, String::length);
        lengths.computeIfPresent("fox", (k, v) -> v + 100);
        System.out.println(lengths);
        lengths.compute("fox", (k, v) -> v + 100);
        System.out.println(lengths);
    }
}
