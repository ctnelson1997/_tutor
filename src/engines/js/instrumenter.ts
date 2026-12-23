/**
 * AST Instrumenter
 *
 * Parses user JavaScript with Acorn, then walks the AST and injects:
 *  - __capture__(line, scope) before each statement, and once at the
 *    end of the program (steps as pythontutor.com takes them, #24)
 *  - __condition__(test, line, text, scope) around if and loop tests
 *  - __pushFrame__(name) at function entry, and __reads__(frame, reader):
 *    how the runtime reads the function's variables
 *  - __scope__(parent, label, reader) in each block that declares variables
 *    of its own, naming where the statements in it are
 *  - __popFrame__(value, line) at a return or the function's closing brace,
 *    a step showing the returned value
 *  - __loop__() at the top of each loop body: the loop guard (#91)
 *
 * The program's variables are read by the runtime, never handed to it: each
 * scope has a reader, a function made inside it that gives the scope's own
 * variables as they are when it is called. So a step shows every frame as it
 * is then, whichever code changed it (#145, #146, #170), and a variable
 * apart from the one it hides (#171).
 *
 * The program keeps its directives first (a 'use strict' applies, #89), and
 * runs as a script of its own (executor.ts, #87).
 */

import * as acorn from 'acorn';
import { generate } from 'astring';

// We work with acorn's ESTree nodes but need to cast to extend them
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyNode = any;

// Where the code being instrumented is: the variable holding its innermost
// scope (__scope__), or null in a function's or the program's own scope.
let _scope: string | null = null;
let _scopeCount = 0;

// The variables shown in the same frame as that scope's: one that hides
// another of them needs a frame of its own to be told apart (#171).
let _frameNames: string[] = [];

// Tracks function nesting depth so we can identify closure variables.
let _functionDepth = 0;

// When inside a nested function, holds the names of variables closed over
// from enclosing function scope(s): the function's frame reads them through
// a reader made inside it (#90), and nested functions inherit them.
let _closureVarNames: string[] | null = null;

// The names assigned inside the functions of the enclosing functions: a
// closure variable among them can change while the function reading it waits.
let _changing: Set<string> = new Set();

// Whether the code being instrumented is strict: a sloppy function's block
// function declarations are also variables of the function (Annex B, #93).
let _strict = false;

// Block function declarations that are also the enclosing function's
// variables in sloppy code (Annex B): read with typeof first, as JavaScript
// doesn't make the variable when another declaration has the name (#93).
let _guardedNames: Set<string> = new Set();

/**
 * Instrument a user's source code for step-by-step state capture.
 * Returns the instrumented source string.
 * Throws on parse errors.
 */
export function instrument(source: string): string {
  // Parse the user's code
  const ast = acorn.parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'script',
    locations: true,
  }) as AnyNode;
  // Each function's own text, before instrumentation changes it (#47).
  const originalFunctions = functionTexts(ast, source);

  // The program's directives stay first, so a 'use strict' applies to it (#89).
  const directives = takeDirectives(ast.body);
  _strict = directives.some(isUseStrict);
  _guardedNames = new Set();
  _closureVarNames = null;
  _changing = new Set();
  _functionDepth = 0;
  _scope = null;
  _scopeCount = 0;
  _entryCount = 0;
  _frameNames = [];
  const reader = buildGlobalsReader(rootNames([], ast.body), undeclaredNames(ast));

  // Pass: inject instrumentation by transforming the body arrays
  instrumentBlock(ast.body, [], 'program');
  ast.body.unshift(reader);

  const body = generate(ast);
  const prologue = directives.map(d => d.expression.raw + ';\n').join('');
  return prologue + programFacts(body, originalFunctions) + body;
}

/** The directive prologue's statements ('use strict'), taken off the front of a body. */
function takeDirectives(body: AnyNode[]): AnyNode[] {
  let n = 0;
  while (n < body.length && typeof body[n].directive === 'string') n++;
  return body.splice(0, n);
}

function isUseStrict(directive: AnyNode): boolean {
  return directive.directive === 'use strict';
}

// ── What the program could see of its instrumentation (#47) ──

/** A function's text as Function.prototype.toString gives it, and what kind of function it is. */
interface FunctionText { kind: string; text: string; line: number }

/** Walk a tree in source order, with each node's parent; a visit returning false skips the node's children. */
function walkTree(node: AnyNode, visit: (n: AnyNode, parent: AnyNode | null) => boolean | void, parent: AnyNode | null = null): void {
  if (!node || typeof node.type !== 'string') return;
  if (visit(node, parent) === false) return;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key.startsWith('_')) continue;
    if (Array.isArray(value)) for (const v of value) walkTree(v, visit, node);
    else if (value && typeof (value as AnyNode).type === 'string') walkTree(value, visit, node);
  }
}

/**
 * Every function and class of a program, in source order, with the text
 * Function.prototype.toString returns for it: the node's own span; for a
 * method, from its key (its get, async or * included, static not).
 */
function functionTexts(ast: AnyNode, text: string): FunctionText[] {
  const out: FunctionText[] = [];
  walkTree(ast, (node, parent) => {
    // (The readers the instrumenter passes the runtime aren't the program's functions.)
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && READER_CALLS.has(node.callee.name)) return false;
    if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
      out.push({ kind: 'class', text: text.slice(node.start, node.end), line: node.loc?.start.line ?? 0 });
    } else if (FUNCTION_TYPES.has(node.type)) {
      const member = parent && parent.value === node && (parent.type === 'MethodDefinition' || (parent.type === 'Property' && (parent.method || parent.kind !== 'init'))) ? parent : null;
      let start = member ? member.start : node.start;
      if (member?.static) start += /^static\s*/.exec(text.slice(start))?.[0].length ?? 0;
      out.push({ kind: member ? 'method' : node.type, text: text.slice(start, node.end), line: node.loc?.start.line ?? 0 });
    }
  });
  return out;
}

/** The key the runtime finds a function's original text by: its instrumented text's length and hash. */
export function sourceKey(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return text.length + ':' + (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}

const STEP_CALLS = new Set(['__capture__', '__condition__', '__popFrame__', '__endScript__']);
/** The runtime calls whose arguments hold functions the instrumenter made: the readers of a frame's, a block's and the program's variables, and of a class's private fields. */
export const READER_CALLS = new Set(['__pushFrame__', '__reads__', '__scope__', '__enter__', '__setGlobals__', '__privateNames__']);

/**
 * Two lines that go before the instrumented program, telling the runtime
 * what the program must see instead of its instrumentation:
 *   __programLines__([...]): the program's line for each line of the
 *     instrumented code (the line of the step before it), so stack traces
 *     name the program's lines;
 *   __sourceTexts__({...}): each function's own text, by its instrumented
 *     text's key, for Function.prototype.toString.
 * If the instrumented program's functions don't line up with the
 * program's, the texts are left out rather than risk a wrong one.
 */
function programFacts(body: string, originals: FunctionText[]): string {
  const tree = acorn.parse(body, { ecmaVersion: 'latest', sourceType: 'script', locations: true }) as AnyNode;
  const instrumented = functionTexts(tree, body);
  const texts: Record<string, string> = {};
  const marks: [number, number][] = [];
  if (instrumented.length === originals.length && instrumented.every((f, i) => f.kind === originals[i].kind)) {
    instrumented.forEach((f, i) => {
      if (f.text !== originals[i].text) texts[sourceKey(f.text)] = originals[i].text;
      marks.push([f.line, originals[i].line]);
    });
  }
  walkTree(tree, node => {
    if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || !STEP_CALLS.has(node.callee.name)) return;
    const arg = node.arguments[node.callee.name === '__capture__' || node.callee.name === '__endScript__' ? 0 : 1];
    const line = arg?.type === 'Literal' ? arg.value : arg?.type === 'ArrayExpression' ? arg.elements[0]?.value : null;
    if (typeof line === 'number' && line > 0) marks.push([node.loc.start.line, line]);
  });
  // Line by line, the program's line of the nearest step at or before it (the two lines above come first).
  marks.sort((a, b) => a[0] - b[0]);
  const lineCount = body.split('\n').length;
  // (index 0 is unused; the two lines of facts map to no line)
  const lines: number[] = [0, 0, 0];
  let m = 0;
  let current = 0;
  for (let line = 1; line <= lineCount; line++) {
    while (m < marks.length && marks[m][0] <= line) current = marks[m++][1];
    lines.push(current);
  }
  return `__programLines__(${JSON.stringify(lines)});\n__sourceTexts__(${JSON.stringify(texts)});\n`;
}

