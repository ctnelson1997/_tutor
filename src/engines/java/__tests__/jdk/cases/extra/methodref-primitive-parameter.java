// #112: with a primitive parameter, Type::name looks for a static method only (JLS §15.13.1).
import java.util.stream.*;

public class Main {
    public static void main(String[] args) {
        System.out.println(IntStream.range(0, 4).mapToObj(Integer::toString).collect(Collectors.joining(",")));
        System.out.println(IntStream.range(65, 68).mapToObj(Character::toString).collect(Collectors.joining()));
    }
}
