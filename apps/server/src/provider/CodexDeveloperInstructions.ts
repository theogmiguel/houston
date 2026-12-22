import type { V2TurnStartParams__AdditionalContextEntry } from "effect-codex-app-server/schema";
import type { ProviderAdapterV2RuntimePolicy } from "@houston-app/provider-core/server/ProviderAdapter";
import {
  buildRuntimeInstructions,
  buildWorkspaceInstructions,
} from "@houston-app/provider-core/server/runtimeInstructions";

import {
  HOUSTON_BROWSER_TOOL_INSTRUCTIONS,
  HOUSTON_DEVICE_TOOL_INSTRUCTIONS,
  HOUSTON_ORCHESTRATION_SECTIONS,
} from "@houston-app/provider-core/server/orchestrationInstructions";

/** Codex silently truncates additionalContext values over 1,000 tokens, counted as UTF-8 bytes / 4. */
export const CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES = 4_000;

export interface HoustonToolAvailability {
  readonly browser: boolean;
  readonly device: boolean;
}

const normalizeAvailability = (
  availability: boolean | HoustonToolAvailability,
): HoustonToolAvailability =>
  typeof availability === "boolean" ? { browser: availability, device: false } : availability;

/** Instructions for unavailable tools would steer the model away from its remaining automation. */
const toolInstructions = (availability: boolean | HoustonToolAvailability): string => {
  const tools = normalizeAvailability(availability);
  return [
    tools.browser ? HOUSTON_BROWSER_TOOL_INSTRUCTIONS : "",
    tools.device ? HOUSTON_DEVICE_TOOL_INSTRUCTIONS : "",
  ]
    .filter(Boolean)
    .join("\n\n");
};

export interface CodexRuntimeInfo {
  readonly model: string;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
}

/** Keep this outside collaboration mode; model-catalog mode text overrides client developer_instructions. */
export function buildCodexAdditionalContext(
  runtime: CodexRuntimeInfo,
  toolsAvailable: boolean | HoustonToolAvailability = true,
): Record<string, V2TurnStartParams__AdditionalContextEntry> {
  const tools = toolInstructions(toolsAvailable);
  // Split values to fit per-entry caps; number keys because Codex emits them in key order.
  return {
    ...Object.fromEntries(
      HOUSTON_ORCHESTRATION_SECTIONS.map((section, index) => [
        `houston_code_orchestration_${String(index + 1).padStart(2, "0")}`,
        { kind: "application" as const, value: section },
      ]),
    ),
    houston_code_runtime: {
      kind: "application",
      value: buildRuntimeInstructions({ harness: "Codex", ...runtime }),
    },
    ...(tools ? { houston_code_tools: { kind: "application", value: tools } } : {}),
  };
}

/** A multi-folder thread's folders, sent whether or not Houston's tools are available. */
export function buildCodexWorkspaceContext(
  runtimePolicy: Pick<ProviderAdapterV2RuntimePolicy, "cwd" | "workspace">,
): Record<string, V2TurnStartParams__AdditionalContextEntry> {
  const value = buildWorkspaceInstructions(runtimePolicy);
  return value === "" ? {} : { houston_code_workspace: { kind: "application", value } };
}