/**
 * Collect hoisted declarations from a block (var + function declarations).
 * These are safe to reference from the very start of the scope. A var
 * declared in a nested block (a loop's body, an if's branch) belongs to the
 * function too, and in sloppy code so does a function declared in one
 * (Annex B), which is read with a guard (#93).
 */
function collectHoistedNames(body: AnyNode[]): string[] {
  const names: string[] = [];
  for (const stmt of body) {
    if (stmt.type === 'FunctionDeclaration' && stmt.id) {
      names.push(stmt.id.name);
    } else if (stmt.type === 'VariableDeclaration' && stmt.kind === 'var') {
      for (const decl of stmt.declarations) {
        extractPatternNames(decl.id, names);
      }
    } else {
      collectNestedVars(stmt, names);
    }
  }
  const lexical = new Set(collectLexicalNames(body));
  return names.filter(n => !lexical.has(n) || !_guardedNames.has(n));
}

/** The vars declared in a statement's nested blocks, and its block functions in sloppy code; not inside functions. */
function collectNestedVars(stmt: AnyNode, names: string[], nested = false): void {
  if (!stmt || typeof stmt.type !== 'string' || FUNCTION_TYPES.has(stmt.type) && stmt.type !== 'FunctionDeclaration') return;
  if (stmt.type === 'FunctionDeclaration') {
    // A block's function declaration is also the function's variable in sloppy code (Annex B).
    if (nested && !_strict && stmt.id && !names.includes(stmt.id.name)) {
      names.push(stmt.id.name);
      _guardedNames.add(stmt.id.name);
    }
    return;
  }
  if (stmt.type === 'VariableDeclaration') {
    if (stmt.kind === 'var') for (const decl of stmt.declarations) extractPatternNames(decl.id, names);
    return;
  }
  const children: AnyNode[] = [];
  switch (stmt.type) {
    case 'BlockStatement': case 'StaticBlock': children.push(...stmt.body); break;
    case 'IfStatement': children.push(stmt.consequent, stmt.alternate); break;
    case 'ForStatement': children.push(stmt.init, stmt.body); break;
    case 'ForInStatement': case 'ForOfStatement': children.push(stmt.left, stmt.body); break;
    case 'WhileStatement': case 'DoWhileStatement': case 'LabeledStatement': case 'WithStatement': children.push(stmt.body); break;
    case 'TryStatement': children.push(stmt.block, stmt.handler?.body, stmt.finalizer); break;
    case 'SwitchStatement': for (const c of stmt.cases) children.push(...c.consequent); break;
  }
  for (const child of children) if (child) collectNestedVars(child, names, true);
}

/**
 * Collect variable names declared by a single statement.
 */
function collectDeclaredNamesFromStmt(stmt: AnyNode): string[] {
  const names: string[] = [];
  if (stmt.type === 'VariableDeclaration') {
    for (const decl of stmt.declarations) {
      extractPatternNames(decl.id, names);
    }
  } else if (stmt.type === 'FunctionDeclaration' && stmt.id) {
    names.push(stmt.id.name);
  } else if (stmt.type === 'ClassDeclaration' && stmt.id) {
    names.push(stmt.id.name);
  }
  return names;
}

/**
 * Extract variable names from a destructuring pattern or identifier.
 */
function extractPatternNames(pattern: AnyNode, names: string[]): void {
  if (!pattern) return;
  if (pattern.type === 'Identifier') {
    names.push(pattern.name);
  } else if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties) {
      if (prop.type === 'RestElement') {
        extractPatternNames(prop.argument, names);
      } else {
        extractPatternNames(prop.value, names);
      }
    }
  } else if (pattern.type === 'ArrayPattern') {
    for (const elem of pattern.elements) {
      if (elem) extractPatternNames(elem, names);
    }
  } else if (pattern.type === 'RestElement') {
    extractPatternNames(pattern.argument, names);
  } else if (pattern.type === 'AssignmentPattern') {
    extractPatternNames(pattern.left, names);
  }
}

/** `__capture__(line, scope)`: the step before a statement. */
function buildCaptureExpression(line: number, columnRange?: { start: { column: number }; end: { column: number } }): AnyNode {
  return { type: 'ExpressionStatement', expression: runtimeCall('__capture__', [buildLineArg(line, columnRange), ...scopeArg()]) };
}

/** The innermost scope as a call's last argument, left out where it is the frame's own. */
function scopeArg(): AnyNode[] {
  return _scope ? [{ type: 'Identifier', name: _scope }] : [];
}

function scopeOrNull(): AnyNode {
  return scopeArg()[0] ?? nullLiteral();
}

function nullLiteral(): AnyNode {
  return { type: 'Literal', value: null, raw: 'null' };
}

/** `void 0`: undefined, whatever the program calls `undefined`. */
function voidZero(): AnyNode {
  return { type: 'UnaryExpression', operator: 'void', prefix: true, argument: { type: 'Literal', value: 0, raw: '0' } };
}

/**
 * A reader of variables, as the two arguments the runtime's calls take: their
 * names (`"a b"`) and `__v__ => { try { __v__[0] = a; } catch (__e__) {} … }`,
 * which puts their values into a list. It is made where those names are the
 * ones meant; one still in its temporal dead zone leaves its place as it is.
 * It runs for every frame that may have changed at each step, so it makes nothing.
 */
function buildReader(names: string[]): AnyNode[] {
  const list = { type: 'Identifier', name: '__v__' };
  const distinct = [...new Set(names)];
  const body = distinct.map((name, i) => ({
    type: 'TryStatement',
    block: { type: 'BlockStatement', body: [{
      type: 'ExpressionStatement',
      expression: {
        type: 'AssignmentExpression',
        operator: '=',
        left: { type: 'MemberExpression', object: list, property: { type: 'Literal', value: i }, computed: true, optional: false },
        right: { type: 'Identifier', name },
      },
    }] },
    handler: { type: 'CatchClause', param: { type: 'Identifier', name: '__e__' }, body: { type: 'BlockStatement', body: [] } },
    finalizer: null,
  }));
  return [
    { type: 'Literal', value: distinct.join(' ') },
    { type: 'ArrowFunctionExpression', id: null, params: [list], expression: false, generator: false, async: false, body: { type: 'BlockStatement', body } },
  ];
}

/**
 * `__pushFrame__(name, …closureReader, this, id)`, the trailing arguments it
 * doesn't need left out. The closure reader (#90) reads each variable the
 * function closes over: it is made inside the function, where those names are
 * the outer scope's (the function's own declarations of them are left out of
 * the list), each read in a try, as one can still be in its temporal dead
 * zone (a helper declared at the bottom called before a const above it is
 * set). `id`: a function whose frame may have been pushed for its parameters' defaults (#169).
 */
function buildPushFrame(name: string, closureVarNames: string[] | null, captureThis: boolean, id = 0): AnyNode {
  const closure = closureVarNames && closureVarNames.length > 0;
  const args: AnyNode[] = [{ type: 'Literal', value: name }];
  if (closure || captureThis || id) args.push(...(closure ? buildReader(closureVarNames) : [nullLiteral(), nullLiteral()]));
  if (captureThis || id) args.push(captureThis ? { type: 'ThisExpression' } : voidZero());
  if (id) args.push({ type: 'Literal', value: id });
  return runtimeCall('__pushFrame__', args);
}

/**
 * `__reads__(__fr__, …reader)`, first in a function's body: how the runtime
 * reads its parameters and the variables of its body. `changes`: a function
 * inside it, or beside it, assigns one its frame shows, so it is read while
 * it waits on a call as well (#146). Nothing for a function without either.
 */
