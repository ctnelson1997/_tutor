// #105: output printed on the line that ends the program.
public class Main {
    static void quit(String message) {
        System.out.println(message); System.exit(0);
    }

    public static void main(String[] args) {
        System.out.println("start");
        quit("bye");
    }
}
