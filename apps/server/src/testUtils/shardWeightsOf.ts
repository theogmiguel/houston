/** The part of vitest's JSON report the weights come from. */
export interface VitestJsonReport {
  readonly testResults: ReadonlyArray<{
    readonly name: string;
    readonly startTime: number;
    readonly endTime: number;
  }>;
}

const SERVER_ROOT = "apps/server/";
const MIN_RECORDED_SECONDS = 0.5;

/** Each file's median seconds over the reports that ran it, without the files too short to matter. */
export const shardWeightsOf = (
  reports: ReadonlyArray<VitestJsonReport>,
): Readonly<Record<string, number>> => {
  const seconds = new Map<string, Array<number>>();
  for (const { testResults } of reports) {
    for (const file of testResults) {
      const name = file.name.replaceAll("\\", "/");
      const root = name.lastIndexOf(SERVER_ROOT);
      if (root === -1) throw new Error(`Expected a test file under ${SERVER_ROOT}, got ${name}.`);
      const key = name.slice(root + SERVER_ROOT.length);
      seconds.set(key, [...(seconds.get(key) ?? []), (file.endTime - file.startTime) / 1000]);
    }
  }
  return Object.fromEntries(
    [...seconds]
      .map(([key, all]) => {
        const median = all.toSorted((a, b) => a - b)[Math.floor(all.length / 2)]!;
        return [key, Math.round(median * 10) / 10] as const;
      })
      .filter(([, median]) => median >= MIN_RECORDED_SECONDS)
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
};