function buildReads(names: string[], changes: boolean): AnyNode[] {
  if (names.length === 0 && !changes) return [];
  const args = [{ type: 'Identifier', name: '__fr__' }, ...buildReader(names)];
  if (changes) args.push({ type: 'Literal', value: true });
  return [{ type: 'ExpressionStatement', expression: runtimeCall('__reads__', args) }];
}

/** `var __fr__ = __pushFrame__(…)`: the frame, kept to leave it later (__leave__). */
function declareFrame(push: AnyNode): AnyNode {
  return declareVariable('var', '__fr__', push);
}

function declareVariable(kind: 'var' | 'let' | 'const', name: string, init: AnyNode): AnyNode {
  return { type: 'VariableDeclaration', kind, declarations: [{ type: 'VariableDeclarator', id: { type: 'Identifier', name }, init }] };
}

/** `__name__(args…)` */
function runtimeCall(name: string, args: AnyNode[]): AnyNode {
  return { type: 'CallExpression', callee: { type: 'Identifier', name }, arguments: args, optional: false };
}

/** `try { body } finally { call; }`: a function's frame comes off the stack, and a loop's variables off its frame, however the code is left (#44). */
function tryFinally(body: AnyNode[], call: AnyNode): AnyNode {
  return {
    type: 'TryStatement',
    block: { type: 'BlockStatement', body },
    handler: null,
    finalizer: { type: 'BlockStatement', body: [{ type: 'ExpressionStatement', expression: call }] },
  };
}

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ClassDeclaration', 'ClassExpression']);

/**
 * A generator's or async function's frame leaves the stack at each `yield`
 * and `await`, and comes back when the function resumes (#44), as a
 * debugger's call stack shows it: `await x` becomes
 * `__resume__(__fr__, await __suspend__(__fr__, x))`. A rejected `await`,
 * `gen.throw()` and `gen.return()` resume the function in a catch or finally
 * block instead, so each of those starts with `__resume__(__fr__)`. Nested
 * functions and classes have frames of their own and are left alone.
 */
function suspendAtYieldAndAwait(node: AnyNode, isAsync: boolean): void {
  if (node.type === 'LabeledStatement') node.body._labeled = true;
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key.startsWith('_')) continue;
    const child = node[key];
    if (Array.isArray(child)) {
      for (let i = 0; i < child.length; i++) if (child[i] && typeof child[i].type === 'string') child[i] = suspended(child[i], isAsync);
    } else if (child && typeof child.type === 'string') {
      node[key] = suspended(child, isAsync);
    }
  }
}

function suspended(n: AnyNode, isAsync: boolean): AnyNode {
  if (FUNCTION_TYPES.has(n.type)) return n;
  suspendAtYieldAndAwait(n, isAsync);
  const frame = { type: 'Identifier', name: '__fr__' };
  if (n.type === 'AwaitExpression' || n.type === 'YieldExpression') {
    // yield* passes through the function for each value (#169).
    const operand = n.delegate
      ? runtimeCall('__delegate__', [frame, n.argument, ...(isAsync ? [{ type: 'Literal', value: true }] : [])])
      : runtimeCall('__suspend__', [frame, n.argument ?? voidZero()]);
    return runtimeCall('__resume__', [frame, { ...n, argument: operand }]);
  }
  const resume = () => ({ type: 'ExpressionStatement', expression: runtimeCall('__resume__', [frame]) });
  if (n.type === 'CatchClause') n.body.body.unshift(resume());
  if (n.type === 'TryStatement' && n.finalizer) n.finalizer.body.unshift(resume());
  // for await (x of xs) awaits each value itself (#172): __awaiting__ suspends the frame at each, and it is back in
  // the body and after the loop.
  if (n.type === 'ForOfStatement' && n.await) {
    n.right = runtimeCall('__awaiting__', [frame, n.right, { type: 'Literal', value: calledIn(n.right) }]);
    n.body.body.unshift(resume());
  }
  // (Outside its labels: `continue label` needs the label on the loop.)
  if (n.type === 'ForOfStatement' && n.await && !n._labeled || n.type === 'LabeledStatement' && isForAwait(unlabeled(n)) && !n._labeled) {
    return { type: 'BlockStatement', body: [n, resume()] };
  }
  return n;
}

function isForAwait(n: AnyNode): boolean {
  return n.type === 'ForOfStatement' && !!n.await;
}

/** An expression as the browser names it in `… is not async iterable`. */
function calledIn(n: AnyNode): string {
  return n.type === 'CallExpression' ? `${generate(n.callee)}(...) is not a function or its return value` : generate(n);
}

/** `__popFrame__(void 0, line, true)`: the return step at a function's closing brace, outside every block of it. */
function buildPopFrame(endLine: number): AnyNode {
  return { type: 'ExpressionStatement', expression: runtimeCall('__popFrame__', [voidZero(), { type: 'Literal', value: endLine }, { type: 'Literal', value: true }]) };
}

function buildLineArg(line: number, loc?: { start: { column: number }; end: { column: number } }): AnyNode {
  if (loc) {
    return {
      type: 'ArrayExpression',
      elements: [
        { type: 'Literal', value: line },
        { type: 'Literal', value: loc.start.column },
        { type: 'Literal', value: loc.end.column },
      ],
    };
  }
  return { type: 'Literal', value: line };
}

/**
 * `__condition__(test, line, text, scope, name, "i j", [i, j])`: a step at the
 * test with its result. `blockFrame` shows a loop's own variables in a frame of
 * their own: a for loop's let and const, whose scope is the body's, made anew
 * at each iteration. A test with a call says where it is before it runs: the
 * code before it may have ended in a block of its own.
 */
function buildConditionWrapper(
  testExpr: AnyNode,
  columnRange: { start: { column: number }; end: { column: number } } | undefined,
  blockFrame?: { name: string; vars: string[] },
): AnyNode {
  const line = testExpr.loc?.start?.line ?? 0;
  const args: AnyNode[] = [
    containsCall(testExpr) ? { type: 'SequenceExpression', expressions: [runtimeCall('__at__', scopeArg()), testExpr] } : testExpr,
    buildLineArg(line, columnRange),
    { type: 'Literal', value: generate(testExpr) },
  ];
  if (_scope || blockFrame) args.push(scopeOrNull());
  if (blockFrame) {
    args.push({ type: 'Literal', value: blockFrame.name });
    if (blockFrame.vars.length) args.push({ type: 'Literal', value: blockFrame.vars.join(' ') }, { type: 'ArrayExpression', elements: blockFrame.vars.map(name => ({ type: 'Identifier', name })) });
  }
  return runtimeCall('__condition__', args);
}

/** Whether evaluating an expression runs a call of the program's, outside the functions in it. */
function containsCall(node: AnyNode): boolean {
  let found = false;
  walkTree(node, n => {
    if (FUNCTION_TYPES.has(n.type)) return false;
    if (n.type === 'CallExpression' || n.type === 'NewExpression' || n.type === 'TaggedTemplateExpression') found = true;
    return !found;
  });
  return found;
}

/** `__loop__();`: the loop guard, at the top of each iteration (#91): it counts iterations and checks the time budget. */
function buildLoopGuard(): AnyNode {
  return { type: 'ExpressionStatement', _isLoopGuard: true, expression: runtimeCall('__loop__', []) };
}

/** Where a block is: the variables it has besides its own declarations, and how a frame of its own would be named. */
interface BlockPlace {
  /** What the block is part of: `if`, `for`, `catch`, … */
  name: string;
  /** Its variables are shown in a frame of their own, named so: a loop's (#44). Otherwise only where one hides another (#171). */
  ownFrame?: boolean;
  /** Variables declared in its head: a for loop's, a catch's. */
  head?: string[];
}

/** Every variable of a function's or the program's own scope: its parameters, what is hoisted to it, and its body's let, const and class declarations. */
function rootNames(params: string[], body: AnyNode[]): string[] {
  return [...new Set([...params, ...collectHoistedNames(body), ...collectLexicalNames(body)])];
}

