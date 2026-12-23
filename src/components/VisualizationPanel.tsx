import { useRef } from 'react';
import FramesView from './FramesView';
import HeapView from './HeapView';
import ConsolePanel from './ConsolePanel';
import PointerArrows from './PointerArrows';
import ErrorBoundary, { StepError } from './ErrorBoundary';
import { useStore } from '../store/useStore';
import { stepLabelTitle } from '../utils/stepLabel';

/**
 * The current step's label: what started it when nothing on the stack called
 * it, such as a timer's callback (JS, #45), or the calls deeper than the
 * steps show that ran before it (Java, #73); and the exception it raises
 * (Python, #80).
 */
function StepLabel() {
  const label = useStore((s) => s.snapshots[s.currentStep]?.label);
  const exception = useStore((s) => s.snapshots[s.currentStep]?.exception);
  const language = useStore((s) => s.language);
  return (
    <>
      {label && <span className="step-label" title={stepLabelTitle(language, label)}>{label}</span>}
      {exception && <span className="step-label step-exception" title="This step raises an exception">raises {exception}</span>}
    </>
  );
}

/**
 * A step that can't be drawn (a hand-edited exported file, an engine's bad
 * snapshot) says so in place of the drawing (#55); the editor and the other
 * steps go on working.
 */
export default function VisualizationPanel() {
  const snapshots = useStore((s) => s.snapshots);
  const currentStep = useStore((s) => s.currentStep);
  return (
    <ErrorBoundary resetKeys={[snapshots, currentStep]} fallback={(error) => <StepError error={error} />}>
      <Visualization />
    </ErrorBoundary>
  );
}

function Visualization() {
  const hasSnapshots = useStore((s) => s.snapshots.length > 0);
  const vizRef = useRef<HTMLDivElement>(null);

  return (
    <div className="d-flex flex-column h-100">
      <div className="viz-scroll p-2" ref={vizRef} style={{ position: 'relative' }}>
        {!hasSnapshots ? (
          <div className="text-center text-muted mt-5">
            <p className="fw-semibold fs-5">Memory Visualization</p>
            <p>Write some code and click <strong>Visualize</strong> to see how it runs step by step.</p>
          </div>
        ) : (
          <div className="d-flex flex-wrap gap-3">
            <div style={{ minWidth: '200px', flex: '1 1 40%' }}>
              <div className="text-muted mb-2" style={{ fontSize: '0.75rem', textTransform: 'uppercase', fontWeight: 600 }}>
                Frames
                <StepLabel />
              </div>
              <FramesView />
            </div>
            <div style={{ minWidth: '200px', flex: '1 1 55%' }}>
              <div className="text-muted mb-2" style={{ fontSize: '0.75rem', textTransform: 'uppercase', fontWeight: 600 }}>
                Objects
              </div>
              <HeapView />
            </div>
            <PointerArrows containerRef={vizRef} />
          </div>
        )}
      </div>
      <ConsolePanel />
    </div>
  );
}
