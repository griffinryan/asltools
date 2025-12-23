import { createRemoteJWKSet, jwtVerify } from 'jose';
import { config } from './config.js';

export interface AuthPayload {
  sub: string;
  email?: string;
  name?: string;
}

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

function getIssuer(): string | null {
  if (config.auth0Issuer) return config.auth0Issuer;
  if (!config.auth0Domain) return null;
  return `https://${config.auth0Domain}/`;
}

function getJwks(): ReturnType<typeof createRemoteJWKSet> | null {
  const issuer = getIssuer();
  if (!issuer) return null;
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}.well-known/jwks.json`));
  }
  return jwks;
}

export async function verifyAuth0Token(token: string): Promise<AuthPayload | null> {
  const issuer = getIssuer();
  const audience = config.auth0Audience;
  const jwkSet = getJwks();
  if (!issuer || !audience || !jwkSet) {
    return null;
  }

  const { payload } = await jwtVerify(token, jwkSet, {
    issuer,
    audience
  });

  return {
    sub: String(payload.sub ?? ''),
    email: payload.email ? String(payload.email) : undefined,
    name: payload.name ? String(payload.name) : undefined
  };
}
