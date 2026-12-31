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

function callIdentity(
  id: string | undefined,
  name: string | undefined,
  args: unknown,
  requireArgs: boolean,
): string | undefined {
  if (!id) return undefined;
  let argsJson: string | undefined;
  try {
    argsJson = JSON.stringify(args) as string;
  } catch {
    // An unexpressible argument value cannot identify a replay.
  }
  if (requireArgs && argsJson === undefined) return undefined;
  // Providers can restart ids between requests. The existing segment fold uses
  // id + name + arguments; execution events may omit args, so their fallback is
  // id + name rather than making every replay look new.
  return JSON.stringify([id, name ?? "", argsJson ?? "<unspecified>"]);
}

/** Count each call once when Pi replays a retried assistant message.
 * Execution events remain a separate source for nested codemode calls; the
 * larger of the two sources covers both shapes without counting a parent and
 * its execution event twice. */
export class LogicalToolCallCounter {
  private readonly messageIdentities = new Set<string>();
  private readonly executionIdentities = new Set<string>();
  private anonymousMessageCalls = 0;
  private anonymousExecutionCalls = 0;

  observeMessage(message: LogicalToolCallMessage | undefined): void {
    if (
      !message ||
      message.role !== "assistant" ||
      message.stopReason === "error" ||
      message.stopReason === "aborted"
    ) {
      return;
    }
    for (const block of message.content ?? []) {
      if (block.type !== "toolCall") continue;
      const identity = callIdentity(block.id, block.name, block.arguments, true);
      if (identity) this.messageIdentities.add(identity);
      else this.anonymousMessageCalls += 1;
    }
  }

  observeExecution(toolCallId?: string, toolName?: string, args?: unknown): void {
    const identity = callIdentity(toolCallId, toolName, args, false);
    if (identity) this.executionIdentities.add(identity);
    else this.anonymousExecutionCalls += 1;
  }

  get messageCount(): number {
    return this.messageIdentities.size + this.anonymousMessageCalls;
  }

  get executionCount(): number {
    return this.executionIdentities.size + this.anonymousExecutionCalls;
  }

  get count(): number {
    return Math.max(this.messageCount, this.executionCount);
  }
}
