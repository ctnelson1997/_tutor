/**
 * The clocks a Python program reads, moved ahead by the time it spends
 * waiting (#119). time.sleep(1) has nothing to show in a step-by-step view,
 * so PyTutor doesn't wait: the tracer's sleep() asks for the second to be
 * skipped, and every clock is a second later. Pyodide reads them all from
 * Date.now() (time.time(), datetime.now(), time.localtime(), a file's
 * modification time) and performance.now() (time.monotonic(),
 * time.perf_counter()), so moving those two moves Python's.
 */
export interface MovedClocks {
  /** Make every clock `seconds` later. */
  skip(seconds: number): void;
  /** Give the real clocks back. */
  restore(): void;
}

export function moveClocks(): MovedClocks {
  const { now } = Date;
  // performance's own `now` is its prototype's; one of its own hides it until it is deleted
  const own = Object.getOwnPropertyDescriptor(performance, 'now');
  const monotonic = performance.now.bind(performance);
  let ahead = 0;
  Date.now = () => now() + ahead;
  Object.defineProperty(performance, 'now', { value: () => monotonic() + ahead, configurable: true, writable: true });
  return {
    skip(seconds) {
      ahead += seconds * 1000;
    },
    restore() {
      Date.now = now;
      if (own) Object.defineProperty(performance, 'now', own);
      else delete (performance as { now?: unknown }).now;
    },
  };
}
