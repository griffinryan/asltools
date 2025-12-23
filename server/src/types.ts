import type { AuthPayload } from './auth.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthPayload | null;
    userId?: string | null;
  }
}
