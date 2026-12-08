import { EnvironmentId } from "@houston-app/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { useVcsStatusRefreshOnPaneVisible } from "./useVcsStatusRefreshOnPaneVisible";

const calls = vi.hoisted(() => ({
  values: [] as Array<{ environmentId: unknown; input: { cwd: string } }>,
}));

vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: (() => async (value: { environmentId: unknown; input: { cwd: string } }) => {
    calls.values.push(value);
  }) as never,
}));

const environmentId = EnvironmentId.make("environment-test");

function Probe(props: {
  readonly paneVisible: boolean;
  readonly cwd: string | null;
  readonly environmentId?: EnvironmentId | null;
}) {
  useVcsStatusRefreshOnPaneVisible(
    props.paneVisible,
    props.environmentId === undefined ? environmentId : props.environmentId,
    props.cwd,
  );
  return null;
}

describe("useVcsStatusRefreshOnPaneVisible", () => {
  it("refreshes only on a hidden-to-visible transition, once per show", async () => {
    calls.values = [];
    await using screen = await render(<Probe paneVisible cwd="/repo" />, { router: false });
    // Mounting visible is covered by the subscription's own read.
    expect(calls.values).toEqual([]);

    await screen.rerender(<Probe paneVisible={false} cwd="/repo" />);
    await screen.rerender(<Probe paneVisible={false} cwd="/other" />);
    expect(calls.values).toEqual([]);

    await screen.rerender(<Probe paneVisible cwd="/other" />);
    expect(calls.values).toEqual([{ environmentId, input: { cwd: "/other" } }]);

    // Staying visible, including a cwd change, is the subscription's own read again.
    await screen.rerender(<Probe paneVisible cwd="/third" />);
    expect(calls.values).toHaveLength(1);

    await screen.rerender(<Probe paneVisible={false} cwd="/third" />);
    await screen.rerender(<Probe paneVisible cwd="/third" />);
    expect(calls.values).toEqual([
      { environmentId, input: { cwd: "/other" } },
      { environmentId, input: { cwd: "/third" } },
    ]);
  });

  it("shares one in-flight refresh across surfaces of the same checkout", async () => {
    calls.values = [];
    const pair = (paneVisible: boolean) => (
      <>
        <Probe paneVisible={paneVisible} cwd="/repo" />
        <Probe paneVisible={paneVisible} cwd="/repo" />
      </>
    );
    await using screen = await render(pair(false), { router: false });
    await screen.rerender(pair(true));
    expect(calls.values).toEqual([{ environmentId, input: { cwd: "/repo" } }]);
  });

  it("does not refresh without a checkout to read", async () => {
    calls.values = [];
    await using screen = await render(<Probe paneVisible={false} cwd={null} />, {
      router: false,
    });
    await screen.rerender(<Probe paneVisible cwd={null} />);
    await screen.rerender(<Probe paneVisible={false} cwd="/repo" environmentId={null} />);
    await screen.rerender(<Probe paneVisible cwd="/repo" environmentId={null} />);
    expect(calls.values).toEqual([]);
  });
});
