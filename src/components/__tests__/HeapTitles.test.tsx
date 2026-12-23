/**
 * The titles of the heap's cards for a real run of each engine's objects: the
 * whole HeapView, drawn on the server with the run's last step in the store.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LanguageEngine } from '../../types/engine';
import type { ExecutionSnapshot } from '../../types/snapshot';
import { runJsTutor } from '../../engines/js/__tests__/node/harness';
import { jsEngine } from '../../engines/js';
import { runJava } from '../../engines/java/run';
import { javaEngine } from '../../engines/java';

let engine: LanguageEngine;
let snapshots: ExecutionSnapshot[] = [];
// The server draws a store's first state, so the state is given here.
vi.mock('../../store/useStore', () => ({
  useStore: (select: (s: object) => unknown) => select({ snapshots, currentStep: snapshots.length - 1, language: engine.id, hideFunctions: false, showReferences: false }),
}));
vi.mock('../../engines/useEngine', () => ({ useEngine: () => engine }));
const { default: HeapView } = await import('../HeapView');

/** Each card's title, without its id. */
function titles(of: LanguageEngine, steps: ExecutionSnapshot[]): string[] {
  [engine, snapshots] = [of, steps];
  return [...renderToStaticMarkup(<HeapView />).matchAll(/card-header[^>]*>(.*?)<span class="text-muted/g)].map(m => m[1].replace(/<[^>]*>/g, ''));
}

describe("the titles of the heap's cards", () => {
  it('name what a Java object is', () => {
    const reply = runJava(`import java.util.*;
public class Main {
  static class Dog { String name = "Rex"; }
  public static void main(String[] args) {
    Dog rex = new Dog();
    int[] xs = {1};
    List<Integer> l = new ArrayList<>();
  }
}`);
    expect(titles(javaEngine, reply.type === 'result' ? reply.snapshots : [])).toEqual(['Object: Dog', 'Array: int[]', 'List: ArrayList']);
  });

  it.fails('tell a JavaScript class from an object made with it (#161)', async () => {
    const reply = await runJsTutor("class Dog { constructor(n) { this.name = n; } }\nconst rex = new Dog('Rex');\nfunction bark() {}");
    const shown = titles(jsEngine, reply.type === 'result' ? reply.snapshots : []);
    expect(shown).toHaveLength(3);
    expect(shown).toContain('Function: bark');
    expect(shown).toContain('Class: Dog'); // the class
    expect(shown.some(t => t === 'Object: Dog' || t === 'Dog')).toBe(true); // rex
    expect(shown).not.toContain('Function: Dog');
  });
});
