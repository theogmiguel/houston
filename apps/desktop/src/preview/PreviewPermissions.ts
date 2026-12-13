/**
 * Permissions a preview page may receive from Electron. Everything else, camera and
 * microphone (`media`) included, is denied.
 */
export const ALLOWED_PREVIEW_PERMISSIONS: ReadonlySet<string> = new Set([
  "clipboard-sanitized-write",
  "geolocation",
  // DesktopWindow confines HTML fullscreen to the guest's webview.
  "fullscreen",
  "pointerLock",
  // Loopback requests already succeed in Electron 44; permission-aware sign-in widgets query first.
  "loopback-network",
  // Deny local-fonts to untrusted previews: it exposes installed-font fingerprints and file bytes.
  // Deny notifications: pages could impersonate Houston; app notifications use the default session.
  // Deny display-capture: Electron 45 reports desktop getUserMedia as display-capture, letting
  // a preview page record the screen past the armed-tab handler; recording runs in the main window.
]);

export const isAllowedPreviewPermission = (permission: string): boolean =>
  ALLOWED_PREVIEW_PERMISSIONS.has(permission);
