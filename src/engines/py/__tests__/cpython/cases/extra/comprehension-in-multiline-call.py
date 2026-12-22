# #132: a comprehension on a line of its own inside a multi-line call has a line event before its first
# iteration, which isn't a step of the comprehension's.
def report(count):
    print("doubled",
          sum([n * 2 for n in range(count)]),
          count)


report(3)
squares = dict(
    small=[n * n for n in range(3)],
    names={"n%d" % n for n in range(1)},
)
print(squares)
