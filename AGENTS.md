# Monorepo structure

- `apps/web/` — Next.js frontend (`@veil/web`)
- `apps/server/` — Go backend (Encore + Pion WebRTC)
- `packages/` — Shared workspace packages and config

Uses npm workspaces + Turborepo for JS packages. Run `npm install` from root.
The web app connects directly to `apps/server/` over WebRTC. There is no relay app.
Server is a separate Encore app — run with `encore run` from `apps/server/`.

## Next.js

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
