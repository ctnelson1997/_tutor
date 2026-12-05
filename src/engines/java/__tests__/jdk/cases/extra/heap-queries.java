import java.util.*;
import java.util.function.*;

// Library calls that change nothing (#98) between ones that do: queries of collections and StringBuilders, an access-ordered map, callbacks that change their objects, views, iterators, traversals. Each step draws what a full walk of the heap draws.
public class Main {
  static class Node {
    int value;
    Node next;
    Node(int v) { value = v; }
    public int hashCode() { value++; return 7; }
    public boolean equals(Object o) { return o instanceof Node n && n.next == next; }
  }
  static class Key implements Comparable<Key> {
    int k;
    int seen;
    Key(int k) { this.k = k; }
    public int compareTo(Key o) { seen++; o.seen++; return Integer.compare(k, o.k); }
    public String toString() { return "K" + k; }
  }
  static class Res implements AutoCloseable {
    public void close() { throw new IllegalStateException("close"); }
  }

  public static void main(String[] args) {
    List<Node> list = new ArrayList<>();
    for (int i = 0; i < 4; i++) list.add(new Node(i));
    int s = 0;
    for (int i = 0; i < list.size(); i++) {
      s += list.get(i).value;
    }
    Node a = list.get(0);
    a.next = list.get(1);
    s++;
    list.get(1).next = list.get(2);
    s++;
    Node cur = a;
    while (cur != null) {
      cur.value += 10;
      cur = cur.next;
    }
    a = null;
    s++;
    list.remove(0);
    s++;
    Map<Node, Integer> hm = new HashMap<>();
    hm.put(list.get(0), 1);
    s++;
    hm.get(list.get(1));
    s++;
    hm.containsKey(list.get(2));
    s++;
    LinkedHashMap<String, Integer> lru = new LinkedHashMap<>(16, 0.75f, true);
    lru.put("x", 1);
    lru.put("y", 2);
    s++;
    lru.get("x");
    s++;
    lru.getOrDefault("y", 0);
    s++;
    TreeSet<Key> keys = new TreeSet<>();
    Key k1 = new Key(5), k2 = new Key(3);
    keys.add(k1);
    keys.add(k2);
    s++;
    keys.contains(new Key(4));
    s++;
    keys.first();
    s++;
    StringBuilder sb = new StringBuilder("ab");
    int len = sb.length();
    sb.append(len);
    s += sb.length();
    char c = sb.charAt(0);
    s++;
    Optional<Node> first = list.stream().findFirst();
    s += first.get().value;
    first.ifPresent(n -> n.value = 99);
    s++;
    Key[] arr = {new Key(2), new Key(1), new Key(3)};
    Arrays.sort(arr);
    s++;
    Collections.max(Arrays.asList(arr));
    s++;
    Node[] nodes = new Node[3];
    Arrays.fill(nodes, list.get(0));
    s++;
    Node[] copy = new Node[3];
    System.arraycopy(nodes, 0, copy, 0, 3);
    s++;
    List<Node> sub = list.subList(0, 2);
    s += sub.get(0).value;
    sub.get(1).value = 42;
    s++;
    Set<Map.Entry<Node, Integer>> es = hm.entrySet();
    hm.put(list.get(1), 2);
    s++;
    es.size();
    s++;
    Iterator<Node> it = list.iterator();
    it.next();
    s++;
    it.hasNext();
    s++;
    PriorityQueue<Integer> pq = new PriorityQueue<>();
    pq.offer(4);
    pq.offer(1);
    s += pq.peek();
    pq.poll();
    s++;
    List<Integer> rev = new ArrayList<>(List.of(1, 2, 3)).reversed();
    s += rev.get(0);
    try (Res r = new Res()) {
      throw new RuntimeException("body");
    } catch (RuntimeException e) {
      s += e.getSuppressed().length;
      e.initCause(new Error("cause"));
      s++;
      e.getCause();
      s++;
    }
    Node fresh = new Node(1);
    fresh.next = list.get(0);
    s++;
    list.get(2).next = fresh;
    s++;
    fresh = null;
    s++;
    list.clear();
    s++;
    Supplier<String> sup = () -> String.valueOf(k1.seen);
    s += sup.get().length();
    Deque<Node> dq = new ArrayDeque<>();
    dq.push(new Node(8));
    s += dq.peekFirst().value;
    s += dq.getFirst().value;
    s++;
    System.out.println(s + " " + lru + " " + keys + " " + k1.seen + " " + k2.seen + " " + sb + " " + c + " " + Arrays.toString(arr) + " " + rev + " " + dq.size());
  }
}
