// The composer's schedule picker: a date field, a time list in 5-minute steps and quick picks,
// in place of a native datetime-local (whose popup differs per browser and, in Chrome/Edge, shows
// only a Cancel button). Times are local "YYYY-MM-DD" / "HH:MM" strings.

export const SCHEDULE_STEP_MINUTES = 5;
export const QUICK_PICK_HOUR = 9;

const pad2 = (n: number) => String(n).padStart(2, '0');
export const toDateValue = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export const toTimeValue = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

export function timeLabel(value: string) {
  const [h, m] = value.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// The 5-minute grid, plus `extra` (an existing post's off-grid time) so editing never silently
// moves it.
export function timeOptions(extra?: string | null) {
  const values: string[] = [];
  for (let min = 0; min < 24 * 60; min += SCHEDULE_STEP_MINUTES) values.push(`${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`);
  if (extra && !values.includes(extra)) {
    values.push(extra);
    values.sort();
  }
  return values;
}

export function relativeTime(date: Date, now = Date.now()) {
  const minutes = Math.round((date.getTime() - now) / 60000);
  const rtf = new Intl.RelativeTimeFormat([], { numeric: 'auto' });
  if (Math.abs(minutes) < 60) return rtf.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 48) return rtf.format(hours, 'hour');
  return rtf.format(Math.round(hours / 24), 'day');
}

export type QuickPick = 'hour' | 'tomorrow' | 'monday';

export function quickPickDate(kind: QuickPick, from = new Date()) {
  const d = new Date(from);
  if (kind === 'hour') {
    d.setMinutes(d.getMinutes() + 60, 0, 0);
    d.setMinutes(Math.ceil(d.getMinutes() / SCHEDULE_STEP_MINUTES) * SCHEDULE_STEP_MINUTES);
    return d;
  }
  if (kind === 'tomorrow') d.setDate(d.getDate() + 1);
  else d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
  d.setHours(QUICK_PICK_HOUR, 0, 0, 0);
  return d;
}

// "Publishes Tue 9 Dec, 9:00 AM (in 3 days)." or the past-time warning.
export function scheduleSummary(date: string, time: string, now = Date.now()) {
  if (!date || !time) return null;
  const when = new Date(`${date}T${time}`);
  if (when.getTime() <= now) return { warning: true, text: 'That time has already passed. Pick a later one.' };
  const label = when.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  return { warning: false, text: `Publishes ${label} (${relativeTime(when, now)}).` };
}

// Why a post can't be moved to `when`, or null when it can. Shared by the calendar's drag and
// drop and its Reschedule card; the server refuses a past scheduled_for too.
export function moveProblem(when: Date, now = Date.now()) {
  if (Number.isNaN(when.getTime())) return 'Pick a date and time.';
  if (when.getTime() <= now) return "Can't move a post into the past.";
  return null;
}
