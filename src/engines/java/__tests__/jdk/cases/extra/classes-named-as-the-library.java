import java.util.*;

// The program's own classes named as the library's (Stack, Map.Entry, EmptyStackException), beside those (#140).
public class Main {
  static class EmptyStackException extends RuntimeException { }
  static class MyMap<K, V> {
    static class Entry<K, V> { K key; V value; Entry(K k, V v) { key = k; value = v; } public String toString() { return key + "->" + value; } }
    Entry<K, V>[] table;
    @SuppressWarnings("unchecked") MyMap() { table = (Entry<K, V>[]) new Entry[4]; }
    void put(K k, V v) { table[0] = new Entry<>(k, v); }
  }
  static class Stack { int size = 3; void push(int x) { size++; } }
  static class Iterator { int n; }
  public static void main(String[] args) {
    try { new java.util.Stack<Integer>().pop(); } catch (EmptyStackException e) { System.out.println("mine"); } catch (RuntimeException e) { System.out.println("theirs " + e + " " + e.getClass().getName() + " " + e.getClass().getSimpleName()); }
    try { throw new EmptyStackException(); } catch (java.util.EmptyStackException e) { System.out.println("theirs"); } catch (EmptyStackException e) { System.out.println("mine " + e); }
    Map<String, Integer> m = new TreeMap<>(); m.put("a", 1);
    for (Map.Entry<String, Integer> e : m.entrySet()) { Object o = e; System.out.println(e + " " + (o instanceof MyMap.Entry) + (o instanceof Map.Entry)); }
    MyMap<String, Integer> mine = new MyMap<>(); mine.put("b", 2);
    Object me = mine.table[0]; System.out.println(me + " " + (me instanceof MyMap.Entry) + (me instanceof Map.Entry) + " " + me.getClass().getName() + mine.table.getClass().getName());
    Object s1 = new Stack(), s2 = new java.util.Stack<Integer>();
    System.out.println((s1 instanceof Stack) + " " + (s1 instanceof java.util.Stack) + " " + (s2 instanceof Stack) + " " + (s2 instanceof java.util.Stack) + s1.getClass().getName() + s2.getClass().getName());
    try { Stack q = (Stack) s2; } catch (ClassCastException e) { System.out.println(e.getMessage().replaceAll(" \\(.*", "")); }
    try { Object q = (java.util.Stack<?>) s1; } catch (ClassCastException e) { System.out.println(e.getMessage().replaceAll(" \\(.*", "")); }
    java.util.Iterator<String> it = m.keySet().iterator(); System.out.println(it.next()); Object io = it; System.out.println(io instanceof Iterator);
    new java.util.Stack<String>().peek();
  }
}
