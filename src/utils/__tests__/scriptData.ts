/**
 * Where a <script> element ends, as a browser's HTML tokenizer finds it (#54):
 * the script data states of the WHATWG HTML standard (13.2.5.4 and
 * 13.2.5.15–13.2.5.31), including the escaped and double-escaped states that
 * `<!--` and `<script` inside a script enter. `start` is the index just after
 * the start tag's `>`; the result is the index of the `<` of the end tag that
 * ends the element, or -1 if nothing does.
 */
export function scriptDataEnd(html: string, start: number): number {
  type State =
    | 'data' | 'lt' | 'endOpen' | 'endName'
    | 'escStart' | 'escStartDash'
    | 'esc' | 'escDash' | 'escDashDash' | 'escLt' | 'escEndOpen' | 'escEndName'
    | 'dblStart' | 'dbl' | 'dblDash' | 'dblDashDash' | 'dblLt' | 'dblEnd';
  const isAlpha = (c: string) => /^[A-Za-z]$/.test(c);
  const isSpace = (c: string) => c === '\t' || c === '\n' || c === '\f' || c === ' ' || c === '\r';
  let state: State = 'data';
  let buffer = '';
  let tagStart = -1;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    switch (state) {
      case 'data':
        if (c === '<') { state = 'lt'; tagStart = i; }
        break;
      case 'lt':
        if (c === '/') { buffer = ''; state = 'endOpen'; }
        else if (c === '!') state = 'escStart';
        else { state = 'data'; i--; }
        break;
      case 'endOpen':
        if (isAlpha(c)) { state = 'endName'; i--; } else { state = 'data'; i--; }
        break;
      case 'endName':
      case 'escEndName':
        if (isSpace(c) || c === '/' || c === '>') {
          if (buffer === 'script') return tagStart;
          state = state === 'endName' ? 'data' : 'esc'; i--;
        } else if (isAlpha(c)) buffer += c.toLowerCase();
        else { state = state === 'endName' ? 'data' : 'esc'; i--; }
        break;
      case 'escStart':
        if (c === '-') state = 'escStartDash'; else { state = 'data'; i--; }
        break;
      case 'escStartDash':
        if (c === '-') state = 'escDashDash'; else { state = 'data'; i--; }
        break;
      case 'esc':
        if (c === '-') state = 'escDash';
        else if (c === '<') { state = 'escLt'; tagStart = i; }
        break;
      case 'escDash':
        if (c === '-') state = 'escDashDash';
        else if (c === '<') { state = 'escLt'; tagStart = i; }
        else state = 'esc';
        break;
      case 'escDashDash':
        if (c === '-') break;
        if (c === '<') { state = 'escLt'; tagStart = i; }
        else if (c === '>') state = 'data';
        else state = 'esc';
        break;
      case 'escLt':
        if (c === '/') { buffer = ''; state = 'escEndOpen'; }
        else if (isAlpha(c)) { buffer = ''; state = 'dblStart'; i--; }
        else { state = 'esc'; i--; }
        break;
      case 'escEndOpen':
        if (isAlpha(c)) { state = 'escEndName'; i--; } else { state = 'esc'; i--; }
        break;
      case 'dblStart':
        if (isSpace(c) || c === '/' || c === '>') state = buffer === 'script' ? 'dbl' : 'esc';
        else if (isAlpha(c)) buffer += c.toLowerCase();
        else { state = 'esc'; i--; }
        break;
      case 'dbl':
        if (c === '-') state = 'dblDash';
        else if (c === '<') state = 'dblLt';
        break;
      case 'dblDash':
        if (c === '-') state = 'dblDashDash';
        else if (c === '<') state = 'dblLt';
        else state = 'dbl';
        break;
      case 'dblDashDash':
        if (c === '-') break;
        if (c === '<') state = 'dblLt';
        else if (c === '>') state = 'data';
        else state = 'dbl';
        break;
      case 'dblLt':
        if (c === '/') { buffer = ''; state = 'dblEnd'; } else { state = 'dbl'; i--; }
        break;
      case 'dblEnd':
        if (isSpace(c) || c === '/' || c === '>') state = buffer === 'script' ? 'esc' : 'dbl';
        else if (isAlpha(c)) buffer += c.toLowerCase();
        else { state = 'dbl'; i--; }
        break;
    }
  }
  return -1;
}
