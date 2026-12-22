// #108: String.lines() is a Stream<String>, so println prints what it gives, whatever type that is.
import java.util.stream.*;

public class Main {
    public static void main(String[] args) {
        String text = "b\na\nc";
        System.out.println(text.lines().toList());
        System.out.println(text.lines().sorted().collect(Collectors.joining(",")));
        System.out.println(text.lines().map(s -> s + "!").findFirst().get());
    }
}
