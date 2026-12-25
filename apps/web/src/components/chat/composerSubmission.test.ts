import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  EnvironmentId,
  MessageId,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  ThreadId,
} from "@houston-app/contracts";
import {
  expandAssistantCitationsForProvider,
  serializeAssistantCitation,
} from "@houston-app/shared/assistantCitations";
import { wrapSkillBlock } from "@houston-app/shared/composerSkillBlock";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  dispatchShellCommandSubmission,
  getComposerPromptLengthValidationMessage,
  submitComposerDraft,
} from "./composerSubmission";

const assistantCitation = {
  version: 1 as const,
  environmentId: EnvironmentId.make("source-environment"),
  threadId: ThreadId.make("source-thread"),
  messageId: MessageId.make("source-message"),
  text: "Keep the parser shared.",
  start: 0,
  end: 23,
  prefix: "",
  suffix: "",
};

describe("expanded skill length", () => {
  it("counts the skill text and not its fence", () => {
    const body = "x".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
    const wrapped = wrapSkillBlock("tdd", body);
    expect(wrapped.length).toBeGreaterThan(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
    expect(getComposerPromptLengthValidationMessage(wrapped)).toBeNull();
    expect(getComposerPromptLengthValidationMessage(`${wrapped}\nmore`)).toContain(
      "over the 120,000-character limit",
    );
  });
});

describe("submitComposerDraft", () => {
  it("keeps an oversized draft editable and sends a corrected follow-up", () => {
    let draft = "x".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 1);
    let validationMessage: string | null = null;
    const dispatchedDrafts: string[] = [];
    const preventDefault = vi.fn();

    const submit = () => {
      const result = submitComposerDraft({
        prompt: draft,
        submissionTarget: "provider-turn",
        event: { preventDefault },
        onSend: () => {
          dispatchedDrafts.push(draft);
        },
      });
      validationMessage = result.validationMessage;
    };

    submit();

    expect(dispatchedDrafts).toEqual([]);
    expect(draft).toHaveLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 1);
    expect(validationMessage).toBe(
      "Prompt is 1 character over the 120,000-character limit. Shorten or split it before sending.",
    );
    expect(preventDefault).toHaveBeenCalledOnce();

    draft = "Corrected prompt";
    submit();

    expect(dispatchedDrafts).toEqual(["Corrected prompt"]);
    expect(validationMessage).toBeNull();
  });

  it("blocks when appended context pushes the provider input over the shared limit", () => {
    const draft = "x".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
    const onSend = vi.fn();

    const result = submitComposerDraft({
      prompt: draft,
      providerInput: `${draft}\n\nTerminal context`,
      submissionTarget: "provider-turn",
      event: undefined,
      onSend,
    });

    expect(result).toEqual({
      validationMessage:
        "Prompt is 18 characters over the 120,000-character limit. Shorten or split it before sending.",
      didDispatch: false,
    });
    expect(draft).toHaveLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
    expect(onSend).not.toHaveBeenCalled();

    const correctedResult = submitComposerDraft({
      prompt: "Corrected prompt",
      providerInput: "Corrected prompt\n\nShort terminal context",
      submissionTarget: "provider-turn",
      event: undefined,
      onSend,
    });

    expect(correctedResult).toEqual({ validationMessage: null, didDispatch: true });
    expect(onSend).toHaveBeenCalledOnce();
  });

  it("does not finish submission when the send boundary rejects composed provider input", () => {
    const preventDefault = vi.fn();

    const result = submitComposerDraft({
      prompt: "Sendable raw draft",
      submissionTarget: "provider-turn",
      event: { preventDefault },
      onSend: () => false,
    });

    expect(result).toEqual({ validationMessage: null, didDispatch: false });
    expect(preventDefault).toHaveBeenCalledOnce();
  });

  it.each(["draft", "composed provider input"])(
    "blocks a %s when citation expansion exceeds the shared limit",
    (source) => {
      const citation = serializeAssistantCitation(assistantCitation);
      const followUp = `Explain ${citation}\n\nTerminal context`;
      const providerInput = `${"x".repeat(
        PROVIDER_SEND_TURN_MAX_INPUT_CHARS -
          expandAssistantCitationsForProvider(followUp).length +
          1,
      )}${followUp}`;
      const onSend = vi.fn();
      const preventDefault = vi.fn();

      expect(providerInput.length).toBeLessThan(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
      const result = submitComposerDraft({
        prompt: source === "draft" ? providerInput : "Explain the quote",
        ...(source === "composed provider input" ? { providerInput } : {}),
        submissionTarget: "provider-turn",
        event: { preventDefault },
        onSend,
      });

      expect(result).toEqual({
        validationMessage:
          "Prompt is 1 character over the 120,000-character limit. Shorten or split it before sending.",
        didDispatch: false,
      });
      expect(onSend).not.toHaveBeenCalled();
      expect(preventDefault).toHaveBeenCalledOnce();
    },
  );

  it("keeps the encoded-message limit when citation expansion is shorter", () => {
    const citation = serializeAssistantCitation({
      ...assistantCitation,
      text: "é".repeat(ASSISTANT_CITATION_MAX_TEXT_LENGTH),
      end: ASSISTANT_CITATION_MAX_TEXT_LENGTH,
    });
    const draft = `${"x".repeat(
      PROVIDER_SEND_TURN_MAX_INPUT_CHARS - citation.length + 1,
    )}${citation}`;
    const onSend = vi.fn();

    expect(expandAssistantCitationsForProvider(draft).length).toBeLessThan(
      PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
    );
    const result = submitComposerDraft({
      prompt: draft,
      submissionTarget: "provider-turn",
      event: undefined,
      onSend,
    });

    expect(result).toEqual({
      validationMessage:
        "Prompt is 1 character over the 120,000-character limit. Shorten or split it before sending.",
      didDispatch: false,
    });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("sends canonical citations when expanded input fits exactly after trimming", () => {
    const citation = serializeAssistantCitation(assistantCitation);
    const draft = ` ${"x".repeat(
      PROVIDER_SEND_TURN_MAX_INPUT_CHARS - expandAssistantCitationsForProvider(citation).length,
    )}${citation} \n`;
    const dispatchedDrafts: string[] = [];

    const result = submitComposerDraft({
      prompt: draft,
      submissionTarget: "provider-turn",
      event: undefined,
      onSend: () => {
        dispatchedDrafts.push(draft);
      },
    });

    expect(result).toEqual({ validationMessage: null, didDispatch: true });
    expect(dispatchedDrafts).toEqual([draft]);
    expect(dispatchedDrafts[0]).toContain(citation);
    expect(dispatchedDrafts[0]).not.toContain("<assistant_citations>");
  });

  it("does not apply citation-expanded prompt limits to pending user input answers", () => {
    const citation = serializeAssistantCitation(assistantCitation);
    const answer = `${"x".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS - citation.length)}${citation}`;
    const onSend = vi.fn();

    expect(expandAssistantCitationsForProvider(answer).length).toBeGreaterThan(
      PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
    );
    const result = submitComposerDraft({
      prompt: answer,
      submissionTarget: "pending-user-input",
      event: undefined,
      onSend,
    });

    expect(result).toEqual({ validationMessage: null, didDispatch: true });
    expect(onSend).toHaveBeenCalledOnce();
  });
});

describe("dispatchShellCommandSubmission", () => {
  it("sends !command to the terminal and never to the agent", () => {
    const runShellCommand = vi.fn<(command: string) => void>();
    const onUnavailable = vi.fn();
    const onSend = vi.fn();

    const handled = dispatchShellCommandSubmission({
      prompt: "!sudo apt install foo",
      blocked: false,
      runShellCommand,
      onUnavailable,
    });

    // The caller sends to the agent only when this returns false.
    if (!handled) onSend();
    expect(handled).toBe(true);
    expect(runShellCommand).toHaveBeenCalledExactlyOnceWith("sudo apt install foo");
    expect(onUnavailable).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("keeps ordinary, escaped and pending-answer text on the agent path", () => {
    const runShellCommand = vi.fn<(command: string) => void>();

    for (const prompt of ["hello", "\\!ls", " !ls", "!git status\nsecond line"]) {
      expect(dispatchShellCommandSubmission({ prompt, blocked: false, runShellCommand })).toBe(
        false,
      );
    }
    expect(
      dispatchShellCommandSubmission({
        prompt: "!ls",
        blocked: true,
        runShellCommand,
      }),
    ).toBe(false);
    expect(runShellCommand).not.toHaveBeenCalled();
  });

  it("reports the missing terminal instead of running the command", () => {
    const onUnavailable = vi.fn();

    expect(
      dispatchShellCommandSubmission({
        prompt: "!ls",
        blocked: false,
        runShellCommand: undefined,
        onUnavailable,
      }),
    ).toBe(true);
    expect(onUnavailable).toHaveBeenCalledOnce();
  });
});
