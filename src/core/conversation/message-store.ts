import type { AuthState } from '../auth';

export type MessageRole = 'user' | 'assistant' | 'system';

export interface StoredMessage {
  id: string;
  role: MessageRole;
  content: string;
  created_at: string;
  metadata?: Record<string, unknown>;
}

interface MessageStoreOptions {
  baseUrl: string;
  sessionId: string;
  userId?: string;
  mode: 'guest' | 'oauth' | 'user';
  token?: string;
}

interface MemoryChunk {
  text: string;
  tags?: string[];
}

export interface MemoryHit {
  id: string;
  text: string;
  tags: string[];
  created_at: string;
  distance: number;
}

export interface MemorySnippet {
  id: string;
  text: string;
  tags: string[];
  created_at: string;
}

function getApiBase(): string | null {
  const base = (import.meta as any).env?.VITE_API_BASE_URL as string | undefined;
  if (!base) return null;
  return base.endsWith('/') ? base.slice(0, -1) : base;
}

async function apiFetch<T>(
  baseUrl: string,
  path: string,
  init: RequestInit,
  userId?: string,
  token?: string
): Promise<T> {
  const headers = new Headers(init.headers ?? {});
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (userId) {
    headers.set('x-user-id', userId);
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const response = await fetch(`${baseUrl}${path}`, { ...init, headers });
  if (!response.ok) {
    throw new Error(`API request failed: ${response.status}`);
  }
  return (await response.json()) as T;
}

export class MessageStore {
  private baseUrl: string;
  private sessionId: string;
  private userId?: string;
  private token?: string;

  constructor(options: MessageStoreOptions) {
    this.baseUrl = options.baseUrl;
    this.sessionId = options.sessionId;
    this.userId = options.userId;
    this.token = options.token;
  }

  static async create(auth: AuthState): Promise<MessageStore | null> {
    const baseUrl = getApiBase();
    if (!baseUrl) return null;
    let sessionId = auth.sessionId;
    if (!sessionId) {
      const response = await apiFetch<{ session?: { id: string } }>(
        baseUrl,
        '/sessions',
        {
          method: 'POST',
          body: JSON.stringify({ mode: auth.mode })
        },
        auth.userId,
        auth.token
      );
      sessionId = response.session?.id;
      if (sessionId) {
        localStorage.setItem('rtv_session_id', sessionId);
      }
    }
    if (!sessionId) return null;
    return new MessageStore({
      baseUrl,
      sessionId,
      userId: auth.userId,
      mode: auth.mode,
      token: auth.token
    });
  }

  async persist(role: MessageRole, content: string, metadata?: Record<string, unknown>): Promise<void> {
    await apiFetch(
      this.baseUrl,
      `/sessions/${this.sessionId}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ role, content, metadata })
      },
      this.userId,
      this.token
    );
  }

  async fetchHistory(): Promise<StoredMessage[]> {
    const response = await apiFetch<{ messages: StoredMessage[] }>(
      this.baseUrl,
      `/sessions/${this.sessionId}/messages`,
      { method: 'GET' },
      this.userId,
      this.token
    );
    return response.messages;
  }

  async ingestMemories(chunks: MemoryChunk[]): Promise<void> {
    if (!chunks.length) return;
    await apiFetch(
      this.baseUrl,
      '/memories/ingest',
      {
        method: 'POST',
        body: JSON.stringify({ chunks })
      },
      this.userId,
      this.token
    );
  }

  async searchMemories(query: string, limit = 4): Promise<MemoryHit[]> {
    const response = await apiFetch<{ memories: MemoryHit[] }>(
      this.baseUrl,
      '/memories/search',
      {
        method: 'POST',
        body: JSON.stringify({ query, limit })
      },
      this.userId,
      this.token
    );
    return response.memories;
  }

  async fetchRecentMemories(limit = 3): Promise<MemorySnippet[]> {
    const query = new URLSearchParams({ limit: String(limit) });
    const response = await apiFetch<{ memories: MemorySnippet[] }>(
      this.baseUrl,
      `/memories/recent?${query.toString()}`,
      { method: 'GET' },
      this.userId,
      this.token
    );
    return response.memories;
  }
}
