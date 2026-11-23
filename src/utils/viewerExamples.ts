import type { ExecutionSnapshot } from '../types/snapshot';
import type { ViewerExample } from '../types/viewer';
import { useStore } from '../store/useStore';
import { unpackSnapshots } from './snapshotPacking';

/**
 * An exported example's steps: its packed table (v3, #55), or the plain list
 * a file exported before v3 has. Throws when the file's steps are damaged
 * (a hand edit gone wrong).
 */
export function exampleSnapshots(example: ViewerExample): ExecutionSnapshot[] {
  if (example.packedSnapshots !== undefined) return unpackSnapshots(example.packedSnapshots);
  return Array.isArray(example.snapshots) ? example.snapshots : [];
}

/**
 * Show an exported example in the viewer: its code, input and steps, and
 * how its run ended. Steps the file can't give back leave the viewer with
 * the code and a message saying so, not a blank page.
 */
export function loadExample(example: ViewerExample): void {
  const store = useStore.getState();
  store.reset();
  store.setLanguage(example.language);
  store.setCode(example.code);
  store.setStdin(example.stdin ?? '');
  let snapshots: ExecutionSnapshot[];
  try {
    snapshots = exampleSnapshots(example);
  } catch (err) {
    store.setError({
      kind: 'error',
      message: `This example's recorded steps couldn't be read (${err instanceof Error ? err.message : String(err)}). Click Visualize to run the code again.`,
    });
    return;
  }
  store.setSnapshots(snapshots);
  if (example.error) store.setError(example.error);
}
