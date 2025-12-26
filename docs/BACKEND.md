# Backend + Local DB

## Local Postgres (Docker)
1) Start Postgres with pgvector:
   - `npm run dev:db`
2) Confirm the database is running:
   - `docker ps` should show `pgvector/pgvector:pg16` on port 5432.
3) Stop the database when done:
   - `npm run dev:down`
4) Reset the local DB (recreate schema):
   - `docker compose down -v`

## Server setup
1) Copy env template:
   - `cp server/.env.example server/.env`
2) Ensure `DATABASE_URL` points to your local or managed Postgres.
3) Optional (for embeddings): set `OPENAI_API_KEY` and `OPENAI_EMBEDDING_MODEL`.
4) Start the API server:
   - `npm run dev:server`

## Frontend setup
1) Copy env template:
   - `cp .env.example .env`
2) Start Vite:
   - `npm run dev`

The frontend will call the API at `VITE_API_BASE_URL` for guest sessions and message persistence.
Memory recall is fetched on app load (`/memories/recent`) and updated per transcript via vector search (`/memories/search`).
