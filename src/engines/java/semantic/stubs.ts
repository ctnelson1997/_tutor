/**
 * The library's signatures (#13), written as Java declarations without
 * bodies: what javac would know about java.lang, java.util and java.io, for
 * the part of them JavaTutor emulates (stdlib/). The binder reads these to
 * type library calls and choose among their overloads; the stdlib runs them.
 *
 * `$any` is a parameter type that accepts anything as it is (no boxing): it
 * stands for a family of overloads that behave alike, such as
 * `Arrays.toString(int[])`, `Arrays.toString(Object[])`, ….
 *
 * A method missing here can still be called: the binder gives it a dynamic
 * type and the stdlib decides when the program runs.
 */

import { EXCEPTION_SUPER, exceptionPackage } from '../stdlib/exceptions';
import { JDK_OVERLOADS } from './jdkMembers';

const PRIMS = ['int', 'long', 'double', 'float', 'boolean', 'char', 'short', 'byte'];

/** Map.of with 0 to 10 key/value pairs. */
const mapOf = Array.from({ length: 11 }, (_, n) =>
  `  static <K, V> Map<K, V> of(${Array.from({ length: n }, (__, i) => `K k${i}, V v${i}`).join(', ')});`).join('\n');

/** List.of and Set.of with 0 to 10 elements, as the JDK declares them beside the variable arity. */
const elementsOf = (cls: string) => Array.from({ length: 11 }, (_, n) =>
  `  static <E> ${cls}<E> of(${Array.from({ length: n }, (__, i) => `E e${i}`).join(', ')});`).join('\n');

const arrayCopies = [...PRIMS, 'T'].map(t => {
  const g = t === 'T' ? '<T> ' : '';
  return `  public static ${g}${t}[] copyOf(${t}[] original, int newLength);\n  public static ${g}${t}[] copyOfRange(${t}[] original, int from, int to);`;
}).join('\n');

const printOverloads = (name: string) => ['boolean', 'char', 'int', 'long', 'float', 'double', 'char[]', 'String', 'Object']
  .map(t => `  public void ${name}(${t} x);`).join('\n');

const appendOverloads = (cls: string) => [
  ...['Object', 'String', 'CharSequence', 'char[]', 'boolean', 'char', 'int', 'long', 'float', 'double'].map(t => `  public ${cls} append(${t} x);`),
  ...['Object', 'String', 'char[]', 'CharSequence', 'boolean', 'char', 'int', 'long', 'float', 'double'].map(t => `  public ${cls} insert(int offset, ${t} x);`),
].join('\n');

const stringBuilder = (cls: string) => `public final class ${cls} implements CharSequence, Comparable<${cls}>, Appendable {
  public ${cls}() {}
  public ${cls}(int capacity) {}
  public ${cls}(String s) {}
  public ${cls}(CharSequence s) {}
${appendOverloads(cls)}
  public ${cls} append(CharSequence s, int start, int end);
  public ${cls} append(char[] s, int offset, int len);
  public String toString();
  public int length();
  public boolean isEmpty();
  public int capacity();
  public char charAt(int index);
  public void setCharAt(int index, char c);
  public ${cls} deleteCharAt(int index);
  public ${cls} delete(int start, int end);
  public ${cls} replace(int start, int end, String s);
  public int indexOf(String s);
  public int indexOf(String s, int from);
  public int lastIndexOf(String s);
  public int lastIndexOf(String s, int from);
  public ${cls} reverse();
  public void setLength(int length);
  public String substring(int start);
  public String substring(int start, int end);
  public CharSequence subSequence(int start, int end);
  public int compareTo(${cls} other);
  public ${cls} appendCodePoint(int codePoint);
  public ${cls} repeat(int codePoint, int count);
  public ${cls} repeat(CharSequence s, int count);
  public void ensureCapacity(int minimumCapacity);
  public void trimToSize();
  public int codePointAt(int index);
}`;

/** An integral wrapper: Integer, Long, Short, Byte. */
const integralWrapper = (cls: string, p: string, parse: string) => `public final class ${cls} extends Number implements Comparable<${cls}> {
  public ${cls}(${p} x) {}
  public ${cls}(String s) throws NumberFormatException {}
  public static final ${p} MAX_VALUE;
  public static final ${p} MIN_VALUE;
  public static ${p} ${parse}(String s);
  public static ${p} ${parse}(String s, int radix);
  public static ${cls} valueOf(${p} x);
  public static ${cls} valueOf(String s);
  public static ${cls} valueOf(String s, int radix);
  public static String toString(${p} x);
  public static String toString(${p} x, int radix);
  public static int compare(${p} a, ${p} b);
  public static int hashCode(${p} x);
${p === 'int' || p === 'long' ? `  public static String toBinaryString(${p} x);
  public static String toHexString(${p} x);
  public static String toOctalString(${p} x);
  public static ${p} max(${p} a, ${p} b);
  public static ${p} min(${p} a, ${p} b);
  public static ${p} sum(${p} a, ${p} b);
  public static int signum(${p} x);
  public static int bitCount(${p} x);
  public static final int SIZE;
  public static final int BYTES;
  public static ${p} reverse(${p} x);
  public static ${p} reverseBytes(${p} x);
  public static ${p} highestOneBit(${p} x);
  public static ${p} lowestOneBit(${p} x);
  public static int numberOfLeadingZeros(${p} x);
  public static int numberOfTrailingZeros(${p} x);
  public static ${p} rotateLeft(${p} x, int distance);
  public static ${p} rotateRight(${p} x, int distance);
  public static ${cls} decode(String s);
  public static String toUnsignedString(${p} x);
  public static String toUnsignedString(${p} x, int radix);
  public static ${p} ${p === 'int' ? 'parseUnsignedInt' : 'parseUnsignedLong'}(String s);
  public static ${p} ${p === 'int' ? 'parseUnsignedInt' : 'parseUnsignedLong'}(String s, int radix);
  public static int compareUnsigned(${p} a, ${p} b);
  public static ${p} divideUnsigned(${p} a, ${p} b);
  public static ${p} remainderUnsigned(${p} a, ${p} b);${p === 'int' ? `
  public static long toUnsignedLong(int x);` : ''}` : `
  public static int toUnsignedInt(${p} x);
  public static long toUnsignedLong(${p} x);
  public static int compareUnsigned(${p} a, ${p} b);`}
  public int compareTo(${cls} other);
  public String toString();
}`;

const floatingWrapper = (cls: string, p: string, parse: string) => `public final class ${cls} extends Number implements Comparable<${cls}> {
  public ${cls}(${p} x) {}
  public ${cls}(String s) throws NumberFormatException {}${p === 'float' ? `
  public Float(double x) {}` : ''}
  public static final ${p} MAX_VALUE;
  public static final ${p} MIN_VALUE;
  public static final ${p} POSITIVE_INFINITY;
  public static final ${p} NEGATIVE_INFINITY;
  public static final ${p} NaN;
  public static ${p} ${parse}(String s);
  public static ${cls} valueOf(${p} x);
  public static ${cls} valueOf(String s);
  public static String toString(${p} x);
  public static boolean isNaN(${p} x);
  public static boolean isInfinite(${p} x);
  public static boolean isFinite(${p} x);
  public static int hashCode(${p} x);
  public static int compare(${p} a, ${p} b);
  public static ${p} max(${p} a, ${p} b);
  public static ${p} min(${p} a, ${p} b);
  public static ${p} sum(${p} a, ${p} b);
  public static String toHexString(${p} x);
  public static final ${p} MIN_NORMAL;
  public static final int MAX_EXPONENT;
  public static final int MIN_EXPONENT;
${p === 'double' ? `  public static long doubleToLongBits(double x);
  public static long doubleToRawLongBits(double x);
  public static double longBitsToDouble(long bits);` : `  public static int floatToIntBits(float x);
  public static int floatToRawIntBits(float x);
  public static float intBitsToFloat(int bits);`}
  public boolean isNaN();
  public boolean isInfinite();
  public int compareTo(${cls} other);
}`;

const math = () => {
  const four = (name: string) => ['int', 'long', 'float', 'double'].map(t => `  public static ${t} ${name}(${t} a, ${t} b);`).join('\n');
  const dd = ['sqrt', 'cbrt', 'exp', 'log', 'log10', 'floor', 'ceil', 'rint', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'toRadians', 'toDegrees']
    .map(n => `  public static double ${n}(double a);`).join('\n');
  return `public final class Math {
  private Math() {}
  public static final double PI;
  public static final double E;
  public static final double TAU;
${['int', 'long', 'float', 'double'].map(t => `  public static ${t} abs(${t} a);`).join('\n')}
${four('max')}
${four('min')}
  public static double pow(double a, double b);
  public static double hypot(double a, double b);
  public static double atan2(double y, double x);
${dd}
  public static long round(double a);
  public static int round(float a);
  public static double signum(double a);
  public static float signum(float a);
  public static double random();
  public static int floorDiv(int a, int b);
  public static long floorDiv(long a, long b);
  public static long floorDiv(long a, int b);
  public static int floorMod(int a, int b);
  public static long floorMod(long a, long b);
  public static int floorMod(long a, int b);
${['add', 'subtract', 'multiply', 'divide', 'floorDiv', 'ceilDiv'].map(n => `  public static int ${n}Exact(int a, int b);\n  public static long ${n}Exact(long a, long b);`).join('\n')}
  public static long multiplyExact(long a, int b);
${['increment', 'decrement', 'negate', 'abs'].map(n => `  public static int ${n}Exact(int a);\n  public static long ${n}Exact(long a);`).join('\n')}
  public static int toIntExact(long a);
  public static long multiplyFull(int a, int b);
  public static long multiplyHigh(long a, long b);
  public static int ceilDiv(int a, int b);
  public static long ceilDiv(long a, int b);
  public static long ceilDiv(long a, long b);
  public static int ceilMod(int a, int b);
  public static int ceilMod(long a, int b);
  public static long ceilMod(long a, long b);
  public static int clamp(long value, int min, int max);
  public static long clamp(long value, long min, long max);
  public static double clamp(double value, double min, double max);
  public static float clamp(float value, float min, float max);
${['sinh', 'cosh', 'tanh', 'log1p', 'expm1'].map(n => `  public static double ${n}(double a);`).join('\n')}
  public static double IEEEremainder(double a, double b);
${['ulp', 'nextUp', 'nextDown'].map(n => `  public static double ${n}(double a);\n  public static float ${n}(float a);`).join('\n')}
  public static double nextAfter(double start, double direction);
  public static float nextAfter(float start, double direction);
  public static double copySign(double magnitude, double sign);
  public static float copySign(float magnitude, float sign);
  public static int getExponent(double a);
  public static int getExponent(float a);
  public static double scalb(double a, int scale);
  public static float scalb(float a, int scale);
}`;
};

