// What a workflow declares it may do beyond its own run. The declaration is in the file, so the
// approval of the file's hash covers it, and the approval view lists it before anyone approves.
// Waiting on state is read-only and needs none.

export const THREAD_PERMISSIONS = ["send", "interrupt"] as const;
export type ThreadPermission = (typeof THREAD_PERMISSIONS)[number];

export const MERGE_QUEUE_PERMISSIONS = ["enqueue"] as const;
export type MergeQueuePermission = (typeof MERGE_QUEUE_PERMISSIONS)[number];

/**
 * The approval view lists the workflows a file may start as `starts:<name>`, among the
 * permissions it declares, so the list needs no field of its own on the wire.
 */
export const STARTS_PREFIX = "starts:";

export interface WorkflowPermissions {
  /** What it may do to threads it did not start: send them a message, interrupt their turn. */
  readonly threads: ReadonlyArray<ThreadPermission>;
  /** What it may do to a project's merge queue: put pull requests in line. Waiting needs none. */
  readonly mergeQueue: ReadonlyArray<MergeQueuePermission>;
}

export const NO_PERMISSIONS: WorkflowPermissions = { threads: [], mergeQueue: [] };

const EXAMPLE =
  'as in permissions: { threads: "send" }, { threads: ["send", "interrupt"] } or { mergeQueue: "enqueue" }';

/** The permissions a workflow's options declare, refused when they are not in the shape above. */
export const readPermissions = (workflow: string, value: unknown): WorkflowPermissions => {
  if (value === undefined) return NO_PERMISSIONS;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(
      `workflow("${workflow}")'s permissions is an object of what it may do, ${EXAMPLE}; got ${JSON.stringify(value)}.`,
    );
  }
  const unknown = Object.keys(value).filter((key) => key !== "threads" && key !== "mergeQueue");
  if (unknown.length > 0) {
    throw new Error(
      `workflow("${workflow}")'s permissions does not take ${unknown.map((key) => `\`${key}\``).join(", ")}. It takes \`threads\` and \`mergeQueue\`, ${EXAMPLE}.`,
    );
  }
  const listOf = <T extends string>(
    key: "threads" | "mergeQueue",
    allowed: ReadonlyArray<T>,
  ): ReadonlyArray<T> => {
    // Only what the object itself holds declares: a key inherited from its prototype is not in the
    // file's text, so the approval view could not have listed it.
    const given = Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
    if (given === undefined) return [];
    const listed = Array.isArray(given) ? given : [given];
    const bad = listed.filter(
      (one) => typeof one !== "string" || !(allowed as ReadonlyArray<string>).includes(one),
    );
    if (bad.length > 0) {
      throw new Error(
        `workflow("${workflow}")'s permissions.${key} cannot be ${JSON.stringify(bad[0])}. It is ${allowed.map((one) => `"${one}"`).join(" or ")}, or a list of them, ${EXAMPLE}.`,
      );
    }
    return allowed.filter((one) => listed.includes(one));
  };
  return {
    threads: listOf("threads", THREAD_PERMISSIONS),
    mergeQueue: listOf("mergeQueue", MERGE_QUEUE_PERMISSIONS),
  };
};

/**
 * What a loaded workflow declares that the approval view did not list for its file. The view's
 * list is read from the text, and this is the check that the text and the running code agree: a
 * spelling the reading missed is refused here, whatever it was. A list that says `computed` told
 * the approver it could not say, so it covers anything.
 */
export const unlistedPermissions = (
  declared: WorkflowPermissions,
  listed: ReadonlyArray<string>,
): ReadonlyArray<string> =>
  listed.includes("computed")
    ? []
    : permissionLabels(declared).filter((label) => !listed.includes(label));

/** The permissions as the approval view and the run list print them. */
export const permissionLabels = (permissions: WorkflowPermissions): ReadonlyArray<string> =>
  [
    ...permissions.threads.map((one) => `threads:${one}`),
    ...permissions.mergeQueue.map((one) => `mergeQueue:${one}`),
  ];
