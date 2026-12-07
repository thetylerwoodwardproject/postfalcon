import type { ScheduleSlot } from '@/lib/platforms';

export const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MAX_SLOTS = 70; // same cap as the server (lib/postingSchedule.js)

const key = (s: ScheduleSlot) => `${s.day} ${s.time}`;

/** Sorted by day then time, repeats dropped: the same shape the server stores. */
export function normalizeSlots(slots: ScheduleSlot[]): ScheduleSlot[] {
  const seen = new Map<string, ScheduleSlot>();
  for (const s of slots) seen.set(key(s), { day: s.day, time: s.time });
  return [...seen.values()].sort((a, b) => a.day - b.day || a.time.localeCompare(b.time));
}

/** Adds `time` on each of `days`. */
export function addSlots(slots: ScheduleSlot[], days: number[], time: string): ScheduleSlot[] {
  return normalizeSlots([...slots, ...days.map((day) => ({ day, time }))]);
}

export function removeSlot(slots: ScheduleSlot[], slot: ScheduleSlot): ScheduleSlot[] {
  return slots.filter((s) => key(s) !== key(slot));
}

/** The problem with adding `time` on `days`, or null when it can go ahead. */
export function addProblem(slots: ScheduleSlot[], days: number[], time: string): string | null {
  if (!days.length) return 'Pick at least one day.';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return 'Pick a time.';
  if (addSlots(slots, days, time).length > MAX_SLOTS) return `A channel can have up to ${MAX_SLOTS} slots.`;
  return null;
}

/** "9:00 AM" from "09:00". */
export function formatSlotTime(time: string): string {
  const [h, m] = time.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** Short summary: "3 slots a week" or "No schedule". */
export function scheduleSummary(slots: ScheduleSlot[] | undefined): string {
  const n = slots?.length ?? 0;
  return n === 0 ? 'No schedule' : `${n} ${n === 1 ? 'slot' : 'slots'} a week`;
}
