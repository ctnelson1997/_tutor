import java.util.*;
import java.util.concurrent.*;
import java.util.stream.*;

/** Null given to the library's methods (#118): what each refuses, and in the JVM's words. */
public class Main {
  interface Act { Object run() throws Exception; }
  static int n = 0;

  static void t(Act a) {
    n++;
    try {
      System.out.println(n + " " + a.run());
    } catch (Exception e) {
      System.out.println(n + " " + e);
    }
  }

  public static void main(String[] args) {
    noCollections();
    noArrays();
    askingAboutNull();
  }

  static void noCollections() {
    Collection<Integer> c = null;
    Map<Integer, Integer> m = null;
    t(() -> new ArrayList<>(c));
    t(() -> new LinkedList<>(c));
    t(() -> new Vector<>(c));
    t(() -> new ArrayDeque<>(c));
    t(() -> new PriorityQueue<>(c));
    t(() -> new HashSet<>(c));
    t(() -> new LinkedHashSet<>(c));
    t(() -> new TreeSet<>(c));
    t(() -> new HashMap<>(m));
    t(() -> new LinkedHashMap<>(m));
    t(() -> new TreeMap<>(m));
    t(() -> new Hashtable<>(m));
    t(() -> new CopyOnWriteArrayList<>(c));
    t(() -> new LinkedBlockingQueue<>(c));
    t(() -> new ConcurrentLinkedQueue<>(c));
    t(() -> new ArrayList<Integer>().addAll(null));
    t(() -> new ArrayList<Integer>().addAll(0, null));
    t(() -> new LinkedList<Integer>().addAll(null));
    t(() -> new Vector<Integer>().addAll(null));
    t(() -> new ArrayDeque<Integer>().addAll(null));
    t(() -> new PriorityQueue<Integer>().addAll(null));
    t(() -> new HashSet<Integer>().addAll(null));
    t(() -> new TreeSet<Integer>().addAll(null));
    t(() -> { new HashMap<Integer, Integer>().putAll(null); return 0; });
    t(() -> { new LinkedHashMap<Integer, Integer>().putAll(null); return 0; });
    t(() -> { new TreeMap<Integer, Integer>().putAll(null); return 0; });
    t(() -> { new Hashtable<Integer, Integer>().putAll(null); return 0; });
    t(() -> new CopyOnWriteArrayList<Integer>().addAll(null));
    t(() -> new ArrayBlockingQueue<Integer>(2).addAll(null));
    t(() -> new LinkedBlockingQueue<Integer>().addAll(null));
    t(() -> new ConcurrentLinkedQueue<Integer>().addAll(null));
    t(() -> new ArrayList<Integer>().removeAll(null));
    t(() -> new LinkedList<Integer>().removeAll(null));
    t(() -> new HashSet<Integer>().removeAll(null));
    t(() -> new TreeSet<Integer>().removeAll(null));
    t(() -> new ArrayDeque<Integer>().removeAll(null));
    t(() -> new PriorityQueue<Integer>().removeAll(null));
    t(() -> new ArrayList<Integer>().retainAll(null));
    t(() -> new HashSet<Integer>().retainAll(null));
    t(() -> new LinkedList<Integer>().retainAll(null));
    t(() -> new ArrayList<Integer>().containsAll(null));
    t(() -> new HashSet<Integer>().containsAll(null));
    t(() -> List.copyOf(null));
    t(() -> Set.copyOf(null));
    t(() -> Map.copyOf(null));
    t(() -> { Collections.sort((List<Integer>) null); return 0; });
    t(() -> { Collections.reverse(null); return 0; });
    t(() -> { Collections.shuffle(null); return 0; });
    t(() -> Collections.max((List<Integer>) null));
    t(() -> Collections.frequency(null, 1));
    t(() -> Collections.unmodifiableList(null));
    t(() -> Collections.addAll((List<Integer>) null, 1));
    t(() -> { new ArrayList<Integer>().forEach(null); return 0; });
    t(() -> new ArrayList<Integer>().removeIf(null));
    t(() -> { new HashMap<Integer, Integer>().forEach(null); return 0; });
    t(() -> new HashMap<Integer, Integer>().computeIfAbsent(1, null));
    t(() -> new HashMap<Integer, Integer>().merge(1, 1, null));
    t(() -> new HashMap<Integer, Integer>().merge(1, null, Integer::sum));
    t(() -> { new ArrayList<Integer>().replaceAll(null); return 0; });
    t(() -> new ArrayList<Integer>().toArray((Integer[]) null));
    t(() -> { Integer[] a = null; return Arrays.asList(a); });
    t(() -> { int[] a = null; Arrays.sort(a); return 0; });
    t(() -> { int[] a = null; Arrays.fill(a, 1); return 0; });
    t(() -> { int[] a = null; return Arrays.toString(a); });
    t(() -> { int[] a = null; return Arrays.stream(a).sum(); });
    t(() -> { int[] a = null; return Arrays.copyOf(a, 3); });
    t(() -> { int[] a = null; return Arrays.binarySearch(a, 3); });
  }

