import { create } from 'zustand';
import type { ExecutionSnapshot, RunError } from '../types/snapshot';
import type { LanguageId } from '../types/engine';
import { branding } from '../config/branding';
import { shareSnapshots } from '../utils/snapshotSharing';

export interface TutorState {
  // ── Language ──
  language: LanguageId;
  setLanguage: (language: LanguageId) => void;

  // ── Editor ──
  code: string;
  /** Load a program: an example, a shared link (its steps, if it has any, are set apart). */
  setCode: (code: string) => void;
  /** The student's edit of the code. */
  editCode: (code: string) => void;

  // ── Standard input (Java's Scanner, Python's input()) ──
  stdin: string;
  /** Load a program's input with it: a shared link's, an exported file's. */
  setStdin: (stdin: string) => void;
  /** The student's edit of the input. */
  editStdin: (stdin: string) => void;

  // ── Execution state ──
  snapshots: ExecutionSnapshot[];
  currentStep: number;
  isRunning: boolean;
  /** Why the last run failed or stopped early. With snapshots, it belongs to the last step. */
  error: RunError | null;

  // ── View options ──
  hideFunctions: boolean;
  setHideFunctions: (hide: boolean) => void;
  showReferences: boolean;
  setShowReferences: (show: boolean) => void;

  // ── Heap layout ──
  heapPositions: Record<string, { x: number; y: number }>;
  setHeapPosition: (heapId: string, x: number, y: number) => void;
  clearHeapPositions: () => void;

  // ── Actions ──
  setSnapshots: (snapshots: ExecutionSnapshot[]) => void;
  setCurrentStep: (step: number) => void;
  stepForward: () => void;
  stepBackward: () => void;
  stepFirst: () => void;
  stepLast: () => void;
  setIsRunning: (running: boolean) => void;
  setError: (error: RunError | null) => void;
  reset: () => void;
}

const SANDBOX_CODES: Record<string, string> = {
  js: `// Write your code below!\nlet x = 1;`,
  py: `# Write your code below!\nx = 1\nprint(x)`,
  java: `public class Main {\n  public static void main(String[] args) {\n    int x = 1;\n    System.out.println(x);\n  }\n}`,
};

export const SANDBOX_CODE = SANDBOX_CODES[branding.languageId] || SANDBOX_CODES.js;

const DEFAULT_CODE = SANDBOX_CODE;

/**
 * What an edit of the program or its input (#128) does to its run (#122): the
 * steps shown, or the run in progress, belong to what it was, so they end, and
 * the dispatcher drops the reply of a run ended this way. Without either,
 * nothing: a compile error stays while the student fixes it.
 */
const endedByEdit = ({ snapshots, isRunning }: TutorState): Partial<TutorState> =>
  snapshots.length > 0 || isRunning ? { snapshots: [], currentStep: 0, error: null, isRunning: false } : {};

export const useStore = create<TutorState>((set, get) => ({
  // ── Language ──
  language: branding.languageId,
  setLanguage: (language) => set({ language }),

  // ── Editor ──
  code: DEFAULT_CODE,
  setCode: (code) => set({ code }),
  editCode: (code) => set((state) => ({ ...endedByEdit(state), code })),

  // ── Standard input ──
  stdin: '',
  setStdin: (stdin) => set({ stdin }),
  editStdin: (stdin) => set((state) => ({ ...endedByEdit(state), stdin })),

  // ── Execution state ──
  snapshots: [],
  currentStep: 0,
  isRunning: false,
  error: null,

  // ── View options ──
  hideFunctions: false,
  setHideFunctions: (hide) => set({ hideFunctions: hide }),
  showReferences: false,
  setShowReferences: (show) => set({ showReferences: show }),

  // ── Heap layout ──
  heapPositions: {},
  setHeapPosition: (heapId, x, y) => set((state) => ({
    heapPositions: { ...state.heapPositions, [heapId]: { x, y } },
  })),
  clearHeapPositions: () => set({ heapPositions: {} }),

  // ── Actions ──
  // Clears the error: a run that stopped early sets its snapshots first, then its error.
  // Consecutive steps share their unchanged parts, so memory grows with what changes, not with the heap (#18).
  setSnapshots: (snapshots) => set({ snapshots: shareSnapshots(snapshots), currentStep: 0, error: null }),

  setCurrentStep: (step) => {
    const { snapshots } = get();
    if (snapshots.length === 0) return;
    const clamped = Math.max(0, Math.min(step, snapshots.length - 1));
    set({ currentStep: clamped });
  },

  stepForward: () => {
    const { currentStep, snapshots } = get();
    if (currentStep < snapshots.length - 1) {
      set({ currentStep: currentStep + 1 });
    }
  },

  stepBackward: () => {
    const { currentStep } = get();
    if (currentStep > 0) {
      set({ currentStep: currentStep - 1 });
    }
  },

  stepFirst: () => set({ currentStep: 0 }),

  stepLast: () => {
    const { snapshots } = get();
    if (snapshots.length > 0) {
      set({ currentStep: snapshots.length - 1 });
    }
  },

  setIsRunning: (isRunning) => set({ isRunning }),

  setError: (error) => set({ error }),

  reset: () => set({ snapshots: [], currentStep: 0, error: null, isRunning: false }),
}));
