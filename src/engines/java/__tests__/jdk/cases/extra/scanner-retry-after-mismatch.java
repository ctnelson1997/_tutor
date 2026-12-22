// #107: a nextInt() that finds no number has already skipped the whitespace before the token.
import java.util.*;

public class Main {
    static int readInt(Scanner in, String prompt) {
        while (true) {
            System.out.print(prompt);
            try {
                return in.nextInt();
            } catch (InputMismatchException e) {
                System.out.println("Not a number: " + in.nextLine());
            }
        }
    }

    public static void main(String[] args) {
        Scanner in = new Scanner(System.in);
        int a = readInt(in, "a? ");
        int b = readInt(in, "b? ");
        System.out.println(a + b);
        try {
            in.next();
        } catch (NoSuchElementException e) {
            System.out.println("no more: " + in.hasNextLine());
        }
    }
}
