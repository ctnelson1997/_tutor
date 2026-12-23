// #104: PriorityQueue.removeIf tests every element, compacts, then heapifies (bulkRemove); the collections
// that inherit Collection.removeIf remove each element as soon as it has been tested.
import java.util.*;

public class Main {
    public static void main(String[] args) {
        PriorityQueue<Integer> queue = new PriorityQueue<>(List.of(0, 4, 1, 8, 5, 3, 2, 9));
        queue.removeIf(x -> x % 4 == 0);
        System.out.println(queue);
        while (!queue.isEmpty()) System.out.print(queue.poll() + " ");
        System.out.println();

        Map<String, Integer> counts = new HashMap<>(); // (not from Map.of, whose order changes from run to run)
        for (String word : List.of("one", "two", "three", "four")) counts.put(word, counts.size() + 1);
        counts.keySet().removeIf(k -> {
            System.out.println("testing " + k + " of " + counts.size());
            return k.length() == 3;
        });
        System.out.println(counts);
        LinkedList<Integer> list = new LinkedList<>(List.of(1, 2, 3));
        list.removeIf(x -> {
            System.out.println("testing " + x + " of " + list.size());
            return x < 3;
        });
        ArrayList<Integer> array = new ArrayList<>(List.of(1, 2, 3));
        array.removeIf(x -> {
            System.out.println("testing " + x + " of " + array.size());
            return x < 3;
        });
        System.out.println(list + " " + array);
    }
}
