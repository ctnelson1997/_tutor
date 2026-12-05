// javac's "String is not a functional interface" isn't JavaScript's "is not a function" (#61)
public class Main {
  public static void main(String[] args) {
    String s = () -> "x";
    System.out.println(s);
  }
}
