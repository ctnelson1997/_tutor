// #105: what a finally block and a resource's close() print on the way out of an uncaught exception.
public class Main {
    static class Resource implements AutoCloseable {
        public void close() {
            System.out.println("closed");
        }
    }

    static int divide(int a, int b) {
        try (Resource r = new Resource()) {
            return a / b;
        } finally {
            System.out.println("divide finished");
        }
    }

    public static void main(String[] args) {
        System.out.println(divide(6, 3));
        System.out.println(divide(1, 0));
    }
}
