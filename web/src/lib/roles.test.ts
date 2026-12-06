import { describe, it, expect } from 'vitest';
import { roleAtLeast } from '@/lib/bootstrap';

describe('team roles', () => {
  it('ranks viewer < editor < manager < admin', () => {
    expect(roleAtLeast('viewer', 'editor')).toBe(false);
    expect(roleAtLeast('editor', 'editor')).toBe(true);
    expect(roleAtLeast('editor', 'manager')).toBe(false);
    expect(roleAtLeast('manager', 'editor')).toBe(true);
    expect(roleAtLeast('admin', 'manager')).toBe(true);
    // Before startup data loads nothing is allowed.
    expect(roleAtLeast(undefined, 'viewer')).toBe(false);
  });
});
