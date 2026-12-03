import type {
  HoustonAgentToolsLimit,
  HoustonAgentToolsNotice,
  HoustonAgentToolsProvider,
  HoustonAgentToolsRulesInput,
  HoustonAgentToolsRulesResult,
  HoustonProviderRuleFiles,
  HoustonRuleFile,
  HoustonRuleFileScope,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { type AgentToolsEnvironment, MAX_RULE_FILES, nonEmpty, statRuleFile } from "./support.ts";

type RuleBase = "home" | "xdgConfig" | "project";

interface RuleSpec {
  readonly scope: HoustonRuleFileScope;
  readonly base: RuleBase;
  readonly segments: readonly string[];
  /** A directory of instruction files rather than one file. */
  readonly directory?: boolean;
}

interface ProviderRuleSpec {
  readonly provider: HoustonAgentToolsProvider;
  readonly rules: readonly RuleSpec[];
  /** Names the provider's own instruction channel when it is not a file Houston can read. */
  readonly note?: string;
}

const HOME: RuleBase = "home";
const XDG: RuleBase = "xdgConfig";
const PROJECT: RuleBase = "project";

const user = (...segments: string[]): RuleSpec => ({
  scope: "user",
  base: HOME,
  segments,
});
const project = (...segments: string[]): RuleSpec => ({
  scope: "project",
  base: PROJECT,
  segments,
});
const userDirectory = (...segments: string[]): RuleSpec => ({
  scope: "user",
  base: HOME,
  segments,
  directory: true,
});
const projectDirectory = (...segments: string[]): RuleSpec => ({
  scope: "project",
  base: PROJECT,
  segments,
  directory: true,
});

/**
 * What each shipped provider reads by convention. Providers whose instructions do not live in a
 * file Houston can see are listed with no rules and a note, so the page never implies it read one.
 */
const PROVIDER_RULES: readonly ProviderRuleSpec[] = [
  {
    provider: "claudeAgent",
    rules: [user(".claude", "CLAUDE.md"), project("CLAUDE.md"), project(".claude", "CLAUDE.md")],
  },
  {
    provider: "codex",
    rules: [user(".codex", "AGENTS.md"), project("AGENTS.md"), project("AGENTS.override.md")],
  },
  {
    provider: "antigravity",
    rules: [
      user(".gemini", "AGENTS.md"),
      user(".gemini", "GEMINI.md"),
      project("AGENTS.md"),
      project("GEMINI.md"),
    ],
  },
  {
    provider: "cursor",
    rules: [projectDirectory(".cursor", "rules"), project(".cursorrules")],
  },
  {
    provider: "opencode",
    rules: [
      { scope: "user", base: XDG, segments: ["opencode", "AGENTS.md"] },
      project("AGENTS.md"),
    ],
  },
  {
    provider: "grok",
    rules: [user(".grok", "AGENTS.md"), project("AGENTS.md")],
  },
  {
    provider: "kiro",
    rules: [userDirectory(".kiro", "steering"), projectDirectory(".kiro", "steering")],
  },
  {
    provider: "pi",
    rules: [],
    note: "Pi reads its instructions from its own agent directory; Houston cannot see a project instruction file for it.",
  },
  {
    provider: "muse",
    rules: [],
    note: "Muse Code reads no instruction file from a path Houston can see.",
  },
  {
    provider: "fx",
    rules: [],
    note: "fx reads no instruction file from a path Houston can see.",
  },
  {
    provider: "acpRegistry",
    rules: [],
    note: "ACP agents supply their own instruction files; Houston cannot enumerate them.",
  },
];

function baseDirectory(environment: AgentToolsEnvironment, base: RuleBase, cwd?: string): string {
  switch (base) {
    case "home":
      return environment.home;
    case "project":
      return cwd ?? "";
    case "xdgConfig": {
      const configured = nonEmpty(environment.environment.XDG_CONFIG_HOME);
      return configured !== undefined && environment.path.isAbsolute(configured)
        ? environment.path.resolve(configured)
        : environment.path.join(environment.home, ".config");
    }
  }
}

interface DirectoryListing {
  readonly files: string[];
  readonly truncated: boolean;
}

const listRuleDirectory = Effect.fn("AgentTools.listRuleDirectory")(function* (
  environment: AgentToolsEnvironment,
  directory: string,
  limit: number,
): Effect.fn.Return<DirectoryListing> {
  const files: string[] = [];
  const pending = [directory];
  let truncated = false;
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) continue;
    const entries = yield* environment.fs
      .readDirectory(current)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    for (const entry of [...entries].sort()) {
      if (files.length >= limit) return { files, truncated: true };
      const entryPath = environment.path.join(current, entry);
      const info = yield* environment.fs.stat(entryPath).pipe(Effect.option);
      if (Option.isNone(info)) continue;
      if (info.value.type === "Directory") {
        pending.push(entryPath);
      } else if (info.value.type === "File") {
        files.push(entryPath);
      }
    }
  }
  return { files, truncated };
});

