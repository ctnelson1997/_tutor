// #114: String.format refuses flags a conversion doesn't take, and flags that need a width.
public class Main {
    static void show(String format, Object value) {
        try {
            System.out.println("[" + String.format(format, value) + "]");
        } catch (RuntimeException e) {
            System.out.println(format + ": " + e);
        }
    }

    public static void main(String[] args) {
        for (String f : new String[]{"%05s", "%+s", "%-s", "%10.3s", "%(s"}) show(f, "abcd");
        for (String f : new String[]{"%0x", "%,x", "%,o", "%-d", "%0,8d", "%-08d", "%+ d"}) show(f, 255);
        for (String f : new String[]{"%-.3f", "%0.2f", "%-08.2f", "%,e", "%#g"}) show(f, 1234.5);
        for (String f : new String[]{"%10.3b", "%+b", "%5.0b"}) show(f, true);
        for (String f : new String[]{"%05c", "%.2c", "%-3c"}) show(f, 'x');
    }
}
