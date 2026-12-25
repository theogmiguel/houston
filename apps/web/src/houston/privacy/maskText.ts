/**
 * Display-only masking of personal data. The functions here never see stored data: callers pass
 * the string that is about to be drawn and draw what comes back.
 */

export const EMAIL_MARKER = "‹e-mail›";
export const ACCOUNT_MARKER = "‹account›";
export const TOKEN_MARKER = "‹token›";
export const HOME_MARKER = "~";

/** One replaced stretch: `[start, end)` of the original text became `replacement`. */
export interface MaskSpan {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

export interface MaskIdentity {
  /** Logins and names that become `‹account›` when they appear as a whole word. */
  readonly accountNames: ReadonlyArray<string>;
}

export interface TextMasker {
  readonly spans: (text: string) => ReadonlyArray<MaskSpan>;
  readonly mask: (text: string) => string;
}

// Shorter names ("al", "me") would hit ordinary words everywhere.
const MIN_ACCOUNT_NAME_LENGTH = 3;

// Bounds the memo so a long session never holds every string it has drawn: 20k strings of
// typical row or paragraph size stay under ~10 MB.
const MEMO_MAX_ENTRIES = 20_000;
const MEMO_MAX_TEXT_LENGTH = 200_000;

const TOKEN_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bsk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{16,}/g,
  /\bxox[bpas]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  // The secret after `token=`, `api_key: "` or `Bearer `; the label stays readable.
  /(?<=\b(?:access_token|auth_token|token|api[_-]?key|secret|key|password)\s*[=:]\s*["']?)[A-Za-z0-9+/_.\-]{20,}={0,2}/gi,
  /(?<=\bBearer\s+)[A-Za-z0-9+/_.\-]{20,}={0,2}/g,
];

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// `git@host:owner/repo` is a remote address, not an e-mail.
const REMOTE_USER_LOCAL_PARTS = new Set(["git", "ssh", "hg"]);

// The home directory prefix only; the rest of the path stays readable.
const HOME_PATTERNS: ReadonlyArray<RegExp> = [
  /(?<![\w.~-])\/(?:var\/home|home|Users)\/[^/\s"'`<>()[\]{}:,;|\\]+/g,
  /(?<![\w.~-])\/mnt\/[a-z]\/Users\/[^/\s"'`<>()[\]{}:,;|\\]+/g,
  /(?<![\w.~-])\/root(?![\w.-])/g,
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`<>()[\]{}:,;|*?]+/g,
];

const HOME_USER_PATTERN =
  /^(?:\/var\/home\/|\/home\/|\/Users\/|\/mnt\/[a-z]\/Users\/|[A-Za-z]:[\\/]+Users[\\/]+)([^/\\]+)/;

/** The user name inside a home directory path, for learning the OS account from a known path. */
export function homeUserNameFromPath(path: string): string | null {
  return HOME_USER_PATTERN.exec(path)?.[1] ?? null;
}

const REGEXP_SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\]/g;

function escapeRegExp(value: string): string {
  return value.replace(REGEXP_SPECIAL_CHARACTERS, "\\$&");
}

function accountPattern(names: ReadonlyArray<string>): RegExp | null {
  if (names.length === 0) return null;
  const sorted = names.toSorted((a, b) => b.length - a.length);
  return new RegExp(`(?<![\\w.-])(?:${sorted.map(escapeRegExp).join("|")})(?![\\w-])`, "gi");
}

function usableAccountNames(names: ReadonlyArray<string>): ReadonlyArray<string> {
  return [
    ...new Set(names.map((name) => name.trim()).filter((n) => n.length >= MIN_ACCOUNT_NAME_LENGTH)),
  ];
}

interface Candidate {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
  /** Lower wins when two candidates overlap; ties go to the longer stretch. */
  readonly priority: number;
}

function collect(
  text: string,
  pattern: RegExp,
  priority: number,
  replacementFor: (match: RegExpExecArray) => string | null,
  into: Candidate[],
): void {
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const replacement = replacementFor(match);
    if (match[0].length === 0) pattern.lastIndex += 1;
    else if (replacement !== null) {
      into.push({
        start: match.index,
        end: match.index + match[0].length,
        replacement,
        priority,
      });
    }
  }
}

function beats(candidate: Candidate, other: Candidate): boolean {
  return (
    candidate.priority < other.priority ||
    (candidate.priority === other.priority &&
      candidate.end - candidate.start > other.end - other.start)
  );
}

function resolveOverlaps(candidates: Candidate[]): ReadonlyArray<MaskSpan> {
  candidates.sort((a, b) => a.start - b.start || a.priority - b.priority || b.end - a.end);
  const kept: Candidate[] = [];
  for (const candidate of candidates) {
    let accepted = true;
    for (let last = kept.at(-1); last !== undefined && last.end > candidate.start;) {
      if (!beats(candidate, last)) {
        accepted = false;
        break;
      }
      kept.pop();
      last = kept.at(-1);
    }
    if (accepted) kept.push(candidate);
  }
  return kept;
}

export function applyMaskSpans(text: string, spans: ReadonlyArray<MaskSpan>): string {
  if (spans.length === 0) return text;
  let out = "";
  let cursor = 0;
  for (const span of spans) {
    out += text.slice(cursor, span.start) + span.replacement;
    cursor = span.end;
  }
  return out + text.slice(cursor);
}

const NO_SPANS: ReadonlyArray<MaskSpan> = [];

/** Builds a masker for one identity. Results are memoized per exact input string. */
export function createTextMasker(identity: MaskIdentity): TextMasker {
  const names = usableAccountNames(identity.accountNames);
  // A known e-mail address is an account; any other address is just an e-mail.
  const knownEmails = accountPattern(names.filter((name) => name.includes("@")));
  const accounts = accountPattern(names.filter((name) => !name.includes("@")));
  const memo = new Map<string, ReadonlyArray<MaskSpan>>();

  const compute = (text: string): ReadonlyArray<MaskSpan> => {
    const candidates: Candidate[] = [];
    for (const pattern of TOKEN_PATTERNS) {
      collect(text, pattern, 0, () => TOKEN_MARKER, candidates);
    }
    if (text.includes("@")) {
      if (knownEmails !== null) collect(text, knownEmails, 1, () => ACCOUNT_MARKER, candidates);
      collect(
        text,
        EMAIL_PATTERN,
        2,
        (match) => {
          const local = match[0].slice(0, match[0].indexOf("@")).toLowerCase();
          return REMOTE_USER_LOCAL_PARTS.has(local) ? null : EMAIL_MARKER;
        },
        candidates,
      );
    }
    for (const pattern of HOME_PATTERNS) {
      collect(text, pattern, 3, () => HOME_MARKER, candidates);
    }
    if (accounts !== null) collect(text, accounts, 4, () => ACCOUNT_MARKER, candidates);
    return candidates.length === 0 ? NO_SPANS : resolveOverlaps(candidates);
  };

  const spans = (text: string): ReadonlyArray<MaskSpan> => {
    if (text.length < 3) return NO_SPANS;
    if (text.length > MEMO_MAX_TEXT_LENGTH) return compute(text);
    const cached = memo.get(text);
    if (cached !== undefined) return cached;
    const computed = compute(text);
    if (memo.size >= MEMO_MAX_ENTRIES) memo.clear();
    memo.set(text, computed);
    return computed;
  };

  return { spans, mask: (text) => applyMaskSpans(text, spans(text)) };
}

/**
 * Maps an offset in the masked text back to the original. An offset inside a replacement snaps
 * to the edge of the stretch it replaced that keeps the whole value, so a partial selection of
 * a marker yields the entire original value instead of a fragment of it.
 */
export function originalOffset(
  spans: ReadonlyArray<MaskSpan>,
  maskedOffset: number,
  edge: "start" | "end",
): number {
  let shift = 0;
  for (const span of spans) {
    const maskedStart = span.start + shift;
    const maskedEnd = maskedStart + span.replacement.length;
    if (maskedOffset <= maskedStart) break;
    if (maskedOffset < maskedEnd || (maskedOffset === maskedEnd && edge === "end")) {
      return edge === "start" ? span.start : span.end;
    }
    shift += span.replacement.length - (span.end - span.start);
  }
  return maskedOffset - shift;
}
