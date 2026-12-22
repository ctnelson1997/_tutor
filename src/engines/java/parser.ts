/**
 * Java Parser Wrapper
 *
 * Reads a program's syntax as javac does (syntax.ts), then parses it with the
 * java-parser library (Chevrotain-based). Provides utilities for navigating
 * the CST (Concrete Syntax Tree).
 */

import { parse as javaParse } from 'java-parser';
import type { CompileError } from './compileErrors';
import { readSyntax } from './syntax';
import { modifierProblem } from './semantic/declarationChecks';
import { UnsupportedFeatureError } from './errors';

export interface CstNode {
  name: string;
  children: Record<string, (CstNode | CstToken)[]>;
  location?: { startLine: number; startColumn: number; endLine: number; endColumn: number };
}

export interface CstToken {
  image: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  tokenType?: { name: string };
}

export function isCstNode(item: CstNode | CstToken): item is CstNode {
  return 'children' in item && 'name' in item;
}

export function isCstToken(item: CstNode | CstToken): item is CstToken {
  return 'image' in item && !('children' in item);
}

/** Get first child node by key */
export function child(node: CstNode, key: string): CstNode | undefined {
  const items = node.children[key];
  if (!items || items.length === 0) return undefined;
  const item = items[0];
  return isCstNode(item) ? item : undefined;
}

/** Get all child nodes by key */
export function children(node: CstNode, key: string): CstNode[] {
  const items = node.children[key];
  if (!items) return [];
  return items.filter(isCstNode);
}

/** Get first token by key */
export function token(node: CstNode, key: string): CstToken | undefined {
  const items = node.children[key];
  if (!items || items.length === 0) return undefined;
  const item = items[0];
  return isCstToken(item) ? item : undefined;
}

/** Get all tokens by key */
export function tokens(node: CstNode, key: string): CstToken[] {
  const items = node.children[key];
  if (!items) return [];
  return items.filter(isCstToken);
}

/** Check if a node has a child key */
export function has(node: CstNode, key: string): boolean {
  return !!node.children[key] && node.children[key].length > 0;
}

const sources = new WeakMap<CstNode, string>();

/** A program javac's parser refuses: its errors, as javac lists them. */
export class JavaSyntaxError extends Error {
  readonly errors: CompileError[];
  constructor(errors: CompileError[]) {
    super(`Line ${errors[0].line}: ${errors[0].message}`);
    this.errors = errors;
  }
}

/**
 * Parse Java source code, returns the CST root (which remembers its source, for sourceOf).
 * A syntax error is javac's (`JavaSyntaxError`), never java-parser's (#116).
 */
export function parseJava(source: string): CstNode {
  const { errors, declarations, mixedSwitches } = readSyntax(source);
  if (errors.length) throw new JavaSyntaxError(errors);
  let cst: CstNode;
  try {
    cst = javaParse(maskPrimitiveTypeArguments(source)) as unknown as CstNode;
  } catch (e) {
    // What javac refuses only after parsing, and java-parser can't read: `transient void f()`, a switch with `->` and `:`.
    const refused = declarations.flatMap(({ place, modifiers, line, column }) => {
      const message = modifierProblem(modifiers, place);
      return message ? [{ message, line, column }] : [];
    });
    refused.push(...mixedSwitches.map(at => ({ message: 'different case kinds used in the switch', ...at })));
    if (refused.length) throw new JavaSyntaxError(refused);
    throw new UnsupportedFeatureError('This syntax', Number(/line: (\d+)/.exec(e instanceof Error ? e.message : '')?.[1] ?? 1), true);
  }
  sources.set(cst, source);
  return cst;
}

/**
 * The identifiers that stand for primitive type arguments (#74): javac
 * parses `List<int>` and then refuses it (`unexpected type`), but java-parser
 * can't parse it, or reads a comparison. Each is as long as its keyword, so
 * every position stays where it was; the binder reports each where it
 * resolves it, and uses the box.
 */
export const MASKED_PRIMITIVES = new Map([
  ['$in', 'int'], ['$lon', 'long'], ['$cha', 'char'], ['$byt', 'byte'], ['$shor', 'short'], ['$floa', 'float'], ['$doubl', 'double'], ['$boolea', 'boolean'],
]);
const MASKS = new Map([...MASKED_PRIMITIVES].map(([mask, primitive]) => [primitive, mask]));
/** A primitive keyword between a type's `<` (or a `,`) and its `,` or `>`: never an array type (`List<int[]>` is Java). */
const PRIMITIVE_TYPE_ARGUMENT = /(?<=[\w$]\s*<\s*|,\s*)\b(?:int|long|char|byte|short|float|double|boolean)\b(?=\s*[,>])/g;

/** The source with each primitive type argument masked (MASKED_PRIMITIVES), comments and literals left alone. */
export function maskPrimitiveTypeArguments(source: string): string {
  let out = '';
  let code = 0;
  for (let i = 0; i < source.length;) {
    const c = source[i], next = source[i + 1];
    let end = -1;
    if (c === '/' && next === '/') {
      const k = source.indexOf('\n', i);
      end = k < 0 ? source.length : k;
    } else if (c === '/' && next === '*') {
      const k = source.indexOf('*/', i + 2);
      end = k < 0 ? source.length : k + 2;
    } else if (source.startsWith('"""', i)) {
      const k = source.indexOf('"""', i + 3);
      end = k < 0 ? source.length : k + 3;
    } else if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < source.length && source[k] !== c && source[k] !== '\n') k += source[k] === '\\' ? 2 : 1;
      end = Math.min(k + 1, source.length);
    }
    if (end < 0) {
      i++;
      continue;
    }
    out += source.slice(code, i).replace(PRIMITIVE_TYPE_ARGUMENT, p => MASKS.get(p)!) + source.slice(i, end);
    i = code = end;
  }
  return out + source.slice(code).replace(PRIMITIVE_TYPE_ARGUMENT, p => MASKS.get(p)!);
}

/** The source a CST root from parseJava was parsed from. */
export function sourceOf(cst: CstNode): string | undefined {
  return sources.get(cst);
}

