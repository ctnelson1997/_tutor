import { useMemo, useState } from 'react';
import { branding } from '../config/branding';
import { FULL_CUT, VALUE_CUT, cutText, type Cut } from '../utils/valueDisplay';

interface Props {
  /** The value as it is shown: `primitiveText`'s, a key's, a label's. */
  text: string;
  /** How much of a long text shows until it is clicked. */
  cut?: Cut;
  /** How narrow the text may be squeezed, in characters, before its surroundings give way (a text shorter than that stays on one line). */
  floor?: number;
}

/**
 * A value's text. A long one shows its start, its length and its end (#130),
 * and all of it once the length is clicked, so a string of 3,000 characters
 * doesn't push everything else out of sight. In a cell or a table (`floor`)
 * it is never squeezed to a character a line by a longer neighbor.
 */
export default function ValueText({ text, cut = VALUE_CUT, floor }: Props) {
  const [open, setOpen] = useState(false);
  const short = useMemo(() => cutText(text, cut, branding.languageId === 'py'), [text, cut]);
  // Even opened, a text of millions of characters would stall the page.
  const full = useMemo(() => (open ? cutText(text, FULL_CUT) : null), [open, text]);
  const shown = open ? full : short;
  const length = short && `${short.length.toLocaleString('en-US')} characters`;

  return (
    <span className="value-text" style={floor ? { minWidth: `${Math.min(text.length, floor)}ch` } : undefined}>
      {shown ? shown.head : text}
      {short && !open && (
        <button
          type="button"
          className="value-cut"
          title={`Show all ${length}`}
          onClick={() => setOpen(true)}
          // the card it is in is dragged from anywhere on it, and put back by a double click
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          … ({length}) …
        </button>
      )}
      {full && <span className="value-cut"> … (too long to show in full) … </span>}
      {shown?.tail}
      {open && (
        <button
          type="button"
          className="value-cut"
          onClick={() => setOpen(false)}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          show less
        </button>
      )}
    </span>
  );
}
