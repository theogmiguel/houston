import { createChildThreadApprovalsAtom } from "@houston-app/client-runtime/state/thread-requests";
import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@houston-app/client-runtime/state/connections";
import {
  arrayElementsEqual,
  parseThreadKey,
  threadKey,
} from "@houston-app/client-runtime/state/entities";
import {
  createEnvironmentThreadDetailAtoms,
  createEnvironmentThreadShellAtoms,
  createEnvironmentThreadStateAtoms,
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
  createOlderSettledThreadAtoms,
  createThreadEnvironmentAtoms,
  createThreadFamilyAtoms,
} from "@houston-app/client-runtime/state/threads";
import type { EnvironmentId, OrchestrationV2ThreadShell, ThreadId } from "@houston-app/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { getDocumentActivity, subscribeDocumentActivity } from "../lib/documentActivity";
import { environmentShell } from "./shell";
import { serverEnvironment } from "./server";

export const threadFamilies = createThreadFamilyAtoms(
  connectionAtomRuntime,
  environmentShell.stateAtom,
);
export const olderSettledThreads = createOlderSettledThreadAtoms(
  connectionAtomRuntime,
  environmentShell.stateAtom,
);
export const threadEnvironment = createThreadEnvironmentAtoms(
  connectionAtomRuntime,
  threadFamilies.snapshotAtom,
);
/**
 * Whether the document is on screen. The shared documentActivity subscription refreshes it;
 * the value only flips when visibility actually changes.
 */
const documentVisibleAtom = Atom.writable(
  (get) => {
    // setSelf, not refreshSelf: rebuilding inside the activity listener would unsubscribe and
    // resubscribe while documentActivity is still iterating its listeners.
    get.addFinalizer(subscribeDocumentActivity(() => get.setSelf(getDocumentActivity().visible)));
    return getDocumentActivity().visible;
  },
  (ctx, value: boolean) => ctx.setSelf(value),
).pipe(Atom.withLabel("web-document-visible"));

/**
 * `source`, held at its last value while `visibleAtom` is false. The source stays mounted:
 * reading it would publish its updates, and dropping it would let the registry remove it
 * and close its stream.
 */
function readWhileVisible<A>(
  get: Atom.AtomContext,
  visibleAtom: Atom.Atom<boolean>,
  source: Atom.Atom<A>,
): A {
  if (!get(visibleAtom)) {
    const previous = get.self<A>();
    if (Option.isSome(previous)) {
      get.mount(source);
      return previous.value;
    }
  }
  return get(source);
}

const neverVisibleAtom = Atom.make(false).pipe(Atom.withLabel("web-never-visible"));

/** The value `source` has when this is first read, held for as long as it is read. */
export function createHeldAtom<A>(source: Atom.Atom<A>): Atom.Atom<A> {
  return Atom.make((get) => readWhileVisible(get, neverVisibleAtom, source)).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel("web-held"),
  );
}

/**
 * Published detail state held while hidden; upstream stays mounted, so events keep
 * applying and show catches up in one pass. Shell state is not held (notifications).
 * Do not drive hidden side effects from detail atoms; use shell or live detail atoms.
 */
export function createVisibleThreadStateAtom<E>(input: {
  readonly visibleAtom: Atom.Atom<boolean>;
  readonly stateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
}): (
  environmentId: EnvironmentId,
  threadId: ThreadId,
) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>> {
  const family = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) =>
      readWhileVisible(get, input.visibleAtom, input.stateAtom(ref.environmentId, ref.threadId)),
    ).pipe(Atom.setIdleTTL(0), Atom.withLabel(`web-environment-thread-visible:${key}`));
  });
  return (environmentId, threadId) => family(threadKey({ environmentId, threadId }));
}

const environmentThreads = createEnvironmentThreadStateAtoms(connectionAtomRuntime);
const visibleEnvironmentThreadState = createVisibleThreadStateAtom({
  visibleAtom: documentVisibleAtom,
  stateAtom: environmentThreads.stateAtom,
});
export const environmentThreadDetails = createEnvironmentThreadDetailAtoms(
  visibleEnvironmentThreadState,
);
/**
 * Unheld detail atoms over the same upstream state. Imperative waits that must resolve while
 * the window is hidden (for example waiting for a rollback to land) subscribe here instead of
 * the held presentation atoms above, so they do not stall until the window is shown again.
 */
