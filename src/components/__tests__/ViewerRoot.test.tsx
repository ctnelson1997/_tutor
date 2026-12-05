/**
 * What an exported file renders (#100), rendered on the server: the
 * server renderer uses no error boundaries, so anything in the viewer's tree
 * that throws (a router hook without a Router, as every exported file did
 * before #100) fails the test. The server render shows the store's initial
 * state (zustand's server snapshot), not the steps; exported files opened in
 * a browser, steps and all, are scripts/export-browser-check.ts.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ViewerExample } from '../../types/viewer';
import type { ExecutionSnapshot } from '../../types/snapshot';
import { packSnapshots } from '../../utils/snapshotPacking';
import { loadExample } from '../../utils/viewerExamples';

const STEPS: ExecutionSnapshot[] = [
  { step: 0, line: 1, callStack: [{ name: 'Global', variables: [] }], heap: [], stdout: [] },
  { step: 1, line: 2, callStack: [{ name: 'Global', variables: [{ name: 'x', value: { type: 'number', value: 1 } }] }], heap: [], stdout: ['1'] },
];
const EXAMPLES: ViewerExample[] = [
  { schemaVersion: 3, title: 'First', language: 'js', code: 'let x = 1;\nconsole.log(x);', packedSnapshots: packSnapshots(STEPS) },
  { schemaVersion: 2, title: 'Second', language: 'js', code: 'let y = 2;', snapshots: STEPS },
];

beforeAll(() => {
  // what App reads from the browser while rendering
  const media = { matches: false, addEventListener() {}, removeEventListener() {} };
  Object.assign(globalThis, { window: Object.assign(globalThis, { matchMedia: () => media }) });
});

describe('ViewerRoot', () => {
  it('renders an exported file, the app under a Router of its own, without throwing', async () => {
    const { default: ViewerRoot } = await import('../ViewerRoot');
    loadExample(EXAMPLES[0]);
    const html = renderToStaticMarkup(<ViewerRoot examples={EXAMPLES} />);
    // the app's control bar (which uses the router) and the viewer's link back
    expect(html).toContain('Visualize');
    expect(html).toContain('Open in JSTutor');
    // two examples: the picker, showing the first one's title
    expect(html).toContain('id="viewer-examples"');
    expect(html).toContain('First');
    expect(html).not.toContain('Something went wrong');
  });
});
