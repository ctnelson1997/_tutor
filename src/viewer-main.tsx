import 'bootstrap/dist/css/bootstrap.min.css';
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { getEngine } from './engines/registry';
import { branding } from './config/branding';
import ViewerApp from './components/ViewerApp';
import ErrorBoundary, { PageError } from './components/ErrorBoundary';
import { loadExample } from './utils/viewerExamples';
import { CURRENT_EXAMPLE_SCHEMA_VERSION } from './types/viewer';
import type { ViewerExample } from './types/viewer';

const examples: ViewerExample[] = Array.isArray(window.__EXAMPLES__) ? window.__EXAMPLES__ : [];
const initial = examples[0];

// True if any example was produced by a newer engine than the one currently
// running. ViewerApp uses this to render a soft warning banner; we still try
// to render the data on a best-effort basis.
const schemaMismatch = examples.some(
  (ex) => typeof ex.schemaVersion === 'number' && ex.schemaVersion > CURRENT_EXAMPLE_SCHEMA_VERSION,
);

getEngine(branding.languageId);

if (initial) loadExample(initial);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary fallback={(error, retry) => <PageError error={error} retry={retry} />}>
      <ViewerApp examples={examples} schemaMismatch={schemaMismatch} />
    </ErrorBoundary>
  </StrictMode>,
);
