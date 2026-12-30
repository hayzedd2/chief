import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_MODEL,
  type ChatController,
  type ServerConfig,
  type SessionSummary,
  type SwitchProjectResult,
} from '../lib/chat';
import {
  completionNotification,
  getNotificationPermission,
  isPageInBackground,
  permissionNotification,
  playNotificationSound,
  questionNotification,
  readNotificationPreferences,
  requestNotificationPermission,
  resetNotificationPreferences,
  shellNotification,
  shouldNotifyForEvent,
  showDesktopNotification,
  testNotificationContent,
  writeNotificationPreferences,
  type NotificationContent,
  type NotificationEvent,
  type NotificationPermissionState,
  type NotificationPreferences,
} from '../lib/notifications';
import { projectNameFromPath } from '../lib/project';
import { parseSessionPath, isSettingsPath, sessionPath } from '../lib/sessionRoute';
import {
  parseAppSettings,
  parseServerStatus,
  type AppSettings,
  type ServerStatus,
  type UpdateSettingsResult,
} from '../lib/settings';
import {
  hasPendingTitles,
  nextTitlePollDelay,
  normalizeSessionTitle,
  parseSessionList,
} from '../lib/sessionTitles';
import type { PermissionDecider, ShellInfo, ShellNotice, UiEvent } from '../lib/types';
import {
  STREAM_DEBUG_ENABLED,
  expectStreamDebugCommit,
  finishStreamDebugRun,
  noteStreamDebugNetworkRead,
  parseServerStreamTiming,
  recordBrowserStreamChunk,
  startStreamDebugRun,
  type ServerStreamTiming,
  type StreamDebugRecord,
} from '../lib/streamDebug';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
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

function updateHistory(path: string, replace: boolean): void {
  if (typeof window === 'undefined') return;
  if (window.location.pathname === path) return;
  if (replace) {
    window.history.replaceState(null, '', path);
  } else {
    window.history.pushState(null, '', path);
  }
}

function parseShells(data: unknown): ShellInfo[] {
  if (!isRecord(data) || !Array.isArray(data.shells)) return [];
  return data.shells.flatMap((entry): ShellInfo[] => {
    if (!isRecord(entry)) return [];
    if (
      typeof entry.id !== 'string' ||
      typeof entry.command !== 'string' ||
      typeof entry.startedAt !== 'string'
    ) {
      return [];
    }
    const status = entry.status;
    if (
      status !== 'running' &&
      status !== 'finished' &&
      status !== 'failed' &&
      status !== 'stopped'
    ) {
      return [];
    }
    const output = typeof entry.output === 'string' ? entry.output : '';
    const detached = Boolean(entry.detached ?? entry.background);
    const stopReason = entry.stopReason;
    return [
      {
        id: entry.id,
        command: entry.command,
        pid: typeof entry.pid === 'number' ? entry.pid : null,
        startedAt: entry.startedAt,
        endedAt: typeof entry.endedAt === 'string' ? entry.endedAt : null,
        status,
        exitCode: typeof entry.exitCode === 'number' ? entry.exitCode : null,
        exitSignal:
          typeof entry.exitSignal === 'string' ? entry.exitSignal : null,
        background: Boolean(entry.background || detached),
        detached,
        ...(typeof entry.sessionId === 'string' ? { sessionId: entry.sessionId } : {}),
        ...(typeof entry.callId === 'string' ? { callId: entry.callId } : {}),
        ...(stopReason === 'manual' ||
        stopReason === 'timeout' ||
        stopReason === 'abort' ||
        stopReason === 'shutdown'
          ? { stopReason }
          : {}),
        output,
        totalChars:
          typeof entry.totalChars === 'number' ? entry.totalChars : output.length,
        droppedChars:
          typeof entry.droppedChars === 'number' ? entry.droppedChars : 0,
      },
    ];
  });
}

function tokensFromEvents(events: readonly UiEvent[]): number {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.type === 'usage') return event.totalTokens;
  }
  return 0;
}

type StreamDeltaType = 'thinking_delta' | 'assistant_delta';

interface PendingStreamQueue {
  chunks: Array<{ type: StreamDeltaType; text: string }>;
  debug: StreamDebugRecord[];
  frame: number | null;
}

