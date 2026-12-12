import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@houston-app/contracts";

import { render } from "../../../test/render";
import { ProviderAccountSummary } from "./ProviderAccountSummary";
import { ProviderEnvironmentSection } from "./ProviderInstanceCard";

const savedSecret = {
  name: "FAKE_API_KEY",
  value: "",
  sensitive: true,
  valueRedacted: true,
} as const;

describe("ProviderEnvironmentSection saved secrets", () => {
  it("requires a replacement before renaming or unlocking a stored secret", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <ProviderEnvironmentSection environment={[savedSecret]} onChange={onChange} />,
    );
    const name = screen.getByRole("textbox", { name: "Environment variable name 1" });
    const value = screen.getByLabelText("Environment variable value 1");
    const lock = screen.getByRole("button", {
      name: "Mark environment variable FAKE_API_KEY as sensitive",
    });

    await expect.element(name).toBeDisabled();
    await expect.element(lock).toBeDisabled();
    await userEvent.fill(value, "unused-draft");
    await userEvent.clear(value);
    await userEvent.tab();
    expect(onChange).not.toHaveBeenCalled();
    await expect.element(name).toBeDisabled();
    await expect.element(lock).toBeDisabled();

    await userEvent.fill(value, "fake-replacement");
    await userEvent.tab();
    expect(onChange).toHaveBeenLastCalledWith([
      { ...savedSecret, value: "fake-replacement", valueRedacted: false },
    ]);
    await expect.element(name).toBeEnabled();
    await expect.element(lock).toBeEnabled();
    await userEvent.fill(name, "RENAMED_KEY");
    await userEvent.tab();
    await userEvent.click(
      screen.getByRole("button", { name: "Mark environment variable RENAMED_KEY as sensitive" }),
    );
    expect(onChange).toHaveBeenLastCalledWith([
      { name: "RENAMED_KEY", value: "fake-replacement", sensitive: false, valueRedacted: false },
    ]);
    await userEvent.click(
      screen.getByRole("button", { name: "Remove environment variable RENAMED_KEY" }),
    );
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});

describe("ProviderAccountSummary", () => {
  const accountProvider: ServerProvider = {
    instanceId: ProviderInstanceId.make("claude"),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: {
      status: "authenticated",
      type: "claude_max_subscription",
      label: "Claude Max Subscription",
      email: "dev@example.com",
    },
    account: {
      id: "opaque-account-digest",
      email: "dev@example.com",
      plan: "Max",
      organization: "Acme",
    },
    checkedAt: "2026-12-12T12:00:00.000Z",
    models: [],
    skills: [],
    slashCommands: [],
  };

  it("shows the email on reveal, with the plan and organization and no raw id", async () => {
    await using screen = await render(<ProviderAccountSummary provider={accountProvider} />);
    await userEvent.click(screen.getByRole("button", { name: "Toggle account email visibility" }));
    expect(document.body.textContent).toContain("dev@example.com");
    expect(document.body.textContent).toContain("Max");
    expect(document.body.textContent).toContain("Acme");
    expect(document.body.textContent).not.toContain("opaque-account-digest");
  });

  it("renders nothing when the instance records no account", async () => {
    const { account: _account, ...withoutAccount } = accountProvider;
    await using _screen = await render(
      <ProviderAccountSummary
        provider={{ ...withoutAccount, auth: { status: "authenticated" } }}
      />,
    );
    expect(document.body.textContent?.trim()).toBe("");
  });
});
