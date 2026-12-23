# asyncio objects, locks, cells and collections' own classes (#61)
import asyncio, collections, threading, time, typing
async def work(n):
    await asyncio.sleep(n)
    return [n]
async def main():
    q = asyncio.Queue(2)
    await q.put({'a': 1})
    ev = asyncio.Event()
    lock = asyncio.Lock()
    sem = asyncio.Semaphore(2)
    async with lock:
        ev.set()
    t = asyncio.create_task(work(1))
    t2 = asyncio.create_task(work(2), name='B')
    r = await t
    rs = await asyncio.gather(t2, work(0))
    fut = asyncio.get_running_loop().create_future()
    fut.set_result('x')
    return rs
out = asyncio.run(main())
lock = threading.Lock()
rl = threading.RLock()
sem = threading.Semaphore(1)
ev = threading.Event()
def make():
    n = 1
    def inner(): return n
    return inner
cell = make().__closure__[0]
code = make.__code__
class A:
    x = 1
    def m(self): return 1
    @classmethod
    def c(cls): return cls
va = vars(A)
am = A().m
ac = A.c
nw = A.__new__
sup = super(A, A())
try:
    [][1]
except IndexError as e:
    err = e
ud = collections.UserDict(a=1)
ul = collections.UserList([1])
od = collections.OrderedDict(b=1)
dd = collections.defaultdict(lambda: 0)
lt = time.gmtime(86400)
Point = collections.namedtuple('Point', 'x y')
pp = Point(1, 2)
pr = pp._replace(x=5)
class Emp(typing.NamedTuple):
    name: str
    pay: int = 3
em = Emp('a')
class TD(typing.TypedDict):
    a: int
td: TD = {'a': 1}
zz = complex(1, 2)
