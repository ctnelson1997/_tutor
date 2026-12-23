import { describe, it, expect } from 'vitest';
import { FULL_CUT, NAME_CUT, VALUE_CUT, cutText, escapeString, primitiveText, propertyKeyText } from '../valueDisplay';
import { stringLiteral } from '../../engines/java/literals';

describe('primitiveText', () => {
  it("uses the engine's own rendering when there is one", () => {
    expect(primitiveText({ type: 'string', value: 'B', display: "'B'" })).toBe("'B'");
    expect(primitiveText({ type: 'number', value: 5, display: '5.0' })).toBe('5.0');
    expect(primitiveText({ type: 'string', value: 'a\nb', display: '"a\nb"' })).toBe('"a\nb"');
  });

  it('otherwise renders by type, as the JS and Python engines expect', () => {
    expect(primitiveText({ type: 'string', value: 'hi' })).toBe('"hi"');
    expect(primitiveText({ type: 'number', value: 5 })).toBe('5');
    expect(primitiveText({ type: 'boolean', value: true })).toBe('true');
    expect(primitiveText({ type: 'null', value: null })).toBe('null');
    expect(primitiveText({ type: 'undefined', value: null })).toBe('undefined');
    expect(primitiveText({ type: 'bigint', value: '9007199254740993' })).toBe('9007199254740993');
    // An array's hole (JS, #48)
    expect(primitiveText({ type: 'empty', value: null })).toBe('empty');
  });
});

describe('strings told apart (#57)', () => {
  const str = (value: string) => primitiveText({ type: 'string', value });
  const BS = '\\';

  it("shows the issue's strings each as a different text", () => {
    const strings = ['a  b', 'a b', 'line1\nline2', 'line1 line2', 'x\ty', 'x y', '   ', ' ', '', 'say "hi"', `back${BS}slash`];
    const shown = strings.map(str);
    expect(new Set(shown).size).toBe(strings.length);
    expect(shown).toEqual([
      '"a  b"', '"a b"', `"line1${BS}nline2"`, '"line1 line2"', `"x${BS}ty"`, '"x y"', '"   "', '" "', '""',
      `"say ${BS}"hi${BS}""`, `"back${BS}${BS}slash"`,
    ]);
  });

  it('writes control characters as escapes, and leaves other text as it is', () => {
    const controls = 'a' + String.fromCharCode(0) + 'b' + String.fromCharCode(27) + String.fromCharCode(127) + '\r';
    expect(escapeString(controls)).toBe(`a${BS}x00b${BS}x1b${BS}x7f${BS}r`);
    const plain = 'héllo wörld → ✓';
    expect(escapeString(plain)).toBe(plain);
  });

  it('names a property as it is, unless it would look like another name: then quoted as a string', () => {
    expect(propertyKeyText('name')).toBe('name');
    expect(propertyKeyText('a b')).toBe('a b');
    expect(propertyKeyText('(50 more)')).toBe('(50 more)');
    expect(propertyKeyText('Animal.sound')).toBe('Animal.sound');
    expect(propertyKeyText('')).toBe('""');
    expect(propertyKeyText(' a')).toBe('" a"');
    expect(propertyKeyText('a\nb')).toBe(`"a${BS}nb"`);
    expect(propertyKeyText('\t')).toBe(`"${BS}t"`);
  });
});

describe('cutText (#130)', () => {
  const str = (value: string) => primitiveText({ type: 'string', value });

  it('leaves a text that fits alone', () => {
    expect(cutText(str('v'.repeat(238)), VALUE_CUT)).toBeNull();
    expect(cutText('12345', VALUE_CUT)).toBeNull();
    expect(cutText('a key', NAME_CUT)).toBeNull();
  });

  it("gives a long string's start and end, and its length as the program sees it", () => {
    const cut = cutText(str(`${'a'.repeat(1500)}${'b'.repeat(1500)}`), VALUE_CUT)!;
    expect(cut).toEqual({ head: `"${'a'.repeat(159)}`, tail: `${'b'.repeat(39)}"`, length: 3000 });
    // a map's key, shorter
    expect(cutText(str('k'.repeat(100)), NAME_CUT)).toEqual({ head: `"${'k'.repeat(35)}`, tail: `${'k'.repeat(11)}"`, length: 100 });
  });

  it('shows a difference at the end of two long strings', () => {
    const shown = (s: string) => { const { head, tail } = cutText(str(s), VALUE_CUT)!; return head + tail; };
    expect(shown('v'.repeat(400) + 'x')).not.toBe(shown('v'.repeat(400) + 'y'));
  });

  it('never cuts inside an escape, and counts one as the character it is', () => {
    for (const [c, text] of [['\n', str], ['\x1b', str], ['"', str], ['\\', str], ['\u0001', stringLiteral]] as const) {
      const escape = text(c).slice(1, -1);
      for (const shift of ['', 'a', 'ab', 'abc', 'abcd', 'abcde']) {
        const { head, tail, length } = cutText(text(shift + c.repeat(500)), VALUE_CUT)!;
        expect(length).toBe(shift.length + 500);
        expect(head.slice(1 + shift.length).replaceAll(escape, '')).toBe('');
        expect(tail.slice(0, -1).replaceAll(escape, '')).toBe('');
        expect(head.length).toBeGreaterThan(VALUE_CUT.head - 6);
        expect(tail.length).toBeGreaterThan(VALUE_CUT.tail - 6);
      }
    }
  });

  it("keeps an emoji whole, and counts it as the language does (JavaScript's and Java's length 2, Python's 1)", () => {
    const smile = '\u{1F600}';
    for (const shift of ['', 'a']) {
      const cut = cutText(str(shift + smile.repeat(300)), VALUE_CUT)!;
      expect([...cut.head + cut.tail].every(c => c === smile || c === '"' || c === 'a')).toBe(true);
      expect(cut.length).toBe(shift.length + 600);
      expect(cutText(str(shift + smile.repeat(300)), VALUE_CUT, true)!.length).toBe(shift.length + 300);
    }
  });

  it('cuts any other text by its characters: a big number, bytes, a lambda', () => {
    const digits = '7'.repeat(5000);
    expect(cutText(digits, VALUE_CUT)).toEqual({ head: '7'.repeat(160), tail: '7'.repeat(40), length: 5000 });
    expect(cutText(`b'${'\\x00'.repeat(100)}'`, VALUE_CUT)!.length).toBe(403);
  });

  it('is quick on a string of millions of characters', () => {
    const text = str('ACGT'.repeat(1_000_000));
    const start = performance.now();
    expect(cutText(text, VALUE_CUT)!.length).toBe(4_000_000);
    expect(cutText(text, FULL_CUT)!.head).toHaveLength(FULL_CUT.head);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
