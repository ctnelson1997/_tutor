import { describe, it, expect } from 'vitest';
import { buildExportHtml, exportedStepsBytes, offlineNote, scriptSafeJson, slugifyFilename, ExportTemplateError } from '../exportHtml';
import type { ExecutionSnapshot } from '../../types/snapshot';
import type { ViewerExample } from '../../types/viewer';
import { exampleSnapshots } from '../viewerExamples';
import { scriptDataEnd } from './scriptData';

const SAMPLE_TEMPLATE = `<!doctype html>
<html><body>
<script id="tutor-examples">
  /* EXPORT_PLACEHOLDER_START */
  window.__EXAMPLES__ = [];
  /* EXPORT_PLACEHOLDER_END */
</script>
<script type="module" src="/src/viewer-main.tsx"></script>
</body></html>`;

const SAMPLE_SNAPSHOTS: ExecutionSnapshot[] = [
  { step: 0, line: 1, callStack: [], heap: [], stdout: [] },
  { step: 1, line: 2, callStack: [], heap: [], stdout: ['hi'] },
];

function evalExamples(html: string): unknown[] {
  // Capture the `window.__EXAMPLES__ = [...]` assignment from the rendered
  // template and evaluate it in an isolated stub `window` object.
  const match = html.match(/window\.__EXAMPLES__\s*=\s*(\[[\s\S]*?\]);/);
  if (!match) throw new Error('No window.__EXAMPLES__ assignment found in output');
  const fn = new Function(`return ${match[1]};`);
  return fn();
}

describe('buildExportHtml', () => {
  it('inserts the example into the placeholder and round-trips JSON', () => {
    const html = buildExportHtml(SAMPLE_TEMPLATE, {
      title: 'My example',
      language: 'js',
      code: 'let x = 1;',
      snapshots: SAMPLE_SNAPSHOTS,
    });
    const parsed = evalExamples(html) as ViewerExample[];
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      title: 'My example',
      language: 'js',
      code: 'let x = 1;',
    });
    expect(exampleSnapshots(parsed[0])).toEqual(SAMPLE_SNAPSHOTS);
  });

  it('writes the steps packed (#55), each shared part once, not as a plain list', () => {
    const frame = { name: 'Global', variables: Array.from({ length: 40 }, (_, i) => ({ name: `v${i}`, value: { type: 'number' as const, value: i } })) };
    const steps: ExecutionSnapshot[] = Array.from({ length: 200 }, (_, step) => ({ step, line: 1, callStack: [frame], heap: [], stdout: [] }));
    const [example] = evalExamples(buildExportHtml(SAMPLE_TEMPLATE, { title: 't', language: 'js', code: 'x', snapshots: steps })) as ViewerExample[];
    expect(example.snapshots).toBeUndefined();
    expect(Array.isArray(example.packedSnapshots?.table)).toBe(true);
    const back = exampleSnapshots(example);
    expect(back).toEqual(steps);
    expect(back[199].callStack[0]).toBe(back[0].callStack[0]);
    // the frame once: the file is far smaller than the steps as JSON
    expect(exportedStepsBytes(steps)).toBeLessThan(JSON.stringify(steps).length / 10);
    expect(exportedStepsBytes([])).toBe(0);
  });

  it('keeps why the recorded run stopped early, and adds nothing for a run that finished', () => {
    const error = { kind: 'exception' as const, message: 'java.lang.ArithmeticException: / by zero', line: 3, stderr: 'Exception in thread "main" …' };
    const withError = evalExamples(buildExportHtml(SAMPLE_TEMPLATE, {
      title: 'crash', language: 'java', code: 'x', snapshots: SAMPLE_SNAPSHOTS, error,
    })) as Array<{ error?: unknown }>;
    expect(withError[0].error).toEqual(error);
    const finished = evalExamples(buildExportHtml(SAMPLE_TEMPLATE, {
      title: 'fine', language: 'java', code: 'x', snapshots: SAMPLE_SNAPSHOTS,
    })) as Array<Record<string, unknown>>;
    expect('error' in finished[0]).toBe(false);
  });

  it('stamps schemaVersion on every payload it writes', async () => {
    const { CURRENT_EXAMPLE_SCHEMA_VERSION } = await import('../../types/viewer');
    const html = buildExportHtml(SAMPLE_TEMPLATE, {
      title: 'schema test',
      language: 'js',
      code: 'x',
      snapshots: [],
    });
    const parsed = evalExamples(html) as Array<{ schemaVersion: number }>;
    expect(parsed[0].schemaVersion).toBe(CURRENT_EXAMPLE_SCHEMA_VERSION);
  });

  it('preserves the EXPORT_PLACEHOLDER markers so future appends remain easy', () => {
    const html = buildExportHtml(SAMPLE_TEMPLATE, {
      title: 't',
      language: 'js',
      code: 'x',
      snapshots: [],
    });
    expect(html).toContain('EXPORT_PLACEHOLDER_START');
    expect(html).toContain('EXPORT_PLACEHOLDER_END');
  });

  it('throws ExportTemplateError when the examples script block is missing', () => {
    const bad = '<html><body>no markers here</body></html>';
    expect(() =>
      buildExportHtml(bad, { title: 't', language: 'js', code: 'x', snapshots: [] }),
    ).toThrow(ExportTemplateError);
  });

  it('throws when the examples script exists but the placeholder markers are gone', () => {
    const missingMarkers = `<html><body>
<script id="tutor-examples">window.__EXAMPLES__ = [];</script>
</body></html>`;
    expect(() =>
      buildExportHtml(missingMarkers, { title: 't', language: 'js', code: 'x', snapshots: [] }),
    ).toThrow(ExportTemplateError);
  });

  it('ignores marker strings that appear inside the bundled engine source', () => {
    // The bundled engine contains the literal marker strings as constants
    // (because exportHtml.ts itself is in the bundle). The splice must only
    // touch the dedicated <script id="tutor-examples"> block, not the engine.
    const templateWithEngineCollision = `<!doctype html>
<html><body>
<!-- TUTOR ENGINE BUNDLE — version 9.9.9 -->
<script type="module" data-tutor-engine="9.9.9">
  // ...bundled engine source includes the marker strings as JS constants:
  const _g="/* EXPORT_PLACEHOLDER_START */",jf="/* EXPORT_PLACEHOLDER_END */";
  // ...rest of engine...
</script>
<script id="tutor-examples">
  /* EXPORT_PLACEHOLDER_START */
  window.__EXAMPLES__ = [];
  /* EXPORT_PLACEHOLDER_END */
</script>
</body></html>`;
    const html = buildExportHtml(templateWithEngineCollision, {
      title: 'engine collision case',
      language: 'js',
      code: 'x',
      snapshots: [],
    });
    // Engine bundle must be untouched
    expect(html).toContain('const _g="/* EXPORT_PLACEHOLDER_START */"');
    expect(html).toContain('data-tutor-engine="9.9.9"');
    // Examples block must be spliced
    const parsed = evalExamples(html) as Array<{ title: string }>;
    expect(parsed).toHaveLength(1);
    expect(parsed[0].title).toBe('engine collision case');
  });


  it('keeps the rest of the template intact around the placeholder', () => {
    const html = buildExportHtml(SAMPLE_TEMPLATE, {
      title: 't',
      language: 'js',
      code: 'x',
      snapshots: [],
    });
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<script type="module" src="/src/viewer-main.tsx">');
  });
});

