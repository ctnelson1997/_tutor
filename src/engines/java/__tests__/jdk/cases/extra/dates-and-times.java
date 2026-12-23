import java.time.*;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.time.format.FormatStyle;
import java.time.format.ResolverStyle;
import java.time.format.TextStyle;
import java.time.temporal.ChronoField;
import java.time.temporal.ChronoUnit;
import java.time.temporal.TemporalAdjuster;
import java.time.temporal.TemporalAdjusters;
import java.util.*;
import java.util.stream.Collectors;

// #118: java.time as courses use it: ages, due dates, calendars, schedules,
// durations, formats and what parsing refuses.
public class Main {
    record Person(String name, LocalDate born) {
        int ageOn(LocalDate day) {
            return Period.between(born, day).getYears();
        }
    }

    record Loan(String title, LocalDate due) {}

    static final DateTimeFormatter US = DateTimeFormatter.ofPattern("MM/dd/yyyy");

    static void printMonth(YearMonth month) {
        System.out.println(month.getMonth().getDisplayName(TextStyle.FULL, Locale.ENGLISH) + " " + month.getYear());
        System.out.println("Su Mo Tu We Th Fr Sa");
        StringBuilder week = new StringBuilder("   ".repeat(month.atDay(1).getDayOfWeek().getValue() % 7));
        for (int day = 1; day <= month.lengthOfMonth(); day++) {
            week.append(String.format("%2d ", day));
            if (month.atDay(day).getDayOfWeek() == DayOfWeek.SATURDAY || day == month.lengthOfMonth()) {
                System.out.println(week);
                week.setLength(0);
            }
        }
    }

    static double lateFee(Loan loan, LocalDate returned) {
        long days = ChronoUnit.DAYS.between(loan.due(), returned);
        return days <= 0 ? 0 : days * 0.25;
    }

    static String kindOf(DayOfWeek day) {
        return switch (day) {
            case SATURDAY, SUNDAY -> "weekend";
            case FRIDAY -> "nearly there";
            default -> "weekday";
        };
    }

    static void attempt(String name, Runnable r) {
        try {
            r.run();
            System.out.println(name + ": fine");
        } catch (DateTimeParseException e) {
            System.out.println(name + ": " + e.getMessage() + " [" + e.getParsedString() + " @" + e.getErrorIndex() + "]");
        } catch (RuntimeException e) {
            System.out.println(name + ": " + e);
        }
    }