export function useChat(): ChatController {
  const initialSessionRef = useRef<string | null>(
    typeof window === 'undefined' ? null : parseSessionPath(window.location.pathname),
  );
  const [events, setEvents] = useState<UiEvent[]>([]);
  const [active, setActive] = useState(false);
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [models, setModels] = useState<string[]>([DEFAULT_MODEL]);
  const [projectRoot, setProjectRoot] = useState('');
  const [projectName, setProjectName] = useState('project');
  const [think, setThink] = useState(false);
  const [tokens, setTokens] = useState(0);
  const [contextSize, setContextSize] = useState(16_384);
  const [files, setFiles] = useState<string[]>([]);
  const [filesRoot, setFilesRoot] = useState('');
  const [connected, setConnected] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(
    initialSessionRef.current,
  );
  const [shells, setShells] = useState<ShellInfo[]>([]);
  const [shellsLoaded, setShellsLoaded] = useState(false);
  const [shellNotices, setShellNotices] = useState<ShellNotice[]>([]);
  const [notificationPreferences, setNotificationPreferencesState] =
    useState<NotificationPreferences>(() => readNotificationPreferences());
  const [notificationPermission, setNotificationPermission] =
    useState<NotificationPermissionState>(() => getNotificationPermission());
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [serverStatus, setServerStatus] = useState<ServerStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const notificationsEnabled =
    notificationPreferences.enabled && notificationPermission === 'granted';
  const hasRunningShell = shells.some((shell) => shell.status === 'running');

  const activeRef = useRef(false);
  const notificationPreferencesRef = useRef(notificationPreferences);
  const statusSeqRef = useRef(0);
  const sessionsRef = useRef<SessionSummary[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const stoppedRef = useRef(false);
  const currentSessionIdRef = useRef<string | null>(initialSessionRef.current);
  const projectRootRef = useRef('');
  const loadSeqRef = useRef(0);
  const filesSeqRef = useRef(0);
  const shellsRef = useRef<ShellInfo[]>([]);
  const shellsSeqRef = useRef(0);
  const seenEndedShellsRef = useRef<Set<string>>(new Set());
  const sessionsSeqRef = useRef(0);
  const streamQueueRef = useRef<PendingStreamQueue>({
    chunks: [],
    debug: [],
    frame: null,
  });

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  useEffect(() => {
    notificationPreferencesRef.current = notificationPreferences;
  }, [notificationPreferences]);

  useEffect(() => {
    const syncPermission = (): void => {
      setNotificationPermission(getNotificationPermission());
    };
    syncPermission();
    window.addEventListener('focus', syncPermission);
    document.addEventListener('visibilitychange', syncPermission);
    return () => {
      window.removeEventListener('focus', syncPermission);
      document.removeEventListener('visibilitychange', syncPermission);
    };
  }, []);

  const applyProjectRoot = useCallback((root: string, name?: string): void => {
    projectRootRef.current = root;
    setProjectRoot(root);
    setProjectName(name || projectNameFromPath(root) || 'project');
  }, []);

  const sessionLabelFor = useCallback((fallback = 'Current chat'): string => {
    const id = currentSessionIdRef.current;
    const session = id
      ? sessionsRef.current.find((item) => item.id === id)
      : undefined;
    const title = session?.title.trim();
    if (title && title !== 'New chat') return title;
    return fallback;
  }, []);

  const notifyEvent = useCallback(
    (
      event: NotificationEvent,
      payload: NotificationContent,
      options: { tag: string; requireInteraction?: boolean },
    ): void => {
      const preferences = notificationPreferencesRef.current;
      const allowed = shouldNotifyForEvent({
        preferences,
        event,
        permission: getNotificationPermission(),
        inBackground: isPageInBackground(),
      });
      if (!allowed) return;
      showDesktopNotification({
        ...payload,
        tag: options.tag,
        ...(options.requireInteraction ? { requireInteraction: true } : {}),
      });
      if (preferences.sound) playNotificationSound();
    },
    [],
  );

  const cancelStreamFrame = useCallback((queue: PendingStreamQueue): void => {
    if (queue.frame === null) return;
    if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(queue.frame);
    } else if (typeof window !== 'undefined') {
      window.clearTimeout(queue.frame);
    }
    queue.frame = null;
  }, []);

  const flushStreamQueue = useCallback((): void => {
    const queue = streamQueueRef.current;
    cancelStreamFrame(queue);
    if (queue.chunks.length === 0) return;
    const chunks = queue.chunks;
    queue.chunks = [];
    const debugRecords = queue.debug;
    queue.debug = [];
    expectStreamDebugCommit(debugRecords);
    setEvents((previous) => {
      const next = previous.slice();
      for (const chunk of chunks) {
        const last = next[next.length - 1];
        if (chunk.type === 'thinking_delta' && last?.type === 'thinking_delta') {
          next[next.length - 1] = { ...last, text: last.text + chunk.text };
        } else if (chunk.type === 'assistant_delta' && last?.type === 'assistant_delta') {
          next[next.length - 1] = { ...last, text: last.text + chunk.text };
        } else if (chunk.type === 'thinking_delta') {
          next.push({ type: 'thinking_delta', text: chunk.text });
        } else {
          next.push({ type: 'assistant_delta', text: chunk.text });
        }
      }
      return next;
    });
  }, [cancelStreamFrame]);

  const queueStreamDelta = useCallback(
    (type: StreamDeltaType, text: string, debugRecord: StreamDebugRecord | null): void => {
      const queue = streamQueueRef.current;
      queue.chunks.push({ type, text });
      if (debugRecord) queue.debug.push(debugRecord);
      if (queue.frame !== null) return;
      const run = (): void => {
        queue.frame = null;
        flushStreamQueue();
      };
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        queue.frame = window.requestAnimationFrame(run);
      } else if (typeof window !== 'undefined') {
        queue.frame = window.setTimeout(run, 16);
      } else {
        run();
      }
    },
    [flushStreamQueue],
  );

  const refreshFiles = useCallback(async (): Promise<string[]> => {
    const seq = filesSeqRef.current + 1;
    filesSeqRef.current = seq;
    const params = new URLSearchParams();
    const sessionId = currentSessionIdRef.current;
    if (sessionId) {
      params.set('sessionId', sessionId);
    } else if (projectRootRef.current) {
      params.set('projectRoot', projectRootRef.current);
    }
    const query = params.toString();
    try {
      const response = await fetch(query ? `/files?${query}` : '/files');
      if (!response.ok) return [];
      const data = (await response.json()) as { files?: unknown; projectRoot?: unknown };
      const list = Array.isArray(data.files)
        ? data.files.filter((item): item is string => typeof item === 'string')
        : [];
      if (seq === filesSeqRef.current) {
        setFiles(list);
        setFilesRoot(
          typeof data.projectRoot === 'string' && data.projectRoot
            ? data.projectRoot
            : projectRootRef.current,
        );
      }
      return list;
    } catch {
      return [];
    }
  }, []);

  const refreshShells = useCallback(async (): Promise<void> => {
    const sessionId = currentSessionIdRef.current;
    const seq = shellsSeqRef.current + 1;
    shellsSeqRef.current = seq;
    if (!sessionId) {
      if (shellsRef.current.length > 0) {
        shellsRef.current = [];
        setShells([]);
      }
      setShellsLoaded(false);
      return;
    }
    try {
      const response = await fetch(`/sessions/${encodeURIComponent(sessionId)}/shells`);
      if (!response.ok) return;
      if (currentSessionIdRef.current !== sessionId) return;
      if (seq !== shellsSeqRef.current) return;
      const list = parseShells((await response.json()) as unknown);
      if (seq !== shellsSeqRef.current) return;
      const previous = new Map(shellsRef.current.map((shell) => [shell.id, shell]));
      const notices: ShellNotice[] = [];
      for (const shell of list) {
        const before = previous.get(shell.id);
        if (
          before &&
          before.status === 'running' &&
          shell.status !== 'running' &&
          !seenEndedShellsRef.current.has(shell.id)
        ) {
          seenEndedShellsRef.current.add(shell.id);
          if (before.detached || before.background || shell.status === 'stopped') {
            notices.push({
              id: shell.id,
              command: shell.command,
              status: shell.status,
              exitCode: shell.exitCode,
            });
          }
        }
      }
      shellsRef.current = list;
      setShells(list);
      setShellsLoaded(true);
      if (notices.length > 0) {
        setShellNotices((prev) => [...prev, ...notices]);
        for (const notice of notices) {
          notifyEvent(
            'shell',
            shellNotification({
              sessionTitle: sessionLabelFor(),
              command: notice.command,
              status: notice.status,
              exitCode: notice.exitCode,
            }),
            { tag: `chief-shell-${notice.id}` },
          );
        }
      }
    } catch {
      // Keep the previous shell state while the backend is unreachable.
    }
  }, [notifyEvent, sessionLabelFor]);

  const refreshSessions = useCallback(async (): Promise<void> => {
    const seq = sessionsSeqRef.current + 1;
    sessionsSeqRef.current = seq;
    try {
      const response = await fetch('/sessions');
      if (!response.ok) return;
      const data = (await response.json()) as unknown;
      if (seq !== sessionsSeqRef.current) return;
      setSessions(parseSessionList(data));
    } catch {
      // Keep the existing list when the backend is unreachable.
    }
  }, []);

  const applySessionSummary = useCallback((summary: SessionSummary): void => {
    sessionsSeqRef.current += 1;
    setSessions((previous) => {
      const index = previous.findIndex((session) => session.id === summary.id);
      if (index === -1) return [...previous, summary];
      const next = previous.slice();
      const existing = next[index]!;
      next[index] = {
        ...existing,
        ...summary,
        updated_at: summary.updated_at || existing.updated_at,
      };
      return next;
    });
  }, []);

  const resetToDraft = useCallback((historyMode: 'push' | 'replace' | 'none'): void => {
    loadSeqRef.current += 1;
    currentSessionIdRef.current = null;
    setCurrentSessionId(null);
    setEvents([]);
    setTokens(0);
    setServerError(null);
    shellsRef.current = [];
    setShells([]);
    setShellsLoaded(false);
    setShellNotices([]);
    if (historyMode === 'push') {
      updateHistory('/', false);
    } else if (historyMode === 'replace') {
      updateHistory('/', true);
    }
  }, []);

  const loadSession = useCallback(
    async (id: string, historyMode: 'push' | 'none'): Promise<boolean> => {
      if (activeRef.current) return false;
      const seq = loadSeqRef.current + 1;
      loadSeqRef.current = seq;
      setServerError(null);

      try {
        const response = await fetch(`/sessions/${encodeURIComponent(id)}`);
        if (seq !== loadSeqRef.current || activeRef.current) return false;

        if (response.status === 404) {
          currentSessionIdRef.current = null;
          setCurrentSessionId(null);
          setEvents([]);
          setTokens(0);
          setServerError('Session not found.');
          updateHistory('/', true);
          void refreshSessions();
          return false;
        }

        if (!response.ok) {
          throw new Error(await readErrorMessage(response, 'Could not load chat'));
        }

        const detail = (await response.json()) as unknown;
        if (seq !== loadSeqRef.current || activeRef.current) return false;
        if (!isRecord(detail)) {
          throw new Error('Server returned an invalid session.');
        }

        const loadedEvents = Array.isArray(detail.events)
          ? (detail.events as UiEvent[])
          : [];
        setEvents(loadedEvents);
        setTokens(tokensFromEvents(loadedEvents));
        currentSessionIdRef.current = id;
        const detailRoot =
          typeof detail.project_root === 'string' ? detail.project_root.trim() : '';
        if (detailRoot) applyProjectRoot(detailRoot);
        setCurrentSessionId(id);
        if (historyMode === 'push') {
          updateHistory(sessionPath(id), false);
        }
        void refreshSessions();
        void refreshFiles();
        return true;
      } catch (cause) {
        if (seq !== loadSeqRef.current) return false;
        setServerError(cause instanceof Error ? cause.message : 'Could not load chat.');
        return false;
      }
    },
    [applyProjectRoot, refreshFiles, refreshSessions],
  );

  const openSession = useCallback(
    async (id: string): Promise<void> => {
      await loadSession(id, 'push');
    },
    [loadSession],
  );

  const newChat = useCallback((): void => {
    if (activeRef.current) return;
    resetToDraft('push');
  }, [resetToDraft]);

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

        if (config.settings) {
          setSettings(config.settings);
        }
        setModel(config.model || DEFAULT_MODEL);
        setModels(
          Array.isArray(config.models) && config.models.length > 0
            ? config.models
            : [config.model || DEFAULT_MODEL],
        );
        const hasSession = Boolean(currentSessionIdRef.current);
        if (!hasSession) {
          applyProjectRoot(
            config.projectRoot || '',
            config.projectName || projectNameFromPath(config.projectRoot || '') || 'project',
          );
          setTokens(typeof config.tokens === 'number' ? config.tokens : 0);
        }
        setThink(Boolean(config.think));
        setContextSize(
          typeof config.contextSize === 'number' && config.contextSize > 0
            ? config.contextSize
            : 16_384,
        );
        setConnected(true);
        setServerError(null);
        if (!hasSession && !currentSessionIdRef.current) {
          await refreshFiles();
        }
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
  }, [applyProjectRoot, refreshFiles]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await refreshSessions();
      if (cancelled) return;
      const initialId = initialSessionRef.current;
      if (initialId) {
        await loadSession(initialId, 'none');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadSession, refreshSessions]);

  useEffect(() => {
    function handlePopState() {
      // The settings page keeps the current chat state alive underneath it.
      if (isSettingsPath(window.location.pathname)) return;
      if (activeRef.current) {
        const currentId = currentSessionIdRef.current;
        updateHistory(currentId ? sessionPath(currentId) : '/', true);
        return;
      }
      const id = parseSessionPath(window.location.pathname);
      if (id) {
        void loadSession(id, 'none');
      } else {
        resetToDraft('none');
      }
    }

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [loadSession, resetToDraft]);

  useEffect(() => {
    shellsRef.current = [];
    setShells([]);
    setShellsLoaded(false);
    setShellNotices([]);
    if (currentSessionId) void refreshShells();
  }, [currentSessionId, refreshShells]);

  useEffect(() => {
    if (!connected || !currentSessionId) return;
    void refreshShells();
    if (!hasRunningShell) return;
    const interval = window.setInterval(() => {
      void refreshShells();
    }, 2000);
    return () => window.clearInterval(interval);
  }, [connected, currentSessionId, hasRunningShell, refreshShells]);

  const pendingTitles = hasPendingTitles(sessions);

  useEffect(() => {
    if (!connected || active || !pendingTitles) return;
    let cancelled = false;
    const startedAt = Date.now();
    let timer: number | null = null;

    const schedule = (): void => {
      const delay = nextTitlePollDelay(startedAt, Date.now());
      if (delay === null) return;
      timer = window.setTimeout(() => {
        if (cancelled) return;
        void refreshSessions().finally(() => {
          if (!cancelled) schedule();
        });
      }, delay);
    };

    schedule();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [active, connected, pendingTitles, refreshSessions]);

  const send = useCallback(
    async (text: string, attachments: string[] = []): Promise<boolean> => {
      const prompt = text.trim();
      if (!prompt || activeRef.current) return false;

      const controller = new AbortController();
      abortRef.current = controller;
      stoppedRef.current = false;
      activeRef.current = true;
      const streamQueue = streamQueueRef.current;
      cancelStreamFrame(streamQueue);
      streamQueue.chunks = [];
      streamQueue.debug = [];
      startStreamDebugRun();
      setActive(true);
      setServerError(null);

      let receivedAny = false;
      let receivedUserMessage = false;
      let sessionId = currentSessionIdRef.current;
      let lastAssistantText = '';
      let sawError = false;

      const sessionLabel = (): string =>
        sessionLabelFor(
          prompt.replace(/\s+/g, ' ').trim().slice(0, 60) || 'Current chat',
        );
      const notifyCompletion = (finalText: string, hasError: boolean): void => {
        notifyEvent(
          'complete',
          completionNotification({
            sessionTitle: sessionLabel(),
            finalText,
            hasError,
          }),
          { tag: `chief-completion-${currentSessionIdRef.current ?? 'draft'}` },
        );
      };
      const notifyPermission = (id: string, name: string, preview: string): void => {
        notifyEvent('permission', permissionNotification(sessionLabel(), name, preview), {
          tag: `chief-permission-${id}`,
          requireInteraction: true,
        });
      };
      const notifyQuestion = (id: string, question: string): void => {
        notifyEvent('question', questionNotification(sessionLabel(), question), {
          tag: `chief-question-${id}`,
          requireInteraction: true,
        });
      };

      try {
        if (!sessionId) {
          const createResponse = await fetch('/sessions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(
              projectRootRef.current ? { projectRoot: projectRootRef.current } : {},
            ),
            signal: controller.signal,
          });
          if (!createResponse.ok) {
            throw new Error(await readErrorMessage(createResponse, 'Could not create chat'));
          }
          const created = (await createResponse.json()) as unknown;
          if (!isRecord(created) || typeof created.id !== 'string') {
            throw new Error('Server returned an invalid session.');
          }
          sessionId = created.id;
          currentSessionIdRef.current = sessionId;
          setCurrentSessionId(sessionId);
          updateHistory(sessionPath(sessionId), false);
          void refreshSessions();
        }

        const chatUrl = `/sessions/${encodeURIComponent(sessionId)}/chat${
          STREAM_DEBUG_ENABLED ? '?streamdebug=1' : ''
        }`;
        const response = await fetch(chatUrl, {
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

        const toolNames = new Map<string, string>();
        const shellToolNames = new Set(['shell', 'shell_output', 'shell_stop']);
        const processLine = (chunk: string, readAt: number) => {
          const lines = chunk.split('\n');
          let serverTiming: ServerStreamTiming | null = null;
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (line.startsWith(':chief-t ')) {
              serverTiming = parseServerStreamTiming(line);
              continue;
            }
            if (!line.startsWith('data:')) continue;
            const jsonText = line.slice(5).trim();
            if (!jsonText) continue;

            let event: UiEvent;
            try {
              event = JSON.parse(jsonText) as UiEvent;
            } catch {
              continue;
            }

            receivedAny = true;
            if (event.type === 'thinking_delta') {
              const debugRecord = recordBrowserStreamChunk(
                'thinking',
                event.text.length,
                serverTiming,
                readAt,
              );
              queueStreamDelta('thinking_delta', event.text, debugRecord);
              continue;
            }
            if (event.type === 'assistant_delta') {
              const debugRecord = recordBrowserStreamChunk(
                'text',
                event.text.length,
                serverTiming,
                readAt,
              );
              queueStreamDelta('assistant_delta', event.text, debugRecord);
              continue;
            }
            // Non-delta events (usage, tool calls, final assistant text) must
            // keep their position relative to pending streamed chunks.
            flushStreamQueue();

            if (event.type === 'usage') {
              setTokens(event.totalTokens);
            }
            if (event.type === 'user_message') {
              receivedUserMessage = true;
            }

            if (event.type === 'interrupted') {
              sawInterrupted = true;
            }
            if (event.type === 'assistant_text') {
              lastAssistantText = event.text;
            }
            if (event.type === 'error') {
              sawError = true;
            }
            if (event.type === 'permission_request') {
              notifyPermission(event.id, event.name, event.preview);
            }
            if (event.type === 'question') {
              notifyQuestion(event.id, event.question);
            }

            if (event.type === 'tool_start') {
              toolNames.set(event.id, event.name);
              if (shellToolNames.has(event.name)) {
                void refreshShells();
              }
            }
            if (event.type === 'tool_result') {
              const toolName = toolNames.get(event.id);
              if (toolName && shellToolNames.has(toolName)) {
                void refreshShells();
              }
            }

            if (
              event.type === 'tool_start' &&
              (event.name === 'write_file' ||
                event.name === 'edit_file' ||
                event.name === 'delete_path')
            ) {
              sawFileChange = true;
            }

            setEvents((previous) => [...previous, event]);
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          const readAt = Date.now();
          if (STREAM_DEBUG_ENABLED) {
            noteStreamDebugNetworkRead(value.byteLength, readAt);
          }
          buffer += decoder.decode(value, { stream: true });

          const parts = buffer.split('\n\n');
          buffer = parts.pop() ?? '';
          for (const part of parts) {
            processLine(part, readAt);
          }
        }

        if (buffer.trim()) {
          processLine(buffer, Date.now());
        }
        flushStreamQueue();

        if (stoppedRef.current && !sawInterrupted) {
          setEvents((previous) => [
            ...previous,
            { type: 'interrupted' },
            { type: 'done' },
          ]);
        }

        if (!stoppedRef.current && !sawInterrupted && !controller.signal.aborted) {
          notifyCompletion(lastAssistantText, sawError);
        }

        if (sawFileChange) {
          void refreshFiles();
        }

        return true;
      } catch (cause) {
        flushStreamQueue();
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
        notifyCompletion(message, true);
        setEvents((previous) => [
          ...previous,
          ...(receivedUserMessage ? [] : [{ type: 'user_message' as const, text: prompt }]),
          { type: 'error' as const, message },
          { type: 'done' as const },
        ]);
        if (!receivedAny) {
          setServerError(message);
        }
        return false;
      } finally {
        flushStreamQueue();
        finishStreamDebugRun();
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        activeRef.current = false;
        setActive(false);
        void refreshSessions();
        void refreshShells();
      }
    },
    [
      cancelStreamFrame,
      flushStreamQueue,
      model,
      notifyEvent,
      queueStreamDelta,
      refreshFiles,
      refreshSessions,
      refreshShells,
      sessionLabelFor,
      think,
    ],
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

  const renameSession = useCallback(
    async (id: string, rawTitle: string): Promise<boolean> => {
      const title = normalizeSessionTitle(rawTitle);
      if (!title) return false;
      try {
        const response = await fetch(`/sessions/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title }),
        });
        if (!response.ok) {
          throw new Error(await readErrorMessage(response, 'Could not rename chat'));
        }
        const updated = (await response.json()) as unknown;
        if (
          !isRecord(updated) ||
          typeof updated.title !== 'string' ||
          !updated.title.trim()
        ) {
          throw new Error('Server returned an invalid session.');
        }
        applySessionSummary({
          id,
          title: updated.title.trim(),
          title_status: 'done',
          updated_at:
            typeof updated.updated_at === 'string' ? updated.updated_at : '',
        });
        setServerError(null);
        return true;
      } catch (cause) {
        setServerError(
          cause instanceof Error ? cause.message : 'Could not rename chat.',
        );
        return false;
      }
    },
    [applySessionSummary],
  );

  const regenerateTitle = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        const response = await fetch(
          `/sessions/${encodeURIComponent(id)}/regenerate-title`,
          { method: 'POST' },
        );
        if (!response.ok) {
          throw new Error(
            await readErrorMessage(response, 'Could not regenerate title'),
          );
        }
        const queued = (await response.json()) as unknown;
        if (
          !isRecord(queued) ||
          typeof queued.title !== 'string' ||
          queued.title_status !== 'pending'
        ) {
          throw new Error('Server returned an invalid session.');
        }
        applySessionSummary({
          id,
          title: queued.title,
          title_status: 'pending',
          updated_at:
            typeof queued.updated_at === 'string' ? queued.updated_at : '',
        });
        setServerError(null);
        return true;
      } catch (cause) {
        setServerError(
          cause instanceof Error ? cause.message : 'Could not regenerate title.',
        );
        return false;
      }
    },
    [applySessionSummary],
  );

  const deleteSession = useCallback(
    async (id: string): Promise<boolean> => {
      if (activeRef.current) return false;
      try {
        const response = await fetch(`/sessions/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        if (!response.ok && response.status !== 404) {
          throw new Error(await readErrorMessage(response, 'Could not delete chat'));
        }
        await refreshSessions();
        if (currentSessionIdRef.current === id) {
          resetToDraft('replace');
        }
        return true;
      } catch (cause) {
        setServerError(cause instanceof Error ? cause.message : 'Could not delete chat.');
        return false;
      }
    },
    [refreshSessions, resetToDraft],
  );

  const switchProject = useCallback(
    async (path: string): Promise<SwitchProjectResult> => {
      if (activeRef.current) {
        return { ok: false, error: 'Stop the current run before switching projects.' };
      }
      if (currentSessionIdRef.current) {
        return { ok: false, error: 'This chat is locked to its project. Start a new chat to switch.' };
      }
      try {
        const response = await fetch('/project', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path }),
        });
        const data = (await response.json().catch(() => null)) as unknown;
        if (!response.ok) {
          const message =
            isRecord(data) && typeof data.error === 'string'
              ? data.error
              : `Could not switch project (${response.status})`;
          setServerError(message);
          return { ok: false, error: message };
        }
        if (!isRecord(data) || typeof data.projectRoot !== 'string') {
          const message = 'Server returned an invalid project.';
          setServerError(message);
          return { ok: false, error: message };
        }
        applyProjectRoot(
          data.projectRoot,
          typeof data.projectName === 'string' && data.projectName
            ? data.projectName
            : projectNameFromPath(data.projectRoot) || 'project',
        );
        setServerError(null);
        await refreshFiles();
        return { ok: true, projectRoot: data.projectRoot };
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : 'Could not switch project.';
        setServerError(message);
        return { ok: false, error: message };
      }
    },
    [applyProjectRoot, refreshFiles],
  );

  const pickProject = useCallback(async (): Promise<SwitchProjectResult> => {
    if (activeRef.current) {
      return { ok: false, error: 'Stop the current run before switching projects.' };
    }
    if (currentSessionIdRef.current) {
      return {
        ok: false,
        error: 'This chat is locked to its project. Start a new chat to switch.',
      };
    }
    try {
      const response = await fetch('/project/pick', { method: 'POST' });
      const data = (await response.json().catch(() => null)) as unknown;
      if (!response.ok) {
        const message =
          isRecord(data) && typeof data.error === 'string'
            ? data.error
            : `Could not add project (${response.status})`;
        setServerError(message);
        return { ok: false, error: message };
      }
      if (isRecord(data) && data.canceled === true) {
        return { ok: false, canceled: true };
      }
      if (!isRecord(data) || typeof data.projectRoot !== 'string') {
        const message = 'Server returned an invalid project.';
        setServerError(message);
        return { ok: false, error: message };
      }
      applyProjectRoot(
        data.projectRoot,
        typeof data.projectName === 'string' && data.projectName
          ? data.projectName
          : projectNameFromPath(data.projectRoot) || 'project',
      );
      setServerError(null);
      await refreshFiles();
      return { ok: true, projectRoot: data.projectRoot };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not add project.';
      setServerError(message);
      return { ok: false, error: message };
    }
  }, [applyProjectRoot, refreshFiles]);

  const stopShell = useCallback(
    async (id: string): Promise<void> => {
      const sessionId = currentSessionIdRef.current;
      if (!sessionId) return;
      try {
        const response = await fetch(`/shells/${encodeURIComponent(id)}/stop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId }),
        });
        if (!response.ok && response.status !== 404) {
          throw new Error(await readErrorMessage(response, 'Could not stop shell'));
        }
        await refreshShells();
      } catch (cause) {
        setServerError(cause instanceof Error ? cause.message : 'Could not stop shell.');
      }
    },
    [refreshShells],
  );

  const decide = useCallback<PermissionDecider>(async (id, decision) => {
    const response = await fetch('/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, decision }),
    });
    if (!response.ok) {
      throw new Error(await readErrorMessage(response, 'Could not submit permission decision'));
    }
    setEvents((previous) => [...previous, { type: 'permission_decision', id, decision }]);
  }, []);

  const updateNotificationPreferences = useCallback(
    (patch: Partial<NotificationPreferences>): void => {
      const next = { ...notificationPreferencesRef.current, ...patch };
      notificationPreferencesRef.current = next;
      writeNotificationPreferences(next);
      setNotificationPreferencesState(next);
    },
    [],
  );

  const setNotificationsEnabled = useCallback(
    async (enabled: boolean): Promise<void> => {
      if (!enabled) {
        updateNotificationPreferences({ enabled: false });
        return;
      }
      const permission = await requestNotificationPermission();
      setNotificationPermission(permission);
      updateNotificationPreferences({ enabled: permission === 'granted' });
    },
    [updateNotificationPreferences],
  );

  const resetLocalPreferences = useCallback((): void => {
    const next = resetNotificationPreferences();
    notificationPreferencesRef.current = next;
    setNotificationPreferencesState(next);
  }, []);

  const sendTestNotification = useCallback((): void => {
    showDesktopNotification({
      ...testNotificationContent(),
      tag: 'chief-test-notification',
    });
    if (notificationPreferencesRef.current.sound) {
      playNotificationSound();
    }
  }, []);

  const updateSettings = useCallback(
    async (patch: Partial<AppSettings>): Promise<UpdateSettingsResult> => {
      try {
        const response = await fetch('/api/settings', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        const data = (await response.json().catch(() => null)) as unknown;
        if (!response.ok) {
          const message =
            isRecord(data) && typeof data.error === 'string'
              ? data.error
              : `Could not save settings (${response.status})`;
          return { ok: false, error: message };
        }
        const next = parseAppSettings(data);
        if (!next) {
          return { ok: false, error: 'Server returned invalid settings.' };
        }
        setSettings(next);
        if (patch.defaultModel !== undefined) setModel(next.defaultModel);
        if (patch.defaultThink !== undefined) setThink(next.defaultThink);
        return { ok: true };
      } catch (cause) {
        return {
          ok: false,
          error: cause instanceof Error ? cause.message : 'Could not save settings.',
        };
      }
    },
    [],
  );

  const refreshSettingsStatus = useCallback(async (): Promise<void> => {
    const seq = statusSeqRef.current + 1;
    statusSeqRef.current = seq;
    setStatusLoading(true);
    try {
      const response = await fetch('/api/settings/status');
      if (!response.ok) return;
      const data = (await response.json()) as unknown;
      if (seq !== statusSeqRef.current) return;
      const parsed = parseServerStatus(data);
      if (parsed) setServerStatus(parsed);
    } catch {
      // Keep the previous status when the backend is unreachable.
    } finally {
      if (seq === statusSeqRef.current) setStatusLoading(false);
    }
  }, []);

  return {
    events,
    active,
    model,
    models,
    projectRoot,
    projectName,
    think,
    tokens,
    contextSize,
    files: filesRoot === projectRoot ? files : [],
    sessions,
    currentSessionId,
    serverError,
    connected,
    shells,
    shellsLoaded,
    shellNotices,
    notificationsEnabled,
    notificationPermission,
    notificationPreferences,
    setNotificationsEnabled,
    updateNotificationPreferences,
    resetLocalPreferences,
    sendTestNotification,
    settings,
    serverStatus,
    statusLoading,
    updateSettings,
    refreshSettingsStatus,
    setModel,
    setThink,
    refreshFiles,
    refreshSessions,
    refreshShells,
    stopShell,
    switchProject,
    pickProject,
    send,
    stop,
    newChat,
    openSession,
    renameSession,
    regenerateTitle,
    deleteSession,
    decide,
  };
}
