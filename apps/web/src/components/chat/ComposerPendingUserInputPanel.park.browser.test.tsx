import { EnvironmentId, RuntimeRequestId, ThreadId } from "@houston-app/contracts";
import { expect, it, vi } from "vite-plus/test";

vi.mock(import("../ChatMarkdown"), () => ({
  default: (({ text }: { text: string }) => <p>{text}</p>) as never,
}));

import { render } from "../../../test/render";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";

type Prompt = {
  responseCapability: "live" | "message" | "not_resumable";
  supportsPark?: boolean;
};

const renderPanel = (
  prompt: Prompt,
  actions: {
    canPark?: boolean;
    onPark?: (requestId: RuntimeRequestId) => void;
    onDismiss?: (requestId: RuntimeRequestId) => void;
  } = {},
) =>
  render(
    <ComposerPendingUserInputPanel
      pendingUserInputs={[
        {
          requestId: RuntimeRequestId.make("question-park"),
          createdAt: "2026-10-23T00:00:00.000Z",
          dismissible: prompt.responseCapability === "message",
          responseCapability: prompt.responseCapability,
          ...(prompt.supportsPark === undefined ? {} : { supportsPark: prompt.supportsPark }),
          ...(prompt.responseCapability === "message" ? { responseMode: "message" as const } : {}),
          questions: [
            {
              id: "color",
              header: "Color",
              question: "Which color?",
              options: [{ label: "Blue", description: "Use blue." }],
              multiSelect: false,
            },
          ],
        },
      ]}
      cwd={undefined}
      threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") }}
      respondingRequestIds={[]}
      answers={{}}
      questionIndex={0}
      onToggleOption={() => {}}
      onAdvance={() => {}}
      onDismiss={actions.onDismiss ?? (() => {})}
      onPark={actions.onPark}
      canPark={actions.canPark}
    />,
  );

it("offers Park on a live parkable question and calls it", async () => {
  const parked: string[] = [];
  await using screen = await renderPanel(
    { responseCapability: "live", supportsPark: true },
    { canPark: true, onPark: (requestId) => parked.push(requestId) },
  );
  await screen.getByRole("button", { name: "Park" }).click();
  expect(parked).toEqual(["question-park"]);
});

it("hides Park when the environment does not advertise question parking", async () => {
  await using screen = await renderPanel(
    { responseCapability: "live", supportsPark: true },
    { canPark: false, onPark: () => {} },
  );
  expect(screen.container.querySelector("[data-pending-user-input-park]")).toBeNull();
});

it("hides Park on a non-Claude question the provider cannot end without an answer", async () => {
  await using screen = await renderPanel(
    { responseCapability: "live" },
    { canPark: true, onPark: () => {} },
  );
  expect(screen.container.querySelector("[data-pending-user-input-park]")).toBeNull();
});

it("hides Park on a delegated child's question", async () => {
  await using screen = await renderPanel(
    { responseCapability: "live", supportsPark: true },
    { canPark: false, onPark: () => {} },
  );
  expect(screen.container.querySelector("[data-pending-user-input-park]")).toBeNull();
});

it("keeps Dismiss as the only action once the question is parked", async () => {
  const dismissed: string[] = [];
  await using screen = await renderPanel(
    { responseCapability: "message" },
    {
      canPark: true,
      onPark: () => {},
      onDismiss: (requestId) => dismissed.push(requestId),
    },
  );
  expect(screen.container.querySelector("[data-pending-user-input-park]")).toBeNull();
  await screen.getByRole("button", { name: "Dismiss question without answering" }).click();
  expect(dismissed).toEqual(["question-park"]);
});
