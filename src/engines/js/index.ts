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
  examples,
  sandboxCode: `// Write your code below!\nlet x = 1;`,
  analyzeCode,
  conditionBadges: true,
  stdin: {
    reader: 'prompt()',
    placeholder: 'Type input here: each prompt() takes the next line, as if you typed it in the dialog. For confirm(), type yes or no.',
  },
};
