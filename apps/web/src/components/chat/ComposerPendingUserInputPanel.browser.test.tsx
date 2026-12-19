import { EnvironmentId, RuntimeRequestId, ThreadId } from "@houston-app/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

vi.mock(import("../ChatMarkdown"), () => ({
  default: (({ text }: { text: string }) => <p>{text}</p>) as never,
}));

import { render } from "../../../test/render";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";

const renderPanel = ({
  header,
  providerLabel,
  onToggleOption = () => {},
}: {
  header: string;
  providerLabel?: string | null;
  onToggleOption?: (questionId: string, optionValue: string) => void;
}) =>
  render(
    <ComposerPendingUserInputPanel
      pendingUserInputs={[
        {
          requestId: RuntimeRequestId.make("question-heading"),
          createdAt: "2026-10-23T00:00:00.000Z",
          dismissible: false,
          responseCapability: "live",
          questions: [
            {
              id: "question-0",
              header,
              question: "How should we migrate?",
              multiSelect: false,
              options: [
                { label: "Big bang", description: "All at once" },
                { label: "Incremental", description: "One screen at a time" },
              ],
            },
          ],
        },
      ]}
      {...(providerLabel === undefined ? {} : { providerLabel })}
      cwd={undefined}
      threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") }}
      respondingRequestIds={[]}
      answers={{}}
      questionIndex={0}
      onToggleOption={onToggleOption}
      onAdvance={() => {}}
      onDismiss={() => {}}
    />,
  );

it("leads each option row with its number key", async () => {
  await using screen = await renderPanel({ header: "Approach" });

  const rows = [...screen.container.querySelectorAll("button[aria-pressed]")];
  expect(rows.map((row) => row.firstElementChild?.textContent)).toEqual(["1", "2"]);
  expect(rows.map((row) => row.querySelector("kbd")?.textContent)).toEqual(["1", "2"]);
});

it("selects an option from its number key", async () => {
  const onToggleOption = vi.fn();
  await using _screen = await renderPanel({ header: "Approach", onToggleOption });

  await userEvent.keyboard("2");
  expect(onToggleOption).toHaveBeenCalledWith("question-0", "Incremental");
});

it("heads the card with the topic when the question has one", async () => {
  await using screen = await renderPanel({ header: "Approach", providerLabel: "Codex" });

  await expect.element(screen.getByText("Approach", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Codex needs an answer");
});

it("names the asking provider when the header carries no topic", async () => {
  await using screen = await renderPanel({ header: "Question 2", providerLabel: "Codex" });

  await expect.element(screen.getByText("Codex needs an answer")).toBeVisible();
});

it("falls back to the agent when no provider is known", async () => {
  await using screen = await renderPanel({ header: "" });

  await expect.element(screen.getByText("The agent needs an answer")).toBeVisible();
});
