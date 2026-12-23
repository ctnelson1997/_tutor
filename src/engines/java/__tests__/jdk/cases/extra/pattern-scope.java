import java.util.*;

public class Main {
  static class Point {
    final int x, y;
    Point(int x, int y) { this.x = x; this.y = y; }

    @Override
    public boolean equals(Object o) {
      if (this == o) return true;
      if (!(o instanceof Point other)) return false;
      return x == other.x && y == other.y;
    }

    @Override
    public int hashCode() { return 31 * x + y; }
  }

  static class Labeled extends Point {
    final String label;
    Labeled(int x, int y, String label) { super(x, y); this.label = label; }

    @Override
    public boolean equals(Object o) {
      return o instanceof Labeled that && super.equals(that) && label.equals(that.label);
    }
  }

  static String join(Object a, Object b) {
    if (!(a instanceof String s) || !(b instanceof String t)) return "not both";
    return s + t;
  }

  static int total(Object... values) {
    int sum = 0;
    for (Object v : values) {
      if (!(v instanceof Integer i)) continue;
      sum += i;
    }
    return sum;
  }

  static String first(Object o) {
    if (o instanceof String s && !s.isEmpty()) {
      return "starts with " + s.charAt(0);
    } else if (o instanceof List<?> s && !(s.isEmpty())) {
      return "first " + s.get(0);
    } else if (o instanceof String s) {
      return "empty" + s.length();
    }
    return "?";
  }

  static int size = 2;

  public static void main(String[] args) {
    System.out.println(new Point(1, 2).equals(new Point(1, 2)) + " " + new Point(1, 2).equals("x") + " " + new Labeled(1, 2, "a").equals(new Labeled(1, 2, "a")) + " " + new Labeled(1, 2, "a").equals(new Point(1, 2)));
    System.out.println(join("a", "b") + " " + join("a", 1) + " " + total(1, "x", 2, 3.5, 4));
    System.out.println(first("hey") + ", " + first(List.of(3)) + ", " + first("") + ", " + first(4));

    Object o = "abc";
    boolean isShort = o instanceof String s && s.length() < 5;
    String s = "another s";
    System.out.println(isShort + " " + s);
    System.out.println(o instanceof String text ? text.toUpperCase() : "none");
    System.out.println(!(o instanceof String text) ? "none" : text.length());
    // Not matched, `size` is the field.
    System.out.println(o instanceof Integer size || size > 1);

    while (o instanceof String rest && rest.length() > 1) {
      System.out.print(rest + " ");
      o = rest.substring(1);
    }
    System.out.println(o);

    Object n = 0;
    while (!(n instanceof String word)) {
      n = n.equals(3) ? "three" : (Object) ((Integer) n + 1);
    }
    System.out.println(word);

    Object d = 5;
    do {
      d = "done";
    } while (!(d instanceof String end));
    System.out.println(end);

    for (int i = 0; end instanceof String e && i < e.length(); i += 2) System.out.print(e.charAt(i));
    System.out.println();

    switch (d) {
      case Integer i: System.out.println("int " + i); break;
      case String i when i.length() > 10: System.out.println("long " + i); break;
      case String i: System.out.println("string " + i); break;
      default: System.out.println("default");
    }
  }
}
