# except* as the last statement of a function and of the program: CPython gives
# what comes after it no line (#164).
def check(values):
    problems = []
    for v in values:
        try:
            int(v)
        except ValueError as e:
            problems.append(e)
    if problems:
        raise ExceptionGroup("bad values", problems)


def report(values):
    try:
        check(values)
    except* ValueError as group:
        print(len(group.exceptions), "bad")


report(["1", "x", "y"])
report(["2"])
try:
    check(["z"])
except* ValueError as group:
    print(group.message)
