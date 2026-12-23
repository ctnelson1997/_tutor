// #104: removeIf, removeAll and retainAll as each class does them: ArrayList, Vector, ArrayDeque and PriorityQueue
// test every element first; sets, LinkedList and map views remove as they go, so a predicate that throws leaves
// the earlier matches removed. A set larger than the other collection removes by its own lookup.
import java.util.*;

public class Main {
    static void failing(String name, Collection<Integer> c) {
        try {
            c.removeIf(x -> {
                if (x == 3) throw new IllegalStateException("at " + x + ", size " + c.size());
                return x % 2 == 0 || x == 1;
            });
        } catch (IllegalStateException e) {
            System.out.println(name + " " + e.getMessage() + " " + c);
        }
    }

    public static void main(String[] args) {
        List<Integer> data = List.of(1, 2, 3, 4, 5);
        failing("ArrayList", new ArrayList<>(data));
        failing("Vector", new Vector<>(data));
        failing("ArrayDeque", new ArrayDeque<>(data));
        failing("PriorityQueue", new PriorityQueue<>(data));
        failing("LinkedList", new LinkedList<>(data));
        failing("HashSet", new HashSet<>(data));
        failing("LinkedHashSet", new LinkedHashSet<>(data));
        failing("TreeSet", new TreeSet<>(data));
        Map<Integer, Integer> map = new TreeMap<>();
        for (int x : data) map.put(x, x);
        failing("values", map.values());

        Map<String, Integer> ages = new LinkedHashMap<>(Map.of("a", 1));
        ages.put("b", 2);
        ages.put("c", 3);
        System.out.println(ages.entrySet().removeIf(e -> e.getValue() == 2) + " " + ages);

        List<Integer> changing = new ArrayList<>(data);
        try {
            changing.removeIf(x -> changing.add(9));
        } catch (ConcurrentModificationException e) {
            System.out.println("ConcurrentModificationException");
        }

        PriorityQueue<Integer> queue = new PriorityQueue<>(List.of(7, 3, 9, 1, 8, 2, 6));
        System.out.println(queue.removeAll(List.of(1, 9)) + " " + queue);
        System.out.println(queue.retainAll(List.of(3, 8, 7)) + " " + queue);

        Set<String> names = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
        names.addAll(List.of("ann", "bob", "cat"));
        System.out.println(names.removeAll(List.of("ANN", "BOB")) + " " + names);
        System.out.println(names.removeAll(List.of("CAT", "dan", "eve")) + " " + names);
    }
}
