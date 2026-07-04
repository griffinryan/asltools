import { loadEnv, type Connect, type Plugin, type ViteDevServer, type PreviewServer } from 'vite';
import type { ServerResponse } from 'node:http';

const TOKEN_PATH = '/token';
const CLIENT_SECRETS_URL = 'https://api.openai.com/v1/realtime/client_secrets';

interface RealtimeTokenEnv {
  apiKey?: string;
  model: string;
  voice: string;
}

function readEnv(env: Record<string, string | undefined>): RealtimeTokenEnv {
  return {
    apiKey: env.OPENAI_API_KEY,
    model: env.OPENAI_REALTIME_MODEL ?? 'gpt-realtime',
    voice: env.OPENAI_REALTIME_VOICE ?? 'marin'
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(payload);
}

/**
 * Mints a short-lived Realtime ephemeral token from OpenAI so the browser can
 * open a WebRTC session without ever seeing the standard API key. The key is
 * read from server-side env only (OPENAI_API_KEY, never VITE_-prefixed).
 */
async function handleTokenRequest(res: ServerResponse, env: RealtimeTokenEnv): Promise<void> {
  if (!env.apiKey) {
    // 501: realtime isn't configured on this server; client disables audio gracefully.
    sendJson(res, 501, {
      error: 'realtime_not_configured',
      message: 'OPENAI_API_KEY is not set on the server; realtime conversation is disabled.'
    });
    return;
  }

  try {
    const upstream = await fetch(CLIENT_SECRETS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        session: {
          type: 'realtime',
          model: env.model,
          audio: { output: { voice: env.voice } }
        }
      })
    });

    const text = await upstream.text();
    if (!upstream.ok) {
      console.error('Realtime token mint failed', upstream.status, text.slice(0, 500));
      sendJson(res, 502, { error: 'token_mint_failed', status: upstream.status });
      return;
    }

    // Pass the OpenAI JSON through unchanged (contains `value` + expiry), plus
    // the model so the client can target the right /v1/realtime/calls endpoint.
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }
    sendJson(res, 200, { ...(data as Record<string, unknown>), model: env.model });
  } catch (err) {
    console.error('Realtime token request error', err);
    sendJson(res, 500, { error: 'token_request_error' });
  }
}

function tokenMiddleware(env: RealtimeTokenEnv): Connect.NextHandleFunction {
  return (req, res, next) => {
    const url = req.url ?? '';
    const path = url.split('?')[0];
    if (path !== TOKEN_PATH) {
      next();
      return;
    }
    if (req.method !== 'GET') {
      sendJson(res as ServerResponse, 405, { error: 'method_not_allowed' });
      return;
    }
    void handleTokenRequest(res as ServerResponse, env);
  };
}

/**
 * Vite plugin exposing GET /token in both dev and preview servers. Uses Vite's
 * loaded env (which includes .env.local) so OPENAI_API_KEY stays server-side.
 */
export function realtimeTokenPlugin(): Plugin {
  let env: RealtimeTokenEnv = readEnv(process.env);
  return {
    name: 'realtime-token-endpoint',
    configResolved(config) {
      // config.env only exposes VITE_-prefixed vars; read all env (incl.
      // .env.local) so OPENAI_API_KEY is available server-side.
      const fileEnv = loadEnv(config.mode, config.envDir ?? process.cwd(), '');
      env = readEnv({ ...fileEnv, ...process.env });
    },
    configureServer(server: ViteDevServer) {
      server.middlewares.use(tokenMiddleware(env));
    },
    configurePreviewServer(server: PreviewServer) {
      server.middlewares.use(tokenMiddleware(env));
    }
  };
}
