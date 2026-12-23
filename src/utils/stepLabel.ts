import type { LanguageId } from '../types/engine';

/**
 * What a step's label (`ExecutionSnapshot.label`) means, for its tooltip:
 * in JavaScript, the callback the event loop ran (#45); in Java, calls deeper
 * than the steps can show, which ran before the step without steps (#73), or
 * the thread the step runs in (#118).
 */
export function stepLabelTitle(language: LanguageId, label = ''): string {
  if (language === 'java' && label.startsWith('thread ')) return 'The thread this step runs in. Threads take turns here, one at a time, in the same order at every run';
  return language === 'js'
    ? 'This step starts a callback the event loop ran'
    : 'Calls this deep run without steps, so the steps fit what can be shown';
}
