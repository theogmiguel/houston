// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import {
  AGENT_OOM_SCORE_ADJ,
  agentMemoryKillMessage,
  agentMemoryPressureStopMessage,
  agentScopeCommand,
  agentScopeLauncherScript,
} from "./AgentScope.ts";
import * as HostProcess from "./HostProcess.ts";

describe("agentMemoryKillMessage", () => {
  it("names the bound that was reached and never a reached value", () => {
    expect(agentMemoryKillMessage({ kind: "agent-limit", limitBytes: 8 * 1024 ** 3 })).toBe(
      "Killed: out of memory while running this turn. The agent memory limit is 8 GiB.",
    );
    expect(agentMemoryKillMessage({ kind: "shared-limit", limitBytes: 26.5 * 1024 ** 3 })).toBe(
      "Killed: out of memory while running this turn. The shared agents memory limit is 26.5 GiB.",
    );
    expect(agentMemoryKillMessage({ kind: "shared-limit", limitBytes: undefined })).toBe(
      "Killed: out of memory while running this turn. The shared agents memory limit was reached.",
    );
    expect(agentMemoryKillMessage({ kind: "machine" })).toBe(
      "Killed: out of memory while running this turn. The machine ran out of memory.",
    );
    expect(agentMemoryKillMessage({ kind: "unbounded" })).toBe("Killed: out of memory.");
  });
});

describe("agentMemoryPressureStopMessage", () => {
  it("names the measure and the threshold that stopped the scope", () => {
    expect(
      agentMemoryPressureStopMessage({
        unit: "houston-claude-abcd1234.scope",
        measurePercent: 42,
        thresholdPercent: 10,
      }),
    ).toBe(
      "Stopped for machine memory pressure: memory pressure was 42% for 60 s (threshold 10%).",
    );
  });
});

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("agentScopeCommand", () => {
  it("raises the OOM score and execs the command with its arguments in the same process", () => {
    const launch = agentScopeCommand({
      command: "/bin/sh",
      args: [
        "-c",
        'printf "%s\\n" "$$" "$(cat /proc/self/oom_score_adj)" "$@"',
        "agent",
        "a b",
        "$HOME",
      ],
    });
    const child = NodeChildProcess.spawnSync(launch.command, [...launch.args], {
      encoding: "utf8",
    });
    const [pid, score, ...args] = child.stdout.trimEnd().split("\n");
    expect(Number(pid)).toBe(child.pid);
    expect(Number(score)).toBe(AGENT_OOM_SCORE_ADJ);
    expect(args).toEqual(["a b", "$HOME"]);

    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-agent-launcher-"));
    try {
      const launcher = NodePath.join(directory, "launch's");
      NodeFS.writeFileSync(launcher, agentScopeLauncherScript(launch), { mode: 0o700 });
      const launched = NodeChildProcess.spawnSync(launcher, ["--flag", "it's"], {
        encoding: "utf8",
      });
      const [launchedPid, launchedScore, ...launchedArgs] = launched.stdout.trimEnd().split("\n");
      expect(Number(launchedPid)).toBe(launched.pid);
      expect(Number(launchedScore)).toBe(AGENT_OOM_SCORE_ADJ);
      expect(launchedArgs).toEqual(["a b", "$HOME", "--flag", "it's"]);
    } finally {
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });
});
