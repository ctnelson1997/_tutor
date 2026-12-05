// An argument of the wrong type: plain javac's simplified message, which the
// source launcher (-Xdiags:verbose) words otherwise (#61)
public class Main {
  static int twice(int x) {
    return 2 * x;
  }

  public static void main(String[] args) {
    System.out.println(twice("3"));
  }
}
