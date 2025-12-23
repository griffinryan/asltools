import type { FastifyInstance } from 'fastify';
import { query, queryOne, withTransaction } from '../db';
import { resolveUser } from '../user-context';
import { embedTexts, toVectorSql } from '../embeddings';

interface GuestBody {
  displayName?: string;
}

interface SessionBody {
  mode?: 'guest' | 'oauth';
  metadata?: Record<string, unknown>;
}

interface MessageBody {
  role: 'user' | 'assistant' | 'system';
  content: string;
  metadata?: Record<string, unknown>;
}

interface SystemVarsBody {
  updates: Array<{ key: string; value: unknown }>;
}

interface MemoryBody {
  chunks: Array<{ text: string; tags?: string[] }>;
}

interface MemorySearchBody {
  query: string;
  limit?: number;
}

interface MemoryRecentQuery {
  limit?: number;
}

export async function coreRoutes(fastify: FastifyInstance) {
  fastify.get('/health', async () => ({ ok: true }));

  fastify.post<{ Body: GuestBody }>('/guest', async (request) => {
    const displayName = request.body?.displayName?.trim() || 'Guest Operator';
    const user = await queryOne<{
      id: string;
      display_name: string;
      is_guest: boolean;
      email: string | null;
      avatar_url: string | null;
      created_at: string;
    }>(
      `
        INSERT INTO users (display_name, is_guest)
        VALUES ($1, true)
        RETURNING *
      `,
      [displayName]
    );

    if (!user) {
      throw new Error('Failed to create guest user');
    }

    const session = await queryOne<{ id: string; created_at: string }>(
      `
        INSERT INTO sessions (user_id, mode)
        VALUES ($1, 'guest')
        RETURNING id, created_at
      `,
      [user.id]
    );

    return { user, session };
  });

  fastify.get('/me', async (request, reply) => {
    const user = await resolveUser(request);
    if (!user) {
      reply.code(401);
      return { error: 'unauthorized' };
    }
    return { user };
  });

  fastify.post<{ Body: SessionBody }>('/sessions', async (request, reply) => {
    const user = await resolveUser(request);
    if (!user) {
      reply.code(401);
      return { error: 'unauthorized' };
    }
    const mode = request.body?.mode ?? (user.is_guest ? 'guest' : 'oauth');
    const metadata = request.body?.metadata ?? {};

    const session = await queryOne<{ id: string; created_at: string }>(
      `
        INSERT INTO sessions (user_id, mode, metadata)
        VALUES ($1, $2, $3)
        RETURNING id, created_at
      `,
      [user.id, mode, metadata]
    );

    return { session };
  });

  fastify.get('/sessions/:id/messages', async (request, reply) => {
    const user = await resolveUser(request);
    if (!user) {
      reply.code(401);
      return { error: 'unauthorized' };
    }
    const sessionId = (request.params as { id: string }).id;
    const session = await queryOne<{ id: string }>(
      'SELECT id FROM sessions WHERE id = $1 AND user_id = $2',
      [sessionId, user.id]
    );
    if (!session) {
      reply.code(404);
      return { error: 'not_found' };
    }

    const messages = await query<{
      id: string;
      role: string;
      content: string;
      created_at: string;
      metadata: Record<string, unknown>;
    }>('SELECT id, role, content, created_at, metadata FROM messages WHERE session_id = $1 ORDER BY created_at ASC', [
      sessionId
    ]);

    return { messages };
  });

  fastify.post<{ Body: MessageBody }>('/sessions/:id/messages', async (request, reply) => {
    const user = await resolveUser(request);
    if (!user) {
      reply.code(401);
      return { error: 'unauthorized' };
    }
    const sessionId = (request.params as { id: string }).id;
    const session = await queryOne<{ id: string }>(
      'SELECT id FROM sessions WHERE id = $1 AND user_id = $2',
      [sessionId, user.id]
    );
    if (!session) {
      reply.code(404);
      return { error: 'not_found' };
    }
    const body = request.body;
    if (!body?.content || !body.role) {
      reply.code(400);
      return { error: 'invalid_body' };
    }

    const message = await queryOne<{
      id: string;
      role: string;
      content: string;
      created_at: string;
    }>(
      `
        INSERT INTO messages (session_id, role, content, metadata)
        VALUES ($1, $2, $3, $4)
        RETURNING id, role, content, created_at
      `,
      [sessionId, body.role, body.content, body.metadata ?? {}]
    );

    return { message };
  });

  fastify.patch<{ Body: SystemVarsBody }>('/system-vars', async (request, reply) => {
    const user = await resolveUser(request);
    if (!user) {
      reply.code(401);
      return { error: 'unauthorized' };
    }
    const updates = request.body?.updates ?? [];
    if (!Array.isArray(updates) || updates.length === 0) {
      reply.code(400);
      return { error: 'invalid_body' };
    }

    await withTransaction(async (client) => {
      for (const update of updates) {
        await client.query(
          `
            INSERT INTO system_vars (user_id, key, value)
            VALUES ($1, $2, $3)
            ON CONFLICT (user_id, key)
            DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
          `,
          [user.id, update.key, update.value]
        );
      }
    });

    return { ok: true };
  });

  fastify.post<{ Body: MemoryBody }>('/memories/ingest', async (request, reply) => {
    const user = await resolveUser(request);
    if (!user) {
      reply.code(401);
      return { error: 'unauthorized' };
    }
    const chunks = request.body?.chunks ?? [];
    if (!Array.isArray(chunks) || chunks.length === 0) {
      reply.code(400);
      return { error: 'invalid_body' };
    }

    const texts = chunks.map((chunk) => chunk.text?.trim()).filter(Boolean) as string[];
    let embeddings: number[][] | null = null;
    try {
      if (texts.length) embeddings = await embedTexts(texts);
    } catch (err) {
      request.log.warn({ err }, 'Embedding generation failed; storing text only');
      embeddings = null;
    }

    await withTransaction(async (client) => {
      let index = 0;
      for (const chunk of chunks) {
        const text = chunk.text?.trim();
        if (!text) continue;
        const embedding = embeddings ? embeddings[index] : null;
        index += 1;
        await client.query(
          `
            INSERT INTO memories (user_id, text, tags, embedding)
            VALUES ($1, $2, $3, $4)
          `,
          [user.id, text, chunk.tags ?? [], embedding ? toVectorSql(embedding) : null]
        );
      }
    });

    return { ok: true, saved: chunks.length };
  });

  fastify.post<{ Body: MemorySearchBody }>('/memories/search', async (request, reply) => {
    const user = await resolveUser(request);
    if (!user) {
      reply.code(401);
      return { error: 'unauthorized' };
    }
    const queryText = request.body?.query?.trim();
    if (!queryText) {
      reply.code(400);
      return { error: 'invalid_body' };
    }
    const limit = Math.max(1, Math.min(8, request.body?.limit ?? 4));
    let embedding: number[];
    try {
      const [vector] = await embedTexts([queryText]);
      embedding = vector;
    } catch (err) {
      reply.code(500);
      return { error: 'embedding_failed' };
    }

    const rows = await query<{
      id: string;
      text: string;
      tags: string[];
      created_at: string;
      distance: number;
    }>(
      `
        SELECT id, text, tags, created_at, (embedding <-> $2::vector) AS distance
        FROM memories
        WHERE user_id = $1 AND embedding IS NOT NULL
        ORDER BY embedding <-> $2::vector
        LIMIT $3
      `,
      [user.id, toVectorSql(embedding), limit]
    );

    return { memories: rows };
  });

  fastify.get<{ Querystring: MemoryRecentQuery }>('/memories/recent', async (request, reply) => {
    const user = await resolveUser(request);
    if (!user) {
      reply.code(401);
      return { error: 'unauthorized' };
    }
    const limit = Math.max(1, Math.min(8, Number(request.query?.limit ?? 4)));
    const rows = await query<{
      id: string;
      text: string;
      tags: string[];
      created_at: string;
    }>(
      `
        SELECT id, text, tags, created_at
        FROM memories
        WHERE user_id = $1
        ORDER BY created_at DESC
        LIMIT $2
      `,
      [user.id, limit]
    );

    return { memories: rows };
  });
}
