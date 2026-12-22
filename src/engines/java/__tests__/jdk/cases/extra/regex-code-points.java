// #117: a regex matches code points, `$` also matches before a final line break, and anchors can be quantified.
import java.util.*;

public class Main {
    public static void main(String[] args) {
        System.out.println("\uD83D\uDE00ok".replaceAll(".", "<$0>"));
        System.out.println(Arrays.toString("one\ttwo\n".split("$")));
        System.out.println("ab".replaceFirst("^?", "_") + " " + "1".matches("(?<=a)*1"));
        StringBuilder sb = new StringBuilder("abc");
        try {
            sb.replace(5, 7, "XY");
        } catch (StringIndexOutOfBoundsException e) {
            System.out.println(e.getMessage());
        }
        try {
            List.of(1).get(2);
        } catch (IndexOutOfBoundsException e) {
            System.out.println(e);
        }
    }
}