/** The variables a block declares for itself: let, const and class, and its functions. */
function blockNames(body: AnyNode[]): string[] {
  return [...collectLexicalNames(body), ...body.filter(s => s.type === 'FunctionDeclaration' && s.id).map(s => s.id.name as string)];
}

/**
 * Enter a block's scope, if it declares any variable: from here on, _scope
 * names it. Returns what makes it at run time, `__scope__(parent, label,
 * reader)`, or null for a block without variables of its own, and restores
 * where the code was when `leave` is called.
 */
function enterScope(names: string[], place: BlockPlace): { made: AnyNode | null; name: string; leave: () => void } {
  const [scope, frameNames] = [_scope, _frameNames];
  const leave = () => { [_scope, _frameNames] = [scope, frameNames]; };
  if (names.length === 0) return { made: null, name: '', leave };
  // (A block's function is a variable of its function too, #93: the same one to a student.)
  const hides = !place.ownFrame && names.some(n => frameNames.includes(n) && !_guardedNames.has(n));
  const label = place.ownFrame || hides ? place.name : null;
  const args = [scopeOrNull(), label === null ? nullLiteral() : { type: 'Literal', value: label }, ...buildReader(names)];
  // Such a frame isn't one the steps go by: a statement on its test's line still belongs to the test's step.
  if (hides) args.push({ type: 'Literal', value: true });
  _scope = `__s${++_scopeCount}__`;
  _frameNames = label === null ? [...frameNames, ...names] : names;
  return { made: runtimeCall('__scope__', args), name: _scope, leave };
}

/**
 * Recursively instrument a block (array of statements).
 * `scopeVars` is the accumulated list of variable names visible in this scope,
 * for the functions in it to close over.
 * `place`: the program's body, a function's (whose own scope is made
 * already), or a block's.
 *
 * Steps follow pythontutor.com (#24): a capture comes before each statement,
 * showing the state before it runs (a condition's step comes from
 * __condition__, a return's value from __popFrame__), and the program body
 * ends with one more capture, its final state.
 */
function instrumentBlock(
  body: AnyNode[],
  scopeVars: string[],
  place: 'program' | 'function' | 'made' | BlockPlace,
): void {
  const scope = typeof place === 'string' ? null : enterScope([...(place.head ?? []), ...blockNames(body)], place);
  if (place === 'program') _frameNames = rootNames([], body);

  // Track which variables have been declared so far in this block.
  // We must NOT try to read `let`/`const` variables before their declaration
  // (temporal dead zone), so we only capture variables that have been seen.
  // However, `var` and `function` declarations are hoisted and safe to read
  // from the start of the scope.
  const hoisted = collectHoistedNames(body);
  const declaredSoFar = [...scopeVars];
  for (const name of hoisted) {
    if (!declaredSoFar.includes(name)) {
      declaredSoFar.push(name);
    }
  }
  // The let/const/class names this block declares are in their temporal dead
  // zone until their declaration runs, and so is an outer variable they
  // shadow: a function made before then doesn't close over them.
  const pending = new Set(collectLexicalNames(body));
  const visible = () => declaredSoFar.filter(name => !pending.has(name));

  // The program's final step is at its last statement that runs (not a function declared after the code).
  const lastExec = [...body].reverse().find(s => s.type !== 'FunctionDeclaration') ?? body[body.length - 1];
  const finalLine = lastExec?.loc?.start?.line ?? 0;

  // We iterate and insert new statements. Use index tracking.
  let i = 0;
  while (i < body.length) {
    const stmt = body[i];
    const line = stmt.loc?.start?.line ?? 0;

    // Extract for-loop init so it gets its own capture step.
    // var and expression inits are hoisted/function-scoped, so extracting
    // them before the for statement (and its labels) is safe.
    const loop = unlabeled(stmt);
    if (loop.type === 'ForStatement' && loop.init) {
      // Stash the test's column range on the for-statement for instrumentLoop
      if (loop.test?.loc) loop._testColRange = loop.test.loc;

      if (loop.init.type === 'VariableDeclaration' && loop.init.kind === 'var') {
        const initDecl = loop.init;
        initDecl._forColumnRange = initDecl.loc;
        loop.init = null;
        body.splice(i, 0, initDecl);
        continue; // re-process at index i, which now points to initDecl
      } else if (loop.init.type !== 'VariableDeclaration') {
        // NOTE: `let`/`const` for-inits are intentionally NOT extracted out of
        // the for-statement. `for (let i = 0; ...; ...) { ... }` creates a
        // fresh per-iteration binding for `i` — closures inside the body
        // capture each iteration's distinct `i`. Hoisting the declaration
        // into the parent block collapses those bindings into one shared
        // variable, breaking the classic
        //   `for (let i...) funcs.push(() => i)`
        // pattern (all closures would see the final `i`). instrumentLoop
        // pushes the block-scope frame inside the loop body instead.
        // Expression init (e.g. i = 0)
        const exprStmt: AnyNode = {
          type: 'ExpressionStatement',
          expression: loop.init,
          loc: loop.init.loc,
          _forColumnRange: loop.init.loc,
        };
        loop.init = null;
        body.splice(i, 0, exprStmt);
        continue; // re-process at index i, which now points to exprStmt
      }
    }

    // The step before the statement runs. Synthetic statements (loop guards,
    // frame pushes and pops) have no line and take no step.
    if (line > 0 && takesStepBefore(stepsLikeItsStatement(stmt))) {
      body.splice(i, 0, buildCaptureExpression(line, stmt._forColumnRange ?? undefined));
      i += 1;
    }

    // Recurse into nested structures first
    // Pass the full set of vars visible at this point.
    // Note: names declared by THIS statement are intentionally NOT yet in
    // declaredSoFar — a `let x = expr` whose RHS contains a nested function
    // must not capture `x` as a closure variable, because the runtime would
    // try to read `x` (still in TDZ) when the function executes during RHS
    // evaluation. var/function names are already in declaredSoFar via the
    // hoisted pass at the top of instrumentBlock.
    instrumentStatement(stmt, visible());

    // After instrumenting, register this statement's declared names so that
    // subsequent statements see them.
    for (const name of collectDeclaredNamesFromStmt(stmt)) {
      pending.delete(name);
      if (!declaredSoFar.includes(name)) declaredSoFar.push(name);
    }

    // What a statement needs around it (a switch's scope), outside its labels.
    if (loop._around) {
      const { before, after } = loop._around as { before: AnyNode[]; after: AnyNode[] };
      delete loop._around;
      body[i] = { type: 'BlockStatement', body: [...before, stmt, ...after] };
    }

    i += 1;
  }

  // The script's last step: the state after its last statement ran
  // (__endScript__, a step even on the line it last stepped at). The program's
  // timers and promise callbacks run after it (#45).
  if (place === 'program') {
    body.push({ type: 'ExpressionStatement', expression: runtimeCall('__endScript__', [{ type: 'Literal', value: finalLine }]) });
  }

  if (scope) {
    if (scope.made) body.unshift(declareVariable('const', scope.name, scope.made));
    scope.leave();
  }
}

/**
 * `__setGlobals__(reader, undeclared)`, the program's first statement: how
 * the runtime reads the top-level names, leaving out those still in their
 * temporal dead zone, and the names the program assigns without declaring
 * them, which JavaScript makes global (#147).
 */
function buildGlobalsReader(names: string[], undeclared: string[]): AnyNode {
  const args = buildReader(names);
  if (undeclared.length) args.push({ type: 'ArrayExpression', elements: undeclared.map(n => ({ type: 'Literal', value: n })) });
  return { type: 'ExpressionStatement', expression: runtimeCall('__setGlobals__', args) };
}

/** The names a piece of the program assigns: `x = 1`, `x++`, `[x] = …`, `for (x of …)`. */
function assignedNames(node: AnyNode, names: string[] = []): string[] {
  walkTree(node, n => {
    if (n.type === 'AssignmentExpression') extractPatternNames(n.left, names);
    else if (n.type === 'UpdateExpression') extractPatternNames(n.argument, names);
    else if ((n.type === 'ForInStatement' || n.type === 'ForOfStatement') && n.left.type !== 'VariableDeclaration') extractPatternNames(n.left, names);
  });
  return names;
}

