/**
 * Compile and run many small Java programs in one JVM (java-batch/Batch.java),
 * for java-snippets.ts and java-fuzz.ts: a few hundred programs in seconds.
 * Needs JDK 21: `java` on PATH, or JAVA_BIN.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const JAVA = process.env.JAVA_BIN || 'java';
const BATCH = fileURLToPath(new URL('./java-batch/Batch.java', import.meta.url));

/** What real Java did with a program. */
export interface JavaResult {
  /** javac's listing; the program ran only if it has no error. */
  javac: string;
  /** What it printed, if it compiled. */
  stdout?: string;
  /** The class of the exception that escaped main, `java.lang.ArithmeticException`. */
  exception?: string;
  /** It was still running after five seconds. */
  timedOut?: boolean;
}

export function checkJdk21(): void {
  const r = spawnSync(JAVA, ['-version'], { encoding: 'utf8' });
  const banner = r.error ? r.error.message : (r.stderr || r.stdout).split(/\r?\n/)[0];
  if (Number(/version "(\d+)/.exec(banner)?.[1]) !== 21) {
    console.error(`This needs JDK 21, but "${JAVA}" is: ${banner}\nSet JAVA_BIN to a JDK 21 java executable.`);
    process.exit(1);
  }
}

/** Each program's class is Main, in a file of its own; its `stdin` is what System.in holds. */
export function runJavaBatch(programs: readonly { source: string; stdin?: string }[]): JavaResult[] {
  const root = mkdtempSync(join(tmpdir(), 'java-batch-'));
  try {
    const dirs = programs.map((p, i) => {
      const dir = join(root, String(i));
      mkdirSync(dir);
      writeFileSync(join(dir, 'Main.java'), p.source);
      if (p.stdin) writeFileSync(join(dir, 'stdin.txt'), p.stdin);
      return dir;
    });
    // With the flag, exceptions the JVM throws often keep their messages.
    const r = spawnSync(JAVA, ['-XX:-OmitStackTraceInFastThrow', BATCH, root], { encoding: 'utf8', stdio: ['ignore', 'inherit', 'inherit'] });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`Batch.java ended with ${r.status}`);
    return dirs.map(dir => {
      const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined);
      return { javac: read('javac.txt')!, stdout: read('stdout.txt'), exception: read('exception.txt'), timedOut: read('timeout.txt') !== undefined };
    });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
