import {
  DENIED_TOOL_OUTPUT,
  type AssistantDisplayItem,
  type DisplayItem,
  type PlanDisplayItem,
  type QuestionDisplayItem,
  type ThinkingDisplayItem,
  type ToolCall,
  type ToolGroupDisplayItem,
  type UiEvent,
} from './types';

const TOOL_LABELS: Record<string, string> = {
  update_plan: 'Plan',
  ask_user: 'Ask user',
  list_dir: 'List',
  read_file: 'Read',
  write_file: 'Write',
  edit_file: 'Edit',
  delete_path: 'Delete',
  shell: 'Shell',
};

/** Short human name used in group summaries, e.g. read_file -> "Read". */
export function toolDisplayName(name: string): string {
  const known = TOOL_LABELS[name];
  if (known) return known;

  const words = name.split(/[_-]+/).filter(Boolean);
  if (words.length === 0) return name || 'Tool';

  const first = words[0]!;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...words.slice(1)].join(' ');
}

/**
 * Summary for a group of tool calls, e.g. "Used 3 Read, Write, Edit".
 * The count is the total number of calls; names are unique in first-use order.
 */
export function groupLabel(calls: readonly ToolCall[]): string {
  const names: string[] = [];
  for (const call of calls) {
    const label = toolDisplayName(call.name);
    if (!names.includes(label)) names.push(label);
  }
  return `Used ${calls.length} ${names.join(', ')}`;
}

/** A group is still running while any call is unfinished or awaiting permission. */
export function isGroupRunning(group: ToolGroupDisplayItem): boolean {
  return group.calls.some((call) => call.status === 'running');
}

export function hasPendingPermission(group: ToolGroupDisplayItem): boolean {
  return group.calls.some(
    (call) => call.status === 'running' && call.permission?.state === 'pending',
  );
}

/** Number of shell commands currently executing (approved, without a result yet). */
export function countRunningShells(items: readonly DisplayItem[]): number {
  let count = 0;
  for (const item of items) {
    if (item.type !== 'toolGroup') continue;
    for (const call of item.calls) {
      if (
        call.name === 'shell' &&
        call.status === 'running' &&
        call.permission?.state !== 'pending' &&
        call.permission?.state !== 'denied'
      ) {
        count += 1;
      }
    }
  }
  return count;
}

/**
 * Pure projection from the event stream to renderable display items.
 *
 * Consecutive tool events form a single group. Assistant text, user messages,
 * errors, dividers, and `done` all close the active group so a later tool call
 * starts a new one.
 */
