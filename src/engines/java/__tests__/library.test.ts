/**
 * #75's library methods, through runJava, for what the JDK corpus
 * (extra/library-statics, -strings, -collections, -streams, whose output is
 * JDK 21's) can't check: a JDK method JavaTutor lacks says so by name, never
 * "Unknown method"; a reversed() view is read live and refuses changes with a
 * message; and the state JavaTutor keeps for StringBuilder's capacity,
 * Random's next Gaussian and a Scanner's delimiter isn't drawn.
 */
import { describe, expect, it } from 'vitest';
import { runJava } from '../run';
import type { ExecutionSnapshot, HeapObject, RunError } from '../../../types/snapshot';

const program = (body: string) => `import java.util.*;
import java.util.stream.*;
public class Main {
  public static void main(String[] args) {
${body}
  }
}`;

function run(body: string): { last: ExecutionSnapshot; error?: RunError } {
  const reply = runJava(program(body), '');
  if (reply.type !== 'result') throw new Error(reply.message);
  return { last: reply.snapshots.at(-1)!, error: reply.error };
}

/** The heap object a frame variable of the last step refers to. */
function drawn(last: ExecutionSnapshot, name: string): HeapObject {
  const v = last.callStack.flatMap(f => f.variables).find(x => x.name === name)!.value;
  return last.heap.find(h => v.type === 'ref' && h.id === v.heapId)!;
}

describe('a JDK method JavaTutor lacks (#75)', () => {
  it.each([
    ['a static method', 'System.out.println(Math.fma(2.0, 3.0, 1.0));', "Math.fma() isn't supported in JavaTutor yet"],
    ['a String method', 'System.out.println("a".translateEscapes());', "String.translateEscapes() isn't supported in JavaTutor yet"],
    ['a stream method', 'System.out.println(DoubleStream.of(1.0).summaryStatistics());', "DoubleStream.summaryStatistics() isn't supported in JavaTutor yet"],
    ['a collection method', 'List<Integer> l = new ArrayList<>(List.of(1));\n    System.out.println(l.reversed().subList(0, 1));', "ArrayList.subList() isn't supported in JavaTutor yet"],
  ])('names %s and says it isn\'t supported, never "Unknown method"', (_, body, message) => {
    const { error } = run(body);
    expect(error?.kind).toBe('error');
    expect(error?.message).toBe(message);
    expect(error?.line).toBe(body.split('\n').length + 4);
    expect(error?.message).not.toContain('Unknown method');
  });
});

describe('reversed() views (#75)', () => {
  it('show the collection backwards as it is now', () => {
    const { last, error } = run(`List<Integer> l = new ArrayList<>(List.of(1, 2));
    List<Integer> r = l.reversed();
    l.add(3);
    System.out.println(r + " " + r.get(0));`);
    expect(error).toBeUndefined();
    expect(last.stdout).toEqual(['[3, 2, 1] 3']);
    expect(drawn(last, 'r').properties.map(p => p.value)).toEqual([3, 2, 1].map(n => expect.objectContaining({ value: n })));
  });

  it('refuse changes with a message instead of missing them', () => {
    for (const change of ['r.add(9);', 'r.set(0, 9);', 'r.clear();', 'm.reversed().put("b", 2);']) {
      const { error } = run(`List<Integer> l = new ArrayList<>(List.of(1, 2));
    List<Integer> r = l.reversed();
    LinkedHashMap<String, Integer> m = new LinkedHashMap<>();
    ${change}`);
      expect(error?.message, change).toBe("Changing a collection through its reversed() view isn't supported in JavaTutor yet");
      expect(error?.line, change).toBe(8);
    }
  });
});

describe('state JavaTutor keeps but Java hides (#75)', () => {
  it("draws a StringBuilder with its text, not its capacity", () => {
    const { last } = run(`StringBuilder sb = new StringBuilder("ab");
    sb.append("x".repeat(20));
    int c = sb.capacity();`);
    expect(drawn(last, 'sb').properties.map(p => p.key)).toEqual(['value']);
    expect(last.callStack.flatMap(f => f.variables).find(v => v.name === 'c')!.value).toMatchObject({ value: 38 });
  });

  it("draws a Random with its seed, not the Gaussian it keeps for next time", () => {
    const { last } = run(`Random r = new Random(42);
    double g = r.nextGaussian();`);
    expect(drawn(last, 'r').properties.map(p => p.key)).toEqual(['seed']);
  });

  it("draws a Scanner with what it has left, whatever its delimiter", () => {
    const { last } = run(`Scanner sc = new Scanner("a,b,c").useDelimiter(",");
    String first = sc.next();`);
    expect(drawn(last, 'sc').properties).toEqual([{ key: 'remaining', value: expect.objectContaining({ value: ',b,c' }) }]);
  });

  it('draws a StackTraceElement with the fields Java gives it', () => {
    const { last } = run(`StackTraceElement top = new RuntimeException().getStackTrace()[0];`);
    expect(drawn(last, 'top').properties.map(p => [p.key, p.value.type === 'string' || p.value.type === 'number' ? p.value.value : p.value.type]))
      .toEqual([['declaringClass', 'Main'], ['methodName', 'main'], ['fileName', 'Main.java'], ['lineNumber', 5]]);
  });
});
