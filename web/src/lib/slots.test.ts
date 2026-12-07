import { describe, expect, it } from 'vitest';
import { nextFreeByAccount } from './slots';

describe('nextFreeByAccount', () => {
  it('takes each channel\'s first free future slot', () => {
    const slots = [
      { social_account_id: 1, at: '2026-12-07T09:00:00.000Z', taken: true },
      { social_account_id: 1, at: '2026-12-09T09:00:00.000Z', taken: false },
      { social_account_id: 2, at: '2026-12-06T09:00:00.000Z', taken: false },
      { social_account_id: 2, at: '2026-12-08T09:00:00.000Z', taken: false },
    ];
    const out = nextFreeByAccount(slots, Date.parse('2026-12-07T00:00:00Z'));
    expect(out.get(1)).toBe('2026-12-09T09:00:00.000Z');
    expect(out.get(2)).toBe('2026-12-08T09:00:00.000Z');
  });
});
