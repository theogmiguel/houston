import { useAtomValue } from "@effect/atom-react";
import type { Atom } from "effect/reactivity";
import { createContext, use, useState } from "react";

import { createHeldAtom } from "../state/threads";

/**
 * Whether a person can see the chat: false for a tab behind another one and for a pane far from
 * the camera. What only draws the thread holds its last value while false and takes the current
 * one in the render that turns it true. Requests, sends, the queue and status stay live.
 */
export const ChatShownContext = createContext(true);

export function useAtomValueWhileShown<A>(atom: Atom.Atom<A>): A {
  const shown = use(ChatShownContext);
  const read = shown ? atom : createHeldAtom(atom);
  return useAtomValue(read);
}

export function useValueWhileShown<T>(value: T): T {
  const shown = use(ChatShownContext);
  const [held, setHeld] = useState<{ readonly value: T } | null>(null);
  if (shown) {
    if (held !== null) setHeld(null);
    return value;
  }
  if (held === null) setHeld({ value });
  return held === null ? value : held.value;
}
