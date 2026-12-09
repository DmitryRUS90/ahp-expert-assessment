# AHP expert assessment application

The initial implementation establishes the Cloudflare Worker runtime, the D1 schema, the AHP calculation API, and the first account/session flow.

## Local development

1. Install Node.js and dependencies with `npm install`.
2. Replace the placeholder D1 database ID in `wrangler.jsonc` after creating the Cloudflare D1 database.
3. Apply the schema locally with `npm run db:migrate:local`.
4. Start the Worker and static asset server with `npm run dev`.
5. Add a private `app/.dev.vars` file with a long random `BOOTSTRAP_TOKEN` (this filename is ignored by Git) and use the token once at `/api/setup/bootstrap` to create the first administrator and workspace. For a deployed Worker, set the secret with `npx wrangler secret put BOOTSTRAP_TOKEN`.

`GET /api/health` reports service availability. `POST /api/ahp/pairwise/analyze` accepts a complete reciprocal matrix in `{ "matrix": [[...]] }` form and returns EV weights, CI/CR diagnostics, and the algorithm/table versions. `POST /api/auth/login`, `GET /api/auth/me`, and `POST /api/auth/logout` provide cookie-based login and session inspection. The one-time bootstrap request body is `{ "login": "admin", "displayName": "Administrator", "password": "at-least-12-characters", "workspaceName": "My workspace" }`; send the configured token as `Authorization: Bearer …`. The endpoint is disabled when `BOOTSTRAP_TOKEN` is not configured and can create an administrator only once per database.

Authenticated workspace routes support `GET/POST /api/workspaces/{workspaceId}/experts` and `GET/POST /api/workspaces/{workspaceId}/researches`. Writes require the workspace `admin` role. New studies are created as drafts with a versioned method selection and optional deadlines; selected existing experts can be assigned at creation. Admins can configure the hierarchy and activate a study. Experts can see their own assignments; evaluation input and result screens are still pending.

For a draft, admins can use `GET/PUT /api/researches/{researchId}` to inspect and save its hierarchy. `PUT` accepts a goal, criteria with optional one-level subcriteria, and a shared alternatives list; alternatives are materialized below each leaf criterion. `POST /api/researches/{researchId}/activate` checks for a complete hierarchy, at least one expert, and a future closing time before opening or scheduling the study. `GET /api/my/assignments` returns only the signed-in expert's assignments. Evaluation input, activation lifecycle automation for scheduled studies, and result screens are still pending.

The migrations define accounts, sessions, workspaces, research versions, assignments, revisioned judgments, calculation runs, results, exports, audit events, and an outbox. Passwords are stored as PBKDF2-SHA-256 hashes with per-account salts; session cookies are Secure, HttpOnly, SameSite=Lax and contain only an opaque token whose hash is stored in D1. Research hierarchy editing, study activation, invitation links, password changes, request throttling, expert evaluation screens, and reports remain for later increments. No live Cloudflare resources have been created.