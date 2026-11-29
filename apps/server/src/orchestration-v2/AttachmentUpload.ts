import {
  ChatAttachmentId,
  type ChatAttachment,
  PersistChatAttachmentsError,
  type UploadChatAttachment,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { Base64 } from "effect/encoding";

import * as ServerConfig from "../config.ts";
import { parseBase64DataUrl } from "../imageMime.ts";
import {
  attachmentRelativePath,
  chatAttachmentStableKey,
  createDeterministicAttachmentId,
} from "../attachmentStore.ts";

/** Stores uploaded image bytes under their thread; deterministic ids keep a retry from duplicating. */
export const persistChatAttachments = Effect.fn("AttachmentUpload.persistChatAttachments")(
  function* (input: {
    readonly threadId: string;
    readonly messageId: string;
    readonly attachments: ReadonlyArray<UploadChatAttachment>;
  }) {
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* Effect.forEach(
      input.attachments.map((attachment, index) => ({ attachment, index })),
      Effect.fn("AttachmentUpload.persistChatAttachment")(function* ({ attachment, index }) {
        const parsed = parseBase64DataUrl(attachment.dataUrl);
        if (parsed === null || parsed.mimeType !== attachment.mimeType.toLowerCase()) {
          return yield* new PersistChatAttachmentsError({
            message: `Attachment ${attachment.name} has an invalid image payload.`,
          });
        }
        const bytes = yield* Effect.fromResult(Base64.decode(parsed.base64)).pipe(
          Effect.mapError(
            (cause) =>
              new PersistChatAttachmentsError({
                message: `Attachment ${attachment.name} is not valid base64.`,
                cause,
              }),
          ),
        );
        if (bytes.byteLength !== attachment.sizeBytes) {
          return yield* new PersistChatAttachmentsError({
            message: `Attachment ${attachment.name} size does not match its payload.`,
          });
        }
        const rawId = createDeterministicAttachmentId(
          input.threadId,
          chatAttachmentStableKey(input.messageId, index, bytes),
        );
        if (rawId === null) {
          return yield* new PersistChatAttachmentsError({
            message: "Could not allocate an attachment identifier.",
          });
        }
        const persisted = {
          type: "image" as const,
          id: ChatAttachmentId.make(rawId),
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
        } satisfies ChatAttachment;
        yield* fileSystem
          .writeFile(path.join(config.attachmentsDir, attachmentRelativePath(persisted)!), bytes)
          .pipe(
            Effect.mapError(
              (cause) =>
                new PersistChatAttachmentsError({
                  message: `Could not persist attachment ${attachment.name}.`,
                  cause,
                }),
            ),
          );
        return persisted;
      }),
      { concurrency: 2 },
    );
  },
);
