// heic-to is one 3 MB module, used from both the window (attachments) and the
// image-decode worker (previews). A worker bundle cannot share a chunk with the main
// graph, so each graph used to bundle its own copy. Emitting the module once as an
// asset and importing that URL from both realms keeps a single copy.
import heicToUrl from "heic-to/csp?url";

type HeicTo = typeof import("heic-to/csp").heicTo;

let load: Promise<HeicTo> | null = null;

export function loadHeicTo(): Promise<HeicTo> {
  load ??= import(/* @vite-ignore */ heicToUrl)
    .then((module: { heicTo: HeicTo }) => module.heicTo)
    .catch((error: unknown) => {
      // A transient fetch failure must not poison every later HEIC decode.
      load = null;
      throw error;
    });
  return load;
}
