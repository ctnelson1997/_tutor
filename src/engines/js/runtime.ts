/**
 * Runtime Helpers
 *
 * The JavaScript the worker runs before the program: the functions the
 * instrumented program calls, which record its steps.
 *  - __capture__(line, scope) — serialize state into a snapshot
 *  - __pushFrame__(name), __leave__(frame) — a call stack frame, from a
 *    function's start until its code has ended
 *  - __reads__(frame, reader), __scope__(parent, label, reader) — how a
 *    frame's variables, and a block's, are read at each step
 *  - __popFrame__(value, line) — a return's step
 *  - the program's console (inspect.ts: Node's format, #43), writing
 *    stdout and stderr lines that each snapshot carries
 *  - prompt(), confirm() and alert(), which a page has and a worker hasn't:
 *    they read the stdin panel and write to the console (#163)
 *  - Serialization logic for primitives, objects, arrays, functions
 *
 * It runs in a closure of its own (#87): its state is local to it, its
 * functions are non-enumerable properties of the global object (so
 * `console.log(this)` shows the program's globals only), and every built-in
 * it uses is the browser's own, taken when it loads, before the program runs
 * (primordials.ts). So a program declaring `class Date`, `function Map` or
 * `var self`, or replacing `Array.prototype.push`, changes nothing it does,
 * and drawing a step runs none of the program's code (#88): properties are
 * read by their descriptors, getters never called, proxies drawn as their
 * targets. The program itself runs as a script of its own (executor.ts).
 */

import { CONSOLE_SOURCE } from './inspect';
import { ITERATORS_SOURCE } from './iterators';
import { PRIMORDIALS_SOURCE } from './primordials';
import { SHARER_SOURCE } from './sharer';

/**
 * The runtime: an expression whose value is `{ runResult, eventLoop }`, the
 * two functions the worker calls once the program's script has run. `stdin`
 * is the stdin panel's text, which the program's prompt() and confirm() read.
 */
