import type { FastifyRequest } from 'fastify';
import { queryOne, query } from './db.js';

export interface UserRow {
  id: string;
  email: string | null;
  display_name: string;
  avatar_url: string | null;
  is_guest: boolean;
}

export async function resolveUser(request: FastifyRequest): Promise<UserRow | null> {
  if (request.userId) {
    return queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [request.userId]);
  }
  const headerUserId = request.headers['x-user-id'];
  if (typeof headerUserId === 'string' && headerUserId.length > 0) {
    return queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [headerUserId]);
  }

  if (!request.auth?.sub) return null;

  const sub = request.auth.sub;
  const [providerRaw, providerUserIdRaw] = sub.includes('|') ? sub.split('|') : ['auth0', sub];
  const provider = providerRaw || 'auth0';
  const providerUserId = providerUserIdRaw || sub;

  const existing = await queryOne<UserRow>(
    `
      SELECT users.*
      FROM auth_identities
      JOIN users ON users.id = auth_identities.user_id
      WHERE auth_identities.provider = $1 AND auth_identities.provider_user_id = $2
    `,
    [provider, providerUserId]
  );

  if (existing) return existing;

  const displayName = request.auth.name ?? request.auth.email ?? 'User';
  const newUser = await queryOne<UserRow>(
    `
      INSERT INTO users (email, display_name, is_guest)
      VALUES ($1, $2, false)
      RETURNING *
    `,
    [request.auth.email ?? null, displayName]
  );

  if (!newUser) return null;

  await query(
    `
      INSERT INTO auth_identities (user_id, provider, provider_user_id)
      VALUES ($1, $2, $3)
    `,
    [newUser.id, provider, providerUserId]
  );

  return newUser;
}
