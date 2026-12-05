import type { ExecutionSnapshot } from '../types/snapshot';

/**
 * Steps as an exported file stores them (#55): a table of every distinct
 * object, array and primitive of the steps, each once, children before
 * parents. An array entry's elements and an object entry's values are the
 * indices of earlier entries; anything else is a primitive; the last entry is
 * the list of steps. So a frame, a heap object or an output list that many
 * steps share (#18, #39, #49) is written once, as the worker posted it, where
 * plain JSON writes it again for every step: a 50 x 50 grid filled cell by
 * cell is a few MB this way and more than V8's longest string as JSON.
 *
 * An array entry whose first element is negative, -(k + 1), extends entry k:
 * its elements are entry k's, then the rest of its own (indices are never
 * negative). A list that grows from step to step (the output so far, a list
 * being appended to) then costs what it gained, not all of it again: a
 * 2,500-line print loop is under 1 MB, where every step's output in full was
 * 17.6 MB.
 */
export interface PackedSnapshots {
  table: unknown[];
}

/**
 * Pack a JSON-shaped value: the same value JSON.stringify would write
 * (undefined, functions and symbols left out of objects and written as null
 * in arrays, NaN and the infinities as null), with each object and array that
 * appears more than once kept as one entry, and each primitive.
 */
export function packValue(root: unknown): PackedSnapshots {
  const table: unknown[] = [];
  const objects = new Map<object, number>();
  const primitives = new Map<unknown, number>();
  const visiting = new Set<object>();
  // The last array entry packed with each first element: what the next one may extend.
  const lastByFirst = new Map<number, { index: number; elements: number[] }>();

  const primitive = (value: unknown): number => {
    const known = primitives.get(value);
    if (known !== undefined) return known;
    table.push(value);
    primitives.set(value, table.length - 1);
    return table.length - 1;
  };

  const omitted = (value: unknown) =>
    value === undefined || typeof value === 'function' || typeof value === 'symbol';

  const visit = (value: unknown): number => {
    if (value === null || typeof value !== 'object') {
      if (omitted(value)) return primitive(null);
      if (typeof value === 'number' && !Number.isFinite(value)) return primitive(null);
      if (typeof value === 'bigint') throw new TypeError('Do not know how to pack a BigInt');
      return primitive(value);
    }
    const known = objects.get(value);
    if (known !== undefined) return known;
    if (visiting.has(value)) throw new TypeError('Cannot pack a cyclic structure');
    visiting.add(value);
    let entry: unknown;
    let elements: number[] | null = null;
    if (Array.isArray(value)) {
      elements = value.map((element) => visit(element));
      entry = elements;
      const base = elements.length > 1 ? lastByFirst.get(elements[0]) : undefined;
      if (base && base.elements.length >= 2 && base.elements.length <= elements.length && base.elements.every((e, i) => e === elements![i])) {
        entry = [-(base.index + 1), ...elements.slice(base.elements.length)];
      }
    } else {
      // no prototype, so a key like __proto__ is a key
      const fields: Record<string, number> = Object.create(null);
      for (const key of Object.keys(value)) {
        const field = (value as Record<string, unknown>)[key];
        if (!omitted(field)) fields[key] = visit(field);
      }
      entry = fields;
    }
    visiting.delete(value);
    table.push(entry);
    objects.set(value, table.length - 1);
    if (elements && elements.length > 0) lastByFirst.set(elements[0], { index: table.length - 1, elements });
    return table.length - 1;
  };

  visit(root);
  return { table };
}

/** The value a packed table holds, each entry one object however many places refer to it. */
export function unpackValue(packed: PackedSnapshots): unknown {
  const table = packed?.table;
  if (!Array.isArray(table) || table.length === 0) {
    throw new Error('The packed steps have no table');
  }
  const values: unknown[] = new Array(table.length);
  for (let i = 0; i < table.length; i++) {
    const at = (index: unknown): unknown => {
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= i) {
        throw new Error(`The packed steps' entry ${i} refers to ${JSON.stringify(index)}, not an earlier entry`);
      }
      return values[index];
    };
    const entry = table[i];
    if (Array.isArray(entry) && typeof entry[0] === 'number' && entry[0] < 0) {
      // extends an earlier array entry
      const base = at(-entry[0] - 1);
      if (!Array.isArray(base)) throw new Error(`The packed steps' entry ${i} extends entry ${-entry[0] - 1}, which isn't a list`);
      values[i] = base.concat(entry.slice(1).map(at));
    } else if (Array.isArray(entry)) {
      values[i] = entry.map(at);
    } else if (entry !== null && typeof entry === 'object') {
      // fromEntries makes own data properties, so a key like __proto__ stays a key
      values[i] = Object.fromEntries(Object.entries(entry).map(([key, index]) => [key, at(index)]));
    } else {
      values[i] = entry;
    }
  }
  return values[table.length - 1];
}

export function packSnapshots(snapshots: ExecutionSnapshot[]): PackedSnapshots {
  return packValue(snapshots);
}

export function unpackSnapshots(packed: PackedSnapshots): ExecutionSnapshot[] {
  const snapshots = unpackValue(packed);
  if (!Array.isArray(snapshots)) throw new Error('The packed steps are not a list of steps');
  return snapshots as ExecutionSnapshot[];
}
