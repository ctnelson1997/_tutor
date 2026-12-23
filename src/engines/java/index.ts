import { java } from '@codemirror/lang-java';
import { execute } from './executor';
import { examples } from './examples';
import { analyzeCode } from './security';
import type { LanguageEngine } from '../../types/engine';

export const javaEngine: LanguageEngine = {
  id: 'java',
  displayName: 'Java',
  editorExtension: () => java(),
  execute,
  examples,
  sandboxCode: `public class Main {
  public static void main(String[] args) {
    int x = 1;
    System.out.println(x);
  }
}`,
  analyzeCode,
  stdin: {
    reader: 'Scanner or BufferedReader',
    placeholder: 'Type input here — each nextInt()/next()/nextLine()/readLine() reads from this, like typing into a terminal.',
  },
  heapTypeConfig: {
    array: { label: 'Array', variant: 'info' },
    object: { label: 'Object', variant: 'warning' },
    function: { label: 'Lambda', variant: 'dark' },
    list: { label: 'List', variant: 'info' },
    set: { label: 'Set', variant: 'info' },
    map: { label: 'Map', variant: 'info' },
    // A BigInteger, a LocalDate: its text says it all.
    value: { label: '', variant: 'secondary', empty: null },
  },
};