function missingDirectory(scope: HoustonRuleFileScope, directory: string): HoustonRuleFile {
  return { scope, path: directory, exists: false, sizeBytes: null };
}

/**
 * The instruction files each shipped provider reads, user level and project level. It only stats
 * files: contents are never read or returned.
 */
export const collectAgentToolRules = Effect.fn("AgentTools.collectAgentToolRules")(function* (
  environment: AgentToolsEnvironment,
  input: HoustonAgentToolsRulesInput,
): Effect.fn.Return<HoustonAgentToolsRulesResult> {
  const { path } = environment;
  const cwdInput = nonEmpty(input.cwd);
  const cwd = cwdInput === undefined ? undefined : path.resolve(cwdInput);
  const errors: HoustonAgentToolsNotice[] = [];
  const limits: HoustonAgentToolsLimit[] = [];
  const providers: HoustonProviderRuleFiles[] = [];
  let emitted = 0;
  let ruleLimitReported = false;

  const emit = (file: HoustonRuleFile) => {
    emitted += 1;
    return file;
  };

  const reportRuleLimit = () => {
    if (ruleLimitReported) return;
    ruleLimitReported = true;
    limits.push({
      limit: "rule-files",
      actual: `more than ${MAX_RULE_FILES} files`,
      message: `Instruction files exceed ${MAX_RULE_FILES}; Houston lists the first ${MAX_RULE_FILES}.`,
    });
  };

  for (const provider of PROVIDER_RULES) {
    const files: HoustonRuleFile[] = [];
    for (const rule of provider.rules) {
      if (rule.base === "project" && cwd === undefined) continue;
      const base = baseDirectory(environment, rule.base, cwd);
      const target = path.join(base, ...rule.segments);
      if (rule.directory) {
        const info = yield* environment.fs.stat(target).pipe(Effect.option);
        if (Option.isNone(info) || info.value.type !== "Directory") {
          files.push(missingDirectory(rule.scope, target));
          continue;
        }
        const listing = yield* listRuleDirectory(
          environment,
          target,
          Math.max(0, MAX_RULE_FILES - emitted),
        );
        if (listing.truncated) reportRuleLimit();
        for (const file of listing.files) {
          if (emitted >= MAX_RULE_FILES) break;
          files.push(emit(yield* statRuleFile(environment, rule.scope, file)));
        }
        if (listing.files.length === 0) {
          files.push({ scope: rule.scope, path: target, exists: true, sizeBytes: null });
        }
        continue;
      }
      if (emitted >= MAX_RULE_FILES) {
        reportRuleLimit();
        break;
      }
      files.push(emit(yield* statRuleFile(environment, rule.scope, target)));
    }
    providers.push({
      provider: provider.provider,
      files,
      ...(provider.note === undefined ? {} : { note: provider.note }),
    });
  }

  return { providers, errors, limits };
});