const JAVA_LANG = `
public class Object {
  public Object() {}
  public boolean equals(Object o);
  public int hashCode();
  public String toString();
  public final Class<?> getClass();
  protected Object clone() throws CloneNotSupportedException;
  public final void wait() throws InterruptedException;
  public final void wait(long ms) throws InterruptedException;
  public final void wait(long ms, int nanos) throws InterruptedException;
  public final void notify();
  public final void notifyAll();
}
public final class Class<T> {
  public String getName();
  public String getSimpleName();
  public String getTypeName();
  public String getPackageName();
  public Class<? super T> getSuperclass();
  public Class<?>[] getInterfaces();
  public Class<?> getComponentType();
  public T[] getEnumConstants();
  public boolean isInstance(Object o);
  public boolean isInterface();
  public boolean isArray();
  public boolean isEnum();
  public boolean isRecord();
  public boolean isPrimitive();
  public boolean isAnonymousClass();
  public T cast(Object o);
  public String toString();
}
public abstract class Enum<E extends Enum<E>> implements Comparable<E> {
  public final String name();
  public final int ordinal();
  public final Class<E> getDeclaringClass();
  public String toString();
  public final int compareTo(E o);
  public final boolean equals(Object o);
  public final int hashCode();
}
public final class StackTraceElement implements java.io.Serializable {
  public String getClassName();
  public String getMethodName();
  public String getFileName();
  public int getLineNumber();
  public String toString();
}
public abstract class Record {
  public boolean equals(Object o);
  public int hashCode();
  public String toString();
}
public interface Comparable<T> { int compareTo(T o); }
public interface Readable {}
public interface Appendable {
  Appendable append(CharSequence text) throws java.io.IOException;
  Appendable append(CharSequence text, int start, int end) throws java.io.IOException;
  Appendable append(char c) throws java.io.IOException;
}
public interface CharSequence {
  int length();
  char charAt(int index);
  CharSequence subSequence(int start, int end);
  String toString();
  default boolean isEmpty() {}
  default java.util.stream.IntStream chars() {}
  default java.util.stream.IntStream codePoints() {}
}
public interface Iterable<T> {
  java.util.Iterator<T> iterator();
  default void forEach(java.util.function.Consumer<? super T> action) {}
  default java.util.Spliterator<T> spliterator() {}
}
public interface AutoCloseable { void close() throws Exception; }
public interface Cloneable {}
public interface Runnable { void run(); }
public class Thread implements Runnable {
  public static final int MIN_PRIORITY = 1;
  public static final int NORM_PRIORITY = 5;
  public static final int MAX_PRIORITY = 10;
  ${libraryEnum('State', ['NEW', 'RUNNABLE', 'BLOCKED', 'WAITING', 'TIMED_WAITING', 'TERMINATED'])}
  public interface UncaughtExceptionHandler { void uncaughtException(Thread t, Throwable e); }
  public Thread() {}
  public Thread(Runnable task) {}
  public Thread(Runnable task, String name) {}
  public Thread(String name) {}
  public static Thread currentThread();
  public static void yield();
  public static void onSpinWait();
  public static void sleep(long ms) throws InterruptedException;
  public static void sleep(long ms, int nanos) throws InterruptedException;
  public static void sleep(java.time.Duration time) throws InterruptedException;
  public static boolean interrupted();
  public static boolean holdsLock(Object o);
  public static Thread startVirtualThread(Runnable task);
  public void start();
  public void run();
  public void interrupt();
  public boolean isInterrupted();
  public final boolean isAlive();
  public final void setPriority(int priority);
  public final int getPriority();
  public final void setName(String name);
  public final String getName();
  public final void join() throws InterruptedException;
  public final void join(long ms) throws InterruptedException;
  public final void setDaemon(boolean on);
  public final boolean isDaemon();
  public final boolean isVirtual();
  public long getId();
  public final long threadId();
  public State getState();
  public void setUncaughtExceptionHandler(UncaughtExceptionHandler handler);
}
public class Runtime {
  private Runtime() {}
  public static Runtime getRuntime();
  public int availableProcessors();
}
public final class String implements CharSequence, Comparable<String> {
  private byte[] value;
  public Stream<String> lines();
  public static final java.util.Comparator<String> CASE_INSENSITIVE_ORDER;
  public String() {}
  public String(String s) {}
  public String(char[] chars) {}
  public String(char[] chars, int offset, int count) {}
  public String(StringBuilder sb) {}
  public String(StringBuffer sb) {}
  public String(byte[] bytes) {}
  public String(byte[] bytes, String charset) throws java.io.UnsupportedEncodingException {}
  public String(byte[] bytes, java.nio.charset.Charset charset) {}
  public String(byte[] bytes, int offset, int length, java.nio.charset.Charset charset) {}
  public String(byte[] bytes, int offset, int length) {}
  public int length();
  public boolean isEmpty();
  public boolean isBlank();
  public char charAt(int index);
  public int codePointAt(int index);
  public String substring(int begin);
  public String substring(int begin, int end);
  public CharSequence subSequence(int begin, int end);
  public int indexOf(int ch);
  public int indexOf(int ch, int from);
  public int indexOf(String s);
  public int indexOf(String s, int from);
  public int lastIndexOf(int ch);
  public int lastIndexOf(int ch, int from);
  public int lastIndexOf(String s);
  public int lastIndexOf(String s, int from);
  public boolean contains(CharSequence s);
  public boolean startsWith(String prefix);
  public boolean startsWith(String prefix, int offset);
  public boolean endsWith(String suffix);
  public boolean equalsIgnoreCase(String other);
  public boolean contentEquals(CharSequence s);
  public int compareTo(String other);
  public int compareToIgnoreCase(String other);
  public String toUpperCase();
  public String toLowerCase();
  public String trim();
  public String strip();
  public String stripLeading();
  public String stripTrailing();
  public String replace(char a, char b);
  public String replace(CharSequence target, CharSequence replacement);
  public String replaceAll(String regex, String replacement);
  public String replaceFirst(String regex, String replacement);
  public boolean matches(String regex);
  public String[] split(String regex);
  public String[] split(String regex, int limit);
  public String concat(String s);
  public String repeat(int count);
  public char[] toCharArray();
  public String intern();
  public String formatted(Object... args);
  public boolean regionMatches(int offset, String other, int otherOffset, int length);
  public boolean regionMatches(boolean ignoreCase, int offset, String other, int otherOffset, int length);
  public String indent(int n);
  public String stripIndent();
  public int codePointCount(int begin, int end);
  public int codePointBefore(int index);
  public int offsetByCodePoints(int index, int codePointOffset);
  public <R> R transform(java.util.function.Function<? super String, ? extends R> f);
  public java.util.Optional<String> describeConstable();
  public byte[] getBytes();
  public byte[] getBytes(String charset) throws java.io.UnsupportedEncodingException;
  public byte[] getBytes(java.nio.charset.Charset charset);
${['Object', 'char[]', ...PRIMS].map(t => `  public static String valueOf(${t} x);`).join('\n')}
  public static String valueOf(char[] chars, int offset, int count);
  public static String copyValueOf(char[] chars);
  public static String copyValueOf(char[] chars, int offset, int count);
  public static String format(String format, Object... args);
  public static String format(java.util.Locale locale, String format, Object... args);
  public static String join(CharSequence delimiter, CharSequence... parts);
  public static String join(CharSequence delimiter, Iterable<? extends CharSequence> parts);
}
${stringBuilder('StringBuilder')}
${stringBuilder('StringBuffer')}
public abstract class Number {
  public abstract int intValue();
  public abstract long longValue();
  public abstract double doubleValue();
  public abstract float floatValue();
  public short shortValue();
  public byte byteValue();
}
${integralWrapper('Integer', 'int', 'parseInt')}
${integralWrapper('Long', 'long', 'parseLong')}
${integralWrapper('Short', 'short', 'parseShort')}
${integralWrapper('Byte', 'byte', 'parseByte')}
${floatingWrapper('Double', 'double', 'parseDouble')}
${floatingWrapper('Float', 'float', 'parseFloat')}
public final class Void {}
public final class Boolean implements Comparable<Boolean> {
  public Boolean(boolean b) {}
  public Boolean(String s) {}
  public static final Boolean TRUE;
  public static final Boolean FALSE;
  public static boolean parseBoolean(String s);
  public static Boolean valueOf(boolean b);
  public static Boolean valueOf(String s);
  public static String toString(boolean b);
  public static int hashCode(boolean b);
  public static int compare(boolean a, boolean b);
  public static boolean logicalAnd(boolean a, boolean b);
  public static boolean logicalOr(boolean a, boolean b);
  public static boolean logicalXor(boolean a, boolean b);
  public boolean booleanValue();
  public int compareTo(Boolean other);
}
public final class Character implements Comparable<Character> {
  public Character(char c) {}
  public static final char MIN_VALUE;
  public static final char MAX_VALUE;
${['isDigit', 'isLetter', 'isLetterOrDigit', 'isWhitespace', 'isSpaceChar', 'isUpperCase', 'isLowerCase', 'isTitleCase', 'isJavaIdentifierStart', 'isJavaIdentifierPart', 'isISOControl']
    .map(n => `  public static boolean ${n}(char c);\n  public static boolean ${n}(int codePoint);`).join('\n')}
  public static boolean isAlphabetic(int codePoint);
  public static char toUpperCase(char c);
  public static int toUpperCase(int codePoint);
  public static char toLowerCase(char c);
  public static int toLowerCase(int codePoint);
  public static int getNumericValue(char c);
  public static int getNumericValue(int codePoint);
  public static String toString(char c);
  public static String toString(int codePoint);
  public static Character valueOf(char c);
  public static int hashCode(char c);
  public static int compare(char a, char b);
  public static final int MIN_RADIX;
  public static final int MAX_RADIX;
  public static int digit(char c, int radix);
  public static int digit(int codePoint, int radix);
  public static char forDigit(int digit, int radix);
  public static char[] toChars(int codePoint);
  public static int charCount(int codePoint);
  public static boolean isValidCodePoint(int codePoint);
  public static boolean isBmpCodePoint(int codePoint);
  public static boolean isSupplementaryCodePoint(int codePoint);
  public static boolean isSurrogate(char c);
  public static boolean isHighSurrogate(char c);
  public static boolean isLowSurrogate(char c);
  public static boolean isSurrogatePair(char high, char low);
  public static int toCodePoint(char high, char low);
  public static char highSurrogate(int codePoint);
  public static char lowSurrogate(int codePoint);
  public char charValue();
  public int compareTo(Character other);
}
${math()}
public final class System {
  private System() {}
  public static final java.io.PrintStream out;
  public static final java.io.PrintStream err;
  public static final java.io.InputStream in;
  public static void setOut(java.io.PrintStream out);
  public static void setErr(java.io.PrintStream err);
  public static void setIn(java.io.InputStream in);
  public static String lineSeparator();
  public static long currentTimeMillis();
  public static long nanoTime();
  public static String lineSeparator();
  public static void exit(int status);
  public static int identityHashCode(Object o);
  public static String getProperty(String key);
  public static String getProperty(String key, String def);
  public static String getenv(String name);
  public static void gc();
  public static void arraycopy(Object src, int srcPos, Object dest, int destPos, int length);
}
`;

const JAVA_IO = `
public interface Serializable {}
public interface Closeable extends AutoCloseable { void close() throws IOException; }
public interface Flushable { void flush() throws IOException; }
public abstract class InputStream implements Closeable {
  public abstract int read() throws IOException;
  public int read(byte[] bytes) throws IOException;
  public int read(byte[] bytes, int off, int len) throws IOException;
  public byte[] readAllBytes() throws IOException;
  public long skip(long n) throws IOException;
  public int available() throws IOException;
  public void close() throws IOException;
}
public class ByteArrayInputStream extends InputStream {
  public ByteArrayInputStream(byte[] bytes) {}
  public int read();
  public int read(byte[] bytes, int off, int len);
  public byte[] readAllBytes();
  public long skip(long n);
  public int available();
}
public abstract class Reader implements Readable, Closeable {
  public int read() throws IOException;
  public int read(char[] chars) throws IOException;
  public int read(char[] chars, int off, int len) throws IOException;
  public long skip(long n) throws IOException;
  public boolean ready() throws IOException;
  public boolean markSupported();
  public void mark(int readAheadLimit) throws IOException;
  public void reset() throws IOException;
  public void close() throws IOException;
}
public class InputStreamReader extends Reader {
  public InputStreamReader(InputStream in) {}
  public InputStreamReader(InputStream in, String charset) throws UnsupportedEncodingException {}
  public InputStreamReader(InputStream in, java.nio.charset.Charset charset) {}
}
public class StringReader extends Reader {
  public StringReader(String text) {}
  public void close();
}
public class BufferedReader extends Reader {
  public BufferedReader(Reader in) {}
  public BufferedReader(Reader in, int size) {}
  public String readLine() throws IOException;
  public java.util.stream.Stream<String> lines();
}
public abstract class Writer implements Appendable, Closeable, Flushable {
  public void write(int c) throws IOException;
  public void write(char[] chars) throws IOException;
  public void write(char[] chars, int off, int len) throws IOException;
  public void write(String text) throws IOException;
  public void write(String text, int off, int len) throws IOException;
  public Writer append(CharSequence text) throws IOException;
  public Writer append(CharSequence text, int start, int end) throws IOException;
  public Writer append(char c) throws IOException;
  public void flush() throws IOException;
  public void close() throws IOException;
}
public class StringWriter extends Writer {
  public StringWriter() {}
  public StringWriter(int size) {}
${quietWriter('StringWriter')}
  public StringBuffer getBuffer();
}
public class OutputStreamWriter extends Writer {
  public OutputStreamWriter(OutputStream out) {}
  public OutputStreamWriter(OutputStream out, String charset) throws UnsupportedEncodingException {}
  public OutputStreamWriter(OutputStream out, java.nio.charset.Charset charset) {}
}
public class BufferedWriter extends Writer {
  public BufferedWriter(Writer out) {}
  public BufferedWriter(Writer out, int size) {}
  public void newLine() throws IOException;
}
public class PrintWriter extends Writer {
  public PrintWriter(Writer out) {}
  public PrintWriter(Writer out, boolean autoFlush) {}
  public PrintWriter(OutputStream out) {}
  public PrintWriter(OutputStream out, boolean autoFlush) {}
${quietWriter('PrintWriter')}
  public void close();
  public void println();
${printOverloads('println')}
${printOverloads('print')}
  public PrintWriter printf(String format, Object... args);
  public PrintWriter format(String format, Object... args);
  public PrintWriter printf(java.util.Locale locale, String format, Object... args);
  public PrintWriter format(java.util.Locale locale, String format, Object... args);
  public boolean checkError();
}
public abstract class OutputStream implements Closeable, Flushable {
  public abstract void write(int b) throws IOException;
  public void write(byte[] bytes) throws IOException;
  public void write(byte[] bytes, int off, int len) throws IOException;
  public void flush() throws IOException;
  public void close() throws IOException;
}
public class ByteArrayOutputStream extends OutputStream {
  public ByteArrayOutputStream() {}
  public ByteArrayOutputStream(int size) {}
  public void write(int b);
  public void write(byte[] bytes, int off, int len);
  public void writeBytes(byte[] bytes);
  public void writeTo(OutputStream out) throws IOException;
  public void reset();
  public byte[] toByteArray();
  public int size();
  public String toString();
  public String toString(String charset) throws UnsupportedEncodingException;
  public String toString(java.nio.charset.Charset charset);
}
public class PrintStream extends OutputStream implements Appendable {
  public PrintStream(OutputStream out) {}
  public PrintStream(OutputStream out, boolean autoFlush) {}
  public void write(int b);
  public void write(byte[] bytes, int off, int len);
  public PrintStream append(CharSequence text);
  public PrintStream append(CharSequence text, int start, int end);
  public PrintStream append(char c);
  public boolean checkError();
  public void close();
  public void println();
${printOverloads('println')}
${printOverloads('print')}
  public PrintStream printf(String format, Object... args);
  public PrintStream format(String format, Object... args);
  public PrintStream printf(java.util.Locale locale, String format, Object... args);
  public PrintStream format(java.util.Locale locale, String format, Object... args);
  public void flush();
}
`;

/** java.math (#118). */
const JAVA_MATH = `
${libraryEnum('RoundingMode', ['UP', 'DOWN', 'CEILING', 'FLOOR', 'HALF_UP', 'HALF_DOWN', 'HALF_EVEN', 'UNNECESSARY'], '  public static RoundingMode valueOf(int mode);')}
public final class MathContext {
  public static final MathContext UNLIMITED;
  public static final MathContext DECIMAL32;
  public static final MathContext DECIMAL64;
  public static final MathContext DECIMAL128;
  public MathContext(int precision) {}
  public MathContext(int precision, RoundingMode mode) {}
  public MathContext(String text) {}
  public int getPrecision();
  public RoundingMode getRoundingMode();
}
public class BigInteger extends Number implements Comparable<BigInteger> {
  public static final BigInteger ZERO;
  public static final BigInteger ONE;
  public static final BigInteger TWO;
  public static final BigInteger TEN;
  public BigInteger(String text) {}
  public BigInteger(String text, int radix) {}
  public BigInteger(byte[] bytes) {}
  public BigInteger(int signum, byte[] magnitude) {}
  public BigInteger(int bits, java.util.Random random) {}
  public static BigInteger valueOf(long value);
${['add', 'subtract', 'multiply', 'divide', 'remainder', 'mod', 'gcd', 'modInverse', 'min', 'max', 'and', 'or', 'xor', 'andNot'].map(m => `  public BigInteger ${m}(BigInteger value);`).join('\n')}
${['abs', 'negate', 'not', 'sqrt', 'nextProbablePrime'].map(m => `  public BigInteger ${m}();`).join('\n')}
${['pow', 'shiftLeft', 'shiftRight', 'setBit', 'clearBit', 'flipBit'].map(m => `  public BigInteger ${m}(int n);`).join('\n')}
${['signum', 'bitLength', 'bitCount', 'getLowestSetBit', 'intValueExact'].map(m => `  public int ${m}();`).join('\n')}
  public BigInteger[] divideAndRemainder(BigInteger value);
  public BigInteger[] sqrtAndRemainder();
  public BigInteger modPow(BigInteger exponent, BigInteger modulus);
  public boolean testBit(int n);
  public boolean isProbablePrime(int certainty);
  public byte[] toByteArray();
  public String toString();
  public String toString(int radix);
  public long longValueExact();
  public short shortValueExact();
  public byte byteValueExact();
  public int intValue();
  public long longValue();
  public double doubleValue();
  public float floatValue();
  public int compareTo(BigInteger value);
}
public class BigDecimal extends Number implements Comparable<BigDecimal> {
  public static final BigDecimal ZERO;
  public static final BigDecimal ONE;
  public static final BigDecimal TWO;
  public static final BigDecimal TEN;
${['UP', 'DOWN', 'CEILING', 'FLOOR', 'HALF_UP', 'HALF_DOWN', 'HALF_EVEN', 'UNNECESSARY'].map((m, i) => `  public static final int ROUND_${m} = ${i};`).join('\n')}
${['String text', 'char[] text', 'double value', 'int value', 'long value', 'BigInteger value'].flatMap(p => [`  public BigDecimal(${p}) {}`, `  public BigDecimal(${p}, MathContext mc) {}`]).join('\n')}
  public BigDecimal(BigInteger unscaled, int scale) {}
  public BigDecimal(BigInteger unscaled, int scale, MathContext mc) {}
  public static BigDecimal valueOf(long value);
  public static BigDecimal valueOf(long unscaled, int scale);
  public static BigDecimal valueOf(double value);
${['add', 'subtract', 'multiply', 'divide', 'remainder', 'divideToIntegralValue'].flatMap(m => [`  public BigDecimal ${m}(BigDecimal value);`, `  public BigDecimal ${m}(BigDecimal value, MathContext mc);`]).join('\n')}
  public BigDecimal divide(BigDecimal value, RoundingMode mode);
  public BigDecimal divide(BigDecimal value, int scale, RoundingMode mode);
  public BigDecimal divide(BigDecimal value, int mode);
  public BigDecimal divide(BigDecimal value, int scale, int mode);
  public BigDecimal[] divideAndRemainder(BigDecimal value);
  public BigDecimal[] divideAndRemainder(BigDecimal value, MathContext mc);
  public BigDecimal pow(int n);
  public BigDecimal pow(int n, MathContext mc);
  public BigDecimal sqrt(MathContext mc);
${['abs', 'negate', 'plus'].flatMap(m => [`  public BigDecimal ${m}();`, `  public BigDecimal ${m}(MathContext mc);`]).join('\n')}
  public BigDecimal round(MathContext mc);
  public int signum();
  public int scale();
  public int precision();
  public BigInteger unscaledValue();
  public BigDecimal setScale(int scale);
  public BigDecimal setScale(int scale, RoundingMode mode);
  public BigDecimal setScale(int scale, int mode);
  public BigDecimal movePointLeft(int n);
  public BigDecimal movePointRight(int n);
  public BigDecimal scaleByPowerOfTen(int n);
  public BigDecimal stripTrailingZeros();
  public BigDecimal min(BigDecimal value);
  public BigDecimal max(BigDecimal value);
  public BigDecimal ulp();
  public String toString();
  public String toPlainString();
  public String toEngineeringString();
  public BigInteger toBigInteger();
  public BigInteger toBigIntegerExact();
  public int intValueExact();
  public long longValueExact();
  public short shortValueExact();
  public byte byteValueExact();
  public int intValue();
  public long longValue();
  public double doubleValue();
  public float floatValue();
  public int compareTo(BigDecimal value);
}
`;

