import { describe, expect, it } from 'vitest';
import { addProblem, addSlots, formatSlotTime, MAX_SLOTS, normalizeSlots, removeSlot, scheduleSummary } from './posting-schedule';

describe('posting schedule helpers', () => {
  it('adds a time to several days, sorted and without repeats', () => {
    const out = addSlots([{ day: 3, time: '09:00' }], [3, 1], '09:00');
    expect(out).toEqual([
      { day: 1, time: '09:00' },
      { day: 3, time: '09:00' },
    ]);
  });
  it('removes one slot', () => {
    expect(removeSlot([{ day: 1, time: '09:00' }, { day: 2, time: '09:00' }], { day: 1, time: '09:00' })).toEqual([{ day: 2, time: '09:00' }]);
  });
  it('normalizes order', () => {
    expect(normalizeSlots([{ day: 2, time: '10:00' }, { day: 2, time: '08:00' }]).map((s) => s.time)).toEqual(['08:00', '10:00']);
  });
  it('explains what cannot be added', () => {
    expect(addProblem([], [], '09:00')).toMatch(/day/);
    expect(addProblem([], [1], '')).toMatch(/time/);
    expect(addProblem([], [1], '09:00')).toBeNull();
    const full = Array.from({ length: MAX_SLOTS }, (_, i) => ({ day: i % 7, time: `${String(Math.floor(i / 7)).padStart(2, '0')}:00` }));
    expect(addProblem(full, [0], '23:59')).toMatch(/up to/);
  });
  it('formats times and summaries', () => {
    expect(formatSlotTime('00:05')).toBe('12:05 AM');
    expect(formatSlotTime('13:30')).toBe('1:30 PM');
    expect(scheduleSummary([])).toBe('No schedule');
    expect(scheduleSummary([{ day: 1, time: '09:00' }])).toBe('1 slot a week');
  });
});
