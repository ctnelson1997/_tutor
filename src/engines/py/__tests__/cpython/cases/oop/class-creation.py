# How classes are made: hooks, metaclasses, dataclasses, enums, protocols, patterns.
from dataclasses import dataclass, field, KW_ONLY
from enum import StrEnum, auto, Flag, IntEnum, unique
from typing import NamedTuple, Protocol, TypedDict, ClassVar, Generic, TypeVar, Final, overload, runtime_checkable, Self
from abc import ABC, abstractmethod
import functools, operator, contextlib
T = TypeVar("T")
class Celsius:
    def __set_name__(self, owner, name): self.name = "_" + name
    def __get__(self, obj, owner=None): return self if obj is None else getattr(obj, self.name)
    def __set__(self, obj, value): setattr(obj, self.name, round(value, 1))
class Plugin:
    registry: ClassVar[dict] = {}
    def __init_subclass__(cls, /, key=None, **kw):
        super().__init_subclass__(**kw)
        Plugin.registry[key or cls.__name__] = cls
class Csv(Plugin, key="csv"): pass
class Json(Plugin): pass
class Meta(type):
    def __call__(cls, *a, **k):
        obj = super().__call__(*a, **k)
        cls.made = getattr(cls, "made", 0) + 1
        return obj
    def __len__(cls): return cls.made
class Room(metaclass=Meta):
    temp = Celsius()
    __slots__ = ("_temp", "name")
    def __init__(self, name, temp): self.name = name; self.temp = temp
r = Room("lab", 21.456); r2 = Room("den", 19.04)
print(r.temp, len(Room), list(Plugin.registry))
@dataclass(order=True, slots=True)
class Item:
    price: float
    name: str = field(compare=False)
    tags: list[str] = field(default_factory=list, repr=False)
    _: KW_ONLY
    qty: int = 1
    def __post_init__(self): self.tags.append(self.name[:1])
@dataclass(frozen=True)
class P: x: int; y: int = 0
items = [Item(3.5, "pen"), Item(1.25, "nib", qty=4), Item(9.0, "ink", ["x"])]
print(sorted(items), max(items).name, P(1) == P(1, 0), {P(1): 2})
try:
    P(1).x = 5
except AttributeError as e:
    print(type(e).__name__, e)
class Color(StrEnum):
    RED = auto(); GREEN = auto()
    @property
    def hex(self): return {"red": "#f00", "green": "#0f0"}[self]
class Perm(Flag):
    R = auto(); W = auto(); RW = R | W
print(Color.RED, Color.GREEN.hex, Perm.RW, Perm.R in Perm.RW, Color("red") is Color.RED)
class Pt(NamedTuple):
    x: int
    y: int = 2
    def norm(self): return self.x ** 2 + self.y ** 2
class Movie(TypedDict, total=False): title: str; year: int
@runtime_checkable
class HasArea(Protocol):
    def area(self) -> float: ...
class Sq:
    def __init__(self, s): self.s = s
    def area(self): return self.s ** 2
m: Movie = {"title": "Up"}
print(Pt(3).norm(), m, isinstance(Sq(2), HasArea))
def kind(v):
    match v:
        case Pt(x=0): return "origin-x"
        case Pt(x, y) if x == y: return f"diag {x}"
        case {"title": t, **rest}: return f"movie {t} {rest}"
        case [first, *mid, last]: return f"seq {first} {len(mid)} {last}"
        case Color.RED | Color.GREEN as c: return f"color {c}"
        case str(s) if (n := len(s)) > 2: return f"text {n}"
        case int() | float(): return "num"
        case _: return "other"
print([kind(v) for v in (Pt(0), Pt(4, 4), m, (1, 2, 3), Color.RED, "hello", 2.5, None)])
class Stack(Generic[T]):
    def __init__(self) -> None: self._items: list[T] = []
    def push(self, x: T) -> Self: self._items.append(x); return self
    def __iter__(self): yield from reversed(self._items)
    def __contains__(self, x): return any(x == y for y in self._items)
    def __getitem__(self, i): return self._items[i]
s = Stack[int]().push(1).push(2)
print([*s], 2 in s, s[0:1])
class Num(ABC):
    @abstractmethod
    def val(self): ...
    def __add__(self, o): return Lit(self.val() + o.val())
class Lit(Num):
    def __init__(self, v): self.v = v
    def val(self): return self.v
    def __repr__(self): return f"Lit({self.v})"
    def __bool__(self): return bool(self.v)
try: Num()
except TypeError as e: print(e)
print(functools.reduce(operator.add, [Lit(1), Lit(2), Lit(3)]), bool(Lit(0)))
@contextlib.contextmanager
def tag(n):
    print(f"<{n}>")
    try: yield n.upper()
    finally: print(f"</{n}>")
with tag("b") as b, contextlib.suppress(ZeroDivisionError):
    print(b); 1 / 0
