import java.util.*;
import java.util.function.*;

// Every way a step can change the heap (#98): fields and elements written with numbers and references, a list backed by an array, library calls, callbacks, records, exceptions. Each step draws what a full walk of the heap draws.
public class Main {
  static class Box { int n; String s; Box next; }
  record Pair(int a, int b) {
    Pair {
      if (a > b) { int t = a; a = b; b = t; }
    }
  }
  static class MyEx extends RuntimeException {
    int code;
    MyEx(String m) { super(m); }
  }
  class Inner { int k; void bump() { k++; total++; } }
  int total;
  static Box shared = new Box();
  int[] counts = new int[3];
  { counts[1] = 5; }

  public static void main(String[] args) {
    Integer[] a = {1, 2, 3};
    List<Integer> l = Arrays.asList(a);
    a[0] = 9;
    int x = l.get(0);
    a[2] = 7;
    x++;
    Map<String, List<Integer>> m = new HashMap<>();
    m.computeIfAbsent("k", k -> { int t = 1; t++; return new ArrayList<>(); }).add(4);
    x++;
    Iterator<Integer> it = l.iterator();
    it.next();
    x++;
    it.next();
    x++;
    MyEx e = new MyEx("boom");
    e.code = 3;
    x++;
    e.initCause(new IllegalStateException("why"));
    x++;
    Pair p = new Pair(5, 2);
    x++;
    Main outer = new Main();
    Inner in = outer.new Inner();
    in.bump();
    x++;
    in.bump();
    x++;
    Box b = new Box();
    Supplier<Integer> sup = () -> b.n;
    b.n = 4;
    x++;
    b.s = "hi";
    x++;
    shared.n = 8;
    x++;
    shared.next = b;
    x++;
    b.n = 5;
    x++;
    int[][] grid = new int[2][2];
    grid[1][0] = 3;
    x++;
    int[] row = grid[0];
    row[1] = 6;
    x++;
    grid[0] = new int[] {1};
    x++;
    char[] cs = {'a', 'b'};
    cs[0] = 'z';
    x++;
    String[] names = new String[2];
    names[1] = "bo";
    x++;
    Scanner sc = new Scanner("1 2 3");
    sc.nextInt();
    x++;
    sc.nextInt();
    x++;
    StringBuilder sb = new StringBuilder("a");
    sb.append("b");
    x++;
    List<Box> boxes = new ArrayList<>();
    boxes.add(b);
    b.n = 99;
    x++;
    boxes.get(0).s = "set";
    x++;
    Map<Box, Integer> byBox = new HashMap<>();
    byBox.put(b, 1);
    b.n = 100;
    x++;
    outer.counts[2] = 4;
    x++;
    Object[] objs = {b, "s"};
    ((Box) objs[0]).n = 1;
    x++;
    objs[1] = 5;
    x++;
    System.out.println(x + " " + l + " " + m + " " + e.getCause().getMessage() + " " + p + " " + outer.total + " " + sup.get() + " " + Arrays.deepToString(grid) + " " + sb + " " + Arrays.toString(outer.counts));
  }
}