/** The names the program assigns and declares nowhere. */
function undeclaredNames(ast: AnyNode): string[] {
  const declared = new Set<string>();
  walkTree(ast, n => {
    if (n.type === 'Program') for (const name of ownBindings([], n, null)) declared.add(name);
    else if (FUNCTION_TYPES.has(n.type)) for (const name of ownBindings(n.params ?? [], n.body, n.id)) declared.add(name);
  });
  return [...new Set(assignedNames(ast))].filter(n => !declared.has(n));
}

/** What the functions made inside this one assign: `items.forEach(x => { total += x; })` (#146). */
function assignedInside(params: AnyNode[], body: AnyNode): string[] {
  const names: string[] = [];
  const visit = (n: AnyNode) => {
    if (n.type === 'ClassDeclaration' || n.type === 'ClassExpression' || !FUNCTION_TYPES.has(n.type)) return;
    assignedNames(n, names);
    return false;
  };
  for (const p of params) walkTree(p, visit);
  walkTree(body, visit);
  return names;
}

/** Whether a variable the function's frame shows, its own or a closure's, can change while it waits on a call. */
function canChange(own: Set<string>, inside: string[], enclosing: Set<string>): boolean {
  return inside.some(name => own.has(name)) || !!_closureVarNames?.some(name => enclosing.has(name));
}

/**
 * Does a step come before this statement? pythontutor.com takes one before
 * each line that runs. A function declaration doesn't run, a block, `try` or
 * label only leads to the statements inside it, and the step of an `if` or a
 * loop with a test is its condition's (__condition__); a do-while's is at its
 * `while`.
 */
function takesStepBefore(stmt: AnyNode): boolean {
  switch (stmt.type) {
    case 'FunctionDeclaration':
    case 'EmptyStatement':
    case 'BlockStatement':
    case 'TryStatement':
    case 'IfStatement':
    case 'WhileStatement':
    case 'DoWhileStatement':
      return false;
    case 'ForStatement':
      return !stmt.test;
    default:
      return true;
  }
}

/** A labeled statement takes the step its statement takes (#46). */
function stepsLikeItsStatement(stmt: AnyNode): AnyNode {
  return unlabeled(stmt);
}

/** The names a block's own let, const and class declarations introduce. */
function collectLexicalNames(body: AnyNode[]): string[] {
  const names: string[] = [];
  for (const stmt of body) {
    if (stmt.type === 'VariableDeclaration' && stmt.kind !== 'var') {
      for (const decl of stmt.declarations) extractPatternNames(decl.id, names);
    } else if (stmt.type === 'ClassDeclaration' && stmt.id) {
      names.push(stmt.id.name);
    }
  }
  return names;
}

/** The syntax JSTutor can't show yet: an error before the program runs, never code run unseen (#46). */
export class UnsupportedSyntaxError extends Error {
  line?: number;
  constructor(node: AnyNode) {
    super(`${describeNode(node)} isn't supported in JSTutor yet`);
    this.name = 'UnsupportedSyntaxError';
    this.line = node.loc?.start?.line;
  }
}

function describeNode(node: AnyNode): string {
  return node.type.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
}

/** A labeled statement's statement, through any number of labels. */
function unlabeled(stmt: AnyNode): AnyNode {
  while (stmt.type === 'LabeledStatement') stmt = stmt.body;
  return stmt;
}

/** A property or class member's name, as JavaScript names a function defined there. */
function keyName(key: AnyNode): string | undefined {
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'PrivateIdentifier') return '#' + key.name;
  if (key.type === 'Literal') return String(key.value);
  return undefined;
}

/**
 * A computed key's name, where it can be known before the program runs (#93):
 * `[Symbol.iterator]` for a well-known symbol, a literal's or a constant
 * concatenation's text (`['computed' + 'Name']`).
 */
function computedKeyName(key: AnyNode): string | undefined {
  if (key.type === 'MemberExpression' && !key.computed && key.object.type === 'Identifier' && key.object.name === 'Symbol' && key.property.type === 'Identifier') {
    return `[Symbol.${key.property.name}]`;
  }
  const text = constantText(key);
  return text === undefined ? undefined : text;
}

function constantText(node: AnyNode): string | undefined {
  if (node.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'number')) return String(node.value);
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked ?? undefined;
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = constantText(node.left);
    const right = constantText(node.right);
    // (Number + number adds; only a concatenation with a string is text.)
    if (left !== undefined && right !== undefined && (typeof node.left.value !== 'number' || typeof node.right.value !== 'number')) return left + right;
  }
  return undefined;
}

/** A member's name: its key's, or a computed key's when it can be known. */
function memberName(member: AnyNode): string | undefined {
  return member.computed ? computedKeyName(member.key) : keyName(member.key);
}

