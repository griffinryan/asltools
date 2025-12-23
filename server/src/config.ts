export interface AppConfig {
  port: number;
  databaseUrl: string;
  auth0Domain?: string;
  auth0Audience?: string;
  auth0Issuer?: string;
}

export const config: AppConfig = {
  port: Number(process.env.PORT ?? 8787),
  databaseUrl: process.env.DATABASE_URL ?? '',
  auth0Domain: process.env.AUTH0_DOMAIN,
  auth0Audience: process.env.AUTH0_AUDIENCE,
  auth0Issuer: process.env.AUTH0_ISSUER
};

if (!config.databaseUrl) {
  throw new Error('DATABASE_URL is required');
}
