import { packValue, unpackValue } from '../snapshotPacking';

/**
 * Pack a value as an export does, through JSON text, unpack it, and check the
 * result is the value as JSON would give it back (#55), with every part the
 * original shares one object in the result too. Walks both together, each
 * shared part once, so a 5,000-step run is checked in milliseconds. Returns
 * the packed table's entries and its JSON's length.
 */
export function packedRoundTrip(original: unknown): { entries: number; chars: number } {
  const packed = packValue(original);
  const text = JSON.stringify(packed);
  const back = unpackValue(JSON.parse(text));
  const seen = new Map<object, unknown>();
  const kept = (value: unknown) => value !== undefined && typeof value !== 'function' && typeof value !== 'symbol';
  const check = (a: unknown, b: unknown, path: string): void => {
    if (a === null || typeof a !== 'object') {
      const expected = !kept(a) || (typeof a === 'number' && !Number.isFinite(a)) ? null : a;
      if (!Object.is(b, expected) && !(expected === 0 && b === 0)) {
        throw new Error(`${path}: ${JSON.stringify(b)} instead of ${JSON.stringify(expected)}`);
      }
      return;
    }
    const known = seen.get(a);
    if (known !== undefined) {
      if (known !== b) throw new Error(`${path}: a part the steps share came back as two objects`);
      return;
    }
    seen.set(a, b);
    if (b === null || typeof b !== 'object') throw new Error(`${path}: ${JSON.stringify(b)} instead of an object`);
    if (Array.isArray(a)) {
      if (!Array.isArray(b) || b.length !== a.length) throw new Error(`${path}: not an array of ${a.length}`);
      a.forEach((element, i) => check(element, b[i], `${path}[${i}]`));
      return;
    }
    const record = a as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => kept(record[key]));
    const backKeys = Object.keys(b);
    if (keys.join() !== backKeys.join()) throw new Error(`${path}: keys ${backKeys.join()} instead of ${keys.join()}`);
    for (const key of keys) check(record[key], (b as Record<string, unknown>)[key], `${path}.${key}`);
  };
  check(original, back, 'value');
  return { entries: packed.table.length, chars: text.length };
}
