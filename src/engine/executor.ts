/**
 * Executor (dispatcher)
 *
 * Thin layer that reads the active language from the store,
 * delegates to the appropriate engine, and updates the store.
 */

import { useStore } from '../store/useStore';
import { getEngine } from '../engines/registry';

/** The latest run's number: a reply for an earlier one is dropped (#58). */
let latestRun = 0;

/**
 * Run user code through the active language engine and update the store.
 * While a run is in progress, another request does nothing (Shift+Enter held
 * down, #58); and a reply lands only if its run is still the one the store
 * shows, so a slow earlier run can't replace a newer run's steps, nor the
 * steps of an example loaded meanwhile. One left behind while the engine was
 * still loading is never started (#162).
 */
export async function runCode(source: string): Promise<void> {
  const store = useStore.getState();
  if (store.isRunning) return;
  const { language, stdin } = store;
  const run = ++latestRun;

  store.reset();
  store.setIsRunning(true);
  // the store was reset (another example, another page) or another run began
  const superseded = () => run !== latestRun || !useStore.getState().isRunning;

  try {
    const engine = await getEngine(language);
    if (superseded()) return; // left behind while the engine loaded: never started (#162)
    const result = await engine.execute(source, { stdin });
    if (superseded()) return;

    if (result.type === 'result') {
      // A run that stopped early (an uncaught exception, the step limit) still
      // shows its steps: set them first, since setSnapshots clears the error.
      if (result.snapshots.length > 0) store.setSnapshots(result.snapshots);
      if (result.error) {
        store.setError(result.error);
      } else if (result.snapshots.length === 0) {
        store.setError({ message: 'No execution steps were captured. The code may be empty or only contain declarations.' });
      }
    } else {
      store.setError({ message: result.message, line: result.line });
    }
  } catch (err: unknown) {
    if (superseded()) return;
    const message = err instanceof Error ? err.message : String(err);
    store.setError({ message });
  } finally {
    if (run === latestRun) store.setIsRunning(false);
  }
}
