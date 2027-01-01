/** Logical tool-call identities across Pi message and execution events. */

export interface LogicalToolCallMessage {
  role?: string;
  stopReason?: string;
  content?: Array<{
    type?: string;
    id?: string;
    name?: string;
    arguments?: unknown;
  }>;
}

function json(value: unknown): string | undefined {
  try {
    return JSON.stringify(value) as string | undefined;
  } catch {
    return undefined;
  }
}

function messageSignature(message: LogicalToolCallMessage, includeArguments: boolean): string {
  return (
    json(
      (message.content ?? []).map((block) =>
        block.type === "toolCall" && !includeArguments ? { ...block, arguments: undefined } : block,
      ),
    ) ?? ""
  );
}

/**
 * Count calls once when Pi replays a retried assistant message. Identified
 * calls use id + name + arguments; an omitted-argument replay falls back to
 * the previously observed id + name. Execution events cover nested codemode
 * calls that never appear in an assistant message.
 */
export class LogicalToolCallCounter {
  private readonly identities = new Set<string>();
  private readonly knownByIdName = new Map<string, Set<string>>();
  private anonymousMessageCalls = 0;
  private anonymousExecutionCalls = 0;
  private lastMessageSignature: string | undefined;
  private lastMessageWithoutArguments: string | undefined;
  private sequence = 0;

  private remember(identity: string, id: string, name: string | undefined): void {
    this.identities.add(identity);
    const key = JSON.stringify([id, name ?? ""]);
    const known = this.knownByIdName.get(key) ?? new Set<string>();
    known.add(identity);
    this.knownByIdName.set(key, known);
  }

  private identity(
    id: string | undefined,
    name: string | undefined,
    args: unknown,
    replay: boolean,
    source: "message" | "execution",
  ): string | undefined {
    if (!id) return undefined;
    const argsJson = json(args);
    const key = JSON.stringify([id, name ?? ""]);
    const known = this.knownByIdName.get(key);
    if (argsJson !== undefined) {
      const identity = JSON.stringify([id, name ?? "", argsJson]);
      // An execution event can arrive before its message and omit arguments.
      // Upgrade that placeholder rather than counting the same call twice.
      if (known) {
        for (const previous of known) {
          if (previous.includes('"<unspecified>"')) {
            this.identities.delete(previous);
            known.delete(previous);
          }
        }
      }
      this.remember(identity, id, name);
      return identity;
    }
    if (known && known.size > 0) {
      // A replay may drop arguments. A genuinely new message with the same id
      // and no arguments is kept distinct unless it is the replay shape.
      if (source === "message" && !replay) {
        const identity = JSON.stringify([id, name ?? "", "<unspecified>", ++this.sequence]);
        this.remember(identity, id, name);
        return identity;
      }
      const identity = [...known][0];
      if (identity) {
        this.identities.add(identity);
        return identity;
      }
    }
    const identity = JSON.stringify([id, name ?? "", "<unspecified>", ++this.sequence]);
    this.remember(identity, id, name);
    return identity;
  }

  private observe(
    message: LogicalToolCallMessage | undefined,
    assembled: boolean,
    replayOverride?: { replay: boolean; withoutArguments: boolean },
  ): void {
    if (
      !message ||
      message.role !== "assistant" ||
      message.stopReason === "error" ||
      message.stopReason === "aborted"
    ) {
      return;
    }
    const signature = messageSignature(message, true);
    const withoutArguments = messageSignature(message, false);
    const replay = replayOverride?.replay ?? signature === this.lastMessageSignature;
    const replayWithoutArguments =
      replayOverride?.withoutArguments ?? withoutArguments === this.lastMessageWithoutArguments;
    for (const block of message.content ?? []) {
      if (block.type !== "toolCall") continue;
      // Same tool name with different arguments is a new call, not a replay
      // that merely omitted its arguments. Only an omitted-argument block can
      // use the without-arguments signature as replay evidence.
      const blockReplay = replay || (replayWithoutArguments && block.arguments === undefined);
      const identity = this.identity(block.id, block.name, block.arguments, blockReplay, "message");
      if (identity) this.identities.add(identity);
      // An assembled segment repeats messages already seen as message_end.
      // Without that boundary, identical id-less calls in separate turns count.
      else if (!assembled || !blockReplay) this.anonymousMessageCalls += 1;
    }
    this.lastMessageSignature = signature;
    this.lastMessageWithoutArguments = withoutArguments;
  }

  observeMessage(message: LogicalToolCallMessage | undefined): void {
    this.observe(message, false);
  }

  observeAgentEnd(messages: LogicalToolCallMessage[] | undefined): void {
    const seen = new Set<string>();
    for (const message of messages ?? []) {
      const signature = message ? messageSignature(message, true) : "";
      // Two id-less blocks with identical content in one assembled segment
      // are still two calls. Only an identified call can be deduplicated by
      // its id, name and arguments.
      const repeatedInSegment = seen.has(signature);
      seen.add(signature);
      this.observe(
        message,
        true,
        repeatedInSegment ? { replay: false, withoutArguments: false } : undefined,
      );
    }
  }

  observeExecution(toolCallId?: string, toolName?: string, args?: unknown): void {
    const identity = this.identity(toolCallId, toolName, args, false, "execution");
    if (identity) this.identities.add(identity);
    else this.anonymousExecutionCalls += 1;
  }

  get messageCount(): number {
    return this.identities.size + this.anonymousMessageCalls;
  }

  get executionCount(): number {
    return this.identities.size + this.anonymousExecutionCalls;
  }

  get count(): number {
    return Math.max(this.messageCount, this.executionCount);
  }
}
