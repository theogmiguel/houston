import type { EnvironmentId, HoustonSkillBody, ProviderInstanceId } from "@houston-app/contracts";

import { useEnvironmentQuery } from "~/state/query";
import { skillBodyEnvironment } from "~/state/skillBody";

export type SkillExpandPreview =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly name: string }
  | { readonly status: "error"; readonly name: string; readonly message: string }
  | { readonly status: "ready"; readonly name: string; readonly skill: HoustonSkillBody };

/** Reads the highlighted skill from the environment the thread runs on, for the `:` menu's preview. */
export function useSkillExpandPreview(input: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly cwd: string | null;
  readonly skillName: string | null;
}): SkillExpandPreview {
  const query = useEnvironmentQuery(
    input.skillName === null
      ? null
      : skillBodyEnvironment.body({
          environmentId: input.environmentId,
          input: {
            instanceId: input.instanceId,
            name: input.skillName,
            ...(input.cwd === null ? {} : { cwd: input.cwd }),
          },
        }),
  );
  if (input.skillName === null) return { status: "idle" };
  if (query.data !== null) return { status: "ready", name: input.skillName, skill: query.data };
  if (query.error !== null) {
    return { status: "error", name: input.skillName, message: query.error };
  }
  return { status: "loading", name: input.skillName };
}
