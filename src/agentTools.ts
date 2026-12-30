import { jsonSchema, tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { AgentEvent, PermissionDecisionEvent, PlanStep } from './events.js';
import { INTERRUPTED_TOOL_OUTPUT } from './events.js';
import type { PermissionManager } from './permissions.js';
import type { ToolDef, ToolOutcome, ToolRegistry } from './tools.js';

export const DENIED_MESSAGE = 'User denied this action.';

export interface RecordedOutcome extends ToolOutcome {
  interrupted?: boolean;
}

export interface ToolRunRuntime {
  permissions: PermissionManager;
  approval?: (input: { toolName: string; command?: string }) => boolean;
  signal?: AbortSignal;
  sessionId?: string;
  emitEvent: (event: AgentEvent, yieldEvent: boolean) => void;
  persistEvent: (event: AgentEvent | PermissionDecisionEvent) => void;
  recordOutcome: (callId: string, outcome: RecordedOutcome) => void;
  recordPlan: (callId: string, steps: PlanStep[]) => void;
  runSubagent?: (request: {
    role: 'explorer' | 'executor';
    description: string;
  }) => Promise<ToolOutcome>;
  onToolStart?: (callId: string, name: string, args: unknown) => void;
  onToolResult?: (callId: string, name: string, outcome: RecordedOutcome) => void;
  beforeToolCall?: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ block?: boolean; reason?: string; args?: Record<string, unknown> } | void>;
  afterToolResult?: (
    name: string,
    args: Record<string, unknown>,
    outcome: ToolOutcome,
  ) => Promise<ToolOutcome>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function safePreview(tool: ToolDef, args: unknown): string {
  try {
    return tool.preview(args);
  } catch {
    return tool.name;
  }
}

export function toAiTools(
  registry: ToolRegistry,
  runtime: ToolRunRuntime,
  onlyNames?: readonly string[],
): ToolSet {
  const result: ToolSet = {};
  const allowedNames = onlyNames ? new Set(onlyNames) : null;
  for (const def of registry.list()) {
    if (allowedNames && !allowedNames.has(def.name)) continue;
    const schema = def.jsonSchema
      ? (structuredClone(def.jsonSchema) as Record<string, unknown>)
      : (z.toJSONSchema(def.schema, { io: 'input' }) as Record<string, unknown>);
    delete schema.$schema;
    result[def.name] = tool({
      description: def.description,
      inputSchema: jsonSchema<Record<string, unknown>>(schema as never, {
        // Chief validates through its own registry so invalid arguments return
        // the documented example call instead of an SDK parsing error.
        validate: (value) => ({
          success: true,
          value:
            value && typeof value === 'object' && !Array.isArray(value)
              ? (value as Record<string, unknown>)
              : {},
        }),
      }),
      execute: async (rawInput, options) => {
        const callId = options.toolCallId;
        const validation = registry.validate(def.name, rawInput);
        if (!validation.ok) {
          const outcome: RecordedOutcome = { ok: false, output: validation.output };
          runtime.recordOutcome(callId, outcome);
          return outcome.output;
        }

        let args = validation.args;
        runtime.onToolStart?.(callId, def.name, args);
        let outcome: RecordedOutcome;
        const before = await runtime.beforeToolCall?.(
          def.name,
          isRecordValue(args) ? (args as Record<string, unknown>) : {},
        );
        if (before?.block) {
          outcome = {
            ok: false,
            output: before.reason ? `Blocked by extension: ${before.reason}` : 'Blocked by extension.',
          };
          runtime.recordOutcome(callId, outcome);
          runtime.onToolResult?.(callId, def.name, outcome);
          return outcome.output;
        }
        if (before?.args) args = before.args;
        let prechecked: ToolOutcome | null = null;
        if (def.precheck) {
          try {
            prechecked = await def.precheck(args);
          } catch (error) {
            prechecked = { ok: false, output: `${def.name} failed: ${errorMessage(error)}` };
          }
        }

        if (prechecked) {
          outcome = prechecked;
        } else {
          let allowed = true;
          if (def.needsPermission(args) && !runtime.permissions.isAllowed(def.name)) {
            const command =
              args && typeof args === 'object' && typeof (args as { command?: unknown }).command === 'string'
                ? (args as { command: string }).command
                : undefined;
            const needsPrompt =
              runtime.approval?.({ toolName: def.name, ...(command ? { command } : {}) }) ?? true;
            if (needsPrompt) {
              const preview = safePreview(def, args);
              const decisionPromise = runtime.permissions.request({
                id: callId,
                name: def.name,
                preview,
              });
              runtime.emitEvent(
                { type: 'permission_request', id: callId, name: def.name, preview },
                true,
              );
              const decision = await decisionPromise;
              runtime.persistEvent({ type: 'permission_decision', id: callId, decision });
              allowed = !runtime.signal?.aborted && decision !== 'deny';
            }
          }

          if (runtime.signal?.aborted) {
            outcome = { ok: false, output: INTERRUPTED_TOOL_OUTPUT, interrupted: true };
          } else if (allowed) {
            outcome = await registry.runValidated(def, args, {
              ...(runtime.signal ? { signal: runtime.signal } : {}),
              callId,
              ...(runtime.sessionId ? { sessionId: runtime.sessionId } : {}),
              ...(runtime.runSubagent ? { runSubagent: runtime.runSubagent } : {}),
            });
          } else {
            outcome = { ok: false, output: DENIED_MESSAGE };
          }
        }

        if (runtime.afterToolResult) {
          outcome = await runtime.afterToolResult(
            def.name,
            isRecordValue(args) ? (args as Record<string, unknown>) : {},
            outcome,
          );
        }
        runtime.recordOutcome(callId, outcome);
        if (def.name === 'update_plan' && outcome.ok) {
          runtime.recordPlan(callId, (args as { steps: PlanStep[] }).steps);
        }
        runtime.onToolResult?.(callId, def.name, outcome);
        return outcome.output;
      },
    });
  }
  return result;
}
