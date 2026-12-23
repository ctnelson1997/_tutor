/**
 * What a step shows of the program's whole state, against what CPython had at
 * that event (#61): every frame, not only the innermost, and every object the
 * frames reach. Three checks come from it:
 *   frames    the frames below the top show the variables CPython's have, with
 *             their values as they are now (a closure may have changed one).
 *   heap      each object is drawn as what it is (its card's kind and label)
 *             with everything it holds, or how much more when only a part is
 *             drawn, and two names for one object lead to one card.
 *   identity  a card keeps its id from step to step, and each number, string,
 *             … is the object CPython has, which "Show primitives as
 *             references" draws (#83).
 *
 * The golden's trace says what changed from event to event; ReferenceState
 * puts it together again. The two graphs are then walked side by side from the
 * frames, so the ids need only correspond, not be equal.
 */
import type { HeapObject, RuntimeValue, StackFrame } from '../../../../types/snapshot';
import { expandStack, type GoldenEvent, type GoldenObject } from './corpus';

/** The program's frames and objects at one event of the reference trace. */
export class ReferenceState {
  /** Each frame's variables, outermost first. */
  readonly frames: Record<string, string>[] = [];
  /** The names each frame started with (a class body's may come from a metaclass, #38). */
  readonly startNames: Set<string>[] = [];
  readonly objects = new Map<string, GoldenObject>();

  /** Move on to the next event (each one, in order). */
  apply(e: GoldenEvent): void {
    const depth = expandStack(e.stack).length;
    this.frames.length = depth;
    this.startNames.length = depth;
    for (const [i, locals] of Object.entries(e.outer ?? {})) this.frames[Number(i)] = locals;
    this.frames[depth - 1] = e.locals ?? {};
    if (e.event === 'call') this.startNames[depth - 1] = new Set(Object.keys(e.locals ?? {}));
    for (const [n, o] of Object.entries(e.objects ?? {})) this.objects.set(n, o);
  }
}

/** A reference to an object, `<list #3>`: its number. Null for a primitive, or for an object the golden doesn't number. */
export function objectNumber(ref: string): string | null {
  return /^<.+ #(\d+)>$/.exec(ref)?.[1] ?? null;
}

/** A primitive's text without the mark that tells equal values apart (`1000~2`). */
export function withoutMark(ref: string): string {
  return ref.replace(/~\d+$/, '');
}

/** A property a card should have: its key, and the value's reference (or, for a text of PyTutor's own, the value itself). */
interface Slot {
  key: string;
  ref: string;
  /** The key's own reference, when the key is a value (a dict's). */
  keyRef?: string;
  /** A value made as it is read, no object the program has (an array's number, a StringIO's text). */
  made?: boolean;
}

/** How PyTutor draws an object, by its deliberate rules (#37, #38, #81, #82). */
export interface Card {
  objectType: string;
  label: string;
  slots: Slot[];
  /** A set's elements come in no particular order. */
  unordered?: boolean;
  /** The last property's text when only a part is drawn. */
  more?: string;
}

const MAX_LABEL = 200;
const MAX_PROBLEMS = Number(process.env.PROBLEMS ?? 6);
const FRAME_WORDS: Record<string, string> = { '<genexpr>': 'generator expression', '<listcomp>': 'list comprehension', '<setcomp>': 'set comprehension', '<dictcomp>': 'dict comprehension' };

/** Library types drawn with some of their attributes (#61). */
const LIBRARY_FIELDS: Record<string, string[]> = {
  slice: ['start', 'stop', 'step'], cell: ['cell_contents'], partial: ['func', 'args', 'keywords'],
  Queue: ['maxsize', 'queue', '_maxsize', '_queue'], LifoQueue: ['maxsize', 'queue', '_maxsize', '_queue'], PriorityQueue: ['maxsize', 'queue', '_maxsize', '_queue'],
  Lock: ['_locked'], Event: ['_value'], Semaphore: ['_value'], BoundedSemaphore: ['_value'],
  Future: ['_state', '_result', '_exception'], Task: ['_state', '_coro', '_result', '_exception'],
};
/** Those of them that are left out when they hold nothing. */
const HOLDING_NOTHING = ['args', 'keywords', '_result', '_exception'];

const entriesOf = (o: Record<string, string> | undefined, prefix = '', suffix = ''): Slot[] =>
  Object.entries(o ?? {}).map(([k, ref]) => ({ key: prefix + k + suffix, ref }));

