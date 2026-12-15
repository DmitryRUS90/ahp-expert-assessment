# AHP expert assessment application

The initial implementation establishes the Cloudflare Worker runtime, the D1 schema, the AHP calculation API, and the first account/session flow.

## Local development

1. Install Node.js and dependencies with `npm install`.
2. Replace the placeholder D1 database ID in `wrangler.jsonc` after creating the Cloudflare D1 database.
3. Apply the schema locally with `npm run db:migrate:local`.
4. Start the Worker and static asset server with `npm run dev` and open the local address Wrangler prints.
5. On `localhost`, the first visit shows a one-time administrator setup form. For a deployed Worker, set a private `BOOTSTRAP_TOKEN` secret with `npx wrangler secret put BOOTSTRAP_TOKEN` and make the first setup request with that bearer token.
6. Pictures are stored in D1 (table `alternative_images`), so no R2 bucket is needed; the browser shrinks them to about 1.5 MB before uploading (the server accepts up to 1.8 MB).

`GET /api/health` reports service availability. `POST /api/ahp/pairwise/analyze` accepts a complete reciprocal matrix in `{ "matrix": [[...]] }` form and returns EV weights, CI/CR diagnostics, and the algorithm/table versions. `POST /api/auth/login`, `GET /api/auth/me`, and `POST /api/auth/logout` provide cookie-based login and session inspection. The one-time bootstrap request body is `{ "login": "admin", "displayName": "Administrator", "password": "at-least-12-characters", "workspaceName": "My workspace" }`; a loopback request can use it without a bearer token, while remote setup requires the configured `BOOTSTRAP_TOKEN`. Account creation is limited to once per database.

Authenticated workspace routes support `GET/POST /api/workspaces/{workspaceId}/experts`, `PATCH/DELETE /api/workspaces/{workspaceId}/experts/{userId}`, and `GET/POST /api/workspaces/{workspaceId}/researches`. Expert directory search uses `?q=` and matches Russian/Latin logins and names. Deletion disables the workspace membership, closes unfinished assignments, and retains submitted history; the expert can be restored by adding the existing login again. Editing login/name updates the shared account. Writes require the workspace `admin` role. New studies are created as drafts with a versioned method, object presentation (image or text), and optional deadlines; selected existing experts can be assigned at creation. Admins can choose 2–200 alternatives, name each object, and attach one JPEG/PNG/WebP image up to 5 MB. Image-based studies require an image for every alternative before activation. Files are stored in D1 and served only through an authenticated Worker route to an admin or assigned expert; they are not public bucket URLs.

For a draft, admins can use `GET/PUT /api/researches/{researchId}` to inspect and save its hierarchy and `POST /api/researches/{researchId}/alternatives/{alternativeId}/image` to upload an image. `GET` on the same image route returns the file only after an authorization check. `PUT` accepts a goal, criteria with optional one-level subcriteria, and a shared alternatives list; alternatives are materialized below each leaf criterion while each underlying alternative identity and image is shared across criteria. `PATCH /api/researches/{researchId}` changes a draft's title, objective, dates and experts. `POST /api/researches/{researchId}/activate` checks for a complete hierarchy, required images, at least one expert, and a future closing time before opening or scheduling the study. `GET /api/my/assignments` returns only the signed-in expert's assignments.

