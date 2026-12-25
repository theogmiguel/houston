import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { readUsagePagePreferences, saveUsagePagePreferences } from "./usagePagePreferences";

const key = "houston:usage-page-preferences:v1";
let values: Map<string, string>;
let storage: Pick<Storage, "getItem" | "setItem">;

beforeEach(() => {
  values = new Map();
  storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  vi.stubGlobal("window", { localStorage: storage });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Usage page preferences", () => {
  it("round-trips hidden providers and reads older saves without them", () => {
    saveUsagePagePreferences({ metric: "cost", period: "7d", hiddenProviders: ["codex"] });
    expect(readUsagePagePreferences().hiddenProviders).toEqual(["codex"]);

    values.set(key, '{"metric":"limits","windowDays":30,"hiddenProviders":["claude"]}');
    expect(readUsagePagePreferences()).toEqual({
      metric: "limits",
      hiddenProviders: ["claude"],
    });
  });

  // regression: #10189 an invalid saved usage selection was never replaced
  it.each(["not-json", '{"metric":"unknown"}', '{"metric":"cost","period":"365d"}'])(
    "replaces invalid preferences on the next save: %s",
    (value) => {
      values.set(key, value);
      expect(readUsagePagePreferences()).toEqual({ metric: "cost" });
      saveUsagePagePreferences({ metric: "tokens", period: "7d" });
      expect(readUsagePagePreferences()).toEqual({ metric: "tokens", period: "7d" });
    },
  );
});