/** An anonymous function or class gets the name of what it is assigned to, as in JavaScript. */
function inferName(node: AnyNode, name: string | undefined): void {
  if (!node || !name) return;
  const anonymous = (node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression' || node.type === 'ClassExpression') && !node.id;
  if (anonymous && !node._inferredName) node._inferredName = name;
}

/**
 * Instrument a single statement and its children. Every statement type is
 * handled; one the instrumenter doesn't know is an UnsupportedSyntaxError,
 * never a statement left to run unseen (#46).
 */
function instrumentStatement(stmt: AnyNode, scopeVars: string[]): void {
  switch (stmt.type) {
    case 'FunctionDeclaration':
      instrumentFunction(stmt, scopeVars);
      break;

    case 'IfStatement':
      // Functions in the test first, then the test is wrapped with __condition__
      // to track the decision (not the synthetic loop guard's).
      instrumentExpression(stmt.test, scopeVars);
      if (!stmt._isLoopGuard) {
        stmt.test = buildConditionWrapper(stmt.test, undefined);
      }
      // Wrap bare (non-block) branches so captures and popFrames work inside them
      if (stmt.consequent.type !== 'BlockStatement') {
        stmt.consequent = { type: 'BlockStatement', body: [stmt.consequent] };
      }
      instrumentBlock(stmt.consequent.body, scopeVars, { name: 'if' });
      if (stmt.alternate) {
        if (stmt.alternate.type === 'IfStatement') {
          instrumentStatement(stmt.alternate, scopeVars);
        } else {
          if (stmt.alternate.type !== 'BlockStatement') {
            stmt.alternate = { type: 'BlockStatement', body: [stmt.alternate] };
          }
          instrumentBlock(stmt.alternate.body, scopeVars, { name: 'else' });
        }
      }
      break;

    case 'ForStatement':
    case 'ForInStatement':
    case 'ForOfStatement':
    case 'WhileStatement':
    case 'DoWhileStatement':
      instrumentLoop(stmt, scopeVars);
      break;

    case 'LabeledStatement':
      // A labeled loop is a loop, a labeled block a block (#46).
      instrumentStatement(stmt.body, scopeVars);
      break;

    case 'SwitchStatement': {
      instrumentExpression(stmt.discriminant, scopeVars);
      // A let, const or class in any case is the whole switch block's: an outer
      // variable of the same name isn't visible in any case (#90).
      const switchLexical = new Set(stmt.cases.flatMap((c: AnyNode) => collectLexicalNames(c.consequent)));
      const caseVars = scopeVars.filter(n => !switchLexical.has(n));
      for (const c of stmt.cases) if (c.test) instrumentExpression(c.test, caseVars);
      // One scope for them all, made in whichever case the switch goes to:
      // { let __s__; switch (x) { case 1: __s__ = __scope__(…); … } }
      const scope = enterScope([...new Set<string>(stmt.cases.flatMap((c: AnyNode) => blockNames(c.consequent)))], { name: 'switch' });
      for (const c of stmt.cases) {
        if (c.consequent.length === 0) continue;
        instrumentBlock(c.consequent, caseVars, 'made');
        if (scope.made) c.consequent.unshift({ type: 'ExpressionStatement', expression: { type: 'AssignmentExpression', operator: '=', left: { type: 'Identifier', name: scope.name }, right: structuredClone(scope.made) } });
      }
      scope.leave();
      if (scope.made) stmt._around = { before: [{ type: 'VariableDeclaration', kind: 'let', declarations: [{ type: 'VariableDeclarator', id: { type: 'Identifier', name: scope.name }, init: null }] }], after: [] };
      break;
    }

    case 'TryStatement':
      if (stmt.block) {
        instrumentBlock(stmt.block.body, scopeVars, { name: 'try' });
      }
      if (stmt.handler && stmt.handler.body) {
        const head: string[] = [];
        if (stmt.handler.param) {
          instrumentExpression(stmt.handler.param, scopeVars);
          extractPatternNames(stmt.handler.param, head);
        }
        instrumentBlock(stmt.handler.body.body, [...scopeVars, ...head], { name: 'catch', head });
      }
      if (stmt.finalizer) {
        instrumentBlock(stmt.finalizer.body, scopeVars, { name: 'finally' });
      }
      break;

    case 'BlockStatement':
      instrumentBlock(stmt.body, scopeVars, { name: 'inner' });
      break;

    case 'VariableDeclaration':
      for (const decl of stmt.declarations) {
        instrumentExpression(decl.id, scopeVars);
        if (decl.init) {
          if (decl.id.type === 'Identifier') inferName(decl.init, decl.id.name);
          instrumentExpression(decl.init, scopeVars);
        }
      }
      break;

    case 'ExpressionStatement':
      instrumentExpression(stmt.expression, scopeVars);
      break;

    case 'ReturnStatement':
    case 'ThrowStatement':
      if (stmt.argument) {
        instrumentExpression(stmt.argument, scopeVars);
      }
      break;

    case 'ClassDeclaration':
      instrumentClass(stmt, scopeVars);
      break;

    case 'WithStatement':
      instrumentExpression(stmt.object, scopeVars);
      if (stmt.body.type !== 'BlockStatement') stmt.body = { type: 'BlockStatement', body: [stmt.body] };
      instrumentBlock(stmt.body.body, scopeVars, { name: 'with' });
      break;

    case 'EmptyStatement':
    case 'BreakStatement':
    case 'ContinueStatement':
    case 'DebuggerStatement':
      break;

    default:
      throw new UnsupportedSyntaxError(stmt);
  }
}

/**
 * The parts of each expression (and destructuring pattern) that can hold
 * code: instrumentExpression walks them to reach every function, wherever it
 * is (an argument of new, a call in a member chain, after ! or await,
 * a default value). A type missing here is an UnsupportedSyntaxError (#46).
 */
const EXPRESSION_CHILDREN: Record<string, readonly string[]> = {
  Identifier: [], Literal: [], ThisExpression: [], Super: [], MetaProperty: [], PrivateIdentifier: [], TemplateElement: [],
  ArrayExpression: ['elements'], ObjectExpression: ['properties'], Property: ['key', 'value'], SpreadElement: ['argument'],
  UnaryExpression: ['argument'], UpdateExpression: ['argument'], AwaitExpression: ['argument'], YieldExpression: ['argument'],
  BinaryExpression: ['left', 'right'], LogicalExpression: ['left', 'right'], AssignmentExpression: ['left', 'right'],
  ConditionalExpression: ['test', 'consequent', 'alternate'],
  CallExpression: ['callee', 'arguments'], NewExpression: ['callee', 'arguments'],
  MemberExpression: ['object', 'property'], ChainExpression: ['expression'], SequenceExpression: ['expressions'],
  TemplateLiteral: ['expressions'], TaggedTemplateExpression: ['tag', 'quasi'], ParenthesizedExpression: ['expression'],
  ImportExpression: ['source', 'options'],
  ObjectPattern: ['properties'], ArrayPattern: ['elements'], AssignmentPattern: ['left', 'right'], RestElement: ['argument'],
};

/**
 * Walk an expression (or pattern) to instrument every function and class in
 * it, naming anonymous ones as JavaScript does.
 */
function instrumentExpression(expr: AnyNode, scopeVars: string[]): void {
  if (!expr) return;

  switch (expr.type) {
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
      instrumentFunction(expr, scopeVars);
      return;
    case 'ClassExpression':
      instrumentClass(expr, scopeVars);
      return;
  }

  const children = EXPRESSION_CHILDREN[expr.type];
  if (!children) throw new UnsupportedSyntaxError(expr);
  if (expr.type === 'Property') inferName(expr.value, memberName(expr));
  if ((expr.type === 'AssignmentExpression' || expr.type === 'AssignmentPattern') && expr.left.type === 'Identifier') {
    inferName(expr.right, expr.left.name);
  }
  for (const key of children) {
    const child = expr[key];
    if (Array.isArray(child)) {
      for (const c of child) if (c) instrumentExpression(c, scopeVars);
    } else if (child) {
      instrumentExpression(child, scopeVars);
    }
  }
}

/**
 * Instrument a function declaration/expression/arrow.
 */
function instrumentFunction(fn: AnyNode, _parentVars: string[]): void {
  // A function has a scope of its own.
  const savedScope = _scope;
  const savedFrameNames = _frameNames;
  _scope = null;

  // A function body's directives stay first (#89), and a 'use strict' makes it strict.
  const directives = fn.body.type === 'BlockStatement' ? takeDirectives(fn.body.body) : [];
  const savedStrict = _strict;
  if (directives.some(isUseStrict)) _strict = true;

  // Save and update closure tracking state
  const savedClosureVarNames = _closureVarNames;
  const savedFunctionDepth = _functionDepth;
  _functionDepth++;

  // If inside another function, the outer scope vars are closure variables
  // (#90): those visible where it is defined and the enclosing function's own
  // closure variables, but not the names it declares itself, which are its own
  // variables wherever they are read in it.
  const own = ownBindings(fn.params, fn.body, fn.type === 'FunctionExpression' ? fn.id : null);
  _closureVarNames = _functionDepth > 1 ? closureNames(_parentVars, savedClosureVarNames, own) : null;
  const savedChanging = _changing;
  const inside = assignedInside(fn.params, fn.body);
  const changes = canChange(own, inside, savedChanging);
  _changing = new Set([...savedChanging, ...inside]);

  // A function is named as JavaScript names it: its own name, else the variable or class member it is defined as.
  const name = fn.id?.name || fn._inferredName || '<anonymous>';
  const paramNames: string[] = [];
  for (const param of fn.params) {
    extractPatternNames(param, paramNames);
  }

  // Get the function body
  const fnEndLine: number | undefined = fn.body.type === 'BlockStatement' ? fn.body.loc?.end?.line : undefined;
  let body: AnyNode[];
  if (fn.body.type === 'BlockStatement') {
    body = fn.body.body;
  } else {
    // Arrow function with expression body: convert to block with return
    const returnStmt = {
      type: 'ReturnStatement',
      argument: fn.body,
      loc: fn.body.loc,
    };
    fn.body = {
      type: 'BlockStatement',
      body: [returnStmt],
    };
    body = fn.body.body;
  }

  // Scope: params are available immediately; local declarations will be
  // discovered incrementally by instrumentBlock to avoid TDZ errors.
  const fnScopeVars = [...paramNames];
  const names = rootNames(paramNames, body);
  _frameNames = names;
  // Functions in the parameters' default values (#46).
  for (const param of fn.params) instrumentExpression(param, fnScopeVars);
  // Arrow functions don't have their own `this`, so only capture it for regular functions.
  // Derived class constructors must not read `this` before super() returns.
  const captureThis = fn.type !== 'ArrowFunctionExpression' && !fn._skipThisCapture;
  // A default value that calls a function: the frame is there while it runs (#169).
  const entersEarly = enterAtDefaults(fn.params, name, paramNames, captureThis);

  // Instrument body statements. The capture before the first one is the
  // step entering the function, with its parameters bound (its frame is
  // pushed before it).
  instrumentBlock(body, fnScopeVars, 'function');

  // A derived class's constructor shows its this once super() returns (#93).
  if (fn._skipThisCapture) markThisAfterSuper(body);

  // A return's step comes after its value is evaluated. Do this before the
  // body is wrapped in try/finally below.
  wrapReturnsWithPopFrame(body);

  // A generator's or async function's frame leaves the stack at each yield
  // and await, and comes back when it resumes (#44).
  if (fn.async || fn.generator) suspendAtYieldAndAwait({ type: 'BlockStatement', body }, !!fn.async);

  // Wrap the body in `try { ... } finally { __leave__(__fr__); }`: the frame
  // leaves the stack when the function's code has really ended, however it
  // does (a return, once the finally blocks around it have run, #168; a
  // throw; a generator's return()).
  // Its variables' reader is made inside the try, where the body's let and
  // const are visible; reaching the closing brace is a return step there (an
  // arrow function's expression body returns before it).
  const userBody = [...buildReads(names, changes), ...body.splice(0, body.length), ...(fnEndLine ? [buildPopFrame(fnEndLine)] : [])];
  body.push(
    declareFrame(buildPushFrame(name, _closureVarNames, captureThis, entersEarly)),
    tryFinally(userBody, runtimeCall('__leave__', [{ type: 'Identifier', name: '__fr__' }])),
  );
  body.unshift(...directives);

  // Restore saved state
  _functionDepth = savedFunctionDepth;
  _closureVarNames = savedClosureVarNames;
  _changing = savedChanging;
  _scope = savedScope;
  _frameNames = savedFrameNames;
  _strict = savedStrict;
}

let _entryCount = 0;

/**
 * `(a, b = next())` → `(a, b = (__enter__("f", 3, reader, this), __entered__(next())))`:
 * a parameter's default value belongs to the function, so its frame is
 * pushed before a call in one, with the parameters bound so far (#169).
 * Returns the number the body finds that frame by, or 0.
 */
function enterAtDefaults(params: AnyNode[], name: string, paramNames: string[], captureThis: boolean): number {
  const defaults: AnyNode[] = [];
  for (const param of params) {
    walkTree(param, n => {
      if (FUNCTION_TYPES.has(n.type)) return false;
      if (n.type !== 'AssignmentPattern' || !containsCall(n.right)) return;
      defaults.push(n);
      return false;
    });
  }
  if (defaults.length === 0) return 0;
  const id = ++_entryCount;
  for (const d of defaults) {
    const args = [{ type: 'Literal', value: name }, { type: 'Literal', value: id }, ...buildReader(paramNames), ...(captureThis ? [{ type: 'ThisExpression' }] : [])];
    d.right = { type: 'SequenceExpression', expressions: [runtimeCall('__enter__', args), runtimeCall('__entered__', [d.right])] };
  }
  return id;
}

/** Names that can't be read as a variable everywhere (a generator's yield, strict mode's reserved words, a function's own arguments): never closure variables. */
const NEVER_CLOSURE = new Set(['yield', 'await', 'let', 'static', 'implements', 'interface', 'package', 'private', 'protected', 'public', 'arguments']);

/** A nested function's closure variables (#90): the outer names it doesn't declare itself. */
function closureNames(parentVars: string[], inherited: string[] | null, own: Set<string>): string[] {
  const names: string[] = [];
  for (const name of [...parentVars, ...(inherited ?? [])]) {
    if (!own.has(name) && !NEVER_CLOSURE.has(name) && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Every name a function declares itself, at any depth of its body but not in
 * its nested functions: its parameters, its own name (a function
 * expression's), its var, let, const, class and function declarations and
 * its catch parameters (#90).
 */
function ownBindings(params: AnyNode[], body: AnyNode, ownName: AnyNode | null): Set<string> {
  const names: string[] = [];
  for (const p of params) extractPatternNames(p, names);
  if (ownName) names.push(ownName.name);
  const visit = (node: AnyNode): void => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'VariableDeclaration') for (const d of node.declarations) extractPatternNames(d.id, names);
    if (node.type === 'CatchClause' && node.param) extractPatternNames(node.param, names);
    if ((node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') && node.id) names.push(node.id.name);
    if (FUNCTION_TYPES.has(node.type)) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key.startsWith('_')) continue;
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof (value as AnyNode).type === 'string') visit(value);
    }
  };
  visit(body);
  return new Set(names);
}

/** `super(…)` → `__thisReady__(__fr__, super(…))`: the frame has its this once the call returns (#93); not in nested functions. */
function markThisAfterSuper(node: AnyNode): void {
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key.startsWith('_')) continue;
    const child = node[key];
    const fix = (c: AnyNode): AnyNode => {
      if (!c || typeof c.type !== 'string' || FUNCTION_TYPES.has(c.type)) return c;
      markThisAfterSuper(c);
      return c.type === 'CallExpression' && c.callee.type === 'Super' ? runtimeCall('__thisReady__', [{ type: 'Identifier', name: '__fr__' }, c]) : c;
    };
    if (Array.isArray(child)) for (let i = 0; i < child.length; i++) child[i] = fix(child[i]);
    else if (child && typeof child.type === 'string') node[key] = fix(child);
  }
}

/**
 * Wrap every ReturnStatement's argument, for the step that shows the value
 * once it is evaluated:
 *   return expr  →  return __popFrame__(expr, line)
 *   return       →  return __popFrame__(undefined, line)
 */
function wrapReturnsWithPopFrame(body: AnyNode[]): void {
  for (let i = 0; i < body.length; i++) {
    const stmt = body[i];
    if (stmt.type === 'ReturnStatement') {
      const line = stmt.loc?.start?.line ?? 0;
      const retArg = stmt.argument
        ? stmt.argument
        : voidZero();
      stmt.argument = {
        type: 'CallExpression',
        callee: { type: 'Identifier', name: '__popFrame__' },
        arguments: [retArg, { type: 'Literal', value: line }],
        optional: false,
      };
    } else {
      wrapReturnsInBranches(stmt);
    }
  }
}

/**
 * Recurse into nested control-flow statements to find ReturnStatements
 * that need __popFrame__ wrapping.
 *
 * Does NOT recurse into nested function/class bodies — those have their
 * own __pushFrame__/__popFrame__ pairs.
 */
function wrapReturnsInBranches(stmt: AnyNode): void {
  if (!stmt) return;
  switch (stmt.type) {
    case 'IfStatement':
      if (stmt.consequent?.type === 'BlockStatement') {
        wrapReturnsWithPopFrame(stmt.consequent.body);
      } else if (stmt.consequent) {
        wrapReturnsInBranches(stmt.consequent);
      }
      if (stmt.alternate?.type === 'BlockStatement') {
        wrapReturnsWithPopFrame(stmt.alternate.body);
      } else if (stmt.alternate) {
        wrapReturnsInBranches(stmt.alternate);
      }
      break;
    case 'BlockStatement':
      wrapReturnsWithPopFrame(stmt.body);
      break;
    case 'TryStatement':
      if (stmt.block) wrapReturnsWithPopFrame(stmt.block.body);
      if (stmt.handler?.body) wrapReturnsWithPopFrame(stmt.handler.body.body);
      if (stmt.finalizer) wrapReturnsWithPopFrame(stmt.finalizer.body);
      break;
    case 'SwitchStatement':
      for (const c of stmt.cases) {
        if (c.consequent) wrapReturnsWithPopFrame(c.consequent);
      }
      break;
    case 'ForStatement':
    case 'ForInStatement':
    case 'ForOfStatement':
    case 'WhileStatement':
    case 'DoWhileStatement':
    case 'LabeledStatement':
      if (stmt.body?.type === 'BlockStatement') {
        wrapReturnsWithPopFrame(stmt.body.body);
      } else if (stmt.body) {
        wrapReturnsInBranches(stmt.body);
      }
      break;
    // Do NOT recurse into function or class bodies — they manage their
    // own frame lifecycle.
  }
}

/**
 * Instrument a loop statement (for, while, do-while, for-in, for-of).
 */
function instrumentLoop(stmt: AnyNode, scopeVars: string[]): void {
  // The functions in the loop's head: a for's declarations, test and update, a
  // for-in/for-of's target and source, a while's test (#46).
  if (stmt.init) {
    if (stmt.init.type === 'VariableDeclaration') {
      for (const decl of stmt.init.declarations) { instrumentExpression(decl.id, scopeVars); if (decl.init) instrumentExpression(decl.init, scopeVars); }
    } else {
      instrumentExpression(stmt.init, scopeVars);
    }
  }
  if (stmt.test) instrumentExpression(stmt.test, scopeVars);
  if (stmt.update) instrumentExpression(stmt.update, scopeVars);
  if (stmt.right) instrumentExpression(stmt.right, scopeVars);
  if (stmt.left) {
    if (stmt.left.type === 'VariableDeclaration') for (const decl of stmt.left.declarations) instrumentExpression(decl.id, scopeVars);
    else instrumentExpression(stmt.left, scopeVars);
  }

  // The let and const in the loop's head are variables of each iteration, and
  // so are those a while loop's body declares: they are shown in a frame of
  // their own. A var's are the function's.
  const head: string[] = [];
  const declared = stmt.type === 'ForStatement' ? stmt.init : stmt.left;
  if (declared?.type === 'VariableDeclaration' && declared.kind !== 'var') {
    for (const decl of declared.declarations) extractPatternNames(decl.id, head);
  }
  const isWhile = stmt.type === 'WhileStatement' || stmt.type === 'DoWhileStatement';
  const name = stmt.type === 'ForInStatement' ? 'for...in' : stmt.type === 'ForOfStatement' ? 'for...of'
    : stmt.type === 'WhileStatement' ? 'while' : stmt.type === 'DoWhileStatement' ? 'do...while' : 'for';

  // Ensure the body is a block statement
  if (stmt.body.type !== 'BlockStatement') stmt.body = { type: 'BlockStatement', body: [stmt.body] };
  const body: AnyNode[] = stmt.body.body;
  const ownFrame = head.length > 0 || (isWhile && collectLexicalNames(body).length > 0);

  // Wrap loop test expressions with __condition__ (like if statements)
  if (stmt.test) {
    stmt.test = buildConditionWrapper(stmt.test, stmt._testColRange ?? undefined, ownFrame ? { name, vars: head } : undefined);
    delete stmt._testColRange;
  }

  // NOTE: We intentionally do NOT move the for-update expression (e.g. `i++`)
  // into the loop body. For `for (let i = 0; ...; i++)`, the spec requires the
  // update to run in the freshly-created per-iteration env, leaving the
  // previous iteration's env frozen — that's what makes
  //   `for (let i...) funcs.push(() => i)` capture distinct `i` values.
  // Moving `i++` into the body mutates the same env the closure captured,
  // collapsing all closures onto the post-increment value. The tradeoff is
  // that there is no dedicated snapshot at the update line; the user steps
  // from the body of one iteration directly into the body of the next.
  // For the same reason the body's scope, whose reader reads `i`, is made anew
  // at each iteration.
  instrumentBlock(body, [...scopeVars, ...head], { name, ownFrame, head });

  // What runs between iterations (a for's update, a generator's next()) isn't
  // in the body: its variables leave with it, however it is left. A while's
  // test says where it is itself.
  if (ownFrame && !isWhile) body.push(tryFinally(body.splice(0, body.length), runtimeCall('__at__', scopeArg())));

  // The loop guard at the top
  body.unshift(buildLoopGuard());
}

/**
 * Instrument a class declaration/expression: its methods, its fields'
 * values (an arrow function in a field is a common idiom), its static blocks,
 * computed keys and the superclass expression (#46).
 */
function instrumentClass(cls: AnyNode, scopeVars: string[]): void {
  const isDerived = !!cls.superClass;
  if (cls.superClass) instrumentExpression(cls.superClass, scopeVars);
  const className: string | undefined = cls.id?.name ?? cls._inferredName;
  // A class body is strict code.
  const savedStrict = _strict;
  _strict = true;
  const privateFields = (cls.body?.body ?? []).filter((m: AnyNode) => m.type === 'PropertyDefinition' && m.key.type === 'PrivateIdentifier').map((m: AnyNode) => m.key.name as string);
  for (const member of cls.body?.body ?? []) {
    if (member.computed) instrumentExpression(member.key, scopeVars);
    if (member.type === 'MethodDefinition') {
      // In a derived class constructor, `this` is unbound until super()
      // returns. Reading it (e.g. as the 5th arg to __pushFrame__) throws
      // a ReferenceError, so flag the constructor to skip the this capture.
      if (isDerived && member.kind === 'constructor') {
        member.value._skipThisCapture = true;
      }
      member.value._inferredName = member.kind === 'constructor' ? className : memberName(member);
      instrumentFunction(member.value, scopeVars);
    } else if (member.type === 'PropertyDefinition') {
      if (member.value) {
        inferName(member.value, memberName(member));
        instrumentExpression(member.value, scopeVars);
      }
    } else if (member.type === 'StaticBlock') {
      instrumentStaticBlock(member, scopeVars);
    } else {
      throw new UnsupportedSyntaxError(member);
    }
  }
  _strict = savedStrict;
  // Its private fields are drawn too (#93): a static block, first, gives the
  // runtime a reader for each, `(o, absent) => #f in o ? o.#f : absent`.
  if (privateFields.length > 0) cls.body.body.unshift(privateFieldReaders(privateFields));
}

/** `static { __privateNames__(this, { "#f": (o, absent) => #f in o ? o.#f : absent, … }); }` */
function privateFieldReaders(names: string[]): AnyNode {
  const o = { type: 'Identifier', name: 'o' };
  const absent = { type: 'Identifier', name: 'absent' };
  const readers = {
    type: 'ObjectExpression',
    properties: names.map(name => ({
      type: 'Property',
      key: { type: 'Literal', value: '#' + name },
      value: {
        type: 'ArrowFunctionExpression', id: null, params: [o, absent], expression: true, generator: false, async: false,
        body: {
          type: 'ConditionalExpression',
          test: { type: 'BinaryExpression', operator: 'in', left: { type: 'PrivateIdentifier', name }, right: o },
          consequent: { type: 'MemberExpression', object: o, property: { type: 'PrivateIdentifier', name }, computed: false, optional: false },
          alternate: absent,
        },
      },
      kind: 'init', shorthand: false, computed: false, method: false,
    })),
  };
  return { type: 'StaticBlock', body: [{ type: 'ExpressionStatement', expression: runtimeCall('__privateNames__', [{ type: 'ThisExpression' }, readers]) }] };
}

/**
 * A static block runs once, when its class is defined, like a function body
 * whose `this` is the class: it gets a frame, named as V8's debugger
 * names it, and steps (#46).
 */
function instrumentStaticBlock(block: AnyNode, scopeVars: string[]): void {
  const [savedScope, savedFrameNames] = [_scope, _frameNames];
  const savedClosureVarNames = _closureVarNames;
  const savedFunctionDepth = _functionDepth;
  _scope = null;
  _functionDepth++;
  const own = ownBindings([], { type: 'BlockStatement', body: block.body }, null);
  _closureVarNames = _functionDepth > 1 ? closureNames(scopeVars, savedClosureVarNames, own) : null;
  const names = rootNames([], block.body);
  _frameNames = names;
  const savedChanging = _changing;
  const inside = assignedInside([], { type: 'BlockStatement', body: block.body });
  const reads = buildReads(names, canChange(own, inside, savedChanging));
  _changing = new Set([...savedChanging, ...inside]);

  instrumentBlock(block.body, [], 'function');
  const body = block.body.splice(0, block.body.length);
  block.body.push(
    declareFrame(buildPushFrame('<static_initializer>', _closureVarNames, true)),
    tryFinally([...reads, ...body], runtimeCall('__leave__', [{ type: 'Identifier', name: '__fr__' }])),
  );

  _functionDepth = savedFunctionDepth;
  _closureVarNames = savedClosureVarNames;
  _changing = savedChanging;
  [_scope, _frameNames] = [savedScope, savedFrameNames];
}
