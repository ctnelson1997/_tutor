/**
 * The shape of a TreeSet's or TreeMap's red-black tree (#165). Its elements
 * are kept in sorted arrays, which is what is printed, drawn and iterated;
 * the shape is kept beside them, as a HashMap's table is, because it decides
 * which elements a key is compared with on its way down from the root, which
 * a compareTo() or a comparator that prints or counts shows.
 *
 * A node holds no element: it is the one at its place in the sorted order,
 * worked out from the sizes of the subtrees. Insertion and removal are the
 * textbook's (Cormen, Leiserson, Rivest and Stein, chapter 13): a node with
 * two children that is removed gives its place to the next element's node.
 */

interface TreeNode {
  red: boolean;
  /** How many nodes the subtree it is the root of has. */
  size: number;
  parent?: TreeNode;
  left?: TreeNode;
  right?: TreeNode;
}

export interface TreeShape { root?: TreeNode }

export const treeSize = (shape: TreeShape | undefined): number => shape?.root?.size ?? 0;

/** Where a key belongs: at its element's place (`found`), or between two, as a child of `parent`. */
export interface TreePlace { index: number; found: boolean; parent?: TreeNode; onLeft: boolean }

/**
 * Go down the tree with a key, `compare(i)` saying how it compares with the
 * element at place i. An equal element ends the search, unless it is to go on
 * to that element's one side: to the place just after it (`past`) or before.
 */
export function descend(shape: TreeShape, compare: (index: number) => number, past?: 'after' | 'before'): TreePlace {
  let before = 0; // elements left of the subtree we are in
  let parent: TreeNode | undefined;
  let onLeft = false;
  for (let node = shape.root; node;) {
    const index = before + (node.left?.size ?? 0);
    const order = compare(index) || (past === 'after' ? 1 : past === 'before' ? -1 : 0);
    if (order === 0) return { index, found: true, onLeft: false };
    parent = node;
    onLeft = order < 0;
    if (!onLeft) before = index + 1;
    node = onLeft ? node.left : node.right;
  }
  return { index: before, found: false, parent, onLeft };
}

/** A tree of n elements made from them in order, without comparing any: as full as it can be, its last row red if it isn't. */
export function balancedTree(n: number): TreeShape {
  const redRow = 31 - Math.clz32(n + 1);
  const build = (from: number, to: number, row: number): TreeNode | undefined => {
    if (from > to) return undefined;
    const middle = (from + to) >>> 1;
    const node: TreeNode = { red: row === redRow, size: to - from + 1 };
    node.left = build(from, middle - 1, row + 1);
    node.right = build(middle + 1, to, row + 1);
    if (node.left) node.left.parent = node;
    if (node.right) node.right.parent = node;
    return node;
  };
  return { root: build(0, n - 1, 0) };
}

const isRed = (node: TreeNode | undefined) => node?.red === true;
const sizeFrom = (node: TreeNode) => { node.size = 1 + (node.left?.size ?? 0) + (node.right?.size ?? 0); };

/** Turn the link between a node and its child on one side around, so the child is on top. */
function rotate(shape: TreeShape, node: TreeNode, side: 'left' | 'right'): void {
  const other = side === 'left' ? 'right' : 'left';
  const child = node[other]!;
  node[other] = child[side];
  if (child[side]) child[side]!.parent = node;
  replaceChild(shape, node, child);
  child[side] = node;
  node.parent = child;
  sizeFrom(node);
  sizeFrom(child);
}

/** Put another subtree (or none) where a node hangs. */
function replaceChild(shape: TreeShape, node: TreeNode, by: TreeNode | undefined): void {
  const { parent } = node;
  if (!parent) shape.root = by;
  else if (parent.left === node) parent.left = by;
  else parent.right = by;
  if (by) by.parent = parent;
}

export function insertNode(shape: TreeShape, { parent, onLeft }: Pick<TreePlace, 'parent' | 'onLeft'>): void {
  let node: TreeNode = { red: true, size: 1, parent };
  if (!parent) shape.root = node;
  else parent[onLeft ? 'left' : 'right'] = node;
  for (let up = parent; up; up = up.parent) up.size++;
  // A red node under a red one: recolor upwards, or turn.
  while (isRed(node.parent)) {
    const above = node.parent!, top = above.parent!;
    const side = above === top.left ? 'left' : 'right', other = side === 'left' ? 'right' : 'left';
    const uncle = top[other];
    if (isRed(uncle)) {
      above.red = uncle!.red = false;
      top.red = true;
      node = top;
      continue;
    }
    if (node === above[other]) { node = above; rotate(shape, node, side); }
    node.parent!.red = false;
    top.red = true;
    rotate(shape, top, other);
  }
  shape.root!.red = false;
}

export function removeNode(shape: TreeShape, index: number): void {
  let node = shape.root!;
  for (let at = index; ;) {
    const left = node.left?.size ?? 0;
    if (at === left) break;
    if (at < left) node = node.left!;
    else { at -= left + 1; node = node.right!; }
  }
  if (node.left && node.right) {
    node = node.right;
    while (node.left) node = node.left;
  }
  const child = node.left ?? node.right;
  for (let up: TreeNode | undefined = node; up; up = up.parent) up.size--;
  if (child) {
    replaceChild(shape, node, child);
    if (!node.red) balanceAfterRemoval(shape, child);
  } else {
    // (It stands for the empty place it leaves until the tree is balanced.)
    if (!node.red) balanceAfterRemoval(shape, node);
    replaceChild(shape, node, undefined);
  }
}

/** The paths through `node` have a black node too few. */
function balanceAfterRemoval(shape: TreeShape, node: TreeNode): void {
  while (node !== shape.root && !isRed(node)) {
    const parent: TreeNode = node.parent!;
    const side = node === parent.left ? 'left' : 'right', other = side === 'left' ? 'right' : 'left';
    let sibling = parent[other];
    if (isRed(sibling)) {
      sibling!.red = false;
      parent.red = true;
      rotate(shape, parent, side);
      sibling = parent[other];
    }
    if (!isRed(sibling?.[side]) && !isRed(sibling?.[other])) {
      if (sibling) sibling.red = true;
      node = parent;
      continue;
    }
    if (!isRed(sibling![other])) {
      sibling![side]!.red = false;
      sibling!.red = true;
      rotate(shape, sibling!, other);
      sibling = parent[other];
    }
    sibling!.red = parent.red;
    parent.red = false;
    if (sibling![other]) sibling![other]!.red = false;
    rotate(shape, parent, side);
    node = shape.root!;
  }
  node.red = false;
}
