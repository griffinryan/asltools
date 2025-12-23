import type { AuthPayload } from './auth';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthPayload | null;
    userId?: string | null;
  }
}
