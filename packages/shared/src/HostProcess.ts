import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as NodeDns from "node:dns";
import * as NodeOS from "node:os";
import * as NodeSea from "node:sea";

export const Platform = Context.Reference<NodeJS.Platform>(
  "@houston-app/shared/HostProcess/Platform",
  {
    defaultValue: () => process.platform,
  },
);

export const Architecture = Context.Reference<NodeJS.Architecture>(
  "@houston-app/shared/HostProcess/Architecture",
  {
    defaultValue: () => process.arch,
  },
);

/** The C library of a Linux host: glibc ("gnu") or anything else ("musl"). Native speech needs glibc. */
export const LinuxLibc = Context.Reference<"gnu" | "musl">(
  "@houston-app/shared/HostProcess/LinuxLibc",
  {
    defaultValue: () => {
      // The Node types do not list this setting yet.
      const diagnostics = process.report as NodeJS.ProcessReport & { excludeNetwork: boolean };
      const { excludeNetwork } = diagnostics;
      try {
        // The report otherwise resolves the peer of every open socket, one at a time and on this
        // thread: a DNS server that does not answer holds it for many seconds.
        diagnostics.excludeNetwork = true;
        const report = diagnostics.getReport() as { header?: { glibcVersionRuntime?: unknown } };
        return typeof report.header?.glibcVersionRuntime === "string" ? "gnu" : "musl";
      } catch {
        return "musl";
      } finally {
        diagnostics.excludeNetwork = excludeNetwork;
      }
    },
  },
);

export const Hostname = Context.Reference<string>("@houston-app/shared/HostProcess/Hostname", {
  defaultValue: () => NodeOS.hostname(),
});

export const Username = Context.Reference<string | null>(
  "@houston-app/shared/HostProcess/Username",
  {
    defaultValue: () => {
      try {
        return NodeOS.userInfo().username.trim() || null;
      } catch {
        return null;
      }
    },
  },
);

export const HomeDirectory = Context.Reference<string>(
  "@houston-app/shared/HostProcess/HomeDirectory",
  {
    defaultValue: () => NodeOS.homedir(),
  },
);

export const Environment = Context.Reference<NodeJS.ProcessEnv>(
  "@houston-app/shared/HostProcess/Environment",
  {
    defaultValue: () => process.env,
  },
);

export const WorkingDirectory = Context.Reference<string>(
  "@houston-app/shared/HostProcess/WorkingDirectory",
  {
    defaultValue: () => process.cwd(),
  },
);

export const ExecutablePath = Context.Reference<string>(
  "@houston-app/shared/HostProcess/ExecutablePath",
  {
    defaultValue: () => process.execPath,
  },
);

export const Arguments = Context.Reference<ReadonlyArray<string>>(
  "@houston-app/shared/HostProcess/Arguments",
  {
    defaultValue: () => process.argv,
  },
);

/** Original shell command spelling; argv[0] and execPath instead identify the resolved binary. */
export const InvokedAs = Context.Reference<string>("@houston-app/shared/HostProcess/InvokedAs", {
  defaultValue: () => process.argv0,
});

export const IsExecutable = Context.Reference<boolean>(
  "@houston-app/shared/HostProcess/IsExecutable",
  {
    defaultValue: () => NodeSea.isSea(),
  },
);

/** Includes hostname-resolved addresses absent from interfaces, such as Debian's 127.0.1.1 used by Firefox locks. */
export const Addresses = Context.Reference<Effect.Effect<ReadonlySet<string>>>(
  "@houston-app/shared/HostProcess/Addresses",
  {
    // The enclosing operation owns the span for this inline handler.
    defaultValue: Effect.fnUntraced(function* () {
      const interfaces = Object.values(NodeOS.networkInterfaces())
        .flat()
        .flatMap((entry) => (entry ? [entry.address] : []));
      const resolved = yield* Effect.tryPromise(() =>
        NodeDns.promises.lookup(NodeOS.hostname(), { all: true }),
      ).pipe(
        Effect.map((entries) => entries.map((entry) => entry.address)),
        Effect.orElseSucceed(() => [] as ReadonlyArray<string>),
      );
      return new Set([...interfaces, ...resolved]);
    }),
  },
);

export const UserId = Context.Reference<number | undefined>(
  "@houston-app/shared/HostProcess/UserId",
  {
    defaultValue: () => process.getuid?.(),
  },
);

export const isWindows = Effect.map(Platform, (platform) => platform === "win32");
