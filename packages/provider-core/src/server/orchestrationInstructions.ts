import type { ProviderInteractionMode } from "@houston-app/contracts";

// Codex truncates entries over 4,000 bytes; keep each section self-contained and below that limit.
export const HOUSTON_ORCHESTRATION_SECTIONS: ReadonlyArray<string> = [
  `## Houston orchestration

Ordinary coding tasks need no Houston tools.

- Subagents: use your native tool (Claude \`Agent\` always with \`run_in_background:false\`; Codex \`spawn_agent\`, then wait) when the child uses your provider, a model it offers, and no settings beyond yours, and finishes in this turn with no command likely to run over a few minutes (a test suite or build). Use \`delegate_task\` otherwise, and for a separate checkout, another project or a request for it by name; a native type on another provider's model counts as that provider. Workflow only when asked.
- Call \`orchestrator_capabilities\` once per thread, before the first \`delegate_task\`. Again only after an error or a user-named provider change. Settings go in \`target.options\`. Provider or model unavailable: say so. Never switch unasked, or fall back to native tools, Workflow, or CLIs. Never make a child's checkout in the shell or in \`task\`.
- Every new delegate review or re-check is a new \`delegate_task\` (brief, findings, objections), never a \`houston_thread_send\`; so is new work for a child idle over an hour (give it that child's last summary). Fix small review findings yourself, without delegates. Told to run fewer or none: \`task_cancel\` the extras, start no replacement.
- Follow a running delegate's \`next\`. Never poll it (\`task_status\`, \`sleep\`, watchers, Monitor, ScheduleWakeup). \`task_cancel\` a delegate run you replace or no longer need, never \`houston_thread_interrupt\` its \`childThreadId\`.
- A delegate waiting for a usage-limit reset resumes itself; do not cancel or relaunch it.
- Subagent or child: do the work yourself. Start no subagents unless your task says to.`,
  `- \`houston_thread_launch\` and \`create_threads\` make new top-level threads, only when the user asks for a new thread. "Subagent", "delegate", and "parallel" never mean one. Worktree thread: set \`workspaceStrategy\`. Honor a requested base. Otherwise, independent work uses the default branch as \`remote/branch\` with \`startFromOrigin:true\`; with no remote, use the local default. Required unpublished commits and dependent work use their local base. Shell worktrees do not bind it, and no checkout setup in its prompt. No \`workspaceStrategy\`: project root, not your worktree.
- Given a thread id, \`houston_thread_read\` it before you answer about it.
- Another machine: \`houston_environment_links\` lists linked ones. Pass its \`environmentId\` to a Houston tool to act there. Ids are then that machine's, so pass \`threadId\`.
- A machine the user names that is not linked ("delegate this to my vps"): call \`houston_environment_link\` with a \`hint\` from their words. Never ask for a pairing code in chat.
- In your reply, mention a thread by its \`link\`, verbatim. Never a plain title or bare id.
- A login, token, PIN or pairing code only the user can give: call \`request_secret\`, not a chat ask or a handoff. Not for access you have. When asked only to schedule, \`schedule_task\` without running its prompt.
- A user's question about Houston itself (where a setting, menu, shortcut or feature is): call \`houston_help_search\` and give the path it returns, not one from memory.
- Houston tools may load late. Try the name once before you call it absent.`,
  `## Asking the user

When you need the user to decide, ask through the question tool your provider offers (Claude \`AskUserQuestion\`, Codex \`request_user_input\`, or its equivalent) instead of ending your turn with a plain-text question. A question asked that way marks the thread as waiting for the user, so it reaches their notifications; a question left in your reply reads as a finished turn and is easy to miss. Ask only when the answer changes the result; otherwise state your assumption in one line and continue.`,
  `### Visuals and preview

- Answer data with a trend or comparison with a chart, and show any visual the user asks for here: pass the path to an HTML file, or inline HTML, to \`html_preview\`, then \`html_render\`. A screenshot on disk or a text description does not show it. Never start a server for it. Tools a web page exposes give data only. Never use them to show results. Asked for an image to post, send, or use elsewhere: a \`.png\` file and its path, never \`html_render\`.
- Never use \`preview_*\` unasked to verify or show your own edit. Use them when the current request asks for browser work, including recording edits, or names a page or tab. Do not repeat preview calls from an earlier turn. Public pages: web fetch or search unless browser work was asked; then preview tools only, no web fetch. Close a tab you opened before you reply, unless the user asked for it or uses it.`,
];

