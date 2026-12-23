import java.util.*;
import java.util.function.*;

// Classes that share a simple name, nested in different ones: two linked structures' nodes, exceptions, enums,
// records, inner and local classes, told apart by overloads, instanceof, casts, patterns and catch clauses (#140).
public class Main {
  static class MyList {
    static class Node implements Comparable<Node> {
      static int made = 0;
      int v; Node next;
      Node(int v) { this.v = v; made++; }
      public int compareTo(Node o) { return Integer.compare(v, o.v); }
      public String toString() { return "L" + v; }
    }
    static class EmptyException extends RuntimeException { EmptyException(String m) { super(m); } }
    enum Color { RED, GREEN }
    record Pair(int a, Node b) { }
    Node head;
    void push(int v) { Node n = new Node(v); n.next = head; head = n; }
    int pop() { if (head == null) throw new EmptyException("list"); int v = head.v; head = head.next; return v; }
  }
  static class MyTree {
    static class Node {
      static int made = 100;
      String s; Node left, right;
      Node(String s) { this.s = s; made++; }
      void insert(String t) {
        if (t.compareTo(s) < 0) { if (left == null) left = new Node(t); else left.insert(t); }
        else { if (right == null) right = new Node(t); else right.insert(t); }
      }
    }
    static class EmptyException extends RuntimeException { }
    enum Color { RED, BLACK; Color other() { return this == RED ? BLACK : RED; } }
    record Pair(int a, Node b) { }
    class Cursor { int at; Cursor() { at = 7; } int go() { return at + root.s.length(); } }
    Node root;
    int min() { if (root == null) throw new EmptyException(); return 1; }
  }
  class Cursor { int at = 3; int go() { return at; } }
  interface Shape { double area(); }
  static class A { static class Box implements Shape { public double area() { return 1; } } }
  static class B { static class Box implements Shape { public double area() { return 2; } } }

  static String kind(Object o) {
    if (o instanceof MyList.Node n) return "list node " + n.v;
    if (o instanceof MyTree.Node n) return "tree node " + n.s;
    return switch (o) {
      case MyList.Color c when c == MyList.Color.RED -> "list red";
      case MyList.Color c -> "list color " + c;
      case MyTree.Color c -> "tree color " + c.other();
      case MyList.Pair(int a, MyList.Node b) -> "list pair " + a + b;
      case MyTree.Pair(var a, var b) -> "tree pair " + a + b.s;
      case A.Box b -> "A box";
      case B.Box b -> "B box";
      default -> "?" + o.getClass().getSimpleName();
    };
  }
  static void f(MyList.Node n) { System.out.println("f list"); }
  static void f(MyTree.Node n) { System.out.println("f tree"); }
  static void g(MyList.Node[] n) { System.out.println("g list " + n.length); }
  static void g(MyTree.Node[] n) { System.out.println("g tree " + n.length); }

  /** A ClassCastException's message, without the class loaders, which depend on how the program is started. */
  static String before(Exception e) { return e.getMessage() == null ? "null" : e.getMessage().replaceAll(" \\(.*", ""); }

