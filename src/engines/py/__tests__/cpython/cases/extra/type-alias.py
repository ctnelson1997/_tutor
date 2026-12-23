# The type statement (3.12) and the generic syntax that came with it (#164).
type Scores = dict[str, list[int]]
type Pair[T] = tuple[T, T]
type Later = list[NotYet]  # not evaluated until it is asked for


class Box[T]:
    def __init__(self, item: T):
        self.item = item

    def map[U](self, f) -> "Box[U]":
        return Box(f(self.item))


def best(scores: Scores) -> Pair[str]:
    ranked = sorted(scores, key=lambda name: sum(scores[name]))
    return ranked[-1], ranked[0]


scores: Scores = {"Mia": [9, 8], "Bo": [7, 9]}
print(best(scores))
print(Box(3).map(str).item, Scores, Scores.__name__)
aliases = [Scores, Pair]
print(aliases)
