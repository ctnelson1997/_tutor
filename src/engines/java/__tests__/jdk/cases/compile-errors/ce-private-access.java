class Account {
    private double balance;
    private static final int LIMIT = 100;
    private Account(int id) { }
    Account() { }
    private void audit() { }
}

public class Main {
    public static void main(String[] args) {
        Account a = new Account();
        a.balance = 1000000;
        a.audit();
        System.out.println(a.balance + Account.LIMIT);
    }
}
