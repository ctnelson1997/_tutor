import java.math.*;
import java.text.*;
import java.util.*;
import java.util.concurrent.atomic.*;
import java.util.function.Function;
import java.util.stream.*;

// #118: BigInteger, BigDecimal, MathContext, DecimalFormat, NumberFormat and the atomic classes.
public class Main {
    static BigInteger factorial(int n) {
        return n < 2 ? BigInteger.ONE : BigInteger.valueOf(n).multiply(factorial(n - 1));
    }

    static BigInteger fibonacci(int n) {
        BigInteger a = BigInteger.ZERO, b = BigInteger.ONE;
        for (int i = 0; i < n; i++) {
            BigInteger next = a.add(b);
            a = b;
            b = next;
        }
        return a;
    }

    static void integers() {
        System.out.println(factorial(30) + " " + fibonacci(100));
        BigInteger big = new BigInteger("123456789012345678901234567890");
        System.out.println(big.pow(2) + " " + big.mod(BigInteger.valueOf(97)) + " " + big.negate().remainder(BigInteger.TEN));
        System.out.println(big.gcd(factorial(20)) + " " + BigInteger.TWO.modPow(BigInteger.valueOf(100), BigInteger.valueOf(13)) + " " + big.sqrt());
        System.out.println(big.compareTo(BigInteger.TEN.pow(29)) + " " + big.equals(new BigInteger("123456789012345678901234567890")) + " " + (big == new BigInteger(big.toString())) + " " + big.hashCode());
        System.out.println(new BigInteger("ff", 16) + " " + BigInteger.valueOf(255).toString(2) + " " + big.bitLength() + " " + big.intValue() + " " + big.longValue() + " " + big.doubleValue());
        System.out.println(BigInteger.valueOf(97).isProbablePrime(20) + " " + BigInteger.valueOf(1000).nextProbablePrime());
        try {
            big.longValueExact();
        } catch (ArithmeticException e) {
            System.out.println(e.getMessage());
        }
        try {
            big.divide(BigInteger.ZERO);
        } catch (ArithmeticException e) {
            System.out.println(e.getMessage());
        }
        try {
            new BigInteger("12x");
        } catch (NumberFormatException e) {
            System.out.println(e.getMessage());
        }
        System.out.println(Stream.iterate(BigInteger.ONE, x -> x.shiftLeft(16)).limit(6).reduce(BigInteger.ZERO, BigInteger::add));
        Set<BigInteger> seen = new HashSet<>(List.of(BigInteger.ONE, BigInteger.TWO));
        System.out.println(seen.contains(BigInteger.valueOf(2)) + " " + new TreeSet<>(List.of(big, BigInteger.TEN, BigInteger.ZERO)));
    }

