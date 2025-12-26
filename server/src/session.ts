import crypto from 'node:crypto';
import { queryOne } from './db.js';

export interface SessionRow {
  id: string;
  user_id: string;
  token: string;
  expires_at: string | null;
}

export async function createSession(
  userId: string,
  mode: 'guest' | 'oauth' | 'user',
  metadata: Record<string, unknown> = {}
): Promise<SessionRow> {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 14); // 14 days
  const session = await queryOne<SessionRow>(
    `
      INSERT INTO sessions (user_id, mode, token, expires_at, metadata)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING id, user_id, token, expires_at
    `,
    [userId, mode, token, expiresAt.toISOString(), metadata]
  );

  if (!session) {
    throw new Error('Failed to create session');
  }

  return session;
}

export async function getSessionByToken(token: string): Promise<SessionRow | null> {
  const session = await queryOne<SessionRow>(
    `
      SELECT id, user_id, token, expires_at
      FROM sessions
      WHERE token = $1
    `,
    [token]
  );

  if (!session) return null;
  if (session.expires_at && new Date(session.expires_at).getTime() < Date.now()) {
    return null;
  }

  return session;
}

export async function deleteSession(token: string): Promise<void> {
  await queryOne('DELETE FROM sessions WHERE token = $1', [token]);
}
