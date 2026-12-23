import java.util.*;

// #118: what a Class object says of a class, objects told apart by
// System.identityHashCode, system properties, and UUIDs.
public class Main {
    interface Shape {
        default String describe() {
            StringBuilder chain = new StringBuilder();
            for (Class<?> c = getClass(); c != null; c = c.getSuperclass()) chain.append(c.getSimpleName()).append(" < ");
            return chain.substring(0, chain.length() - 3);
        }
    }

    static abstract class Base implements Shape {}

    static class Circle extends Base implements Comparable<Circle> {
        public int compareTo(Circle o) {
            return 0;
        }
    }

    record Point(int x, int y) implements Shape {}

    enum Op {
        ADD {
            int apply(int a, int b) { return a + b; }
        },
        NEG;

        int apply(int a, int b) { return -a; }
    }

    static <T extends Enum<T>> String names(Class<T> type) {
        StringJoiner names = new StringJoiner("|");
        for (T constant : type.getEnumConstants()) names.add(constant.name().toLowerCase());
        return names.toString();
    }

    static <T> List<T> only(Class<T> type, Object... values) {
        List<T> found = new ArrayList<>();
        for (Object v : values) if (type.isInstance(v)) found.add(type.cast(v));
        return found;
    }

    static final class Key {
        final int id;
        Key(int id) { this.id = id; }
        @Override public boolean equals(Object o) {
            return o != null && getClass() == o.getClass() && id == ((Key) o).id;
        }
        @Override public int hashCode() { return id; }
    }

    public static void main(String[] args) {
        System.out.println(new Circle().describe() + ", " + new Point(1, 2).describe());
        for (Class<?> c : List.of(Shape.class, Base.class, Point.class, Op.class, Op.ADD.getClass(), int[].class, int.class, String.class)) {
            System.out.println(c + " " + c.isInterface() + c.isEnum() + c.isRecord() + c.isArray() + c.isPrimitive() + " " + c.getSuperclass());
        }
        System.out.println(names(Op.class) + " " + Arrays.toString(Circle.class.getInterfaces()) + " " + Op.ADD.getDeclaringClass().getSimpleName() + " " + Op.valueOf("ADD").apply(2, 3) + Op.NEG.apply(2, 3));
        System.out.println(only(Integer.class, 1, "two", 3.0, 4) + " " + only(Number.class, 1, "two", 3.0, 4L) + " " + String[][].class.getComponentType().getTypeName() + " " + String.class.getPackageName());
        try {
            Object text = "five";
            Integer.class.cast(text);
        } catch (ClassCastException e) {
            System.out.println(e.getMessage());
        }

        Key a = new Key(7), b = new Key(7);
        System.out.println(a.equals(b) + " " + (a.hashCode() == b.hashCode()) + " " + (System.identityHashCode(a) == System.identityHashCode(b)) + " " + (System.identityHashCode(a) == System.identityHashCode(a)) + " " + System.identityHashCode(null));
        String word = "hi", copy = new String("hi");
        System.out.println((System.identityHashCode(word) == System.identityHashCode("hi")) + " " + (System.identityHashCode(word) == System.identityHashCode(copy)) + " " + (word.hashCode() == copy.hashCode()));
        Object plain = new Object();
        System.out.println(System.identityHashCode(plain) == plain.hashCode());
        System.out.println(System.getProperty("java.version").split("\\.")[0] + " " + System.getProperty("no.such.key") + " " + System.getProperty("no.such.key", "none") + " " + System.getenv("NO_SUCH_VARIABLE"));

        UUID id = UUID.nameUUIDFromBytes("student-42".getBytes());
        System.out.println(id + " v" + id.version() + " " + id.equals(UUID.fromString(id.toString())) + " " + id.hashCode() + " " + new UUID(1, 2) + " " + new UUID(1, 2).compareTo(new UUID(-1, 2)));
        UUID random = UUID.randomUUID();
        System.out.println(random.version() + " " + random.toString().length() + " " + random.equals(UUID.randomUUID()));
    }
}
