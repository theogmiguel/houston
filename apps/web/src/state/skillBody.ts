import { createSkillBodyEnvironmentAtoms } from "@houston-app/client-runtime/state/skillBody";

import { connectionAtomRuntime } from "../connection/runtime";

export const skillBodyEnvironment = createSkillBodyEnvironmentAtoms(connectionAtomRuntime);