  public static void main(String[] args) {
    MyList list = new MyList();
    list.push(3); list.push(5);
    MyTree tree = new MyTree();
    tree.root = new MyTree.Node("m");
    tree.root.insert("c"); tree.root.insert("x");
    System.out.println(list.head + " " + list.head.next.v + tree.root.left.s + tree.root.right.s);
    System.out.println(MyList.Node.made + " " + MyTree.Node.made);
    Object[] all = { list.head, tree.root, MyList.Color.RED, MyTree.Color.RED, MyList.Color.GREEN, new MyList.Pair(1, list.head), new MyTree.Pair(2, tree.root), new A.Box(), new B.Box(), new Main().new Cursor(), tree.new Cursor() };
    for (Object o : all) System.out.println(kind(o) + " " + o.getClass().getName() + " " + o.getClass().getSimpleName());
    f(list.head); f(tree.root);
    g(new MyList.Node[2]); g(new MyTree.Node[3]);
    System.out.println(new Main().new Cursor().go() + tree.new Cursor().go());
    System.out.println(tree.root.toString().startsWith("Main$MyTree$Node@"));
    System.out.println(new MyList.Pair(1, null) + " " + new MyTree.Pair(1, null) + " " + new MyList.Pair(1, null).equals(new MyTree.Pair(1, null)) + new MyList.Pair(1, null).equals(new MyList.Pair(1, null)));
    System.out.println(new MyTree.Node[1].getClass().getName() + " " + new MyTree.Node[1][2].getClass().getSimpleName());
    try { Object o = list.head; MyTree.Node n = (MyTree.Node) o; } catch (ClassCastException e) { System.out.println(before(e)); }
    try { Object[] a = new MyTree.Node[1]; a[0] = list.head; } catch (ArrayStoreException e) { System.out.println(before(e)); }
    try { Object o = new MyList.Node[1]; MyTree.Node[] n = (MyTree.Node[]) o; } catch (ClassCastException e) { System.out.println(before(e)); }
    try { new MyTree().min(); } catch (MyList.EmptyException e) { System.out.println("wrong"); } catch (MyTree.EmptyException e) { System.out.println("tree " + e); }
    try { new MyList().pop(); } catch (MyTree.EmptyException e) { System.out.println("wrong"); } catch (MyList.EmptyException e) { System.out.println("list " + e); }
    System.out.println(Arrays.toString(MyList.Color.values()) + Arrays.toString(MyTree.Color.values()) + MyTree.Color.valueOf("BLACK").ordinal());
    try { MyList.Color.valueOf("BLACK"); } catch (IllegalArgumentException e) { System.out.println(e.getMessage()); }
    Map<MyTree.Color, Integer> em = new EnumMap<>(MyTree.Color.class); em.put(MyTree.Color.BLACK, 1); em.put(MyTree.Color.RED, 2); System.out.println(em);
    System.out.println(EnumSet.allOf(MyList.Color.class) + " " + EnumSet.complementOf(EnumSet.of(MyTree.Color.RED)));
    System.out.println(MyTree.Color.RED.getDeclaringClass() + " " + MyTree.Color.class.getEnumConstants().length + MyTree.Color.class.getSimpleName());
    Object lr = MyList.Color.RED, tr = MyTree.Color.RED; System.out.println(lr.equals(tr) + " " + (lr == tr));
    PriorityQueue<MyList.Node> pq = new PriorityQueue<>(); pq.add(new MyList.Node(4)); pq.add(new MyList.Node(1)); System.out.println(pq);
    try { new TreeSet<Object>().add(tree.root); } catch (ClassCastException e) { System.out.println(before(e)); }
    try { TreeSet<Object> s = new TreeSet<>(); s.add(MyList.Color.RED); s.add(MyTree.Color.RED); } catch (ClassCastException e) { System.out.println(before(e)); }
    local1(); local2();
    Supplier<MyTree.Node> s = () -> new MyTree.Node("q"); System.out.println(s.get().s);
    Function<Integer, MyList.Node> mk = MyList.Node::new; System.out.println(mk.apply(9));
    System.out.println(new Object() { class Node { int k = 5; } int r() { return new Node().k; } }.r());
    try { new MyTree().root.insert("s"); } catch (NullPointerException e) { System.out.println(e.getMessage()); }
    new MyList().pop();
  }
  static void local1() { class Node { int v = 1; public String toString() { return "n1"; } } class Extra { } Object o = new Node(); System.out.println(o + o.getClass().getName() + (o instanceof Node) + new Extra().getClass().getName()); }
  static void local2() { class Node { int v = 2; Node next; } Node o = new Node(); System.out.println(o.getClass().getName() + o.v + ((Object) o instanceof MyList.Node) + new Node[3].getClass().getName()); }
}
