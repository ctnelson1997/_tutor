// #75: String and StringBuilder methods JavaTutor lacked, StringBuilder's capacity, and their messages.
import java.util.*;

public class Main {
  public static void main(String[] args) {
    String s = "Hello World";
    System.out.println(s.regionMatches(6, "World", 0, 5) + " " + s.regionMatches(true, 0, "HELLO", 0, 5) + " " + s.regionMatches(0, "HELLO", 0, 5) + " " + s.regionMatches(-1, "x", 0, 1));
    System.out.println("Hello".regionMatches(true, 1, "ELLx", 0, 3) + " " + "Hello".regionMatches(1, "ell", 0, 0) + " " + "Straße".regionMatches(true, 0, "STRASSE", 0, 4));
    System.out.print("a\nb".indent(2));
    System.out.print("  x\n    y\n".indent(-2));
    System.out.println("[" + "".indent(2) + "]" + "x".indent(0).length() + "  a\n b".indent(-1));
    System.out.println("   a\n     b\n   c".stripIndent());
    System.out.println("[" + "  x  \n  y".stripIndent() + "][" + "\n  a\n  b\n".stripIndent() + "][" + "   ".stripIndent() + "][" + "  x\n   ".stripIndent() + "]");
    String t = "a😀b";
    System.out.println(t.codePointCount(0, t.length()) + " " + t.length() + " " + t.offsetByCodePoints(0, 2) + " " + t.codePointBefore(3) + " " + t.offsetByCodePoints(3, -1));
    System.out.println("%d-%s".formatted(5, "x") + " " + "abc".transform(String::length) + " " + "ab".transform(x -> x + "!") + " " + "x".describeConstable().get());
    System.out.println("hello".getBytes().length + " " + "héllo".getBytes().length + " " + "hi".getBytes()[0] + " " + Arrays.toString("é".getBytes()) + " " + Arrays.toString("a\uD800b".getBytes()) + " " + "€".getBytes().length);

    StringBuilder sb = new StringBuilder();
    sb.appendCodePoint(0x1F600).appendCodePoint(65);
    System.out.println(sb.length() + " " + sb.codePointAt(0) + " " + sb.charAt(2));
    StringBuilder r = new StringBuilder("x");
    r.repeat("ab", 3).repeat('-', 2).repeat(0x41, 2);
    System.out.println(r);

    // Capacity: 16, the text's length + 16, or the capacity asked for; then twice + 2, or what is needed
    StringBuilder a = new StringBuilder(), b = new StringBuilder("abc"), c = new StringBuilder(5), ch = new StringBuilder('a');
    System.out.println(a.capacity() + " " + b.capacity() + " " + c.capacity() + " [" + ch + "] " + ch.capacity());
    a.append("0123456789abcdefg");
    System.out.println(a.capacity());
    a.append("x".repeat(30));
    System.out.println(a.capacity());
    a.ensureCapacity(200);
    System.out.println(a.capacity());
    a.trimToSize();
    System.out.println(a.capacity() + " " + a.length());
    StringBuilder g = new StringBuilder("hello");
    g.insert(0, "x".repeat(20));
    System.out.println(g.capacity());
    g.replace(0, 2, "y".repeat(30));
    System.out.println(g.capacity());
    g.setLength(200);
    System.out.println(g.capacity() + " " + g.length());
    StringBuilder n = new StringBuilder();
    for (int i = 0; i < 40; i++) n.append(i);
    System.out.println(n.capacity() + " " + n.length());
    StringBuilder m = new StringBuilder();
    m.append(3.14159).append(true).append('c').append(12345678901L);
    System.out.println(m.capacity() + " " + m);

    try { new StringBuilder("ab").setLength(-1); } catch (StringIndexOutOfBoundsException e) { System.out.println(e.getMessage()); }
    try { new StringBuilder(-1); } catch (NegativeArraySizeException e) { System.out.println("NegativeArraySizeException " + e.getMessage()); }
  }
}
