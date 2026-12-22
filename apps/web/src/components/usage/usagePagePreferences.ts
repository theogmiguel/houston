import { UsageProviderKind } from "@houston-app/contracts";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";

const STORAGE_KEY = "houston:usage-page-preferences:v1";
const UsagePagePreferencesSchema = Schema.Struct({
  /** "limits" is read from older clients and shows cost. */
  metric: Schema.Literals(["cost", "tokens", "limits"]),
  period: Schema.optional(Schema.Literals(["session", "24h", "7d", "30d", "90d"])),
  historyDays: Schema.optional(Schema.Literals([30, 90, 365])),
  grouping: Schema.optional(Schema.Literals(["threads", "projects", "models"])),
  hiddenProviders: Schema.optional(Schema.Array(UsageProviderKind)),
});
export type UsagePagePreferences = typeof UsagePagePreferencesSchema.Type;

const DEFAULT_PREFERENCES: UsagePagePreferences = { metric: "cost" };

export function readUsagePagePreferences(): UsagePagePreferences {
  try {
    return getLocalStorageItem(STORAGE_KEY, UsagePagePreferencesSchema) ?? DEFAULT_PREFERENCES;
  } catch (error) {
    console.error("Could not read Usage page preferences.", error);
    return DEFAULT_PREFERENCES;
  }
}

export function saveUsagePagePreferences(preferences: UsagePagePreferences): void {
  try {
    setLocalStorageItem(STORAGE_KEY, preferences, UsagePagePreferencesSchema);
  } catch (error) {
    console.error("Could not save Usage page preferences.", error);
  }
}