    static void decimals() {
        System.out.println(0.1 + 0.2 + " " + new BigDecimal("0.1").add(new BigDecimal("0.2")) + " " + new BigDecimal(0.1));
        BigDecimal price = new BigDecimal("19.99"), rate = new BigDecimal("0.0825");
        BigDecimal tax = price.multiply(rate).setScale(2, RoundingMode.HALF_UP);
        System.out.println(price.multiply(rate) + " " + tax + " " + price.add(tax) + " " + price.negate().subtract(tax));
        BigDecimal ten = BigDecimal.TEN, three = BigDecimal.valueOf(3);
        try {
            ten.divide(three);
        } catch (ArithmeticException e) {
            System.out.println(e.getMessage());
        }
        System.out.println(ten.divide(three, 4, RoundingMode.HALF_UP) + " " + ten.divide(three, MathContext.DECIMAL32) + " " + ten.divide(new BigDecimal("4")) + " " + ten.remainder(three));
        System.out.println(new BigDecimal("2.0").equals(new BigDecimal("2.00")) + " " + new BigDecimal("2.0").compareTo(new BigDecimal("2.00")) + " " + new BigDecimal("2.500").stripTrailingZeros() + " " + new BigDecimal("1E+5") + " " + new BigDecimal("1E+5").toPlainString());
        for (RoundingMode mode : RoundingMode.values()) {
            if (mode != RoundingMode.UNNECESSARY) System.out.print(mode + "=" + new BigDecimal("-2.5").setScale(0, mode) + " ");
        }
        System.out.println();
        BigDecimal d = new BigDecimal("1234.5678");
        System.out.println(d.scale() + " " + d.precision() + " " + d.unscaledValue() + " " + d.round(new MathContext(3)) + " " + d.toBigInteger() + " " + d.intValue() + " " + d.pow(2) + " " + d.movePointLeft(3) + " " + BigDecimal.valueOf(2).sqrt(new MathContext(20)));
        System.out.println(String.format("%.2f|%,.3f|%10.1f|%s|%,d|%x", d, d.pow(3), d, d, new BigInteger("9876543210987654321"), BigInteger.valueOf(-255)));
        List<BigDecimal> prices = List.of(new BigDecimal("3.50"), new BigDecimal("12.25"), new BigDecimal("0.99"));
        System.out.println(prices.stream().reduce(BigDecimal.ZERO, BigDecimal::add) + " " + Collections.max(prices) + " " + prices.stream().sorted().toList());
        switch (RoundingMode.HALF_EVEN) {
            case HALF_UP -> System.out.println("up");
            case HALF_EVEN -> System.out.println("even " + RoundingMode.valueOf("HALF_EVEN").ordinal());
            default -> System.out.println("other");
        }
    }

    static void formats() throws ParseException {
        for (String pattern : new String[] {"0.00", "#.##", "#,##0.00", "000", "0.0%", "$#,##0.00;($#,##0.00)", "0.###E0"}) {
            DecimalFormat df = new DecimalFormat(pattern);
            System.out.println(pattern + ": " + df.format(1234.565) + " " + df.format(-0.125) + " " + df.format(42) + " " + df.format(new BigDecimal("1e10")));
        }
        DecimalFormat df = new DecimalFormat("0.0");
        System.out.print(df.format(0.25) + " " + df.format(0.35) + " ");
        df.setRoundingMode(RoundingMode.HALF_UP);
        System.out.println(df.format(0.25) + " " + df.format(0.35));
        NumberFormat money = NumberFormat.getCurrencyInstance(Locale.US);
        System.out.println(money.format(1234.5) + " " + money.format(-3) + " " + NumberFormat.getPercentInstance(Locale.US).format(0.256) + " " + NumberFormat.getInstance(Locale.US).format(9876543.21987));
        System.out.println(NumberFormat.getInstance(Locale.US).parse("1,234.5") + " " + NumberFormat.getInstance(Locale.US).parse("12 apples"));
        try {
            NumberFormat.getInstance(Locale.US).parse("apples");
        } catch (ParseException e) {
            System.out.println(e.getMessage() + " " + e.getErrorOffset());
        }
    }

    static void atomics() {
        AtomicInteger count = new AtomicInteger();
        List.of("a", "b", "c").forEach(s -> count.incrementAndGet());
        System.out.println(count + " " + count.getAndAdd(5) + " " + count.get() + " " + count.compareAndSet(8, 1) + " " + count.updateAndGet(x -> x * 10) + " " + count.accumulateAndGet(3, Math::min));
        AtomicReference<String> last = new AtomicReference<>("none");
        Map<String, AtomicLong> hits = new TreeMap<>();
        for (String w : "x y x z x".split(" ")) {
            hits.computeIfAbsent(w, k -> new AtomicLong()).incrementAndGet();
            last.set(w);
        }
        AtomicBoolean done = new AtomicBoolean();
        System.out.println(hits + " " + last + " " + done.getAndSet(true) + done);
    }

    public static void main(String[] args) throws ParseException {
        integers();
        decimals();
        formats();
        atomics();
        Function<Integer, BigInteger> f = Main::factorial;
        System.out.println(f.apply(25));
    }
}
