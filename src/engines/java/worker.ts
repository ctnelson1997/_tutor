/**
 * Java Engine Web Worker
 *
 * Ephemeral worker (like the JS engine): created fresh for each execution,
 * parses and interprets Java code, then returns snapshots. A run that stops
 * early (an uncaught exception, the step limit) still returns its steps, with
 * the reason in `error` (see run.ts).
 */

import { runJava } from './run';
import { postOutput } from '../postedOutput';

self.onmessage = (e: MessageEvent<{ type: string; source: string; stdin?: string }>) => {
  if (e.data.type !== 'run') return;
  // each line of output once, not once per step after it (#56)
  self.postMessage(postOutput(runJava(e.data.source, e.data.stdin ?? '')));
};
