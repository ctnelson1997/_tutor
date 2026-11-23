import { useEffect, useMemo } from 'react';
import { useParams, useLocation, Navigate } from 'react-router-dom';
import { decodeShareCode, linkLanguage } from '../utils/share';
import { useStore } from '../store/useStore';
import { runCode } from '../engine/executor';
import App from '../App';
import UnknownLanguage from '../components/UnknownLanguage';

export default function EmbedPage() {
  const { encoded, lang } = useParams<{ encoded: string; lang?: string }>();
  const location = useLocation();
  const setCode = useStore((s) => s.setCode);
  const setHideFunctions = useStore((s) => s.setHideFunctions);
  const setLanguage = useStore((s) => s.setLanguage);
  const setStdin = useStore((s) => s.setStdin);
  const reset = useStore((s) => s.reset);

  // The language the link names (the build target for legacy links), or null for one this build doesn't run
  const language = linkLanguage(lang);

  const shared = useMemo(() => (encoded ? decodeShareCode(encoded) : null), [encoded]);
  const code = shared?.code ?? null;

  useEffect(() => {
    if (code && language) {
      reset();
      setLanguage(language);
      setCode(code);
      // the author's input, read when the code runs (#59)
      setStdin(shared?.stdin ?? '');
      const params = new URLSearchParams(location.search);
      if (params.get('hf') === '1') setHideFunctions(true);
      runCode(code);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [encoded, language]);

  if (language === null) return <UnknownLanguage lang={lang ?? ''} />;
  if (!code) return <Navigate to="/" replace />;

  return <App embed />;
}