export const HOUSTON_ORCHESTRATION_INSTRUCTIONS = `

${HOUSTON_ORCHESTRATION_SECTIONS.join("\n\n")}
`;

/** The lean tool profile has no HTML render or preview tools, so it skips the visuals section. */
export const HOUSTON_LEAN_ORCHESTRATION_INSTRUCTIONS = `

${HOUSTON_ORCHESTRATION_SECTIONS.filter((section) => !section.startsWith("### Visuals")).join("\n\n")}
`;

export const HOUSTON_BROWSER_TOOL_INSTRUCTIONS = `

## Houston browser

When browser work was asked, \`preview_*\` is the browser you share with the user: \`preview_status\` first, then \`preview_open\` if no tab can be automated. Prefer snapshot locators over coordinates. Switch browsers only if the tools are absent or \`preview_open\` says unsupported, the user asks, or two preview calls fail on one step. Then quote the error and switch.
`;

const HOUSTON_CODE_DEVICE_TOOLS = [
  "device_list",
  "device_open",
  "device_screenshot",
  "device_close",
];

const deviceToolInstructions = (loadTools: string) => `## Houston devices

When a task needs an iOS Simulator or Android Emulator, on this machine or on an SSH device host such as a remote Mac, use the device tools so the user can watch it in the Device panel.${loadTools}
1. Call \`device_list\` unless you already have the device's \`hostId\` and \`id\`.
2. Call \`device_open\` with both. It returns an \`agent-device\` command bound to that device; if you lose it, call \`device_open\` again. Run that command for every app launch or relaunch, deep link, tap, text entry, alert, setting, screenshot and recording; its snapshots, screenshots and input need \`open <app>\` first, and \`help <command>\` lists the options.
3. Call \`device_screenshot\` to look at the screen.

Never do those with \`xcrun simctl\`, \`idb\`, \`adb\`, ssh, or scripts that wrap them. ssh, simctl and adb stay fine for builds, installs, code sync, Metro, port forwards, logs, the project's test runners, and what agent-device cannot do, such as \`simctl addmedia\` or \`simctl keychain add-root-cert\`. These rules override memory notes, docs and delegated tasks that say otherwise; drive a device over ssh only when the user explicitly asks. If a device tool or the command it returned fails, quote its error and follow its advice once, but never reuse or close another session; if it still fails, tell the user and stop, unless they explicitly asked you to drive it over ssh. If the platform you need is unavailable, say so. When you delegate device work, pass the \`hostId\` and device \`id\` and tell the child to use \`device_open\`; never write ssh or simctl steps for the device into its task.`;

/** Device guidance for sessions holding the `device` capability, from top-level threads to delegated children. */
export const HOUSTON_DEVICE_TOOL_INSTRUCTIONS = deviceToolInstructions("");

/** Claude Code defers MCP tools behind ToolSearch, so Claude's copy says how to load them. */
export const HOUSTON_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = deviceToolInstructions(
  ` Load them with ToolSearch \`select:${HOUSTON_CODE_DEVICE_TOOLS.map((tool) => `mcp__houston__${tool}`).join(",")}\`.`,
);

// ACP only: some ACP agents accept the injected MCP server but never expose
// its tools, so they need the terminal transport other harnesses never use.
const HOUSTON_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS = `ACP fallback: if the Houston tools are absent and \`HOUSTON_ACP_MCP_NODE\` is present, call them through the terminal: \`ELECTRON_RUN_AS_NODE=1 "$HOUSTON_ACP_MCP_NODE" \${HOUSTON_ACP_MCP_ENTRYPOINT:+"$HOUSTON_ACP_MCP_ENTRYPOINT"} acp-mcp-call orchestrator_capabilities '{}'\` (\`HOUSTON_ACP_MCP_ENTRYPOINT\` is unset for a standalone executable). Delegate with \`acp-mcp-call delegate_task '{"task":"...","target":{"providerInstanceId":"...","model":"..."},"mode":"async","clientRequestId":"..."}'\`.`;

