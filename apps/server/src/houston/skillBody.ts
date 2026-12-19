import {
  HOUSTON_SKILL_BODY_MAX_BYTES,
  HoustonSkillBodyError,
  type HoustonSkillBody,
  type HoustonSkillBodyInput,
  type ServerProvider,
  type ServerProviderSkill,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";

const FRONTMATTER = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const READ_CHUNK_BYTES = 16_384;
const TRAILING_REPLACEMENT_CHARS = /\uFFFD+$/u;

/**
 * The skill the provider instance's own scan lists under that name. The client names a skill,
 * never a path, so the read is limited to files the server already found.
 */
export function findListedSkill(
  providers: ReadonlyArray<ServerProvider>,
  request: Pick<HoustonSkillBodyInput, "instanceId" | "cwd" | "name">,
): ServerProviderSkill | undefined {
  const provider = providers.find((candidate) => candidate.instanceId === request.instanceId);
  if (!provider) return undefined;
  const scoped =
    request.cwd === undefined
      ? []
      : (provider.workspaceSnapshots ?? [])
          .filter((snapshot) => snapshot.cwd === request.cwd)
          .flatMap((snapshot) => snapshot.skills);
  return [...scoped, ...provider.skills].find((skill) => skill.name === request.name);
}

/** A listed skill path with a URL scheme, such as `acp://skill/<name>`, names no file. */
const NON_FILE_SKILL_PATH = /^[a-z][a-z0-9+.-]*:\/\//i;

/** Drops a UTF-8 sequence a byte cut split, which decodes to U+FFFD. */
function decodeBounded(bytes: Uint8Array, truncated: boolean): string {
  const text = Buffer.from(bytes).toString("utf8");
  return truncated ? text.replace(TRAILING_REPLACEMENT_CHARS, "") : text;
}

export const readSkillBody = Effect.fn("readSkillBody")(function* (input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly request: HoustonSkillBodyInput;
  readonly limitBytes?: number;
}) {
  const limitBytes = input.limitBytes ?? HOUSTON_SKILL_BODY_MAX_BYTES;
  const { instanceId, name } = input.request;
  const skill = findListedSkill(input.providers, input.request);
  if (!skill) {
    return yield* new HoustonSkillBodyError({
      kind: "unknown-skill",
      message: `Provider instance ${instanceId} does not list a skill named "${name}". Expected one of the names its skill scan returned; refresh the skill list and try again.`,
    });
  }
  if (NON_FILE_SKILL_PATH.test(skill.path)) {
    const driver = input.providers.find((candidate) => candidate.instanceId === instanceId)?.driver;
    return yield* new HoustonSkillBodyError({
      kind: "unsupported-provider",
      message: `Provider instance ${instanceId}${driver === undefined ? "" : ` (${driver})`} cannot read the body of skill "${name}": it lacks the read-a-skill-body capability, because the agent reports this skill at runtime (${skill.path}) and no skill file backs it. Expected a skill listed with a file path.`,
    });
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const unreadable = (cause: unknown) =>
    new HoustonSkillBodyError({
      kind: "unreadable",
      message: `Skill "${name}" of provider instance ${instanceId} could not be read at ${skill.path}: ${cause instanceof Error ? cause.message : String(cause)}. Expected a readable skill file.`,
    });
  const info = yield* fileSystem.stat(skill.path).pipe(Effect.mapError(unreadable));
  if (info.type !== "File") {
    return yield* new HoustonSkillBodyError({
      kind: "not-a-file",
      message: `Skill "${name}" of provider instance ${instanceId} points at ${skill.path}, which is a ${info.type}. Expected a skill file.`,
    });
  }
  const totalBytes = Number(info.size);
  const truncated = totalBytes > limitBytes;
  const chunks = yield* fileSystem
    .stream(skill.path, { bytesToRead: limitBytes, chunkSize: READ_CHUNK_BYTES })
    .pipe(Stream.runCollect, Effect.mapError(unreadable));
  const text = decodeBounded(Buffer.concat(chunks), truncated);
  return {
    name,
    body: text.replace(FRONTMATTER, ""),
    totalBytes,
    limitBytes,
    truncated,
  } satisfies HoustonSkillBody;
});
