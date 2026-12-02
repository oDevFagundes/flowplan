// When a scheduled automation is due (lib/automations.ts): the latest
// scheduled time that has passed, but not one from before the rule was set
// up. Missed runs (server down) are not made up one by one; the latest one
// runs once. Client-safe.
import { Temporal } from "./date-values";
import type { ScheduleTrigger } from "./database-settings-schema";

export type Slot = { key: string; date: string; at: number };

export function latestSlot(trigger: ScheduleTrigger, since: string, now: number): Slot | null {
  let zone: string;
  try {
    zone = Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(trigger.timeZone).timeZoneId;
  } catch {
    return null;
  }
  const sinceMs = Date.parse(since);
  if (!Number.isFinite(sinceMs) || sinceMs > now) return null;
  const local = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone).toPlainDate();
  const start = local(sinceMs),
    today = local(now);
  const [hour, minute] = trigger.time.split(":").map(Number);
  const at = (date: Temporal.PlainDate) => date.toPlainDateTime({ hour, minute }).toZonedDateTime(zone).epochMilliseconds;
  const n = trigger.interval || 1;
  // The k-th scheduled day after the start (k = 0: the first period).
  let day: (k: number) => Temporal.PlainDate;
  let k: number;
  if (trigger.freq === "daily") {
    day = (i) => start.add({ days: i * n });
    k = Math.floor(start.until(today, { largestUnit: "days" }).days / n);
  } else if (trigger.freq === "weekly") {
    const monday = start.subtract({ days: start.dayOfWeek - 1 });
    day = (i) => monday.add({ weeks: i * n, days: trigger.weekday - 1 });
    k = Math.floor(monday.until(today, { largestUnit: "days" }).days / 7 / n);
  } else {
    const first = start.with({ day: 1 });
    day = (i) => {
      const month = first.add({ months: i * n });
      return month.with({ day: Math.min(trigger.day, month.daysInMonth) });
    };
    k = Math.floor((today.year * 12 + today.month - (start.year * 12 + start.month)) / n);
  }
  // At most two steps back: the slot of this period may still be ahead.
  for (let i = k + 1; i >= Math.max(0, k - 2); i--) {
    const date = day(i),
      time = at(date);
    if (time > now) continue;
    if (time < sinceMs) return null;
    return { key: `${date.toString()}T${trigger.time}`, date: date.toString(), at: time };
  }
  return null;
}

// Cron expressions (agent schedules, lib/agents/schedule.ts): five fields –
// minute, hour, day of month, month, day of week (0 or 7 Sunday; names
// like MON and JAN too) – with *, lists, ranges and steps. When both the
// day of month and the day of week are restricted, either one matches (as
// in cron). null for an expression that is not one.
export type Cron = { minutes: number[]; hours: number[]; days: Set<number>; months: Set<number>; weekdays: Set<number>; anyDay: boolean; anyWeekday: boolean };
const CRON_NAMES: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function cronField(text: string, min: number, max: number): number[] | null {
  const out = new Set<number>();
  const num = (v: string) => {
    const n = /^\d+$/.test(v) ? Number(v) : CRON_NAMES[v.toLowerCase()];
    return n === undefined || n < min || n > max ? null : n;
  };
  for (const part of text.split(",")) {
    const m = /^(\*|[a-z0-9]+(?:-[a-z0-9]+)?)(?:\/(\d+))?$/i.exec(part);
    if (!m) return null;
    const step = m[2] ? Number(m[2]) : 1;
    if (step < 1) return null;
    let from = min,
      to = max;
    if (m[1] !== "*") {
      const [a, b] = m[1].split("-");
      const x = num(a),
        y = b === undefined ? (m[2] ? max : x) : num(b);
      if (x === null || y === null || y < x) return null;
      from = x;
      to = y;
    }
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}
export function parseCron(expression: string): Cron | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const minutes = cronField(fields[0], 0, 59),
    hours = cronField(fields[1], 0, 23),
    days = cronField(fields[2], 1, 31),
    months = cronField(fields[3], 1, 12),
    weekdays = cronField(fields[4], 0, 7);
  if (!minutes || !hours || !days || !months || !weekdays) return null;
  return {
    minutes,
    hours,
    days: new Set(days),
    months: new Set(months),
    weekdays: new Set(weekdays.map((d) => (d === 7 ? 0 : d))),
    anyDay: fields[2].startsWith("*"),
    anyWeekday: fields[4].startsWith("*"),
  };
}
// The latest time of a cron expression in the time zone that has passed and
// is not before `since` (ms) – like latestSlot(): missed times are not made
// up one by one, the latest runs once. Its key ("2026-12-02T08:00") is the
// dedupe key of that time. Looks back at most 400 days.
export function latestCronSlot(expression: string, timeZone: string, since: number, now: number): Slot | null {
  const cron = parseCron(expression);
  if (!cron || !Number.isFinite(since) || since > now) return null;
  let zone: string;
  try {
    zone = Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(timeZone).timeZoneId;
  } catch {
    return null;
  }
  const local = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone).toPlainDate();
  const first = local(since);
  let date = local(now);
  for (let i = 0; i < 400 && Temporal.PlainDate.compare(date, first) >= 0; i++, date = date.subtract({ days: 1 })) {
    if (!cron.months.has(date.month)) continue;
    const dayOk = cron.days.has(date.day),
      weekdayOk = cron.weekdays.has(date.dayOfWeek % 7);
    if (!(cron.anyDay && cron.anyWeekday ? true : cron.anyDay ? weekdayOk : cron.anyWeekday ? dayOk : dayOk || weekdayOk)) continue;
    for (let h = cron.hours.length - 1; h >= 0; h--)
      for (let m = cron.minutes.length - 1; m >= 0; m--) {
        const hour = cron.hours[h],
          minute = cron.minutes[m];
        const at = date.toPlainDateTime({ hour, minute }).toZonedDateTime(zone).epochMilliseconds;
        if (at > now) continue;
        if (at < since) return null;
        const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
        return { key: `${date.toString()}T${time}`, date: date.toString(), at };
      }
  }
  return null;
}
