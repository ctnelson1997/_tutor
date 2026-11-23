import { describe, expect, it } from 'vitest';
import { focusKind, shortcutFor, type FocusKind } from '../shortcuts';

const key = (k: string, mods: { shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean } = {}) => ({
  key: k, shiftKey: !!mods.shift, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, metaKey: !!mods.meta,
});

describe('shortcutFor (#58)', () => {
  it('steps with the arrows and runs with Shift+Enter where nothing takes text', () => {
    expect(shortcutFor(key('ArrowRight'), 'other')).toBe('forward');
    expect(shortcutFor(key('ArrowLeft'), 'other')).toBe('back');
    expect(shortcutFor(key('Enter', { shift: true }), 'other')).toBe('run');
    expect(shortcutFor(key('Enter'), 'other')).toBeNull();
    expect(shortcutFor(key('a'), 'other')).toBeNull();
  });

  it('leaves every key to the stdin panel, a dialog field or an open dialog', () => {
    for (const focus of ['text-entry', 'dialog'] as FocusKind[]) {
      for (const press of [key('ArrowRight'), key('ArrowLeft'), key('Enter', { shift: true }), key('ArrowLeft', { shift: true })]) {
        expect(shortcutFor(press, focus), `${press.key} in ${focus}`).toBeNull();
      }
    }
  });

  it('in the code editor, only Shift+Enter: the arrows move the caret', () => {
    expect(shortcutFor(key('Enter', { shift: true }), 'code-editor')).toBe('run');
    expect(shortcutFor(key('ArrowRight'), 'code-editor')).toBeNull();
    expect(shortcutFor(key('ArrowLeft'), 'code-editor')).toBeNull();
  });

  it("leaves Ctrl, Alt and Meta combinations to the browser (Alt+← goes back)", () => {
    expect(shortcutFor(key('ArrowLeft', { alt: true }), 'other')).toBeNull();
    expect(shortcutFor(key('ArrowRight', { ctrl: true }), 'other')).toBeNull();
    expect(shortcutFor(key('Enter', { shift: true, meta: true }), 'code-editor')).toBeNull();
  });
});

describe('focusKind', () => {
  /** An element that is inside what the selectors it matches name. */
  const inside = (...matching: string[]) => ({
    closest: (selector: string) => (matching.some(m => selector.split(',').some(part => part.trim().startsWith(m))) ? {} : null),
  }) as unknown as EventTarget;

  it('tells the code editor, a text field, a dialog and anything else apart', () => {
    expect(focusKind(inside('.cm-editor', '[contenteditable]'))).toBe('code-editor');
    expect(focusKind(inside('textarea'))).toBe('text-entry');
    expect(focusKind(inside('input', '[role="dialog"]'))).toBe('text-entry');
    expect(focusKind(inside('[role="dialog"]'))).toBe('dialog');
    expect(focusKind(inside())).toBe('other');
    expect(focusKind(null)).toBe('other');
    expect(focusKind({} as EventTarget)).toBe('other');
  });
});
