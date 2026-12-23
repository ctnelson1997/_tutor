/** What the About page says is true of the engine the site runs (#131). */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { LanguageEngine } from '../../types/engine';
import { jsEngine } from '../../engines/js';
import { javaEngine } from '../../engines/java';
import { runJava } from '../../engines/java/run';
import { runInVm } from '../../engines/js/__tests__/vmRun';
import { pyEngine } from '../../engines/py';
import { getTracerCode } from '../../engines/py/tracer';

const shown = vi.hoisted(() => ({ engine: undefined as LanguageEngine | undefined }));
vi.mock('../../engines/useEngine', () => ({ useEngine: () => shown.engine }));
const { default: AboutPage } = await import('../AboutPage');

const about = (engine: LanguageEngine) => {
  shown.engine = engine;
  return renderToStaticMarkup(<MemoryRouter><AboutPage /></MemoryRouter>);
};

describe('the About page', () => {
  it("promises condition badges where the engine's steps have them, and only there", () => {
    expect(about(jsEngine)).toContain('conditions show a <strong>true</strong>');
    expect(about(javaEngine)).not.toContain('conditions show a');
    expect(about(pyEngine)).not.toContain('conditions show a');
    // the tips every engine has
    expect(about(javaEngine)).toContain('flash yellow');
  });

  it("takes each engine at its word, so conditionBadges says what its steps have", () => {
    const js = runInVm('let x = 4;\nif (x > 3) x = 0;');
    const java = runJava('class Main { public static void main(String[] a) {\nint x = 4;\nif (x > 3) x = 0;\n} }', '');
    const badges = (reply: typeof js) => reply.type === 'result' && reply.snapshots.some(s => s.condition);
    expect(badges(js)).toBe(!!jsEngine.conditionBadges);
    expect(badges(java)).toBe(!!javaEngine.conditionBadges);
    expect(getTracerCode().includes('snapshot["condition"]')).toBe(!!pyEngine.conditionBadges);
  });
});
