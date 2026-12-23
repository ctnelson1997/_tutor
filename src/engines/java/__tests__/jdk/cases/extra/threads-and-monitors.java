import java.util.ArrayList;
import java.util.LinkedList;
import java.util.List;
import java.util.Queue;

/** Threads (#118): start, join, sleep, interrupt, synchronized, wait and notify. What it prints doesn't depend on how they take turns. */
public class Main {
    static class Worker extends Thread {
        private final int id;
        private int done;

        Worker(int id) {
            super("worker-" + id);
            this.id = id;
        }

        @Override
        public void run() {
            for (int i = 1; i <= 3; i++) {
                System.out.println(getName() + " step " + i);
                done += id * i;
            }
        }
    }

    static class Counter {
        private int count;

        synchronized void increment() {
            count++;
        }

        void add(int n) {
            synchronized (this) {
                count += n;
            }
        }

        synchronized int get() {
            return count;
        }
    }

    /** The bounded buffer: a producer waits while it is full, a consumer while it is empty. */
    static class Buffer {
        private final Queue<Integer> items = new LinkedList<>();
        private final int capacity;

        Buffer(int capacity) {
            this.capacity = capacity;
        }

        synchronized void put(int x) throws InterruptedException {
            while (items.size() == capacity) wait();
            items.add(x);
            notifyAll();
        }

        synchronized int take() throws InterruptedException {
            while (items.isEmpty()) wait();
            int x = items.remove();
            notifyAll();
            return x;
        }
    }

    static volatile boolean ready;

    static void pause(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    public static void main(String[] args) throws InterruptedException {
        System.out.println(Thread.currentThread().getName());
        Thread hello = new Thread(() -> System.out.println("hello from " + Thread.currentThread().getName()), "greeter");
        System.out.println(hello.getState() + " " + hello.isAlive());
        hello.start();
        hello.join();
        System.out.println(hello.getState() + " " + hello.isAlive());

        int total = 0;
        List<Worker> workers = new ArrayList<>();
        for (int i = 1; i <= 2; i++) {
            Worker w = new Worker(i);
            workers.add(w);
            w.start();
            w.join();
        }
        for (Worker w : workers) total += w.done;
        System.out.println("total " + total);

        Counter counter = new Counter();
        Runnable work = () -> {
            for (int i = 0; i < 20; i++) counter.increment();
            counter.add(5);
        };
        Thread[] threads = new Thread[4];
        for (int i = 0; i < threads.length; i++) {
            threads[i] = new Thread(work);
            threads[i].start();
        }
        for (Thread t : threads) t.join();
        System.out.println("counter " + counter.get());

        Buffer buffer = new Buffer(2);
        int[] sum = {0};
        Thread producer = new Thread(() -> {
            try {
                for (int i = 1; i <= 6; i++) buffer.put(i);
            } catch (InterruptedException e) {
                System.out.println("producer interrupted");
            }
        });
        Thread consumer = new Thread(() -> {
            try {
                for (int i = 1; i <= 6; i++) sum[0] = sum[0] * 10 + buffer.take();
            } catch (InterruptedException e) {
                System.out.println("consumer interrupted");
            }
        });
        consumer.start();
        producer.start();
        producer.join();
        consumer.join();
        System.out.println("consumed " + sum[0]);

        // Whoever sleeps least is first, whatever the order they start in.
        for (int n : new int[] {300, 100, 200}) {
            new Thread(() -> {
                pause(n);
                System.out.println("slept " + n);
            }).start();
        }
        pause(500);

        Thread sleeper = new Thread(() -> {
            try {
                Thread.sleep(60_000);
                System.out.println("never printed");
            } catch (InterruptedException e) {
                System.out.println("interrupted: " + e.getMessage() + ", " + Thread.currentThread().isInterrupted());
            }
        });
        sleeper.start();
        pause(50);
        System.out.println(sleeper.getState());
        sleeper.interrupt();
        sleeper.join();

        Thread spinner = new Thread(() -> {
            while (!ready) { }
            System.out.println("ready");
        });
        spinner.start();
        pause(20);
        ready = true;
        spinner.join();

        Object lock = new Object();
        try {
            lock.wait();
        } catch (IllegalMonitorStateException e) {
            System.out.println(e.getMessage());
        }
        synchronized (lock) {
            Thread blocked = new Thread(() -> {
                synchronized (lock) {
                    System.out.println("got the lock");
                }
            });
            blocked.start();
            pause(50);
            System.out.println(blocked.getState());
            lock.wait(100);
            System.out.println("waited");
        }

        try {
            hello.start();
        } catch (IllegalThreadStateException e) {
            System.out.println("a thread starts once: " + e.getMessage());
        }
        Thread failing = new Thread(() -> { throw new IllegalStateException("oops"); }, "failing");
        failing.setUncaughtExceptionHandler((t, e) -> System.out.println(t.getName() + " ended with " + e));
        failing.start();
        failing.join();

        // The program ends though this one never would.
        Thread background = new Thread(() -> {
            while (true) pause(1000);
        });
        background.setDaemon(true);
        background.start();
        background.join(20);
        System.out.println(background.isAlive() + " " + background.isDaemon());
    }
}
