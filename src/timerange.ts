import { z } from "zod";

// One time-range input for every time-based tool: a specific day, any
// from/to range, or "last N days/hours". All times are UTC.

export const timeRangeSchema = {
  from: z.string().max(30).optional().describe('Start, UTC date or datetime, e.g. "2026-10-01" or "2026-10-01T12:00"'),
  to: z.string().max(30).optional().describe('End, UTC date or datetime (a date means the end of that day). Default: now. For one specific day give the same date in from and to.'),
  days: z.number().min(0.01).max(3650).optional().describe("Shortcut: the last N days (ignored if from is given)"),
  hours: z.number().min(0.01).max(87600).optional().describe("Shortcut: the last N hours (ignored if from or days is given)"),
};

export type TimeRangeInput = { from?: string; to?: string; days?: number; hours?: number };
export type TimeRange = { from: Date; to: Date; label: string };

export class UserError extends Error {}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parse(s: string, endOfDay: boolean): Date {
  const t = s.trim();
  if (t.toLowerCase() === "now") return new Date();
  if (t.toLowerCase() === "today") return endOfDay ? new Date() : new Date(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
  if (t.toLowerCase() === "yesterday") {
    const d = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
    return new Date(d + (endOfDay ? "T23:59:59.999Z" : "T00:00:00Z"));
  }
  if (DATE_ONLY.test(t)) {
    const d = new Date(t + (endOfDay ? "T23:59:59.999Z" : "T00:00:00Z"));
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== t) throw new UserError(`"${s}" is not a valid date. Use YYYY-MM-DD.`);
    return d;
  }
  const withZone = /[zZ]|[+-]\d{2}:?\d{2}$/.test(t) ? t : t + "Z";
  const d = new Date(withZone);
  if (Number.isNaN(d.getTime())) throw new UserError(`Could not read the date "${s}". Use YYYY-MM-DD or YYYY-MM-DDTHH:MM (UTC).`);
  return d;
}

const fmt = (d: Date) => d.toISOString().replace("T", " ").slice(0, 16) + " UTC";

/** Resolves the input; `defaultDays` when nothing is given, `maxDays` caps the span. */
export function resolveRange(i: TimeRangeInput, defaultDays: number, maxDays: number): TimeRange {
  const now = new Date();
  let from: Date;
  let to = i.to ? parse(i.to, true) : now;
  if (i.from) {
    from = parse(i.from, false);
    // "from: yesterday" alone means that whole day
    if (!i.to && ["yesterday"].includes(i.from.toLowerCase())) to = parse(i.from, true);
  } else if (i.days) from = new Date(to.getTime() - i.days * 86400_000);
  else if (i.hours) from = new Date(to.getTime() - i.hours * 3600_000);
  else from = new Date(to.getTime() - defaultDays * 86400_000);
  if (to > now) to = now;
  if (from >= to) throw new UserError(`The range is empty: ${fmt(from)} is not before ${fmt(to)}.`);
  const spanDays = (to.getTime() - from.getTime()) / 86400_000;
  if (spanDays > maxDays + 1e-9) throw new UserError(`The range is ${spanDays.toFixed(1)} days; at most ${maxDays} days here. Split it or narrow it.`);
  return { from, to, label: `${fmt(from)} to ${fmt(to)}` };
}
