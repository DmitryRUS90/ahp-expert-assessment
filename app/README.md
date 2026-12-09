# AHP expert assessment application

The first implementation increment establishes the Cloudflare Worker runtime, a D1 schema migration, and a small AHP calculation API. The product screens and authenticated workflows are intentionally built in later increments on top of this foundation.

## Local development

1. Install Node.js and dependencies with `npm install`.
2. Replace the placeholder D1 database ID in `wrangler.jsonc` after creating the Cloudflare D1 database.
3. Apply the schema locally with `npm run db:migrate:local`.
4. Start the Worker and static asset server with `npm run dev`.

`GET /api/health` reports service availability. `POST /api/ahp/pairwise/analyze` accepts a complete reciprocal matrix in `{ "matrix": [[...]] }` form and returns EV weights, CI/CR diagnostics, and the algorithm/table versions.

The first migration defines accounts, sessions, workspaces, research versions, assignments, revisioned judgments, calculation runs, results, exports, audit events, and an outbox. Authentication and role-checked CRUD routes are the next implementation increment; this scaffold does not expose protected research data.