/** java.text's number formats (#118). */
const JAVA_TEXT = `
public abstract class NumberFormat {
${['getInstance', 'getNumberInstance', 'getIntegerInstance', 'getPercentInstance', 'getCurrencyInstance'].flatMap(m => [`  public static NumberFormat ${m}();`, `  public static NumberFormat ${m}(java.util.Locale locale);`]).join('\n')}
  public final String format(Object number);
  public String format(double number);
  public String format(long number);
  public Number parse(String text) throws ParseException;
${['MinimumFractionDigits', 'MaximumFractionDigits', 'MinimumIntegerDigits', 'MaximumIntegerDigits'].flatMap(m => [`  public int get${m}();`, `  public void set${m}(int n);`]).join('\n')}
  public boolean isGroupingUsed();
  public void setGroupingUsed(boolean used);
  public void setParseIntegerOnly(boolean only);
  public java.math.RoundingMode getRoundingMode();
  public void setRoundingMode(java.math.RoundingMode mode);
}
public class DecimalFormat extends NumberFormat {
  public DecimalFormat() {}
  public DecimalFormat(String pattern) {}
  public String toPattern();
  public void applyPattern(String pattern);
  public int getGroupingSize();
  public void setGroupingSize(int n);
  public void setDecimalSeparatorAlwaysShown(boolean shown);
  public void setPositivePrefix(String s);
  public void setPositiveSuffix(String s);
  public void setNegativePrefix(String s);
  public void setNegativeSuffix(String s);
}
`;

/** java.util.regex (#118). */
const JAVA_REGEX = `
public final class Pattern implements java.io.Serializable {
  private Pattern(String pattern, int flags) {}
  public static final int UNIX_LINES = 1;
  public static final int CASE_INSENSITIVE = 2;
  public static final int COMMENTS = 4;
  public static final int MULTILINE = 8;
  public static final int LITERAL = 16;
  public static final int DOTALL = 32;
  public static final int UNICODE_CASE = 64;
  public static final int CANON_EQ = 128;
  public static final int UNICODE_CHARACTER_CLASS = 256;
  public static Pattern compile(String regex);
  public static Pattern compile(String regex, int flags);
  public static boolean matches(String regex, CharSequence input);
  public static String quote(String s);
  public Matcher matcher(CharSequence input);
  public String pattern();
  public int flags();
  public String[] split(CharSequence input);
  public String[] split(CharSequence input, int limit);
  public java.util.stream.Stream<String> splitAsStream(CharSequence input);
  public java.util.function.Predicate<String> asPredicate();
  public java.util.function.Predicate<String> asMatchPredicate();
}
public interface MatchResult {
  int start();
  int start(int group);
  int start(String name);
  int end();
  int end(int group);
  int end(String name);
  String group();
  String group(int group);
  String group(String name);
  int groupCount();
  boolean hasMatch();
}
public final class Matcher implements MatchResult {
  private Matcher(Pattern parent, CharSequence text) {}
  public static String quoteReplacement(String s);
  public boolean find();
  public boolean find(int start);
  public boolean matches();
  public boolean lookingAt();
  public int start();
  public int start(int group);
  public int start(String name);
  public int end();
  public int end(int group);
  public int end(String name);
  public String group();
  public String group(int group);
  public String group(String name);
  public int groupCount();
  public boolean hasMatch();
  public Matcher reset();
  public Matcher reset(CharSequence input);
  public Matcher region(int start, int end);
  public int regionStart();
  public int regionEnd();
  public Pattern pattern();
  public Matcher usePattern(Pattern pattern);
  public String replaceAll(String replacement);
  public String replaceAll(java.util.function.Function<MatchResult, String> replacer);
  public String replaceFirst(String replacement);
  public String replaceFirst(java.util.function.Function<MatchResult, String> replacer);
  public Matcher appendReplacement(StringBuffer sb, String replacement);
  public Matcher appendReplacement(StringBuilder sb, String replacement);
  public StringBuffer appendTail(StringBuffer sb);
  public StringBuilder appendTail(StringBuilder sb);
  public java.util.stream.Stream<MatchResult> results();
  public MatchResult toMatchResult();
}
`;

const JAVA_CONCURRENT = `
public interface Callable<V> { V call() throws Exception; }
public interface Executor { void execute(Runnable task); }
public interface ExecutorService extends Executor, AutoCloseable {
  void shutdown();
  java.util.List<Runnable> shutdownNow();
  boolean isShutdown();
  boolean isTerminated();
  boolean awaitTermination(long n, TimeUnit unit) throws InterruptedException;
  <T> Future<T> submit(Callable<T> task);
  <T> Future<T> submit(Runnable task, T result);
  Future<?> submit(Runnable task);
  <T> java.util.List<Future<T>> invokeAll(java.util.Collection<? extends Callable<T>> tasks) throws InterruptedException;
  <T> T invokeAny(java.util.Collection<? extends Callable<T>> tasks) throws InterruptedException, ExecutionException;
  void close();
}
public final class Executors {
  private Executors() {}
  public static ExecutorService newFixedThreadPool(int threads);
  public static ExecutorService newSingleThreadExecutor();
  public static ExecutorService newCachedThreadPool();
  public static ExecutorService newWorkStealingPool();
  public static ExecutorService newWorkStealingPool(int threads);
  public static ExecutorService newVirtualThreadPerTaskExecutor();
}
public interface Future<V> {
  boolean cancel(boolean interrupt);
  boolean isCancelled();
  boolean isDone();
  V get() throws InterruptedException, ExecutionException;
  V get(long n, TimeUnit unit) throws InterruptedException, ExecutionException, TimeoutException;
  V resultNow();
}
public interface RunnableFuture<V> extends Runnable, Future<V> { void run(); }
public class FutureTask<V> implements RunnableFuture<V> {
  public FutureTask(Callable<V> task) {}
  public FutureTask(Runnable task, V result) {}
  public boolean cancel(boolean interrupt);
  public boolean isCancelled();
  public boolean isDone();
  public V get() throws InterruptedException, ExecutionException;
  public V get(long n, TimeUnit unit) throws InterruptedException, ExecutionException, TimeoutException;
  public void run();
}
${libraryEnum('TimeUnit', ['NANOSECONDS', 'MICROSECONDS', 'MILLISECONDS', 'SECONDS', 'MINUTES', 'HOURS', 'DAYS'], `  public long convert(long n, TimeUnit unit);
  public long toNanos(long n);
  public long toMicros(long n);
  public long toMillis(long n);
  public long toSeconds(long n);
  public long toMinutes(long n);
  public long toHours(long n);
  public long toDays(long n);
  public void sleep(long n) throws InterruptedException;`)}
public interface ConcurrentMap<K, V> extends java.util.Map<K, V> {}
public class ConcurrentHashMap<K, V> implements ConcurrentMap<K, V> {
  public ConcurrentHashMap() {}
  public ConcurrentHashMap(int capacity) {}
  public ConcurrentHashMap(int capacity, float loadFactor) {}
  public ConcurrentHashMap(java.util.Map<? extends K, ? extends V> m) {}
  public static <T> java.util.Set<T> newKeySet();
  public long mappingCount();
  public boolean contains(Object value);
  public java.util.Enumeration<K> keys();
  public java.util.Enumeration<V> elements();
  public void forEach(java.util.function.BiConsumer<? super K, ? super V> action);
  public void forEach(long parallelism, java.util.function.BiConsumer<? super K, ? super V> action);
  public <U> U search(long parallelism, java.util.function.BiFunction<? super K, ? super V, ? extends U> f);
  public <U> U reduce(long parallelism, java.util.function.BiFunction<? super K, ? super V, ? extends U> f, java.util.function.BiFunction<? super U, ? super U, ? extends U> reducer);
  public K reduceKeys(long parallelism, java.util.function.BiFunction<? super K, ? super K, ? extends K> reducer);
  public V reduceValues(long parallelism, java.util.function.BiFunction<? super V, ? super V, ? extends V> reducer);
}
public class CopyOnWriteArrayList<E> implements java.util.List<E> {
  public CopyOnWriteArrayList() {}
  public CopyOnWriteArrayList(java.util.Collection<? extends E> c) {}
  public CopyOnWriteArrayList(E[] elements) {}
  public Object clone();
  public boolean addIfAbsent(E e);
  public int addAllAbsent(java.util.Collection<? extends E> c);
}
public interface BlockingQueue<E> extends java.util.Queue<E> {
  void put(E e) throws InterruptedException;
  E take() throws InterruptedException;
  boolean offer(E e);
  boolean offer(E e, long n, TimeUnit unit) throws InterruptedException;
  E poll();
  E poll(long n, TimeUnit unit) throws InterruptedException;
  int remainingCapacity();
  int drainTo(java.util.Collection<? super E> c);
  int drainTo(java.util.Collection<? super E> c, int max);
}
public class ArrayBlockingQueue<E> implements BlockingQueue<E> {
  public ArrayBlockingQueue(int capacity) {}
  public ArrayBlockingQueue(int capacity, boolean fair) {}
}
public class LinkedBlockingQueue<E> implements BlockingQueue<E> {
  public LinkedBlockingQueue() {}
  public LinkedBlockingQueue(int capacity) {}
  public LinkedBlockingQueue(java.util.Collection<? extends E> c) {}
}
public class ConcurrentLinkedQueue<E> implements java.util.Queue<E> {
  public ConcurrentLinkedQueue() {}
  public ConcurrentLinkedQueue(java.util.Collection<? extends E> c) {}
}
public class CountDownLatch {
  public CountDownLatch(int count) {}
  public void await() throws InterruptedException;
  public boolean await(long n, TimeUnit unit) throws InterruptedException;
  public void countDown();
  public long getCount();
}
public class Semaphore {
  public Semaphore(int permits) {}
  public Semaphore(int permits, boolean fair) {}
  public void acquire() throws InterruptedException;
  public void acquire(int permits) throws InterruptedException;
  public void acquireUninterruptibly();
  public boolean tryAcquire();
  public boolean tryAcquire(int permits);
  public boolean tryAcquire(long n, TimeUnit unit) throws InterruptedException;
  public boolean tryAcquire(int permits, long n, TimeUnit unit) throws InterruptedException;
  public void release();
  public void release(int permits);
  public int availablePermits();
  public int drainPermits();
}
`;

const JAVA_LOCKS = `
public interface Lock {
  void lock();
  void lockInterruptibly() throws InterruptedException;
  boolean tryLock();
  boolean tryLock(long n, java.util.concurrent.TimeUnit unit) throws InterruptedException;
  void unlock();
  Condition newCondition();
}
public interface Condition {
  void await() throws InterruptedException;
  void awaitUninterruptibly();
  boolean await(long n, java.util.concurrent.TimeUnit unit) throws InterruptedException;
  void signal();
  void signalAll();
}
public class ReentrantLock implements Lock {
  public ReentrantLock() {}
  public ReentrantLock(boolean fair) {}
  public void lock();
  public void lockInterruptibly() throws InterruptedException;
  public boolean tryLock();
  public boolean tryLock(long n, java.util.concurrent.TimeUnit unit) throws InterruptedException;
  public void unlock();
  public Condition newCondition();
  public int getHoldCount();
  public boolean isHeldByCurrentThread();
  public boolean isLocked();
}
`;

/** java.util.concurrent.atomic (#118). */
const JAVA_ATOMIC = `
${([['AtomicInteger', 'int', 'Int'], ['AtomicLong', 'long', 'Long']] as const).map(([name, type, prefix]) => `public class ${name} extends Number {
  public ${name}() {}
  public ${name}(${type} value) {}
${atomicMethods(type)}
${['incrementAndGet', 'decrementAndGet', 'getAndIncrement', 'getAndDecrement'].map(m => `  public final ${type} ${m}();`).join('\n')}
${['addAndGet', 'getAndAdd'].map(m => `  public final ${type} ${m}(${type} delta);`).join('\n')}
${['updateAndGet', 'getAndUpdate'].map(m => `  public final ${type} ${m}(java.util.function.${prefix}UnaryOperator f);`).join('\n')}
${['accumulateAndGet', 'getAndAccumulate'].map(m => `  public final ${type} ${m}(${type} x, java.util.function.${prefix}BinaryOperator f);`).join('\n')}
  public int intValue();
  public long longValue();
  public double doubleValue();
  public float floatValue();
}`).join('\n')}
public class AtomicBoolean {
  public AtomicBoolean() {}
  public AtomicBoolean(boolean value) {}
${atomicMethods('boolean')}
}
public class AtomicReference<V> {
  public AtomicReference() {}
  public AtomicReference(V value) {}
${atomicMethods('V')}
  public final V updateAndGet(java.util.function.UnaryOperator<V> f);
  public final V getAndUpdate(java.util.function.UnaryOperator<V> f);
  public final V accumulateAndGet(V x, java.util.function.BinaryOperator<V> f);
  public final V getAndAccumulate(V x, java.util.function.BinaryOperator<V> f);
}
public class LongAdder extends Number {
  public LongAdder() {}
  public void add(long x);
  public void increment();
  public void decrement();
  public long sum();
  public void reset();
  public long sumThenReset();
  public int intValue();
  public long longValue();
  public double doubleValue();
  public float floatValue();
}
`;