/**
 * The card an object should have. `sizeOf` gives the length of another object
 * (an iterator's sequence); `shownAs` is the kind of card it has, since a
 * library's object may be drawn by its text or by what it holds.
 */
export function cardOf(o: GoldenObject, sizeOf: (ref: string) => number | null, shownAs = ''): Card {
  const more = (shown: number, all: number | undefined) => (all === undefined ? undefined : `… ${all - shown} more (${all} in all)`);
  const attrs = entriesOf(o.attrs);
  const attrsMore = more(attrs.length, o.attrCount);
  const subclass = o.base && o.base !== o.type ? o.type : '';
  const sized = (label: string) => (o.size === undefined ? label : `${label}${label ? ', ' : ''}len ${o.size}`);

  if (o.type === 'type') {
    return { objectType: 'class', label: o.name! + (o.bases?.length ? `(${o.bases.join(', ')})` : ''), slots: attrs, more: attrsMore };
  }
  if (o.type === 'module') return { objectType: 'module', label: o.name!, slots: [] };
  if (['staticmethod', 'classmethod', 'property', 'cached_property', 'singledispatchmethod'].includes(o.type)) {
    return { objectType: 'function', label: `@${o.type} ${o.name}`, slots: [] };
  }
  if (o.cached !== undefined) {
    return { objectType: 'function', label: `${o.bounded ? '@lru_cache' : '@cache'} ${o.name}`, slots: [{ key: 'cached results', ref: String(o.cached), made: true }] };
  }
  if (o.view) {
    const slots = o.entries ? o.entries.map(([k, v]) => ({ key: k, ref: v, keyRef: k })) : o.items!.map((ref, i) => ({ key: String(i), ref }));
    return { objectType: o.entries ? 'dict' : 'list', label: sized(`dict_${o.view}`), slots, more: more(slots.length, o.size) };
  }
  if (o.typecode !== undefined) {
    return { objectType: 'list', label: sized(`array('${o.typecode}')`), slots: o.items!.map((ref, i) => ({ key: String(i), ref, made: true })), more: more(o.items!.length, o.size) };
  }
  if (o.contents !== undefined) {
    // A StringIO with its text, a BytesIO with its size.
    if (o.contents === '') return { objectType: 'object', label: `${o.type} (closed)`, slots: [] };
    return /^\d+$/.test(o.contents)
      ? { objectType: 'object', label: `${o.type}, ${o.contents} bytes`, slots: [] }
      : { objectType: 'object', label: o.type, slots: [{ key: 'getvalue()', ref: o.contents, made: true }] };
  }
  if (o.left !== undefined) {
    if (!o.over && o.left === 0) return { objectType: 'iterator', label: `${o.type} (exhausted)`, slots: [] };
    // A range's iterator keeps no range: the next number, and how many are left.
    if (o.next !== undefined) return { objectType: 'iterator', label: o.type, slots: [{ key: 'next value', ref: o.next, made: true }, { key: 'left', ref: String(o.left), made: true }] };
    const size = o.over ? sizeOf(o.over) : null;
    const next = size === null ? null : o.type.includes('reverse') ? o.left - 1 : size - o.left;
    return { objectType: 'iterator', label: o.type, slots: [{ key: 'over', ref: o.over ?? '?' }, { key: 'next index', ref: next === null ? '?' : String(next), made: true }] };
  }
  if (o.entries) {
    const slots = o.entries.map(([k, v]) => ({ key: k, ref: v, keyRef: k }));
    return {
      objectType: 'dict',
      label: sized(subclass + (o.factory ? `(${o.factory})` : '')),
      slots: [...slots, ...entriesOf(o.attrs, '.')],
      more: more(slots.length, o.size),
    };
  }
  if (o.items) {
    const kind = o.base ?? o.type;
    const slots: Slot[] = o.items.map((ref, i) => ({ key: o.fields?.[i] ?? String(i), ref }));
    const label = sized(kind === 'frozenset' ? o.type : subclass);
    return {
      objectType: kind === 'frozenset' ? 'set' : kind,
      label: o.maxlen === undefined ? label : `${label}${label ? ', ' : ''}maxlen ${o.maxlen}`,
      slots: [...slots, ...entriesOf(o.attrs, '.')],
      unordered: kind === 'set' || kind === 'frozenset',
      more: more(slots.length, o.size),
    };
  }
  if (o.member !== undefined) return { objectType: 'object', label: `${o.type}.${o.member}`, slots: [{ key: 'value', ref: o.value! }, ...attrs], more: attrsMore };
  if (o.args !== undefined) return { objectType: 'object', label: o.type, slots: [{ key: 'args', ref: o.args }, ...attrs], more: attrsMore };
  if (o.type === 'generator' || o.type === 'coroutine' || o.type === 'async_generator') {
    return { objectType: 'generator', label: (FRAME_WORDS[o.name!] ?? o.name) + (o.finished ? ' (finished)' : ''), slots: entriesOf(o.locals) };
  }
  if (o.name !== undefined) {
    return {
      objectType: 'function',
      label: o.name,
      slots: [...entriesOf(o.defaults, '', '='), ...entriesOf(o.closure), ...(o.self ? [{ key: '__self__', ref: o.self }] : [])],
    };
  }
  if (o.iterator) return { objectType: 'iterator', label: o.repr !== undefined && saysMore(o) ? o.repr : o.type, slots: [] };
  // A library's object: what it says of itself, or some of what it holds, without what holds nothing (#61).
  if (o.repr !== undefined && shownAs === 'value') return { objectType: 'value', label: o.repr.slice(0, MAX_LABEL), slots: [] };
  const fields = o.library ? LIBRARY_FIELDS[o.type] : undefined;
  if (fields) {
    const slots = entriesOf(o.data ?? o.attrs).filter(s => fields.includes(s.key) && (!HOLDING_NOTHING.includes(s.key) || (s.ref !== 'None' && sizeOf(s.ref) !== 0)));
    return { objectType: 'object', label: o.type, slots: fields.flatMap(k => slots.filter(s => s.key === k)).map(s => ({ ...s, key: s.key.replace(/^_/, '') })) };
  }
  if (o.repr !== undefined && saysMore(o) && !attrs.length) return { objectType: 'value', label: o.repr.slice(0, MAX_LABEL), slots: [] };
  return { objectType: 'object', label: o.type, slots: [...(o.value !== undefined ? [{ key: 'value', ref: o.value }] : []), ...attrs], more: attrsMore };
}

