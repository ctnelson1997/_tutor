# The frames below the innermost: closures, class bodies, generators, recursion through library calls (#61)
import functools
log = []
def note(x):
    log.append(x)
    return x
class C:
    a = note(1)
    b = [note(i) for i in range(2)]
    def m(self, k=note({'k': 1})):
        k['k'] += 1
        return k
c = C()
c.m()
def key(p):
    note(p[1])
    return p[1]
def sortit(ps):
    best = None
    ps2 = sorted(ps, key=key)
    best = ps2[0]
    return best
sortit([(1, 'b'), (2, 'a')])
def tryit(n):
    state = 'start'
    try:
        state = 'in'; note(n)
        raise ValueError(n)
    except ValueError as e:
        state = 'caught'; note(e)
    finally:
        state = 'end'; note(state)
    return state
tryit(5)
def walk(t, depth=0):
    if isinstance(t, list):
        for x in t:
            yield from walk(x, depth + 1)
    else:
        yield t, depth
print(list(walk([1, [2, [3]]])))
def counter():
    n = 0
    def inc():
        nonlocal n
        n += 1
        def show():
            return n
        return show()
    def twice():
        inc(); inc()
        return n
    return twice
counter()()
fact = lambda n: 1 if n < 2 else n * fact(n - 1)
fact(4)
@functools.lru_cache(maxsize=None)
def fib(n):
    return n if n < 2 else fib(n - 1) + fib(n - 2)
fib(5)
class Ctx:
    def __enter__(self):
        self.on = True
        return self
    def __exit__(self, *a):
        self.on = False
        return True
def use():
    with Ctx() as q, Ctx() as w:
        x = 1; note(q)
        raise KeyError('z')
    return q
use()
def star(*args, **kw):
    args = args + (1,); note(args)
    kw['z'] = note(kw.pop('a', 0))
    return kw
star(1, [2], a=3)
def dele():
    x = [1]; y = x
    del x; note(y)
    x = note(2)
    return locals()
r = dele()
def match(p):
    match p:
        case [a, *rest]:
            return note(rest)
        case {'k': v, **more}:
            return note(more)
match([1, 2, 3]); match({'k': 1, 'j': 2})
global_total = 0
def addg(n):
    global global_total
    global_total += n
    return sub(n)
def sub(n):
    global global_total
    global_total -= 1; note(global_total)
    return global_total
addg(3)
x = 10; y = addg(x); x = 11
words = "a b a".split()
freq = {}
for w in words:
    freq[w] = freq.get(w, 0) + 1
grid = [[(i, j) for j in range(2)] for i in range(2)]
flat = [note(v) for row in grid for v in row if v[0]]
class Base:
    registry = []
    def __init_subclass__(cls, **k):
        cls.registry.append(cls)
        super().__init_subclass__(**k)
class D1(Base): pass
class D2(Base):
    z = 3

def outer():
    total = 0
    items = []
    def add(x):
        nonlocal total
        total += x
        items.append(x)
        return total
    for i in range(3):
        add(i)
    return add

f = outer()
f(10)

def g(n, acc):
    acc = acc + [n]
    if n == 0:
        return acc
    r = g(n - 1, acc); n = 99; r = g(0, r)
    return r

print(g(2, []))

class Node:
    def __init__(self, v, next=None):
        self.v = v
        self.next = next

def build(n):
    head = None
    for i in range(n):
        head = Node(i, head)
    return head

h = build(4)
def rev(h):
    p = None
    while h:
        h.next, p, h = p, h, h.next
    return p
h = rev(h)

def gen(xs):
    for x in xs:
        got = yield x
        if got: xs.append(got)
g1 = gen([1, 2])
next(g1); g1.send(5)
def consume(it):
    s = 0
    for v in it:
        s += v
    return s
print(consume(g1))
def comp(rows):
    k = 2
    return [sum(c * k for c in row) for row in rows]
print(comp([[1, 2], [3]]))
def comp2(rows):
    def dbl(v): return v * 2
    return {r: [dbl(x) for x in range(r)] for r in rows}
print(comp2([1, 2]))
