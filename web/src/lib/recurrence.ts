import type { Post } from '@/lib/posts';

// Future occurrences of a repeating post, for the calendar only. The server creates the next
// occurrence just after one publishes (scheduler.js scheduleNextOccurrence), so a series is one
// scheduled row at a time. These are display-only "ghosts" of what will follow, never saved.
//
// Mirrors scheduler.js: each date is the previous one plus the interval (so a monthly post on the
// 31st drifts the same way the real ones will), and a series stops at repeat_until or 366 days out.

const DAY_MS = 24 * 60 * 60 * 1000;
const HARD_CAP_DAYS = 366;
// A runaway guard; a daily post inside the cap is at most 366 steps.
const MAX_STEPS = 400;

export function addInterval(date: Date, interval: NonNullable<Post['repeat_interval']>): Date {
  const d = new Date(date);
  if (interval === 'daily') d.setDate(d.getDate() + 1);
  else if (interval === 'weekly') d.setDate(d.getDate() + 7);
  else d.setMonth(d.getMonth() + 1);
  return d;
}

// Dates after the post's own scheduled_for that fall inside [rangeStart, rangeEnd).
export function expandOccurrences(post: Pick<Post, 'scheduled_for' | 'repeat_interval' | 'repeat_until' | 'status'>, rangeStart: Date, rangeEnd: Date, now = new Date()): Date[] {
  if (post.status !== 'scheduled' || !post.repeat_interval || !post.scheduled_for) return [];
  const hardCap = new Date(now.getTime() + HARD_CAP_DAYS * DAY_MS);
  const until = post.repeat_until ? new Date(post.repeat_until) : hardCap;
  const out: Date[] = [];
  let next = addInterval(new Date(post.scheduled_for), post.repeat_interval);
  for (let i = 0; i < MAX_STEPS && next <= until && next <= hardCap && next < rangeEnd; i++) {
    if (next >= rangeStart) out.push(next);
    next = addInterval(next, post.repeat_interval);
  }
  return out;
}