export function groupEvents(events: readonly UiEvent[]): DisplayItem[] {
  const items: DisplayItem[] = [];
  let current: ToolGroupDisplayItem | null = null;
  let activeThinking: ThinkingDisplayItem | null = null;
  let activeAssistant: AssistantDisplayItem | null = null;
  let lastAssistant: AssistantDisplayItem | null = null;
  let activePlan: PlanDisplayItem | null = null;
  let pendingMetrics: { durationMs?: number; tokensPerSecond?: number } | null = null;
  const planCallIds = new Set<string>();
  const hiddenCallIds = new Set<string>();

  const closeGroup = () => {
    current = null;
  };

  const closeIdleGroup = () => {
    if (!current || !isGroupRunning(current)) closeGroup();
  };

  const hasMetrics = (item: AssistantDisplayItem): boolean =>
    item.durationMs !== undefined || item.tokensPerSecond !== undefined;

  const finishAssistant = () => {
    if (activeAssistant) {
      activeAssistant.streaming = false;
      activeAssistant = null;
    }
  };

  const finishThinking = () => {
    if (activeThinking) {
      activeThinking.streaming = false;
      activeThinking = null;
    }
  };

  const applyMetrics = (
    item: AssistantDisplayItem,
    metrics: { durationMs?: number; tokensPerSecond?: number } | null,
  ) => {
    if (!metrics) return;
    if (metrics.durationMs !== undefined) item.durationMs = metrics.durationMs;
    if (metrics.tokensPerSecond !== undefined) item.tokensPerSecond = metrics.tokensPerSecond;
  };

  const ensureGroup = (callId: string): ToolGroupDisplayItem => {
    if (!current) {
      current = { type: 'toolGroup', id: `group-${callId}`, calls: [] };
      items.push(current);
    }
    return current;
  };

  const findCall = (id: string): ToolCall | undefined =>
    current?.calls.find((call) => call.id === id);

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!;

    switch (event.type) {
      case 'user_message':
        closeGroup();
        finishAssistant();
        finishThinking();
        pendingMetrics = null;
        lastAssistant = null;
        activePlan = null;
        items.push({ type: 'user', id: `user-${index}`, text: event.text });
        break;

      case 'plan':
        closeGroup();
        finishAssistant();
        pendingMetrics = null;
        if (activePlan) {
          activePlan.steps = event.steps;
        } else {
          activePlan = {
            type: 'plan',
            id: `plan-${event.id}`,
            steps: event.steps,
          };
          items.push(activePlan);
        }
        break;

      case 'question': {
        closeGroup();
        finishAssistant();
        pendingMetrics = null;
        const item: QuestionDisplayItem = {
          type: 'question',
          id: `question-${event.id}`,
          question: event.question,
          options: event.options,
        };
        items.push(item);
        break;
      }

      case 'thinking_delta':
        closeIdleGroup();
        finishAssistant();
        if (activeThinking) {
          activeThinking.text += event.text;
          activeThinking.streaming = true;
        } else {
          activeThinking = {
            type: 'thinking',
            id: `thinking-${index}`,
            text: event.text,
            streaming: true,
          };
          items.push(activeThinking);
        }
        break;

      case 'thinking': {
        closeIdleGroup();
        finishAssistant();
        if (activeThinking) {
          activeThinking.text = event.text;
          activeThinking.streaming = false;
          if (typeof event.durationMs === 'number' && event.durationMs > 0) {
            activeThinking.durationMs = event.durationMs;
          }
          activeThinking = null;
        } else {
          const item: ThinkingDisplayItem = {
            type: 'thinking',
            id: `thinking-${index}`,
            text: event.text,
            streaming: false,
            ...(typeof event.durationMs === 'number' && event.durationMs > 0
              ? { durationMs: event.durationMs }
              : {}),
          };
          items.push(item);
        }
        break;
      }

      case 'assistant_delta':
        finishThinking();
        closeIdleGroup();
        if (activeAssistant) {
          activeAssistant.text += event.text;
          activeAssistant.streaming = true;
        } else {
          activeAssistant = {
            type: 'assistant',
            id: `assistant-${index}`,
            text: event.text,
            streaming: true,
          };
          applyMetrics(activeAssistant, pendingMetrics);
          lastAssistant = activeAssistant;
          items.push(activeAssistant);
        }
        break;

      case 'assistant_text':
        finishThinking();
        closeIdleGroup();
        if (activeAssistant) {
          activeAssistant.text = event.text;
          activeAssistant.streaming = false;
          applyMetrics(activeAssistant, pendingMetrics);
          lastAssistant = activeAssistant;
          activeAssistant = null;
        } else {
          const item: AssistantDisplayItem = {
            type: 'assistant',
            id: `assistant-${index}`,
            text: event.text,
            streaming: false,
          };
          applyMetrics(item, pendingMetrics);
          lastAssistant = item;
          items.push(item);
        }
        pendingMetrics = null;
        break;

      case 'tool_start': {
        finishThinking();
        pendingMetrics = null;
        if (event.name === 'update_plan') {
          planCallIds.add(event.id);
          closeGroup();
          break;
        }
        if (event.name === 'ask_user') {
          hiddenCallIds.add(event.id);
          closeGroup();
          break;
        }
        const group = ensureGroup(event.id);
        const existing = group.calls.find((call) => call.id === event.id);
        if (existing) {
          existing.name = event.name;
          existing.args = event.args;
        } else {
          group.calls.push({
            id: event.id,
            name: event.name,
            args: event.args,
            status: 'running',
            result: null,
            permission: null,
          });
        }
        break;
      }

      case 'permission_request': {
        if (planCallIds.has(event.id) || hiddenCallIds.has(event.id)) break;
        const group = ensureGroup(event.id);
        let call = group.calls.find((entry) => entry.id === event.id);
        if (!call) {
          call = {
            id: event.id,
            name: event.name,
            args: undefined,
            status: 'running',
            result: null,
            permission: null,
          };
          group.calls.push(call);
        }
        call.permission = { state: 'pending', preview: event.preview };
        break;
      }

      case 'permission_decision': {
        if (planCallIds.has(event.id) || hiddenCallIds.has(event.id)) break;
        const call = findCall(event.id);
        if (call?.permission?.state === 'pending') {
          call.permission = {
            ...call.permission,
            state: event.decision === 'deny' ? 'denied' : 'allowed',
            decision: event.decision,
          };
        }
        break;
      }

      case 'tool_result': {
        if (planCallIds.has(event.id) || hiddenCallIds.has(event.id)) {
          planCallIds.delete(event.id);
          hiddenCallIds.delete(event.id);
          break;
        }
        const call = findCall(event.id);
        if (!call) break;

        if (event.interrupted) {
          call.result = { ok: false, output: event.output };
          call.status = 'interrupted';
          break;
        }

        const denied =
          call.permission?.state === 'denied' || event.output === DENIED_TOOL_OUTPUT;

        if (call.permission) {
          if (denied) {
            call.permission = {
              ...call.permission,
              state: 'denied',
              decision: call.permission.decision ?? 'deny',
            };
          } else if (call.permission.state === 'pending') {
            call.permission = { ...call.permission, state: 'allowed' };
          }
        }

        call.result = { ok: event.ok, output: event.output };
        call.status = event.ok ? 'success' : denied ? 'denied' : 'error';
        break;
      }

      case 'error':
        closeGroup();
        finishAssistant();
        finishThinking();
        pendingMetrics = null;
        items.push({ type: 'error', id: `error-${index}`, message: event.message });
        break;

      case 'compacted':
        closeGroup();
        finishAssistant();
        pendingMetrics = null;
        items.push({ type: 'divider', id: `divider-${index}`, label: 'Compacted' });
        break;

      case 'interrupted':
        closeGroup();
        finishAssistant();
        finishThinking();
        pendingMetrics = null;
        items.push({ type: 'divider', id: `divider-${index}`, label: 'Interrupted' });
        break;

      case 'usage': {
        const metrics: { durationMs?: number; tokensPerSecond?: number } = {};
        if (typeof event.durationMs === 'number' && event.durationMs > 0) {
          metrics.durationMs = event.durationMs;
        }
        if (typeof event.tokensPerSecond === 'number' && event.tokensPerSecond > 0) {
          metrics.tokensPerSecond = event.tokensPerSecond;
        }
        const hasAny =
          metrics.durationMs !== undefined || metrics.tokensPerSecond !== undefined;
        if (!hasAny) break;
        if (activeAssistant) {
          pendingMetrics = metrics;
          applyMetrics(activeAssistant, metrics);
        } else if (lastAssistant && !hasMetrics(lastAssistant)) {
          applyMetrics(lastAssistant, metrics);
          pendingMetrics = null;
        } else {
          pendingMetrics = null;
        }
        break;
      }

      case 'done':
        closeGroup();
        finishAssistant();
        finishThinking();
        pendingMetrics = null;
        break;
    }
  }

  return items;
}
