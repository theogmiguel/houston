// @effect-diagnostics nodeBuiltinImport:off - a one-off maintenance script with no
// Effect runtime; it only spawns vitest and reads and writes files.
//   node scripts/update-test-shard-weights.ts                    run the suite here and use its times
//   node scripts/update-test-shard-weights.ts <report.json>...   use the reports CI uploads as
//     `windows-server-<shard>`: every shard of one or more runs. Windows is the slowest platform.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { shardWeightsOf } from "../src/testUtils/shardWeightsOf.ts";

const serverDir = NodeURL.fileURLToPath(new URL("..", import.meta.url));
const weightsPath = NodePath.join(serverDir, "src/testUtils/shardWeights.json");

const readReport = (path: string) => JSON.parse(NodeFS.readFileSync(path, "utf8"));

const measureHere = () => {
  const reportDir = NodeFS.mkdtempSync(
    NodePath.join(NodeOS.tmpdir(), "houston-server-test-report-"),
  );
  const reportPath = NodePath.join(reportDir, "report.json");
  // `node --run` finds the package's vp; failed tests still report durations, so ignore exit status.
  NodeChildProcess.spawnSync(
    process.execPath,
    ["--run", "test", "--", "--reporter=json", `--outputFile=${reportPath}`],
    { cwd: serverDir, stdio: "inherit" },
  );
  const report = readReport(reportPath);
  NodeFS.rmSync(reportDir, { recursive: true, force: true });
  return report;
};

const reportPaths = process.argv.slice(2);
const reports = reportPaths.length > 0 ? reportPaths.map(readReport) : [measureHere()];

NodeFS.writeFileSync(weightsPath, `${JSON.stringify(shardWeightsOf(reports), null, 2)}\n`);
