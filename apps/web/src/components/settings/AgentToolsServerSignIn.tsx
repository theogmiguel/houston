import type { EnvironmentId } from "@houston-app/contracts";

import { useMcpServerSignIn } from "../chat/useMcpServerSignIn";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Text } from "../ui/text";

/** Signs in to a server Houston proxies, from its Settings row; every agent then gets its tools. */
export function AgentToolsServerSignIn({
  environmentId,
  owner,
  server,
  onSignedIn,
}: {
  readonly environmentId: EnvironmentId;
  readonly owner: string;
  readonly server: string;
  readonly onSignedIn: () => void;
}) {
  const flow = useMcpServerSignIn({ environmentId, owner, server, onSignedIn });
  const rejected = flow.error?.kind === "callback-rejected";
  const error =
    flow.error === null
      ? null
      : rejected
        ? "Expected the http://127.0.0.1 address the sign-in ended on."
        : flow.error.message;
  const openAgain = (
    <Button
      size="xs"
      variant="ghost"
      type="button"
      disabled={flow.phase === "completing"}
      onClick={() => void flow.begin()}
    >
      Open again
    </Button>
  );

  return (
    <span className="flex min-w-0 flex-col gap-1">
      {flow.phase === "idle" ? (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Text as="span" variant="caption" tone="warning">
            Agents get no {server} tools until you sign in.
          </Text>
          <Button
            size="xs"
            variant="outline"
            type="button"
            disabled={flow.starting}
            onClick={() => void flow.begin()}
          >
            {flow.starting ? <Spinner size="xs" /> : null}
            Sign in
          </Button>
        </span>
      ) : flow.needsPaste ? (
        <form
          className="flex max-w-xl min-w-0 flex-col gap-1"
          onSubmit={flow.submit}
          autoComplete="off"
        >
          <Text as="span" variant="caption" tone="secondary">
            Paste the address of the page that opened at 127.0.0.1.
          </Text>
          <span className="flex min-w-0 items-center gap-2">
            <Input
              size="compact"
              className="min-w-0 flex-1"
              aria-label={`Address the ${server} sign-in ended on`}
              aria-invalid={rejected || undefined}
              font="mono"
              value={flow.callbackUrl}
              onChange={(event) => flow.setCallbackUrl(event.target.value)}
              readOnly={flow.phase === "completing"}
              placeholder="Paste address"
              spellCheck={false}
            />
            <Button
              size="xs"
              type="submit"
              disabled={flow.phase === "completing" || flow.callbackUrl.trim().length === 0}
            >
              {flow.phase === "completing" ? <Spinner size="xs" /> : null}
              {flow.phase === "completing" ? "Signing in" : "Continue"}
            </Button>
            {openAgain}
          </span>
        </form>
      ) : (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Text as="span" variant="caption" tone="secondary">
            Finish signing in on the page that opened.
          </Text>
          {openAgain}
        </span>
      )}
      {error === null ? null : (
        <Text as="span" role="alert" variant="caption" tone="danger">
          {error}
        </Text>
      )}
    </span>
  );
}
