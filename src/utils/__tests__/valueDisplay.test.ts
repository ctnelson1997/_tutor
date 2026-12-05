import { describe, it, expect } from 'vitest';
import { escapeString, primitiveText, propertyKeyText } from '../valueDisplay';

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