describe('scriptDataEnd (the test helper: where a browser ends a script element)', () => {
  const end = (body: string) => scriptDataEnd(body, 0);

  it('ends at the first </script, whatever its case, followed by a space, / or >', () => {
    expect(end('a</script>b')).toBe(1);
    expect(end('a</SCRIPT >b')).toBe(1);
    expect(end('a</Script/>b')).toBe(1);
    expect(end('a</scriptx>b</script>')).toBe(12);
    expect(end('nothing here')).toBe(-1);
  });

  it('keeps going past a </script> that <!-- and <script> put in the double-escaped state', () => {
    // <!-- enters the escaped state, <script> the double-escaped one, whose
    // </script> only goes back to escaped: the second </script> ends it.
    expect(end('<!--<script></script>x</script>y')).toBe(22);
    // --> leaves the escaped state before <script> could double-escape
    expect(end('<!-- --><script></script>')).toBe(16);
  });
});

describe('the export is safe inside its <script> element (#54)', () => {
  const NASTY = [
    '</script><img src=x onerror=alert(1)>',
    '</SCRIPT >',
    '<!--<script>',
    '<script>',
    '-->',
    'line\u2028separator\u2029paragraph',
    '& &amp; &lt;',
  ];

  /** The tutor-examples element as a browser parses it: its text and what follows it. */
  function examplesScript(html: string): { body: string; rest: string } {
    const open = '<script id="tutor-examples">';
    const start = html.lastIndexOf(open) + open.length;
    const endAt = scriptDataEnd(html, start);
    expect(endAt).toBeGreaterThan(-1);
    return { body: html.slice(start, endAt), rest: html.slice(endAt) };
  }

  function runScript(body: string): unknown[] {
    const window: { __EXAMPLES__?: unknown[] } = {};
    new Function('window', body)(window);
    return window.__EXAMPLES__ ?? [];
  }

  it.each(NASTY)('ends at the template\'s own </script> with %j in the code, stdin, output, heap and title', (text) => {
    const snapshots: ExecutionSnapshot[] = [{
      step: 0, line: 1,
      callStack: [{ name: 'Global', variables: [{ name: 's', value: { type: 'string', value: text } }] }],
      heap: [{ id: 'h1', objectType: 'array', properties: [{ key: '0', value: { type: 'string', value: text } }] }],
      stdout: [text],
      console: [{ text, stream: 'stderr' }],
    }];
    const html = buildExportHtml(SAMPLE_TEMPLATE, {
      title: text, language: 'js', code: `let s = ${JSON.stringify(text)};`, stdin: text, snapshots,
      error: { kind: 'exception', message: text, stderr: text },
    });
    const { body, rest } = examplesScript(html);
    // what follows is the template's own end tag and markup, none of the payload
    const templateRest = examplesScript(SAMPLE_TEMPLATE).rest;
    expect(rest).toBe(templateRest);
    // and the element's text is the payload, every string intact
    const [example] = runScript(body) as ViewerExample[];
    expect(example.title).toBe(text);
    expect(example.code).toContain(JSON.stringify(text));
    expect(example.stdin).toBe(text);
    expect(example.error?.message).toBe(text);
    expect(exampleSnapshots(example)).toEqual(snapshots);
  });

  it('writes none of < > & U+2028 U+2029 into the element', () => {
    const html = buildExportHtml(SAMPLE_TEMPLATE, {
      title: NASTY.join(''), language: 'js', code: NASTY.join('\n'), snapshots: [],
    });
    const { body, rest } = examplesScript(html);
    expect(rest).toBe(examplesScript(SAMPLE_TEMPLATE).rest);
    expect(body).not.toMatch(/[<>&\u2028\u2029]/);
  });

  it('scriptSafeJson is still JSON for the same value', () => {
    const value = { s: NASTY.join(''), n: [1, 2.5, null, true] };
    expect(JSON.parse(scriptSafeJson(value))).toEqual(value);
  });
});

