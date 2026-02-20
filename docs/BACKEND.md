# Backend Notes (Archived)

The demo app currently runs frontend-only in default guest mode.

## Current status
- Backend auth/session/memory flows are removed from the active frontend runtime.
- `index.html` now routes directly into `/app/` as guest.
- No API base URL is required for the main demo path.

## Legacy backend code
The previous Fastify + Postgres stack remains under `server/` for reference and potential future reintroduction, but it is not required for current demo operation.
