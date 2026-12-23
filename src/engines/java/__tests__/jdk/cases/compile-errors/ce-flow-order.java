import java.io.*;

// #118: javac looks through the whole class for code that can't run, then for variables without a value, then for exceptions
// nobody handles; the static members first in each, then the others, then the methods.
public class Main {
    static void read() { int count; System.out.println(count); throw new IOException("a"); }
    static int size() { }
    int start = open();
    static int open() throws IOException { return 1; }
    class Inner { int b() { } void c() { int q; q++; throw new IOException(); } }
    static class Nested { int d() { } void e() { int r; r++; } }
    static int first = open();
    void after() { return; int u = 1; }
    static { int s; s++; }

    static class Source implements AutoCloseable {
        public void close() throws IOException { }
    }

    public static void main(String[] args) {
        try (Source s = new Source()) {
            System.out.println(s);
        }
        Source t = new Source();
        try (t) {
            System.out.println(t);
        }
    }
}
