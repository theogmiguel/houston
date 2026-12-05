import {
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type EnvironmentId,
  type HoustonMcpOAuthErrorKind,
} from "@houston-app/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@houston-app/client-runtime/state/runtime";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { readLocalApi } from "../../localApi";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  completeMcpOAuthSignIn,
  readMcpOAuthStatus,
  startMcpOAuthSignIn,
} from "../../state/mcpOAuth";

/** How often a loopback sign-in checks whether the server's listener finished. */
const LOOPBACK_CHECK_MS = 2_000;

export type McpServerSignInFailure = {
  readonly kind: HoustonMcpOAuthErrorKind | "failed";
  readonly message: string;
};

export type McpServerSignInPhase = "idle" | "awaiting" | "completing";

export interface McpServerSignIn {
  readonly phase: McpServerSignInPhase;
  readonly starting: boolean;
  readonly callbackUrl: string;
  readonly setCallbackUrl: (value: string) => void;
  /** True when the browser's address has to be pasted back (a window away from the server). */
  readonly needsPaste: boolean;
  readonly error: McpServerSignInFailure | null;
  readonly begin: () => Promise<void>;
  readonly submit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
}

function failureOf(cause: unknown): McpServerSignInFailure {
  if (
    typeof cause === "object" &&
    cause !== null &&
    (cause as { _tag?: unknown })._tag === "HoustonMcpOAuthError"
  ) {
    const failure = cause as { kind: HoustonMcpOAuthErrorKind; message: string };
    return { kind: failure.kind, message: failure.message };
  }
  return { kind: "failed", message: "MCP sign-in failed. Try again." };
}

function openAuthorizationPage(url: string): Promise<unknown> {
  const api = readLocalApi();
  if (api === undefined) {
    window.open(url, "_blank", "noopener,noreferrer");
    return Promise.resolve(true);
  }
  return api.shell.openExternal(url);
}

/** Houston's own sign-in for a proxied server: loopback on this machine, otherwise pasted back. */
export function useMcpServerSignIn(input: {
  readonly environmentId: EnvironmentId;
  readonly owner: string;
  readonly server: string;
  readonly onSignedIn: (signedInAt: string) => void;
}): McpServerSignIn {
  const { environmentId, owner, server, onSignedIn } = input;
  const [phase, setPhase] = useState<McpServerSignInPhase>("idle");
  const [starting, setStarting] = useState(false);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [needsPaste, setNeedsPaste] = useState(environmentId !== PRIMARY_LOCAL_ENVIRONMENT_ID);
  const [error, setError] = useState<McpServerSignInFailure | null>(null);
  const signedIn = useRef(false);
  const start = useAtomCommand(startMcpOAuthSignIn, {
    label: "start MCP OAuth sign-in",
    reportFailure: false,
    reportDefect: false,
  });
  const complete = useAtomCommand(completeMcpOAuthSignIn, {
    label: "complete MCP OAuth sign-in",
    reportFailure: false,
    reportDefect: false,
  });
  const status = useAtomCommand(readMcpOAuthStatus, {
    label: "read MCP OAuth status",
    reportFailure: false,
    reportDefect: false,
  });
  const onSignedInRef = useRef(onSignedIn);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- publishes the committed callback to the status timer, which outlives a render
  useEffect(() => {
    onSignedInRef.current = onSignedIn;
  });

  const markSignedIn = (at: string) => {
    if (signedIn.current) return;
    signedIn.current = true;
    setPhase("idle");
    setCallbackUrl("");
    setError(null);
    onSignedInRef.current(at);
  };

  // A reloaded window has forgotten the sign-in; the server remembers when it happened.
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- reads the stored sign-in once per server so a reloaded notice shows it, and drops a reply that arrives after unmount
  useEffect(() => {
    let cancelled = false;
    void status({ environmentId, input: { owner, server } }).then((result) => {
      if (cancelled || signedIn.current || result._tag !== "Success") return;
      if (result.value.state !== "signed-in" || result.value.signedInAt === undefined) return;
      onSignedInRef.current(result.value.signedInAt);
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, owner, server, status]);

  // A loopback listener finishes the flow on the server; the window only learns by asking.
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- keeps a status poll timer in step with the awaiting phase while mounted
  useEffect(() => {
    if (needsPaste || phase !== "awaiting") return;
    let cancelled = false;
    const timer = setInterval(() => {
      void status({ environmentId, input: { owner, server } }).then((result) => {
        if (cancelled || signedIn.current || result._tag !== "Success") return;
        if (result.value.state !== "signed-in") return;
        signedIn.current = true;
        setPhase("idle");
        setCallbackUrl("");
        setError(null);
        onSignedInRef.current(new Date().toISOString());
      });
    }, LOOPBACK_CHECK_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [environmentId, needsPaste, owner, phase, server, status]);

  const begin = async () => {
    if (starting) return;
    signedIn.current = false;
    setStarting(true);
    setError(null);
    const local = environmentId === PRIMARY_LOCAL_ENVIRONMENT_ID;
    const result = await start({
      environmentId,
      input: { owner, server, callbackMode: local ? "loopback" : "paste" },
    });
    setStarting(false);
    if (result._tag === "Success") {
      setNeedsPaste(result.value.callbackMode === "paste");
      setPhase("awaiting");
      try {
        await openAuthorizationPage(result.value.authorizationUrl);
      } catch {
        setError({ kind: "failed", message: "Could not open the sign-in page. Try again." });
      }
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setError(failureOf(squashAtomCommandFailure(result)));
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const pasted = callbackUrl.trim();
    if (pasted.length === 0 || phase === "completing") return;
    setPhase("completing");
    setError(null);
    const result = await complete({ environmentId, input: { owner, server, callbackUrl: pasted } });
    if (result._tag === "Success") {
      markSignedIn(result.value.signedInAt);
      return;
    }
    setPhase("awaiting");
    if (!isAtomCommandInterrupted(result)) {
      setError(failureOf(squashAtomCommandFailure(result)));
    }
  };

  return {
    phase,
    starting,
    callbackUrl,
    setCallbackUrl,
    needsPaste,
    error,
    begin,
    submit,
  };
}
