// #103: a generic call takes its type arguments from its target as well as from its arguments
// (JLS §18.5.2), and the least upper bound of two classes includes the interfaces they share.
import java.util.*;
import java.util.function.*;
import java.util.stream.*;

public class Main {
    interface Shape { double area(); }
    record Circle(double r) implements Shape { public double area() { return 3 * r * r; } }
    record Square(double s) implements Shape { public double area() { return s * s; } }
    static class Dog implements Shape { public double area() { return 1; } }
    static class Cat implements Shape { public double area() { return 2; } }

    static List<Shape> shapes() {
        return List.of(new Circle(1), new Square(2));
    }

    static double total(List<Shape> shapes) {
        double t = 0;
        for (Shape s : shapes) t += s.area();
        return t;
    }

    public static void main(String[] args) {
        List<Object> words = List.of("a", "b");
        List<Number> numbers = Arrays.asList(1, 2);
        Map<String, Object> settings = new TreeMap<>(Map.of("depth", 1, "width", 2));
        Optional<Object> maybe = Optional.of("s");
        List<List<Object>> nested = List.of(List.of(1, "a"), List.of("b"));
        System.out.println(words + " " + numbers + " " + settings + " " + maybe + " " + nested);

        System.out.println(total(shapes()) + " " + total(List.of(new Square(3))) + " " + total(Arrays.asList(new Dog(), new Cat())));
        List<Shape> all = new ArrayList<>(shapes());
        all.addAll(List.of(new Dog(), new Square(1)));
        Collections.addAll(all, new Cat(), new Circle(2));
        System.out.println(total(all));

        boolean first = args.length == 0;
        Shape chosen = first ? new Dog() : new Cat();
        System.out.println(chosen.area() + " " + (first ? new Circle(1) : new Square(1)).area());
        System.out.println(List.of(new Dog(), new Cat()).get(1).area());
        System.out.println(Stream.of(new Circle(1), new Square(2)).mapToDouble(Shape::area).sum());
        Supplier<List<Shape>> supplier = () -> List.of(new Circle(1), new Dog());
        System.out.println(supplier.get().size());
    }
}
