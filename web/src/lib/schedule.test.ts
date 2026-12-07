import { describe, expect, it } from 'vitest';
import { moveProblem } from './schedule';

const NOW = new Date(2026, 11, 7, 12, 0, 0).getTime();

describe('moveProblem', () => {
  it('allows a future time', () => {
    expect(moveProblem(new Date(2026, 11, 8, 9, 0), NOW)).toBeNull();
  });
  it('refuses the past and the present', () => {
    expect(moveProblem(new Date(2026, 11, 7, 11, 59), NOW)).toMatch(/past/);
    expect(moveProblem(new Date(NOW), NOW)).toMatch(/past/);
  });
  it('refuses an invalid date', () => {
    expect(moveProblem(new Date('nope'), NOW)).toMatch(/Pick/);
  });
});
