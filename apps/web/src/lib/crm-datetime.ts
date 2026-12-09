/** The timezone announced by CRM date/time fields and reporting views. */
export const CRM_TIME_ZONE = "Europe/Paris" as const;

export type CrmDateTimePrecision = "minute" | "second" | "millisecond";
export type CrmDateTimeErrorCode = "INVALID_LOCAL_DATETIME" | "NONEXISTENT_LOCAL_TIME" | "AMBIGUOUS_LOCAL_TIME";
export type CrmDateTimeParseResult =
  | { value: string | null; error: null; code: null }
  | { value: null; error: string; code: CrmDateTimeErrorCode };

type CalendarParts = { year: number; month: number; day: number; hour: number; minute: number; second: number; millisecond: number };

const parisFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: CRM_TIME_ZONE,
  calendar: "gregory",
  numberingSystem: "latn",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
});
const localPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
const instantPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/i;

/** Date.UTC treats years 0–99 specially; explicit UTC setters do not. */
function calendarAsUtc(parts: CalendarParts) {
  const date = new Date(0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  date.setUTCHours(parts.hour, parts.minute, parts.second, parts.millisecond);
  return date.getTime();
}

function readParts(match: RegExpMatchArray): CalendarParts {
  return {
    year: Number(match[1]), month: Number(match[2]), day: Number(match[3]),
    hour: Number(match[4]), minute: Number(match[5]), second: Number(match[6] ?? 0),
    millisecond: Number((match[7] ?? "").padEnd(3, "0"))
  };
}

function validCalendar(parts: CalendarParts) {
  if (parts.year < 1 || parts.year > 9999 || parts.month < 1 || parts.month > 12 || parts.day < 1 || parts.day > 31
    || parts.hour > 23 || parts.minute > 59 || parts.second > 59) return false;
  const date = new Date(calendarAsUtc(parts));
  return date.getUTCFullYear() === parts.year && date.getUTCMonth() + 1 === parts.month && date.getUTCDate() === parts.day;
}

function partsInParis(timestamp: number): CalendarParts {
  const parts = Object.fromEntries(parisFormatter.formatToParts(new Date(timestamp)).map(part => [part.type, part.value]));
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second),
    millisecond: new Date(timestamp).getUTCMilliseconds()
  };
}

function equalCalendar(first: CalendarParts, second: CalendarParts) {
  return first.year === second.year && first.month === second.month && first.day === second.day
    && first.hour === second.hour && first.minute === second.minute && first.second === second.second
    && first.millisecond === second.millisecond;
}

/**
 * Format a timezone-qualified instant as a Paris datetime-local input value.
 * Invalid or timezone-less values return an empty field rather than being
 * interpreted in the browser's timezone. Precision defaults to minutes, matching
 * the native input's default step; choose seconds/milliseconds when needed.
 */
export function formatCrmDateTimeInput(value: string | null | undefined, precision: CrmDateTimePrecision = "minute"): string {
  if (!value) return "";
  const match = value.match(instantPattern);
  if (!match || !validCalendar(readParts(match))) return "";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "";
  const parts = partsInParis(timestamp);
  if (parts.year < 1 || parts.year > 9999) return "";
  const pad = (number: number, width = 2) => String(number).padStart(width, "0");
  const minute = `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
  if (precision === "minute") return minute;
  const second = `${minute}:${pad(parts.second)}`;
  return precision === "second" ? second : `${second}.${pad(parts.millisecond, 3)}`;
}

/**
 * Parse a datetime-local value as Paris wall time, independent of the browser.
 * Blank clears an optional field. Calendar-invalid values, skipped spring times
 * and repeated autumn times are rejected explicitly, never silently shifted.
 * Preserve an existing ISO instant when a field is untouched: formatting a
 * repeated autumn hour cannot encode which of its two instants was stored.
 */
export function parseCrmDateTimeInput(value: string): CrmDateTimeParseResult {
  const text = value.trim();
  if (!text) return { value: null, error: null, code: null };
  const match = text.match(localPattern);
  if (!match || !validCalendar(readParts(match))) {
    return { value: null, error: "Saisissez une date et une heure valides.", code: "INVALID_LOCAL_DATETIME" };
  }
  const requested = readParts(match);
  const wallTimestamp = calendarAsUtc(requested);
  const offsets = new Set<number>();
  // Paris's two offsets surrounding a DST transition occur within this window.
  // Sampling each side identifies both instead of choosing an implicit fold.
  for (let hours = -36; hours <= 36; hours += 6) {
    const sample = wallTimestamp + hours * 3_600_000;
    offsets.add(calendarAsUtc(partsInParis(sample)) - sample);
  }
  const matches = [...offsets]
    .map(offset => wallTimestamp - offset)
    .filter(timestamp => equalCalendar(partsInParis(timestamp), requested));
  if (!matches.length) {
    return { value: null, error: "Cette heure n’existe pas dans le fuseau Europe/Paris lors du changement d’heure.", code: "NONEXISTENT_LOCAL_TIME" };
  }
  if (matches.length > 1) {
    return { value: null, error: "Cette heure existe deux fois dans le fuseau Europe/Paris lors du changement d’heure. Choisissez un horaire non ambigu.", code: "AMBIGUOUS_LOCAL_TIME" };
  }
  return { value: new Date(matches[0]).toISOString(), error: null, code: null };
}
