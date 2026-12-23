import java.util.*;

// #118: ListIterator, EnumMap and EnumSet, Hashtable and Enumeration, Map.ofEntries, StringJoiner, and Collections' other methods.
public class Main {
    enum Day { MON, TUE, WED, THU, FRI, SAT, SUN }

    static void walk() {
        List<Integer> nums = new ArrayList<>(List.of(1, 2, 3, 4, 5));
        ListIterator<Integer> it = nums.listIterator();
        while (it.hasNext()) {
            int n = it.next();
            if (n % 2 == 0) it.remove();
            else it.set(n * 10);
        }
        System.out.println(nums);
        while (it.hasPrevious()) {
            int i = it.previousIndex();
            System.out.print(i + ":" + it.previous() + " ");
        }
        System.out.println(it.nextIndex());
        it.add(7);
        System.out.println(nums + " " + it.next());

        // Inserting into a sorted linked list where the value goes.
        LinkedList<String> names = new LinkedList<>(List.of("ada", "cy", "eve"));
        ListIterator<String> at = names.listIterator();
        while (at.hasNext()) {
            if (at.next().compareTo("bob") > 0) {
                at.previous();
                break;
            }
        }
        at.add("bob");
        System.out.println(names);
        names.add("zed");
        try {
            at.next();
        } catch (ConcurrentModificationException e) {
            System.out.println("changed");
        }
        try {
            List.of(1, 2).listIterator().add(3);
        } catch (UnsupportedOperationException e) {
            System.out.println(e.getMessage());
        }
        try {
            nums.listIterator(9);
        } catch (IndexOutOfBoundsException e) {
            System.out.println(e.getMessage());
        }
    }

    static void days() {
        EnumMap<Day, Integer> hours = new EnumMap<>(Day.class);
        hours.put(Day.FRI, 6);
        hours.put(Day.MON, 8);
        hours.merge(Day.FRI, 1, Integer::sum);
        hours.put(Day.WED, 4);
        System.out.println(hours + " " + hours.containsKey(Day.SUN) + " " + hours.get(Day.TUE));
        for (Day d : hours.keySet()) {
            if (d != Day.MON) hours.remove(d);
        }
        System.out.println(hours + " " + hours.equals(Map.of(Day.MON, 8)));

        EnumSet<Day> weekend = EnumSet.of(Day.SUN, Day.SAT);
        EnumSet<Day> work = EnumSet.complementOf(weekend);
        System.out.println(weekend + " " + work + " " + EnumSet.range(Day.TUE, Day.THU) + " " + EnumSet.noneOf(Day.class));
        work.removeIf(d -> d.name().contains("U"));
        work.add(Day.SAT);
        System.out.println(work + " " + work.contains(Day.SAT) + " " + EnumSet.allOf(Day.class).containsAll(work));
        for (Day d : work) work.remove(d);
        System.out.println(work.isEmpty());
    }

    static void older() {
        Hashtable<String, Integer> ages = new Hashtable<>();
        for (String s : "the quick brown fox jumps over the lazy dog and then sleeps".split(" ")) ages.merge(s, 1, Integer::sum);
        System.out.println(ages);
        Enumeration<String> keys = ages.keys();
        int letters = 0;
        while (keys.hasMoreElements()) letters += keys.nextElement().length();
        System.out.println(letters + " " + ages.contains(2) + " " + ages.elements().nextElement());
        try {
            ages.put("nobody", null);
        } catch (NullPointerException e) {
            System.out.println("no nulls");
        }
        Vector<Integer> v = new Vector<>(List.of(1, 2, 3));
        Enumeration<Integer> e = v.elements();
        int sum = 0;
        while (e.hasMoreElements()) sum += e.nextElement();
        v.setSize(4);
        System.out.println(sum + " " + v);
    }

    public static void main(String[] args) {
        walk();
        days();
        older();

        Map.Entry<String, Integer> pair = new AbstractMap.SimpleEntry<>("a", 1);
        pair.setValue(5);
        System.out.println(pair + " " + pair.equals(Map.entry("a", 5)) + " " + new TreeMap<>(Map.ofEntries(pair, Map.entry("b", 2))));
        StringJoiner j = new StringJoiner(", ", "{", "}");
        j.setEmptyValue("nothing");
        System.out.println(j);
        j.add("x").add("y");
        System.out.println(j + " " + j.length());

        List<Integer> l = new ArrayList<>(List.of(1, 2, 3, 1, 2));
        Collections.copy(l, List.of(9, 1));
        Collections.replaceAll(l, 1, 5);
        System.out.println(l + " " + Collections.indexOfSubList(l, List.of(5, 2)) + " " + Collections.list(Collections.enumeration(l)));

        // List.of's lists aren't ArrayLists, nor Arrays.asList's.
        for (List<Integer> list : List.of(List.of(1, 2), Arrays.asList(1, 2), new ArrayList<>(List.of(1, 2)))) {
            System.out.println(list.getClass().getName() + " " + (list instanceof ArrayList));
        }
        try {
            ArrayList<Integer> a = (ArrayList<Integer>) List.of(1, 2);
        } catch (ClassCastException e) {
            System.out.println(e.getMessage());
        }
    }
}
