// @effect-diagnostics nodeBuiltinImport:off
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { resolveAttachmentRelativePath } from "./attachmentPaths.ts";

describe("resolveAttachmentRelativePath", () => {
  const attachmentsDir = NodePath.join(NodeOS.tmpdir(), "houston-attachments");

  it.each([
    "../secret.txt",
    "..\\secret.txt",
    "thread/../../secret.txt",
    "/etc/passwd",
    "D:\\secret.txt",
    "D:secret.txt",
    "\\\\nas.test\\share\\secret.txt",
    "//nas.test/share/secret.txt",
    "file:///etc/passwd",
    "name\0.txt",
  ])("never resolves %j outside the attachments folder", (relativePath) => {
    const resolved = resolveAttachmentRelativePath({ attachmentsDir, relativePath });

    if (resolved !== null) {
      expect(resolved.startsWith(`${NodePath.resolve(attachmentsDir)}${NodePath.sep}`)).toBe(true);
    }
  });
});
