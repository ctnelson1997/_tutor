# Names a program with type hints imports, and the hints it makes of them (#164).
from typing import Annotated, Any, Callable, Literal, NewType, Optional, TypeVar, Union

T = TypeVar("T")
UserId = NewType("UserId", int)
Side = Literal["left", "right"]
Test = Callable[[int], bool]
Score = Annotated[int, "0 to 10"]
Number = Union[int, float]


def keep(items: list[T], test: Callable[[T], bool]) -> list[T]:
    return [x for x in items if test(x)]


def turn(side: Side, by: Optional[Number] = None) -> Any:
    return side[0] + str(by or 90)


print(keep([1, 2, 3], lambda n: n > 1), turn("left"), UserId(7))
