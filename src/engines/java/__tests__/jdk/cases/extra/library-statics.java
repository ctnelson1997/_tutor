// #75: Character, Integer/Long, Math, Double/Float and Objects statics JavaTutor lacked ("Unknown method"),
// and the numeric results that differed in the last digit (toRadians/toDegrees, hypot, cbrt, sinh/cosh/tanh).
import java.util.*;

public class Main {
  public static void main(String[] args) {
    // Character: digits of any radix and script, code points
    System.out.println(Character.digit('7', 10) + " " + Character.digit('f', 16) + " " + Character.digit('z', 10) + " " + Character.digit((int) 'b', 16) + " " + Character.digit('Z', 36));
    System.out.println(Character.digit('٣', 10) + " " + Character.digit('Ｚ', 36) + " " + Character.digit('7', 5) + " " + Character.digit('5', 1));
    System.out.println(Character.forDigit(11, 16) + " " + Character.forDigit(5, 10) + " " + (int) Character.forDigit(20, 10) + " " + (int) Character.forDigit(3, 50));
    char[] cs = Character.toChars(65);
    System.out.println(cs.length + " " + cs[0] + " " + Character.toChars(0x1F600).length + " " + Character.charCount(0x1F600) + " " + Character.isValidCodePoint(0x110000));
    System.out.println(Character.isSurrogate('\uD800') + " " + (int) Character.highSurrogate(0x1F600) + " " + (int) Character.lowSurrogate(0x1F600) + " " + Character.toCodePoint('\uD83D', '\uDE00') + " " + Character.MAX_RADIX);
    try { Character.toChars(-1); } catch (IllegalArgumentException e) { System.out.println(e.getMessage()); }

    // Integer and Long: bits, unsigned arithmetic, decode, radix strings
    System.out.println(Integer.reverse(1) + " " + Integer.reverse(0x0F0F) + " " + Integer.reverseBytes(0x01020304));
    System.out.println(Integer.highestOneBit(100) + " " + Integer.lowestOneBit(100) + " " + Integer.highestOneBit(-1) + " " + Integer.lowestOneBit(0));
    System.out.println(Integer.numberOfTrailingZeros(8) + " " + Integer.numberOfTrailingZeros(0) + " " + Integer.numberOfLeadingZeros(1) + " " + Integer.numberOfLeadingZeros(-1));
    System.out.println(Integer.rotateLeft(1, 33) + " " + Integer.rotateLeft(0x80000000, 1) + " " + Integer.rotateRight(1, 1));
    System.out.println(Long.numberOfTrailingZeros(8L) + " " + Long.numberOfLeadingZeros(1L) + " " + Long.highestOneBit(100L) + " " + Long.lowestOneBit(96L) + " " + Long.reverse(1L) + " " + Long.rotateLeft(1L, 65) + " " + Long.bitCount(-1L));
    System.out.println(Integer.decode("0x1F") + " " + Integer.decode("-#10") + " " + Integer.decode("010") + " " + Integer.decode("+5") + " " + Integer.decode("-0x80000000") + " " + Long.decode("#7fffffffffffffff"));
    for (String s : new String[] { "abc", "0x", "--5", "" }) {
      try { Integer.decode(s); } catch (NumberFormatException e) { System.out.println(e.getMessage()); }
    }
    System.out.println(Integer.toUnsignedString(-1) + " " + Integer.toUnsignedString(-1, 16) + " " + Integer.parseUnsignedInt("4294967295") + " " + Integer.parseUnsignedInt("ff", 16) + " " + Integer.toUnsignedLong(-1));
    System.out.println(Integer.compareUnsigned(-1, 1) + " " + Integer.divideUnsigned(-1, 2) + " " + Integer.remainderUnsigned(-1, 3) + " " + Long.parseUnsignedLong("18446744073709551615") + " " + Long.toUnsignedString(-1L) + " " + Long.divideUnsigned(-1L, 2));
    System.out.println(Byte.toUnsignedInt((byte) -1) + " " + Short.toUnsignedInt((short) -2) + " " + Integer.SIZE + " " + Long.BYTES + " " + Integer.parseUnsignedInt("+12"));
    for (String s : new String[] { "-1", "4294967296" }) {
      try { Integer.parseUnsignedInt(s); } catch (NumberFormatException e) { System.out.println(e.getMessage()); }
    }
    System.out.println(Integer.toString(255, 37) + " " + Integer.toString(255, 1) + " " + Integer.toString(-255, 16) + " " + Long.toString(255L, 99) + " " + Integer.toString(35, 36) + " " + Integer.toString(-8, 2) + " " + Integer.toUnsignedString(-16, 2));
    try { Integer.parseInt(null); } catch (NumberFormatException e) { System.out.println(e.getMessage()); }
    try { Long.parseLong(null); } catch (NumberFormatException e) { System.out.println(e.getMessage()); }

    // Math: exact arithmetic, clamp, ceilDiv
    System.out.println(Math.addExact(2, 3) + " " + Math.subtractExact(5L, 7L) + " " + Math.multiplyExact(6, 7) + " " + Math.multiplyExact(3L, 4) + " " + Math.toIntExact(5L) + " " + Math.negateExact(4) + " " + Math.incrementExact(9) + " " + Math.decrementExact(1L) + " " + Math.absExact(-3));
    try { Math.addExact(Integer.MAX_VALUE, 1); } catch (ArithmeticException e) { System.out.println(e.getMessage()); }
    try { Math.multiplyExact(Long.MAX_VALUE, 2L); } catch (ArithmeticException e) { System.out.println(e.getMessage()); }
    try { Math.toIntExact(1L << 40); } catch (ArithmeticException e) { System.out.println(e.getMessage()); }
    try { Math.absExact(Integer.MIN_VALUE); } catch (ArithmeticException e) { System.out.println(e.getMessage()); }
    try { Math.floorDivExact(Integer.MIN_VALUE, -1); } catch (ArithmeticException e) { System.out.println(e.getMessage()); }
    System.out.println(Math.clamp(15L, 0, 10) + " " + Math.clamp(-5L, 0, 10) + " " + Math.clamp(2.5, 0.0, 1.0) + " " + Math.clamp(7L, 1L, 5L) + " " + Math.clamp(0.5f, 0f, 1f) + " " + Math.clamp(-0.0, 0.0, 1.0) + " " + Math.clamp(Double.NaN, 0.0, 1.0));
    try { Math.clamp(5L, 3, 1); } catch (IllegalArgumentException e) { System.out.println(e.getMessage()); }
    try { Math.clamp(1.0, Double.NaN, 2.0); } catch (IllegalArgumentException e) { System.out.println(e.getMessage()); }
    try { Math.clamp(1.0, 0.0, -0.0); } catch (IllegalArgumentException e) { System.out.println(e.getMessage()); }
    System.out.println(Math.ceilDiv(7, 2) + " " + Math.ceilDiv(-7, 2) + " " + Math.ceilMod(7, 2) + " " + Math.ceilDiv(7L, 2L) + " " + Math.floorMod(-7L, 3) + " " + Math.ceilMod(-7L, 2) + " " + Math.ceilDiv(Integer.MIN_VALUE, -1));
    System.out.println(Math.multiplyHigh(Long.MAX_VALUE, 4L) + " " + Math.multiplyFull(100000, 100000) + " " + Math.ceilDivExact(7, 2) + " " + Math.floorDivExact(-7, 2));

    // Math: StrictMath's results, bit for bit
    System.out.println(Math.toRadians(3) + " " + Math.toDegrees(0.1) + " " + Math.toRadians(45.5) + " " + Math.toDegrees(1.234));
    System.out.println(Math.hypot(3, 4) + " " + Math.hypot(0.1, 0.7) + " " + Math.hypot(5.5, 12.25) + " " + Math.hypot(2, 3) + " " + Math.hypot(1e300, 1e300));
    System.out.println(Math.cbrt(27) + " " + Math.cbrt(2) + " " + Math.cbrt(3.9315578589498124) + " " + Math.cbrt(-5) + " " + Math.cbrt(100));
    System.out.println(Math.sinh(1.0) + " " + Math.cosh(1.0) + " " + Math.tanh(0.5) + " " + Math.cosh(10) + " " + Math.sinh(30) + " " + Math.tanh(20));
    System.out.println(Math.log1p(1e-10) + " " + Math.expm1(1e-10) + " " + Math.log1p(0.5) + " " + Math.expm1(-0.5));
    System.out.println(Math.ulp(1.0) + " " + Math.ulp(1.0f) + " " + Math.nextUp(1.0) + " " + Math.nextDown(1.0) + " " + Math.nextAfter(1.0, 2.0) + " " + Math.ulp(0.0) + " " + Math.nextUp(1.0f));
    System.out.println(Math.copySign(3.0, -0.0) + " " + Math.copySign(-2.0, 1.0) + " " + Math.getExponent(1024.0) + " " + Math.getExponent(0.1f) + " " + Math.getExponent(0.0) + " " + Math.scalb(1.5, 4) + " " + Math.IEEEremainder(10, 3) + " " + Math.IEEEremainder(-7.5, 2));

    // Double and Float: bits and hex
    double nan = 0.0 / 0.0;
    System.out.println(Double.doubleToLongBits(1.0) + " " + Double.doubleToRawLongBits(-0.0) + " " + Double.longBitsToDouble(4607182418800017408L) + " " + Float.floatToIntBits(1.0f) + " " + Float.intBitsToFloat(1065353216) + " " + Double.doubleToLongBits(nan) + " " + Float.floatToIntBits(0f / 0f));
    System.out.println(Double.toHexString(1.0) + " " + Double.toHexString(-0.1) + " " + Double.toHexString(0.0) + " " + Double.toHexString(Double.MIN_VALUE) + " " + Double.toHexString(1024.5) + " " + Float.toHexString(1e-40f) + " " + Double.MIN_NORMAL + " " + Float.MIN_NORMAL + " " + Double.MAX_EXPONENT);
    Double d = 0.0 / 0, e = 1.0 / 0;
    System.out.println(d.isNaN() + " " + e.isInfinite() + " " + d.isInfinite() + " " + Float.valueOf(1f).isNaN());

    // Objects
    System.out.println(Objects.requireNonNullElse(null, "d") + " " + Objects.requireNonNullElse("x", "d") + " " + Objects.requireNonNullElseGet(null, () -> "g") + " " + Objects.checkIndex(2, 5) + " " + Objects.compare("a", "b", Comparator.reverseOrder()));
    try { Objects.requireNonNullElse(null, null); } catch (NullPointerException ex) { System.out.println(ex.getMessage()); }
    try { Objects.requireNonNullElseGet(null, () -> null); } catch (NullPointerException ex) { System.out.println(ex.getMessage()); }
    try { Objects.requireNonNull(null, () -> "made " + 1); } catch (NullPointerException ex) { System.out.println(ex.getMessage()); }
    try { Objects.checkIndex(3, 3); } catch (IndexOutOfBoundsException ex) { System.out.println(ex.getMessage()); }
  }
}