/** java.time (#118). */
const JAVA_TIME = `
public final class LocalDate implements java.time.temporal.Temporal, java.time.temporal.TemporalAdjuster, java.time.chrono.ChronoLocalDate, java.io.Serializable {
  public static final LocalDate MIN;
  public static final LocalDate MAX;
  public static final LocalDate EPOCH;
  private LocalDate(int year, int month, int day) {}
  public static LocalDate now();
  public static LocalDate from(java.time.temporal.TemporalAccessor temporal);
  public static LocalDate parse(CharSequence text);
  public static LocalDate parse(CharSequence text, java.time.format.DateTimeFormatter formatter);
  public static LocalDate of(int year, int month, int day);
  public static LocalDate of(int year, Month month, int day);
  public static LocalDate ofYearDay(int year, int day);
  public static LocalDate ofEpochDay(long day);
  public int getYear();
  public int getMonthValue();
  public int getDayOfMonth();
  public int getDayOfYear();
  public Month getMonth();
  public DayOfWeek getDayOfWeek();
  public boolean isLeapYear();
  public int lengthOfMonth();
  public int lengthOfYear();
  public LocalDate plus(java.time.temporal.TemporalAmount amount);
  public LocalDate minus(java.time.temporal.TemporalAmount amount);
  public LocalDate plus(long amount, java.time.temporal.TemporalUnit unit);
  public LocalDate minus(long amount, java.time.temporal.TemporalUnit unit);
  public LocalDate with(java.time.temporal.TemporalAdjuster adjuster);
  public LocalDate with(java.time.temporal.TemporalField field, long value);
  public long until(java.time.temporal.Temporal end, java.time.temporal.TemporalUnit unit);
  public int get(java.time.temporal.TemporalField field);
  public long getLong(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalUnit unit);
  public java.time.temporal.Temporal adjustInto(java.time.temporal.Temporal temporal);
  public LocalDate plusYears(long amount);
  public LocalDate plusMonths(long amount);
  public LocalDate plusWeeks(long amount);
  public LocalDate plusDays(long amount);
  public LocalDate minusYears(long amount);
  public LocalDate minusMonths(long amount);
  public LocalDate minusWeeks(long amount);
  public LocalDate minusDays(long amount);
  public LocalDate withYear(int value);
  public LocalDate withMonth(int value);
  public LocalDate withDayOfMonth(int value);
  public LocalDate withDayOfYear(int value);
  public Period until(java.time.chrono.ChronoLocalDate end);
  public java.util.stream.Stream<LocalDate> datesUntil(LocalDate end);
  public java.util.stream.Stream<LocalDate> datesUntil(LocalDate end, Period step);
  public String format(java.time.format.DateTimeFormatter formatter);
  public LocalDateTime atStartOfDay();
  public LocalDateTime atTime(LocalTime time);
  public LocalDateTime atTime(int hour, int minute);
  public LocalDateTime atTime(int hour, int minute, int second);
  public LocalDateTime atTime(int hour, int minute, int second, int nano);
  public long toEpochDay();
  public boolean isBefore(java.time.chrono.ChronoLocalDate other);
  public boolean isAfter(java.time.chrono.ChronoLocalDate other);
  public boolean isEqual(java.time.chrono.ChronoLocalDate other);
  public int compareTo(java.time.chrono.ChronoLocalDate other);
}
public final class LocalTime implements java.time.temporal.Temporal, java.time.temporal.TemporalAdjuster, Comparable<LocalTime>, java.io.Serializable {
  public static final LocalTime MIN;
  public static final LocalTime MAX;
  public static final LocalTime MIDNIGHT;
  public static final LocalTime NOON;
  private LocalTime(int hour, int minute, int second, int nano) {}
  public static LocalTime now();
  public static LocalTime from(java.time.temporal.TemporalAccessor temporal);
  public static LocalTime parse(CharSequence text);
  public static LocalTime parse(CharSequence text, java.time.format.DateTimeFormatter formatter);
  public static LocalTime of(int hour, int minute);
  public static LocalTime of(int hour, int minute, int second);
  public static LocalTime of(int hour, int minute, int second, int nano);
  public static LocalTime ofSecondOfDay(long second);
  public static LocalTime ofNanoOfDay(long nano);
  public int getHour();
  public int getMinute();
  public int getSecond();
  public int getNano();
  public LocalTime plus(java.time.temporal.TemporalAmount amount);
  public LocalTime minus(java.time.temporal.TemporalAmount amount);
  public LocalTime plus(long amount, java.time.temporal.TemporalUnit unit);
  public LocalTime minus(long amount, java.time.temporal.TemporalUnit unit);
  public LocalTime with(java.time.temporal.TemporalAdjuster adjuster);
  public LocalTime with(java.time.temporal.TemporalField field, long value);
  public long until(java.time.temporal.Temporal end, java.time.temporal.TemporalUnit unit);
  public int get(java.time.temporal.TemporalField field);
  public long getLong(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalUnit unit);
  public java.time.temporal.Temporal adjustInto(java.time.temporal.Temporal temporal);
  public LocalTime plusHours(long amount);
  public LocalTime plusMinutes(long amount);
  public LocalTime plusSeconds(long amount);
  public LocalTime plusNanos(long amount);
  public LocalTime minusHours(long amount);
  public LocalTime minusMinutes(long amount);
  public LocalTime minusSeconds(long amount);
  public LocalTime minusNanos(long amount);
  public LocalTime withHour(int value);
  public LocalTime withMinute(int value);
  public LocalTime withSecond(int value);
  public LocalTime withNano(int value);
  public String format(java.time.format.DateTimeFormatter formatter);
  public LocalTime truncatedTo(java.time.temporal.TemporalUnit unit);
  public LocalDateTime atDate(LocalDate date);
  public int toSecondOfDay();
  public long toNanoOfDay();
  public boolean isBefore(LocalTime other);
  public boolean isAfter(LocalTime other);
  public int compareTo(LocalTime other);
}
public final class LocalDateTime implements java.time.temporal.Temporal, java.time.temporal.TemporalAdjuster, java.time.chrono.ChronoLocalDateTime<LocalDate>, java.io.Serializable {
  public static final LocalDateTime MIN;
  public static final LocalDateTime MAX;
  private LocalDateTime(LocalDate date, LocalTime time) {}
  public static LocalDateTime now();
  public static LocalDateTime from(java.time.temporal.TemporalAccessor temporal);
  public static LocalDateTime parse(CharSequence text);
  public static LocalDateTime parse(CharSequence text, java.time.format.DateTimeFormatter formatter);
  public static LocalDateTime of(int year, int month, int day, int hour, int minute);
  public static LocalDateTime of(int year, int month, int day, int hour, int minute, int second);
  public static LocalDateTime of(int year, int month, int day, int hour, int minute, int second, int nano);
  public static LocalDateTime of(int year, Month month, int day, int hour, int minute);
  public static LocalDateTime of(int year, Month month, int day, int hour, int minute, int second);
  public static LocalDateTime of(int year, Month month, int day, int hour, int minute, int second, int nano);
  public static LocalDateTime of(LocalDate date, LocalTime time);
  public int getYear();
  public int getMonthValue();
  public int getDayOfMonth();
  public int getDayOfYear();
  public int getHour();
  public int getMinute();
  public int getSecond();
  public int getNano();
  public Month getMonth();
  public DayOfWeek getDayOfWeek();
  public LocalDateTime plus(java.time.temporal.TemporalAmount amount);
  public LocalDateTime minus(java.time.temporal.TemporalAmount amount);
  public LocalDateTime plus(long amount, java.time.temporal.TemporalUnit unit);
  public LocalDateTime minus(long amount, java.time.temporal.TemporalUnit unit);
  public LocalDateTime with(java.time.temporal.TemporalAdjuster adjuster);
  public LocalDateTime with(java.time.temporal.TemporalField field, long value);
  public long until(java.time.temporal.Temporal end, java.time.temporal.TemporalUnit unit);
  public int get(java.time.temporal.TemporalField field);
  public long getLong(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalUnit unit);
  public java.time.temporal.Temporal adjustInto(java.time.temporal.Temporal temporal);
  public LocalDateTime plusYears(long amount);
  public LocalDateTime plusMonths(long amount);
  public LocalDateTime plusWeeks(long amount);
  public LocalDateTime plusDays(long amount);
  public LocalDateTime plusHours(long amount);
  public LocalDateTime plusMinutes(long amount);
  public LocalDateTime plusSeconds(long amount);
  public LocalDateTime plusNanos(long amount);
  public LocalDateTime minusYears(long amount);
  public LocalDateTime minusMonths(long amount);
  public LocalDateTime minusWeeks(long amount);
  public LocalDateTime minusDays(long amount);
  public LocalDateTime minusHours(long amount);
  public LocalDateTime minusMinutes(long amount);
  public LocalDateTime minusSeconds(long amount);
  public LocalDateTime minusNanos(long amount);
  public LocalDateTime withYear(int value);
  public LocalDateTime withMonth(int value);
  public LocalDateTime withDayOfMonth(int value);
  public LocalDateTime withDayOfYear(int value);
  public LocalDateTime withHour(int value);
  public LocalDateTime withMinute(int value);
  public LocalDateTime withSecond(int value);
  public LocalDateTime withNano(int value);
  public String format(java.time.format.DateTimeFormatter formatter);
  public LocalDateTime truncatedTo(java.time.temporal.TemporalUnit unit);
  public LocalDate toLocalDate();
  public LocalTime toLocalTime();
  public boolean isBefore(java.time.chrono.ChronoLocalDateTime<?> other);
  public boolean isAfter(java.time.chrono.ChronoLocalDateTime<?> other);
  public boolean isEqual(java.time.chrono.ChronoLocalDateTime<?> other);
  public int compareTo(java.time.chrono.ChronoLocalDateTime<?> other);
}
public final class Instant implements java.time.temporal.Temporal, java.time.temporal.TemporalAdjuster, Comparable<Instant>, java.io.Serializable {
  public static final Instant EPOCH;
  public static final Instant MIN;
  public static final Instant MAX;
  private Instant(long second, int nano) {}
  public static Instant now();
  public static Instant parse(CharSequence text);
  public static Instant ofEpochMilli(long milli);
  public static Instant ofEpochSecond(long second);
  public static Instant ofEpochSecond(long second, long nano);
  public long toEpochMilli();
  public long getEpochSecond();
  public int getNano();
  public Instant plus(java.time.temporal.TemporalAmount amount);
  public Instant minus(java.time.temporal.TemporalAmount amount);
  public Instant plus(long amount, java.time.temporal.TemporalUnit unit);
  public Instant minus(long amount, java.time.temporal.TemporalUnit unit);
  public Instant with(java.time.temporal.TemporalAdjuster adjuster);
  public Instant with(java.time.temporal.TemporalField field, long value);
  public long until(java.time.temporal.Temporal end, java.time.temporal.TemporalUnit unit);
  public int get(java.time.temporal.TemporalField field);
  public long getLong(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalUnit unit);
  public java.time.temporal.Temporal adjustInto(java.time.temporal.Temporal temporal);
  public Instant plusSeconds(long amount);
  public Instant plusMillis(long amount);
  public Instant plusNanos(long amount);
  public Instant minusSeconds(long amount);
  public Instant minusMillis(long amount);
  public Instant minusNanos(long amount);
  public Instant truncatedTo(java.time.temporal.TemporalUnit unit);
  public boolean isBefore(Instant other);
  public boolean isAfter(Instant other);
  public int compareTo(Instant other);
}
public final class Duration implements java.time.temporal.TemporalAmount, Comparable<Duration>, java.io.Serializable {
  public static final Duration ZERO;
  private Duration(long seconds, int nanos) {}
  public static Duration ofDays(long n);
  public static Duration ofHours(long n);
  public static Duration ofMinutes(long n);
  public static Duration ofSeconds(long n);
  public static Duration ofSeconds(long n, long nanos);
  public static Duration ofMillis(long n);
  public static Duration ofNanos(long n);
  public static Duration of(long n, java.time.temporal.TemporalUnit unit);
  public static Duration from(java.time.temporal.TemporalAmount amount);
  public static Duration between(java.time.temporal.Temporal start, java.time.temporal.Temporal end);
  public static Duration parse(CharSequence text);
  public long getSeconds();
  public int getNano();
  public long toDays();
  public long toHours();
  public long toMinutes();
  public long toSeconds();
  public long toMillis();
  public long toNanos();
  public long toDaysPart();
  public int toHoursPart();
  public int toMinutesPart();
  public int toSecondsPart();
  public int toMillisPart();
  public int toNanosPart();
  public boolean isZero();
  public boolean isNegative();
  public boolean isPositive();
  public Duration plus(Duration other);
  public Duration minus(Duration other);
  public Duration plus(long amount, java.time.temporal.TemporalUnit unit);
  public Duration minus(long amount, java.time.temporal.TemporalUnit unit);
  public Duration plusDays(long amount);
  public Duration plusHours(long amount);
  public Duration plusMinutes(long amount);
  public Duration plusSeconds(long amount);
  public Duration plusMillis(long amount);
  public Duration plusNanos(long amount);
  public Duration minusDays(long amount);
  public Duration minusHours(long amount);
  public Duration minusMinutes(long amount);
  public Duration minusSeconds(long amount);
  public Duration minusMillis(long amount);
  public Duration minusNanos(long amount);
  public Duration multipliedBy(long n);
  public Duration dividedBy(long n);
  public long dividedBy(Duration other);
  public Duration negated();
  public Duration abs();
  public Duration withSeconds(long seconds);
  public Duration withNanos(int nanos);
  public Duration truncatedTo(java.time.temporal.TemporalUnit unit);
  public java.time.temporal.Temporal addTo(java.time.temporal.Temporal temporal);
  public java.time.temporal.Temporal subtractFrom(java.time.temporal.Temporal temporal);
  public int compareTo(Duration other);
}
public final class Period implements java.time.chrono.ChronoPeriod, java.io.Serializable {
  public static final Period ZERO;
  private Period(int years, int months, int days) {}
  public static Period of(int years, int months, int days);
  public static Period ofYears(int n);
  public static Period ofMonths(int n);
  public static Period ofWeeks(int n);
  public static Period ofDays(int n);
  public static Period between(LocalDate start, LocalDate end);
  public static Period parse(CharSequence text);
  public int getYears();
  public int getMonths();
  public int getDays();
  public long toTotalMonths();
  public boolean isZero();
  public boolean isNegative();
  public Period plus(java.time.temporal.TemporalAmount other);
  public Period minus(java.time.temporal.TemporalAmount other);
  public Period plusYears(long amount);
  public Period plusMonths(long amount);
  public Period plusDays(long amount);
  public Period minusYears(long amount);
  public Period minusMonths(long amount);
  public Period minusDays(long amount);
  public Period withYears(int value);
  public Period withMonths(int value);
  public Period withDays(int value);
  public Period multipliedBy(int n);
  public Period negated();
  public Period normalized();
  public java.time.temporal.Temporal addTo(java.time.temporal.Temporal temporal);
  public java.time.temporal.Temporal subtractFrom(java.time.temporal.Temporal temporal);
}
public final class Year implements java.time.temporal.Temporal, java.time.temporal.TemporalAdjuster, Comparable<Year>, java.io.Serializable {
  public static final int MIN_VALUE = -999999999;
  public static final int MAX_VALUE = 999999999;
  private Year(int year) {}
  public static Year now();
  public static Year from(java.time.temporal.TemporalAccessor temporal);
  public static Year parse(CharSequence text);
  public static Year parse(CharSequence text, java.time.format.DateTimeFormatter formatter);
  public static Year of(int year);
  public static boolean isLeap(long year);
  public int getValue();
  public boolean isLeap();
  public int length();
  public LocalDate atDay(int day);
  public YearMonth atMonth(int month);
  public YearMonth atMonth(Month month);
  public Year plus(java.time.temporal.TemporalAmount amount);
  public Year minus(java.time.temporal.TemporalAmount amount);
  public Year plus(long amount, java.time.temporal.TemporalUnit unit);
  public Year minus(long amount, java.time.temporal.TemporalUnit unit);
  public Year with(java.time.temporal.TemporalAdjuster adjuster);
  public Year with(java.time.temporal.TemporalField field, long value);
  public long until(java.time.temporal.Temporal end, java.time.temporal.TemporalUnit unit);
  public int get(java.time.temporal.TemporalField field);
  public long getLong(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalUnit unit);
  public java.time.temporal.Temporal adjustInto(java.time.temporal.Temporal temporal);
  public Year plusYears(long amount);
  public Year minusYears(long amount);
  public String format(java.time.format.DateTimeFormatter formatter);
  public boolean isBefore(Year other);
  public boolean isAfter(Year other);
  public int compareTo(Year other);
}
public final class YearMonth implements java.time.temporal.Temporal, java.time.temporal.TemporalAdjuster, Comparable<YearMonth>, java.io.Serializable {
  private YearMonth(int year, int month) {}
  public static YearMonth now();
  public static YearMonth from(java.time.temporal.TemporalAccessor temporal);
  public static YearMonth parse(CharSequence text);
  public static YearMonth parse(CharSequence text, java.time.format.DateTimeFormatter formatter);
  public static YearMonth of(int year, int month);
  public static YearMonth of(int year, Month month);
  public int getYear();
  public int getMonthValue();
  public Month getMonth();
  public boolean isLeapYear();
  public int lengthOfMonth();
  public int lengthOfYear();
  public boolean isValidDay(int day);
  public LocalDate atDay(int day);
  public LocalDate atEndOfMonth();
  public YearMonth plus(java.time.temporal.TemporalAmount amount);
  public YearMonth minus(java.time.temporal.TemporalAmount amount);
  public YearMonth plus(long amount, java.time.temporal.TemporalUnit unit);
  public YearMonth minus(long amount, java.time.temporal.TemporalUnit unit);
  public YearMonth with(java.time.temporal.TemporalAdjuster adjuster);
  public YearMonth with(java.time.temporal.TemporalField field, long value);
  public long until(java.time.temporal.Temporal end, java.time.temporal.TemporalUnit unit);
  public int get(java.time.temporal.TemporalField field);
  public long getLong(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalUnit unit);
  public java.time.temporal.Temporal adjustInto(java.time.temporal.Temporal temporal);
  public YearMonth plusYears(long amount);
  public YearMonth plusMonths(long amount);
  public YearMonth minusYears(long amount);
  public YearMonth minusMonths(long amount);
  public YearMonth withYear(int value);
  public YearMonth withMonth(int value);
  public String format(java.time.format.DateTimeFormatter formatter);
  public boolean isBefore(YearMonth other);
  public boolean isAfter(YearMonth other);
  public int compareTo(YearMonth other);
}
${libraryEnum('DayOfWeek', ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'], `  public static DayOfWeek of(int n);
  public static DayOfWeek from(java.time.temporal.TemporalAccessor temporal);
  public int getValue();
  public DayOfWeek plus(long days);
  public DayOfWeek minus(long days);
  public String getDisplayName(java.time.format.TextStyle style, java.util.Locale locale);
  public int get(java.time.temporal.TemporalField field);
  public long getLong(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalField field);
  public java.time.temporal.Temporal adjustInto(java.time.temporal.Temporal temporal);`, 'java.time.temporal.TemporalAccessor, java.time.temporal.TemporalAdjuster')}
${libraryEnum('Month', ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'], `  public static Month of(int n);
  public static Month from(java.time.temporal.TemporalAccessor temporal);
  public int getValue();
  public Month plus(long months);
  public Month minus(long months);
  public int length(boolean leapYear);
  public int minLength();
  public int maxLength();
  public int firstDayOfYear(boolean leapYear);
  public Month firstMonthOfQuarter();
  public String getDisplayName(java.time.format.TextStyle style, java.util.Locale locale);
  public int get(java.time.temporal.TemporalField field);
  public long getLong(java.time.temporal.TemporalField field);
  public boolean isSupported(java.time.temporal.TemporalField field);
  public java.time.temporal.Temporal adjustInto(java.time.temporal.Temporal temporal);`, 'java.time.temporal.TemporalAccessor, java.time.temporal.TemporalAdjuster')}
`;

