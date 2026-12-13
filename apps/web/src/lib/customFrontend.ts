let running: boolean | undefined;

/** A sync IPC read, so it runs once per page load: switching frontends always reloads the window. */
export function isRunningCustomFrontend(): boolean {
  running ??= window.hostBridge?.isCustomFrontend?.() === true;
  return running;
}

/** Forgets the cached answer; for tests that stand in for a fresh page load. */
export function resetRunningCustomFrontendForTest(): void {
  running = undefined;
}
