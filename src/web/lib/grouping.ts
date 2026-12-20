import {
  DENIED_TOOL_OUTPUT,
  type AssistantDisplayItem,
  type DisplayItem,
  type ToolCall,
  type ToolGroupDisplayItem,
  type UiEvent,
} from './types';

const TOOL_LABELS: Record<string, string> = {
  list_dir: 'List',
  read_file: 'Read',
  write_file: 'Write',
  edit_file: 'Edit',
  delete_path: 'Delete',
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
  let activeAssistant: AssistantDisplayItem | null = null;

  const closeGroup = () => {
    current = null;
  };

  const closeAssistant = () => {
    activeAssistant = null;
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
        closeAssistant();
        items.push({ type: 'user', id: `user-${index}`, text: event.text });
        break;

      case 'assistant_delta':
        closeGroup();
        if (activeAssistant) {
          activeAssistant.text += event.text;
        } else {
          activeAssistant = { type: 'assistant', id: `assistant-${index}`, text: event.text };
          items.push(activeAssistant);
        }
        break;

      case 'assistant_text':
        closeGroup();
        if (activeAssistant) {
          activeAssistant.text = event.text;
          activeAssistant = null;
        } else {
          items.push({ type: 'assistant', id: `assistant-${index}`, text: event.text });
        }
        break;

      case 'tool_start': {
        closeAssistant();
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
        closeAssistant();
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
        closeAssistant();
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
        closeAssistant();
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
        closeAssistant();
        items.push({ type: 'error', id: `error-${index}`, message: event.message });
        break;

      case 'compacted':
        closeGroup();
        closeAssistant();
        items.push({ type: 'divider', id: `divider-${index}`, label: 'Compacted' });
        break;

      case 'interrupted':
        closeGroup();
        closeAssistant();
        items.push({ type: 'divider', id: `divider-${index}`, label: 'Interrupted' });
        break;

      case 'usage':
        break;

      case 'done':
        closeGroup();
        closeAssistant();
        break;
    }
  }

  return items;
}