describe('multi-example merge scenario', () => {
  it('exported HTML can be hand-edited to add a second example, and both parse', () => {
    const first = buildExportHtml(SAMPLE_TEMPLATE, {
      title: 'A',
      language: 'js',
      code: 'a',
      snapshots: SAMPLE_SNAPSHOTS,
    });
    const secondPayload = JSON.stringify({
      title: 'B',
      language: 'js',
      code: 'b',
      snapshots: SAMPLE_SNAPSHOTS,
    });
    // Simulate the user pasting a second entry between the array's last item
    // and the closing bracket — what the README will instruct them to do.
    const merged = first.replace(/(\}\s*)(\/\* Paste additional)/, `$1,\n  ${secondPayload}\n  $2`);

    const parsed = evalExamples(merged) as ViewerExample[];
    expect(parsed).toHaveLength(2);
    expect(parsed[0].title).toBe('A');
    expect(parsed[1].title).toBe('B');
    // the exported one packed, the pasted one a plain list as files before v3 have it: both load
    expect(exampleSnapshots(parsed[0])).toEqual(SAMPLE_SNAPSHOTS);
    expect(exampleSnapshots(parsed[1])).toEqual(SAMPLE_SNAPSHOTS);
  });
});

describe('offlineNote', () => {
  it("says a Python file needs the network to run code, as its engine stays on the CDN (#36)", () => {
    expect(offlineNote('py')).toMatch(/internet connection/);
    expect(offlineNote('py')).toMatch(/cdn\.jsdelivr\.net/);
  });

  it('says nothing for JavaScript and Java, whose engines are in the file', () => {
    expect(offlineNote('js')).toBeNull();
    expect(offlineNote('java')).toBeNull();
  });
});

describe('slugifyFilename', () => {
  it('lowercases and replaces spaces with hyphens', () => {
    expect(slugifyFilename('Hello World')).toBe('hello-world');
  });

  it('collapses repeated separators', () => {
    expect(slugifyFilename('foo --- bar')).toBe('foo-bar');
  });

  it('trims leading and trailing separators', () => {
    expect(slugifyFilename('  ?? foo bar ??  ')).toBe('foo-bar');
  });

  it('falls back to "visualization" for empty input', () => {
    expect(slugifyFilename('')).toBe('visualization');
    expect(slugifyFilename('???')).toBe('visualization');
  });
});
