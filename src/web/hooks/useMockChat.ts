import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatController } from '../lib/chat';
import type { PermissionDecision, UiEvent } from '../lib/types';
import {
  buildFixture,
  MOCK_FIRST_PROMPT,
  MOCK_INTERACTIVE_PERMISSION_ID,
  MOCK_MODEL,
  mockDecisionEvents,
} from '../mock/fixture';

const STEP_DELAY_MS: Record<UiEvent['type'], number> = {
  user_message: 180,
  assistant_text: 380,
  tool_start: 40,
  permission_request: 80,
  permission_decision: 25,
  tool_result: 45,
  compacted: 260,
  error: 320,
  done: 80,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

/**
 * Replays the bundled fixture event stream with realistic delays.
 * The stream pauses at the interactive write_file permission request until
 * `decide` is called.
 */
export function useMockChat(enabled: boolean): ChatController {
  const [events, setEvents] = useState<UiEvent[]>([]);
  const [active, setActive] = useState(false);
  const tokenRef = useRef(0);
  const pausedRef = useRef<{ id: string; token: number } | null>(null);

  const runReplay = useCallback(async (firstPrompt: string) => {
    const token = tokenRef.current + 1;
    tokenRef.current = token;
    pausedRef.current = null;

    setEvents([]);
    setActive(true);

    for (const event of buildFixture(firstPrompt)) {
      await sleep(STEP_DELAY_MS[event.type] ?? 100);
      if (tokenRef.current !== token) return;

      setEvents((previous) => [...previous, event]);

      if (
        event.type === 'permission_request' &&
        event.id === MOCK_INTERACTIVE_PERMISSION_ID
      ) {
        pausedRef.current = { id: event.id, token };
        return;
      }
    }

    if (tokenRef.current === token) setActive(false);
  }, []);

  useEffect(() => {
    if (!enabled) return;

    void runReplay(MOCK_FIRST_PROMPT);
    return () => {
      tokenRef.current += 1;
      pausedRef.current = null;
    };
  }, [enabled, runReplay]);

  const send = useCallback(
    (text: string) => {
      if (!enabled) return;
      const prompt = text.trim();
      if (!prompt) return;
      void runReplay(prompt);
    },
    [enabled, runReplay],
  );

  const decide = useCallback(async (id: string, decision: PermissionDecision) => {
    const paused = pausedRef.current;
    if (!paused || paused.id !== id) {
      throw new Error('This permission request is no longer pending.');
    }

    pausedRef.current = null;
    const { token } = paused;

    for (const event of mockDecisionEvents(decision)) {
      await sleep(STEP_DELAY_MS[event.type] ?? 100);
      if (tokenRef.current !== token) return;
      setEvents((previous) => [...previous, event]);
    }

    if (tokenRef.current === token) setActive(false);
  }, []);

  return {
    events,
    active,
    model: MOCK_MODEL,
    isMock: true,
    send,
    decide,
  };
}
