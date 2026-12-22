export type LifecycleEventName =
  | 'session_start'
  | 'tool_call'
  | 'tool_result'
  | 'session_before_compact'
  | 'session_shutdown';

export interface LifecycleEventMap {
  session_start: { projectRoot: string; model: string };
  tool_call: { toolName: string; input: Record<string, unknown> };
  tool_result: { toolName: string; input: Record<string, unknown>; ok: boolean; output: string };
  session_before_compact: { messages: unknown[]; customInstructions?: string };
  session_shutdown: { projectRoot: string };
}

export type EventResult = { block?: boolean; reason?: string; modify?: Record<string, unknown> } | void;

export type LifecycleHandler<K extends LifecycleEventName> = (
  data: LifecycleEventMap[K],
) => EventResult | Promise<EventResult>;

export interface EmitResult<K extends LifecycleEventName> {
  blocked: boolean;
  reason?: string;
  data: LifecycleEventMap[K];
  results: Exclude<EventResult, void>[];
}

/** Small ordered event bus for cross-cutting harness extensions. */
export class EventBus {
  private readonly handlers = new Map<LifecycleEventName, Array<LifecycleHandler<any>>>();

  on<K extends LifecycleEventName>(event: K, handler: LifecycleHandler<K>): () => void {
    const list = this.handlers.get(event) ?? [];
    list.push(handler);
    this.handlers.set(event, list);
    return () => {
      const current = this.handlers.get(event);
      if (!current) return;
      const index = current.indexOf(handler);
      if (index >= 0) current.splice(index, 1);
    };
  }

  async emit<K extends LifecycleEventName>(
    event: K,
    data: LifecycleEventMap[K],
  ): Promise<EmitResult<K>> {
    let current = data;
    const results: Exclude<EventResult, void>[] = [];
    for (const handler of this.handlers.get(event) ?? []) {
      const result = await handler(current);
      if (!result) continue;
      results.push(result);
      if (result.modify) {
        current = { ...current, ...result.modify } as LifecycleEventMap[K];
      }
      if (result.block) {
        return {
          blocked: true,
          ...(result.reason ? { reason: result.reason } : {}),
          data: current,
          results,
        };
      }
    }
    return { blocked: false, data: current, results };
  }
}

export function createEventBus(): EventBus {
  return new EventBus();
}
