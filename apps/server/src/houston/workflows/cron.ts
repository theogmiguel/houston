// Five-field cron expressions: parsing, and the next time one fires in a time zone. A time that
// falls in an hour the clocks skip does not fire that day, and one in an hour they repeat fires
// once, the first time it comes.

const DIGITS = /^\d+$/;
const WHITESPACE = /\s+/;

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day-of-month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day-of-week", min: 0, max: 7 },
] as const;

const MONTH_NAMES = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const WEEKDAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export interface Cron {
  /** The expression as it was given, trimmed and with its spaces collapsed. */
  readonly expression: string;
  readonly minutes: ReadonlyArray<number>;
  readonly hours: ReadonlyArray<number>;
  readonly daysOfMonth: ReadonlySet<number>;
  readonly months: ReadonlySet<number>;
  /** 0 is Sunday; 7 is read as Sunday too. */
  readonly daysOfWeek: ReadonlySet<number>;
  // Whether a day field starts with a star: if either does both must match, otherwise either may.
  readonly anyDayOfMonth: boolean;
  readonly anyDayOfWeek: boolean;
}

const bad = (
  expression: string,
  field: (typeof FIELDS)[number],
  part: string,
  why: string,
): never => {
  throw new Error(
    `cron("${expression}") has ${why} in its ${field.name} field: "${part}". That field takes ${field.min}-${field.max}, "*", a list "1,5", a range "1-5" and a step "*/15" or "1-30/5"${field.name === "month" ? ", or month names such as jan" : field.name === "day-of-week" ? ", or day names such as mon" : ""}.`,
  );
};

const parseField = (expression: string, index: number, text: string): Set<number> => {
  const field = FIELDS[index]!;
  const names = index === 3 ? MONTH_NAMES : index === 4 ? WEEKDAY_NAMES : undefined;
  const offset = index === 3 ? 1 : 0;
  const number = (part: string, value: string): number => {
    const named = names?.indexOf(value.toLowerCase());
    if (named !== undefined && named >= 0) return named + offset;
    if (!DIGITS.test(value))
      return bad(expression, field, part, `${JSON.stringify(value)}, which is not a number,`);
    const parsed = Number(value);
    if (parsed < field.min || parsed > field.max) {
      return bad(expression, field, part, `${parsed}, which is out of range,`);
    }
    return parsed;
  };
  const values = new Set<number>();
  for (const part of text.split(",")) {
    if (part === "") return bad(expression, field, text, "an empty entry");
    const [range = "", step, ...extra] = part.split("/");
    if (extra.length > 0) return bad(expression, field, part, "more than one step");
    let stepBy = 1;
    if (step !== undefined) {
      if (!DIGITS.test(step) || Number(step) < 1) {
        return bad(
          expression,
          field,
          part,
          `a step of "${step}", which is not a whole number above 0,`,
        );
      }
      stepBy = Number(step);
    }
    let from: number;
    let to: number;
    if (range === "*") {
      from = field.min;
      to = index === 4 ? 6 : field.max;
    } else if (range.includes("-")) {
      const [low, high, ...more] = range.split("-");
      if (more.length > 0 || low === undefined || high === undefined) {
        return bad(expression, field, part, "a range that is not two ends");
      }
      from = number(part, low);
      to = number(part, high);
      if (from > to)
        return bad(expression, field, part, `a range that runs backwards (${from} to ${to})`);
    } else {
      from = number(part, range);
      // `N/step` runs from N to the end of the field, as `*/step` does: for a day of the week that
      // is Saturday, since 7 only spells Sunday and a step from the start of the week does not
      // reach it. A lone 7 is Sunday itself.
      to = step === undefined ? from : index === 4 ? Math.max(from, 6) : field.max;
    }
    for (let value = from; value <= to; value += stepBy)
      values.add(index === 4 && value === 7 ? 0 : value);
  }
  return values;
};

export const parseCron = (expression: string): Cron => {
  if (typeof expression !== "string") {
    throw new Error(`cron needs its expression as text, not ${typeof expression}.`);
  }
  const parts = expression.trim().split(WHITESPACE);
  if (parts.length !== 5 || parts[0] === "") {
    throw new Error(
      `cron("${expression}") has ${parts[0] === "" ? 0 : parts.length} fields; it takes 5: minute hour day-of-month month day-of-week, as in "30 9 * * 1-5".`,
    );
  }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  return {
    expression: parts.join(" "),
    minutes: [...parseField(expression, 0, minute)].toSorted((a, b) => a - b),
    hours: [...parseField(expression, 1, hour)].toSorted((a, b) => a - b),
    daysOfMonth: parseField(expression, 2, dayOfMonth),
    months: parseField(expression, 3, month),
    daysOfWeek: parseField(expression, 4, dayOfWeek),
    anyDayOfMonth: dayOfMonth.startsWith("*"),
    anyDayOfWeek: dayOfWeek.startsWith("*"),
  };
};

