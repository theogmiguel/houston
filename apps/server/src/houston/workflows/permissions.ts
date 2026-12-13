// What a workflow declares it may do beyond its own run. The declaration is in the file, so the
// approval of the file's hash covers it, and the approval view lists it before anyone approves.
// Waiting on state is read-only and needs none.

export const THREAD_PERMISSIONS = ["send", "interrupt"] as const;
export type ThreadPermission = (typeof THREAD_PERMISSIONS)[number];

export interface WorkflowPermissions {
  /** What it may do to threads it did not start: send them a message, interrupt their turn. */
  readonly threads: ReadonlyArray<ThreadPermission>;
}

export const NO_PERMISSIONS: WorkflowPermissions = { threads: [] };

const EXAMPLE = 'as in permissions: { threads: "send" } or { threads: ["send", "interrupt"] }';

/** The permissions a workflow's options declare, refused when they are not in the shape above. */
export const readPermissions = (workflow: string, value: unknown): WorkflowPermissions => {
  if (value === undefined) return NO_PERMISSIONS;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(
      `workflow("${workflow}")'s permissions is an object of what it may do, ${EXAMPLE}; got ${JSON.stringify(value)}.`,
    );
  }
  const unknown = Object.keys(value).filter((key) => key !== "threads");
  if (unknown.length > 0) {
    throw new Error(
      `workflow("${workflow}")'s permissions does not take ${unknown.map((key) => `\`${key}\``).join(", ")}. It takes \`threads\`, ${EXAMPLE}.`,
    );
  }
  const given = (value as { readonly threads?: unknown }).threads;
  if (given === undefined) return NO_PERMISSIONS;
  const listed = Array.isArray(given) ? given : [given];
  const bad = listed.filter(
    (one) =>
      typeof one !== "string" || !(THREAD_PERMISSIONS as ReadonlyArray<string>).includes(one),
  );
  if (bad.length > 0) {
    throw new Error(
      `workflow("${workflow}")'s permissions.threads cannot be ${JSON.stringify(bad[0])}. It is ${THREAD_PERMISSIONS.map((one) => `"${one}"`).join(" or ")}, or a list of them, ${EXAMPLE}.`,
    );
  }
  return { threads: THREAD_PERMISSIONS.filter((one) => listed.includes(one)) };
};

/** The permissions as the approval view and the run list print them. */
export const permissionLabels = (permissions: WorkflowPermissions): ReadonlyArray<string> =>
  permissions.threads.map((one) => `threads:${one}`);
