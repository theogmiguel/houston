import { RegistryContext } from "@effect/atom-react";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@houston-app/contracts";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import { ProviderEnvironmentSection, ProviderInstanceCard } from "./ProviderInstanceCard";
import { redactedPlaceholder } from "./RedactedSensitiveText";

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

function snapshot(
  input: Pick<ServerProvider, "instanceId" | "driver" | "auth"> &
    Partial<Pick<ServerProvider, "account">>,
): ServerProvider {
  return {
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    checkedAt: "2026-12-12T12:00:00.000Z",
    models: [],
    skills: [],
    slashCommands: [],
    ...input,
  };
}

const claudeSnapshot = snapshot({
  instanceId: ProviderInstanceId.make("claude"),
  driver: ProviderDriverKind.make("claudeAgent"),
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
});

const openCodeSnapshot = snapshot({
  instanceId: ProviderInstanceId.make("opencode"),
  driver: ProviderDriverKind.make("opencode"),
  auth: { status: "unknown" },
});

async function renderCard(
  provider: ServerProvider,
  projectOverride?: {
    readonly value: boolean | undefined;
    readonly effectiveEnabled: boolean;
    readonly onChange: (next: boolean) => void;
    readonly onReset: () => void;
  },
) {
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ProviderInstanceCard
        instanceId={provider.instanceId}
        instance={{
          driver: provider.driver,
          displayName: String(provider.instanceId),
          enabled: true,
        }}
        driverOption={undefined}
        liveProvider={provider}
        mode="editor"
        onUpdate={() => {}}
        hiddenModels={[]}
        favoriteModels={[]}
        modelOrder={[]}
        onHiddenModelsChange={() => {}}
        onFavoriteModelsChange={() => {}}
        onToggleFavorite={() => {}}
        onModelOrderChange={() => {}}
        projectOverride={projectOverride}
      />
    </RegistryContext.Provider>,
    { router: false },
  );
}

const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

describe("ProviderInstanceCard account", () => {
  it("shows a Claude instance's email, plan and organization once, and no raw id", async () => {
    await using screen = await renderCard(claudeSnapshot);
    await userEvent.click(screen.getByRole("button", { name: "Toggle account email visibility" }));
    const text = document.body.textContent ?? "";
    expect(text).toContain("dev@example.com");
    expect(occurrences(text, "Max")).toBe(1);
    expect(text).toContain("Acme");
    expect(text).not.toContain("opaque-account-digest");
  });

  it("masks the account file's email when the probe reports none", async () => {
    const { email: _probeEmail, ...authWithoutEmail } = claudeSnapshot.auth;
    await using _screen = await renderCard({
      ...claudeSnapshot,
      auth: authWithoutEmail,
    });
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("dev@example.com");
    expect(text).toContain(redactedPlaceholder("dev@example.com"));
    // The headline already names the plan ("Claude Max Subscription"): it is not repeated.
    expect(occurrences(text, "Max")).toBe(1);
    expect(text).toContain("Acme");
  });

  it("masks the email on a disabled instance and never drops the account", async () => {
    await using _screen = await renderCard(claudeSnapshot, {
      value: false,
      effectiveEnabled: false,
      onChange: () => {},
      onReset: () => {},
    });
    const text = document.body.textContent ?? "";
    expect(text).toContain("Disabled");
    expect(text).not.toContain("dev@example.com");
    expect(text).toContain(redactedPlaceholder("dev@example.com"));
    expect(occurrences(text, "Max")).toBe(1);
    expect(text).toContain("Acme");
  });

  it("does not call an instance with an account unknown", async () => {
    await using _screen = await renderCard({
      ...claudeSnapshot,
      auth: { status: "authenticated" },
      account: { id: "opaque-account-digest" },
    });
    expect(document.body.textContent).not.toContain("Account unknown");
  });

  it("states Account unknown for an instance that stores no account", async () => {
    await using _screen = await renderCard(openCodeSnapshot);
    expect(document.body.textContent).toContain("Account unknown");
  });
});
