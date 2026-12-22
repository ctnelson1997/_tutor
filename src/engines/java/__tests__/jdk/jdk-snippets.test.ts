/**
 * Every snippet of snippets/ (see snippets.ts) against real Java's answer:
 * a program javac rejects gets javac's listing, and one it accepts prints what
 * java prints. Snippets tagged with an issue fail today and run as it.fails.
 * Needs no JDK.
 */
import { describe, expect, it } from 'vitest';
import { comparable, comparableListing, loadSnippetGoldens, loadSnippets, SNIPPET_FILES, snippetSource, tutorAnswer } from './snippets';

const goldens = loadSnippetGoldens();

for (const file of SNIPPET_FILES) {
  const snippets = loadSnippets(file);

  describe(file, () => {
    it('has a golden for each snippet, once, and none left over', () => {
      const texts = snippets.map(s => s.text);
      expect(texts.filter((t, i) => texts.indexOf(t) !== i)).toEqual([]);
      expect(Object.keys(goldens[file]).sort(), 'run `npm run test:java:snippets` with JDK 21').toEqual([...texts].sort());
    });

    for (const snippet of snippets) {
      const test = snippet.issue ? it.fails : it;
      test(`${snippet.text}${snippet.issue ? ` (#${snippet.issue})` : ''}`, () => {
        expect(comparable(tutorAnswer(snippet), snippet)).toEqual(comparable(goldens[file][snippet.text], snippet));
      });
    }
  });
}

describe('comparableListing', () => {
  const twoErrors = "Main.java:3: error: ';' expected\n    int x = 1\n             ^\nMain.java:4: error: not a statement\n    y;\n    ^\n2 errors";

  it('keeps every error, or only the first', () => {
    expect(comparableListing(twoErrors)).toBe(twoErrors);
    expect(comparableListing(twoErrors, true)).toBe("Main.java:3: error: ';' expected\n    int x = 1\n             ^\n1 error");
    const one = "Main.java:3: error: ';' expected\n    int x = 1\n             ^\n1 error";
    expect(comparableListing(one, true)).toBe(one);
  });

  it("leaves out the candidates of a `no suitable method`, and nothing else", () => {
    const head = 'Main.java:3: error: no suitable method found for max(int)\n    Math.max(1);\n        ^\n';
    const candidates = '    method Math.max(int,int) is not applicable\n      (actual and formal argument lists differ in length)\n    method Math.max(long,long) is not applicable\n      (actual and formal argument lists differ in length)\n';
    expect(comparableListing(`${head}${candidates}1 error`)).toBe(`${head}1 error`);
    expect(comparableListing(`${head}  symbol:   method max(int)\n1 error`)).toBe(`${head}  symbol:   method max(int)\n1 error`);
  });
});

describe('snippetSource', () => {
  it('puts the statements in main, the members in Main and the classes before it', () => {
    expect(snippetSource('compile-errors', 'f(1); ## static void f(int n) { } ## class A { }').split('\n').slice(4)).toEqual([
      'class A { }', 'public class Main {', '  static void f(int n) { }', '  public static void main(String[] args) {', '    f(1);', '  }', '}', '',
    ]);
  });

  it('gives each statement of a program that runs a line of its own', () => {
    expect(snippetSource('programs', 'int x = 1; System.out.println(x);')).toContain('    int x = 1;\n    System.out.println(x);\n');
  });
});
