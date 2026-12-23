import java.util.*;

public class Main {
  sealed interface Expr permits Num, Neg, Bin {}
  record Num(double value) implements Expr {}
  record Neg(Expr inner) implements Expr {}
  record Bin(char op, Expr left, Expr right) implements Expr {}

  sealed interface Shape permits Circle, Rect {}
  record Point(int x, int y) {}
  record Circle(Point center, int radius) implements Shape {}
  record Rect(Point from, Point to) implements Shape {}
  record Pair<A, B>(A first, B second) {}
  record Box<T>(T value) {}
  record Loud(int n) {
    public int n() {
      System.out.println("n() is read");
      return n * 10;
    }
  }
  record Broken(String s) {
    public String s() { throw new IllegalStateException("no " + s); }
  }

  static double eval(Expr e) {
    return switch (e) {
      case Num(double v) -> v;
      case Neg(Num(var v)) -> -v;
      case Neg(Expr inner) -> -eval(inner);
      case Bin(char op, Expr l, Expr r) when op == '+' -> eval(l) + eval(r);
      case Bin(char op, Expr l, Expr r) when op == '*' -> eval(l) * eval(r);
      case Bin(char op, var l, var r) -> throw new UnsupportedOperationException("op " + op);
    };
  }

  static Expr simplify(Expr e) {
    if (e instanceof Bin(char op, Num(double a), Num(double b)) && op == '+') return new Num(a + b);
    if (e instanceof Neg(Neg(Expr inner))) return simplify(inner);
    return e;
  }

  static String area(Shape s) {
    switch (s) {
      case Circle(Point(int x, int y), int r) when x == 0 && y == 0:
        return "centered " + r;
      case Circle(Point p, int r):
        return "circle at " + p + " " + r;
      case Rect(Point(var x1, var y1), Point(var x2, var y2)):
        int w = x2 - x1, h = y2 - y1;
        return "rect " + w * h;
    }
  }

  static String both(Pair<Shape, Shape> p) {
    return switch (p) {
      case Pair<Shape, Shape>(Circle a, Circle b) -> "circles " + (a.radius() + b.radius());
      case Pair<Shape, Shape>(Circle a, Rect b) -> "circle, rect";
      case Pair<Shape, Shape>(Rect a, var b) -> "rect, " + b.getClass().getSimpleName();
    };
  }

  static String kind(Object o) {
    return switch (o) {
      case null -> "nothing";
      case Pair(String s, Integer i) when i > 2 -> s.repeat(i);
      case Pair(String s, var other) -> s + "/" + other;
      case Pair(var a, Pair(var b, var c)) -> a + "," + b + "," + c;
      case Pair<?, ?> p -> "pair " + p;
      case Box(int[] a) -> "ints " + a.length;
      case Box(var v) -> "box of " + v;
      default -> "other";
    };
  }

  public static void main(String[] args) {
    Expr e = new Bin('+', new Num(2), new Bin('*', new Neg(new Num(3)), new Neg(new Neg(new Num(4)))));
    System.out.println(eval(e) + " " + e);
    System.out.println(simplify(new Bin('+', new Num(1), new Num(2.5))) + " " + simplify(new Neg(new Neg(new Num(7)))));
    try {
      eval(new Bin('/', new Num(1), new Num(2)));
    } catch (UnsupportedOperationException x) {
      System.out.println(x.getMessage());
    }

    for (Shape s : List.of(new Circle(new Point(0, 0), 3), new Circle(new Point(1, 0), 4), new Rect(new Point(1, 1), new Point(4, 6)))) System.out.println(area(s));
    Shape circle = new Circle(new Point(0, 0), 1), rect = new Rect(new Point(0, 0), new Point(1, 1));
    System.out.println(both(new Pair<>(circle, circle)) + "; " + both(new Pair<>(circle, rect)) + "; " + both(new Pair<>(rect, circle)));

    Object[] things = {null, new Pair<>("ab", 3), new Pair<>("ab", 1), new Pair<>("k", null), new Pair<>(1, new Pair<>(2, 'c')), new Pair<>(1, 2),
        new Box<>(new int[]{1, 2}), new Box<>("s"), new Box<>(null), 5};
    for (Object o : things) System.out.println(kind(o));

    Object o = new Pair<>(new Point(3, 4), null);
    if (o instanceof Pair(Point(int x, int y), var second)) System.out.println(x * y + " " + second);
    if (!(o instanceof Pair(Point p, Object q))) System.out.println("no pair");
    else System.out.println(p + " " + q);
    if (o instanceof Pair(Point p, String s)) System.out.println("a String");
    else System.out.println("null is no String");
    if (new Loud(4) instanceof Loud(int n)) System.out.println(n);
    try {
      if (new Broken("way") instanceof Broken(String s)) System.out.println(s);
    } catch (MatchException x) {
      System.out.println(x.getMessage() + " | " + x.getCause().getMessage());
    }
    try {
      System.out.println(area(new Circle(null, 2)) + " " + area(new Rect(null, null)));
    } catch (MatchException x) {
      System.out.println("unmatched " + x.getMessage());
    }
  }
}
