import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { HoustonRuleFileScope } from "@houston-app/contracts";

export interface AgentToolsEnvironment {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly environment: NodeJS.ProcessEnv;
}

/**
 * Provider configuration files hold only settings, but `~/.claude.json` also carries project
 * history and can grow into megabytes. Past this bound the read is refused and reported rather
 * than spending the page's whole budget on one file.
 */
export const MAX_CONFIG_BYTES = 8 * 1024 * 1024;

/** One row per entry: a runaway config must not turn the page into an unbounded list. */
export const MAX_NATIVE_SERVERS = 512;

/** A rules directory is scanned until this many files, so a symlinked tree cannot stall the page. */
export const MAX_RULE_FILES = 256;

/** Plugin counts are cheap but not free; the cap keeps a large marketplace from dominating a reply. */
export const MAX_PLUGINS = 512;
export const MAX_PLUGIN_SCAN_ENTRIES = 4_096;

export type BoundedFile =
  | { readonly kind: "missing" }
  | { readonly kind: "not-file" }
  | { readonly kind: "too-large"; readonly sizeBytes: number }
  | { readonly kind: "text"; readonly text: string };

/** Parses a JSON document into an unknown shape; a malformed document yields `none`. */
export const decodeJsonUnknown = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export function recordKeys(value: unknown): string[] {
  return isRecord(value) ? Object.keys(value) : [];
}

export function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function expandHome(home: string, value: string): string {
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) return `${home}${value.slice(1)}`;
  return value;
}

/** The user's own Codex home: CODEX_HOME when absolute, otherwise `~/.codex`. */
export function resolveCodexHome(environment: AgentToolsEnvironment): string {
  const configured = nonEmpty(environment.environment.CODEX_HOME);
  return configured !== undefined && environment.path.isAbsolute(configured)
    ? environment.path.resolve(configured)
    : environment.path.join(environment.home, ".codex");
}

/** Reads a file only when it is a regular file of a bounded size. */
export const readBoundedFile = Effect.fn("AgentTools.readBoundedFile")(function* (
  environment: AgentToolsEnvironment,
  file: string,
  limit = MAX_CONFIG_BYTES,
): Effect.fn.Return<BoundedFile, never> {
  const info = yield* environment.fs.stat(file).pipe(Effect.option);
  if (Option.isNone(info)) return { kind: "missing" } as const;
  if (info.value.type !== "File") return { kind: "not-file" } as const;
  const sizeBytes = Number(info.value.size);
  if (sizeBytes > limit) return { kind: "too-large", sizeBytes } as const;
  const text = yield* environment.fs.readFileString(file).pipe(Effect.option);
  if (Option.isNone(text)) return { kind: "missing" } as const;
  return { kind: "text", text: text.value } as const;
});

export interface RuleFileState {
  readonly scope: HoustonRuleFileScope;
  readonly path: string;
  readonly exists: boolean;
  readonly sizeBytes: number | null;
}

export const statRuleFile = Effect.fn("AgentTools.statRuleFile")(function* (
  environment: AgentToolsEnvironment,
  scope: HoustonRuleFileScope,
  file: string,
): Effect.fn.Return<RuleFileState, never> {
  const info = yield* environment.fs.stat(file).pipe(Effect.option);
  if (Option.isNone(info) || info.value.type !== "File") {
    return { scope, path: file, exists: false, sizeBytes: null };
  }
  return { scope, path: file, exists: true, sizeBytes: Number(info.value.size) };
});
