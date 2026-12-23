import java.util.*;

// When classes are initialized, superclasses first (#144; JLS 12.4.1).
public class Main extends Low {
  static final List<String> log = new ArrayList<>();
  static { System.out.println("Main static"); }
  static int p(String s) { System.out.println(s); return 1; }

  static class A { static { System.out.println("A static"); } { System.out.println("A init"); } A() { System.out.println("A()"); } }
  static class B extends A { static { System.out.println("B static"); } { System.out.println("B init"); } B() { System.out.println("B()"); } }

  // an interface is initialized for its class only if it has a default method
  interface I { int X = p("I.X"); default void d() { } }
  interface J { int Y = p("J.Y"); void e(); }
  static class Impl implements I, J { static { System.out.println("Impl"); } public void e() { } }

  // a registry each subclass adds itself to
  static abstract class Shape { static final Map<String, Integer> SIDES = new TreeMap<>(); static { SIDES.put("circle", 0); } abstract int sides(); }
  static class Square extends Shape { static { SIDES.put("square", 4); } int sides() { return SIDES.get("square"); } }

  static class Bad { static int v = 1; static { if (v > 0) throw new IllegalStateException("bad"); } }
  static class Worse extends Bad { static { System.out.println("never"); } }

  public static void main(String[] args) {
    System.out.println("main");
    new B(); new B();
    Low.hi();
    new Impl(); System.out.println(Impl.Y);
    System.out.println(Q.C); System.out.println(Q.v); // a constant of P, then a field of P: Q isn't initialized
    System.out.println(R.S); Q[] qs = new Q[2]; System.out.println(qs.length); System.out.println(R.T);
    Class<?> c = Q.class; System.out.println(c.getSimpleName()); new Q();
    System.out.println(new Square().sides() + " " + Shape.SIDES);
    try { new Worse(); } catch (ExceptionInInitializerError e) { System.out.println(e.getCause()); }
    try { new Worse(); } catch (NoClassDefFoundError e) { System.out.println("no " + e.getClass().getSimpleName()); }
  }
}
class Base { static int n = 1; static { System.out.println("Base " + n); } }
class Mid extends Base { static int m = n + 1; static { System.out.println("Mid " + m); } static void hi() { System.out.println("hi"); } }
class Low extends Mid { static int k = m + n; static { System.out.println("Low " + k); } }
class P { static { System.out.println("P"); } static int v = 5; static final int C = 6; }
class Q extends P { static { System.out.println("Q"); } }
class R { static { System.out.println("R"); } static final String S = "s"; static final Integer T = 3; }
