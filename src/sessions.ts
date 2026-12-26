import { randomUUID } from 'node:crypto';
import type { Message } from 'ollama';
import type { StepEntries, StepResult, StoredMessage } from './db.js';
import {
  INTERRUPTED_TOOL_OUTPUT,
  type UiEvent,
} from './events.js';

export interface SessionDatabase {
  recordModelCall?(sessionId: string, kind: 'run' | 'title', durationMs: number, outcome: string, detail?: Record<string, unknown>): void;
  listEvents(sessionId: string): UiEvent[];
  listMessages(sessionId: string): Message[];
  appendStep(sessionId: string, entries: StepEntries): StepResult;
}

interface PendingEventCall {
  id: string;
  name: string;
  order: number;
  resolved: boolean;
}

interface PendingMessageCall {
  name: string;
  args: unknown;
}

function findUnfinishedEventCalls(events: readonly UiEvent[]): Array<{ id: string; name: string }> {
  const calls = new Map<string, PendingEventCall>();
  let order = 0;

  for (const event of events) {
    if (event.type === 'tool_start') {
      const existing = calls.get(event.id);
      if (existing) {
        existing.name = event.name;
      } else {
        calls.set(event.id, { id: event.id, name: event.name, order: order++, resolved: false });
      }
    } else if (event.type === 'permission_request') {
      const existing = calls.get(event.id);
      if (existing) {
        existing.name = event.name;
      } else {
        calls.set(event.id, { id: event.id, name: event.name, order: order++, resolved: false });
      }
    } else if (event.type === 'tool_result') {
      const existing = calls.get(event.id);
      if (existing) existing.resolved = true;
    }
  }

  return [...calls.values()]
    .filter((call) => !call.resolved)
    .sort((a, b) => a.order - b.order)
    .map(({ id, name }) => ({ id, name }));
}

function findUnfinishedMessageCalls(messages: readonly Message[]): PendingMessageCall[] {
  const unfinished: PendingMessageCall[] = [];

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    const toolCalls = message.tool_calls;
    if (message.role !== 'assistant' || !toolCalls || toolCalls.length === 0) continue;

    let consumed = 0;
    let next = index + 1;
    while (next < messages.length && messages[next]!.role === 'tool') {
      consumed += 1;
      next += 1;
    }

    for (const call of toolCalls.slice(consumed)) {
      unfinished.push({
        name: call.function?.name ?? '',
        args: call.function?.arguments ?? {},
      });
    }
  }

  return unfinished;
}

/**
 * Repair a session left unfinished by a crash or cancelled run.
 *
 * Every tool call or permission request without a matching tool_result gets an
 * interrupted result event, and every tool call without a tool message gets an
 * interrupted tool message so the model context remains valid. Both rows are
 * appended in a single transaction. Returns true when something was repaired.
 */
export function repairInterruptedSession(db: SessionDatabase, sessionId: string): boolean {
  const events = db.listEvents(sessionId);
  const messages = db.listMessages(sessionId);
  const missingEventCalls = findUnfinishedEventCalls(events);
  const missingMessageCalls = findUnfinishedMessageCalls(messages);
  const repairCount = Math.max(missingEventCalls.length, missingMessageCalls.length);
  if (repairCount === 0) return false;

  const repairEvents: UiEvent[] = [];
  const repairMessages: StoredMessage[] = [];

  for (let index = 0; index < repairCount; index += 1) {
    const eventCall = missingEventCalls[index];
    const messageCall = missingMessageCalls[index];
    const name = messageCall?.name || eventCall?.name || 'tool';
    let id = eventCall?.id;

    if (!id) {
      id = `call_${randomUUID()}`;
      repairEvents.push({
        type: 'tool_start',
        id,
        name,
        args: messageCall?.args ?? {},
      });
    }

    repairEvents.push({
      type: 'tool_result',
      id,
      ok: false,
      output: INTERRUPTED_TOOL_OUTPUT,
      interrupted: true,
    });
    repairMessages.push({
      role: 'tool',
      tool_name: name,
      content: INTERRUPTED_TOOL_OUTPUT,
    });
  }

  db.appendStep(sessionId, { events: repairEvents, messages: repairMessages });
  return true;
}

/** Repair every interrupted session, e.g. when the server starts. */
export function repairAllSessions(
  db: SessionDatabase & { listSessions(): Array<{ id: string }> },
): number {
  let repaired = 0;
  for (const session of db.listSessions()) {
    if (repairInterruptedSession(db, session.id)) repaired += 1;
  }
  return repaired;
}
