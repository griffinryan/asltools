import 'dotenv/config';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { config } from './config.js';
import { verifyAuth0Token } from './auth.js';
import { getSessionByToken } from './session.js';
import { coreRoutes } from './routes/core.js';
import './types';

const server = Fastify({ logger: true });

await server.register(cors, {
  origin: true,
  credentials: true
});

server.addHook('onRequest', async (request) => {
  const authHeader = request.headers.authorization;
  if (!authHeader) {
    request.auth = null;
    return;
  }
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;
  try {
    const session = await getSessionByToken(token);
    if (session) {
      request.userId = session.user_id;
      request.auth = null;
      return;
    }
    request.auth = await verifyAuth0Token(token);
  } catch (err) {
    request.log.warn({ err }, 'Failed to verify auth token');
    request.auth = null;
  }
});

await server.register(coreRoutes);

server.listen({ port: config.port, host: '0.0.0.0' }).catch((err) => {
  server.log.error(err);
  process.exit(1);
});