/** Whether a library object's repr says more than its type (`<threading.Lock object>` doesn't): drawn by its type alone, it would look empty. */
function saysMore(o: GoldenObject): boolean {
  return !new RegExp(`^<([\\w.]*\\.)?${o.type}( object)?>$`).test(o.repr!);
}

export interface StateProblems {
  frames: string[];
  heap: string[];
  identity: string[];
}

type Compare = (ref: string, shown: RuntimeValue) => string | null;

/** Compares the steps of one run, in order, with the reference state at each one's event. */
export class StateComparer {
  readonly problems: StateProblems = { frames: [], heap: [], identity: [] };
  private readonly seen = new Set<string>();
  /** The card each object had at the last step that showed it. */
  private cardIds = new Map<string, string>();
  private readonly compareValue: Compare;
  private readonly readsClock: boolean;

  /** `readsClock`: the program reads the time of day or a timer, whose values are never the golden's. */
  constructor(compareValue: Compare, readsClock = false) {
    this.compareValue = readsClock ? (ref, shown) => (shown.type === 'number' && /^\d+\.\d+$/.test(ref) ? null : compareValue(ref, shown)) : compareValue;
    this.readsClock = readsClock;
  }

  private report(check: keyof StateProblems, step: number, text: string): void {
    const list = this.problems[check];
    if (list.length >= MAX_PROBLEMS || this.seen.has(check + text)) return;
    this.seen.add(check + text);
    list.push(`step ${step}: ${text}`);
  }

