import type { PermissionDecision } from './events.js';

export interface PermissionPrompt {
  id: string;
  name: string;
  preview: string;
}

interface PendingPermission {
  name: string;
  resolve: (decision: PermissionDecision) => void;
}

/**
 * Tracks permission decisions for one agent session.
 *
 * A request is registered before the caller emits `permission_request`, so a
 * listener can call `decide` immediately after receiving that event.
 */
export class PermissionManager {
  private readonly alwaysAllowed = new Set<string>();
  private readonly pending = new Map<string, PendingPermission>();

  /** True if this tool was approved with "allow_always" in this session. */
  isAllowed(toolName: string): boolean {
    return this.alwaysAllowed.has(toolName);
  }

  /** True while a permission request is waiting for a decision. */
  hasPending(id: string): boolean {
    return this.pending.has(id);
  }

  /** Register a request and return a promise that resolves when decided. */
  request(prompt: PermissionPrompt): Promise<PermissionDecision> {
    if (this.alwaysAllowed.has(prompt.name)) {
      return Promise.resolve('allow_once');
    }

    if (this.pending.has(prompt.id)) {
      return Promise.reject(new Error(`Permission request already pending: ${prompt.id}`));
    }

    return new Promise<PermissionDecision>((resolve) => {
      this.pending.set(prompt.id, { name: prompt.name, resolve });
    });
  }

  /** Resolve a pending request. Returns false if the id is unknown. */
  decide(id: string, decision: PermissionDecision): boolean {
    const request = this.pending.get(id);
    if (!request) return false;

    this.pending.delete(id);
    if (decision === 'allow_always') {
      this.alwaysAllowed.add(request.name);
    }
    request.resolve(decision);
    return true;
  }
}
