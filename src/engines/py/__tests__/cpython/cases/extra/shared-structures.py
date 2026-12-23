# Linked, nested, shared and cyclic structures, changed through calls (#61)
class Stack(list):
    def __init__(self, *a):
        super().__init__(*a)
        self.name = 's'
    def push(self, x):
        self.append(x)
class Tree:
    __slots__ = ('v', 'left', 'right', '__secret')
    def __init__(self, v):
        self.v = v
        self.left = self.right = None
        self.__secret = v * 2
def insert(t, v):
    if t is None:
        return Tree(v)
    if v < t.v:
        t.left = insert(t.left, v)
    else:
        t.right = insert(t.right, v)
    return t
root = None
for v in [5, 2, 8, 1]:
    root = insert(root, v)
s = Stack([1])
s.push(root)
m = [[0] * 3 for _ in range(2)]
m2 = [[0] * 2] * 2
m2[0][0] = 7
seen = {frozenset([1, 2]): 'x', (1, 'a'): [1]}
pts = {(x, y) for x in range(2) for y in range(2)}
a = b = []
a.append(b)
cyc = {'self': None}
cyc['self'] = cyc
def swap(d, i, j):
    d[i], d[j] = d[j], d[i]
    del d['z']
dd = {'x': a, 'y': cyc, 'z': 1}
swap(dd, 'x', 'y')
t = ([1], [2])
t[0].append(3)
it = iter([1, 2, 3])
next(it)
z = zip([1, 2], 'ab')
next(z)
gen = (x * x for x in [1, 2])
next(gen)
class Meta(type):
    kind = 'm'
class K(metaclass=Meta):
    count = 0
    def __new__(cls):
        cls.count += 1
        return super().__new__(cls)
k = K()
k2 = K()
def dec(f):
    calls = []
    def w(*a, **k):
        calls.append(a)
        return f(*a, **k)
    return w
@dec
def add(a, b=2, *c, d=3, **e):
    return a + b
add(1); add(1, 2)