  /**
   * One step. `frames` are its frames as CPython counts them, outermost first,
   * each with what it shows (a comprehension's variables with the frame around
   * it); `wanted` says whether a frame's name must be shown; `handedBack` is
   * the returned or yielded value's reference and what the step shows for it.
   */
  step(
    i: number,
    heap: HeapObject[],
    frames: { frame: StackFrame; shown: Map<string, RuntimeValue>; extra: (name: string) => boolean }[],
    state: ReferenceState,
    wanted: (name: string, ref: string, depth: number) => boolean,
    handedBack: { ref: string; shown: RuntimeValue } | null,
  ): void {
    const byId = new Map(heap.map(h => [h.id, h]));
    const cardOfObject = new Map<string, string>();
    const objectOfCard = new Map<string, string>();
    const primitives = new Map<string, string>();
    const primitiveOf = new Map<string, string>();
    const queue: { n: string; h: HeapObject; where: string }[] = [];

    const pair = (ref: string, shown: RuntimeValue, where: string, check: 'frames' | 'heap', made = false): void => {
      if (ref === '?') return;
      const n = objectNumber(ref);
      if (n === null) {
        const d = this.compareValue(withoutMark(ref), shown);
        if (d) this.report(check, i, `${where}: ${d}`);
        else if (!made && shown.type !== 'ref' && shown.type !== 'empty' && !ref.startsWith('<')) {
          // (Without its identity, reference mode draws one card for each value.)
          const card = shown.objectId ?? `value ${withoutMark(ref)}`;
          const as = primitives.get(ref);
          const of = primitiveOf.get(card);
          if (as !== undefined && as !== card) this.report('identity', i, `${where}: ${withoutMark(ref)} is one object in CPython, drawn as two`);
          else if (of !== undefined && of !== ref) this.report('identity', i, `${where}: ${withoutMark(ref)} is an object of its own in CPython, drawn as ${withoutMark(of) === withoutMark(ref) ? 'one with an equal value' : withoutMark(of)}`);
          primitives.set(ref, card);
          primitiveOf.set(card, ref);
        }
        return;
      }
      if (shown.type !== 'ref') {
        this.report(check, i, `${where}: ${ref} shown as ${JSON.stringify(shown)}`);
        return;
      }
      const card = cardOfObject.get(n);
      const object = objectOfCard.get(shown.heapId);
      if (card !== undefined || object !== undefined) {
        if (card !== shown.heapId) this.report('heap', i, card !== undefined ? `${where}: one ${typeOf(ref)} drawn as two cards` : `${where}: a ${typeOf(ref)} drawn as another object's card`);
        return;
      }
      const h = byId.get(shown.heapId);
      if (!h) return;   // the refs check's
      cardOfObject.set(n, h.id);
      objectOfCard.set(h.id, n);
      const before = this.cardIds.get(n);
      if (before !== undefined && before !== h.id) this.report('identity', i, `${where}: the ${typeOf(ref)}'s card has another id than at the step before`);
      queue.push({ n, h, where });
    };

    frames.forEach(({ frame, shown, extra }, depth) => {
      const vars = state.frames[depth];
      if (!vars || Object.keys(vars).some(name => name.startsWith('!'))) return;
      const below = depth < frames.length - 1;
      for (const [name, ref] of Object.entries(vars)) {
        const v = shown.get(name);
        if (v) pair(ref, v, `${frame.name}.${name}`, 'frames');
        else if (below && wanted(name, ref, depth)) this.report('frames', i, `${frame.name}.${name} (${ref}) isn't shown`);
      }
      if (below) for (const name of shown.keys()) if (!(name in vars) && extra(name)) this.report('frames', i, `${frame.name}.${name} is shown but not in CPython's frame`);
    });
    if (handedBack) pair(handedBack.ref, handedBack.shown, 'return', 'heap');

    // How well an element of a set matches a card's: 3 is certain.
    const looksLike = (ref: string, shown: RuntimeValue): number => {
      const n = objectNumber(ref);
      if (n === null) return this.compareValue(withoutMark(ref), shown) === null ? 3 : 0;
      if (shown.type !== 'ref') return 0;
      const known = cardOfObject.get(n) ?? this.cardIds.get(n);
      if (known !== undefined) return known === shown.heapId ? 3 : 0;
      const o = state.objects.get(n);
      const h = byId.get(shown.heapId);
      if (!o || !h || objectOfCard.has(h.id)) return 0;
      const card = cardOf(o, () => null, h.objectType);
      if (card.label !== (h.label ?? '') || card.objectType !== h.objectType) return 0;
      const same = card.slots.every((s, k) => objectNumber(s.ref) !== null || (h.properties[k] && this.compareValue(withoutMark(s.ref), h.properties[k].value) === null));
      return same ? 2 : 1;
    };
    for (let q = 0; q < queue.length; q++) {
      const { n, h, where } = queue[q];
      const o = state.objects.get(n);
      if (o) this.object(i, o, h, where, state, (ref, shown, at, made) => pair(ref, shown, at, 'heap', made), looksLike);
    }
    this.cardIds = cardOfObject;
  }

