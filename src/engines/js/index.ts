import { javascript } from '@codemirror/lang-javascript';
import { execute } from './executor';
import { examples } from './examples';
import { analyzeCode } from './security';
import type { LanguageEngine } from '../../types/engine';

export const jsEngine: LanguageEngine = {
  id: 'js',
  displayName: 'JavaScript',
  editorExtension: () => javascript(),
  execute,
  stdin: {
    reader: 'prompt()',
    placeholder: 'Type input here: each prompt() takes the next line, as if you typed it in the dialog. For confirm(), type yes or no.',
  },
  examples,
  sandboxCode: `// Write your code below!\nlet x = 1;`,
  analyzeCode,
  conditionBadges: true,
  // An object made by a class has the type 'class' (as in files exported before #161), the class itself 'classDefinition'.
  heapTypeConfig: {
    class: { label: 'Object', variant: 'warning' },
    classDefinition: { label: 'Class', variant: 'dark', empty: null },
  },
};
