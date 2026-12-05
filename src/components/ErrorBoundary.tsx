import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { branding } from '../config/branding';
import { useStore } from '../store/useStore';

interface Props {
  children: ReactNode;
  /** What to show instead of the children once they threw while rendering. */
  fallback: (error: Error, retry: () => void) => ReactNode;
  /** Values whose change gives the children another try, such as the step shown or the route. */
  resetKeys?: readonly unknown[];
}

interface State {
  error: Error | null;
  keys: readonly unknown[] | undefined;
}

/**
 * Shows `fallback` when rendering the children throws (#55), where React
 * would otherwise unmount the whole page and leave it blank. A change of
 * `resetKeys` (the next step, another page) renders the children again.
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, keys: this.props.resetKeys };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    const a = props.resetKeys ?? [];
    const b = state.keys ?? [];
    const same = a.length === b.length && a.every((key, i) => Object.is(key, b[i]));
    return same ? null : { error: null, keys: props.resetKeys };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`${branding.appName} couldn't render this:`, error, info.componentStack);
  }

  retry = (): void => this.setState({ error: null });

  render(): ReactNode {
    return this.state.error ? this.props.fallback(this.state.error, this.retry) : this.props.children;
  }
}

/** The routes' boundary: a page that throws shows what went wrong, and another page starts afresh. */
export function PageBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <ErrorBoundary
      resetKeys={[pathname]}
      fallback={(error, retry) => <PageError error={error} retry={retry} reportHref="#/report-issue" />}
    >
      {children}
    </ErrorBoundary>
  );
}

/** The page's fallback: what went wrong, and a way back that keeps the code. */
export function PageError({ error, retry, reportHref }: { error: Error; retry?: () => void; reportHref?: string }) {
  return (
    <div className="p-4" role="alert">
      <div className="alert alert-danger mb-0">
        <h5 className="alert-heading">Something went wrong</h5>
        <p className="mb-2">{branding.appName} ran into an error it didn't expect while showing this page:</p>
        <pre className="mb-3" style={{ whiteSpace: 'pre-wrap' }}>{error.message}</pre>
        <div className="d-flex flex-wrap gap-2 align-items-center">
          {retry && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                useStore.getState().reset();
                retry();
              }}
            >
              Clear the steps and try again
            </button>
          )}
          <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => window.location.reload()}>
            Reload the page (your code is lost)
          </button>
          {reportHref && <a href={reportHref} className="ms-1">Report this problem</a>}
        </div>
      </div>
    </div>
  );
}

/** The visualization's fallback: the step can't be drawn, but the editor and the other steps still work. */
export function StepError({ error }: { error: Error }) {
  return (
    <div className="alert alert-warning m-2" role="alert" style={{ fontSize: '0.875rem' }}>
      <strong>Couldn't draw this step.</strong> {error.message}
      <div className="text-muted mt-1">Step to another one, or click Visualize to run the code again.</div>
    </div>
  );
}
