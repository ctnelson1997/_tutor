import { MemoryRouter } from 'react-router-dom';
import ErrorBoundary, { PageError } from './ErrorBoundary';
import ViewerApp from './ViewerApp';
import type { ViewerExample } from '../types/viewer';

/**
 * What an exported file renders: the viewer under a Router of its own (#100),
 * since the app's components may use the router (ControlBar's useLocation, then,
 * threw without one, and every exported file opened blank). A MemoryRouter: the
 * viewer has no routes and leaves the host page's URL alone. Inside the
 * page's error boundary (#55).
 */
export default function ViewerRoot({ examples, schemaMismatch = false }: { examples: ViewerExample[]; schemaMismatch?: boolean }) {
  return (
    <ErrorBoundary fallback={(error, retry) => <PageError error={error} retry={retry} />}>
      <MemoryRouter>
        <ViewerApp examples={examples} schemaMismatch={schemaMismatch} />
      </MemoryRouter>
    </ErrorBoundary>
  );
}
