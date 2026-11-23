// #75: Java 21's sequenced collections (reversed() views read live), Scanner delimiters, Random's
// long seeds and nextGaussian, Enum.getDeclaringClass, getStackTrace, and the library's ClassCastException messages.
import java.util.*;

public class Main {
  enum Color { RED, GREEN }

  enum Op {
    PLUS { int apply(int a, int b) { return a + b; } };
    abstract int apply(int a, int b);
  }

  static void fail() {
    throw new RuntimeException("x");
  }

  public static void main(String[] args) {
    List<Integer> l = new ArrayList<>(List.of(1, 2, 3));
    System.out.println(l.reversed() + " " + l.getFirst() + " " + l.getLast());
    l.addFirst(0);
    l.addLast(4);
    System.out.println(l + " " + l.removeFirst() + " " + l.removeLast() + " " + l);
    List<Integer> r = l.reversed();
    l.add(4);
    System.out.println(r + " " + r.size() + " " + r.contains(4) + " " + r.indexOf(1) + " " + r.get(1) + " " + r.getFirst());
    for (int x : r) System.out.print(x + ";");
    System.out.println();
    System.out.println(r.stream().map(x -> x * 2).toList() + " " + r.reversed() + " " + (r.reversed() == l) + " " + r.equals(List.of(4, 3, 2, 1)));
    try {
      for (int x : r) l.add(x);
    } catch (ConcurrentModificationException e) {
      System.out.println("ConcurrentModificationException");
    }

    LinkedHashMap<String, Integer> m = new LinkedHashMap<>();
    m.put("a", 1);
    m.put("b", 2);
    m.put("c", 3);
    System.out.println(m.firstEntry() + " " + m.lastEntry());
    m.putFirst("z", 0);
    m.putLast("a", 9);
    System.out.println(m + " " + m.pollLastEntry() + " " + m.pollFirstEntry() + " " + m + " " + m.reversed());
    LinkedHashMap<String, Integer> lm = new LinkedHashMap<>();
    lm.put("x", 1);
    lm.put("y", 2);
    lm.put("z", 3);
    var rm = lm.reversed();
    lm.put("w", 4);
    System.out.println(rm + " " + rm.get("y") + " " + rm.keySet() + " " + rm.values() + " " + rm.firstEntry());
    for (Map.Entry<String, Integer> e : rm.entrySet()) System.out.print(e.getKey() + e.getValue());
    System.out.println();
    rm.forEach((k, v) -> System.out.print(k));
    System.out.println();

    LinkedHashSet<Integer> s = new LinkedHashSet<>(List.of(3, 1, 2));
    System.out.println(s.getFirst() + " " + s.getLast() + " " + s.reversed() + " " + s.reversed().contains(1));
    s.addFirst(2);
    System.out.println(s + " " + s.removeLast() + " " + s);
    Deque<Integer> d = new ArrayDeque<>(List.of(1, 2, 3));
    System.out.println(d.reversed() + " " + d.getFirst() + " " + d.reversed().peekFirst());
    LinkedList<Integer> ll = new LinkedList<>(List.of(1, 2, 3));
    System.out.println(ll.reversed() + " " + ll.reversed().getFirst() + " " + ll.reversed().get(0));
    TreeSet<Integer> ts = new TreeSet<>(List.of(5, 1, 3));
    System.out.println(ts.reversed() + " " + ts.getFirst() + " " + ts.getLast() + " " + ts.removeFirst() + " " + ts);
    try { ts.addFirst(9); } catch (UnsupportedOperationException e) { System.out.println("UnsupportedOperationException"); }
    TreeMap<String, Integer> tm = new TreeMap<>(Map.of("a", 1, "b", 2, "c", 3));
    System.out.println(tm.reversed() + " " + tm.reversed().firstEntry());

    Scanner sc = new Scanner("1,2,,3").useDelimiter(",");
    while (sc.hasNext()) System.out.print("[" + sc.next() + "]");
    System.out.println();
    Scanner s2 = new Scanner("a; b;c");
    s2.useDelimiter(";\\s*");
    System.out.println(s2.next() + s2.next() + s2.next());
    Scanner s3 = new Scanner("a,b\nc,d");
    s3.useDelimiter("[,\\n]");
    while (s3.hasNext()) System.out.print(s3.next() + "|");
    System.out.println();
    Scanner s4 = new Scanner("1, 2,3 ,4").useDelimiter("\\s*,\\s*");
    int sum = 0;
    while (s4.hasNextInt()) sum += s4.nextInt();
    System.out.println(sum);
    Scanner s5 = new Scanner("abc 123 x9");
    System.out.println(s5.hasNext("[a-z]+") + " " + s5.next("[a-z]+") + " " + s5.hasNext("[a-z]+") + " " + s5.hasNextInt() + " " + s5.next() + " " + s5.hasNext("x\\d"));

    System.out.println(new Random(123456789012345678L).nextInt(1000) + " " + new Random(-987654321987654321L).nextLong() + " " + new Random(Long.MAX_VALUE).nextDouble());
    Random g = new Random(42);
    System.out.println(g.nextGaussian() + " " + g.nextGaussian() + " " + g.nextGaussian() + " " + g.nextInt(10));
    g.setSeed(3);
    System.out.println(g.nextGaussian() + " " + g.nextGaussian() + " " + g.nextInt(5));
    Random q = new Random(Long.MIN_VALUE);
    System.out.println(q.nextLong() + " " + q.nextLong() + " " + q.nextInt());

    System.out.println(Color.RED.getDeclaringClass() + " " + Color.GREEN.getDeclaringClass().getSimpleName() + " " + Op.PLUS.getDeclaringClass() + " " + Op.PLUS.apply(2, 3));
    try {
      fail();
    } catch (RuntimeException e) {
      StackTraceElement[] st = e.getStackTrace();
      System.out.println(st[0].getMethodName() + " " + st[0].getLineNumber() + " " + st[0].getClassName() + " " + st[0].getFileName() + " " + st[0] + " " + st[1]);
    }

    try {
      Object o = "s";
      Integer i = (Integer) o;
    } catch (ClassCastException e) {
      System.out.println(e.getMessage());
    }
    try {
      Object o = new ArrayList<Integer>();
      Map<?, ?> mm = (Map<?, ?>) o;
    } catch (ClassCastException e) {
      System.out.println(e.getMessage());
    }
    try {
      Object o = new int[2];
      String str = (String) o;
    } catch (ClassCastException e) {
      System.out.println(e.getMessage());
    }
  }
}