const JAVA_TIME_CHRONO = `
public interface ChronoLocalDate extends java.time.temporal.Temporal, java.time.temporal.TemporalAdjuster, Comparable<ChronoLocalDate> {
  boolean isBefore(ChronoLocalDate other);
  boolean isAfter(ChronoLocalDate other);
  boolean isEqual(ChronoLocalDate other);
  boolean isLeapYear();
  int lengthOfMonth();
  int lengthOfYear();
  long toEpochDay();
  String format(java.time.format.DateTimeFormatter formatter);
}
public interface ChronoLocalDateTime<D extends ChronoLocalDate> extends java.time.temporal.Temporal, java.time.temporal.TemporalAdjuster, Comparable<ChronoLocalDateTime<?>> {
  D toLocalDate();
  java.time.LocalTime toLocalTime();
  boolean isBefore(ChronoLocalDateTime<?> other);
  boolean isAfter(ChronoLocalDateTime<?> other);
  boolean isEqual(ChronoLocalDateTime<?> other);
  String format(java.time.format.DateTimeFormatter formatter);
}
public interface ChronoPeriod extends java.time.temporal.TemporalAmount {
  boolean isZero();
  boolean isNegative();
  ChronoPeriod plus(java.time.temporal.TemporalAmount other);
  ChronoPeriod minus(java.time.temporal.TemporalAmount other);
  ChronoPeriod multipliedBy(int n);
  ChronoPeriod negated();
  ChronoPeriod normalized();
}
`;

const JAVA_TIME_TEMPORAL = `
public interface TemporalAccessor {
  boolean isSupported(TemporalField field);
  int get(TemporalField field);
  long getLong(TemporalField field);
}
public interface Temporal extends TemporalAccessor {
  boolean isSupported(TemporalUnit unit);
  Temporal plus(long amount, TemporalUnit unit);
  Temporal minus(long amount, TemporalUnit unit);
  Temporal plus(TemporalAmount amount);
  Temporal minus(TemporalAmount amount);
  Temporal with(TemporalAdjuster adjuster);
  Temporal with(TemporalField field, long value);
  long until(Temporal end, TemporalUnit unit);
}
@FunctionalInterface
public interface TemporalAdjuster {
  Temporal adjustInto(Temporal temporal);
}
public interface TemporalAmount {
  Temporal addTo(Temporal temporal);
  Temporal subtractFrom(Temporal temporal);
}
public interface TemporalUnit {
  java.time.Duration getDuration();
  boolean isDateBased();
  boolean isTimeBased();
  boolean isDurationEstimated();
  long between(Temporal start, Temporal end);
}
public interface TemporalField {
  boolean isDateBased();
  boolean isTimeBased();
}
${libraryEnum('ChronoUnit', ['NANOS', 'MICROS', 'MILLIS', 'SECONDS', 'MINUTES', 'HOURS', 'HALF_DAYS', 'DAYS', 'WEEKS', 'MONTHS', 'YEARS', 'DECADES', 'CENTURIES', 'MILLENNIA', 'ERAS', 'FOREVER'], `  public java.time.Duration getDuration();
  public boolean isDateBased();
  public boolean isTimeBased();
  public boolean isDurationEstimated();
  public long between(Temporal start, Temporal end);`, 'TemporalUnit')}
${libraryEnum('ChronoField', ['NANO_OF_SECOND', 'NANO_OF_DAY', 'MICRO_OF_SECOND', 'MICRO_OF_DAY', 'MILLI_OF_SECOND', 'MILLI_OF_DAY', 'SECOND_OF_MINUTE', 'SECOND_OF_DAY', 'MINUTE_OF_HOUR', 'MINUTE_OF_DAY', 'HOUR_OF_AMPM', 'CLOCK_HOUR_OF_AMPM', 'HOUR_OF_DAY', 'CLOCK_HOUR_OF_DAY', 'AMPM_OF_DAY', 'DAY_OF_WEEK', 'ALIGNED_DAY_OF_WEEK_IN_MONTH', 'ALIGNED_DAY_OF_WEEK_IN_YEAR', 'DAY_OF_MONTH', 'DAY_OF_YEAR', 'EPOCH_DAY', 'ALIGNED_WEEK_OF_MONTH', 'ALIGNED_WEEK_OF_YEAR', 'MONTH_OF_YEAR', 'PROLEPTIC_MONTH', 'YEAR_OF_ERA', 'YEAR', 'ERA', 'INSTANT_SECONDS', 'OFFSET_SECONDS'], `  public boolean isDateBased();
  public boolean isTimeBased();
  public long checkValidValue(long value);
  public int checkValidIntValue(long value);`, 'TemporalField')}
public final class TemporalAdjusters {
  private TemporalAdjusters() {}
  public static TemporalAdjuster firstDayOfMonth();
  public static TemporalAdjuster lastDayOfMonth();
  public static TemporalAdjuster firstDayOfNextMonth();
  public static TemporalAdjuster firstDayOfYear();
  public static TemporalAdjuster lastDayOfYear();
  public static TemporalAdjuster firstDayOfNextYear();
  public static TemporalAdjuster firstInMonth(java.time.DayOfWeek day);
  public static TemporalAdjuster lastInMonth(java.time.DayOfWeek day);
  public static TemporalAdjuster dayOfWeekInMonth(int n, java.time.DayOfWeek day);
  public static TemporalAdjuster next(java.time.DayOfWeek day);
  public static TemporalAdjuster nextOrSame(java.time.DayOfWeek day);
  public static TemporalAdjuster previous(java.time.DayOfWeek day);
  public static TemporalAdjuster previousOrSame(java.time.DayOfWeek day);
  public static TemporalAdjuster ofDateAdjuster(java.util.function.UnaryOperator<java.time.LocalDate> adjuster);
}
`;

const JAVA_TIME_FORMAT = `
${libraryEnum('TextStyle', ['FULL', 'FULL_STANDALONE', 'SHORT', 'SHORT_STANDALONE', 'NARROW', 'NARROW_STANDALONE'])}
${libraryEnum('FormatStyle', ['FULL', 'LONG', 'MEDIUM', 'SHORT'])}
${libraryEnum('ResolverStyle', ['STRICT', 'SMART', 'LENIENT'])}
public final class DateTimeFormatter {
  public static final DateTimeFormatter ISO_LOCAL_DATE;
  public static final DateTimeFormatter ISO_LOCAL_TIME;
  public static final DateTimeFormatter ISO_LOCAL_DATE_TIME;
  public static final DateTimeFormatter ISO_DATE;
  public static final DateTimeFormatter ISO_TIME;
  public static final DateTimeFormatter ISO_DATE_TIME;
  public static final DateTimeFormatter BASIC_ISO_DATE;
  public static final DateTimeFormatter ISO_ORDINAL_DATE;
  private DateTimeFormatter() {}
  public static DateTimeFormatter ofPattern(String pattern);
  public static DateTimeFormatter ofPattern(String pattern, java.util.Locale locale);
  public static DateTimeFormatter ofLocalizedDate(FormatStyle style);
  public static DateTimeFormatter ofLocalizedTime(FormatStyle style);
  public static DateTimeFormatter ofLocalizedDateTime(FormatStyle style);
  public static DateTimeFormatter ofLocalizedDateTime(FormatStyle date, FormatStyle time);
  public DateTimeFormatter withLocale(java.util.Locale locale);
  public DateTimeFormatter withResolverStyle(ResolverStyle style);
  public String format(java.time.temporal.TemporalAccessor temporal);
}
`;

/** An enum of the library's: its constants, values() and valueOf(), which registry.ts gives every one, and its own members. */
function libraryEnum(name: string, constants: readonly string[], members = '', interfaces = ''): string {
  return `public enum ${name}${interfaces ? ` implements ${interfaces}` : ''} {
  ${constants.join(', ')};
  public static ${name}[] values();
  public static ${name} valueOf(String name);
${members}
}`;
}

function atomicMethods(type: string): string {
  return `  public final ${type} get();
  public final void set(${type} value);
  public final void lazySet(${type} value);
  public final ${type} getAndSet(${type} value);
  public final boolean compareAndSet(${type} expected, ${type} value);
  public final ${type} compareAndExchange(${type} expected, ${type} value);`;
}

const JAVA_NIO_CHARSET = `
public abstract class Charset implements Comparable<Charset> {
  public static Charset defaultCharset();
  public static Charset forName(String name);
  public final String name();
  public String displayName();
  public final int compareTo(Charset other);
}
public final class StandardCharsets {
  public static final Charset US_ASCII;
  public static final Charset ISO_8859_1;
  public static final Charset UTF_8;
  public static final Charset UTF_16;
  public static final Charset UTF_16BE;
  public static final Charset UTF_16LE;
}
`;

/** The methods StringWriter and PrintWriter have without Writer's IOException (#118). */
function quietWriter(name: string): string {
  return `  public void write(int c);
  public void write(char[] chars);
  public void write(char[] chars, int off, int len);
  public void write(String text);
  public void write(String text, int off, int len);
  public ${name} append(CharSequence text);
  public ${name} append(CharSequence text, int start, int end);
  public ${name} append(char c);
  public void flush();`;
}

/** IntSummaryStatistics and its kin (#118). */
function statistics(name: string, type: string, sum: string): string {
  return `public class ${name}SummaryStatistics implements ${name}Consumer {
  public ${name}SummaryStatistics() {}
  public void accept(${type} value);
  public void combine(${name}SummaryStatistics other);
  public final long getCount();
  public final ${sum} getSum();
  public final ${type} getMin();
  public final ${type} getMax();
  public final double getAverage();
}`;
}

/** What every kind of stream has besides its stages (sequential streams only: parallel() changes nothing a program can see here). */
function anyStream(stream: string, element: string): string {
  return `  ${stream} parallel();
  ${stream} sequential();
  ${stream} unordered();
  ${stream} onClose(Runnable action);
  boolean isParallel();
  Iterator<${element}> iterator();
  void close();`;
}

/** IntStream, LongStream and DoubleStream. */
function primitiveStream(name: string, type: string, sum: string): string {
  const box = name === 'Int' ? 'Integer' : name;
  const others = ['Int', 'Long', 'Double'].filter(o => o !== name)
    .map(o => `  ${o}Stream mapTo${o}(${name}To${o}Function f);`).join('\n');
  return `public interface ${name}Stream {
  ${name}Stream filter(${name}Predicate p);
  ${name}Stream map(${name}UnaryOperator f);
  <U> Stream<U> mapToObj(${name}Function<? extends U> f);
${others}
${name === 'Int' ? '  LongStream asLongStream();\n' : ''}${name === 'Double' ? '' : '  DoubleStream asDoubleStream();\n'}  ${name}Stream flatMap(${name}Function<? extends ${name}Stream> f);
  Stream<${box}> boxed();
  ${name}Stream distinct();
  ${name}Stream sorted();
  ${name}Stream peek(${name}Consumer action);
  ${name}Stream limit(long n);
  ${name}Stream skip(long n);
  void forEach(${name}Consumer action);
  void forEachOrdered(${name}Consumer action);
  ${sum} sum();
  long count();
  Optional${name} min();
  Optional${name} max();
  OptionalDouble average();
  ${name}SummaryStatistics summaryStatistics();
  ${type} reduce(${type} identity, ${name}BinaryOperator op);
  Optional${name} reduce(${name}BinaryOperator op);
  <R> R collect(Supplier<R> supplier, Obj${name}Consumer<R> accumulator, BiConsumer<R, R> combiner);
  boolean anyMatch(${name}Predicate p);
  boolean allMatch(${name}Predicate p);
  boolean noneMatch(${name}Predicate p);
  Optional${name} findFirst();
  Optional${name} findAny();
  ${type}[] toArray();
  ${name}Stream takeWhile(${name}Predicate p);
  ${name}Stream dropWhile(${name}Predicate p);
${anyStream(`${name}Stream`, box)}
${name === 'Double' ? '' : `  static ${name}Stream range(${type} from, ${type} to);\n  static ${name}Stream rangeClosed(${type} from, ${type} to);\n`}  static ${name}Stream of(${type}... values);
  static ${name}Stream empty();
  static ${name}Stream iterate(${type} seed, ${name}UnaryOperator f);
  static ${name}Stream iterate(${type} seed, ${name}Predicate hasNext, ${name}UnaryOperator next);
  static ${name}Stream generate(${name}Supplier s);
  static ${name}Stream concat(${name}Stream a, ${name}Stream b);
}`;
}