    public static void main(String[] args) {
        LocalDate today = LocalDate.of(2024, 2, 28);
        List<Person> people = new ArrayList<>(List.of(new Person("Ada", LocalDate.of(2004, 2, 29)), new Person("Ben", LocalDate.of(1999, 12, 31)), new Person("Cy", LocalDate.parse("2006-02-28"))));
        people.sort(Comparator.comparing(Person::born));
        for (Person p : people) System.out.println(p + " is " + p.ageOn(today) + ", born on a " + p.born().getDayOfWeek() + ", " + ChronoUnit.DAYS.between(p.born(), today) + " days ago");
        Map<Month, List<String>> byMonth = people.stream().collect(Collectors.groupingBy(p -> p.born().getMonth(), TreeMap::new, Collectors.mapping(Person::name, Collectors.toList())));
        System.out.println(byMonth);

        System.out.println(today.plusDays(2) + " " + today.plusMonths(13) + " " + today.minusYears(1).isLeapYear() + " " + today.withDayOfMonth(1) + " " + LocalDate.of(2024, 1, 31).plusMonths(1) + " " + today.getDayOfYear() + "/" + today.lengthOfYear());
        System.out.println(today.with(TemporalAdjusters.lastDayOfMonth()) + " " + today.with(TemporalAdjusters.next(DayOfWeek.MONDAY)) + " " + today.with(TemporalAdjusters.dayOfWeekInMonth(4, DayOfWeek.THURSDAY)) + " " + kindOf(today.getDayOfWeek()) + " " + kindOf(today.plusDays(3).getDayOfWeek()));
        TemporalAdjuster nextWorkday = t -> {
            DayOfWeek day = DayOfWeek.from(t);
            return t.plus(day == DayOfWeek.FRIDAY ? 3 : day == DayOfWeek.SATURDAY ? 2 : 1, ChronoUnit.DAYS);
        };
        LocalDate day = LocalDate.of(2024, 5, 30);
        for (int i = 0; i < 4; i++) {
            System.out.print(day + " ");
            day = day.with(nextWorkday);
        }
        System.out.println();

        printMonth(YearMonth.of(2024, 2));
        System.out.printf("%.2f %.2f%n", lateFee(new Loan("Emma", LocalDate.of(2024, 2, 20)), today), lateFee(new Loan("Dune", today), today));

        LocalTime start = LocalTime.of(9, 40), end = start.plusMinutes(135);
        Duration lesson = Duration.between(start, end);
        System.out.println(start + "-" + end + " " + lesson + " " + lesson.toHours() + "h" + lesson.toMinutesPart() + "m " + start.isBefore(LocalTime.NOON) + " " + LocalTime.of(23, 30).plusHours(1) + " " + start.truncatedTo(ChronoUnit.HOURS));
        LocalDateTime meeting = LocalDateTime.of(today, end);
        System.out.println(meeting + " " + meeting.plusHours(20) + " " + meeting.toLocalDate().equals(today) + " " + Duration.between(meeting, today.plusDays(1).atStartOfDay()).toMinutes() + " " + ChronoUnit.HOURS.between(meeting, meeting.plusDays(2)));

        System.out.println(today.format(US) + " " + meeting.format(DateTimeFormatter.ofPattern("EEEE, MMMM d, yyyy 'at' h:mm a")) + " | " + meeting.format(DateTimeFormatter.ISO_LOCAL_DATE_TIME) + " | " + today.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)) + " | " + DateTimeFormatter.BASIC_ISO_DATE.format(today));
        System.out.println(LocalDate.parse("12/25/2023", US) + " " + LocalTime.parse("2:05 PM", DateTimeFormatter.ofPattern("h:mm a")) + " " + LocalDateTime.parse("2024-02-28T09:40:30.25") + " " + LocalDate.parse("2024-02-31", DateTimeFormatter.ofPattern("yyyy-MM-dd")) + " " + YearMonth.parse("2024-02").atEndOfMonth());

        attempt("no such day", () -> LocalDate.of(2023, 2, 29));
        attempt("no such month", () -> LocalDate.parse("2024-13-01"));
        attempt("one digit", () -> LocalDate.parse("2024-2-8"));
        attempt("other format", () -> LocalDate.parse("02/08/2024"));
        attempt("strict", () -> LocalDate.parse("2024-02-31", DateTimeFormatter.ofPattern("uuuu-MM-dd").withResolverStyle(ResolverStyle.STRICT)));
        attempt("no time in it", () -> LocalDateTime.parse("2024-02-08", DateTimeFormatter.ofPattern("yyyy-MM-dd")));
        attempt("no hours in it", () -> LocalDate.of(2024, 2, 8).format(DateTimeFormatter.ofPattern("HH:mm")));
        attempt("hours of a date", () -> ChronoUnit.HOURS.between(LocalDate.EPOCH, LocalDate.of(2024, 1, 1)));
        attempt("wrong day of week", () -> LocalDate.parse("Mon, 5 Jan 2024", DateTimeFormatter.ofPattern("EEE, d MMM yyyy")));
        attempt("bad letter", () -> DateTimeFormatter.ofPattern("yyyy-MM-dd b"));

        System.out.println(Period.of(1, 14, 3).normalized() + " " + Period.between(LocalDate.of(2024, 1, 31), LocalDate.of(2025, 3, 1)) + " " + today.plus(Period.ofWeeks(2)) + " " + Duration.ofSeconds(3725).plusMillis(5) + " " + Duration.parse("PT1H30M").multipliedBy(3) + " " + Duration.ofMinutes(-90) + " " + Duration.ofDays(1).compareTo(Duration.ofHours(24)));
        System.out.println(Instant.ofEpochMilli(1709111400000L) + " " + Instant.EPOCH.plusSeconds(86400 * 365) + " " + Duration.between(Instant.EPOCH, Instant.ofEpochSecond(90)) + " " + Instant.now().isAfter(Instant.EPOCH));
        System.out.println(DayOfWeek.MONDAY.plus(10) + " " + Month.NOVEMBER.plus(3) + " " + Month.FEBRUARY.length(true) + " " + Arrays.toString(Month.values()).length() + " " + EnumSet.range(DayOfWeek.MONDAY, DayOfWeek.WEDNESDAY) + " " + ChronoUnit.DAYS + " " + ChronoField.DAY_OF_YEAR + " " + today.get(ChronoField.ALIGNED_WEEK_OF_YEAR) + " " + Year.isLeap(1900));

        Map<LocalDate, Integer> visits = new HashMap<>();
        for (int i = 0; i < 12; i++) visits.merge(today.plusDays(i * 5 % 7), 1, Integer::sum);
        System.out.println(visits + " " + today.hashCode() + " " + start.hashCode() + " " + meeting.hashCode() + " " + lesson.hashCode());
        System.out.println(today.datesUntil(today.plusDays(4)).map(LocalDate::toString).collect(Collectors.joining(" ")) + " " + LocalDate.now().isAfter(today));
    }
}
