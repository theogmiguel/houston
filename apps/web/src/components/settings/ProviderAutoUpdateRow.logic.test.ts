import { describe, expect, it } from "vite-plus/test";

import {
  AUTO_UPDATE_DEFAULT_DESCRIPTION,
  describeAutoUpdate,
  isAutoUpdateAllLocked,
} from "./ProviderAutoUpdateRow.logic";

const REFUSAL =
  "auto-update unsupported: cursor (Houston has no verified update command for the Cursor CLI)";

describe("describeAutoUpdate", () => {
  it("shows the named refusal and locks the switch off for an unsupported provider", () => {
    expect(
      describeAutoUpdate({
        refusal: REFUSAL,
        allProviders: true,
        instanceEnabled: true,
        state: undefined,
      }),
    ).toEqual({
      checked: false,
      lock: "unsupported",
      description: REFUSAL,
      result: null,
      failure: null,
    });
  });

  it("is off by default and unlocked", () => {
    expect(
      describeAutoUpdate({
        refusal: undefined,
        allProviders: false,
        instanceEnabled: false,
        state: undefined,
      }),
    ).toEqual({
      checked: false,
      lock: null,
      description: AUTO_UPDATE_DEFAULT_DESCRIPTION,
      result: null,
      failure: null,
    });
  });

  it("does not call itself off by default while the switch is on", () => {
    const presentation = describeAutoUpdate({
      refusal: undefined,
      allProviders: false,
      instanceEnabled: true,
      state: undefined,
    });
    expect(presentation.checked).toBe(true);
    expect(presentation.description).not.toMatch(/off by default/i);
  });

  it("reads as on and locked when the all-providers setting covers the instance", () => {
    const presentation = describeAutoUpdate({
      refusal: undefined,
      allProviders: true,
      instanceEnabled: false,
      state: undefined,
    });
    expect(presentation.checked).toBe(true);
    expect(presentation.lock).toBe("all-providers");
  });

  it("carries the last result, and the command, exit code and stderr tail of a failure", () => {
    const presentation = describeAutoUpdate({
      refusal: undefined,
      allProviders: false,
      instanceEnabled: true,
      state: {
        checkedAt: "2026-04-10T00:00:00.000Z",
        outcome: "failed",
        message: "Update command exited with code 243: EACCES",
        command: "npm install -g @openai/codex@latest",
        exitCode: 243,
        stderrTail: "npm error EACCES",
      },
    });
    expect(presentation.result).toBe("Update command exited with code 243: EACCES");
    expect(presentation.failure).toEqual({
      command: "npm install -g @openai/codex@latest",
      exitCode: 243,
      stderrTail: "npm error EACCES",
    });
  });

  it("shows a deferral as a result without failure detail", () => {
    const presentation = describeAutoUpdate({
      refusal: undefined,
      allProviders: false,
      instanceEnabled: true,
      state: {
        checkedAt: "2026-04-10T00:00:00.000Z",
        outcome: "deferred",
        message: "Update ready; waiting for 1 active run on codex to finish.",
      },
    });
    expect(presentation.result).toContain("waiting for 1 active run");
    expect(presentation.failure).toBeNull();
  });
});

describe("describeAutoUpdate while update checks are off", () => {
  it("locks the per-provider switch and says why", () => {
    const presentation = describeAutoUpdate({
      refusal: undefined,
      allProviders: false,
      instanceEnabled: true,
      updateChecks: false,
      state: undefined,
    });
    expect(presentation.lock).toBe("checks-off");
    expect(presentation.description).toMatch(/update checks/i);
  });
});

describe("isAutoUpdateAllLocked", () => {
  it("locks the all-providers switch while update checks are off", () => {
    expect(isAutoUpdateAllLocked({ enableProviderUpdateChecks: false })).toBe(true);
    expect(isAutoUpdateAllLocked({ enableProviderUpdateChecks: true })).toBe(false);
  });
});
