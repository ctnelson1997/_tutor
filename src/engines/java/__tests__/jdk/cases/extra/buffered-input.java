import java.io.*;
import java.util.*;

// #118: BufferedReader over System.in, the way many courses read input: lines, numbers split from a line, and a loop to the end.
public class Main {
    static int[] numbers(String line) {
        StringTokenizer st = new StringTokenizer(line);
        int[] out = new int[st.countTokens()];
        for (int i = 0; i < out.length; i++) out[i] = Integer.parseInt(st.nextToken());
        return out;
    }

    public static void main(String[] args) throws IOException {
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
        System.out.print("Name? ");
        String name = in.readLine();
        System.out.print("How many? ");
        int n = 0;
        while (n == 0) {
            try {
                n = Integer.parseInt(in.readLine().trim());
            } catch (NumberFormatException e) {
                System.out.println(e.getMessage() + ", try again");
            }
        }
        System.out.println("Hello " + name + ", " + n + " rows");

        int[][] grid = new int[n][];
        for (int r = 0; r < n; r++) grid[r] = numbers(in.readLine());
        System.out.println(Arrays.deepToString(grid));

        char first = (char) in.read();
        System.out.println(first + "|" + in.readLine() + "|" + in.ready());

        Map<String, Integer> counts = new TreeMap<>();
        String line;
        while ((line = in.readLine()) != null && !line.isEmpty()) {
            for (String w : line.split("\\s+")) counts.merge(w.toLowerCase(), 1, Integer::sum);
        }
        System.out.println(counts);
        System.out.println(in.lines().map(String::length).toList());
        System.out.println(in.readLine() + " " + in.read() + " " + in.ready());
        in.close();
        try {
            in.readLine();
        } catch (IOException e) {
            System.out.println(e);
        }
    }
}