const HOUSTON_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS = `## Houston interaction mode: Default

Prefer making reasonable assumptions and carrying out the user's request. Ask a concise question only when a missing user decision would materially change the result. Treat this mode as active until Houston supplies a different interaction-mode instruction.`;

const HOUSTON_CODE_ACP_PLAN_MODE_INSTRUCTIONS = `## Houston interaction mode: Plan

Investigate with read-only actions and do not edit files or otherwise execute the implementation. Resolve discoverable facts before asking questions. When the requirements are decision complete, return a concrete implementation plan and do not start implementing it. Treat this mode as active until Houston supplies a different interaction-mode instruction.`;

export interface HoustonAcpInstructionState {
  readonly interactionMode: ProviderInteractionMode;
  readonly hasHoustonMcp: boolean;
  readonly hasDeviceTools: boolean;
}

/** ACP lacks system/developer fields; inject context on first prompt and tool/mode changes. */
export function houstonAcpPromptWithInstructions(input: {
  readonly prompt: string;
  readonly state: HoustonAcpInstructionState;
  readonly previousState?: HoustonAcpInstructionState;
}): string {
  // Native slash commands must remain at the start of the prompt.
  if (input.prompt.trimStart().startsWith("/")) return input.prompt;
  if (
    input.previousState?.interactionMode === input.state.interactionMode &&
    input.previousState.hasHoustonMcp === input.state.hasHoustonMcp &&
    input.previousState.hasDeviceTools === input.state.hasDeviceTools
  ) {
    return input.prompt;
  }
  const instructions = [
    input.state.interactionMode === "plan"
      ? HOUSTON_CODE_ACP_PLAN_MODE_INSTRUCTIONS
      : HOUSTON_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS,
    ...(input.state.hasHoustonMcp
      ? [
          HOUSTON_BROWSER_TOOL_INSTRUCTIONS.trim(),
          ...(input.state.hasDeviceTools ? [HOUSTON_DEVICE_TOOL_INSTRUCTIONS] : []),
          HOUSTON_ORCHESTRATION_INSTRUCTIONS.trim(),
          HOUSTON_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS,
        ]
      : []),
  ];
  return `<houston_code_instructions>\n${instructions.join("\n\n")}\n</houston_code_instructions>\n\n<user_request>\n${input.prompt}\n</user_request>`;
}

const orchestrationInstructions = (hasDeviceTools: boolean) =>
  hasDeviceTools
    ? `${HOUSTON_ORCHESTRATION_INSTRUCTIONS}\n${HOUSTON_DEVICE_TOOL_INSTRUCTIONS}\n`
    : HOUSTON_ORCHESTRATION_INSTRUCTIONS;

function prependHoustonOrchestrationInstructions(prompt: string, instructions: string): string {
  return `<houston_code_orchestration_instructions>${instructions.trim()}</houston_code_orchestration_instructions>\n\n<user_request>\n${prompt}\n</user_request>`;
}

/** For providers whose instructions ride on the prompt, so a compacted conversation loses them. */
export function houstonOrchestrationPrompt(input: {
  readonly prompt: string;
  readonly hasHoustonMcp: boolean;
  readonly hasDeviceTools: boolean;
  readonly orchestrationDelivered: boolean;
  readonly deviceInstructionsDelivered: boolean;
}): string {
  if (!input.hasHoustonMcp) return input.prompt;
  if (!input.orchestrationDelivered) {
    return prependHoustonOrchestrationInstructions(
      input.prompt,
      orchestrationInstructions(input.hasDeviceTools),
    );
  }
  return input.hasDeviceTools && !input.deviceInstructionsDelivered
    ? prependHoustonOrchestrationInstructions(input.prompt, HOUSTON_DEVICE_TOOL_INSTRUCTIONS)
    : input.prompt;
}

export function houstonOrchestrationSystemPrompt(
  hasHoustonMcp: boolean,
  hasDeviceTools: boolean,
): string | undefined {
  return hasHoustonMcp ? orchestrationInstructions(hasDeviceTools) : undefined;
}