  static void noArrays() {
    Integer[] A = null;
    int[] I = null;
    double[] D = null;
    char[] C = null;
    String[] S = null;
    List<Integer> L = null;
    t(() -> { Arrays.sort(A); return 0; });
    t(() -> { Arrays.sort(A, Comparator.reverseOrder()); return 0; });
    t(() -> { Arrays.sort(I, 0, 1); return 0; });
    t(() -> { Arrays.sort(D); return 0; });
    t(() -> { Arrays.sort(C); return 0; });
    t(() -> { Arrays.sort(A, 0, 1); return 0; });
    t(() -> { Arrays.fill(A, 1); return 0; });
    t(() -> { Arrays.fill(I, 0, 1, 1); return 0; });
    t(() -> Arrays.binarySearch(A, 1));
    t(() -> Arrays.binarySearch(S, "a"));
    t(() -> Arrays.copyOfRange(I, 0, 2));
    t(() -> Arrays.copyOfRange(A, 0, 2));
    t(() -> { Arrays.setAll(I, i -> i); return 0; });
    t(() -> { Arrays.setAll(A, i -> i); return 0; });
    t(() -> Arrays.equals(I, I));
    t(() -> Arrays.equals(I, new int[0]));
    t(() -> Arrays.hashCode(I));
    t(() -> List.of(S));
    t(() -> { Collections.swap(null, 0, 1); return 0; });
    t(() -> Collections.min(L));
    t(() -> { Collections.sort(L, Comparator.reverseOrder()); return 0; });
    t(() -> { Collections.sort(L, null); return 0; });
    t(() -> Collections.max(L, Comparator.reverseOrder()));
    t(() -> Collections.disjoint(L, List.of(1)));
    t(() -> String.valueOf(C));
    t(() -> new StringBuilder().append(C));
    t(() -> Stream.of(1).map(null));
    t(() -> Stream.of(1).filter(null));
    t(() -> Optional.of(null));
  }

  static void askingAboutNull() {
    for (List<Integer> l : List.of(List.<Integer>of(), List.of(1), List.of(1, 2), List.of(1, 2, 3), List.copyOf(new ArrayList<>(List.of(1, 2))), Stream.of(1, 2).toList(), Stream.of(1).collect(Collectors.toUnmodifiableList()), Collections.unmodifiableList(new ArrayList<>(List.of(1))), Collections.<Integer>emptyList(), Collections.singletonList(1), Arrays.asList(1, 2))) {
      t(() -> l.contains(null));
      t(() -> l.indexOf(null));
      t(() -> l.lastIndexOf(null));
      t(() -> l.containsAll(Arrays.asList(1, null)));
      t(() -> l.equals(null));
    }
    for (Set<Integer> l : List.of(Set.<Integer>of(), Set.of(1), Set.of(1, 2), Set.of(1, 2, 3), Set.copyOf(List.of(1, 2, 3, 4)), Collections.<Integer>emptySet(), Collections.singleton(1))) {
      t(() -> l.contains(null));
      t(() -> l.containsAll(Arrays.asList(1, null)));
    }
    for (Map<Integer, Integer> m : List.of(Map.<Integer, Integer>of(), Map.of(1, 2), Map.of(1, 2, 3, 4), Map.copyOf(new HashMap<>(Map.of(1, 2))), Collections.<Integer, Integer>emptyMap(), Collections.singletonMap(1, 2), Map.ofEntries(Map.entry(1, 2)))) {
      t(() -> m.get(null));
      t(() -> m.containsKey(null));
      t(() -> m.containsValue(null));
      t(() -> m.getOrDefault(null, 3));
      t(() -> m.keySet().contains(null));
      t(() -> m.values().contains(null));
    }
    t(() -> Map.entry(null, 1));
    t(() -> Map.entry(1, null));
    t(() -> new ArrayDeque<>(List.of(1)).contains(null) + " " + new ArrayDeque<>(List.of(1)).remove(null));
    t(() -> new PriorityQueue<>(List.of(1)).contains(null) + " " + new PriorityQueue<>(List.of(1)).remove(null));
    t(() -> new TreeSet<>(List.of(1)).contains(null));
    t(() -> new TreeSet<Integer>().contains(null));
    t(() -> new TreeMap<>(Map.of(1, 2)).get(null));
    t(() -> new TreeMap<>(Map.of(1, 2)).containsKey(null));
    t(() -> new TreeMap<>(Map.of(1, 2)).containsValue(null));
    t(() -> new TreeMap<>(Map.of(1, 2)).remove(null));
    t(() -> new TreeMap<>(Map.of(1, 2)).getOrDefault(null, 3));
    t(() -> new Hashtable<>(Map.of(1, 2)).containsKey(null));
    t(() -> new Hashtable<>(Map.of(1, 2)).containsValue(null));
    t(() -> new Hashtable<>(Map.of(1, 2)).getOrDefault(null, 1));
    t(() -> new StringBuilder("ab").indexOf(null));
    t(() -> new StringBuilder("ab").lastIndexOf(null));
    t(() -> new StringBuilder("ab").replace(0, 1, null));
    t(() -> new StringBuilder((CharSequence) null));
    t(() -> new StringBuilder((String) null));
  }
}
