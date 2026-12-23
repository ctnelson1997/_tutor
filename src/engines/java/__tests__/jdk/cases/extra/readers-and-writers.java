import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

// #118: readers of strings, StringWriter and PrintWriter, and writers on System.out, whose text waits until it is flushed.
public class Main {
    static String capture(Throwable t) {
        StringWriter sw = new StringWriter();
        try (PrintWriter pw = new PrintWriter(sw)) {
            t.printStackTrace(pw);
        }
        return sw.toString();
    }

    static class Log implements Closeable {
        private final Writer to;
        Log(Writer to) { this.to = to; }
        void add(String s) throws IOException { to.write(s + "\n"); }
        @Override public void close() throws IOException { to.append("(end)\n"); to.flush(); }
    }

    public static void main(String[] args) throws IOException {
        try (BufferedReader br = new BufferedReader(new StringReader("one\ntwo\r\n\nlast"))) {
            String s;
            while ((s = br.readLine()) != null) System.out.print("[" + s + "]");
            System.out.println();
        }
        Reader r = new StringReader("Hello, World");
        StringBuilder letters = new StringBuilder();
        int c;
        while ((c = r.read()) != -1) if (Character.isUpperCase(c)) letters.append((char) c);
        System.out.println(letters);
        char[] buf = new char[5];
        r = new StringReader("abcdefgh");
        System.out.println(r.read(buf) + new String(buf) + " " + r.read(buf, 1, 4) + new String(buf) + " " + r.read(buf));

        StringWriter sw = new StringWriter();
        PrintWriter pw = new PrintWriter(sw);
        pw.printf("%5.1f|%s", 2.25, List.of(1, 2));
        pw.print('c');
        pw.append("d").append("xyz", 1, 2).write(65);
        System.out.println(sw + " " + sw.toString().length());
        sw.getBuffer().setLength(3);
        sw.write("...");
        System.out.println(sw);
        System.out.println(capture(new IllegalStateException("bad", new IOException("why"))).lines().filter(l -> !l.startsWith("\t")).toList());

        try (Log log = new Log(sw)) {
            log.add("first");
            throw new IOException("stopped");
        } catch (IOException e) {
            System.out.println(e.getMessage() + " " + sw.toString().endsWith("(end)\n"));
        }

        // A PrintWriter's text reaches System.out when it is flushed.
        PrintWriter out = new PrintWriter(System.out);
        out.println("written first");
        System.out.println("printed second");
        out.flush();
        BufferedWriter bw = new BufferedWriter(new OutputStreamWriter(System.out));
        bw.write("row");
        bw.newLine();
        System.out.println("before the row");
        bw.flush();
        PrintWriter auto = new PrintWriter(System.out, true);
        auto.print("a");
        System.out.print("b");
        auto.println("c");

        PrintStream old = System.out;
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        System.setOut(new PrintStream(bytes));
        System.out.print("captured");
        System.setOut(old);
        System.out.println(bytes.size() + " " + bytes);
        System.out.println(Arrays.toString("hé".getBytes(StandardCharsets.UTF_8)) + " " + new String(new byte[] {104, -23}, StandardCharsets.ISO_8859_1).equals("hé"));
        System.out.append("x").append('y').append("\n");
        System.out.write(66);
        System.out.write('\n');

        BufferedWriter small = new BufferedWriter(sw = new StringWriter(), 4);
        small.write("abcdef");
        System.out.println(sw + "|");
        small.close();
        System.out.println(sw + "|");
        try {
            small.write("more");
        } catch (IOException e) {
            System.out.println(e.getMessage());
        }
        out.print("never seen: nothing flushes this");
    }
}
