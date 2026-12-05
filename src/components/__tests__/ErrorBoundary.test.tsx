/**
 * The error boundary's own logic (#55). React's server renderer doesn't use
 * error boundaries, and the tests have no DOM, so these check the state
 * transitions React drives and what each state renders; catching a real
 * render error is checked in a browser (the PR's verification).
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ErrorBoundary, { PageError, StepError } from '../ErrorBoundary';

const fallback = (error: Error) => <b>caught: {error.message}</b>;

describe('ErrorBoundary', () => {
  it('keeps what was thrown as an Error, whatever it was', () => {
    const error = new TypeError('bad');
    expect(ErrorBoundary.getDerivedStateFromError(error)).toEqual({ error });
    expect(ErrorBoundary.getDerivedStateFromError('a string').error).toEqual(new Error('a string'));
  });

  it('gives the children another try when a reset key changes, and only then', () => {
    const snapshots: unknown[] = [];
    const errored = { error: new Error('x'), keys: [snapshots, 3] };
    expect(ErrorBoundary.getDerivedStateFromProps({ fallback, children: null, resetKeys: [snapshots, 3] }, errored)).toBeNull();
    expect(ErrorBoundary.getDerivedStateFromProps({ fallback, children: null, resetKeys: [snapshots, 4] }, errored))
      .toEqual({ error: null, keys: [snapshots, 4] });
    // another list of steps, even an equal one, is another run
    expect(ErrorBoundary.getDerivedStateFromProps({ fallback, children: null, resetKeys: [[], 3] }, errored))
      .toEqual({ error: null, keys: [[], 3] });
    expect(ErrorBoundary.getDerivedStateFromProps({ fallback, children: null }, { error: null, keys: undefined })).toBeNull();
  });

  it('renders its children, or the fallback once they threw', () => {
    const boundary = new ErrorBoundary({ fallback, children: <i>drawing</i> });
    expect(renderToStaticMarkup(<>{boundary.render()}</>)).toBe('<i>drawing</i>');
    boundary.state = { error: new Error('no such heap object'), keys: undefined };
    expect(renderToStaticMarkup(<>{boundary.render()}</>)).toBe('<b>caught: no such heap object</b>');
  });
});

describe('the fallbacks', () => {
  it("the page's says what went wrong, offers to try again keeping the code, and links the report page", () => {
    const html = renderToStaticMarkup(<PageError error={new Error('Invalid string length')} retry={() => {}} reportHref="#/report-issue" />);
    expect(html).toContain('Something went wrong');
    expect(html).toContain('Invalid string length');
    expect(html).toContain('Clear the steps and try again');
    expect(html).toContain('Reload the page');
    expect(html).toContain('href="#/report-issue"');
    const bare = renderToStaticMarkup(<PageError error={new Error('x')} />);
    expect(bare).not.toContain('try again');
    expect(bare).not.toContain('Report');
  });

  it("the visualization's says the step can't be drawn", () => {
    const html = renderToStaticMarkup(<StepError error={new Error('Cannot read properties of undefined')} />);
    expect(html).toContain("Couldn&#x27;t draw this step.");
    expect(html).toContain('Cannot read properties of undefined');
  });
});
