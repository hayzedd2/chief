import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_MODEL, type ChatController, type ServerConfig } from '../lib/chat';
import type { PermissionDecider, UiEvent } from '../lib/types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseSavedPermissions(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(
    (item): item is string => typeof item === 'string' && item.trim().length > 0,
  );
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const data = (await response.json()) as unknown;
    if (isRecord(data) && typeof data.error === 'string' && data.error.trim()) {
      return data.error;
    }
  } catch {
    // Ignore non-JSON error bodies
  }
  return `${fallback} (${response.status})`;
}

export function useChat(): ChatController {
  const [events, setEvents] = useState<UiEvent[]>([]);
  const [active, setActive] = useState(false);
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [models, setModels] = useState<string[]>([DEFAULT_MODEL]);
  const [workspace, setWorkspace] = useState('');
  const [workspaceName, setWorkspaceName] = useState('workspace');
  const [think, setThink] = useState(false);
  const [tokens, setTokens] = useState(0);
  const [files, setFiles] = useState<string[]>([]);
  const [savedPermissions, setSavedPermissions] = useState<string[]>([]);
  const [connected, setConnected] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const activeRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const stoppedRef = useRef(false);

  const refreshFiles = useCallback(async (): Promise<string[]> => {
    try {
      const response = await fetch('/files');
      if (!response.ok) return [];
      const data = (await response.json()) as { files?: unknown };
      const list = Array.isArray(data.files)
        ? data.files.filter((item): item is string => typeof item === 'string')
        : [];
      setFiles(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadConfig() {
      try {
        const response = await fetch('/config');
        if (!response.ok) {
          throw new Error(await readErrorMessage(response, 'Could not load server config'));
        }
        const config = (await response.json()) as ServerConfig;
        if (cancelled) return;

        setModel(config.model || DEFAULT_MODEL);
        setModels(
          Array.isArray(config.models) && config.models.length > 0
            ? config.models
            : [config.model || DEFAULT_MODEL],
        );
        setWorkspace(config.workspace || '');
        setWorkspaceName(config.workspaceName || 'workspace');
        setThink(Boolean(config.think));
        setTokens(typeof config.tokens === 'number' ? config.tokens : 0);
        setSavedPermissions(parseSavedPermissions(config.savedPermissions) ?? []);
        setConnected(true);
        setServerError(null);
        await refreshFiles();
      } catch (cause) {
        if (cancelled) return;
        setConnected(false);
        setServerError(
          cause instanceof Error
            ? `Backend unavailable: ${cause.message}. Start it with npm run dev:server.`
            : 'Backend unavailable. Start it with npm run dev:server.',
        );
      }
    }

    void loadConfig();
    return () => {
      cancelled = true;
    };
  }, [refreshFiles]);

  const send = useCallback(
    async (text: string, attachments: string[] = []): Promise<boolean> => {
      const prompt = text.trim();
      if (!prompt || activeRef.current) return false;

      const controller = new AbortController();
      abortRef.current = controller;
      stoppedRef.current = false;
      activeRef.current = true;
      setActive(true);
      setServerError(null);

      try {
        const response = await fetch('/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            model,
            think,
            attachments: attachments.length > 0 ? attachments : undefined,
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          const message = await readErrorMessage(response, 'Chat request failed');
          setEvents((previous) => [
            ...previous,
            { type: 'user_message', text: prompt },
            { type: 'error', message },
            { type: 'done' },
          ]);
          return false;
        }

        if (!response.body) {
          throw new Error('Server did not return a response stream.');
        }

        setConnected(true);

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let sawInterrupted = false;
        let sawFileChange = false;

        const processLine = (chunk: string) => {
          const lines = chunk.split('\n');
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const jsonText = line.slice(5).trim();
            if (!jsonText) continue;

            let event: UiEvent;
            try {
              event = JSON.parse(jsonText) as UiEvent;
            } catch {
              continue;
            }

            if (event.type === 'usage') {
              setTokens(event.totalTokens);
              continue;
            }

            if (event.type === 'interrupted') {
              sawInterrupted = true;
            }

            if (
              event.type === 'tool_start' &&
              (event.name === 'write_file' || event.name === 'edit_file')
            ) {
              sawFileChange = true;
            }

            setEvents((previous) => [...previous, event]);
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const parts = buffer.split('\n\n');
          buffer = parts.pop() ?? '';
          for (const part of parts) {
            processLine(part);
          }
        }

        if (buffer.trim()) {
          processLine(buffer);
        }

        if (stoppedRef.current && !sawInterrupted) {
          setEvents((previous) => [
            ...previous,
            { type: 'interrupted' },
            { type: 'done' },
          ]);
        }

        if (sawFileChange) {
          void refreshFiles();
        }

        return true;
      } catch (cause) {
        if (controller.signal.aborted || stoppedRef.current) {
          setEvents((previous) => [
            ...previous,
            { type: 'interrupted' },
            { type: 'done' },
          ]);
          return true;
        }
        const message =
          cause instanceof Error ? cause.message : 'Connection to Chief server failed.';
        setEvents((previous) => [
          ...previous,
          { type: 'user_message', text: prompt },
          { type: 'error', message },
          { type: 'done' },
        ]);
        setServerError(message);
        return false;
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        activeRef.current = false;
        setActive(false);
      }
    },
    [model, refreshFiles, think],
  );

  const stop = useCallback(async () => {
    stoppedRef.current = true;
    try {
      await fetch('/stop', { method: 'POST' });
    } catch {
      // Fall through to local abort
    }
    abortRef.current?.abort();
  }, []);

  const reset = useCallback(async () => {
    stoppedRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    activeRef.current = false;
    setActive(false);
    setEvents([]);
    setTokens(0);
    setServerError(null);
    try {
      const response = await fetch('/reset', { method: 'POST' });
      if (response.ok) {
        const data = (await response.json().catch(() => null)) as unknown;
        if (isRecord(data)) {
          const saved = parseSavedPermissions(data.savedPermissions);
          if (saved) setSavedPermissions(saved);
        }
      }
      await refreshFiles();
    } catch {
      // UI is already cleared; backend errors will show on next send
    }
  }, [refreshFiles]);

  const decide = useCallback<PermissionDecider>(async (id, decision, options) => {
    const response = await fetch('/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        decision,
        remember: options?.remember === true,
      }),
    });
    if (!response.ok) {
      throw new Error(await readErrorMessage(response, 'Could not submit permission decision'));
    }
    try {
      const data = (await response.json()) as unknown;
      if (isRecord(data)) {
        const saved = parseSavedPermissions(data.savedPermissions);
        if (saved) setSavedPermissions(saved);
      }
    } catch {
      // The permission decision was accepted; a missing config payload is harmless.
    }
    setEvents((previous) => [...previous, { type: 'permission_decision', id, decision }]);
  }, []);

  const revokePermission = useCallback(async (tool?: string): Promise<void> => {
    const response = await fetch('/permissions/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tool ? { tool } : {}),
    });
    if (!response.ok) {
      throw new Error(await readErrorMessage(response, 'Could not revoke saved permission'));
    }
    const data = (await response.json()) as unknown;
    if (isRecord(data)) {
      const saved = parseSavedPermissions(data.savedPermissions);
      if (saved) setSavedPermissions(saved);
    }
  }, []);

  return {
    events,
    active,
    model,
    models,
    workspace,
    workspaceName,
    think,
    tokens,
    files,
    savedPermissions,
    serverError,
    connected,
    setModel,
    setThink,
    refreshFiles,
    send,
    stop,
    reset,
    decide,
    revokePermission,
  };
}
