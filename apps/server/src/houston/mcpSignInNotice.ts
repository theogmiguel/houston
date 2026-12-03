import { HOUSTON_MCP_SERVER_NAME_MAX_LENGTH } from "@houston-app/contracts/houston/mcpSignIn";

// Printable text only: a server picks its own name, and the name reaches the notice and the UI.
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const UNPRINTABLE_RUN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;
const WHITESPACE_RUN = /\s+/g;

/**
 * A provider reports a short error for a server it could not start; the notice shows it, so
 * it is bounded and stripped of control characters, which could otherwise rewrite the row.
 */
export const MAX_MCP_FAILURE_REASON_CHARS = 300;

/**
 * The server name when it is safe to put in a notice and an RPC: non-blank, no longer than the
 * contract bound, no control or format characters. Anything else is not announced, because a
 * trimmed or rewritten name would sign in a different server than the one that asked.
 */
export function mcpSignInServerName(name: string): string | undefined {
  if (name.trim() !== name || name.length === 0) return undefined;
  if (name.length > HOUSTON_MCP_SERVER_NAME_MAX_LENGTH) return undefined;
  if (UNPRINTABLE.test(name)) return undefined;
  return name;
}

/** A bounded, printable reason for a startup failure; a provider's own text is untrusted. */
export function mcpFailureReason(raw: string): string {
  const clean = raw.replace(UNPRINTABLE_RUN, " ").replace(WHITESPACE_RUN, " ").trim();
  if (clean.length === 0) return "The server reported no reason.";
  return clean.length > MAX_MCP_FAILURE_REASON_CHARS
    ? `${clean.slice(0, MAX_MCP_FAILURE_REASON_CHARS)}…`
    : clean;
}

/** Notice wording shared by every provider that offers a sign-in. */
export function mcpSignInNoticeText(server: string, agent: string) {
  return {
    title: `MCP server ${server} needs a sign-in`,
    message: `The ${server} MCP server needs a sign-in before ${agent} can use it.`,
  };
}

/** One startup failure per server: the provider's reason, bounded before it reaches the thread. */
export function mcpStartupFailureText(server: string, reason: string) {
  const bounded = mcpFailureReason(reason);
  return {
    title: `MCP server ${server} failed to start`,
    message: `The ${server} MCP server failed to start: ${bounded}`,
    reason: bounded,
  };
}

/**
 * One notice per thread per server for as long as a provider session runs. A second status
 * update for the same pair is dropped, so a flapping server cannot flood the timeline.
 */
export class McpServerNoticeLedger {
  readonly #seen = new Set<string>();

  claim(threadId: string, server: string): boolean {
    const key = `${threadId}\u0000${server}`;
    if (this.#seen.has(key)) return false;
    this.#seen.add(key);
    return true;
  }
}
