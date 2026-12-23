import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.locks.Condition;
import java.util.concurrent.locks.Lock;
import java.util.concurrent.locks.ReentrantLock;

/** java.util.concurrent (#118): thread pools and futures, locks and conditions, a latch, a semaphore. */
public class Main {
    static class Account {
        private final Lock lock = new ReentrantLock();
        private final Condition funds = lock.newCondition();
        private int balance;

        void deposit(int amount) {
            lock.lock();
            try {
                balance += amount;
                funds.signalAll();
            } finally {
                lock.unlock();
            }
        }

        void withdraw(int amount) throws InterruptedException {
            lock.lock();
            try {
                while (balance < amount) funds.await();
                balance -= amount;
            } finally {
                lock.unlock();
            }
        }
    }

    static class Square implements Callable<Integer> {
        private final int n;

        Square(int n) {
            this.n = n;
        }

        @Override
        public Integer call() {
            return n * n;
        }
    }

    static int slow(int n) throws InterruptedException {
        Thread.sleep(10L * (5 - n));
        return n;
    }

    public static void main(String[] args) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(3);
        List<Future<Integer>> futures = new ArrayList<>();
        for (int i = 1; i <= 4; i++) futures.add(pool.submit(new Square(i)));
        int sum = 0;
        for (Future<Integer> f : futures) sum += f.get();
        System.out.println("sum of squares " + sum);

        // Each result in the order the tasks were given, whatever order they finish in.
        futures.clear();
        for (int i = 0; i < 5; i++) {
            int n = i;
            futures.add(pool.submit(() -> slow(n)));
        }
        StringBuilder order = new StringBuilder();
        for (Future<Integer> f : futures) order.append(f.get());
        System.out.println(order + " " + futures.get(0).isDone());

        for (Future<Integer> f : pool.invokeAll(List.of(new Square(7), new Square(8)))) System.out.print(f.get() + " ");
        System.out.println();

        AtomicInteger hits = new AtomicInteger();
        Future<?> nothing = pool.submit(() -> { hits.incrementAndGet(); });
        System.out.println(nothing.get() + " " + hits);

        Future<Integer> failing = pool.submit(() -> Integer.parseInt("x"));
        try {
            failing.get();
        } catch (ExecutionException e) {
            System.out.println(e.getMessage());
            System.out.println(e.getCause().getMessage());
        }
        Future<String> late = pool.submit(() -> {
            Thread.sleep(5000);
            return "late";
        });
        try {
            late.get(50, TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            System.out.println("timed out: " + e.getMessage() + ", " + late.cancel(true) + " " + late.isCancelled());
        }
        try {
            late.get();
        } catch (CancellationException e) {
            System.out.println("cancelled");
        }
        pool.shutdown();
        System.out.println(pool.awaitTermination(1, TimeUnit.SECONDS) + " " + pool.isShutdown() + " " + pool.isTerminated());
        try {
            pool.submit(() -> 1);
        } catch (RejectedExecutionException e) {
            System.out.println("no more tasks");
        }

        try (ExecutorService one = Executors.newSingleThreadExecutor()) {
            for (String s : List.of("first", "second", "third")) one.execute(() -> System.out.println(s));
        }
        System.out.println("closed");

        Account account = new Account();
        Thread buyer = new Thread(() -> {
            try {
                account.withdraw(50);
                System.out.println("withdrew 50");
            } catch (InterruptedException e) {
                System.out.println("interrupted");
            }
        });
        buyer.start();
        Thread.sleep(20);
        System.out.println(buyer.getState());
        account.deposit(30);
        account.deposit(30);
        buyer.join();
        System.out.println("balance " + account.balance);

        CountDownLatch done = new CountDownLatch(3);
        for (int i = 0; i < 3; i++) {
            new Thread(() -> {
                hits.addAndGet(10);
                done.countDown();
            }).start();
        }
        done.await();
        System.out.println(hits + " " + done.getCount());

        Semaphore permits = new Semaphore(2);
        permits.acquire(2);
        System.out.println(permits.tryAcquire() + " " + permits.availablePermits());
        Thread waiting = new Thread(() -> {
            permits.acquireUninterruptibly();
            System.out.println("got a permit");
        });
        waiting.start();
        Thread.sleep(10);
        permits.release();
        waiting.join();

        ReentrantLock lock = new ReentrantLock();
        lock.lock();
        lock.lock();
        Thread other = new Thread(() -> System.out.println("another thread: " + lock.tryLock()));
        other.start();
        other.join();
        System.out.println(lock.getHoldCount() + " " + lock.isHeldByCurrentThread());
        lock.unlock();
        lock.unlock();
        try {
            lock.unlock();
        } catch (IllegalMonitorStateException e) {
            System.out.println("not held: " + e.getMessage() + " " + lock.isLocked());
        }

        FutureTask<String> task = new FutureTask<>(() -> "a result");
        new Thread(task).start();
        System.out.println(task.get());
        System.out.println(TimeUnit.MINUTES.toSeconds(2) + " " + TimeUnit.MILLISECONDS.convert(3, TimeUnit.SECONDS));
    }
}