Experts open only their own assignments through `GET /api/my/assignments/{assignmentId}`. `GET` returns the questionnaire `revision`. `POST /save` takes `{baseRevision, responses}` with only the changed answers, saves them atomically and returns the new revision; `POST /submit` takes `{baseRevision}` and accepts only a complete questionnaire. Both return 409 if the questionnaire changed or closed meanwhile. `GET` and `save` also return the consistency ratio (CR) of every fully answered comparison matrix, with the comparison that disagrees most. Criteria and subcriteria are always compared first on the Saaty scale from 1/9 to 9: the expert picks the more important side and then a strength of 2–9, or "equal"; the selected alternative method (rating 1–7 or pairwise) applies only to objects. A comparison counts as answered only when both the side and the strength (or "equal") are chosen. On the scale 1–7 there is one section per object: its image (when the research uses images) once, with all leaf criteria below. With pairwise comparisons there is one section per leaf criterion. Reads remain available after closing, while writes are rejected after the assignment or study deadline or after submission. Submitted experts can see their own calculated results. Group results are revealed to experts after every assignment is submitted or closed as incomplete; admins can read group and individual results through `GET /api/researches/{researchId}/results`. A five-minute Cron Trigger marks a study completed when its deadline expires (or all assigned experts' individual deadlines have expired), closes unfinished assignments, and runs final calculation.

`DELETE /api/researches/{researchId}` permanently deletes a study after administrator confirmation, including answers, calculations, image objects and exports, while preserving the general audit trail. It is refused (409) while a study is scheduled or active and already holds expert answers. `POST /api/researches/{researchId}/archive` archives a completed study.

A result is calculated when a submission arrives or the cron finds a final result missing; a published result that includes every submitted questionnaire is not recalculated. The answers used by each run are stored per expert in `calculation_inputs`.

## Reports and sensitivity

For a calculated research, `GET /api/researches/{researchId}/sensitivity` (admin) moves one criterion or subcriterion weight at a time from 0 to 1, keeping the experts' judgments about the objects, and returns the exact weights at which the leader changes. `GET /report` returns aggregated data for the printable group report (admins at any time, assigned experts only after publication; no names or individual answers), and `GET /export` returns everything for the XLSX workbook (admin only, audited). Both files are built in the browser; PDF is saved from the browser's print window.

## Public link to results

For a published result an administrator can create a read-only link with `POST /api/researches/{researchId}/share` (`GET` reads it, `DELETE` revokes it). Anyone holding the link reads `GET /api/public/results/{token}` without signing in: title, objective, ranking, criteria weights and agreement figures; never names, logins, answers or identifiers of experts. With fewer than three experts the minimum and maximum of each score are withheld, because they would be the individual answers.

## Interface

The client is plain ES modules without a build step: `public/app.js` is the hash router, the screens are in `public/js/` (research list, experts, draft editor, results, questionnaire, sign-in), `public/reports.js` and `public/xlsx.js` build the files. The theme follows the system light/dark setting. The font (Golos Text, SIL OFL, `public/fonts/OFL.txt`) is served by the application itself. `public/logo.svg` is a placeholder logo.

## Accounts

Five failed sign-ins for one login from one address within 15 minutes are answered with 429 (also 50 per address and 50 per login). `POST /api/auth/password` takes `{currentPassword, newPassword}` and signs out other devices. `POST /api/workspaces/{workspaceId}/experts/{userId}/password` sets a temporary password that the expert must replace at the next sign-in; it is refused for accounts that also belong to another workspace.

## Code and tests

`src/worker.ts` only routes requests; handlers are in `src/routes/`, the calculation core in `src/ahp.ts` and `src/sensitivity.ts`. `npm test` runs the type check, the mathematical control cases of the specification (12.1) and scenario tests against a local Worker with a temporary database.

The migrations define accounts, sessions, workspaces, research versions, assignments, revisioned judgments, calculation runs, results, exports, audit events, and an outbox. Passwords are stored as PBKDF2-SHA-256 hashes with per-account salts; with the iteration count from the `PBKDF2_ITERATIONS` variable (10,000 for the free Workers plan, which allows 10 ms of CPU per request; at most 100,000, the Workers limit; raise it on the paid plan); session cookies are Secure, HttpOnly, SameSite=Lax and contain only an opaque token whose hash is stored in D1. To deploy, create the D1 database, set its real identifier in `wrangler.jsonc`, apply `npm run db:migrate:remote` (also after every update that adds files to `migrations/`, before `npm run deploy`), store `BOOTSTRAP_TOKEN` with Wrangler secrets, and run `npm run deploy`. No production Cloudflare resources have been created from this workspace.

