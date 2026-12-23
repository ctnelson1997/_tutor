import java.util.*;

public class Main {
  // A cache that drops its least recently used entry.
  static class LRUCache<K, V> extends LinkedHashMap<K, V> {
    private final int capacity;
    private int hits;

    LRUCache(int capacity) {
      super(16, 0.75f, true);
      this.capacity = capacity;
    }

    @Override
    protected boolean removeEldestEntry(Map.Entry<K, V> eldest) {
      return size() > capacity;
    }

    @Override
    public V get(Object key) {
      if (containsKey(key)) hits++;
      return super.get(key);
    }
  }

  // Effective Java's example of why inheriting from a collection is fragile: HashSet.addAll calls add.
  static class CountingSet<E> extends HashSet<E> {
    private int added = 0;
    CountingSet() {}
    CountingSet(Collection<? extends E> c) { super(c); }
    @Override public boolean add(E e) { added++; return super.add(e); }
    @Override public boolean addAll(Collection<? extends E> c) { added += c.size(); return super.addAll(c); }
    int added() { return added; }
  }

  static class CountingList<E> extends ArrayList<E> {
    int added = 0;
    @Override public boolean add(E e) { added++; return super.add(e); }
    @Override public boolean addAll(Collection<? extends E> c) { added += c.size(); return super.addAll(c); }
  }

  static class MinStack extends Stack<Integer> {
    private final Stack<Integer> mins = new Stack<>();
    @Override public Integer push(Integer x) {
      if (mins.isEmpty() || x <= mins.peek()) mins.push(x);
      return super.push(x);
    }
    @Override public Integer pop() {
      Integer x = super.pop();
      if (x.equals(mins.peek())) mins.pop();
      return x;
    }
    int min() { return mins.peek(); }
  }

  static class Roster extends ArrayList<String> {
    final String title;
    Roster(String title, String... names) {
      super(Arrays.asList(names));
      this.title = title;
    }
    @Override public String toString() { return title + super.toString(); }
    Roster sorted() {
      Roster copy = (Roster) clone();
      Collections.sort(copy);
      return copy;
    }
  }

  static class LoudDeque extends ArrayDeque<String> {
    @Override public void addFirst(String s) { System.out.println("addFirst " + s); super.addFirst(s); }
    @Override public void addLast(String s) { System.out.println("addLast " + s); super.addLast(s); }
    @Override public String pollFirst() { System.out.println("pollFirst"); return super.pollFirst(); }
  }

  static class Fraction extends Number implements Comparable<Fraction> {
    final int num, den;
    Fraction(int num, int den) { this.num = num; this.den = den; }
    @Override public int intValue() { return num / den; }
    @Override public long longValue() { return num / den; }
    @Override public float floatValue() { return (float) num / den; }
    @Override public double doubleValue() { return (double) num / den; }
    @Override public int compareTo(Fraction o) { return Integer.compare(num * o.den, o.num * den); }
    @Override public String toString() { return num + "/" + den; }
  }

  static double sum(List<? extends Number> values) {
    double total = 0;
    for (Number n : values) total += n.doubleValue();
    return total;
  }

  public static void main(String[] args) {
    LRUCache<String, Integer> cache = new LRUCache<>(3);
    for (String s : "a b c a d a e".split(" ")) {
      if (cache.get(s) == null) cache.put(s, s.charAt(0) - 'a');
    }
    System.out.println(cache + " " + cache.hits + " " + cache.keySet() + " " + (cache instanceof HashMap));

    CountingSet<String> set = new CountingSet<>();
    set.addAll(List.of("x", "y", "z"));
    System.out.println(set.added() + " for " + set.size());
    CountingList<String> list = new CountingList<>();
    list.addAll(List.of("x", "y", "z"));
    System.out.println(list.added + " for " + list.size());

    MinStack stack = new MinStack();
    for (int x : new int[]{5, 3, 8, 3, 1}) stack.push(x);
    while (!stack.isEmpty()) System.out.print(stack + " min " + stack.min() + (stack.pop() > 0 ? "; " : ""));
    System.out.println();

    Roster r = new Roster("Team", "Mia", "Al", "Zed");
    Roster s = r.sorted();
    s.add("New");
    System.out.println(r + " " + s + " " + r.getClass().getSimpleName() + " " + r.equals(List.of("Mia", "Al", "Zed")) + " " + (r.hashCode() == new ArrayList<>(r).hashCode()));
    for (String name : r) System.out.print(name.length() + " ");
    System.out.println(r.stream().filter(n -> n.length() > 2).count() + " " + String.join("+", r) + " " + r.subList(1, 3));

    LoudDeque d = new LoudDeque();
    d.add("one");
    d.push("two");
    d.offer("three");
    System.out.println(d + d.pop() + d.poll() + d.size());

    Map<String, List<Integer>> anonymous = new TreeMap<>() {{
      put("odd", List.of(1, 3));
      put("even", List.of(2));
    }};
    System.out.println(anonymous + " " + anonymous.getClass().getName());

    List<Fraction> fractions = new ArrayList<>(List.of(new Fraction(3, 4), new Fraction(1, 2)));
    Collections.sort(fractions);
    System.out.println(fractions + " " + sum(fractions) + " " + new Fraction(700, 2).byteValue());
    ArrayList<Integer> a = new ArrayList<>(List.of(1, 2));
    ArrayList<Integer> b = (ArrayList<Integer>) a.clone();
    b.add(3);
    System.out.println(a + "" + b + b.remove(0));
  }
}
