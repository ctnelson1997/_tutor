// #109: constructors and functional interfaces the JDK has, which javac accepts.
import java.util.function.*;

public class Main {
    @SuppressWarnings("removal")
    public static void main(String[] args) {
        Integer five = new Integer(5);
        Double half = new Double("0.5");
        Character c = new Character('c');
        System.out.println(five + half + " " + c + " " + (new Integer(5) == new Integer(5)));
        DoubleSupplier two = () -> 2;
        ObjIntConsumer<String> print = (s, n) -> System.out.println(s + n);
        print.accept("n", (int) two.getAsDouble());
        try {
            throw new IndexOutOfBoundsException(7);
        } catch (IndexOutOfBoundsException e) {
            System.out.println(e.getMessage());
        }
        try {
            throw new AssertionError(42);
        } catch (AssertionError e) {
            System.out.println(e.getMessage());
        }
        System.out.println(new String(new byte[]{72, 105}));
    }
}
