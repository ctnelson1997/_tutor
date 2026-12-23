import java.util.*;
import java.util.concurrent.*;

/** The collections several threads may share (#118): their order, what they refuse, and iterating over them while they change. */
public class Main {
    interface Action {
        Object run() throws Exception;
    }

    static void show(String what, Action action) {
        try {
            System.out.println(what + ": " + action.run());
        } catch (Exception e) {
            System.out.println(what + ": " + e);
        }
    }

    static final Map<Integer, Long> memo = new ConcurrentHashMap<>();

    static long fib(int n) {
        return n < 2 ? n : memo.computeIfAbsent(n, k -> fib(k - 1) + fib(k - 2));
    }

    public static void main(String[] args) throws InterruptedException {
        ConcurrentHashMap<String, Integer> counts = new ConcurrentHashMap<>();
        for (String word : "the cat and the dog and the bird saw a cow by the red barn near old hay under tall green trees".split(" ")) {
            counts.merge(word, 1, Integer::sum);
        }
        System.out.println(counts);
        System.out.println(counts.mappingCount() + " " + counts.getOrDefault("the", 0) + " " + counts.reduceValues(1, Integer::sum));
        for (String word : counts.keySet()) if (word.length() == 3) counts.remove(word);
        System.out.println(counts);

        Map<Integer, String> grown = new ConcurrentHashMap<>(4);
        for (int i = 0; i < 14; i++) grown.put(i * 37 % 101, "v" + i);
        System.out.println(grown);
        StringBuilder seen = new StringBuilder();
        for (Integer key : grown.keySet()) {
            seen.append(key).append(' ');
            if (grown.size() < 40) for (int i = 0; i < 9; i++) grown.put(200 + key * 10 + i, "new");
        }
        System.out.println(seen.toString().trim());
        show("null key", () -> grown.put(null, "x"));
        show("null value", () -> grown.put(1, null));
        show("get null", () -> grown.get(null));
        show("fib 12", () -> fib(12));
        memo.clear();
        show("fib 30", () -> fib(30));
        Set<String> names = ConcurrentHashMap.newKeySet();
        show("key set", () -> names.add("ann") + " " + names.add("bob") + " " + names.add("ann") + " " + names);

        List<Integer> copied = new CopyOnWriteArrayList<>(List.of(1, 2, 3));
        for (int x : copied) {
            copied.add(x * 10);
            copied.remove(Integer.valueOf(x));
        }
        System.out.println(copied);
        show("remove", () -> {
            Iterator<Integer> it = copied.iterator();
            it.next();
            it.remove();
            return copied;
        });
        show("index", () -> copied.get(9));

        Queue<String> line = new ConcurrentLinkedQueue<>(List.of("a", "b", "c", "d"));
        for (String s : line) {
            if (s.equals("a")) line.remove("c");
            if (s.equals("b")) line.add("e");
            System.out.print(s + " ");
        }
        System.out.println(line);

        BlockingQueue<Integer> small = new ArrayBlockingQueue<>(2);
        show("offer", () -> small.offer(1) + " " + small.offer(2) + " " + small.offer(3) + " " + small.remainingCapacity());
        show("add", () -> small.add(3));
        show("timed", () -> small.offer(3, 20, TimeUnit.MILLISECONDS) + " " + small.poll(20, TimeUnit.MILLISECONDS) + " " + small.take() + " " + small.poll(20, TimeUnit.MILLISECONDS));

        // A producer that waits for room, a consumer that waits for elements, and an element that says it is the last.
        BlockingQueue<Integer> queue = new LinkedBlockingQueue<>(3);
        int[] sum = {0};
        Thread consumer = new Thread(() -> {
            try {
                for (int x = queue.take(); x >= 0; x = queue.take()) sum[0] += x;
            } catch (InterruptedException e) {
                System.out.println("interrupted");
            }
        });
        consumer.start();
        for (int i = 1; i <= 8; i++) queue.put(i);
        queue.put(-1);
        consumer.join();
        System.out.println(sum[0] + " " + queue.isEmpty());

        ConcurrentMap<Integer, Integer> squares = new ConcurrentHashMap<>();
        Thread[] threads = new Thread[3];
        for (int t = 0; t < threads.length; t++) {
            int from = t;
            threads[t] = new Thread(() -> {
                for (int i = from; i < 12; i += 3) squares.put(i, i * i);
            });
            threads[t].start();
        }
        for (Thread t : threads) t.join();
        System.out.println(squares);
    }
}
