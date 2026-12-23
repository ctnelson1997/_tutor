/**
 * java.io's readers and writers (#118) as the steps show them, and what a
 * run can't be compared with `java` for: readers sharing System.in as when
 * it is typed, and output left in a buffer. Their behavior is checked
 * against JDK 21 by the corpus's extra/buffered-input and
 * extra/readers-and-writers, and by the snippets.
 */
import { describe, it, expect } from 'vitest';
import { runJava } from '../run';
import type { ExecutionSnapshot, HeapObject } from '../../../types/snapshot';

const program = (body: string) => `import java.io.*;
import java.util.*;
public class Main {
  public static void main(String[] args) throws Exception {
    ${body}
  }
}`;

function run(body: string, stdin = '') {
  const reply = runJava(program(body), stdin);
  if (reply.type !== 'result') throw new Error(reply.message);
  return { snapshots: reply.snapshots, last: reply.snapshots.at(-1)!, stdout: reply.snapshots.at(-1)!.stdout, error: reply.error };
}

function drawn(step: ExecutionSnapshot, name: string): HeapObject | undefined {
  const v = step.callStack.flatMap(f => f.variables).find(x => x.name === name)?.value;
  return v?.type === 'ref' ? step.heap.find(h => h.id === v.heapId) : undefined;
}

/** A property of what a variable refers to, as its value. */
const shown = (step: ExecutionSnapshot, name: string, key: string) => {
  const v = drawn(step, name)?.properties.find(p => p.key === key)?.value;
  return v?.type === 'ref' ? `#${v.heapId}` : v?.value;
};

describe('readers', () => {
  it('show what is left to read, which readers and Scanners on System.in share', () => {
    const { last, stdout } = run(`BufferedReader br = new BufferedReader(new InputStreamReader(System.in));
    System.out.println(br.readLine());
    Scanner sc = new Scanner(System.in);
    System.out.println(sc.nextLine());
    System.out.println(new BufferedReader(new InputStreamReader(System.in)).readLine());
    InputStream in = System.in;
    System.out.println((char) in.read());`, 'one\ntwo\nthree\nfour');
    expect(stdout).toEqual(['one', 'two', 'three', 'f']);
    expect([shown(last, 'br', 'remaining'), shown(last, 'sc', 'remaining'), shown(last, 'in', 'remaining')]).toEqual(['our', 'our', 'our']);
    expect(drawn(last, 'in')!.label).toBe('InputStream System.in');
  });

  it('take a string a buffer at a time, showing all that is left of it', () => {
    const { last } = run('BufferedReader br = new BufferedReader(new StringReader("ab\\ncd"), 2);\n    String s = br.readLine();');
    expect(shown(last, 'br', 'remaining')).toBe('cd');
  });

  it('give an uncaught NullPointerException where a program reads past the end', () => {
    const { error } = run('BufferedReader br = new BufferedReader(new InputStreamReader(System.in));\n    int n = br.readLine().length();');
    expect(error?.message).toContain('NullPointerException: Cannot invoke "String.length()" because the return value of "java.io.BufferedReader.readLine()" is null');
    expect(error?.line).toBe(6);
  });
});

describe('writers', () => {
  it('show the text that waits to be flushed, which only then reaches the console', () => {
    const { snapshots, last, stdout, error } = run(`PrintWriter out = new PrintWriter(System.out);
    out.println("a");
    out.flush();
    out.print("b");`);
    expect(error).toBeUndefined();
    const waiting = snapshots.map(s => shown(s, 'out', 'unflushed')).filter(v => v !== undefined);
    expect(waiting).toEqual(['', 'a\n', '', 'b']);
    expect(stdout).toEqual(['a']);
    // What it writes to is System.out, drawn where something refers to it.
    expect(last.heap.map(h => h.label)).toContain('PrintStream System.out');
  });

  it("draw a StringWriter with its text, which a PrintWriter on it changes at once", () => {
    const { last } = run('StringWriter sw = new StringWriter();\n    PrintWriter pw = new PrintWriter(sw);\n    pw.printf("%d!", 5);');
    expect(shown(last, 'sw', 'text')).toBe('5!');
    expect(shown(last, 'pw', 'out')).toBe(`#${drawn(last, 'sw')!.id}`);
  });

  it("don't draw System.out where nothing refers to it", () => {
    expect(run('System.out.println("x");').last.heap).toEqual([]);
  });

  it('leave a byte written to System.out waiting for the next print, and lose it at the end', () => {
    expect(run('System.out.write(65);\n    System.out.println("b");').stdout).toEqual(['Ab']);
    expect(run('System.out.println("b");\n    System.out.write(65);').stdout).toEqual(['b']);
  });

  it('print nothing more once System.out is closed', () => {
    expect(run('PrintWriter out = new PrintWriter(System.out);\n    out.println("a");\n    out.close();\n    System.out.println("b");').stdout).toEqual(['a']);
  });

  it('print where System.setOut and setErr say', () => {
    const { last, stdout } = run(`ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    PrintStream old = System.out;
    System.setOut(new PrintStream(bytes));
    System.out.print("kept");
    System.setOut(old);
    System.out.println("shown");`);
    expect(stdout).toEqual(['shown']);
    expect(shown(last, 'bytes', 'text')).toBe('kept');
    expect(drawn(last, 'old')!.label).toBe('PrintStream System.out');
  });
});

describe('files', () => {
  it("aren't supported, and say so", () => {
    expect(run('Scanner s = new Scanner(new File("in.txt"));').error?.message).toBe("The File class isn't supported in JavaTutor yet");
    expect(run('PrintWriter w = new PrintWriter("out.txt");').error?.message).toContain("isn't supported in JavaTutor yet");
  });
});
