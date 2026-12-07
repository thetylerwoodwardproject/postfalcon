// A channel's posting schedule: weekly slots like Mon 09:00 and Fri 17:30, read in the team's
// timezone (instance setting "timezone", default UTC). This is the one place that turns a slot
// into a real instant, so daylight saving is handled once, on the server; the web app asks
// GET /api/v1/posting-slots instead of doing its own date math.

export const MAX_SLOTS_PER_CHANNEL = 70;
// How far ahead "next free slot" looks before giving up (a full schedule that long is a bug).
const QUEUE_HORIZON_DAYS = 120;
const DAY_MS = 24 * 60 * 60 * 1000;

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// Sorted by day then time, no repeats.
export function normalizeSchedule(slots) {
  const seen = new Set();
  const out = [];
  for (const s of slots ?? []) {
    const key = `${s.day} ${s.time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ day: s.day, time: s.time });
  }
  return out.sort((a, b) => a.day - b.day || a.time.localeCompare(b.time));
}

const formatters = new Map();
function formatterFor(tz) {
  if (!formatters.has(tz)) {
    formatters.set(
      tz,
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    );
  }
  return formatters.get(tz);
}

// The wall-clock reading of an instant in `tz`, as numbers.
function wallClock(ms, tz) {
  const parts = Object.fromEntries(formatterFor(tz).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { y: +parts.year, mo: +parts.month, d: +parts.day, h: +parts.hour, mi: +parts.minute, s: +parts.second };
}

// How far `tz` is ahead of UTC at that instant, in ms.
function offsetAt(ms, tz) {
  const w = wallClock(ms, tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000;
}

// The instant at which the clock in `tz` reads y-mo-d h:mi. At a spring-forward gap this lands
// just after the gap; at a fall-back repeat it picks the first of the two.
export function zonedInstant(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let ms = guess - offsetAt(guess, tz);
  const corrected = guess - offsetAt(ms, tz);
  if (corrected !== ms) ms = corrected;
  return ms;
}

// Every slot instant in [from, to), oldest first, as ms.
export function slotsBetween(schedule, tz, from, to) {
  const out = [];
  if (!schedule?.length || to <= from) return out;
  const start = wallClock(from - DAY_MS, tz);
  const end = wallClock(to + DAY_MS, tz);
  const last = Date.UTC(end.y, end.mo - 1, end.d);
  for (let day = Date.UTC(start.y, start.mo - 1, start.d); day <= last; day += DAY_MS) {
    const cal = new Date(day);
    const weekday = cal.getUTCDay();
    for (const slot of schedule) {
      if (slot.day !== weekday) continue;
      const [h, mi] = slot.time.split(':').map(Number);
      const at = zonedInstant(cal.getUTCFullYear(), cal.getUTCMonth() + 1, cal.getUTCDate(), h, mi, tz);
      if (at >= from && at < to) out.push(at);
    }
  }
  return out.sort((a, b) => a - b);
}

// The first slot after `from` that no post has taken (`taken` is a Set of ms), or null.
export function nextFreeSlot(schedule, tz, taken, from = Date.now()) {
  for (const at of slotsBetween(schedule, tz, from, from + QUEUE_HORIZON_DAYS * DAY_MS)) {
    if (at > from && !taken.has(at)) return at;
  }
  return null;
}

// The instants already used by a channel's waiting posts.
export async function takenSlots(db, socialAccountId) {
  const { rows } = await db.query(
    `SELECT scheduled_for FROM posts
     WHERE social_account_id = $1 AND status IN ('scheduled', 'posting') AND scheduled_for > now()`,
    [socialAccountId]
  );
  return new Set(rows.map((r) => new Date(r.scheduled_for).getTime()));
}
