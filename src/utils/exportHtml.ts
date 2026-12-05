import type { ExecutionSnapshot, RunError } from '../types/snapshot';
import type { LanguageId } from '../types/engine';
import type { ViewerExample } from '../types/viewer';
import { CURRENT_EXAMPLE_SCHEMA_VERSION } from '../types/viewer';
import { packSnapshots } from './snapshotPacking';

const PLACEHOLDER_START = '/* EXPORT_PLACEHOLDER_START */';
const PLACEHOLDER_END = '/* EXPORT_PLACEHOLDER_END */';
// Built from char fragments so the literal string never appears verbatim in
// THIS source file. Critical: if the bundled engine contained the literal
// chars `<script id="tutor-examples">` anywhere (e.g. in an error message),
// the splice would false-match inside the engine bundle and corrupt it.
// We anchor on these fragments + lastIndexOf so the *last* occurrence wins.
const SCRIPT_OPEN = '<' + 'script id="tutor-examples">';
const SCRIPT_CLOSE = '<' + '/script>';

export class ExportTemplateError extends Error {}

/**
 * Fetch the prebuilt viewer template for a language. The viewer-<lang>.html
 * file is deployed alongside the main site and contains the entire React
 * app bundle inlined via vite-plugin-singlefile.
 */
export async function fetchViewerTemplate(language: LanguageId): Promise<string> {
  const url = `./viewer-${language}.html`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new ExportTemplateError(
      `Could not load viewer template (${url} → ${res.status}). The site may be missing its viewer build — run "npm run build:viewer:${language}".`,
    );
  }
  return res.text();
}

export interface ExportInput {
  title: string;
  slug?: string;
  language: LanguageId;
  code: string;
  snapshots: ExecutionSnapshot[];
  stdin?: string;
  /** Why the run stopped early, if it did. */
  error?: RunError;
}

/**
 * JSON for the inside of a <script> element (#54): the same value, but with
 * `<`, `>` and `&` written as \u escapes, so the HTML tokenizer never sees
 * `</script` or `<!--` in it (either would end the element early, or keep it
 * from ending, and the rest would be parsed as HTML), and U+2028 and U+2029
 * escaped too (line terminators to older JavaScript engines). JSON has those
 * characters only inside strings, where the escapes mean the same characters.
 */
export function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => {
    return '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0');
  });
}

/** The example as an exported file stores it in `window.__EXAMPLES__`: its steps packed (#55). */
export function examplePayload(example: ExportInput): ViewerExample {
  return {
    schemaVersion: CURRENT_EXAMPLE_SCHEMA_VERSION,
    title: example.title,
    slug: example.slug,
    language: example.language,
    code: example.code,
    packedSnapshots: packSnapshots(example.snapshots),
    ...(example.stdin ? { stdin: example.stdin } : {}),
    ...(example.error ? { error: example.error } : {}),
  };
}

/**
 * Splice the example data into the viewer template by rewriting the contents
 * of the dedicated tutor-examples script block. The placeholder markers
 * inside that block are preserved so users can paste additional entries
 * before the END marker to merge multiple exports.
 */
export function buildExportHtml(template: string, example: ExportInput): string {
  // Use lastIndexOf so a false-positive opening tag inside the engine bundle
  // (e.g. a string literal mentioning the marker) doesn't shadow the real
  // placeholder block, which is always emitted at the bottom of viewer.html.
  const openIdx = template.lastIndexOf(SCRIPT_OPEN);
  if (openIdx === -1) {
    throw new ExportTemplateError('Viewer template is missing the tutor-examples script block.');
  }
  const bodyStart = openIdx + SCRIPT_OPEN.length;
  const closeIdx = template.indexOf(SCRIPT_CLOSE, bodyStart);
  if (closeIdx === -1) {
    throw new ExportTemplateError('Viewer template tutor-examples block is not closed.');
  }
  const body = template.slice(bodyStart, closeIdx);
  if (!body.includes(PLACEHOLDER_START) || !body.includes(PLACEHOLDER_END)) {
    throw new ExportTemplateError('Viewer template is missing the example placeholder markers.');
  }

  const json = scriptSafeJson(examplePayload(example));
  const newBody = [
    '',
    `      ${PLACEHOLDER_START}`,
    '      window.__EXAMPLES__ = [',
    `        ${json}`,
    '        /* Paste additional example objects here, separated by commas. */',
    '      ];',
    `      ${PLACEHOLDER_END}`,
    '    ',
  ].join('\n');

  return template.slice(0, bodyStart) + newBody + template.slice(closeIdx);
}

/**
 * About how many bytes the steps add to an exported file (#55): their packed
 * table as the file writes it. The export dialog shows it when it opens, never
 * while rendering, since it walks every step.
 */
export function exportedStepsBytes(snapshots: ExecutionSnapshot[]): number {
  if (snapshots.length === 0) return 0;
  return new Blob([scriptSafeJson(packSnapshots(snapshots))]).size;
}

/**
 * Trigger a browser download of the given HTML string.
 */
export function downloadHtml(html: string, filename: string): void {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.html') ? filename : `${filename}.html`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Slugify a free-form title for use as a filename. Lowercases, replaces
 * non-alphanumerics with hyphens, collapses repeats, trims.
 */
/**
 * What the export dialog says about using the file offline, for a language
 * whose engine the viewer fetches (#36's decision: Python's Pyodide stays on
 * the CDN, about 12 MB, rather than making each file about 19.6 MB); null
 * when the file needs nothing else.
 */
export function offlineNote(language: LanguageId): string | null {
  if (language !== 'py') return null;
  return 'The file shows these steps without a network connection, but running Python code in it loads the Python engine (Pyodide, about 12 MB) from cdn.jsdelivr.net, so editing and running the code needs an internet connection.';
}

export function slugifyFilename(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'visualization';
}
