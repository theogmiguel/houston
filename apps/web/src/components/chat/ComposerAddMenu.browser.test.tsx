import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { ComposerAddMenu } from "./ComposerAddMenu";

function menu(overrides: Partial<Parameters<typeof ComposerAddMenu>[0]> = {}) {
  return (
    <TooltipProvider>
      <ComposerAddMenu
        addComposerAttachments={async () => true}
        focusComposer={() => {}}
        onInsert={() => {}}
        canAttach
        canMention
        canUseSkills
        canRunTerminalCommand
        dictate={null}
        {...overrides}
      />
    </TooltipProvider>
  );
}

const item = (name: RegExp) => page.getByRole("menuitem", { name });
const open = () => page.getByRole("button", { name: "Add to the message" }).click();

it("types the trigger of the picked entry", async () => {
  const onInsert = vi.fn();
  await using _screen = await render(menu({ onInsert }), { router: false });

  await open();
  await item(/Mention/).click();

  expect(onInsert).toHaveBeenCalledWith("@");
});

it("leaves out what the composer cannot do", async () => {
  await using _screen = await render(
    menu({ canAttach: false, canUseSkills: false, canRunTerminalCommand: false }),
    { router: false },
  );

  await open();

  await expect.element(item(/Mention/)).toBeVisible();
  await expect.element(item(/Files and images/)).not.toBeInTheDocument();
  await expect.element(item(/Skill/)).not.toBeInTheDocument();
  await expect.element(item(/Terminal command/)).not.toBeInTheDocument();
});

it("says why dictation is off", async () => {
  await using _screen = await render(
    menu({
      dictate: {
        shortcutLabel: null,
        unavailableReason: "No microphone found",
        onStart: () => {},
      },
    }),
    { router: false },
  );

  await open();

  await expect.element(item(/Dictate/)).toHaveAttribute("aria-disabled", "true");
  await expect.element(page.getByText("No microphone found")).toBeVisible();
});

it("renders nothing when there is nothing to add", async () => {
  await using screen = await render(
    menu({
      canAttach: false,
      canMention: false,
      canUseSkills: false,
      canRunTerminalCommand: false,
    }),
    { router: false },
  );

  expect(screen.container.querySelector("button")).toBeNull();
});
