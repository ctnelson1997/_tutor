# Objects too big to draw whole say how much more they hold (#81, #61)
class Wide:
    pass
w = Wide()
for i in range(55):
    setattr(w, f"a{i}", i)
xs = list(range(150))
d = {i: i for i in range(60)}
s = set(range(120))
t = tuple(range(101))
from collections import deque, Counter
q = deque(range(130))
c = Counter("mississippi")
xs.pop()
d.pop(0)
class Many:
    pass
for i in range(60):
    setattr(Many, f"m{i}", i)
