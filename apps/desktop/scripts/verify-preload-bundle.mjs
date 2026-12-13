import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeURL from "node:url";
import * as NodeVM from "node:vm";
import { parse } from "acorn";

const expectedHostBridgeApis = [
  "getClientPlatform",
  "getLocalEnvironmentBootstraps",
  "getPathForFile",
  "pickFolder",
];
const preloadExecutionTimeoutMs = 1_000;
const desktopPackage = JSON.parse(
  NodeFS.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const electronVersion = desktopPackage.dependencies.electron;

const isSyntaxNode = (value) =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";

const inspectBundle = (source) => {
  const runtimeImports = [];
  const visit = (node) => {
    if (node.type === "ImportExpression") {
      throw new Error("Desktop preload bundle contains a dynamic import() call");
    }

    if (node.type === "CallExpression" && node.callee.type === "Identifier") {
      if (node.callee.name === "require") {
        const [argument] = node.arguments;
        if (node.arguments.length !== 1 || argument?.type !== "Literal") {
          throw new Error("Desktop preload bundle contains a dynamic require() call");
        }
        if (typeof argument.value !== "string") {
          throw new Error("Desktop preload bundle contains a dynamic require() call");
        }
        runtimeImports.push(argument.value);
      }
    }

    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const item of child) {
          if (isSyntaxNode(item)) visit(item);
        }
      } else if (isSyntaxNode(child)) {
        visit(child);
      }
    }
  };

  visit(parse(source, { ecmaVersion: "latest", sourceType: "script" }));
  return runtimeImports;
};

const createSandboxModules = (exposedGlobals) => {
  const ipcRenderer = {
    invoke: () => Promise.resolve(undefined),
    on: () => undefined,
    removeListener: () => undefined,
    sendSync: () => undefined,
  };
  const electron = {
    contextBridge: {
      exposeInMainWorld: (name, api) => exposedGlobals.set(name, api),
    },
    ipcRenderer,
    webUtils: {
      getPathForFile: () => "",
    },
  };

  // Electron 45 keeps only electron and its renderer modules in the sandbox: events, timers
  // and url were removed. Buffer, setImmediate and clearImmediate are gone from the globals.
  return new Map([
    ["electron", electron],
    ["electron/common", electron],
    ["electron/renderer", electron],
  ]);
};

const executeBundle = (source, sandboxModules, rendererGlobals = {}) => {
  const sandboxProcess = {
    argv: [],
    contextIsolated: true,
    // oxlint-disable-next-line houston/no-global-process-runtime -- This standalone CI verifier supplies the preload's host platform without loading Effect.
    platform: process.platform,
    versions: { electron: electronVersion },
  };
  const requireSandboxModule = (moduleName) => {
    if (!sandboxModules.has(moduleName)) {
      throw new Error(
        `Unsupported sandbox module requested during preload execution: ${moduleName}`,
      );
    }
    return sandboxModules.get(moduleName);
  };

  NodeVM.runInNewContext(
    source,
    {
      ...rendererGlobals,
      process: sandboxProcess,
      require: requireSandboxModule,
    },
    {
      filename: "desktop-preload.cjs",
      timeout: preloadExecutionTimeoutMs,
    },
  );
};

const assertExposedGlobal = (exposedGlobals, globalName, requiredApis = []) => {
  const exposed = exposedGlobals.get(globalName);
  const missingApis = requiredApis.filter((api) => typeof exposed?.[api] !== "function");
  if (!exposedGlobals.has(globalName)) missingApis.unshift(`${globalName} exposure`);

  if (missingApis.length > 0) {
    throw new Error(`Desktop preload bundle is missing executable APIs: ${missingApis.join(", ")}`);
  }
};

/** Verifies one built preload against the Electron 45 sandbox contract. */
export const verifyPreloadBundle = (
  source,
  {
    exposedGlobal = "hostBridge",
    requiredApis = expectedHostBridgeApis,
    rendererGlobals,
    modulesOnly,
  } = {},
) => {
  const runtimeImports = inspectBundle(source);
  const exposedGlobals = new Map();
  const sandboxModules = createSandboxModules(exposedGlobals);
  const unsupportedImports = [...new Set(runtimeImports)]
    .filter((moduleName) => !sandboxModules.has(moduleName))
    .toSorted();

  if (unsupportedImports.length > 0) {
    throw new Error(
      `Desktop preload bundle contains unsupported sandbox imports: ${unsupportedImports.join(", ")}`,
    );
  }

  if (modulesOnly) return;

  executeBundle(source, sandboxModules, rendererGlobals);

  if (exposedGlobal) assertExposedGlobal(exposedGlobals, exposedGlobal, requiredApis);
};

if (process.argv[1] && NodeURL.pathToFileURL(process.argv[1]).href === import.meta.url) {
  const preloadBundles = [
    { file: "preload.cjs" },
    { file: "preview-pip-preload.cjs", exposedGlobal: "previewPictureInPicture", requiredApis: [] },
    {
      file: "mac-permission-preload.cjs",
      exposedGlobal: null,
      rendererGlobals: {
        window: { addEventListener: () => undefined },
        document: { addEventListener: () => undefined, getElementById: () => null },
      },
    },
    // The pick preload installs a full annotation UI, so it needs a renderer DOM to execute.
    { file: "preview-pick-preload.cjs", modulesOnly: true },
  ];

  for (const { file, ...options } of preloadBundles) {
    const source = await NodeFSP.readFile(
      new URL(`../dist-electron/${file}`, import.meta.url),
      "utf8",
    );
    verifyPreloadBundle(source, options);
    process.stdout.write(`verified ${file}\n`);
  }
}
