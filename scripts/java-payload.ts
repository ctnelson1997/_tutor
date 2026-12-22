/**
 * How big the snapshots of a run are (#18). For a few heavy Java programs and
 * for the whole JDK corpus: the number of steps, the run time, the size as
 * plain JSON, the size as the worker's postMessage transfers it (a structured
 * clone of the reply as posted, each line of output once, #56, measured with
 * v8.serialize, which writes an object shared between snapshots once), and
 * what the steps add to an exported file (packed, #55).
 *
 * The JS worker shares as it records since #49 (js-payload.ts), the Python
 * worker since #39 (py-payload.ts).
 *
 *   npx tsx scripts/java-payload.ts          # everything
 *   npx tsx scripts/java-payload.ts --quick  # the heavy Java programs only
 */
import { serialize } from 'node:v8';
import { parseJava } from '../src/engines/java/parser';
import { JavaInterpreter } from '../src/engines/java/interpreter';
import { loadCases } from '../src/engines/java/__tests__/jdk/corpus';
import type { ExecutionSnapshot } from '../src/types/snapshot';
import { exportedStepsBytes } from '../src/utils/exportHtml';
import { shareSnapshots } from '../src/utils/snapshotSharing';
import { postOutput } from '../src/engines/postedOutput';

export const HEAVY_PROGRAMS: Record<string, string> = {
  'insertion sort of 300 ints': `public class Main {
  public static void main(String[] args) {
    int[] a = new int[300];
    for (int i = 0; i < a.length; i++) a[i] = (i * 7919) % 300;
    for (int i = 1; i < a.length; i++) {
      int key = a[i];
      int j = i - 1;
      while (j >= 0 && a[j] > key) {
        a[j + 1] = a[j];
        j--;
      }
      a[j + 1] = key;
    }
    System.out.println(a[0] + " " + a[299]);
  }
}`,
  '1,000 small objects in an ArrayList': `import java.util.*;
public class Main {
  static class Point {
    int x, y;
    Point(int x, int y) { this.x = x; this.y = y; }
  }
  public static void main(String[] args) {
    List<Point> points = new ArrayList<>();
    for (int i = 0; i < 1000; i++) points.add(new Point(i, i * 2));
    int sum = 0;
    for (Point p : points) sum += p.x + p.y;
    System.out.println(sum);
  }
}`,
  '50 x 50 grid filled cell by cell': `public class Main {
  public static void main(String[] args) {
    int n = 50;
    int[][] grid = new int[n][n];
    for (int r = 0; r < n; r++)
      for (int c = 0; c < n; c++)
        grid[r][c] = r * c;
    System.out.println(grid[49][49]);
  }
}`,
  '2,500-line print loop': `public class Main {
  public static void main(String[] args) {
    for (int i = 0; i < 2500; i++) System.out.println("line " + i + " " + "x".repeat(60));
  }
}`,
  '2,400-iteration arithmetic loop': `public class Main {
  public static void main(String[] args) {
    long total = 0;
    for (int i = 0; i < 2400; i++) total += (long) i * i % 7;
    System.out.println(total);
  }
}`,
  // #98: 3,000 objects, in lists of 100 so all are drawn (#106), made in a few steps (a default constructor takes none), then 5,000 steps that change no reference.
  '3,000 objects, for-each sets a field': `import java.util.*;
import java.util.stream.*;
public class Main {
  static class Node { int value; Node next; }
  public static void main(String[] args) {
    List<List<Node>> groups = Stream.generate(() -> Stream.generate(Node::new).limit(100).collect(Collectors.toList())).limit(30).collect(Collectors.toList());
    int k = 0;
    for (List<Node> group : groups.subList(0, 24)) {
      for (Node n : group) {
        n.value = k++;
      }
    }
    System.out.println(k);
  }
}`,
  '3,000 objects read by get(i)': `import java.util.*;
import java.util.stream.*;
public class Main {
  static class Node { int value; Node next; }
  public static void main(String[] args) {
    List<List<Node>> groups = Stream.generate(() -> Stream.generate(Node::new).limit(100).collect(Collectors.toList())).limit(30).collect(Collectors.toList());
    int sum = 0;
    for (int i = 0; i < 2440; i++) {
      sum += groups.get(i / 100).get(i % 100).value + Math.max(i, sum % 7);
    }
    System.out.println(sum);
  }
}`,
  '3,000 int[] rows, a cell set a step': `public class Main {
  public static void main(String[] args) {
    int[][][] cells = new int[30][100][2];
    for (int i = 0; i < 2490; i++) {
      cells[i / 100][i % 100][0] = i;
    }
    System.out.println(cells[24][89][0]);
  }
}`,
  // #106: only the first 100 elements are drawn (173 MB posted before).
  'sieve of Eratosthenes to 10,000': `public class Main {
  public static void main(String[] args) {
    int n = 10000;
    boolean[] composite = new boolean[n + 1];
    for (int i = 2; i * i <= n; i++) {
      if (composite[i]) continue;
      for (int j = i * i; j <= n; j += i) {
        composite[j] = true;
      }
    }
  }
}`,
};

export interface Payload {
  steps: number;
  ms: number;
  jsonBytes: number;
  cloneBytes: number;
  /** What the steps add to an exported file (#55): their packed table. */
  exportBytes: number;
}

export function measure(source: string, stdin = ''): Payload {
  const start = performance.now();
  const snapshots: ExecutionSnapshot[] = new JavaInterpreter(stdin).execute(parseJava(source)).snapshots;
  const ms = performance.now() - start;
  // One snapshot at a time: the whole array can exceed the longest string JavaScript allows.
  const jsonBytes = snapshots.reduce((n, s) => n + JSON.stringify(s).length + 1, 1);
  return { steps: snapshots.length, ms, jsonBytes, cloneBytes: serialize(postOutput({ type: 'result', snapshots })).length, exportBytes: exportedStepsBytes(shareSnapshots(snapshots)) };
}

const mb = (bytes: number) => `${(bytes / 1e6).toFixed(2).padStart(8)} MB`;

function main(): void {
  for (const [name, source] of Object.entries(HEAVY_PROGRAMS)) {
    const p = measure(source);
    console.log(`${name.padEnd(38)} ${String(p.steps).padStart(5)} steps ${p.ms.toFixed(0).padStart(6)} ms  json ${mb(p.jsonBytes)}  clone ${mb(p.cloneBytes)}  export ${mb(p.exportBytes)}`);
  }
  if (process.argv.includes('--quick')) return;
  let steps = 0, ms = 0, json = 0, clone = 0, exported = 0, biggest = { id: '', bytes: 0 };
  for (const c of loadCases()) {
    let p: Payload;
    try {
      p = measure(c.source, c.stdin);
    } catch {
      continue; // unparseable (compile-error cases)
    }
    steps += p.steps; ms += p.ms; json += p.jsonBytes; clone += p.cloneBytes; exported += p.exportBytes;
    if (p.cloneBytes > biggest.bytes) biggest = { id: c.id, bytes: p.cloneBytes };
  }
  console.log(`${'the JDK corpus'.padEnd(38)} ${String(steps).padStart(5)} steps ${ms.toFixed(0).padStart(6)} ms  json ${mb(json)}  clone ${mb(clone)}  export ${mb(exported)}  (largest: ${biggest.id}, ${mb(biggest.bytes).trim()})`);
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/java-payload.ts')) main();
