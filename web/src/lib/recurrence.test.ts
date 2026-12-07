import { describe, expect, it } from 'vitest';
import { expandOccurrences } from './recurrence';

const NOW = new Date(2026, 11, 7, 12, 0, 0);
const at = (y: number, m: number, d: number, h = 9) => new Date(y, m, d, h, 0, 0);
const post = (over: Record<string, unknown> = {}) => ({
  status: 'scheduled' as const,
  scheduled_for: at(2026, 11, 8).toISOString(),
  repeat_interval: 'daily' as const,
  repeat_until: null,
  ...over,
});
const days = (list: Date[]) => list.map((d) => `${d.getMonth() + 1}/${d.getDate()}`);

describe('expandOccurrences', () => {
  it('skips the post itself and lists later days', () => {
    const out = expandOccurrences(post(), at(2026, 11, 1), at(2026, 11, 13), NOW);
    expect(days(out)).toEqual(['12/9', '12/10', '12/11', '12/12']);
  });

  it('steps a week at a time', () => {
    const out = expandOccurrences(post({ repeat_interval: 'weekly' }), at(2026, 11, 1), at(2027, 0, 20), NOW);
    expect(days(out)).toEqual(['12/15', '12/22', '12/29', '1/5', '1/12', '1/19']);
  });

  it('steps a month at a time', () => {
    const out = expandOccurrences(post({ repeat_interval: 'monthly' }), at(2026, 11, 1), at(2027, 3, 1), NOW);
    expect(days(out)).toEqual(['1/8', '2/8', '3/8']);
  });

  it('drifts at month end the way the scheduler does (Jan 31 -> Mar 3)', () => {
    const p = post({ repeat_interval: 'monthly', scheduled_for: at(2027, 0, 31).toISOString() });
    const out = expandOccurrences(p, at(2027, 0, 1), at(2027, 5, 1), NOW);
    expect(days(out)).toEqual(['3/3', '4/3', '5/3']);
  });

  it('stops at repeat_until', () => {
    const out = expandOccurrences(post({ repeat_until: at(2026, 11, 10).toISOString() }), at(2026, 11, 1), at(2027, 0, 1), NOW);
    expect(days(out)).toEqual(['12/9', '12/10']);
  });

  it('stops 366 days out', () => {
    const out = expandOccurrences(post(), at(2026, 0, 1), at(2030, 0, 1), NOW);
    expect(out.length).toBeLessThanOrEqual(366);
    expect(out[out.length - 1].getTime()).toBeLessThanOrEqual(NOW.getTime() + 366 * 86400000);
  });

  it('clips to the visible range', () => {
    const out = expandOccurrences(post(), at(2026, 11, 20), at(2026, 11, 23), NOW);
    expect(days(out)).toEqual(['12/20', '12/21', '12/22']);
  });

  it('ignores posts that are not scheduled repeaters', () => {
    expect(expandOccurrences(post({ status: 'posted' }), at(2026, 11, 1), at(2027, 0, 1), NOW)).toEqual([]);
    expect(expandOccurrences(post({ repeat_interval: null }), at(2026, 11, 1), at(2027, 0, 1), NOW)).toEqual([]);
    expect(expandOccurrences(post({ scheduled_for: null }), at(2026, 11, 1), at(2027, 0, 1), NOW)).toEqual([]);
  });
});
