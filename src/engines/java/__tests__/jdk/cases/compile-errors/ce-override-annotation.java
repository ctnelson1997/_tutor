import java.util.*;

public class Main {
    static class Point {
        int x;

        @Override
        public boolean equals(Point other) { return x == other.x; }

        @Override
        public String tostring() { return "(" + x + ")"; }

        @Override
        public int hashCode() { return Objects.hash(x); }
    }

    public static void main(String[] args) {
        System.out.println(new Point());
    }
}
