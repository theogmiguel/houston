import { WS_METHODS } from "@houston-app/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** A skill file can be edited between two expansions; 30 s keeps a menu's preview from re-reading it per keystroke. */
const SKILL_BODY_STALE_MS = 30_000;

export function createSkillBodyEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    body: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:skills:body",
      tag: WS_METHODS.houstonSkillBody,
      staleTimeMs: SKILL_BODY_STALE_MS,
    }),
  };
}
