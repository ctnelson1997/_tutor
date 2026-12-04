import java.util.Objects;

// A toString, hashCode or equals that recurses through a library method calling it back (#98): as deep as Java goes.
public class Main {
  static class Node {
    static int mode;
    int value;
    Node next;

    public String toString() {
      switch (mode) {
        case 0:
          return next == null ? "" + value : value + "," + String.valueOf(next);
        case 1: {
          StringBuilder sb = new StringBuilder();
          sb.append(value);
          if (next != null) sb.append(',').append(next);
          return sb.toString();
        }
        case 2:
          return value + (next == null ? "" : "," + Objects.toString(next));
        default:
          if (next != null) System.out.print(next);
          return value % 100 == 0 ? value + "\n" : "";
      }
    }

    public int hashCode() {
      return Objects.hash(value, next);
    }

    public boolean equals(Object o) {
      return o instanceof Node n && n.value == value && Objects.equals(next, n.next);
    }
  }

  static String ends(String s) {
    return s.length() + " " + s.substring(0, 12) + " ... " + s.substring(s.length() - 8);
  }

  // Calls past 2,000 frames take no steps (#73), so every recursion in run() goes 1,000 deep within the steps a run has.
  static void below(int depth, Node a, Node b) {
    if (depth > 0) {
      below(depth - 1, a, b);
      return;
    }
    run(a, b);
  }

  static void run(Node a, Node b) {
    System.out.println("valueOf: " + ends(String.valueOf(a)));
    Node.mode = 1;
    System.out.println("append: " + ends(a.toString()));
    Node.mode = 2;
    System.out.println("Objects.toString: " + ends(Objects.toString(a)));
    System.out.println("hash: " + a.hashCode() + " " + (a.hashCode() == b.hashCode()));
    System.out.println("equals: " + a.equals(b) + " " + Objects.equals(a, b));
    b.next.next.value = -1;
    System.out.println("changed: " + a.equals(b));
    Node.mode = 3;
    System.out.println(a);
  }

  public static void main(String[] args) {
    Node a = null, b = null;
    for (int i = 0; i < 1000; i++) { Node n = new Node(); n.value = i; n.next = a; a = n; Node m = new Node(); m.value = i; m.next = b; b = m; }
    below(2000, a, b);
    System.out.println("done");
  }
}
