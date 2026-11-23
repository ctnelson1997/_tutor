import { Annotation, type Transaction } from '@codemirror/state';

/**
 * Marks the editor transaction that copies the store's code into the editor
 * (an example picked in an exported file's viewer, a share link), as opposed
 * to the student typing (#100).
 */
export const fromStore = Annotation.define<boolean>();

/**
 * Whether an editor update changed the code as the student's edit, which
 * ends the steps shown (they no longer match the code). The store's code
 * copied in isn't one: before #100, picking an example in a viewer loaded its
 * steps, then the editor took its code for an edit and cleared them.
 */
export function isStudentEdit(transactions: readonly Transaction[]): boolean {
  return transactions.some((tr) => tr.docChanged && !tr.annotation(fromStore));
}