const DAY_MS = 86_400_000;

// Civil date arithmetic on whole days since 1970-01-01, so no Date object is needed.
const daysFromCivil = (year: number, month: number, day: number): number => {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
};

const civilFromDays = (days: number): { year: number; month: number; day: number } => {
  const z = days + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return { year: yoe + era * 400 + (month <= 2 ? 1 : 0), month, day };
};

const weekdayOfDays = (days: number): number => (((days + 4) % 7) + 7) % 7;

const formatters = new Map<string, Intl.DateTimeFormat>();
const formatterFor = (timeZone: string): Intl.DateTimeFormat => {
  const kept = formatters.get(timeZone);
  if (kept !== undefined) return kept;
  const made = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  formatters.set(timeZone, made);
  return made;
};

/** The server's own time zone, the one `daily` reads its times in. */
export const serverTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Refuses a name that is not an IANA time zone, naming it. */
export const checkTimeZone = (what: string, timeZone: unknown): string => {
  if (typeof timeZone !== "string" || timeZone.trim() === "") {
    throw new Error(
      `${what}'s timezone is an IANA name such as "America/Sao_Paulo", not ${String(timeZone)}.`,
    );
  }
  try {
    formatterFor(timeZone);
  } catch {
    throw new Error(
      `${what}'s timezone "${timeZone}" is not a time zone this server knows. Use an IANA name such as "America/Sao_Paulo" or "UTC".`,
    );
  }
  return timeZone;
};

/** The wall clock of `timeZone` at `epochMs`, read as if it were UTC. */
const wallClockAsUtc = (timeZone: string, epochMs: number): number => {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(Math.floor(epochMs / 1000) * 1000)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return (
    daysFromCivil(parts.year!, parts.month!, parts.day!) * DAY_MS +
    (parts.hour! % 24) * 3_600_000 +
    parts.minute! * 60_000 +
    parts.second! * 1000
  );
};

const offsetAt = (timeZone: string, epochMs: number) =>
  wallClockAsUtc(timeZone, epochMs) - Math.floor(epochMs / 1000) * 1000;

/** The first instant at which `timeZone`'s clock reads this, or null when it never does (a skipped hour). */
const instantOf = (timeZone: string, localAsUtc: number): number | null => {
  const offsets = new Set([
    offsetAt(timeZone, localAsUtc - DAY_MS),
    offsetAt(timeZone, localAsUtc + DAY_MS),
  ]);
  let first: number | null = null;
  for (const offset of offsets) {
    const candidate = localAsUtc - offset;
    if (wallClockAsUtc(timeZone, candidate) !== localAsUtc) continue;
    if (first === null || candidate < first) first = candidate;
  }
  return first;
};

// Vixie cron: when either day field starts with a star both must match, so "*/2" in one narrows
// the other; only when neither starts with a star does a day match either field.
const daysMatch = (cron: Cron, day: number, weekday: number): boolean => {
  const ofMonth = cron.daysOfMonth.has(day);
  const ofWeek = cron.daysOfWeek.has(weekday);
  if (cron.anyDayOfMonth || cron.anyDayOfWeek) return ofMonth && ofWeek;
  return ofMonth || ofWeek;
};

/** Eight years of days: far enough for "29 feb" through a century year, short enough to end. */
const SEARCH_DAYS = 366 * 8;

/** The first time after `afterMs` the expression fires in `timeZone`, or null when it never does. */
export const nextCronAfter = (cron: Cron, timeZone: string, afterMs: number): number | null => {
  const local = wallClockAsUtc(timeZone, afterMs);
  const firstDay = Math.floor(local / DAY_MS);
  for (let offset = 0; offset <= SEARCH_DAYS; offset++) {
    const days = firstDay + offset;
    const { month, day } = civilFromDays(days);
    if (!cron.months.has(month) || !daysMatch(cron, day, weekdayOfDays(days))) continue;
    for (const hour of cron.hours) {
      for (const minute of cron.minutes) {
        const instant = instantOf(timeZone, days * DAY_MS + hour * 3_600_000 + minute * 60_000);
        if (instant !== null && instant > afterMs) return instant;
      }
    }
  }
  return null;
};
