/**
 * Permissions a preview page may receive from Electron. Everything else, camera and
 * microphone (`media`) included, is denied.
 */
export const ALLOWED_PREVIEW_PERMISSIONS: ReadonlySet<string> = new Set([
  "clipboard-sanitized-write",
  "geolocation",
  // Electron 45 reports screen capture as display-capture instead of media. The actual
  // source is still chosen by PreviewManager's setDisplayMediaRequestHandler, which serves
  // only the armed recording tab.
  "display-capture",
  // DesktopWindow confines HTML fullscreen to the guest's webview.
  "fullscreen",
  "pointerLock",
  // Loopback requests already succeed in Electron 44; permission-aware sign-in widgets query first.
  "loopback-network",
  // Deny local-fonts to untrusted previews: it exposes installed-font fingerprints and file bytes.
  // Deny notifications: pages could impersonate Houston; app notifications use the default session.
]);

export const isAllowedPreviewPermission = (permission: string): boolean =>
  ALLOWED_PREVIEW_PERMISSIONS.has(permission);
