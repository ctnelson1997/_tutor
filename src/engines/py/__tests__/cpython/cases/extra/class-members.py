# Attributes a class or an Enum member gets from a library, or through its decorators (#61)
from enum import Enum, IntEnum, Flag, auto
from dataclasses import dataclass, field
from functools import cached_property, lru_cache, wraps, singledispatchmethod
from contextlib import contextmanager
from abc import ABC, abstractmethod
import random, math, json

class Planet(Enum):
    MERCURY = (3.303e+23, 2.4397e6)
    EARTH = (5.976e+24, 6.37814e6)
    def __init__(self, mass, radius):
        self.mass = mass
        self.radius = radius
    @property
    def gravity(self):
        return self.mass / self.radius

class Color(Enum):
    RED = 1
    GREEN = 2

class Perm(Flag):
    R = auto()
    W = auto()

class Level(IntEnum):
    LOW = 1
    HIGH = 2

earth = Planet.EARTH
rw = Perm.R | Perm.W
lv = Level.HIGH
counts = {Color.RED: 0, Color.GREEN: 0}
counts[Color.GREEN] += 1
counts[Color.RED] += 5

class Shape(ABC):
    roll = random.randint
    root = math.sqrt
    dump = json.dumps
    shout = str.upper
    @abstractmethod
    def area(self): ...

class Sq(Shape):
    def __init__(self, s):
        self.s = s
    @cached_property
    def big(self):
        return self.s ** 9
    @lru_cache
    def fib(self, n):
        return n if n < 2 else self.fib(n - 1) + self.fib(n - 2)
    def area(self):
        return self.s ** 2
    @contextmanager
    def ctx(self):
        yield self
    @singledispatchmethod
    def f(self, x):
        return x

s = Sq(4)
print(s.big, s.fib(3), s.area())
with s.ctx() as z:
    print(z is s)

@dataclass(order=True)
class Item:
    name: str
    price: float = 0.0
    tags: list = field(default_factory=list)

a = Item("x", 1.5)
b = Item("x", 1.5)
print(a == b)
a.tags.append(b)