export const liveEnvironmentThreadDetails = createEnvironmentThreadDetailAtoms(
  environmentThreads.stateAtom,
);
export const environmentThreadShells = createEnvironmentThreadShellAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: threadEnvironment.snapshotAtom,
  hiddenThreadTagsAtom: serverEnvironment.hiddenThreadTagsAtom,
});
export const childThreadApprovalsAtom = createChildThreadApprovalsAtom({
  childThreadInputsAtom: environmentThreadShells.childThreadInputsAtom,
  pendingRequestsAtom: environmentThreadDetails.pendingRequestsAtom,
});

const EMPTY_THREAD_STATE_ATOM = Atom.make(AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE)).pipe(
  Atom.withLabel("web-environment-thread:empty"),
);

export function useEnvironmentThread(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): EnvironmentThreadState {
  const result = useAtomValue(
    environmentId !== null && threadId !== null
      ? visibleEnvironmentThreadState(environmentId, threadId)
      : EMPTY_THREAD_STATE_ATOM,
  );
  const state = AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
  return state;
}

const isRunning = (status: string) =>
  status === "preparing" || status === "queued" || status === "starting" || status === "running";

type KeptThreads = ReadonlyMap<EnvironmentId, ReadonlySet<ThreadId>>;

function isDetailDone<E>(result: AsyncResult.AsyncResult<EnvironmentThreadState, E>): boolean {
  if (!AsyncResult.isSuccess(result)) return true;
  const { status, data, error } = result.value;
  if (status === "deleted" || Option.isSome(error)) return true;
  return (
    status === "live" &&
    !Option.exists(data, (thread) => thread.runs.some((run) => isRunning(run.status)))
  );
}

/**
 * Keeps stopped threads mounted until their stream is live and also reports stopped.
 * Release is deferred while hidden (the held atom reports "done" only on show), bounded
 * by the kept threads; the stream stays current throughout.
 */
export function createRunningThreadKeepAliveAtom<E>(input: {
  readonly environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly threadsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "status">>>;
  readonly stateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
}) {
  const runningThreadIdsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyArray<ThreadId> = [];
    return Atom.make((get) => {
      const running = get(input.threadsAtom(environmentId)).flatMap((thread) =>
        isRunning(thread.status) ? [thread.id] : [],
      );
      if (arrayElementsEqual(previous, running)) return previous;
      previous = running;
      return running;
    }).pipe(Atom.withLabel(`web-running-thread-ids:${environmentId}`));
  });

  return Atom.make((get): KeptThreads => {
    const previous = Option.getOrUndefined(get.self<KeptThreads>());
    const kept = new Map<EnvironmentId, ReadonlySet<ThreadId>>();
    for (const environmentId of get(input.environmentIdsAtom)) {
      const threadIds = new Set(get(runningThreadIdsAtom(environmentId)));
      for (const threadId of previous?.get(environmentId) ?? []) {
        if (threadIds.has(threadId)) continue;
        const stateAtom = input.stateAtom(environmentId, threadId);
        // A get dependency would hold stopped streams open until another change rebuilds this atom.
        if (isDetailDone(get.once(stateAtom))) continue;
        threadIds.add(threadId);
        get.subscribe(stateAtom, (state) => {
          if (isDetailDone(state)) get.refreshSelf();
        });
      }
      for (const threadId of threadIds) get.mount(input.stateAtom(environmentId, threadId));
      kept.set(environmentId, threadIds);
    }
    return kept;
  }).pipe(Atom.withLabel("web-running-thread-keep-alive"));
}

export const runningThreadKeepAliveAtom = createRunningThreadKeepAliveAtom({
  environmentIdsAtom: Atom.map(environmentCatalog.catalogValueAtom, (catalog) => [
    ...enabledEnvironmentIds(catalog),
  ]),
  threadsAtom: environmentThreadShells.environmentThreadsAtom,
  stateAtom: visibleEnvironmentThreadState,
});
