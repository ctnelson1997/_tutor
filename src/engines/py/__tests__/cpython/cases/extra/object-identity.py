# Which numbers and strings are one object, and which only equal (#83, #61)
a = 1000
b = 1000
c = int("1000")
d = 256
e = int("256")
s1 = "hello world"
s2 = " ".join(["hello", "world"])
f1 = 0.1 + 0.2
f2 = 0.1 + 0.2
xs = [1.5] * 3
ys = [float(i) for i in range(3)]
zs = [float(i) for i in range(3)]
t = (a, c)
def f(n):
    m = n + 1000
    return m
u = f(0)
v = f(0)
d1 = {c: s2, 7: a}
a += 1
b += 1
xs[0] = xs[1] * 1.0
w = c
c = int("1000")
