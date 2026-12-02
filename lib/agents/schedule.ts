// An agent's schedule (openspec add-agents, spec agent-triggers "Schedule"):
// stored as a cron expression with a time zone and a task text
// (AgentTriggers.schedule). Setup offers daily, weekdays and weekly as
// presets that are written as cron expressions, and any cron expression.
// Client-safe: Setup and the agent's header use it.
import { parseCron } from "../automation-schedule";

export type ScheduleKind = "daily" | "weekdays" | "weekly" | "cron";
export type ScheduleParts = { kind: ScheduleKind; time: string; weekday: number; cron: string };
export const SCHEDULE_TASK_MAX = 4000;

const PRESET = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/;
const pad = (n: number) => String(n).padStart(2, "0");

// The preset a cron expression is, or "cron".
export function scheduleParts(cron: string): ScheduleParts {
  const m = PRESET.exec(cron.trim());
  if (m && Number(m[1]) < 60 && Number(m[2]) < 24) {
    const time = `${pad(Number(m[2]))}:${pad(Number(m[1]))}`;
    if (m[3] === "*") return { kind: "daily", time, weekday: 1, cron };
    if (m[3] === "1-5") return { kind: "weekdays", time, weekday: 1, cron };
    return { kind: "weekly", time, weekday: Number(m[3]), cron };
  }
  return { kind: "cron", time: "08:00", weekday: 1, cron };
}

// The cron expression of a preset (weekday 0 = Sunday … 6 = Saturday).
export function scheduleCron(parts: Pick<ScheduleParts, "kind" | "time" | "weekday" | "cron">): string {
  if (parts.kind === "cron") return parts.cron.trim().replace(/\s+/g, " ");
  const [h, m] = (/^\d{1,2}:\d{2}$/.test(parts.time) ? parts.time : "08:00").split(":").map(Number);
  const day = parts.kind === "daily" ? "*" : parts.kind === "weekdays" ? "1-5" : String(Math.min(6, Math.max(0, parts.weekday)));
  return `${m} ${h} * * ${day}`;
}

export function validTimeZone(zone: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return !!zone;
  } catch {
    return false;
  }
}

// Why a schedule cannot be saved (German, with the English text in
// lib/i18n-errors.ts), or null.
export function scheduleProblem(schedule: { cron: string; tz: string; task: string }): string | null {
  if (!parseCron(schedule.cron)) return "Der Zeitplan ist kein gültiger Cron-Ausdruck (Minute Stunde Tag Monat Wochentag).";
  if (!validTimeZone(schedule.tz)) return "Unbekannte Zeitzone.";
  if (!schedule.task.trim()) return "Gib dem Zeitplan eine Aufgabe.";
  return null;
}

type Tr = (de: string, en: string) => string;
// The name of a weekday (0 = Sunday) in the locale; 29 November 2026 is a Sunday.
export const weekdayName = (day: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 10, 29 + (((day % 7) + 7) % 7))));

// "Weekdays at 08:00 (Europe/Berlin)" – for the header and Setup.
export function describeSchedule(schedule: { cron: string; tz: string }, t: Tr, locale = "en"): string {
  const p = scheduleParts(schedule.cron);
  const day = weekdayName(p.weekday, locale);
  const when =
    p.kind === "daily"
      ? t(`Täglich um ${p.time}`, `Daily at ${p.time}`)
      : p.kind === "weekdays"
        ? t(`Werktags um ${p.time}`, `Weekdays at ${p.time}`)
        : p.kind === "weekly"
          ? t(`Jeden ${day} um ${p.time}`, `Every ${day} at ${p.time}`)
          : `Cron ${schedule.cron}`;
  return `${when} (${schedule.tz})`;
}
