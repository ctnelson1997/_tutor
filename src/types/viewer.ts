import type { ExecutionSnapshot, RunError } from './snapshot';
import type { LanguageId } from './engine';
import type { PackedSnapshots } from '../utils/snapshotPacking';

// Bump this when the ViewerExample / snapshot shape changes in a way the
// current engine wouldn't handle (e.g. a new required field, a renamed key).
// The viewer compares this against each example's schemaVersion at load time
// and warns when an example was produced by a newer engine than what's running.
// v2: added optional `stdin` (preset console input for Java's Scanner) so
// exported Scanner programs re-run with their original input.
// Optional `error` (why the run stopped early) came later without a bump: a
// viewer that doesn't know it still shows the steps. So did a primitive's
// optional `display` text (Java's 'B', 5.0): without it, values render by type.
// v3 (#55): the steps are `packedSnapshots`, each shared part once, instead of
// `snapshots` (which a v2 file still has, and this viewer still reads).
export const CURRENT_EXAMPLE_SCHEMA_VERSION = 3;

export interface ViewerExample {
  schemaVersion?: number;
  title: string;
  slug?: string;
  language: LanguageId;
  code: string;
  /** The recorded steps, packed (v3, #55): what exports write. */
  packedSnapshots?: PackedSnapshots;
  /** The recorded steps as plain JSON: what files exported before v3 have. */
  snapshots?: ExecutionSnapshot[];
  /** Preset stdin consumed by Java's Scanner when the viewer re-runs the code. */
  stdin?: string;
  /** Why the recorded run stopped early (an uncaught exception, the step limit), shown at its last step. */
  error?: RunError;
}

declare global {
  interface Window {
    __EXAMPLES__?: ViewerExample[];
    __TUTOR_ENGINE_VERSION__?: string;
  }
}
