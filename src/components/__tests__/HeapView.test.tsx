import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { HeapCard } from '../HeapView';
import type { HeapObject } from '../../types/snapshot';

const card = (obj: HeapObject) => renderToStaticMarkup(<HeapCard obj={obj} changedKeys={new Set()} step={1} typeConfig={{}} />);
/** What each cell of an array, list or set shows. */
const cells = (html: string) => [...html.matchAll(/<div class="array-cell">(.*?)<\/div>/g)].map(m => m[1].replace(/<[^>]*>/g, ' ').trim().replace(/\s+/g, ' '));

describe('a heap card', () => {
  it("shows the attributes of a class that extends a list or a set under its elements (#118)", () => {
    const list = card({ id: '1', objectType: 'list', label: 'Roster', properties: [
      { key: '0', value: { type: 'string', value: 'Mia' } }, { key: '1', value: { type: 'string', value: 'Bo' } }, { key: '.title', value: { type: 'string', value: 'Team' } },
    ] });
    expect(cells(list)).toEqual(['0 &quot;Mia&quot;', '1 &quot;Bo&quot;']);
    expect(list).toMatch(/<table.*\.title.*Team/);
    const set = card({ id: '2', objectType: 'set', label: 'Tags', properties: [{ key: '0', value: { type: 'number', value: 1 } }, { key: '.k', value: { type: 'number', value: 3 } }] });
    expect(cells(set)).toEqual(['1']);
    expect(set).toMatch(/<table.*\.k.*3/);
  });

  it('shows no table for a plain list or set, and an empty one as empty', () => {
    expect(card({ id: '1', objectType: 'list', label: 'ArrayList', properties: [{ key: '0', value: { type: 'number', value: 1 } }] })).not.toContain('<table');
    expect(cells(card({ id: '1', objectType: 'set', label: 'Tags', properties: [{ key: '.k', value: { type: 'number', value: 3 } }] }))).toEqual([]);
    expect(card({ id: '1', objectType: 'set', label: 'Tags', properties: [{ key: '.k', value: { type: 'number', value: 3 } }] })).toContain('empty');
  });

  it("shows a property as it is read, without a call's parentheses (#61)", () => {
    const fn = (label: string) => card({ id: '1', objectType: 'function', label, properties: [] });
    expect(fn('@property area')).toMatch(/@property area</);
    expect(fn('@cached_property big')).toMatch(/@cached_property big</);
    expect(fn('str.upper')).toMatch(/str\.upper\(\)</);
  });
});
