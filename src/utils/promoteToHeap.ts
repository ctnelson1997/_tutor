import { escapeString } from './valueDisplay';
import type { ExecutionSnapshot, HeapObject, RuntimeValue, PrimitiveValue } from '../types/snapshot';

/**
 * Python type name mapping from our internal primitive types.
 * In Python, all values are objects — this maps to the actual Python type names.
 */
function pythonTypeName(prim: PrimitiveValue): string {
  if (prim.type === 'number') {
    // The text Python writes for it (display, #37) tells 5.0 from 5, and a complex number.
    const text = prim.display ?? String(prim.value);
    if (/j\)?$/.test(text)) return 'complex';
    if (/[.e]|inf|nan/.test(text)) return 'float';
    return 'int';
  }
  if (prim.type === 'string') return 'str';
  if (prim.type === 'boolean') return 'bool';
  if (prim.type === 'null') return 'NoneType';
  return prim.type; // fallback
}

/**
 * Format a primitive value for display as a heap object label.
 */
function formatLabel(prim: PrimitiveValue): string {
  if (prim.type === 'string') return `"${escapeString(String(prim.value))}"`;
  if (prim.display !== undefined) return prim.display;
  if (prim.type === 'null') return 'None';
  if (prim.type === 'boolean') return prim.value ? 'True' : 'False';
  return String(prim.value);
}

/**
 * Transform a snapshot so that all inline primitive values become heap references,
 * with corresponding heap objects created. This models Python's "everything is an
 * object" semantics — variables hold references to objects on the heap, even for
 * simple values like integers and strings.
 *
 * Values are the objects CPython has (#83): a primitive the tracer gave its
 * identity (`objectId`, its heap id from id()) is drawn as that object, one
 * card per object, keeping its id from step to step, so two equal values are
 * one card only when they are one object (a small int, an interned string)
 * and a variable rebound to an equal value points at another card. A value
 * without one (an older exported file) is drawn one card per value as Python
 * writes it.
 */
export function promoteToHeap(snapshot: ExecutionSnapshot): ExecutionSnapshot {
  // Map from object (or, without one, serialized primitive) → heap ID
  const valueToId = new Map<string, string>();
  const newHeapObjects: HeapObject[] = [];
  let nextId = 90000; // high range to avoid collisions with engine-assigned IDs

  function promote(value: RuntimeValue): RuntimeValue {
    // A reference already is one; 'empty' is no value at all (a "… n more" marker, #81).
    if (value.type === 'ref' || value.type === 'empty') return value;

    const prim = value as PrimitiveValue;
    // The object it is; without one, one object per value as Python writes it: 5 and 5.0 are two objects.
    const key = prim.objectId !== undefined ? `object:${prim.objectId}` : `${prim.type}:${prim.display ?? prim.value}`;
    let id = valueToId.get(key);

    if (!id) {
      id = prim.objectId ?? String(nextId++);
      valueToId.set(key, id);
      newHeapObjects.push({
        id,
        objectType: pythonTypeName(prim),
        label: formatLabel(prim),
        properties: [],
      });
    }

    return { type: 'ref', heapId: id };
  }

  // Transform all frames
  const callStack = snapshot.callStack.map((frame) => ({
    ...frame,
    variables: frame.variables.map((v) => ({ ...v, value: promote(v.value) })),
    closureVars: frame.closureVars?.map((v) => ({ ...v, value: promote(v.value) })),
    thisArg: frame.thisArg ? promote(frame.thisArg) : undefined,
  }));

  // Transform primitives inside existing heap object properties too, a dict's keys among them (#120)
  const heap = snapshot.heap.map((obj) => ({
    ...obj,
    properties: obj.properties.map((p) => ({
      ...p,
      ...(p.keyValue && { keyValue: promote(p.keyValue) }),
      value: promote(p.value),
    })),
  }));

  return {
    ...snapshot,
    callStack,
    heap: [...heap, ...newHeapObjects],
  };
}
