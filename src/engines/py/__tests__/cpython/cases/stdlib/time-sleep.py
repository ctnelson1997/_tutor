# time.sleep() doesn't wait in PyTutor (#119), but the clocks say it did.
import time
from datetime import datetime
from time import sleep

before = [time.time(), time.perf_counter(), datetime.now()]


def countdown(n):
    while n > 0:
        print(n)
        time.sleep(0.2)
        n -= 1
    print("liftoff")


countdown(3)
sleep(0.4)
# (Up to a few seconds more, on a slow machine.)
print(1 <= time.time() - before[0] < 6)
print(1 <= time.perf_counter() - before[1] < 6)
print(1 <= (datetime.now() - before[2]).total_seconds() < 6)

for length in (-1, "1", None, float("nan"), 1e300, 10 ** 30, []):
    try:
        time.sleep(length)
    except (ValueError, TypeError, OverflowError) as error:
        print(type(error).__name__, error)
try:
    time.sleep()
except TypeError as error:
    print(error)
try:
    time.sleep(secs=1)
except TypeError as error:
    print(error)
print(time.sleep(0) or time.sleep(0.0))
