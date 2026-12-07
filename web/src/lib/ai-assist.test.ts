import { describe, it, expect } from 'vitest';
import { assistProblem, defaultMode } from './ai-assist';

describe('ai assist rules', () => {
  it('starts on polish with text and on write without', () => {
    expect(defaultMode('hello')).toBe('polish');
    expect(defaultMode('   ')).toBe('write');
  });

  it('write needs an idea or text, the rest need text', () => {
    expect(assistProblem('write', '', '')).toBeTruthy();
    expect(assistProblem('write', '', 'our new feature')).toBeNull();
    expect(assistProblem('write', 'draft', '')).toBeNull();
    expect(assistProblem('rewrite', '', 'funnier')).toBeTruthy();
    expect(assistProblem('shorten', 'a long post', '')).toBeNull();
  });
});
