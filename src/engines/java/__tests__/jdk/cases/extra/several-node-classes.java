import java.util.*;
import java.util.function.*;

// Data structures that each have a Node, an Iter or an Empty of their own, inner and static, generic or not, and
// a class that shadows, inherits or hides another of its name (#140).
public class Main {
  static StringBuilder log = new StringBuilder();
  public static void main(String[] args) {
    LinkedStack<String> st = new LinkedStack<>(); st.push("a"); st.push("b");
    LinkedQueue<Integer> q = new LinkedQueue<>(); q.add(1); q.add(2); q.add(3);
    BST<String, Integer> t = new BST<>(); for (String s : "the cat sat on the mat".split(" ")) t.put(s, t.get(s) == null ? 1 : t.get(s) + 1);
    Graph g = new Graph(); g.edge("x", "y", 3); g.edge("y", "z", 4);
    System.out.println(st.pop() + st.pop() + q.poll() + q.poll() + t.walk() + g.sum());
    for (int x : q) System.out.print(x + ";"); for (String s : t) System.out.print(s + ";"); System.out.println();
    LinkedStack<Integer>.Node n1 = new LinkedStack<Integer>().new Node(4, null);
    LinkedQueue.Node<String> n2 = new LinkedQueue.Node<>("z");
    System.out.println(n1.item + 1 + n2.item + n1.getClass().getName() + n2.getClass().getName());
    try { new LinkedStack<String>().pop(); } catch (LinkedStack.Empty e) { System.out.println("stack " + e.getMessage() + e.getClass()); }
    try { new LinkedQueue<String>().poll(); } catch (LinkedQueue.Empty e) { System.out.println("queue " + e.getMessage()); }
    System.out.println(new Child().who() + new Other().who() + new Child().make().getClass().getName());
    System.out.println(new Shadow().run() + Node.top() + new Node().v);
    order(); System.out.println(log);
    Object o = new BST.Node<>("k", 1); System.out.println(o instanceof LinkedQueue.Node<?> ? "q" : o instanceof BST.Node<?, ?> b ? "b" + b.key : "none");
    Object[] boxes = { new LinkedQueue.Node[2], new BST.Node[1][1] }; for (Object b : boxes) System.out.println(b.getClass().getName() + " " + b.getClass().getSimpleName() + (b instanceof BST.Node[]) + (b instanceof LinkedQueue.Node[]));
    System.out.println(new P1.Item("i", 2).equals(new P2.Item("i", 2)) + " " + new P1.Item("i", 2).hashCode() + " " + new P2.Item("i", 2).hashCode() + new HashSet<>(List.of(new P1.Item("i", 2), new P2.Item("i", 2))).size());
    Function<P1.Item, P2.Item> conv = i -> new P2.Item(i.name() + "!", i.n()); System.out.println(conv.apply(new P1.Item("c", 1)));
    st.pop();
  }
  static void order() {
    class Rec { void go() { log.append("order;"); } }
    new Rec().go();
    Runnable r = () -> { class Rec2 { } log.append(new Rec2().getClass().getName()); }; r.run();
    { class In { } log.append(new In().getClass().getName()); } { class In { int k; } log.append(new In().getClass().getName() + new In().k); }
    new Object() { void f() { class Rec { void go() { log.append("anon;"); } } new Rec().go(); new Rec().go(); log.append(new Rec().getClass().getName()); } }.f();
  }
}
class Node { int v = 77; static String top() { return "top"; } }
class LinkedStack<E> {
  class Node { E item; Node next; Node(E item, Node next) { this.item = item; this.next = next; size++; } }
  static class Empty extends RuntimeException { Empty() { super("empty stack"); } }
  private Node head; int size;
  void push(E e) { head = new Node(e, head); }
  E pop() { if (head == null) throw new Empty(); E e = head.item; head = head.next; size--; return e; }
}
class LinkedQueue<E> implements Iterable<E> {
  static class Node<T> { T item; Node<T> next; Node(T t) { item = t; } }
  static class Empty extends RuntimeException { Empty() { super("empty queue"); } }
  Node<E> first, last;
  void add(E e) { Node<E> n = new Node<>(e); if (last == null) first = n; else last.next = n; last = n; }
  E poll() { if (first == null) throw new Empty(); E e = first.item; first = first.next; if (first == null) last = null; return e; }
  class Iter implements Iterator<E> { Node<E> at = first; public boolean hasNext() { return at != null; } public E next() { E e = at.item; at = at.next; return e; } }
  public Iterator<E> iterator() { return new Iter(); }
}
class BST<K extends Comparable<K>, V> implements Iterable<K> {
  static class Node<K, V> { K key; V val; Node<K, V> left, right; Node(K k, V v) { key = k; val = v; } }
  Node<K, V> root;
  void put(K k, V v) { root = put(root, k, v); }
  private Node<K, V> put(Node<K, V> n, K k, V v) { if (n == null) return new Node<>(k, v); int c = k.compareTo(n.key); if (c < 0) n.left = put(n.left, k, v); else if (c > 0) n.right = put(n.right, k, v); else n.val = v; return n; }
  V get(K k) { Node<K, V> n = root; while (n != null) { int c = k.compareTo(n.key); if (c == 0) return n.val; n = c < 0 ? n.left : n.right; } return null; }
  String walk() { StringBuilder sb = new StringBuilder(); walk(root, sb); return sb.toString(); }
  private void walk(Node<K, V> n, StringBuilder sb) { if (n == null) return; walk(n.left, sb); sb.append(n.key).append(n.val); walk(n.right, sb); }
  class Iter implements Iterator<K> { Deque<Node<K, V>> stack = new ArrayDeque<>(); Iter() { push(root); } void push(Node<K, V> n) { for (; n != null; n = n.left) stack.push(n); } public boolean hasNext() { return !stack.isEmpty(); } public K next() { Node<K, V> n = stack.pop(); push(n.right); return n.key; } }
  public Iterator<K> iterator() { return new Iter(); }
}
class Graph {
  private static class Node { String name; List<Edge> out = new ArrayList<>(); Node(String n) { name = n; } }
  private static class Edge { Node to; int w; Edge(Node to, int w) { this.to = to; this.w = w; } }
  private final Map<String, Node> nodes = new TreeMap<>();
  void edge(String a, String b, int w) { nodes.computeIfAbsent(a, Node::new).out.add(new Edge(nodes.computeIfAbsent(b, Node::new), w)); }
  int sum() { int s = 0; for (Node n : nodes.values()) for (Edge e : n.out) s += e.w; return s; }
}
class Base { static class Node { public String toString() { return "base node"; } } String who() { return new Node() + ";"; } }
class Child extends Base { Node make() { return new Node(); } String who() { return "child " + new Node() + ";"; } }
class Other extends Base { static class Node { public String toString() { return "other node"; } } String who() { return super.who() + new Node() + ";"; } }
class Shadow {
  class Node { String s() { return "member"; } }
  String run() {
    String r = new Node().s();
    class Node { String s() { return "local"; } }
    r += new Node().s();
    class Holder { class Node { String s() { return "holder"; } } String go() { return new Node().s(); } }
    r += new Holder().go() + new Shadow.Node().s();
    return r;
  }
}
class P1 { record Item(String name, int n) { } }
class P2 { record Item(String name, int n) { } }
