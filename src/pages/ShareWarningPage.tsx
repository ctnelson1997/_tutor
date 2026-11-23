import { useCallback, useMemo } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { Card, Button, Alert } from 'react-bootstrap';
import CodeMirror from '@uiw/react-codemirror';
import { EditorView } from '@codemirror/view';
import { decodeShareCode, linkLanguage } from '../utils/share';
import { useStore } from '../store/useStore';
import { useEngine } from '../engines/useEngine';
import { branding } from '../config/branding';
import UnknownLanguage from '../components/UnknownLanguage';
import type { CodeFlag } from '../types/engine';

export default function ShareWarningPage() {
  const { encoded, lang } = useParams<{ encoded: string; lang?: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const setCode = useStore((s) => s.setCode);
  const setHideFunctions = useStore((s) => s.setHideFunctions);
  const setLanguage = useStore((s) => s.setLanguage);
  const setStdin = useStore((s) => s.setStdin);
  const reset = useStore((s) => s.reset);

  // The language the link names (the build target for legacy links), or null for one this build doesn't run
  const linkLang = linkLanguage(lang);
  const language = linkLang ?? branding.languageId;

  const shared = useMemo(() => (encoded ? decodeShareCode(encoded) : null), [encoded]);
  const code = shared?.code ?? null;
  const stdin = shared?.stdin ?? '';

  const engine = useEngine(language);

  const flags: CodeFlag[] = useMemo(() => {
    if (!code) return [];
    return engine?.analyzeCode?.(code) ?? [];
  }, [code, engine]);

  const extensions = useMemo(
    () => [engine?.editorExtension() ?? [], EditorView.editable.of(false)],
    [engine],
  );

  const handleRunCode = useCallback(() => {
    if (code) {
      reset();
      setLanguage(language);
      setCode(code);
      // the author's input, read when the code runs (#59)
      setStdin(stdin);
      const params = new URLSearchParams(location.search);
      if (params.get('hf') === '1') setHideFunctions(true);
      navigate('/');
    }
  }, [code, stdin, reset, setLanguage, language, setCode, setStdin, setHideFunctions, location.search, navigate]);

  const handleCancel = useCallback(() => {
    navigate('/');
  }, [navigate]);

  if (linkLang === null) return <UnknownLanguage lang={lang ?? ''} />;

  if (!code) {
    return (
      <div className="warning-page p-4">
        <Alert variant="danger">
          <Alert.Heading>Invalid Share Link</Alert.Heading>
          <p>The shared code could not be decoded. The link may be corrupted.</p>
          <Button variant="primary" onClick={handleCancel}>
            Go to {branding.appName}
          </Button>
        </Alert>
      </div>
    );
  }

  return (
    <div className="warning-page p-4">
      <Card>
        <Card.Header className="bg-warning text-dark">
          <h5 className="mb-0">⚠ You're about to run someone else's code</h5>
        </Card.Header>
        <Card.Body>
          <p>
            This code will execute in your browser.{' '}
            <strong>Only run code from people you trust.</strong>
          </p>

          {/* The check is a heuristic (#95): say so, whatever it found */}
          {engine?.analyzeCode && (
            <p className="mb-2">
              {flags.length > 0
                ? 'An automatic check of the code found the following, but it can also miss things:'
                : 'An automatic check of the code found nothing unusual, but it can miss things.'}
            </p>
          )}

          {/* Static analysis flags */}
          {flags.length > 0 ? (
            flags.map((flag, i) => (
              <Alert key={i} variant="warning" className="py-1 px-2 mb-1" style={{ fontSize: '0.85rem' }}>
                ⚠ {flag.message}
              </Alert>
            ))
          ) : (
            <></>
          )}

          {/* Read-only code preview */}
          <div className="border rounded my-3" style={{ maxHeight: '400px', overflow: 'auto' }}>
            <CodeMirror
              value={code}
              extensions={extensions}
              theme="light"
              readOnly={true}
              basicSetup={{
                lineNumbers: true,
                highlightActiveLine: false,
                foldGutter: false,
              }}
            />
          </div>

          {stdin !== '' && (
            <div className="mb-3">
              <div className="text-muted mb-1" style={{ fontSize: '0.85rem' }}>Input it reads (stdin):</div>
              <pre className="border rounded p-2 mb-0" style={{ maxHeight: '200px', overflow: 'auto', fontSize: '0.85rem' }}>{stdin}</pre>
            </div>
          )}

          <div className="d-flex gap-2">
            <Button variant="success" onClick={handleRunCode}>
              View & Run Code
            </Button>
            <Button variant="outline-secondary" onClick={handleCancel}>
              Cancel
            </Button>
          </div>
        </Card.Body>
      </Card>
    </div>
  );
}
