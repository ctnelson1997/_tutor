/**
 * What is left in a Map's or Set's iterator, for the console (#121): Node
 * prints `map.keys()` as `[Map Iterator] { 'a', 'b' }`, reading V8's
 * internals, and a script can only find out by using the iterator up.
 *
 * So the runtime wraps the methods that make these iterators (`entries`,
 * `keys`, `values`), to remember what each one goes over, and their `next`.
 * `iteratorItems(iterator)` uses an iterator up to list what is left, then
 * puts another in its place, advanced past what the first had given: the
 * entries are in order, so the ones before that point are all but those
 * listed. The program's next `next()` goes on from there, and sees what is
 * added to the collection later, as the first would have.
 *
 * A string included in the runtime's body, after primordials.ts. The wrappers
 * are put in place by `replace(object, name, method)`. No backticks or
 * dollar-brace inside.
 */
export const ITERATORS_SOURCE = String.raw`
var iterators = new SafeWeakMap(); // each iterator made since the wrappers are in place, and what it goes over
var trackIterators = function (replace) {
  var track = function (type, prototype, sizeOf, methods) {
    var iteratorPrototype = Object.getPrototypeOf(prototype.values.call(new global[type]()));
    var nativeNext = uncurryThis(iteratorPrototype.next);
    $forEach(Object.keys(methods), function (name) {
      var native = prototype[name];
      var make = uncurryThis(native);
      var wrapper = methods[name](function (collection) {
        var iterator = make(collection);
        iterators.set(iterator, {
          type: type, entries: name === 'entries', over: collection, sizeOf: sizeOf,
          make: make, next: nativeNext, standIn: null,
        });
        return iterator;
      });
      // One function has several names: a Map's entries is what for-of calls, a Set's values that and its keys.
      $forEach(['entries', 'keys', 'values', Symbol.iterator], function (key) {
        if (prototype[key] === native) replace(prototype, key, wrapper);
      });
    });
    replace(iteratorPrototype, 'next', { next() {
      var it = iterators.get(this);
      return nativeNext(it === undefined || it.standIn === null ? this : it.standIn);
    } }.next);
  };
  var size = function (prototype) { return uncurryThis(Object.getOwnPropertyDescriptor(prototype, 'size').get); };
  // (Methods written as methods: like the browser's own, they have no prototype and can't be called with new.)
  track('Map', Map.prototype, size(Map.prototype), {
    entries: function (make) { return { entries() { return make(this); } }.entries; },
    keys: function (make) { return { keys() { return make(this); } }.keys; },
    values: function (make) { return { values() { return make(this); } }.values; },
  });
  track('Set', Set.prototype, size(Set.prototype), {
    entries: function (make) { return { entries() { return make(this); } }.entries; },
    values: function (make) { return { values() { return make(this); } }.values; },
  });
};
// What an iterator has left: { type: 'Map' | 'Set', entries, items }, an entry
// being [key, value]; undefined for anything else.
var iteratorItems = function (iterator) {
  var it = iterators.get(iterator);
  if (it === undefined) return undefined;
  var items = [];
  var current = it.standIn === null ? iterator : it.standIn;
  for (var r = it.next(current); !r.done; r = it.next(current)) $push(items, r.value);
  // (With nothing left it is over for good, whatever is added later: so it is once Node has printed it.)
  if (items.length > 0) {
    it.standIn = it.make(it.over);
    for (var given = it.sizeOf(it.over) - items.length; given > 0; given--) it.next(it.standIn);
  }
  return { type: it.type, entries: it.entries, items: items };
};
`;
