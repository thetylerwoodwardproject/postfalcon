import { describe, it, expect } from 'vitest';
import { isValidTimeZone, nextFreeSlot, normalizeSchedule, slotsBetween, zonedInstant } from '../lib/postingSchedule.js';

const iso = (ms) => new Date(ms).toISOString();

describe('isValidTimeZone', () => {
  it('accepts IANA names and refuses junk', () => {
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(null)).toBe(false);
  });
});

describe('normalizeSchedule', () => {
  it('sorts by day then time and drops repeats', () => {
    expect(
      normalizeSchedule([
        { day: 3, time: '17:00' },
        { day: 1, time: '09:00' },
        { day: 3, time: '09:00' },
        { day: 1, time: '09:00' },
      ])
    ).toEqual([
      { day: 1, time: '09:00' },
      { day: 3, time: '09:00' },
      { day: 3, time: '17:00' },
    ]);
  });
});

describe('zonedInstant', () => {
  it('reads the clock in the given zone', () => {
    expect(iso(zonedInstant(2026, 12, 7, 9, 0, 'UTC'))).toBe('2026-12-07T09:00:00.000Z');
    // New York is UTC-5 in winter, UTC-4 in summer.
    expect(iso(zonedInstant(2026, 12, 7, 9, 0, 'America/New_York'))).toBe('2026-12-07T14:00:00.000Z');
    expect(iso(zonedInstant(2026, 7, 7, 9, 0, 'America/New_York'))).toBe('2026-07-07T13:00:00.000Z');
    // Ahead of UTC.
    expect(iso(zonedInstant(2026, 12, 7, 9, 0, 'Asia/Tokyo'))).toBe('2026-12-07T00:00:00.000Z');
  });
});

describe('slotsBetween', () => {
  // Mon and Wed at 09:00.
  const schedule = [
    { day: 1, time: '09:00' },
    { day: 3, time: '09:00' },
  ];

  it('lists the slots in a range, oldest first', () => {
    // 2026-12-07 is a Monday.
    const slots = slotsBetween(schedule, 'UTC', Date.parse('2026-12-07T00:00:00Z'), Date.parse('2026-12-15T00:00:00Z'));
    expect(slots.map(iso)).toEqual(['2026-12-07T09:00:00.000Z', '2026-12-09T09:00:00.000Z', '2026-12-14T09:00:00.000Z']);
  });

  it('includes the start of the range and leaves out the end', () => {
    const at = Date.parse('2026-12-07T09:00:00Z');
    expect(slotsBetween(schedule, 'UTC', at, at + 1).length).toBe(1);
    expect(slotsBetween(schedule, 'UTC', at + 1, at + 2 * 60 * 60 * 1000).length).toBe(0);
    expect(slotsBetween(schedule, 'UTC', at - 1000, at).length).toBe(0);
  });

  it('keeps 9:00 local across a daylight saving change', () => {
    // US clocks spring forward on 2026-03-08: Mon 9 Mar is UTC-4, Mon 2 Mar is UTC-5.
    const slots = slotsBetween([{ day: 1, time: '09:00' }], 'America/New_York', Date.parse('2026-03-01T00:00:00Z'), Date.parse('2026-03-16T00:00:00Z'));
    expect(slots.map(iso)).toEqual(['2026-03-02T14:00:00.000Z', '2026-03-09T13:00:00.000Z']);
  });

  it('uses the weekday in the team zone, not UTC', () => {
    // Tue 08 Dec 2026 02:00 UTC is still Monday evening in New York, so a Monday 21:00 slot is Dec 7 21:00 local.
    const slots = slotsBetween([{ day: 1, time: '21:00' }], 'America/New_York', Date.parse('2026-12-07T00:00:00Z'), Date.parse('2026-12-09T00:00:00Z'));
    expect(slots.map(iso)).toEqual(['2026-12-08T02:00:00.000Z']);
  });

  it('is empty with no schedule or an empty range', () => {
    expect(slotsBetween([], 'UTC', 0, 1e12)).toEqual([]);
    expect(slotsBetween(schedule, 'UTC', 5, 5)).toEqual([]);
  });
});

describe('nextFreeSlot', () => {
  const schedule = [{ day: 1, time: '09:00' }];
  const from = Date.parse('2026-12-07T08:00:00Z'); // Monday morning

  it('takes the first slot after now', () => {
    expect(iso(nextFreeSlot(schedule, 'UTC', new Set(), from))).toBe('2026-12-07T09:00:00.000Z');
  });

  it('skips a slot that is already taken, and one that has passed', () => {
    const taken = new Set([Date.parse('2026-12-07T09:00:00Z')]);
    expect(iso(nextFreeSlot(schedule, 'UTC', taken, from))).toBe('2026-12-14T09:00:00.000Z');
    expect(iso(nextFreeSlot(schedule, 'UTC', new Set(), Date.parse('2026-12-07T09:00:00Z')))).toBe('2026-12-14T09:00:00.000Z');
  });

  it('gives null with no schedule', () => {
    expect(nextFreeSlot([], 'UTC', new Set(), from)).toBeNull();
  });
});