const JAVA_UTIL = `
public interface Iterator<E> {
  boolean hasNext();
  E next();
  default void remove() {}
  default void forEachRemaining(Consumer<? super E> action) {}
}
public interface Spliterator<T> {
  boolean tryAdvance(Consumer<? super T> action);
  default void forEachRemaining(Consumer<? super T> action) {}
  long estimateSize();
}
public interface ListIterator<E> extends Iterator<E> {
  boolean hasPrevious();
  E previous();
  int nextIndex();
  int previousIndex();
  void remove();
  void set(E e);
  void add(E e);
}
public interface Enumeration<E> {
  boolean hasMoreElements();
  E nextElement();
  default Iterator<E> asIterator() {}
}
public interface Comparator<T> {
  int compare(T a, T b);
  default Comparator<T> reversed() {}
  default Comparator<T> thenComparing(Comparator<? super T> other) {}
  default <U extends Comparable<? super U>> Comparator<T> thenComparing(Function<? super T, ? extends U> key) {}
  default <U> Comparator<T> thenComparing(Function<? super T, ? extends U> key, Comparator<? super U> cmp) {}
  default Comparator<T> thenComparingInt(ToIntFunction<? super T> key) {}
  default Comparator<T> thenComparingLong(ToLongFunction<? super T> key) {}
  default Comparator<T> thenComparingDouble(ToDoubleFunction<? super T> key) {}
  static <T extends Comparable<? super T>> Comparator<T> naturalOrder();
  static <T extends Comparable<? super T>> Comparator<T> reverseOrder();
  static <T, U extends Comparable<? super U>> Comparator<T> comparing(Function<? super T, ? extends U> key);
  static <T, U> Comparator<T> comparing(Function<? super T, ? extends U> key, Comparator<? super U> cmp);
  static <T> Comparator<T> comparingInt(ToIntFunction<? super T> key);
  static <T> Comparator<T> comparingLong(ToLongFunction<? super T> key);
  static <T> Comparator<T> comparingDouble(ToDoubleFunction<? super T> key);
  static <T> Comparator<T> nullsFirst(Comparator<? super T> c);
  static <T> Comparator<T> nullsLast(Comparator<? super T> c);
}
public final class Optional<T> {
  public static <T> Optional<T> of(T value);
  public static <T> Optional<T> ofNullable(T value);
  public static <T> Optional<T> empty();
  public T get();
  public boolean isPresent();
  public boolean isEmpty();
  public T orElse(T other);
  public T orElseGet(Supplier<? extends T> supplier);
  public T orElseThrow();
  public <X extends Throwable> T orElseThrow(Supplier<? extends X> exceptionSupplier) throws X;
  public void ifPresent(Consumer<? super T> action);
  public <U> Optional<U> map(Function<? super T, ? extends U> f);
  public Optional<T> filter(Predicate<? super T> p);
  public void ifPresentOrElse(Consumer<? super T> action, Runnable emptyAction);
  public Optional<T> or(Supplier<? extends Optional<? extends T>> supplier);
  public <U> Optional<U> flatMap(Function<? super T, ? extends Optional<? extends U>> f);
  public java.util.stream.Stream<T> stream();
}
public final class OptionalInt {
  public static OptionalInt of(int value);
  public static OptionalInt empty();
  public int getAsInt();
  public boolean isPresent();
  public boolean isEmpty();
  public int orElse(int other);
  public int orElseThrow();
  public int orElseGet(IntSupplier supplier);
  public java.util.stream.IntStream stream();
  public <X extends Throwable> int orElseThrow(Supplier<? extends X> exceptionSupplier) throws X;
  public void ifPresent(IntConsumer action);
  public void ifPresentOrElse(IntConsumer action, Runnable emptyAction);
}
public final class OptionalLong {
  public static OptionalLong of(long value);
  public static OptionalLong empty();
  public long getAsLong();
  public boolean isPresent();
  public boolean isEmpty();
  public long orElse(long other);
  public long orElseThrow();
  public long orElseGet(LongSupplier supplier);
  public java.util.stream.LongStream stream();
  public <X extends Throwable> long orElseThrow(Supplier<? extends X> exceptionSupplier) throws X;
  public void ifPresent(LongConsumer action);
  public void ifPresentOrElse(LongConsumer action, Runnable emptyAction);
}
public final class OptionalDouble {
  public static OptionalDouble of(double value);
  public static OptionalDouble empty();
  public double getAsDouble();
  public boolean isPresent();
  public boolean isEmpty();
  public double orElse(double other);
  public double orElseThrow();
  public double orElseGet(DoubleSupplier supplier);
  public java.util.stream.DoubleStream stream();
  public <X extends Throwable> double orElseThrow(Supplier<? extends X> exceptionSupplier) throws X;
  public void ifPresent(DoubleConsumer action);
  public void ifPresentOrElse(DoubleConsumer action, Runnable emptyAction);
}
public interface Collection<E> extends Iterable<E> {
  default <T> T[] toArray(IntFunction<T[]> generator) {}
  default boolean removeIf(Predicate<? super E> filter) {}
  default java.util.stream.Stream<E> stream() {}
  default java.util.stream.Stream<E> parallelStream() {}
  int size();
  boolean isEmpty();
  boolean contains(Object o);
  Iterator<E> iterator();
  Object[] toArray();
  <T> T[] toArray(T[] a);
  boolean add(E e);
  boolean remove(Object o);
  boolean containsAll(Collection<?> c);
  boolean addAll(Collection<? extends E> c);
  boolean removeAll(Collection<?> c);
  boolean retainAll(Collection<?> c);
  void clear();
}
public interface List<E> extends Collection<E> {
  default void sort(Comparator<? super E> c) {}
  default void replaceAll(UnaryOperator<E> op) {}
  default E getFirst() {}
  default E getLast() {}
  default E removeFirst() {}
  default E removeLast() {}
  default void addFirst(E e) {}
  default void addLast(E e) {}
  default List<E> reversed() {}
${elementsOf('List')}
  static <E> List<E> of(E... elements);
  static <E> List<E> copyOf(Collection<? extends E> c);
  boolean addAll(int index, Collection<? extends E> c);
  E get(int index);
  E set(int index, E e);
  void add(int index, E e);
  E remove(int index);
  int indexOf(Object o);
  int lastIndexOf(Object o);
  ListIterator<E> listIterator();
  ListIterator<E> listIterator(int index);
  List<E> subList(int from, int to);
}
public class ArrayList<E> implements List<E> {
  public Object clone();
  private int size;
  public ArrayList() {}
  public ArrayList(int capacity) {}
  public ArrayList(Collection<? extends E> c) {}
  public void ensureCapacity(int capacity);
  public void trimToSize();
}
public class Vector<E> implements List<E> {
  public Object clone();
  public Vector() {}
  public Vector(int capacity) {}
  public Vector(Collection<? extends E> c) {}
  public E elementAt(int index);
  public E firstElement();
  public E lastElement();
  public void addElement(E e);
  public void insertElementAt(E e, int index);
  public int capacity();
  public void ensureCapacity(int minCapacity);
  public void trimToSize();
  public void removeElementAt(int index);
  public void setElementAt(E e, int index);
  public void removeAllElements();
  public boolean removeElement(Object o);
  public Enumeration<E> elements();
  public void copyInto(Object[] a);
  public void setSize(int size);
}
public class Stack<E> extends Vector<E> {
  public Stack() {}
  public E push(E e);
  public E pop();
  public E peek();
  public boolean empty();
  public int search(Object o);
}
public interface Queue<E> extends Collection<E> {
  boolean offer(E e);
  E remove();
  E poll();
  E element();
  E peek();
}
public interface Deque<E> extends Queue<E> {
  void addFirst(E e);
  void addLast(E e);
  boolean offerFirst(E e);
  boolean offerLast(E e);
  E removeFirst();
  E removeLast();
  E pollFirst();
  E pollLast();
  E getFirst();
  E getLast();
  E peekFirst();
  E peekLast();
  boolean removeFirstOccurrence(Object o);
  boolean removeLastOccurrence(Object o);
  default Deque<E> reversed() {}
  void push(E e);
  E pop();
  Iterator<E> descendingIterator();
}
public class LinkedList<E> implements List<E>, Deque<E> {
  public Object clone();
  int size;
  public LinkedList() {}
  public LinkedList(Collection<? extends E> c) {}
  public LinkedList<E> reversed();
}
public class ArrayDeque<E> implements Deque<E> {
  public ArrayDeque<E> clone();
  public ArrayDeque() {}
  public ArrayDeque(int capacity) {}
  public ArrayDeque(Collection<? extends E> c) {}
}
public class PriorityQueue<E> implements Queue<E> {
  int size;
  public PriorityQueue() {}
  public PriorityQueue(int capacity) {}
  public PriorityQueue(Comparator<? super E> c) {}
  public PriorityQueue(int capacity, Comparator<? super E> c) {}
  public PriorityQueue(Collection<? extends E> c) {}
  public Comparator<? super E> comparator();
}
public interface Set<E> extends Collection<E> {
${elementsOf('Set')}
  static <E> Set<E> of(E... elements);
  static <E> Set<E> copyOf(Collection<? extends E> c);
}
public interface SortedSet<E> extends Set<E> {
  E first();
  E last();
  SortedSet<E> headSet(E to);
  SortedSet<E> tailSet(E from);
  SortedSet<E> subSet(E from, E to);
  Comparator<? super E> comparator();
  default E getFirst() {}
  default E getLast() {}
  default E removeFirst() {}
  default E removeLast() {}
  default void addFirst(E e) {}
  default void addLast(E e) {}
  default SortedSet<E> reversed() {}
}
public interface NavigableSet<E> extends SortedSet<E> {
  E floor(E e);
  E ceiling(E e);
  E higher(E e);
  E lower(E e);
  E pollFirst();
  E pollLast();
  NavigableSet<E> headSet(E to, boolean inclusive);
  NavigableSet<E> tailSet(E from, boolean inclusive);
  NavigableSet<E> subSet(E from, boolean fromInclusive, E to, boolean toInclusive);
  NavigableSet<E> descendingSet();
  Iterator<E> descendingIterator();
  default NavigableSet<E> reversed() {}
}
public class HashSet<E> implements Set<E> {
  public Object clone();
  public HashSet() {}
  public HashSet(int capacity) {}
  public HashSet(int capacity, float loadFactor) {}
  public HashSet(Collection<? extends E> c) {}
}
public class LinkedHashSet<E> extends HashSet<E> {
  public LinkedHashSet() {}
  public LinkedHashSet(int capacity) {}
  public LinkedHashSet(int capacity, float loadFactor) {}
  public LinkedHashSet(Collection<? extends E> c) {}
  public E getFirst();
  public E getLast();
  public E removeFirst();
  public E removeLast();
  public void addFirst(E e);
  public void addLast(E e);
  public LinkedHashSet<E> reversed();
}
public class TreeSet<E> implements NavigableSet<E> {
  public Object clone();
  public TreeSet() {}
  public TreeSet(Comparator<? super E> c) {}
  public TreeSet(Collection<? extends E> c) {}
}
public interface Map<K, V> {
  int size();
  boolean isEmpty();
  boolean containsKey(Object key);
  boolean containsValue(Object value);
  V get(Object key);
  V put(K key, V value);
  V remove(Object key);
  default boolean remove(Object key, Object value) {}
  void putAll(Map<? extends K, ? extends V> m);
  void clear();
  Set<K> keySet();
  Collection<V> values();
  Set<Map.Entry<K, V>> entrySet();
  default V getOrDefault(Object key, V defaultValue) {}
  default V putIfAbsent(K key, V value) {}
  default V replace(K key, V value) {}
  default boolean replace(K key, V oldValue, V newValue) {}
  default void forEach(BiConsumer<? super K, ? super V> action) {}
  default V computeIfAbsent(K key, Function<? super K, ? extends V> f) {}
  default V computeIfPresent(K key, BiFunction<? super K, ? super V, ? extends V> f) {}
  default V compute(K key, BiFunction<? super K, ? super V, ? extends V> f) {}
  default V merge(K key, V value, BiFunction<? super V, ? super V, ? extends V> f) {}
  default void replaceAll(BiFunction<? super K, ? super V, ? extends V> f) {}
${mapOf}
  static <K, V> Map.Entry<K, V> entry(K k, V v);
  static <K, V> Map<K, V> copyOf(Map<? extends K, ? extends V> m);
  static <K, V> Map<K, V> ofEntries(Map.Entry<? extends K, ? extends V>... entries);
  interface Entry<K, V> {
    K getKey();
    V getValue();
    V setValue(V value);
    static <K extends Comparable<? super K>, V> Comparator<Map.Entry<K, V>> comparingByKey();
    static <K, V extends Comparable<? super V>> Comparator<Map.Entry<K, V>> comparingByValue();
    static <K, V> Comparator<Map.Entry<K, V>> comparingByKey(Comparator<? super K> cmp);
    static <K, V> Comparator<Map.Entry<K, V>> comparingByValue(Comparator<? super V> cmp);
  }
}
public interface SortedMap<K, V> extends Map<K, V> {
  K firstKey();
  K lastKey();
  SortedMap<K, V> headMap(K to);
  SortedMap<K, V> tailMap(K from);
  SortedMap<K, V> subMap(K from, K to);
  Comparator<? super K> comparator();
  default Map.Entry<K, V> firstEntry() {}
  default Map.Entry<K, V> lastEntry() {}
  default Map.Entry<K, V> pollFirstEntry() {}
  default Map.Entry<K, V> pollLastEntry() {}
  default V putFirst(K key, V value) {}
  default V putLast(K key, V value) {}
  default SortedMap<K, V> reversed() {}
}
public interface NavigableMap<K, V> extends SortedMap<K, V> {
  Map.Entry<K, V> firstEntry();
  Map.Entry<K, V> lastEntry();
  Map.Entry<K, V> pollFirstEntry();
  Map.Entry<K, V> pollLastEntry();
  K floorKey(K key);
  K ceilingKey(K key);
  K higherKey(K key);
  K lowerKey(K key);
  Map.Entry<K, V> floorEntry(K key);
  Map.Entry<K, V> ceilingEntry(K key);
  Map.Entry<K, V> higherEntry(K key);
  Map.Entry<K, V> lowerEntry(K key);
  NavigableMap<K, V> headMap(K to, boolean inclusive);
  NavigableMap<K, V> tailMap(K from, boolean inclusive);
  NavigableMap<K, V> subMap(K from, boolean fromInclusive, K to, boolean toInclusive);
  NavigableMap<K, V> descendingMap();
  NavigableSet<K> descendingKeySet();
  NavigableSet<K> navigableKeySet();
  default NavigableMap<K, V> reversed() {}
}
public class HashMap<K, V> implements Map<K, V> {
  public Object clone();
  int size;
  public HashMap() {}
  public HashMap(int capacity) {}
  public HashMap(int capacity, float loadFactor) {}
  public HashMap(Map<? extends K, ? extends V> m) {}
}
public class LinkedHashMap<K, V> extends HashMap<K, V> {
  public LinkedHashMap() {}
  public LinkedHashMap(int capacity) {}
  public LinkedHashMap(int capacity, float loadFactor) {}
  public LinkedHashMap(int capacity, float loadFactor, boolean accessOrder) {}
  public LinkedHashMap(Map<? extends K, ? extends V> m) {}
  public Map.Entry<K, V> firstEntry();
  public Map.Entry<K, V> lastEntry();
  public Map.Entry<K, V> pollFirstEntry();
  public Map.Entry<K, V> pollLastEntry();
  public V putFirst(K key, V value);
  public V putLast(K key, V value);
  public LinkedHashMap<K, V> reversed();
  protected boolean removeEldestEntry(Map.Entry<K, V> eldest);
}
public class TreeMap<K, V> implements NavigableMap<K, V> {
  public Object clone();
  private int size;
  public TreeMap() {}
  public TreeMap(Comparator<? super K> c) {}
  public TreeMap(Map<? extends K, ? extends V> m) {}
}
public class Hashtable<K, V> implements Map<K, V> {
  public Object clone();
  public Hashtable() {}
  public Hashtable(int capacity) {}
  public Hashtable(int capacity, float loadFactor) {}
  public Hashtable(Map<? extends K, ? extends V> m) {}
  public Enumeration<K> keys();
  public Enumeration<V> elements();
  public boolean contains(Object value);
}
public class EnumMap<K extends Enum<K>, V> implements Map<K, V> {
  public EnumMap<K, V> clone();
  public EnumMap(Class<K> keyType) {}
  public EnumMap(Map<K, ? extends V> m) {}
}
public abstract class EnumSet<E extends Enum<E>> implements Set<E> {
  private EnumSet() {}
  public EnumSet<E> clone();
  public static <E extends Enum<E>> EnumSet<E> noneOf(Class<E> type);
  public static <E extends Enum<E>> EnumSet<E> allOf(Class<E> type);
  public static <E extends Enum<E>> EnumSet<E> of(E first, E... rest);
  public static <E extends Enum<E>> EnumSet<E> range(E from, E to);
  public static <E extends Enum<E>> EnumSet<E> copyOf(Collection<E> c);
  public static <E extends Enum<E>> EnumSet<E> complementOf(EnumSet<E> s);
}
public abstract class AbstractMap<K, V> implements Map<K, V> {
  protected AbstractMap() {}
  public static class SimpleEntry<K, V> implements Map.Entry<K, V> {
    public SimpleEntry(K key, V value) {}
    public SimpleEntry(Map.Entry<? extends K, ? extends V> entry) {}
    public K getKey();
    public V getValue();
    public V setValue(V value);
  }
  public static class SimpleImmutableEntry<K, V> implements Map.Entry<K, V> {
    public SimpleImmutableEntry(K key, V value) {}
    public SimpleImmutableEntry(Map.Entry<? extends K, ? extends V> entry) {}
    public K getKey();
    public V getValue();
    public V setValue(V value);
  }
}
${statistics('Int', 'int', 'long')}
${statistics('Long', 'long', 'long')}
${statistics('Double', 'double', 'double')}
public final class StringJoiner {
  public StringJoiner(CharSequence delimiter) {}
  public StringJoiner(CharSequence delimiter, CharSequence prefix, CharSequence suffix) {}
  public StringJoiner add(CharSequence s);
  public StringJoiner setEmptyValue(CharSequence s);
  public StringJoiner merge(StringJoiner other);
  public int length();
}
public class BitSet implements Cloneable, java.io.Serializable {
  public BitSet() {}
  public BitSet(int nbits) {}
  public static BitSet valueOf(long[] longs);
  public static BitSet valueOf(byte[] bytes);
  public void set(int bitIndex);
  public void set(int bitIndex, boolean value);
  public void set(int fromIndex, int toIndex);
  public void set(int fromIndex, int toIndex, boolean value);
  public void clear();
  public void clear(int bitIndex);
  public void clear(int fromIndex, int toIndex);
  public void flip(int bitIndex);
  public void flip(int fromIndex, int toIndex);
  public boolean get(int bitIndex);
  public BitSet get(int fromIndex, int toIndex);
  public int nextSetBit(int fromIndex);
  public int nextClearBit(int fromIndex);
  public int previousSetBit(int fromIndex);
  public int previousClearBit(int fromIndex);
  public int length();
  public int size();
  public int cardinality();
  public boolean isEmpty();
  public boolean intersects(BitSet set);
  public void and(BitSet set);
  public void or(BitSet set);
  public void xor(BitSet set);
  public void andNot(BitSet set);
  public long[] toLongArray();
  public byte[] toByteArray();
  public IntStream stream();
  public Object clone();
}
public final class Arrays {
  private Arrays() {}
  public static String toString($any a);
  public static String deepToString(Object[] a);
  public static int hashCode($any a);
  public static void sort($any a);
  public static void sort($any a, int from, int to);
  public static <T> void sort(T[] a, Comparator<? super T> c);
  public static <T> void sort(T[] a, int from, int to, Comparator<? super T> c);
  public static void fill($any a, $any value);
  public static void fill($any a, int from, int to, $any value);
${arrayCopies}
  public static boolean equals($any a, $any b);
  public static boolean deepEquals(Object[] a, Object[] b);
  public static int binarySearch($any a, $any key);
  public static int binarySearch($any a, int from, int to, $any key);
  public static <T> int binarySearch(T[] a, T key, Comparator<? super T> c);
  public static <T> List<T> asList(T... a);
  public static <T> java.util.stream.Stream<T> stream(T[] a);
  public static java.util.stream.IntStream stream(int[] a);
  public static java.util.stream.DoubleStream stream(double[] a);
  public static <T> java.util.stream.Stream<T> stream(T[] a, int from, int to);
  public static java.util.stream.IntStream stream(int[] a, int from, int to);
  public static java.util.stream.DoubleStream stream(double[] a, int from, int to);
  public static java.util.stream.LongStream stream(long[] a);
  public static java.util.stream.LongStream stream(long[] a, int from, int to);
  public static void setAll(int[] a, IntUnaryOperator f);
  public static void setAll(long[] a, IntToLongFunction f);
  public static void setAll(double[] a, IntToDoubleFunction f);
  public static <T> void setAll(T[] a, IntFunction<? extends T> f);
  public static void parallelPrefix(int[] a, IntBinaryOperator op);
  public static void parallelPrefix(long[] a, LongBinaryOperator op);
  public static void parallelPrefix(double[] a, DoubleBinaryOperator op);
  public static <T> void parallelPrefix(T[] a, BinaryOperator<T> op);
  public static void parallelSort($any a);
  public static <T> void parallelSort(T[] a, Comparator<? super T> c);
  public static int compare($any a, $any b);
  public static <T> int compare(T[] a, T[] b, Comparator<? super T> c);
  public static int mismatch($any a, $any b);
  public static int deepHashCode(Object[] a);
}
public final class Collections {
  private Collections() {}
  public static <T extends Comparable<? super T>> void sort(List<T> list);
  public static <T> void sort(List<T> list, Comparator<? super T> c);
  public static <T> Comparator<T> reverseOrder();
  public static <T> Comparator<T> reverseOrder(Comparator<T> c);
  public static void reverse(List<?> list);
  public static void shuffle(List<?> list);
  public static void shuffle(List<?> list, Random random);
  public static void swap(List<?> list, int i, int j);
  public static <T> void fill(List<? super T> list, T value);
  public static void rotate(List<?> list, int distance);
  public static <T extends Comparable<? super T>> T max(Collection<? extends T> c);
  public static <T> T max(Collection<? extends T> c, Comparator<? super T> cmp);
  public static <T extends Comparable<? super T>> T min(Collection<? extends T> c);
  public static <T> T min(Collection<? extends T> c, Comparator<? super T> cmp);
  public static int frequency(Collection<?> c, Object o);
  public static boolean disjoint(Collection<?> a, Collection<?> b);
  public static <T> List<T> nCopies(int n, T value);
  public static <T> List<T> emptyList();
  public static <T> Set<T> emptySet();
  public static <K, V> Map<K, V> emptyMap();
  public static <T> List<T> singletonList(T value);
  public static <T> Set<T> singleton(T value);
  public static <K, V> Map<K, V> singletonMap(K key, V value);
  public static <T> int binarySearch(List<? extends T> list, T key);
  public static <T> int binarySearch(List<? extends T> list, T key, Comparator<? super T> c);
  public static <T> List<T> unmodifiableList(List<? extends T> list);
  public static <T> Set<T> unmodifiableSet(Set<? extends T> set);
  public static <K, V> Map<K, V> unmodifiableMap(Map<? extends K, ? extends V> map);
  public static <T> SortedSet<T> unmodifiableSortedSet(SortedSet<T> set);
  public static <T> NavigableSet<T> unmodifiableNavigableSet(NavigableSet<T> set);
  public static <K, V> SortedMap<K, V> unmodifiableSortedMap(SortedMap<K, ? extends V> map);
  public static <K, V> NavigableMap<K, V> unmodifiableNavigableMap(NavigableMap<K, ? extends V> map);
  public static <T> Collection<T> unmodifiableCollection(Collection<? extends T> c);
  public static <T> List<T> synchronizedList(List<T> list);
  public static <T> Set<T> synchronizedSet(Set<T> set);
  public static <K, V> Map<K, V> synchronizedMap(Map<K, V> map);
  public static <T> boolean addAll(Collection<? super T> c, T... elements);
  public static <T> void copy(List<? super T> dest, List<? extends T> src);
  public static <T> boolean replaceAll(List<T> list, T oldValue, T newValue);
  public static int indexOfSubList(List<?> source, List<?> target);
  public static int lastIndexOfSubList(List<?> source, List<?> target);
  public static <T> Enumeration<T> enumeration(Collection<T> c);
  public static <T> ArrayList<T> list(Enumeration<T> e);
  public static <T> Iterator<T> emptyIterator();
  public static <T> Collection<T> synchronizedCollection(Collection<T> c);
}
public final class Objects {
  private Objects() {}
  public static boolean equals(Object a, Object b);
  public static int hashCode(Object o);
  public static int hash(Object... values);
  public static boolean isNull(Object o);
  public static boolean nonNull(Object o);
  public static <T> T requireNonNull(T o);
  public static <T> T requireNonNull(T o, String message);
  public static String toString(Object o);
  public static String toString(Object o, String nullDefault);
  public static <T> T requireNonNull(T o, Supplier<String> messageSupplier);
  public static <T> T requireNonNullElse(T o, T defaultObj);
  public static <T> T requireNonNullElseGet(T o, Supplier<? extends T> supplier);
  public static int checkIndex(int index, int length);
  public static long checkIndex(long index, long length);
  public static <T> int compare(T a, T b, Comparator<? super T> c);
}
public final class Scanner implements Iterator<String>, java.io.Closeable {
  public Scanner(java.io.InputStream in) {}
  public Scanner(java.io.InputStream in, String charset) {}
  public Scanner(java.io.InputStream in, java.nio.charset.Charset charset) {}
  public Scanner(Readable source) {}
  public Scanner(String s) {}
  public String next();
  public int nextInt();
  public long nextLong();
  public short nextShort();
  public byte nextByte();
  public double nextDouble();
  public float nextFloat();
  public boolean nextBoolean();
  public String nextLine();
  public boolean hasNext();
  public boolean hasNextLine();
  public boolean hasNextInt();
  public boolean hasNextShort();
  public boolean hasNextByte();
  public boolean hasNextBoolean();
  public boolean hasNextLong();
  public boolean hasNextDouble();
  public boolean hasNextFloat();
  public Scanner useDelimiter(String pattern);
  public boolean hasNext(String pattern);
  public String next(String pattern);
  public boolean hasNext(java.util.regex.Pattern pattern);
  public String next(java.util.regex.Pattern pattern);
  public Scanner useDelimiter(java.util.regex.Pattern pattern);
  public Scanner skip(String pattern);
  public Scanner skip(java.util.regex.Pattern pattern);
  public String findInLine(String pattern);
  public String findInLine(java.util.regex.Pattern pattern);
  public String findWithinHorizon(String pattern, int horizon);
  public String findWithinHorizon(java.util.regex.Pattern pattern, int horizon);
  public void close();
}
public class StringTokenizer {
  public StringTokenizer(String str) {}
  public StringTokenizer(String str, String delim) {}
  public StringTokenizer(String str, String delim, boolean returnDelims) {}
  public boolean hasMoreTokens();
  public boolean hasMoreElements();
  public String nextToken();
  public String nextToken(String delim);
  public Object nextElement();
  public int countTokens();
}
public final class UUID implements Comparable<UUID>, java.io.Serializable {
  public UUID(long most, long least) {}
  public static UUID randomUUID();
  public static UUID nameUUIDFromBytes(byte[] name);
  public static UUID fromString(String text);
  public long getMostSignificantBits();
  public long getLeastSignificantBits();
  public int version();
  public int variant();
  public int compareTo(UUID other);
}
public final class Locale {
  public static final Locale US;
  public static final Locale UK;
  public static final Locale ENGLISH;
  public static final Locale ROOT;
  public static final Locale CANADA;
  public static Locale getDefault();
}
public class Random {
  public Random() {}
  public Random(long seed) {}
  public int nextInt();
  public int nextInt(int bound);
  public int nextInt(int origin, int bound);
  public long nextLong();
  public boolean nextBoolean();
  public double nextDouble();
  public float nextFloat();
  public double nextGaussian();
  public void setSeed(long seed);
  public void nextBytes(byte[] bytes);
  public double nextDouble(double bound);
  public double nextDouble(double origin, double bound);
  public long nextLong(long bound);
  public long nextLong(long origin, long bound);
  public java.util.stream.IntStream ints();
  public java.util.stream.IntStream ints(long size);
  public java.util.stream.IntStream ints(int origin, int bound);
  public java.util.stream.IntStream ints(long size, int origin, int bound);
  public java.util.stream.LongStream longs();
  public java.util.stream.LongStream longs(long size);
  public java.util.stream.LongStream longs(long origin, long bound);
  public java.util.stream.LongStream longs(long size, long origin, long bound);
  public java.util.stream.DoubleStream doubles();
  public java.util.stream.DoubleStream doubles(long size);
  public java.util.stream.DoubleStream doubles(double origin, double bound);
  public java.util.stream.DoubleStream doubles(long size, double origin, double bound);
}
`;

