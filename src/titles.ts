import type { ChatRequest, ChatResponse } from 'ollama';

export type TitleChat = (
  request: ChatRequest & { stream: false },
  signal: AbortSignal,
) => Promise<ChatResponse>;
