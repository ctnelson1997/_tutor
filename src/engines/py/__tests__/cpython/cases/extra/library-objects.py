# Library objects drawn as what they hold (#61)
import functools, operator, array, io, itertools, weakref, uuid, pathlib, queue, types, collections, random, string, typing, struct, decimal, fractions, time, datetime
up = str.upper
add = (3).__add__
low = "Hello".lower
fk = dict.fromkeys
hs = object.__hash__
sl = slice(1, 5)
p = functools.partial(max, 5, key=abs)
ig = operator.itemgetter(1)
ag = operator.attrgetter('name')
mc = operator.methodcaller('split', ',')
ar = array.array('d', [1.5, 2.5])
sio = io.StringIO("abc")
sio.write("X")
bio = io.BytesIO(b"abc")
cnt = itertools.count(5, 2)
rp = itertools.repeat('x', 3)
ch = itertools.chain([1], [2])
u = uuid.UUID(int=5)
pt = pathlib.Path('a') / 'b.txt'
q = queue.Queue()
q.put(3)
pq = queue.PriorityQueue()
pq.put((2, 'b'))
ns = types.SimpleNamespace(a=1, b=[2])
cm = collections.ChainMap({'a': 1}, {'b': 2})
rng = random.Random(3)
tm = string.Template("$x is")
Vec = list[int]
Opt = typing.Optional[int]
T = typing.TypeVar('T')
st = struct.Struct('>I')
e = Ellipsis
ni = NotImplemented
dq = collections.deque([1, 2], maxlen=3)
mp = types.MappingProxyType({'a': [1]})
tz = datetime.timezone.utc
gm = time.gmtime(0)
obj = object()
print("done")