/** java.util.function: the functional interfaces lambdas and method references implement (#16). */
const JAVA_UTIL_FUNCTION = `
public interface Function<T, R> {
  R apply(T t);
  default <V> Function<T, V> andThen(Function<? super R, ? extends V> after) {}
  default <V> Function<V, R> compose(Function<? super V, ? extends T> before) {}
  static <T> Function<T, T> identity();
}
public interface BiFunction<T, U, R> {
  R apply(T t, U u);
  default <V> BiFunction<T, U, V> andThen(Function<? super R, ? extends V> after) {}
}
public interface UnaryOperator<T> extends Function<T, T> { static <T> UnaryOperator<T> identity(); }
public interface BinaryOperator<T> extends BiFunction<T, T, T> {
  static <T> BinaryOperator<T> minBy(Comparator<? super T> c);
  static <T> BinaryOperator<T> maxBy(Comparator<? super T> c);
}
public interface Consumer<T> {
  void accept(T t);
  default Consumer<T> andThen(Consumer<? super T> after) {}
}
public interface BiConsumer<T, U> {
  void accept(T t, U u);
  default BiConsumer<T, U> andThen(BiConsumer<? super T, ? super U> after) {}
}
public interface Supplier<T> { T get(); }
public interface Predicate<T> {
  boolean test(T t);
  default Predicate<T> and(Predicate<? super T> other) {}
  default Predicate<T> or(Predicate<? super T> other) {}
  default Predicate<T> negate() {}
  static <T> Predicate<T> isEqual(Object target);
  static <T> Predicate<T> not(Predicate<? super T> target);
}
public interface BiPredicate<T, U> {
  boolean test(T t, U u);
  default BiPredicate<T, U> and(BiPredicate<? super T, ? super U> other) {}
  default BiPredicate<T, U> or(BiPredicate<? super T, ? super U> other) {}
  default BiPredicate<T, U> negate() {}
}
public interface ToIntFunction<T> { int applyAsInt(T t); }
public interface ToLongFunction<T> { long applyAsLong(T t); }
public interface ToDoubleFunction<T> { double applyAsDouble(T t); }
public interface IntFunction<R> { R apply(int value); }
public interface IntPredicate {
  boolean test(int value);
  default IntPredicate and(IntPredicate other) {}
  default IntPredicate or(IntPredicate other) {}
  default IntPredicate negate() {}
}
public interface IntUnaryOperator {
  int applyAsInt(int operand);
  default IntUnaryOperator andThen(IntUnaryOperator after) {}
  default IntUnaryOperator compose(IntUnaryOperator before) {}
  static IntUnaryOperator identity();
}
public interface IntBinaryOperator { int applyAsInt(int left, int right); }
public interface IntConsumer {
  void accept(int value);
  default IntConsumer andThen(IntConsumer after) {}
}
public interface IntSupplier { int getAsInt(); }
public interface IntToDoubleFunction { double applyAsDouble(int value); }
public interface DoublePredicate {
  boolean test(double value);
  default DoublePredicate and(DoublePredicate other) {}
  default DoublePredicate or(DoublePredicate other) {}
  default DoublePredicate negate() {}
}
public interface DoubleUnaryOperator {
  double applyAsDouble(double operand);
  default DoubleUnaryOperator andThen(DoubleUnaryOperator after) {}
  default DoubleUnaryOperator compose(DoubleUnaryOperator before) {}
  static DoubleUnaryOperator identity();
}
public interface DoubleBinaryOperator { double applyAsDouble(double left, double right); }
public interface DoubleConsumer {
  void accept(double value);
  default DoubleConsumer andThen(DoubleConsumer after) {}
}
public interface BooleanSupplier { boolean getAsBoolean(); }
public interface DoubleFunction<R> { R apply(double value); }
public interface DoubleSupplier { double getAsDouble(); }
public interface DoubleToIntFunction { int applyAsInt(double value); }
public interface DoubleToLongFunction { long applyAsLong(double value); }
public interface IntToLongFunction { long applyAsLong(int value); }
public interface LongBinaryOperator { long applyAsLong(long left, long right); }
public interface LongConsumer {
  void accept(long value);
  default LongConsumer andThen(LongConsumer after) {}
}
public interface LongFunction<R> { R apply(long value); }
public interface LongPredicate {
  boolean test(long value);
  default LongPredicate and(LongPredicate other) {}
  default LongPredicate or(LongPredicate other) {}
  default LongPredicate negate() {}
}
public interface LongSupplier { long getAsLong(); }
public interface LongToDoubleFunction { double applyAsDouble(long value); }
public interface LongToIntFunction { int applyAsInt(long value); }
public interface LongUnaryOperator {
  long applyAsLong(long operand);
  default LongUnaryOperator andThen(LongUnaryOperator after) {}
  default LongUnaryOperator compose(LongUnaryOperator before) {}
  static LongUnaryOperator identity();
}
public interface ObjDoubleConsumer<T> { void accept(T t, double value); }
public interface ObjIntConsumer<T> { void accept(T t, int value); }
public interface ObjLongConsumer<T> { void accept(T t, long value); }
public interface ToDoubleBiFunction<T, U> { double applyAsDouble(T t, U u); }
public interface ToIntBiFunction<T, U> { int applyAsInt(T t, U u); }
public interface ToLongBiFunction<T, U> { long applyAsLong(T t, U u); }
`;

