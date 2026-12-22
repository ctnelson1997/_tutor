import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.PrintStream;
import java.io.UncheckedIOException;
import java.lang.reflect.InvocationTargetException;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import javax.tools.JavaCompiler;
import javax.tools.ToolProvider;

/**
 * Compiles and runs many small programs in one JVM (scripts/java-batch.ts): starting a JVM for each takes
 * half a second, so a few hundred programs take minutes the ordinary way and seconds this way.
 *
 * For each directory n of the one given, n/Main.java is compiled as `javac Main.java` compiles it, its
 * listing written to n/javac.txt; if it compiles, Main.main runs with n/stdin.txt as its input, and what it
 * printed goes to n/stdout.txt and the class of an exception that escaped to n/exception.txt. A program still
 * running after five seconds is left behind, with n/timeout.txt. A program must not call System.exit.
 */
public class Batch {
    private static final long TIMEOUT_MS = 5_000;

    public static void main(String[] args) throws Exception {
        List<Path> programs;
        try (Stream<Path> dirs = Files.list(Path.of(args[0]))) {
            programs = dirs.filter(Files::isDirectory).collect(Collectors.toList());
        }
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        List<Path> compiled = programs.parallelStream().filter(dir -> compile(javac, dir)).collect(Collectors.toList());
        for (Path dir : compiled) run(dir);
        System.exit(0); // programs that timed out are still running
    }

    private static boolean compile(JavaCompiler javac, Path dir) {
        ByteArrayOutputStream listing = new ByteArrayOutputStream();
        String file = dir.resolve("Main.java").toString();
        // -g: a NullPointerException names the program's variables, as under `java Main.java`
        int code = javac.run(null, listing, listing, "-g", "-encoding", "UTF-8", "-d", dir.toString(), file);
        // javac names a file as it was given: `javac Main.java` calls it Main.java
        String text = listing.toString(StandardCharsets.UTF_8).replace(dir + File.separator, "");
        write(dir.resolve("javac.txt"), text);
        return code == 0;
    }

    private static void run(Path dir) throws Exception {
        PrintStream stdout = System.out;
        PrintStream stderr = System.err;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        Path stdin = dir.resolve("stdin.txt");
        System.setIn(new ByteArrayInputStream(Files.exists(stdin) ? Files.readAllBytes(stdin) : new byte[0]));
        System.setOut(new PrintStream(out, true, StandardCharsets.UTF_8));
        System.setErr(new PrintStream(new ByteArrayOutputStream(), true, StandardCharsets.UTF_8));
        Thread program = new Thread(null, () -> {
            try (URLClassLoader loader = new URLClassLoader(new URL[]{dir.toUri().toURL()}, ClassLoader.getPlatformClassLoader())) {
                var main = loader.loadClass("Main").getDeclaredMethod("main", String[].class);
                main.setAccessible(true);
                main.invoke(null, (Object) new String[0]);
            } catch (InvocationTargetException e) {
                write(dir.resolve("exception.txt"), e.getCause().getClass().getName());
            } catch (ReflectiveOperationException | IOException e) {
                throw new IllegalStateException(dir.toString(), e);
            }
        }, "main", 4L << 20);
        program.setDaemon(true);
        program.start();
        program.join(TIMEOUT_MS);
        if (program.isAlive()) write(dir.resolve("timeout.txt"), "");
        System.setOut(stdout);
        System.setErr(stderr);
        write(dir.resolve("stdout.txt"), out.toString(StandardCharsets.UTF_8));
    }

    private static void write(Path file, String text) {
        try {
            Files.writeString(file, text.replace("\r\n", "\n"));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
