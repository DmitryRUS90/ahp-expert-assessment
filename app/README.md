# AHP expert assessment application

The initial implementation establishes the Cloudflare Worker runtime, the D1 schema, the AHP calculation API, and the first account/session flow.

## Local development

1. Install Node.js and dependencies with `npm install`.
2. Replace the placeholder D1 database ID in `wrangler.jsonc` after creating the Cloudflare D1 database.
3. Apply the schema locally with `npm run db:migrate:local`.
4. Start the Worker and static asset server with `npm run dev` and open the local address Wrangler prints.
5. On `localhost`, the first visit shows a one-time administrator setup form. For a deployed Worker, set a private `BOOTSTRAP_TOKEN` secret with `npx wrangler secret put BOOTSTRAP_TOKEN` and make the first setup request with that bearer token.

`GET /api/health` reports service availability. `POST /api/ahp/pairwise/analyze` accepts a complete reciprocal matrix in `{ "matrix": [[...]] }` form and returns EV weights, CI/CR diagnostics, and the algorithm/table versions. `POST /api/auth/login`, `GET /api/auth/me`, and `POST /api/auth/logout` provide cookie-based login and session inspection. The one-time bootstrap request body is `{ "login": "admin", "displayName": "Administrator", "password": "at-least-12-characters", "workspaceName": "My workspace" }`; a loopback request can use it without a bearer token, while remote setup requires the configured `BOOTSTRAP_TOKEN`. Account creation is limited to once per database.

Authenticated workspace routes support `GET/POST /api/workspaces/{workspaceId}/experts` and `GET/POST /api/workspaces/{workspaceId}/researches`. Writes require the workspace `admin` role. New studies are created as drafts with a versioned method selection and optional deadlines; selected existing experts can be assigned at creation. Admins can configure the hierarchy and activate a study. Experts can see their own assignments; evaluation input and result screens are still pending.

For a draft, admins can use `GET/PUT /api/researches/{researchId}` to inspect and save its hierarchy. `PUT` accepts a goal, criteria with optional one-level subcriteria, and a shared alternatives list; alternatives are materialized below each leaf criterion. `POST /api/researches/{researchId}/activate` checks for a complete hierarchy, at least one expert, and a future closing time before opening or scheduling the study. `GET /api/my/assignments` returns only the signed-in expert's assignments.

Experts open only their own assignments through `GET /api/my/assignments/{assignmentId}`. `POST /save` validates and revision-saves provided answers; `POST /submit` accepts only a complete questionnaire. Rating questions use integer values 1–7. Pairwise questions record the usual reciprocal Saaty set from 1/9 through 9. Reads remain available after closing, while writes are rejected after the assignment or study deadline or after submission. Calculation runs, consistency reports, and group publication are the next increment.

The migrations define accounts, sessions, workspaces, research versions, assignments, revisioned judgments, calculation runs, results, exports, audit events, and an outbox. Passwords are stored as PBKDF2-SHA-256 hashes with per-account salts; session cookies are Secure, HttpOnly, SameSite=Lax and contain only an opaque token whose hash is stored in D1. Research hierarchy editing, study activation, invitation links, password changes, request throttling, expert evaluation screens, and reports remain for later increments. No live Cloudflare resources have been created.