  private object(
    i: number, o: GoldenObject, h: HeapObject, where: string, state: ReferenceState,
    pair: (ref: string, shown: RuntimeValue, where: string, made?: boolean) => void,
    looksLike: (ref: string, shown: RuntimeValue) => number,
  ): void {
    const sizeOf = (ref: string) => {
      const over = state.objects.get(objectNumber(ref) ?? '');
      if (over) return over.size ?? over.items?.length ?? over.entries?.length ?? null;
      const text = /^(['"])[\s\S]*\1$/.test(withoutMark(ref)) ? withoutMark(ref) : null;
      return text && !text.includes('\\') ? [...text].length - 2 : null;
    };
    const card = cardOf(o, sizeOf, h.objectType);
    const at = where.length > 80 ? `…${where.slice(-80)}` : where;
    const say = (text: string) => this.report('heap', i, `${at}: ${text}`);
    if (o.repr !== undefined && card.objectType === 'value' && h.objectType !== 'value' && !h.properties.length) {
      say(`${o.repr} drawn as ${h.objectType} ${JSON.stringify(h.label ?? '')} with nothing in it`);
      return;
    }
    if (this.readsClock && card.label.startsWith('datetime.') && h.label?.startsWith('datetime.')) return;
    if (h.objectType !== card.objectType || (h.label ?? '') !== card.label) say(`a ${o.type} drawn as ${h.objectType} ${JSON.stringify(h.label ?? '')}, not ${card.objectType} ${JSON.stringify(card.label)}`);

    const marker = h.properties.filter(p => p.key === '…' && p.value.type === 'empty');
    const props = h.properties.filter(p => !marker.includes(p));
    const text = marker.map(p => (p.value.type === 'empty' ? p.value.display : '')).join();
    if (text !== (card.more ?? '')) say(`${card.more ? `holds more than is drawn (${card.more})` : 'draws everything it holds'}, but its card says ${text ? JSON.stringify(text) : 'nothing of it'}`);
    if (props.length !== card.slots.length) {
      const keys = new Set(props.map(p => p.key));
      const missing = card.slots.filter(s => s.keyRef === undefined && !keys.has(s.key)).map(s => s.key);
      const wanted = new Set(card.slots.map(s => s.key));
      const extra = props.filter(p => !p.keyValue && !wanted.has(p.key)).map(p => p.key);
      say(`${o.type} holds ${card.slots.length}, its card shows ${props.length}${missing.length ? `; not shown: ${missing.slice(0, 6).join(', ')}` : ''}${!card.unordered && extra.length ? `; only on the card: ${extra.slice(0, 6).join(', ')}` : ''}`);
      return;
    }
    if (new Set(h.properties.map(p => p.key)).size !== h.properties.length) say(`two of its card's entries have the same key, ${JSON.stringify(h.properties.find((p, k) => h.properties.findIndex(x => x.key === p.key) !== k)!.key)}`);
    const slots = card.unordered ? matchElements(card.slots, props, looksLike) : card.slots;
    slots.forEach((slot, k) => {
      const p = props[k];
      const name = `${at}${slot.keyRef !== undefined || /^\d+$/.test(slot.key) ? `[${slot.key}]` : slot.key.startsWith('.') ? slot.key : `.${slot.key}`}`;
      if (slot.keyRef !== undefined) {
        if (!p.keyValue) say(`its key ${slot.keyRef} isn't drawn as a value`);
        else pair(slot.keyRef, p.keyValue, `${at}, key ${slot.keyRef}`);
      } else if (!card.unordered && p.key !== slot.key) {
        say(`${slot.key} drawn as ${p.key}`);
        return;
      }
      pair(slot.ref, p.value, name, slot.made);
    });
  }
}

const typeOf = (ref: string) => /^<(.+) #\d+>$/.exec(ref)?.[1] ?? ref;

/** A set's elements in the order the card has them: a value by its text, an object by the card it has already, else by what is on the two. */
function matchElements(slots: Slot[], props: HeapObject['properties'], looksLike: (ref: string, shown: RuntimeValue) => number): Slot[] {
  const left = [...slots];
  return props.map(p => {
    let best = 0;
    let score = -1;
    left.forEach((s, k) => {
      const found = looksLike(s.ref, p.value);
      if (found > score) [best, score] = [k, found];
    });
    return left.splice(best, 1)[0];
  });
}