export function getRuntimeCode(stdin = ''): string {
  // A self-contained JS string — no imports, no TypeScript, no backticks or dollar-brace.
  return String.raw`(function () {
'use strict';
${PRIMORDIALS_SOURCE}

// ── Built-ins, as they were before the program ran (#87, #88) ──

var ObjectKeys = Object.keys, ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
var ObjectGetOwnPropertyNames = Object.getOwnPropertyNames, ObjectGetOwnPropertySymbols = Object.getOwnPropertySymbols;
var ObjectGetPrototypeOf = Object.getPrototypeOf, ObjectDefineProperty = Object.defineProperty, ObjectCreate = Object.create;
var ObjectAssign = Object.assign, ArrayIsArray = Array.isArray, ReflectConstruct = Reflect.construct, ReflectGet = Reflect.get;
var isEnumerable = uncurryThis(Object.prototype.propertyIsEnumerable);
var objectToString = uncurryThis(Object.prototype.toString);
var functionToString = uncurryThis(Function.prototype.toString);
var errorToString = uncurryThis(Error.prototype.toString);
var StringPrototypeLastIndexOf = uncurryThis(String.prototype.lastIndexOf);
var symbolToString = uncurryThis(Symbol.prototype.toString);
var bigintToString = typeof BigInt === 'function' ? uncurryThis(BigInt.prototype.toString) : null;
var getter = function (proto, key) { var d = ObjectGetOwnPropertyDescriptor(proto, key); return d && d.get ? uncurryThis(d.get) : null; };
var DateNow = Date.now, dateGetTime = uncurryThis(Date.prototype.getTime);
var dateToISOString = uncurryThis(Date.prototype.toISOString), dateToString = uncurryThis(Date.prototype.toString);
var mapSize = getter(Map.prototype, 'size'), setSize = getter(Set.prototype, 'size');
var mapEntries = uncurryThis(Map.prototype.entries), setValues = uncurryThis(Set.prototype.values);
var mapIteratorNext = uncurryThis(ObjectGetPrototypeOf(new Map().entries()).next);
var setIteratorNext = uncurryThis(ObjectGetPrototypeOf(new Set().values()).next);
var regexpSource = getter(RegExp.prototype, 'source');
var REGEXP_FLAGS = [['hasIndices', 'd'], ['global', 'g'], ['ignoreCase', 'i'], ['multiline', 'm'], ['dotAll', 's'], ['unicode', 'u'], ['unicodeSets', 'v'], ['sticky', 'y']];
for (var rf = 0; rf < REGEXP_FLAGS.length; rf++) REGEXP_FLAGS[rf][2] = getter(RegExp.prototype, REGEXP_FLAGS[rf][0]);
var TypedArrayPrototype = ObjectGetPrototypeOf(Uint8Array.prototype);
var typedArrayTag = getter(TypedArrayPrototype, Symbol.toStringTag), typedArrayLength = getter(TypedArrayPrototype, 'length');
var DatePrototype = Date.prototype, RegExpPrototype = RegExp.prototype, ErrorPrototype = Error.prototype;
var MapPrototype = Map.prototype, SetPrototype = Set.prototype;
var errorIsError = typeof Error.isError === 'function' ? Error.isError : null;
var HostPromise = Promise, hostThen = Promise.prototype.then, promiseThen = uncurryThis(hostThen);
var HostProxy = Proxy, HostDate = Date;
var HostMessageChannel = global.MessageChannel, hostSetTimeout = global.setTimeout, hostQueueMicrotask = global.queueMicrotask;
var hostStructuredClone = global.structuredClone, hostFetch = global.fetch, HostResponse = global.Response;
var hostAddEventListener = global.addEventListener;
var hostPerformance = global.performance;
var perfNow = hostPerformance && typeof hostPerformance.now === 'function' ? uncurryThis(hostPerformance.now) : null;

// A non-enumerable property, as the browser's own globals are.
var define = function (target, name, value) {
  ObjectDefineProperty(target, name, { value: value, writable: true, configurable: true, enumerable: false });
};

// The names the browser gives the program (more than the enumerable ones: a program may assign to any).
var hostNames = ObjectCreate(null);
(function () { for (var o = global; o !== null; o = ObjectGetPrototypeOf(o)) { var names = ObjectGetOwnPropertyNames(o); for (var i = 0; i < names.length; i++) hostNames[names[i]] = true; } })();

// ── State ──

var snapshots = [];
// The console, by line: stdout's lines, and every line with its stream (the
// snapshot's console once the program has written to stderr or opened a dialog).
var stdout = [];
var consoleLines = [];
var stderrUsed = false;
var dialogUsed = false;
var outputChars = 0;
var heapIds = new SafeWeakMap();      // object → heap id
var heapRegistry = ObjectCreate(null); // heap id → its latest drawing
var heapCounter = 0;
// Since the last step: was a frame pushed (a call), and how
// many loop iterations had begun. Either makes the next capture a step even
// on the line the frame last stepped at, as a call or a loop's backward jump
// is in CPython.
var framePushed = false;
// How many frames the last step showed, a loop's among them.
var lastDepth = 0;
var iterations = 0;
var stepIterations = 0;
// Loop iterations since the last step: a loop that takes no step (an empty
// body) is only stopped by this and the time budget (#91).
var sinceStep = 0;
var MAX_SNAPSHOTS = 5000;
var MAX_SILENT_ITERATIONS = 10000000;
var MAX_CONSOLE_LINES = 10000;
var MAX_CONSOLE_CHARS = 1000000;
// The time budget for the whole run, script and callbacks, before the worker's 10-second kill (#91).
var TIME_BUDGET_MS = 8500;
var runStart = DateNow();
// Why the run stopped early ('steps', 'time', 'loop', 'output'): once set, every
// step the program tries throws STOP again, so catching it doesn't let it run on.
var STOP = { tutorStop: true };
var stopReason = null;
// While a step is being recorded: the program's code, if the runtime ever ran
// some, takes no step and changes no frame (#88).
var busy = 0;
// After the script's synchronous code (#45): its timers and promise callbacks
// run before the reply. The step that starts a callback gets a label saying so.
var scriptDone = false;
var scriptEndStep = 0;
var nextLabel = null;
// Set by the program's close() (#92): no timer or callback runs after it.
var closed = false;

function stop(reason) {
  if (stopReason === null) stopReason = reason;
  throw STOP;
}
function timeUp() { return DateNow() - runStart > TIME_BUDGET_MS; }
// Before each step: the step cap, the time budget, and a run already stopped.
function going() {
  if (stopReason !== null) throw STOP;
  if (snapshots.length >= MAX_SNAPSHOTS) stop('steps');
  if (timeUp()) stop('time');
}

// Each step is recorded sharing what didn't change with the steps before it
// (sharer.ts, #49), so the reply's structured clone carries each unchanged
// frame, variable, heap object and console line once.
${SHARER_SOURCE}
function record(snap) {
  var shared = __shareSnapshot__(snap);
  $push(snapshots, shared);
  for (var i = 0; i < shownBlocks.length; i++) {
    var shown = shownBlocks[i];
    if (!shown || shared.callStack[i] === shown.block.entry) continue;
    var entry = shown.block.entry = shared.callStack[i];
    shown.block.variables = entry.variables;
    if (shown.outer && entry.closureVars) shown.outer.variables = entry.closureVars;
  }
  shownBlocks = [];
  sinceStep = 0;
}

// ── The reply ──

var LIMIT_MESSAGES = {
  steps: 'Stopped after ' + MAX_SNAPSHOTS + ' steps, the most that can be shown. Your code may contain an infinite loop.',
  loop: 'Infinite loop detected (a loop ran ' + MAX_SILENT_ITERATIONS + ' times without a step)',
  output: 'Stopped after ' + MAX_CONSOLE_LINES + ' lines of output, the most that can be shown.',
  outputChars: 'Stopped after ' + MAX_CONSOLE_CHARS + ' characters of output, the most that can be shown.',
};
var CLOSED_MESSAGE = 'The program called close(), which ends the worker: nothing after it runs.';

// The worker's reply once the program has run: its steps, and why it stopped
// early if it did. Called with the thrown value when the program threw.
function runResult(err, kind) {
  var thrown = arguments.length > 0;
  busy++;
  try {
    finishOutput();
    var msg = { type: 'result', snapshots: snapshots };
    if (stopReason !== null) {
      msg.error = { kind: 'limit', message: stopReason === 'time'
        ? 'Stopped after ' + (TIME_BUDGET_MS / 1000) + ' seconds, the longest a run can take.' + (scriptDone ? ' A timer may keep running forever (a setInterval never cleared).' : ' Your code may run too long to show step by step.')
        : LIMIT_MESSAGES[stopReason] };
    } else if (!thrown) {
      if (closed) msg.error = { kind: 'error', message: CLOSED_MESSAGE };
      else if (snapshots.length >= MAX_SNAPSHOTS) msg.error = { kind: 'limit', message: 'Stopped recording after ' + MAX_SNAPSHOTS + ' steps, the most that can be shown.' };
    } else {
      var text = uncaughtText(err);
      // A rejected promise nothing handled ends the run as Node ends it; the browser says "(in promise)".
      msg.error = { kind: 'exception', message: text.message + missingGlobal(text.message), stderr: (kind === 'promise' ? 'Uncaught (in promise) ' : 'Uncaught ') + text.trace };
    }
    return msg;
  } finally {
    busy--;
  }
}

// What a program written for a web page or for Node.js finds missing (#163):
// true in a worker, but it needn't be the program that is wrong.
function missingGlobal(message) {
  var m = $exec(/^ReferenceError: (?:Can't find variable: )?([$\w]+)(?: is not defined)?$/, message);
  if (m === null) return '';
  var where = $test(/^(?:document|window|localStorage|sessionStorage|HTMLElement|Image)$/, m[1]) ? 'without a web page'
    : $test(/^(?:require|module|exports|process|Buffer|__dirname|__filename)$/, m[1]) ? 'as a browser does, not in Node.js' : null;
  return where === null ? '' : '\nJSTutor runs your program ' + where + ', so there is no ' + m[1] + ' here.';
}

// An uncaught value's text (#94): an error as name: message, with its stack on
// the console (its frames name the program's lines, #47); anything else as the
// console prints it ({ code: 404 }), a primitive as String() writes it. Never
// throws, whatever was thrown.
function uncaughtText(err) {
  var message;
  try {
    if (err !== null && typeof err === 'object' && objectToString(err) === '[object Error]') {
      message = String(err.name) + ': ' + String(err.message);
      var trace = message;
      try { if (typeof err.stack === 'string' && $indexOf(err.stack, message) === 0) trace = err.stack; } catch (e) { /* a stack getter that throws */ }
      return { message: message, trace: trace };
    }
    if (typeof err === 'symbol') message = symbolToString(err);
    else if (err !== null && (typeof err === 'object' || typeof err === 'function')) message = __inspect__(err, { safe: true });
    else message = String(err);
  } catch (e) {
    try { message = objectToString(err); } catch (e2) { message = 'a value that can\'t be shown'; }
  }
  return { message: message, trace: message };
}

// Output written after the last step (a finally block's, on the way out of an
// uncaught exception) gets one more step, the last, at the same place.
function finishOutput() {
  var last = snapshots[snapshots.length - 1];
  if (!last || snapshots.length >= MAX_SNAPSHOTS) return;
  if (last.stdout.length === stdout.length && (last.console ? last.console.length : last.stdout.length) === consoleLines.length) return;
  var snap = { step: snapshots.length, line: last.line, callStack: last.callStack, heap: last.heap };
  outputOf(snap);
  record(snap);
}

// A snapshot's console: stdout's lines, and once the program has used stderr or a dialog, every line with its stream.
function outputOf(snap) {
  snap.stdout = $slice(stdout, 0);
  if (stderrUsed || dialogUsed) snap.console = $slice(consoleLines, 0);
  if (nextLabel) { snap.label = nextLabel; nextLabel = null; }
  return snap;
}

// ── The reply as posted (#56) ──
// A step's stdout holds all the output so far, and the reply's structured
// clone would copy each line once for every later step (a 2,500-line loop
// posted 230 MB). Posted, each step's stdout and console are what changed
// since the step before, [keep, ...added], as postedOutput.ts's postOutput
// writes them; the executor rebuilds the lists (receiveOutput).
var NO_LINES = [];
function outputChange(prev, next) {
  var n = prev.length < next.length ? prev.length : next.length;
  var keep = 0;
  if (prev === next) keep = n;
  else while (keep < n && prev[keep] === next[keep]) keep++;
  var change = [keep];
  for (var i = keep; i < next.length; i++) $push(change, next[i]);
  return change;
}
function postable(msg) {
  if (msg.type !== 'result' || msg.snapshots.length === 0) return msg;
  var stdoutChanges = [], consoleChanges = [], anyConsole = false, posted = [];
  var prevStdout = [], prevConsole = [];
  for (var i = 0; i < msg.snapshots.length; i++) {
    var snap = msg.snapshots[i];
    $push(stdoutChanges, outputChange(prevStdout, snap.stdout));
    prevStdout = snap.stdout;
    if (snap.console) {
      anyConsole = true;
      $push(consoleChanges, outputChange(prevConsole, snap.console));
      prevConsole = snap.console;
    } else {
      $push(consoleChanges, null);
      prevConsole = [];
    }
    // no prototype: nothing the program put on Object.prototype runs
    var copy = ObjectCreate(null);
    var keys = ObjectKeys(snap);
    for (var k = 0; k < keys.length; k++) if (keys[k] !== 'console') copy[keys[k]] = snap[keys[k]];
    copy.stdout = NO_LINES;
    $push(posted, copy);
  }
  var output = ObjectCreate(null);
  output.stdout = stdoutChanges;
  if (anyConsole) output.console = consoleChanges;
  var reply = ObjectCreate(null);
  reply.type = 'result';
  reply.snapshots = posted;
  reply.output = output;
  if (msg.error) reply.error = msg.error;
  return reply;
}

// ── The frames and their variables ──
//
// The program never hands its variables over: each scope of its code has a
// reader (instrumenter.ts), and a step reads those that can have changed.
// A reader: { names, fill }, fill putting each variable's value at its name's
// place in a list, or nothing for one in its temporal dead zone.
//
// A frame: { name, reader, scope, closure, rawThis, … }. reader is of the
// variables of the function's own scope, closure of those it closes over;
// scope is the innermost block the
// function's code is in, { parent, label, reader, blocks }, or null outside all
// of its blocks. A block's variables are shown with the function's, or in a
// frame of their own where the block has a label (a loop, or a block with a
// variable that hides another, #171).
var NO_VARIABLES = { names: [], fill: function () {} };
var callStack = [{ name: 'Global', reader: NO_VARIABLES, scope: null }];
var nameLists = new SafeMap(); // 'a b' → ['a', 'b']
function makeReader(names, fill) {
  if (!names) return NO_VARIABLES;
  if (!nameLists.has(names)) nameLists.set(names, $split(names, ' '));
  return { names: nameLists.get(names), fill: fill };
}
function readVariables(reader) {
  var values = [];
  for (var i = 0; i < reader.names.length; i++) $push(values, ABSENT);
  reader.fill(values);
  return { names: reader.names, values: values };
}
// More variables beside those: one of the same name takes its place.
function addVariables(vars, more) {
  var names = $slice(vars.names, 0), values = vars.values;
  for (var i = 0; i < more.names.length; i++) {
    var at = $indexOf(names, more.names[i]);
    if (at === -1) { $push(names, more.names[i]); $push(values, more.values[i]); }
    else if (more.values[i] !== ABSENT) values[at] = more.values[i];
  }
  return { names: names, values: values };
}

// A block's scope. uncounted: a frame that isn't one the steps go by (depth).
function scope(parent, label, names, fill, uncounted) {
  return { parent: parent, label: label, reader: makeReader(names, fill), blocks: (parent ? parent.blocks : 0) + (label !== null && !uncounted ? 1 : 0) };
}
// Where the running code is, for code that runs before the next step says so (a loop's test, its update).
function at(scope) {
  if (!busy) callStack[callStack.length - 1].scope = scope || null;
}
// A function's reader, once its body begins. changes: another function assigns a variable its frame shows (#146).
function reads(frame, names, fill, changes) {
  if (frame === DETACHED) return;
  frame.reader = makeReader(names, fill);
  frame.changes = !!changes;
}

// The frames a step shows, a loop's included.
function depth() {
  var n = callStack.length;
  for (var i = 0; i < callStack.length; i++) if (callStack[i].scope !== null) n += callStack[i].scope.blocks;
  return n;
}

// Read a frame's variables: its blocks, the function's own first, then each
// that is shown in a frame of its own; and outer, those it closes over.
function readFrame(frame, ctx) {
  var scopes = [];
  for (var s = frame.scope; s !== null; s = s.parent) $push(scopes, s);
  var own = readVariables(frame.reader);
  if (frame === callStack[0]) own = addVariables(own, undeclaredGlobals(own.names));
  var blocks = [{ name: frame.name, vars: own }];
  for (var i = scopes.length - 1; i >= 0; i--) {
    var vars = readVariables(scopes[i].reader);
    var last = blocks[blocks.length - 1];
    if (scopes[i].label !== null) $push(blocks, { name: scopes[i].label, vars: vars });
    else last.vars = addVariables(last.vars, vars);
  }
  for (var b = 0; b < blocks.length; b++) blocks[b] = drawBlock(blocks[b], frame.blocks && frame.blocks[b], ctx);
  frame.blocks = blocks;
  if (frame.closure) {
    // (The waiting frames of a recursive closure have the same one: one drawing for them all.)
    var closed = { name: '', vars: readVariables(frame.closure) };
    if (!ctx.outer || !sameVariables(closed, ctx.outer)) ctx.outer = drawBlock(closed, frame.outer, ctx);
    frame.outer = ctx.outer;
  }
  frame.stale = false;
}
function sameVariables(block, last) {
  var a = block.vars, b = last.vars;
  if (block.name !== last.name || a.names.length !== b.names.length) return false;
  for (var i = 0; i < a.names.length; i++) if (a.names[i] !== b.names[i] || !Object.is(a.values[i], b.values[i])) return false;
  return true;
}
// A block with its variables drawn: the last drawing of it, if they have the
// values they had, so that a thousand waiting frames cost little (the objects
// among them are drawn again).
function drawBlock(block, last, ctx) {
  if (!last || !sameVariables(block, last)) { block.variables = serializeVars(block.vars, ctx); return block; }
  var values = block.vars.values;
  for (var i = 0; i < values.length; i++) {
    if (values[i] !== null && values[i] !== ABSENT && (typeof values[i] === 'object' || typeof values[i] === 'function')) serializeValue(values[i], ctx);
  }
  return last;
}

// The call stack as a step shows it. Read now: the Global frame (a callback
// changes a global, #45); the function that is running; and one waiting on a
// call, if a variable of it can change meanwhile (#146), or if this is the
// first step since it made the call, whose statement may have set some. Any
// other has the variables it had, and the objects they refer to are as
// whatever changed them drew them. returned: what the running function
// returns, if it does.
function readStack(ctx, returned) {
  var out = [];
  shownBlocks = [];
  var top = callStack.length - 1;
  for (var i = 0; i <= top; i++) {
    var frame = callStack[i];
    if (i === 0 || i === top || frame.changes || frame.stale || !frame.blocks) readFrame(frame, ctx);
    // Its this, from the live reference, so mutations are visible.
    var thisArg = frame.rawThis === undefined ? undefined : serializeValue(frame.rawThis, ctx);
    var closureVars = frame.outer && frame.outer.variables.length > 0 ? frame.outer.variables : undefined;
    for (var b = 0; b < frame.blocks.length; b++) {
      var block = frame.blocks[b];
      var entry = block.entry;
      if (!entry || b === 0 && (entry.closureVars !== closureVars || (entry.thisArg && entry.thisArg.heapId) !== (thisArg && thisArg.heapId))) {
        entry = block.entry = { name: block.name, variables: block.variables };
        if (b > 0) entry.isBlockScope = true;
        else {
          if (closureVars) entry.closureVars = closureVars;
          if (thisArg) entry.thisArg = thisArg;
        }
      }
      if (b === 0 && i === top && returned) {
        entry = ObjectAssign({}, entry, { variables: $slice(entry.variables, 0) });
        $push(entry.variables, { name: 'return ↵', value: returned.value });
        block = null;
      }
      $push(shownBlocks, block && { block: block, outer: b === 0 ? frame.outer : null });
      $push(out, entry);
    }
  }
  return out;
}
// What the call stack's entries were made from: each keeps the version its
// step was recorded with, shared with the steps before it (record).
var shownBlocks = [];

// A frame pushed for a parameter's default value, whose evaluation threw: its function never began (#169).
function dropEntered() {
  while (callStack[callStack.length - 1].entering) callStack.length--;
}

// ── Drawing values (#48, #88, #93) ──

// A drawing's bookkeeping: the heap objects drawn so far, once each.
function newDrawing() { return { heap: [], visited: new SafeSet() }; }

function heapIdOf(obj) {
  var id = heapIds.get(obj);
  if (id === undefined) { id = String(++heapCounter); heapIds.set(obj, id); }
  return id;
}

function serializeValue(val, ctx) {
  if (val === null) return { type: 'null', value: null };
  if (val === undefined) return { type: 'undefined', value: null };
  var t = typeof val;
  // NaN, the infinities and -0 say what they are (#48): JSON has no such numbers, and -0 prints as 0.
  if (t === 'number') {
    if (val !== val) return { type: t, value: val, display: 'NaN' };
    if (val === Infinity || val === -Infinity) return { type: t, value: val, display: val > 0 ? 'Infinity' : '-Infinity' };
    if (val === 0 && 1 / val < 0) return { type: t, value: val, display: '-0' };
    return { type: t, value: val };
  }
  if (t === 'boolean') return { type: t, value: val };
  if (t === 'string') return { type: 'string', value: val };
  if (t === 'symbol') return { type: 'symbol', value: symbolToString(val) };
  // A BigInt says it is one: 10n, not 10 (#93).
  if (t === 'bigint') { var digits = bigintToString(val); return { type: 'bigint', value: digits, display: digits + 'n' }; }
  if (t === 'object' || t === 'function') {
    // A proxy is drawn as its target, running none of its traps, as Node's console shows it (#88).
    var obj = val;
    while (proxyTargets.has(obj) && proxyTargets.get(obj) !== null) obj = proxyTargets.get(obj);
    var heapId = heapIdOf(obj);
    if (!ctx.visited.has(obj)) {
      ctx.visited.add(obj);
      $push(ctx.heap, serializeHeapObject(obj, heapId, ctx));
    }
    return { type: 'ref', heapId: heapId };
  }
  return { type: 'undefined', value: null };
}

// Never throws: an object that can't be read is still drawn, so no reference to it dangles (#88).
function serializeHeapObject(obj, heapId, ctx) {
  var heapObj;
  try {
    heapObj = drawObject(obj, heapId, ctx);
  } catch (e) {
    heapObj = { id: heapId, objectType: 'object', label: '[unreadable]', properties: [] };
  }
  heapRegistry[heapId] = heapObj;
  return heapObj;
}

function drawObject(obj, heapId, ctx) {
  var properties = [];
  var card = function (objectType, label) { return { id: heapId, objectType: objectType, label: label, properties: properties }; };
  // The global object is a card of its own, not the browser's thousands of names (#87).
  if (obj === global) return card('object', 'globalThis');
  if (proxyTargets.has(obj)) return card('object', 'Revoked Proxy');
  // A class that extends Array, Map or Set gives the card its name.
  var subclass = function (base) { var name = constructorName(obj); return name && name !== base ? name : ''; };
  if (ArrayIsArray(obj)) {
    drawElements(obj, obj.length, properties, ctx);
    drawNamedProperties(obj, properties, ctx);
    return card('array', subclass('Array'));
  }
  if (typeof obj === 'function') {
    // A class's static members, and a function's own properties (fib.cache), are drawn on its card (#93).
    drawOwnProperties(obj, properties, ctx);
    drawPrivateFields(obj, obj, properties, ctx);
    return card(isClass(obj) ? 'classDefinition' : 'function', functionName(obj) || 'anonymous');
  }
  var kind = builtinKind(obj);
  // A typed array is drawn as an array, its first 100 elements: not every index at every step (#91).
  if (kind === 'typedArray') {
    drawElements(obj, typedArrayLength(obj), properties, ctx);
    return card('array', typedArrayTag(obj));
  }
  if (kind === 'date') {
    var time = dateGetTime(obj);
    return card('date', time !== time ? 'Invalid Date' : dateToISOString(obj));
  }
  if (kind === 'regexp') {
    var flags = '';
    for (var f = 0; f < REGEXP_FLAGS.length; f++) if (REGEXP_FLAGS[f][2] !== null && REGEXP_FLAGS[f][2](obj)) flags += REGEXP_FLAGS[f][1];
    return card('regexp', '/' + regexpSource(obj) + '/' + flags);
  }
  if (kind === 'error') {
    // Its stack isn't read: V8 writes a stack's text the first time it is read,
    // from the error's name then, which a step taken before a constructor sets
    // the name would freeze (#47). Its message, unless a getter (#88).
    var message = dataProperty(obj, 'message');
    $push(properties, { key: 'message', value: message.found ? serializeValue(message.value, ctx) : { type: 'string', value: message.accessor ? '<getter>' : '' } });
    drawOwnProperties(obj, properties, ctx, ['message', 'stack']);
    return card('error', constructorName(obj) || 'Error');
  }
  if (kind === 'map') {
    // The first 50 entries (and how many more), read from the map itself, not its forEach (#88, #93).
    // Each entry's key text tells it apart (#57): a string quoted as Node writes it, so 1, '1' and 1n are three keys.
    var mapKeyText = function (k, keyValue) {
      if (keyValue.type === 'ref') return '#' + keyValue.heapId;
      if (typeof k === 'symbol') return symbolToString(k);
      if (typeof k === 'string') return "'" + k + "'";
      if (typeof k === 'bigint') return String(k) + 'n';
      return String(k);
    };
    var mapIterator = mapEntries(obj);
    for (var m = 0; m < 50; m++) {
      var entry = mapIteratorNext(mapIterator);
      if (entry.done) break;
      var k = entry.value[0];
      // The key is drawn as a value too, so an object key is a reference to its object (#48).
      var keyValue = serializeValue(k, ctx);
      $push(properties, {
        key: mapKeyText(k, keyValue),
        keyValue: keyValue,
        value: serializeValue(entry.value[1], ctx),
      });
    }
    moreMarker(mapSize(obj) - 50, properties);
    drawNamedProperties(obj, properties, ctx);
    return card('map', subclass('Map'));
  }
  if (kind === 'set') {
    var setIterator = setValues(obj);
    for (var s = 0; s < 50; s++) {
      var item = setIteratorNext(setIterator);
      if (item.done) break;
      $push(properties, { key: String(s), value: serializeValue(item.value, ctx) });
    }
    moreMarker(setSize(obj) - 50, properties);
    drawNamedProperties(obj, properties, ctx);
    return card('set', subclass('Set'));
  }
  // An object: its class if it has one, its own enumerable properties, and its private fields (#93).
  var name = constructorName(obj);
  drawOwnProperties(obj, properties, ctx);
  drawPrivateFields(obj, obj, properties, ctx);
  return name && name !== 'Object' ? card('class', name) : card('object', '');
}

// What kind of built-in an object is, by the prototypes it inherits from,
// confirmed by the built-in's own check (a Date made in a subclass is a date;
// an object inheriting from Date.prototype isn't).
function builtinKind(obj) {
  for (var p = ObjectGetPrototypeOf(obj); p !== null; p = ObjectGetPrototypeOf(p)) {
    if (p === TypedArrayPrototype) return typedArrayTag(obj) !== undefined ? 'typedArray' : null;
    if (p === DatePrototype) return brand(dateGetTime, obj) ? 'date' : null;
    if (p === RegExpPrototype) return brand(regexpSource, obj) ? 'regexp' : null;
    if (p === MapPrototype) return brand(mapSize, obj) ? 'map' : null;
    if (p === SetPrototype) return brand(setSize, obj) ? 'set' : null;
    if (p === ErrorPrototype) return errorIsError === null || errorIsError(obj) ? 'error' : null;
  }
  return null;
}
function brand(check, v) { try { check(v); return true; } catch (e) { return false; } }

// An array's or typed array's first 100 elements, read by their descriptors:
// a hole is drawn as empty, a getter isn't called (#48).
function drawElements(obj, length, properties, ctx) {
  for (var i = 0; i < length && i < 100; i++) {
    var cell = ObjectGetOwnPropertyDescriptor(obj, i);
    var value = !cell ? { type: 'empty', value: null, display: 'empty' }
      : !('value' in cell) ? { type: 'string', value: accessorText(cell) }
      : serializeValue(cell.value, ctx);
    $push(properties, { key: String(i), value: value });
  }
  moreMarker(length - 100, properties);
}

// "(N more)" after the entries drawn: arrays after 100, objects, maps and sets after 50 (#93).
function moreMarker(more, properties) {
  if (more > 0) $push(properties, { key: '...', value: { type: 'string', value: '(' + more + ' more)' } });
}

// The properties an array, map or set has besides its elements (#160): a
// match's index, input and groups, scores.max, the fields of a class that
// extends one. Their keys start with a dot, which the page shows under the
// elements. (Not of an array so long that listing its keys at every step would show.)
function drawNamedProperties(obj, properties, ctx) {
  if (ArrayIsArray(obj) && obj.length > 1000) return;
  var named = [];
  drawOwnProperties(obj, named, ctx);
  drawPrivateFields(obj, obj, named, ctx);
  for (var i = 0; i < named.length; i++) $push(properties, { key: '.' + named[i].key, value: named[i].value });
}

function accessorText(desc) { return desc.get && desc.set ? '<accessor>' : desc.get ? '<getter>' : '<setter>'; }

// An object's own enumerable properties, Symbol keys included as [Symbol(id)]
// (#48), the first 50, by their descriptors: a getter is drawn, never called.
// An array's indices, first among its keys, are its elements, drawn as such.
function drawOwnProperties(obj, properties, ctx, skip) {
  var keys = ObjectKeys(obj);
  var symbols = ObjectGetOwnPropertySymbols(obj);
  for (var sk = 0; sk < symbols.length; sk++) if (isEnumerable(obj, symbols[sk])) $push(keys, symbols[sk]);
  var shown = 0;
  var more = 0;
  var k = 0;
  if (ArrayIsArray(obj)) while (k < keys.length && String(keys[k] >>> 0) === keys[k]) k++;
  for (; k < keys.length; k++) {
    var key = keys[k];
    if (skip && $indexOf(skip, key) !== -1) continue;
    if (shown === 50) { more++; continue; }
    var desc = ObjectGetOwnPropertyDescriptor(obj, key);
    if (!desc) continue;
    var keyText = typeof key === 'symbol' ? '[' + symbolToString(key) + ']' : key;
    $push(properties, { key: keyText, value: 'value' in desc ? serializeValue(desc.value, ctx) : { type: 'string', value: accessorText(desc) } });
    shown++;
  }
  moreMarker(more, properties);
}

// A data property's value, up the prototype chain, never calling a getter.
function dataProperty(obj, key) {
  for (var p = obj; p !== null && p !== undefined; p = ObjectGetPrototypeOf(p)) {
    var d = ObjectGetOwnPropertyDescriptor(p, key);
    if (!d) continue;
    return 'value' in d ? { found: true, value: d.value } : { found: false, accessor: true };
  }
  return { found: false, accessor: false };
}

// A class, by its text: a class to the student, though typeof says function (#161).
var classes = new SafeWeakMap();
function isClass(fn) {
  if (!classes.has(fn)) classes.set(fn, $slice(functionToString(fn), 0, 5) === 'class');
  return classes.get(fn);
}

// A function's name, unless a static getter computes it.
function functionName(fn) {
  var d = ObjectGetOwnPropertyDescriptor(fn, 'name');
  return d && typeof d.value === 'string' ? d.value : '';
}

// The name of the class an object was made by, as obj.constructor.name reads
// it: the first constructor up its prototype chain (an anonymous class has
// none). A built-in getter (Iterator.prototype's) runs no program code, so it
// is followed; a program's getter isn't called.
function constructorName(obj) {
  for (var p = ObjectGetPrototypeOf(obj); p !== null; p = ObjectGetPrototypeOf(p)) {
    var d = ObjectGetOwnPropertyDescriptor(p, 'constructor');
    if (!d) continue;
    var ctor = 'value' in d ? d.value : isNative(d.get) ? ReflectApply(d.get, obj, []) : undefined;
    return typeof ctor === 'function' ? functionName(ctor) || null : null;
  }
  return null;
}
function isNative(fn) {
  if (typeof fn !== 'function' || looksNative.has(fn)) return false;
  try { return $test(/\{\s*\[native code\]\s*\}$/, functionToString(fn)); } catch (e) { return false; }
}

// Private fields (#93): each class with some gives the runtime a reader for
// each (__privateNames__, from a static block the instrumenter adds). An
// object shows those of every class it was made by; a class its static ones.
var privateReaders = new SafeWeakMap();
var ABSENT = { absent: true };
function drawPrivateFields(obj, target, properties, ctx) {
  var classes = [];
  if (typeof obj === 'function') $push(classes, obj);
  else {
    for (var p = ObjectGetPrototypeOf(obj); p !== null; p = ObjectGetPrototypeOf(p)) {
      var d = ObjectGetOwnPropertyDescriptor(p, 'constructor');
      if (d && typeof d.value === 'function' && privateReaders.has(d.value)) $unshift(classes, d.value);
    }
  }
  for (var c = 0; c < classes.length; c++) {
    var readers = privateReaders.get(classes[c]);
    if (!readers) continue;
    var names = ObjectKeys(readers);
    for (var n = 0; n < names.length; n++) {
      var value;
      try { value = readers[names[n]](target, ABSENT); } catch (e) { value = ABSENT; }
      if (value !== ABSENT) $push(properties, { key: names[n], value: serializeValue(value, ctx) });
    }
  }
}
function privateNames(cls, readers) {
  if (typeof cls === 'function') privateReaders.set(cls, readers);
}

// ── Heap collection ──

// Walk all frames in a stack snapshot and collect every referenced
// HeapObject (transitively through object properties) from the registry.
function collectHeap(stackSnapshot) {
  var seen = ObjectCreate(null);
  var result = [];
  function visit(val) {
    if (!val || val.type !== 'ref') return;
    if (seen[val.heapId]) return;
    seen[val.heapId] = true;
    var obj = heapRegistry[val.heapId];
    if (obj) {
      $push(result, obj);
      for (var p = 0; p < obj.properties.length; p++) {
        visit(obj.properties[p].value);
        if (obj.properties[p].keyValue) visit(obj.properties[p].keyValue);
      }
    }
  }
  for (var f = 0; f < stackSnapshot.length; f++) {
    var vars = stackSnapshot[f].variables;
    for (var v = 0; vars && v < vars.length; v++) visit(vars[v].value);
    var cvars = stackSnapshot[f].closureVars;
    for (var cv = 0; cvars && cv < cvars.length; cv++) visit(cvars[cv].value);
    if (stackSnapshot[f].thisArg) visit(stackSnapshot[f].thisArg);
  }
  return result;
}

// ── Steps ──

// Each variable of a { name: value } object, serialized.
function serializeVars(vars, ctx) {
  var entries = [];
  for (var i = 0; i < vars.names.length; i++) {
    if (vars.values[i] !== ABSENT) $push(entries, { name: vars.names[i], value: serializeValue(vars.values[i], ctx) });
  }
  return entries;
}

// A test's step (#24), with its result. loop, names, values: the loop's own
// variables, in a frame of theirs: a for loop's let and const, whose scope is
// made in the loop's body.
function condition(value, line, expression, scope, loop, names, values) {
  if (busy) return value;
  going();
  var columnRange = null;
  if (ArrayIsArray(line)) {
    columnRange = { startCol: line[1], endCol: line[2] };
    line = line[0];
  }
  busy++;
  try {
    dropEntered();
    callStack[callStack.length - 1].scope = scope || null;
    var ctx = newDrawing();
    var stack = readStack(ctx);
    if (loop) $push(stack, { name: loop, variables: names ? serializeVars({ names: makeReader(names).names, values: values }, ctx) : [], isBlockScope: true });
    var snap = outputOf({ step: snapshots.length, line: line, callStack: stack, heap: collectHeap(stack), condition: { expression: expression, result: !!value, line: line } });
    if (columnRange) snap.columnRange = columnRange;
    lastDepth = depth() + (loop ? 1 : 0);
    record(snap);
  } finally {
    busy--;
  }
  return value;
}

// The step before a statement runs (#24), in the block its scope says. As
// CPython reports a line once while a frame stays on it, a statement on the
// line its frame last stepped at (a(); b();, if (n < 2) return n;) takes no
// step of its own. The final capture is always a step.
function capture(line, scope) {
  if (busy) return;
  going();
  takeStep(line, scope || null, false);
}

function takeStep(line, scope, isFinal) {
  var columnRange = null;
  if (ArrayIsArray(line)) {
    columnRange = { startCol: line[1], endCol: line[2] };
    line = line[0];
  }
  busy++;
  try {
    dropEntered();
    callStack[callStack.length - 1].scope = scope;
    var last = snapshots[snapshots.length - 1];
    var now = depth();
    var sameDepth = last && lastDepth === now;
    if (isFinal) {
      // The final state marks the line that ran last, if the program's frame took that step.
      if (sameDepth) line = last.line;
    } else if (sameDepth && last.line === line && (last.condition || (!framePushed && iterations === stepIterations))) {
      // (A statement on its test's line, as in while (a < 3) a++;, is part of the test's step.)
      return;
    }
    framePushed = false;
    stepIterations = iterations;
    var ctx = newDrawing();
    var stack = readStack(ctx);
    var snap = outputOf({ step: snapshots.length, line: line, callStack: stack, heap: collectHeap(stack) });
    if (columnRange) snap.columnRange = columnRange;
    lastDepth = now;
    record(snap);
  } finally {
    busy--;
  }
}

// ── Frames ──

// A frame the program's code would push while a step is being recorded: never on the stack.
var DETACHED = { name: '', reader: NO_VARIABLES, scope: null };

function pushOnto(frame) {
  // A function entered on an empty stack after the script ended was called by the event loop.
  if (scriptDone && callStack.length === 1 && !nextLabel) nextLabel = 'promise callback';
  callStack[callStack.length - 1].stale = true;
  $push(callStack, frame);
}

// names, fill: a reader of the variables the function closes over (#90), made
// inside it by the instrumenter. thisVal: its this, unless it is an arrow function.
// id: its frame may be there already, pushed for its parameters' defaults (#169).
function pushFrame(name, names, fill, thisVal, id) {
  if (busy) return DETACHED;
  var top = callStack[callStack.length - 1];
  var frame = id && top.entering === id && top.entered ? top : null;
  if (frame) { frame.entering = 0; frame.stale = true; }
  else { frame = { name: name, reader: NO_VARIABLES, scope: null }; pushOnto(frame); }
  if (names) frame.closure = makeReader(names, fill);
  // Its this, unless it is the global object or there is none.
  if (thisVal !== undefined && thisVal !== global) frame.rawThis = thisVal;
  framePushed = true;
  return frame;
}

// A function's frame, pushed while its parameters' default values are worked
// out, if one calls a function (#169): __enter__ before the value,
// __entered__ once it is there. The body takes the frame over (pushFrame).
function enter(name, id, names, fill, thisVal) {
  if (busy) return;
  var top = callStack[callStack.length - 1];
  if (top.entering === id && top.entered) { top.entered = false; top.reader = makeReader(names, fill); return; }
  var frame = { name: name, reader: makeReader(names, fill), scope: null, entering: id, entered: false };
  if (thisVal !== undefined && thisVal !== global) frame.rawThis = thisVal;
  pushOnto(frame);
  framePushed = true;
}
function entered(value) {
  var top = callStack[callStack.length - 1];
  if (!busy && top.entering) top.entered = true;
  return value;
}

// A derived class's constructor has its this once super() returns (#93): super(…)'s value.
function thisReady(frame, value) {
  if (frame && frame !== DETACHED) frame.rawThis = value;
  return value;
}

// Take a frame, and every frame above it, off the stack, wherever it is now
// (#44). Each function's body ends in a finally calling this, so the frame
// goes when its code has ended, however it does: a return, once the finally
// blocks around it have run (#168), a throw.
// A suspended generator or async function that ends (a rejected await nothing
// caught, a generator's return()) drops its saved frames.
function leave(frame) {
  if (!frame || frame === DETACHED) return;
  if (frame.saved) { frame.saved = null; return; }
  var at = $lastIndexOf(callStack, frame);
  if (at > 0) callStack.length = at;
}

// At a yield or await, a generator's or async function's frame leaves the
// stack, as a debugger shows it, and comes back when it resumes, on top of
// whatever is running then (#44).
function suspend(frame, value) {
  if (busy || frame === DETACHED) return value;
  var at = $lastIndexOf(callStack, frame);
  if (at > 0) frame.saved = $splice(callStack, at);
  return value;
}
function resume(frame, value) {
  if (busy || frame === DETACHED) return value;
  var saved = frame.saved;
  if (saved) {
    if (scriptDone && callStack.length === 1 && !nextLabel) nextLabel = 'resumed after await';
    frame.saved = null;
    callStack[callStack.length - 1].stale = true;
    for (var i = 0; i < saved.length; i++) $push(callStack, saved[i]);
    framePushed = true;
  }
  return value;
}

// yield* xs and for await (x of xs) wait without a yield or await the
// instrumenter could wrap: the frame leaves the stack at each value they wait
// for, through an iterator that stands for the program's own. It gives the
// very results that one gives, so nothing takes another turn of the event
// loop, and it is made, and asked, where JavaScript does.
function standIn(value, symbol, method, before, after) {
  var make = function () {
    var inner = ReflectApply(method, value, []);
    if (inner === null || typeof inner !== 'object' && typeof inner !== 'function') return inner;
    var next = inner.next;
    var pass = function (fn) {
      return function (sent) {
        before();
        try { return ReflectApply(fn, inner, arguments.length ? [sent] : []); } finally { after(); }
      };
    };
    var outer = { next: typeof next === 'function' ? pass(next) : next };
    var optional = function (name) {
      ObjectDefineProperty(outer, name, { get: function () { var fn = inner[name]; return typeof fn === 'function' ? pass(fn) : fn; } });
    };
    optional('return');
    optional('throw');
    return outer;
  };
  var iterable = { __proto__: null };
  iterable[symbol] = make;
  return iterable;
}

// for await (x of xs): the values of xs, the function suspended while it waits for each (#172).
// text: xs as the program writes it, for the browser's own message if it can't be iterated.
function awaiting(frame, value, text) {
  if (busy || frame === DETACHED || value === null || value === undefined) return value;
  var symbol = Symbol.asyncIterator;
  var method = value[symbol];
  if (method === undefined || method === null) { symbol = Symbol.iterator; method = value[symbol]; }
  if (method === undefined || method === null) throw new TypeError(text + ' is not async iterable');
  if (typeof method !== 'function') return value;
  return standIn(value, symbol, method, function () {}, function () { suspend(frame); });
}

// yield* xs: the function is on the stack while xs works out its next value, which it is asked for
// through it, and waits with it (#169).
function delegate(frame, value, isAsync) {
  if (busy || frame === DETACHED || value === null || value === undefined) return suspend(frame, value);
  var symbol = isAsync ? Symbol.asyncIterator : Symbol.iterator;
  var method = value[symbol];
  if (isAsync && (method === undefined || method === null)) { symbol = Symbol.iterator; method = value[symbol]; }
  if (typeof method !== 'function') return suspend(frame, value);
  return standIn(value, symbol, method, function () { resume(frame); }, function () { suspend(frame); });
}

// A return: a step showing the returned value. The frame leaves once the
// function's code has ended (__leave__): a finally block around the return
// runs first (#168). atEnd: at the function's closing brace, outside its blocks.
function popFrame(retVal, line, atEnd) {
  if (busy) return retVal;
  if (stopReason === null && timeUp()) stop('time');
  if (line === undefined || callStack.length === 1 || stopReason !== null || snapshots.length >= MAX_SNAPSHOTS) return retVal;
  busy++;
  try {
    dropEntered();
    if (atEnd) callStack[callStack.length - 1].scope = null;
    var ctx = newDrawing();
    var stack = readStack(ctx, { value: serializeValue(retVal, ctx) });
    lastDepth = depth();
    record(outputOf({ step: snapshots.length, line: line, callStack: stack, heap: collectHeap(stack) }));
  } finally {
    busy--;
  }
  return retVal;
}

// Each loop iteration (the loop guard, #91): a loop that takes no step stops
// after MAX_SILENT_ITERATIONS, and every loop at the time budget.
function loop() {
  if (busy) return;
  if (stopReason !== null) throw STOP;
  iterations++;
  if (++sinceStep > MAX_SILENT_ITERATIONS) stop('loop');
  if ((iterations & 1023) === 0 && timeUp()) stop('time');
}

// ── The end of the script, and its callbacks (#45) ──

// names, fill: a reader of the top-level names the program declares.
// assigned: the names it assigns without declaring them, which JavaScript
// makes properties of the global object (#147), as it does this.x = 1 there:
// they are shown after the declared ones, in the order they appeared. One the
// browser has as well (name, in a worker) counts once the program has given
// it another value.
var borrowed = ObjectCreate(null);
function setGlobals(names, fill, assigned) {
  callStack[0].reader = makeReader(names, fill);
  for (var i = 0; assigned && i < assigned.length; i++) if (hostNames[assigned[i]]) borrowed[assigned[i]] = global[assigned[i]];
}
function undeclaredGlobals(declared) {
  var vars = { names: [], values: [] };
  var add = function (name, value) { $push(vars.names, name); $push(vars.values, value); };
  var shared = ObjectKeys(borrowed);
  for (var s = 0; s < shared.length; s++) if (global[shared[s]] !== borrowed[shared[s]]) add(shared[s], global[shared[s]]);
  var keys = ObjectKeys(global);
  for (var k = 0; k < keys.length; k++) {
    if (hostNames[keys[k]] || $indexOf(declared, keys[k]) !== -1) continue;
    var desc = ObjectGetOwnPropertyDescriptor(global, keys[k]);
    if (desc && 'value' in desc) add(keys[k], desc.value);
  }
  return vars;
}

// The script's last step: the state when its synchronous code has run (all
// of it, if nothing is left to run). The program's timers and promise
// callbacks run after it, each step that starts one labeled.
function endScript(line) {
  if (line > 0) {
    going();
    takeStep(line, null, true);
  }
  scriptDone = true;
  scriptEndStep = snapshots.length;
}

// Timers run by virtual time, so a 2-second timeout takes no time: in order
// of when they are due, then of when they were set, a delay below 1 ms being 1
// ms (as in Node). Each callback runs after the microtasks before it.
var virtualNow = 0;
var timers = [];
var timerId = 0;
var timerSeq = 0;
function addTimer(fn, ms, args, repeat) {
  ms = Number(ms);
  if (!(ms >= 1 && ms <= 2147483647)) ms = 1;
  var t = { id: ++timerId, fn: fn, args: args, due: virtualNow + Math.floor(ms), seq: ++timerSeq, interval: repeat ? Math.floor(ms) : null };
  $push(timers, t);
  return t.id;
}
function clearTimer(id) {
  for (var i = 0; i < timers.length; i++) if (timers[i].id === id) { $splice(timers, i, 1); return; }
}
function nextTimer() {
  var best = null;
  for (var i = 0; i < timers.length; i++) {
    var t = timers[i];
    if (!best || t.due < best.due || (t.due === best.due && t.seq < best.seq)) best = t;
  }
  return best;
}

// The clock the program reads moves with virtual time too (#92): Date.now(),
// new Date(), performance.now() and console.time are ahead of the real
// clock by the time the timers skipped.
function clock() { return DateNow() + virtualNow; }

// The first rejection nothing handled, and the first exception a callback
// didn't catch (a timer's, or a task of the program's own, like a
// MessageChannel's handler): each ends the run, as in Node.
var unhandled = null;
var callbackError = null;
if (typeof hostAddEventListener === 'function') {
  ReflectApply(hostAddEventListener, global, ['unhandledrejection', function (e) {
    if (!unhandled) unhandled = { reason: e.reason };
    if (e.preventDefault) e.preventDefault();
  }]);
  ReflectApply(hostAddEventListener, global, ['error', function (e) {
    if (!callbackError) callbackError = { error: e.error, kind: 'callback' };
    if (e.preventDefault) e.preventDefault();
  }]);
}

// Network requests in flight (#92): the event loop waits for them, up to the time budget.
var pendingIO = 0;

// Messages the program posted on ports of its own (a MessageChannel), and how many of them the event loop
// has waited for: nothing orders their delivery with the runtime's own hops (on Linux, under Node, both hops
// can come first), so before ending the run it gives them a moment, once per batch posted.
var portPosts = 0, portPostsWaited = 0;
var PORT_GRACE_MS = 50;

// Run a function in a new task, once the current one's microtasks have run.
var hop = (function () {
  if (typeof HostMessageChannel === 'function') {
    var channel = new HostMessageChannel();
    var queue = [];
    channel.port1.onmessage = function () { var fn = queue[0]; $splice(queue, 0, 1); fn(); };
    var postToPort = uncurryThis(channel.port2.postMessage);
    return function (fn) { $push(queue, fn); postToPort(channel.port2, null); };
  }
  return typeof hostSetTimeout === 'function' ? function (fn) { hostSetTimeout(fn, 0); } : null;
})();

// After the script: let its microtasks run, then each timer that is due, and
// reply (done) when nothing is left, at the first uncaught exception or
// unhandled rejection, at a limit, or once the program called close().
function eventLoop(done) {
  var finish = function (err, kind) { done(arguments.length === 0 ? runResult() : runResult(err, kind)); };
  if (!hop) { finish(); return; }
  var check = function () {
    if (stopReason !== null) return finish();
    if (callbackError) return finish(callbackError.error, callbackError.kind);
    if (unhandled) return finish(unhandled.reason, 'promise');
    if (timeUp()) { stopReason = 'time'; return finish(); }
    if (closed) { finalStep(); return finish(); }
    var t = nextTimer();
    // While a request is in flight, virtual time doesn't run ahead of the real clock: wait for it.
    if (pendingIO > 0 && (!t || t.due > DateNow() - runStart)) {
      hostSetTimeout(tick, 4);
      return;
    }
    if (!t) {
      // A message to a port of the program's may still be on its way: its handler's steps and exception belong to the run.
      if (portPosts > portPostsWaited) {
        portPostsWaited = portPosts;
        hostSetTimeout(tick, PORT_GRACE_MS);
        return;
      }
      finalStep();
      return finish();
    }
    virtualNow = t.due;
    if (t.interval !== null) { t.due = virtualNow + t.interval; t.seq = ++timerSeq; }
    else clearTimer(t.id);
    nextLabel = t.interval !== null ? 'setInterval callback' : 'setTimeout callback';
    try {
      if (typeof t.fn === 'function') ReflectApply(t.fn, undefined, t.args);
    } catch (e) {
      nextLabel = null;
      return finish(e, 'callback');
    }
    nextLabel = null;
    tick();
  };
  // Two hops: one for the microtasks, one for the browser's unhandledrejection task.
  var tick = function () { hop(function () { hop(check); }); };
  tick();
}

// When callbacks ran after the script, the last step is the state after them all.
function finalStep() {
  if (snapshots.length <= scriptEndStep) return;
  var last = snapshots[snapshots.length - 1];
  try { going(); takeStep(last.line, null, true); } catch (e) { /* a limit */ }
}

// ── The globals the program sees ──

// Function.prototype.toString gives a function's own text, not its
// instrumented one (#47), and the runtime's functions the program can reach
// (setTimeout, console.log, toString itself) look like the browser's own.
var looksNative = new SafeWeakSet();
var sourceTextMap = new SafeMap();
function sourceTexts(texts) {
  var keys = ObjectKeys(texts);
  for (var i = 0; i < keys.length; i++) sourceTextMap.set(keys[i], texts[keys[i]]);
}
function sourceKey(text) {
  var h1 = 0xdeadbeef;
  var h2 = 0x41c6ce57;
  for (var i = 0; i < text.length; i++) {
    var c = $charCodeAt(text, i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return text.length + ':' + (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}
var nativeLooking = function (fn) { looksNative.add(fn); return fn; };
define(Function.prototype, 'toString', nativeLooking(function toString() {
  if (looksNative.has(this)) return 'function ' + functionName(this) + '() { [native code] }';
  var text = functionToString(this);
  var original = sourceTextMap.get(sourceKey(text));
  return original === undefined ? text : original;
}));
var defineGlobal = function (name, value) { define(global, name, nativeLooking(value)); };

defineGlobal('setTimeout', function setTimeout(fn) { return addTimer(fn, arguments[1], $slice(arguments, 2), false); });
defineGlobal('setInterval', function setInterval(fn) { return addTimer(fn, arguments[1], $slice(arguments, 2), true); });
defineGlobal('clearTimeout', function clearTimeout(id) { clearTimer(id); });
defineGlobal('clearInterval', function clearInterval(id) { clearTimer(id); });
if (typeof hostQueueMicrotask === 'function') {
  defineGlobal('queueMicrotask', function queueMicrotask(fn) {
    hostQueueMicrotask(function () {
      nextLabel = 'queueMicrotask callback';
      try { fn(); } catch (e) { if (!callbackError) callbackError = { error: e, kind: 'callback' }; }
      nextLabel = null;
    });
  });
}
defineGlobal('close', function close() { closed = true; });

// The clock (#92).
var VirtualDate = new HostProxy(HostDate, {
  construct: function (target, args, newTarget) {
    return ReflectConstruct(HostDate, args.length === 0 ? [clock()] : args, newTarget === VirtualDate ? HostDate : newTarget);
  },
  apply: function () { return dateToString(new HostDate(clock())); },
});
define(HostDate, 'now', nativeLooking(function now() { return clock(); }));
define(DatePrototype, 'constructor', VirtualDate);
defineGlobal('Date', VirtualDate);
if (perfNow !== null) define(hostPerformance, 'now', nativeLooking(function now() { return perfNow(hostPerformance) + virtualNow; }));

// Proxies are drawn and printed as their targets (#88): each one's target is kept.
var proxyTargets = new SafeWeakMap();
var TrackedProxy = function Proxy(target, handler) {
  if (new.target === undefined) throw new TypeError("Constructor Proxy requires 'new'");
  var proxy = new HostProxy(target, handler);
  proxyTargets.set(proxy, target);
  return proxy;
};
define(TrackedProxy, 'revocable', nativeLooking(function revocable(target, handler) {
  var made = HostProxy.revocable(target, handler);
  proxyTargets.set(made.proxy, target);
  return { proxy: made.proxy, revoke: nativeLooking([function () { proxyTargets.set(made.proxy, null); made.revoke(); }][0]) };
}));
ObjectDefineProperty(TrackedProxy, 'prototype', { value: undefined });
defineGlobal('Proxy', TrackedProxy);

// Promises' states (#92), for the console: a promise made by Promise.resolve
// or Promise.reject, settled by its executor's resolve or reject, or seen
// settled by a then callback. (An async function's promise isn't seen until
// a then callback runs.)
var promiseStates = new SafeWeakMap();
function settle(p, rejected, value) { if (!promiseStates.has(p)) promiseStates.set(p, { rejected: rejected, value: value }); }
// Whether resolving with a value waits for it (a thenable): its then, found without running a getter.
function thenable(v) {
  if (v === null || (typeof v !== 'object' && typeof v !== 'function')) return false;
  if (proxyTargets.has(v)) return true;
  for (var o = v; o !== null; o = ObjectGetPrototypeOf(o)) {
    var d = ObjectGetOwnPropertyDescriptor(o, 'then');
    if (d) return !('value' in d) || typeof d.value === 'function';
  }
  return false;
}
var TrackedPromise;
var promiseStatics = new SafeMap();
var hostThis = function (receiver) { return receiver === TrackedPromise ? HostPromise : receiver; };
promiseStatics.set('resolve', nativeLooking(function resolve(value) {
  var p = ReflectApply(HostPromise.resolve, hostThis(this), [value]);
  if (p !== value && !thenable(value)) settle(p, false, value);
  return p;
}));
promiseStatics.set('reject', nativeLooking(function reject(reason) {
  var p = ReflectApply(HostPromise.reject, hostThis(this), [reason]);
  settle(p, true, reason);
  return p;
}));
$forEach(ObjectGetOwnPropertyNames(HostPromise), function (name) {
  var d = ObjectGetOwnPropertyDescriptor(HostPromise, name);
  if (promiseStatics.has(name) || !d || typeof d.value !== 'function') return;
  var hostStatic = d.value;
  // (Called on the global Promise, a static runs as on the browser's, so its promises are made as the browser makes them.)
  var wrapper = { m: function () { return ReflectApply(hostStatic, hostThis(this), arguments); } }.m;
  ObjectDefineProperty(wrapper, 'name', { value: name });
  promiseStatics.set(name, nativeLooking(wrapper));
});
TrackedPromise = new HostProxy(HostPromise, {
  construct: function (target, args, newTarget) {
    var executor = args[0];
    var made = null;
    var early = null;
    var once = false;
    var note = function (rejected, value) { if (made) settle(made, rejected, value); else early = { rejected: rejected, value: value }; };
    var promise = ReflectConstruct(HostPromise, typeof executor !== 'function' ? args : [function (resolve, reject) {
      var fns = [
        function (value) { if (!once) { once = true; if (!thenable(value)) note(false, value); } return resolve(value); },
        function (reason) { if (!once) { once = true; note(true, reason); } return reject(reason); },
      ];
      nativeLooking(fns[0]);
      nativeLooking(fns[1]);
      return ReflectApply(executor, undefined, fns);
    }], newTarget === TrackedPromise ? HostPromise : newTarget);
    made = promise;
    if (early) settle(promise, early.rejected, early.value);
    return promise;
  },
  get: function (target, key, receiver) {
    return promiseStatics.has(key) ? promiseStatics.get(key) : ReflectGet(target, key, receiver);
  },
});
define(HostPromise.prototype, 'then', nativeLooking(function then(onFulfilled, onRejected) {
  var p = this;
  return ReflectApply(hostThen, p, [
    typeof onFulfilled === 'function' ? function (value) { settle(p, false, value); return ReflectApply(onFulfilled, undefined, [value]); } : onFulfilled,
    typeof onRejected === 'function' ? function (reason) { settle(p, true, reason); return ReflectApply(onRejected, undefined, [reason]); } : onRejected,
  ]);
}));
defineGlobal('Promise', TrackedPromise);

// The program's posts on its own ports, counted for the event loop (portPosts). The runtime's hops post through
// the method as it was before this (uncurried in hop), so they aren't counted.
var HostMessagePort = global.MessagePort;
if (typeof HostMessagePort === 'function' && HostMessagePort.prototype && typeof HostMessagePort.prototype.postMessage === 'function') {
  var hostPortPost = HostMessagePort.prototype.postMessage;
  define(HostMessagePort.prototype, 'postMessage', nativeLooking({ postMessage: function (message) {
    portPosts++;
    return ReflectApply(hostPortPost, this, arguments);
  } }.postMessage));
}

// Requests in flight keep the event loop waiting (#92): fetch, and reading a response's body.
function trackIO(start) {
  pendingIO++;
  var settled = false;
  var done = function () { if (!settled) { settled = true; pendingIO--; } };
  var request;
  try { request = start(); } catch (e) { done(); throw e; }
  return new HostPromise(function (resolve, reject) {
    promiseThen(request, function (value) { done(); resolve(value); }, function (reason) { done(); reject(reason); });
  });
}
if (typeof hostFetch === 'function') {
  defineGlobal('fetch', function fetch(input) {
    var args = arguments;
    return trackIO(function () { return ReflectApply(hostFetch, global, args); });
  });
}
if (typeof HostResponse === 'function') {
  $forEach(['text', 'json', 'arrayBuffer', 'blob', 'formData', 'bytes'], function (name) {
    var d = ObjectGetOwnPropertyDescriptor(HostResponse.prototype, name);
    if (!d || typeof d.value !== 'function') return;
    var method = d.value;
    var wrapper = { m: function () { var self = this; var args = arguments; return trackIO(function () { return ReflectApply(method, self, args); }); } }.m;
    ObjectDefineProperty(wrapper, 'name', { value: name });
    define(HostResponse.prototype, name, nativeLooking(wrapper));
  });
}

// A DataCloneError quotes the function it couldn't clone: with its own text.
if (typeof hostStructuredClone === 'function') {
  var firstFunction = function (value, seen) {
    if (typeof value === 'function') return value;
    if (value === null || typeof value !== 'object' || seen.has(value)) return null;
    seen.add(value);
    var parts = [];
    var kind = builtinKind(value);
    if (kind === 'map') {
      var it = mapEntries(value);
      for (var e = mapIteratorNext(it); !e.done; e = mapIteratorNext(it)) { $push(parts, e.value[0]); $push(parts, e.value[1]); }
    } else if (kind === 'set') {
      var si = setValues(value);
      for (var v = setIteratorNext(si); !v.done; v = setIteratorNext(si)) $push(parts, v.value);
    } else {
      var keys = ObjectKeys(value);
      for (var k = 0; k < keys.length; k++) { var d = ObjectGetOwnPropertyDescriptor(value, keys[k]); if (d && 'value' in d) $push(parts, d.value); }
    }
    for (var i = 0; i < parts.length; i++) { var f = firstFunction(parts[i], seen); if (f) return f; }
    return null;
  };
  defineGlobal('structuredClone', function structuredClone(value) {
    try {
      return ReflectApply(hostStructuredClone, this, arguments);
    } catch (e) {
      var fn = e && e.name === 'DataCloneError' ? firstFunction(value, new SafeSet()) : null;
      if (fn) {
        try {
          // (The browser may shorten the text it quotes, so the quote is found by its start.)
          var message = String(e.message);
          var raw = functionToString(fn);
          var own = ReflectApply(Function.prototype.toString, fn, []);
          var start = $indexOf(message, $slice(raw, 0, 20));
          var end = StringPrototypeLastIndexOf(message, ' could not be cloned');
          if (raw !== own && start !== -1 && end > start) {
            ObjectDefineProperty(e, 'message', { value: $slice(message, 0, start) + own + $slice(message, end), writable: true, configurable: true, enumerable: false });
          }
        } catch (ignored) { /* leave the message */ }
      }
      throw e;
    }
  });
}

// ── Stack traces (#47) ──

// The program's line for each line of its script, and where its script is:
// a stack trace names the program's functions and lines (at add (main.js:3)),
// and leaves out the runtime's and the worker's frames. V8's
// Error.prepareStackTrace; other browsers keep their own stacks.
var programLineMap = null;
var programSite = null;
function programLines(map) {
  programLineMap = map;
  if (typeof Error.captureStackTrace !== 'function') return;
  var previous = Error.prepareStackTrace;
  var holder = {};
  Error.prepareStackTrace = function (e, sites) { return sites; };
  // (V8 makes the stack when it is first read: read it before putting prepareStackTrace back.)
  var sites;
  try { Error.captureStackTrace(holder, programLines); sites = holder.stack; } finally { Error.prepareStackTrace = previous; }
  if (!ArrayIsArray(sites) || !sites[0] || typeof sites[0].getLineNumber !== 'function') return;
  programSite = { base: sites[0].getLineNumber() - 1, file: sites[0].getFileName(), origin: sites[0].getEvalOrigin() };
  Error.prepareStackTrace = prepareStackTrace;
}
function prepareStackTrace(error, sites) {
  var header;
  try { header = errorToString(error); } catch (e) { header = 'Error'; }
  var out = header;
  for (var i = 0; i < sites.length; i++) {
    var site = sites[i];
    if (site.getFileName() !== programSite.file || site.getEvalOrigin() !== programSite.origin) continue;
    var line = programLineMap[site.getLineNumber() - programSite.base];
    if (!line) continue;
    var name = site.getFunctionName();
    out += '\n    at ' + (name ? (site.isConstructor() ? 'new ' : '') + name + ' (main.js:' + line + ')' : 'main.js:' + line);
  }
  return out;
}

// ── Console ──

// The program's console prints as Node does (inspect.ts). Each call's text
// becomes lines on its stream: log, info, debug, dir, table, count, group and
// time write to stdout; warn, error, trace and assert to stderr. Output past
// MAX_CONSOLE_LINES lines or MAX_CONSOLE_CHARS characters is cut off, and the
// run stops there (#91; JavaTutor and PyTutor stop at the same cap, #56).
${CONSOLE_SOURCE}
${ITERATORS_SOURCE}
trackIterators(function (target, name, method) { define(target, name, nativeLooking(method)); });
__tutorFormat__.hooks.iteratorItems = iteratorItems;
__tutorFormat__.hooks.now = function () { return (perfNow !== null ? perfNow(hostPerformance) : DateNow()) + virtualNow; };
__tutorFormat__.hooks.promiseState = function (p) { return promiseStates.get(p); };
__tutorFormat__.hooks.proxyTarget = function (v) { return proxyTargets.has(v) ? proxyTargets.get(v) : undefined; };
function write(stream, text) {
  if (stopReason !== null) throw STOP;
  if (stream === 'stderr') stderrUsed = true;
  var lines = $split(String(text), '\n');
  for (var i = 0; i < lines.length; i++) writeLine(lines[i], stream, stream === 'stdout');
}
function writeLine(line, stream, printed, input) {
  // Output past the cap is cut off there, and the run stops (as JavaTutor's and PyTutor's, #56).
  if (consoleLines.length >= MAX_CONSOLE_LINES) stop('output');
  var room = MAX_CONSOLE_CHARS - outputChars, fits = line.length <= room;
  if (!fits) line = $slice(line, 0, room);
  outputChars += line.length;
  if (fits || room > 0) {
    $push(consoleLines, input && fits ? { text: line, stream: stream, input: input } : { text: line, stream: stream });
    if (printed) $push(stdout, line);
  }
  if (!fits) stop('outputChars');
}
var programConsole = __makeConsole__(write);
$forEach(ObjectKeys(programConsole), function (name) { if (typeof programConsole[name] === 'function') nativeLooking(programConsole[name]); });
define(global, 'console', programConsole);

// ── Dialogs (#163) ──

// prompt(), confirm() and alert() as a page has them, on the console: a
// dialog's text, then what the program gets, the next line of the stdin panel
// (as input, #32). None of it is console output, so none is in stdout. With
// no line left, prompt() and confirm() are cancelled.
var typedLines = $split($replace(${JSON.stringify(stdin)}, /\r\n?/g, '\n'), '\n');
if (typedLines[typedLines.length - 1] === '') $pop(typedLines);
var nextTyped = 0;
var CANCELLED = '(no input left: cancelled)';
function dialog(text, reads) {
  if (stopReason !== null) throw STOP;
  dialogUsed = true;
  var answer = !reads ? null : nextTyped < typedLines.length ? typedLines[nextTyped++] : null;
  var lines = $split(text, '\n');
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (line !== '' && line[line.length - 1] === '\r') line = $slice(line, 0, -1);
    if (!reads || i < lines.length - 1) { writeLine(line, 'stdout', false); continue; }
    if (line !== '' && !$test(/\s$/, line)) line += ' ';
    var typed = answer === null ? CANCELLED : answer;
    writeLine(line + typed, 'stdout', false, [[line.length, line.length + typed.length]]);
  }
  return answer;
}
// (As a string argument is converted: toString() is called, and a symbol refused.)
var textOf = function (value) { return $concat('', value); };
defineGlobal('alert', function alert() { dialog(arguments.length ? textOf(arguments[0]) : '', false); });
defineGlobal('prompt', function prompt() {
  var text = arguments[0] === undefined ? '' : textOf(arguments[0]);
  var otherwise = arguments[1] === undefined ? '' : textOf(arguments[1]);
  var answer = dialog(text, true);
  // An empty line is Enter alone, which takes what the dialog starts with.
  return answer === '' ? otherwise : answer;
});
defineGlobal('confirm', function confirm() {
  var answer = dialog(arguments[0] === undefined ? '' : textOf(arguments[0]), true);
  return answer !== null && !$test(/^\s*(?:n|no|false|cancel)\s*$/i, answer);
});

// ── The functions the instrumented program calls ──

var exposed = {
  __capture__: capture, __condition__: condition, __pushFrame__: pushFrame, __popFrame__: popFrame,
  __leave__: leave, __suspend__: suspend, __resume__: resume, __thisReady__: thisReady, __loop__: loop,
  __endScript__: endScript, __setGlobals__: setGlobals, __privateNames__: privateNames,
  __programLines__: programLines, __sourceTexts__: sourceTexts, __scope__: scope, __at__: at, __reads__: reads,
  __enter__: enter, __entered__: entered, __delegate__: delegate, __awaiting__: awaiting,
};
$forEach(ObjectKeys(exposed), function (name) {
  ObjectDefineProperty(global, name, { value: exposed[name], writable: false, configurable: true, enumerable: false });
});

return { runResult: runResult, eventLoop: eventLoop, postable: postable };
})()`;
}