/** java.util.stream: the subset of streams intro courses use (#16), evaluated lazily as Java does. */
const JAVA_UTIL_STREAM = `
public interface Stream<T> {
  Stream<T> filter(Predicate<? super T> p);
  <R> Stream<R> map(Function<? super T, ? extends R> f);
  IntStream mapToInt(ToIntFunction<? super T> f);
  DoubleStream mapToDouble(ToDoubleFunction<? super T> f);
  <R> Stream<R> flatMap(Function<? super T, ? extends Stream<? extends R>> f);
  Stream<T> distinct();
  Stream<T> sorted();
  Stream<T> sorted(Comparator<? super T> c);
  Stream<T> peek(Consumer<? super T> action);
  Stream<T> limit(long n);
  Stream<T> skip(long n);
  void forEach(Consumer<? super T> action);
  Object[] toArray();
  <A> A[] toArray(IntFunction<A[]> generator);
  T reduce(T identity, BinaryOperator<T> op);
  Optional<T> reduce(BinaryOperator<T> op);
  <U> U reduce(U identity, BiFunction<U, ? super T, U> accumulator, BinaryOperator<U> combiner);
  <R, A> R collect(Collector<? super T, A, R> collector);
  List<T> toList();
  Optional<T> min(Comparator<? super T> c);
  Optional<T> max(Comparator<? super T> c);
  long count();
  boolean anyMatch(Predicate<? super T> p);
  boolean allMatch(Predicate<? super T> p);
  boolean noneMatch(Predicate<? super T> p);
  Optional<T> findFirst();
  Optional<T> findAny();
  static <T> Stream<T> of(T... values);
  static <T> Stream<T> empty();
  static <T> Stream<T> iterate(T seed, UnaryOperator<T> f);
  static <T> Stream<T> iterate(T seed, Predicate<? super T> hasNext, UnaryOperator<T> next);
  static <T> Stream<T> generate(Supplier<? extends T> s);
  Stream<T> takeWhile(Predicate<? super T> p);
  Stream<T> dropWhile(Predicate<? super T> p);
  static <T> Stream<T> concat(Stream<? extends T> a, Stream<? extends T> b);
  static <T> Stream<T> ofNullable(T t);
  LongStream mapToLong(ToLongFunction<? super T> f);
  IntStream flatMapToInt(Function<? super T, ? extends IntStream> f);
  LongStream flatMapToLong(Function<? super T, ? extends LongStream> f);
  DoubleStream flatMapToDouble(Function<? super T, ? extends DoubleStream> f);
  void forEachOrdered(Consumer<? super T> action);
  <R> R collect(Supplier<R> supplier, BiConsumer<R, ? super T> accumulator, BiConsumer<R, R> combiner);
${anyStream('Stream<T>', 'T')}
}
${primitiveStream('Int', 'int', 'int')}
${primitiveStream('Long', 'long', 'long')}
${primitiveStream('Double', 'double', 'double')}
public interface Collector<T, A, R> {}
public final class StreamSupport {
  public static <T> Stream<T> stream(Spliterator<T> elements, boolean parallel);
}
public final class Collectors {
  private Collectors() {}
  public static <T> Collector<T, ?, List<T>> toList();
  public static <T> Collector<T, ?, Set<T>> toSet();
  public static Collector<CharSequence, ?, String> joining();
  public static Collector<CharSequence, ?, String> joining(CharSequence delimiter);
  public static Collector<CharSequence, ?, String> joining(CharSequence delimiter, CharSequence prefix, CharSequence suffix);
  public static <T> Collector<T, ?, Long> counting();
  public static <T> Collector<T, ?, Integer> summingInt(ToIntFunction<? super T> f);
  public static <T> Collector<T, ?, Double> averagingInt(ToIntFunction<? super T> f);
  public static <T, K> Collector<T, ?, Map<K, List<T>>> groupingBy(Function<? super T, ? extends K> classifier);
  public static <T, K, A, D> Collector<T, ?, Map<K, D>> groupingBy(Function<? super T, ? extends K> classifier, Collector<? super T, A, D> downstream);
  public static <T, K, D, A, M extends Map<K, D>> Collector<T, ?, M> groupingBy(Function<? super T, ? extends K> classifier, Supplier<M> mapFactory, Collector<? super T, A, D> downstream);
  public static <T, K, U> Collector<T, ?, Map<K, U>> toMap(Function<? super T, ? extends K> keyMapper, Function<? super T, ? extends U> valueMapper);
  public static <T, K, U> Collector<T, ?, Map<K, U>> toMap(Function<? super T, ? extends K> keyMapper, Function<? super T, ? extends U> valueMapper, BinaryOperator<U> mergeFunction);
  public static <T, K, U, M extends Map<K, U>> Collector<T, ?, M> toMap(Function<? super T, ? extends K> keyMapper, Function<? super T, ? extends U> valueMapper, BinaryOperator<U> mergeFunction, Supplier<M> mapFactory);
  public static <T> Collector<T, ?, Map<Boolean, List<T>>> partitioningBy(Predicate<? super T> predicate);
  public static <T, D, A> Collector<T, ?, Map<Boolean, D>> partitioningBy(Predicate<? super T> predicate, Collector<? super T, A, D> downstream);
  public static <T> Collector<T, ?, Double> averagingDouble(ToDoubleFunction<? super T> f);
  public static <T> Collector<T, ?, Double> summingDouble(ToDoubleFunction<? super T> f);
  public static <T> Collector<T, ?, Double> averagingLong(ToLongFunction<? super T> f);
  public static <T> Collector<T, ?, Long> summingLong(ToLongFunction<? super T> f);
  public static <T> Collector<T, ?, List<T>> toUnmodifiableList();
  public static <T> Collector<T, ?, Set<T>> toUnmodifiableSet();
  public static <T, K, U> Collector<T, ?, Map<K, U>> toUnmodifiableMap(Function<? super T, ? extends K> keyMapper, Function<? super T, ? extends U> valueMapper);
  public static <T, K, U> Collector<T, ?, Map<K, U>> toUnmodifiableMap(Function<? super T, ? extends K> keyMapper, Function<? super T, ? extends U> valueMapper, BinaryOperator<U> mergeFunction);
  public static <T, U, A, R> Collector<T, ?, R> mapping(Function<? super T, ? extends U> mapper, Collector<? super U, A, R> downstream);
  public static <T, A, R> Collector<T, ?, R> filtering(Predicate<? super T> predicate, Collector<? super T, A, R> downstream);
  public static <T> Collector<T, ?, Optional<T>> minBy(Comparator<? super T> c);
  public static <T> Collector<T, ?, Optional<T>> maxBy(Comparator<? super T> c);
  public static <T, A, R, RR> Collector<T, A, RR> collectingAndThen(Collector<T, A, R> downstream, Function<R, RR> finisher);
  public static <T, C extends Collection<T>> Collector<T, ?, C> toCollection(Supplier<C> collectionFactory);
  public static <T> Collector<T, ?, IntSummaryStatistics> summarizingInt(ToIntFunction<? super T> f);
  public static <T> Collector<T, ?, LongSummaryStatistics> summarizingLong(ToLongFunction<? super T> f);
  public static <T> Collector<T, ?, DoubleSummaryStatistics> summarizingDouble(ToDoubleFunction<? super T> f);
  public static <T> Collector<T, ?, T> reducing(T identity, BinaryOperator<T> op);
  public static <T> Collector<T, ?, Optional<T>> reducing(BinaryOperator<T> op);
  public static <T, U> Collector<T, ?, U> reducing(U identity, Function<? super T, ? extends U> mapper, BinaryOperator<U> op);
  public static <T, R1, R2, R> Collector<T, ?, R> teeing(Collector<? super T, ?, R1> first, Collector<? super T, ?, R2> second, BiFunction<? super R1, ? super R2, R> merger);
  public static <T, U, A, R> Collector<T, ?, R> flatMapping(Function<? super T, ? extends Stream<? extends U>> mapper, Collector<? super U, A, R> downstream);
}
`;

/** An exception class's constructors in the JDK (#109): Error has (String, Throwable), ArithmeticException hasn't, AssertionError takes any value. */
function exceptionConstructors(pkg: string, name: string): string[] {
  const known = new Set(['int', 'long', 'double', 'float', 'boolean', 'char', 'String', 'Object', ...Object.keys(EXCEPTION_SUPER)]);
  const signatures = (JDK_OVERLOADS[`${pkg}.${name}`] ?? 'new() new(String) new(String,Throwable) new(Throwable)').split(' ').filter(s => s.startsWith('new('));
  return signatures
    .map(s => s.slice(4, -1).split(',').filter(Boolean))
    .filter(params => params.every(p => known.has(p)))
    .map(params => `  public ${name}(${params.map((p, i) => `${p} a${i}`).join(', ')}) {}`);
}

/** The exception classes, from the stdlib's hierarchy. */
function exceptions(pkg: string): string {
  return Object.entries(EXCEPTION_SUPER)
    .filter(([name]) => exceptionPackage(name) === pkg)
    .map(([name, parent]) => {
      const head = name === 'Throwable' ? 'public class Throwable implements java.io.Serializable' : `public class ${name} extends ${exceptionPackage(parent)}.${parent}`;
      const ctors = exceptionConstructors(pkg, name).join('\n');
      const methods = name === 'PatternSyntaxException'
        ? `\n  public String getDescription();\n  public int getIndex();\n  public String getPattern();`
        : name === 'ParseException' ? '\n  public int getErrorOffset();'
        : name === 'DateTimeParseException' ? '\n  public String getParsedString();\n  public int getErrorIndex();'
        : name !== 'Throwable' ? '' : `
  public String getMessage();
  public String getLocalizedMessage();
  public Throwable getCause();
  public Throwable initCause(Throwable cause);
  public void printStackTrace();
  public void printStackTrace(java.io.PrintStream out);
  public void printStackTrace(java.io.PrintWriter out);
  public void addSuppressed(Throwable t);
  public Throwable[] getSuppressed();
  public StackTraceElement[] getStackTrace();`;
      return `${head} {\n${ctors}${methods}\n}`;
    })
    .join('\n');
}

/** Each library package's declarations, as Java source. */
export function libraryStubs(): { packageName: string; source: string }[] {
  return [
    { packageName: 'java.lang', source: JAVA_LANG + exceptions('java.lang') },
    { packageName: 'java.io', source: JAVA_IO + exceptions('java.io') },
    { packageName: 'java.util', source: JAVA_UTIL + exceptions('java.util') },
    { packageName: 'java.util.function', source: JAVA_UTIL_FUNCTION },
    { packageName: 'java.util.stream', source: JAVA_UTIL_STREAM },
    { packageName: 'java.math', source: JAVA_MATH },
    { packageName: 'java.text', source: JAVA_TEXT + exceptions('java.text') },
    { packageName: 'java.util.concurrent', source: JAVA_CONCURRENT + exceptions('java.util.concurrent') },
    { packageName: 'java.util.concurrent.locks', source: JAVA_LOCKS },
    { packageName: 'java.util.concurrent.atomic', source: JAVA_ATOMIC },
    { packageName: 'java.nio.charset', source: JAVA_NIO_CHARSET + exceptions('java.nio.charset') },
    { packageName: 'java.util.regex', source: JAVA_REGEX + exceptions('java.util.regex') },
    { packageName: 'java.time', source: JAVA_TIME + exceptions('java.time') },
    { packageName: 'java.time.chrono', source: JAVA_TIME_CHRONO },
    { packageName: 'java.time.temporal', source: JAVA_TIME_TEMPORAL + exceptions('java.time.temporal') },
    { packageName: 'java.time.format', source: JAVA_TIME_FORMAT + exceptions('java.time.format') },
  ];
}
