import { describe, it, expect } from 'vitest';
import { stepLabelTitle } from '../stepLabel';

describe("a step label's tooltip", () => {
  it("says what the engine's labels mean: a JS callback (#45), Java's calls too deep to show (#73) and its threads (#118)", () => {
    expect(stepLabelTitle('js')).toBe('This step starts a callback the event loop ran');
    expect(stepLabelTitle('java', '12 deeper calls ran without steps (2,012 frames deep)')).toBe('Calls this deep run without steps, so the steps fit what can be shown');
    expect(stepLabelTitle('java', 'thread worker-1')).toBe('The thread this step runs in. Threads take turns here, one at a time, in the same order at every run');
  });
});
