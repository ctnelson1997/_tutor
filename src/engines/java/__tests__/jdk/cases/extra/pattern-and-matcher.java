import java.util.*;
import java.util.function.Predicate;
import java.util.regex.MatchResult;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;
import java.util.stream.Collectors;
import java.util.stream.Stream;

// #118: java.util.regex as courses use it: a small tokenizer, a log reader,
// find() loops with groups, replacements built by hand, flags and regions.
public class Main {
    static final Pattern EMAIL = Pattern.compile("([\\w.]+)@([\\w.]+)\\.(com|edu)");

    record Token(String kind, String text) {}

    static List<Token> tokenize(String source) {
        Pattern tokens = Pattern.compile("(?<number>\\d+(?:\\.\\d+)?)|(?<name>[A-Za-z_]\\w*)|(?<op>[-+*/=()])|(?<space>\\s+)");
        Matcher m = tokens.matcher(source);
        List<Token> result = new ArrayList<>();
        int at = 0;
        while (at < source.length() && m.find(at) && m.start() == at) {
            for (String kind : List.of("number", "name", "op")) {
                if (m.group(kind) != null) result.add(new Token(kind, m.group(kind)));
            }
            at = m.end();
        }
        if (at < source.length()) System.out.println("bad character at " + at + ": " + source.charAt(at));
        return result;
    }

    static void attempt(String name, Runnable r) {
        try {
            r.run();
            System.out.println(name + ": fine");
        } catch (RuntimeException e) {
            System.out.println(name + ": " + e.getClass().getSimpleName() + ": " + e.getMessage());
        }
    }

    public static void main(String[] args) {
        Matcher m = EMAIL.matcher("Write to bob.s@cs.wisc.edu or amy@site.com, not to x@y.");
        while (m.find()) {
            System.out.println(m.group() + " user=" + m.group(1) + " host=" + m.group(2) + " " + m.start() + ".." + m.end() + " tld at " + m.start(3));
        }
        System.out.println(m.groupCount() + " " + EMAIL.matcher("bob@site.com").matches() + " " + m);

        for (Token t : tokenize("area = 3.14 * r * (r + 1)")) System.out.print(t.kind() + ":" + t.text() + " ");
        System.out.println();
        System.out.println(tokenize("a + $b"));

        String log = "2024-01-02 ERROR disk full\n2024-01-03 INFO all well\n2024-02-11 ERROR no paper";
        Matcher line = Pattern.compile("^(\\d{4})-(\\d\\d)-(\\d\\d) (ERROR|INFO) (.*)$", Pattern.MULTILINE).matcher(log);
        Map<String, List<String>> byLevel = new TreeMap<>();
        while (line.find()) byLevel.computeIfAbsent(line.group(4), k -> new ArrayList<>()).add(line.group(5) + " (" + Integer.parseInt(line.group(2)) + "/" + Integer.parseInt(line.group(3)) + ")");
        System.out.println(byLevel);

        Matcher word = Pattern.compile("\\b(\\w)(\\w*)\\b").matcher("the quick brown fox");
        StringBuilder title = new StringBuilder();
        while (word.find()) word.appendReplacement(title, word.group(1).toUpperCase() + "$2");
        word.appendTail(title);
        System.out.println(title + "|" + word.replaceAll(r -> r.group(2) + r.group(1) + "ay") + "|" + word.replaceFirst("[$0]"));

        Matcher either = Pattern.compile("(cat)|(dog)").matcher("a dog");
        System.out.println(either.lookingAt() + " " + either.matches() + " " + either.find() + " " + either.group(1) + " " + either.group(2) + " " + either.start(1) + " " + either.end(2));
        either.reset("cat dog cat");
        System.out.println(either.results().map(MatchResult::group).collect(Collectors.joining("+")) + " " + either.reset().results().count());
        either.region(3, 8);
        System.out.println(either + " " + either.find() + " " + either.group() + " " + either.find());
        MatchResult first = Pattern.compile("(o)(\\w)").matcher("fox dog").results().findFirst().get();
        System.out.println(first.group(2) + first.start(2) + first.groupCount());

        System.out.println(Pattern.compile("hello", Pattern.CASE_INSENSITIVE).matcher("Say HELLO").find() + " " + Pattern.compile("a.c", Pattern.DOTALL).matcher("a\nc").matches() + " " + Pattern.compile("a.c", Pattern.LITERAL).matcher("abc").find()
            + " " + Pattern.compile("(?i)x", Pattern.MULTILINE).flags() + " " + Pattern.matches("[a-f0-9]+", "c0ffee"));
        System.out.println(Pattern.quote("1.5*2") + " " + "1.5*2=3".split(Pattern.quote("*")).length + " " + "price".replaceAll("price", Matcher.quoteReplacement("$5")));
        System.out.println(Arrays.toString(Pattern.compile("\\s*,\\s*").split("a , b,c ,,")) + " " + Pattern.compile("-").splitAsStream("x-y-z").toList());
        Predicate<String> digits = Pattern.compile("\\d").asPredicate();
        System.out.println(Stream.of("a1", "b", "22").filter(digits).toList() + " " + Stream.of("a1", "b", "22").filter(Pattern.compile("\\d+").asMatchPredicate()).toList() + " " + digits.negate().test("b"));

        attempt("no match yet", () -> EMAIL.matcher("x").group());
        attempt("no match for start", () -> EMAIL.matcher("x").start());
        attempt("no such group", () -> { Matcher e = EMAIL.matcher("a@b.com"); e.find(); e.group(4); });
        attempt("no such name", () -> { Matcher e = EMAIL.matcher("a@b.com"); e.find(); e.group("user"); });
        attempt("bad replacement", () -> EMAIL.matcher("a@b.com").replaceAll("$7"));
        attempt("bad region", () -> EMAIL.matcher("a").region(1, 5));
        try {
            Pattern.compile("[a-z");
        } catch (PatternSyntaxException e) {
            System.out.println(e.getDescription() + " " + e.getIndex() + "\n" + e.getMessage());
        }

        Scanner in = new Scanner("12\nhello world 7up\nx");
        int n = in.nextInt();
        in.skip("(\r\n|[\n\r\u2028\u2029\u0085])?");
        System.out.println(n + in.findInLine("\\w+") + in.findInLine(Pattern.compile("\\d")) + in.findInLine("\\d") + in.nextLine() + in.next(Pattern.compile("[xyz]")));
    }
}
