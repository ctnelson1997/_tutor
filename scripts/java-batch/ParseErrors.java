import com.sun.source.util.JavacTask;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.SimpleJavaFileObject;
import javax.tools.ToolProvider;

/**
 * javac's syntax errors for many programs, for java-syntax-fuzz.ts: each is
 * only parsed. Reads a program a line (base64), writes a line of errors for
 * each: `line|column|message`, the message in base64, tabs between them.
 */
public class ParseErrors {
    public static void main(String[] args) throws Exception {
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        List<String> out = new ArrayList<>();
        for (String line : Files.readAllLines(Path.of(args[0]))) {
            String source = new String(Base64.getDecoder().decode(line), StandardCharsets.UTF_8);
            var file = new SimpleJavaFileObject(URI.create("string:///Main.java"), JavaFileObject.Kind.SOURCE) {
                @Override
                public CharSequence getCharContent(boolean ignoreEncodingErrors) {
                    return source;
                }
            };
            var found = new DiagnosticCollector<JavaFileObject>();
            JavacTask task = (JavacTask) javac.getTask(null, null, found, List.of(), null, List.of(file));
            List<String> errors = new ArrayList<>();
            try {
                task.parse();
            } catch (RuntimeException | Error e) {
                errors.add("0|0|" + Base64.getEncoder().encodeToString(("crashed: " + e).getBytes(StandardCharsets.UTF_8)));
            }
            for (Diagnostic<?> d : found.getDiagnostics()) {
                if (d.getKind() != Diagnostic.Kind.ERROR) continue;
                String message = d.getMessage(Locale.ENGLISH);
                errors.add(d.getLineNumber() + "|" + d.getColumnNumber() + "|" + Base64.getEncoder().encodeToString(message.getBytes(StandardCharsets.UTF_8)));
            }
            out.add(String.join("\t", errors));
        }
        Files.write(Path.of(args[1]), out);
    }
}
