import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string';
import { isLanguageId } from '../engines/registry';
import { branding } from '../config/branding';
import type { LanguageId } from '../types/engine';

/**
 * The language a share or embed link is for (#55): the one its `:lang` part
 * names when this build runs it, this build's own for a legacy link without
 * one, and null for anything else (`constructor`, or `py` on JSTutor), which
 * the page reports instead of running the code as another language.
 */
export function linkLanguage(lang: string | undefined): LanguageId | null {
  if (lang === undefined) return branding.languageId;
  return isLanguageId(lang) ? lang : null;
}

/**
 * Share link payload versions. Bump when the encoded payload changes, and
 * keep decoding the old ones.
 *   v1  the code alone
 *   v2  { code, stdin } as JSON (#59): a program that reads input (Java's
 *       Scanner, Python's input()) runs with its author's input. A link for
 *       a program without input is still v1, as it always was.
 */
const SHARE_VERSION = 2;

const VERSION_PREFIX_RE = /^v(\d+)~/;

/** What a share or embed link carries: the code, and the stdin panel's text (#59). */
export interface SharedProgram {
  code: string;
  stdin: string;
}

/**
 * Encode a program into a versioned, URL-safe compressed string:
 * `v1~<lz(code)>` without input, `v2~<lz(JSON { code, stdin })>` with it.
 */
export function encodeShareCode(code: string, stdin = ''): string {
  if (stdin === '') return `v1~${compressToEncodedURIComponent(code.trim())}`;
  return `v${SHARE_VERSION}~${compressToEncodedURIComponent(JSON.stringify({ code: code.trim(), stdin }))}`;
}

/**
 * Decode a share string back into its program: a v2 link's code and input,
 * a v1 or legacy (unversioned) link's code with no input. Null for a link
 * that doesn't decode, or comes from a newer version.
 */
export function decodeShareCode(encoded: string): SharedProgram | null {
  try {
    const match = VERSION_PREFIX_RE.exec(encoded);
    if (!match) {
      // Legacy link with no version prefix — decode directly (v1 format)
      const code = decompressFromEncodedURIComponent(encoded);
      return code === null ? null : { code, stdin: '' };
    }
    const version = Number(match[1]);
    const payload = decompressFromEncodedURIComponent(encoded.slice(match[0].length));
    if (payload === null) return null;
    if (version === 1) return { code: payload, stdin: '' };
    if (version === 2) {
      const parsed: unknown = JSON.parse(payload);
      if (parsed === null || typeof parsed !== 'object') return null;
      const { code, stdin } = parsed as Record<string, unknown>;
      if (typeof code !== 'string' || (stdin !== undefined && typeof stdin !== 'string')) return null;
      return { code, stdin: stdin ?? '' };
    }
    // Unknown future version — return null so callers show an error
    return null;
  } catch {
    return null;
  }
}

/** What a link says: the program, its language, and whether it is drawn without its functions. */
export interface LinkedProgram extends SharedProgram {
  language: LanguageId;
  hideFunctions: boolean;
}

/** The part of a link after the site's address: `#/share/js/v1~…`, or `#/embed/…`, with `?hf=1` where functions are hidden. */
export function linkTo(page: 'share' | 'embed', { language, code, stdin, hideFunctions }: LinkedProgram): string {
  return `#/${page}/${language}/${encodeShareCode(code, stdin)}${hideFunctions ? '?hf=1' : ''}`;
}
