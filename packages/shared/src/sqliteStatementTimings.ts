// What the main-thread SQLite connection did in one window. The event loop stall monitor reads
// this when it records a stall, so the record says which statement ran long and under which span.
// Reader and checkpoint workers never block the loop and are not counted.

// The slowest common statement (COMMIT) takes well under half a millisecond, so 5 ms is over ten
// times that: only contention and disk stalls pass. Faster statements are counted, not kept.
export const SLOW_STATEMENT_MS = 5;

const LABEL_SQL_PREFIX_LENGTH = 4096;
const IDENTIFIER_LENGTH = 64;

/** The span a statement ran under: the nearest application span above the SQL client's own. */
export interface StatementOwner {
  readonly name: string;
  readonly traceId?: string;
  readonly spanId?: string;
}

export interface SlowestStatement {
  /** Statement kind and table, such as `INSERT orchestration_events`. Never a value or a path. */
  readonly label: string;
  readonly durationMs: number;
  readonly span: string | undefined;
  readonly traceId: string | undefined;
  readonly spanId: string | undefined;
}

export interface StatementTimings {
  /** Statements executed on the main connection in the window. */
  readonly statements: number;
  /** Time spent inside them, which the loop could not use for anything else. */
  readonly statementMs: number;
  readonly slowest: SlowestStatement | undefined;
}

const IDENTIFIER = String.raw`(?:[A-Za-z_][A-Za-z0-9_]*\.)?["'\x60\[]?([A-Za-z_][A-Za-z0-9_]{0,${IDENTIFIER_LENGTH - 1}})`;
const INTO_TABLE = new RegExp(String.raw`\bINTO\s+${IDENTIFIER}`, "i");
const FROM_TABLE = new RegExp(String.raw`\bFROM\s+${IDENTIFIER}`, "i");
const UPDATE_TABLE = new RegExp(String.raw`^\s*UPDATE(?:\s+OR\s+[A-Za-z]+)?\s+${IDENTIFIER}`, "i");
const ANY_TABLE = new RegExp(String.raw`\b(?:FROM|INTO|UPDATE)\s+${IDENTIFIER}`, "i");
const PRAGMA_NAME = /^\s*PRAGMA\s+(?:[A-Za-z_][A-Za-z0-9_]*\.)?([A-Za-z_][A-Za-z0-9_]{0,63})/i;
const DEFINITION = new RegExp(
  String.raw`^\s*(CREATE|DROP|ALTER)\s+(?:UNIQUE\s+)?(?:TEMP(?:ORARY)?\s+)?(?:VIRTUAL\s+)?(TABLE|INDEX|VIEW|TRIGGER)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?${IDENTIFIER}`,
  "i",
);
const BEGIN = /^\s*BEGIN(?:\s+(IMMEDIATE|EXCLUSIVE|DEFERRED))?\b/i;
// Leading `--` and `/* */` comments, and every single-quoted string literal (an unclosed one runs
// to the end), so neither a comment nor a literal value can supply the kind or the table name.
const LEADING_COMMENTS = /^(?:\s*(?:--[^\n]*(?:\n|$)|\/\*[\s\S]*?(?:\*\/|$)))+/;
const STRING_LITERAL = /'(?:[^']|'')*'?/g;
const KEYWORD =
  /^\s*(COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|INSERT|REPLACE|UPDATE|DELETE|SELECT|WITH|PRAGMA|CREATE|DROP|ALTER|ANALYZE|VACUUM|REINDEX|ATTACH|DETACH)\b/i;

// A statement's kind and the table or PRAGMA it names. Values are bound parameters, never SQL
// text, and identifiers are cut to word characters, so a label carries no user data.
export const statementLabel = (sql: string): string => {
  const prefix = sql.length > LABEL_SQL_PREFIX_LENGTH ? sql.slice(0, LABEL_SQL_PREFIX_LENGTH) : sql;
  const text = prefix.replace(LEADING_COMMENTS, "").replace(STRING_LITERAL, "''");
  const begin = BEGIN.exec(text);
  if (begin !== null) return begin[1] === undefined ? "BEGIN" : `BEGIN ${begin[1].toUpperCase()}`;
  const keyword = KEYWORD.exec(text)?.[1]?.toUpperCase();
  if (keyword === undefined) return "OTHER";
  const table = (pattern: RegExp) => pattern.exec(text)?.[1];
  const named = (name: string | undefined) => (name === undefined ? keyword : `${keyword} ${name}`);
  switch (keyword) {
    case "INSERT":
    case "REPLACE":
      return named(table(INTO_TABLE));
    case "UPDATE":
      return named(table(UPDATE_TABLE));
    case "DELETE":
    case "SELECT":
      return named(table(FROM_TABLE));
    case "WITH":
      return named(table(ANY_TABLE));
    case "PRAGMA":
      return named(table(PRAGMA_NAME));
    case "CREATE":
    case "DROP":
    case "ALTER": {
      const definition = DEFINITION.exec(text);
      return definition?.[3] === undefined
        ? keyword
        : `${keyword} ${definition[2]!.toUpperCase()} ${definition[3]}`;
    }
    default:
      return keyword;
  }
};

interface Slowest {
  readonly sql: string;
  readonly durationMs: number;
  readonly owner: StatementOwner | undefined;
}

let statements = 0;
let statementMs = 0;
let slowest: Slowest | undefined;

// Counts a finished statement; true means it is the window's slowest so far and the caller should
// pass its SQL and owner to `keepSlowest`. The SQL is classified only when a window is read.
export const noteStatement = (durationMs: number): boolean => {
  statements++;
  statementMs += durationMs;
  return (
    durationMs >= SLOW_STATEMENT_MS && (slowest === undefined || durationMs > slowest.durationMs)
  );
};

export const keepSlowest = (
  sql: string,
  durationMs: number,
  owner: StatementOwner | undefined,
): void => {
  slowest = { sql, durationMs, owner };
};

/** Returns what ran since the previous call and starts a new window, like the stall histogram. */
export const takeStatementTimings = (): StatementTimings => {
  const window: StatementTimings = {
    statements,
    statementMs,
    slowest:
      slowest === undefined
        ? undefined
        : {
            label: statementLabel(slowest.sql),
            durationMs: slowest.durationMs,
            span: slowest.owner?.name,
            traceId: slowest.owner?.traceId,
            spanId: slowest.owner?.spanId,
          },
  };
  statements = 0;
  statementMs = 0;
  slowest = undefined;
  return window;
};
