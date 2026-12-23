import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ValueText from '../ValueText';
import { NAME_CUT } from '../../utils/valueDisplay';

describe('ValueText (#130)', () => {
  it('shows a short text as it is, on one line where it is squeezed', () => {
    expect(renderToStaticMarkup(<ValueText text='"k"' floor={24} />)).toBe('<span class="value-text" style="min-width:3ch">&quot;k&quot;</span>');
    expect(renderToStaticMarkup(<ValueText text={'"' + 'v'.repeat(100) + '"'} floor={16} />)).toContain('min-width:16ch');
  });

  it('says how long a long text is between its start and its end', () => {
    const html = renderToStaticMarkup(<ValueText text={`"${'a'.repeat(2000)}${'b'.repeat(1000)}"`} />);
    expect(html).toMatch(/a<button type="button" class="value-cut" title="Show all 3,000 characters">… \(3,000 characters\) …<\/button>b/);
    expect(html.length).toBeLessThan(500);
  });

  it("cuts a key or a card's title sooner", () => {
    expect(renderToStaticMarkup(<ValueText text={'k'.repeat(70)} cut={NAME_CUT} />)).toContain('(70 characters)');
    expect(renderToStaticMarkup(<ValueText text={'k'.repeat(70)} />)).not.toContain('button');
  });
});
