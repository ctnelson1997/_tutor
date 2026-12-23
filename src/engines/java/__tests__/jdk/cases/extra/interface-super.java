public class Main {
  interface Named {
    String name();
    default String greet() { return "I am " + name(); }
    static String shout(String s) { return s.toUpperCase() + "!"; }
  }
  interface Polite {
    default String greet() { return "How do you do?"; }
  }
  static class Base {
    int calls;
    String greet() { calls++; return "Base"; }
    public String toString() { return "base"; }
  }
  static class Person implements Named, Polite {
    private final String name;
    Person(String name) { this.name = name; }
    public String name() { return name; }
    @Override
    public String greet() { return Polite.super.greet() + " " + Named.super.greet() + "."; }
  }
  static class Loud extends Person {
    Loud(String name) { super(name); }
    @Override
    public String greet() { return Named.shout(super.greet()); }
  }
  static class Outer extends Base {
    @Override
    String greet() { return "Outer"; }
    public String toString() { return "outer"; }

    class Inner {
      String both() { return Outer.super.greet() + Outer.this.greet() + Outer.super.toString() + Outer.super.calls; }
    }
    Runnable later() {
      return () -> System.out.println(super.greet() + super.toString() + calls);
    }
  }

  public static void main(String[] args) {
    System.out.println(new Person("Ada").greet());
    System.out.println(new Loud("Bo").greet());
    Outer o = new Outer();
    System.out.println(o.new Inner().both());
    o.later().run();

    // Hexadecimal floating-point literals.
    double[] hex = {0x1p3, 0x1.8p1, 0xA.p-1, 0x.8p0, 0x1.fffffffffffffp1023, 0x0.0000000000001p-1022, 0x1p-1074};
    for (double d : hex) System.out.print(d + " ");
    System.out.println();
    float f = 0x1.99999ap-4f, g = 0x1.fffffeP+127f;
    System.out.println(f + " " + g + " " + (0x10p0 == 16));
  }
}
