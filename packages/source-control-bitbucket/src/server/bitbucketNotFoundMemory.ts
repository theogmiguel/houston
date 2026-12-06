// A 404 repeats until the credential, the repository or the pull request changes, so each
// path is asked again after a wait that doubles with every repeat. One minute is a couple of
// sweeps of the pull-request sync; thirty is the longest it waits on a failing host.
const BASE_WAIT_MS = 60 * 1_000;
const MAX_WAIT_MS = 30 * 60 * 1_000;
const MAX_DOUBLINGS = 16;
// A sweep asks about five paths per pull request. At this size, 800 hidden pull requests
// fit in about 1.2 MiB; past it, a sweep evicts each entry before it repeats.
export const MAX_NOT_FOUND_ENTRIES = 4_096;

interface Refusal {
  readonly attempts: number;
  readonly until: number;
  readonly anonymous: boolean;
}

/**
 * Paths a Bitbucket read was refused with 404, so sweeps over many threads of one repository
 * send one request instead of one per thread per pass. It forgets everything when the
 * credential changes, and a path as soon as a read of it succeeds.
 */
export interface BitbucketNotFoundMemory {
  /** The refusal still in force for a path under this credential, or null. */
  readonly refusal: (
    signature: string,
    path: string,
    now: number,
  ) => { readonly anonymous: boolean } | null;
  readonly record: (signature: string, path: string, now: number, anonymous: boolean) => void;
  readonly forget: (path: string) => void;
  readonly clear: () => void;
}

export function makeBitbucketNotFoundMemory(): BitbucketNotFoundMemory {
  const entries = new Map<string, Refusal>();
  let current = "";

  // Held in memory only, compared and never logged.
  const useCredential = (signature: string) => {
    if (signature === current) return;
    current = signature;
    entries.clear();
  };

  return {
    refusal: (signature, path, now) => {
      useCredential(signature);
      const entry = entries.get(path);
      return entry !== undefined && now < entry.until ? { anonymous: entry.anonymous } : null;
    },
    record: (signature, path, now, anonymous) => {
      useCredential(signature);
      const attempts = (entries.get(path)?.attempts ?? 0) + 1;
      const wait = Math.min(MAX_WAIT_MS, BASE_WAIT_MS * 2 ** Math.min(attempts - 1, MAX_DOUBLINGS));
      entries.delete(path);
      if (entries.size >= MAX_NOT_FOUND_ENTRIES) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
      entries.set(path, { attempts, until: now + wait, anonymous });
    },
    forget: (path) => {
      entries.delete(path);
    },
    clear: () => {
      entries.clear();
    },
  };
}
