# Many everyday features, a line or two each.
import asyncio, itertools, collections, string, textwrap, bisect, heapq, statistics, copy, re, datetime as dt
async def ticker(n):
    for i in range(n):
        yield i
        await asyncio.sleep(1)
class Conn:
    async def __aenter__(self): print("open"); return self
    async def __aexit__(self, *exc): print("close", exc[0]); return True
async def main():
    async with Conn() as c, asyncio.timeout(5):
        got = [x async for x in ticker(3) if x != 1]
        print(got)
        async with asyncio.TaskGroup() as tg:
            a = tg.create_task(asyncio.sleep(1, "a")); b = tg.create_task(asyncio.sleep(2, "b"))
        print(a.result(), b.result())
        raise KeyError("gone")
asyncio.run(main())
class Tree:
    def __init__(self, v, *kids): self.v, self.kids = v, kids
    def walk(self, depth=0):
        yield depth, self.v
        for k in self.kids: yield from k.walk(depth + 1)
t = Tree("root", Tree("a", Tree("a1")), Tree("b"))
print("\n".join(f"{'  ' * d}{v}" for d, v in t.walk()))
grid = [[0] * 3 for _ in range(2)]; alias = [[0] * 2] * 2
grid[0][1] = 5; alias[0][0] = 7
print(grid, alias, [*zip(*grid)], sum(map(sum, grid)))
a, (b, *c), d = 1, (2, 3, 4), {5}
a, b = b, a
x = y = []; x.append(1); y += [2]; z = y[:]; z.append(3)
print(a, b, c, d, x is y, x, z)
q = collections.deque([1, 2, 3], maxlen=3); q.append(4); q.rotate(1)
cnt = collections.Counter("mississippi"); cm = collections.ChainMap({"a": 1}, {"a": 2, "b": 3})
print(q, cnt.most_common(2), dict(cm), cm["a"])
h = []; [heapq.heappush(h, n) for n in (5, 1, 4)]; print(heapq.heappop(h), h, bisect.bisect([1, 3, 5], 3))
def deco(times):
    def wrap(f):
        calls = 0
        def inner(*args, **kw):
            nonlocal calls
            calls += 1
            return [f(*args, **kw) for _ in range(times)], calls
        return inner
    return wrap
@deco(2)
def greet(name, *, punct="!"): return name + punct
print(greet("hi"), greet("yo", punct="?"))
def gen():
    total = 0
    while True:
        try: total += (yield total) or 0
        except ValueError: total = -1
g = gen(); next(g); g.send(5); print(g.send(6), g.throw(ValueError), g.close())
n1 = [1, [2, 3]]; n2 = copy.copy(n1); n3 = copy.deepcopy(n1); n1[1].append(4); print(n2, n3)
class Acc:
    total = 0
    def __init__(self): self.log = []
    def __enter__(self): return self
    def __exit__(self, t, v, tb): self.log.append(t and t.__name__); return t is ValueError
    def add(self, n): Acc.total += n; self.total = n; return self
with Acc() as acc: acc.add(3); raise ValueError
print(acc.log, acc.total, Acc.total, vars(acc))
s = "The quick brown fox"; print(f"{s!r:>25}|{len(s):05d}|{3.14159:.2f}|{1234567:,}|{0.256:.1%}|{255:#x}|{s[::-1]}")
print({w[0]: len(w) for w in s.split()}, {len(w) for w in s.split()}, re.sub(r"(\w)(\w*)", lambda m: m[2] + m[1], s))
del a, z; print("a" in globals(), [k for k in dir() if len(k) == 1][:5])
i = 0
while i < 3:
    i += 1
    if i == 2: continue
else: print("done", i)
for k in range(3):
    if k == 1: break
else: print("never")
fs = [lambda: k2 for k2 in range(3)]; print([f() for f in fs], (lambda *a, k=1, **kw: (a, k, kw))(1, 2, z=3))
d1 = dt.date(2024, 2, 28) + dt.timedelta(days=2); print(d1, d1.strftime("%b %d"), statistics.mean([1, 2, 4]))
