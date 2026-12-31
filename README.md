# Relay — Full-stack messaging app

Relay is a responsive, text-first messaging app built as a portfolio project. It demonstrates authentication, relational data modeling, server-enforced authorization, message requests, group membership, abuse controls and real-time events. It does **not** claim end-to-end encryption.

## Stack and architecture

- **React + Vite + Tailwind CSS** — responsive browser client.
- **Node.js + Express** — REST API and validation.
- **PostgreSQL + Prisma** — persistent relational data and schema migrations.
- **Passport** — Google, GitHub and Apple OAuth strategies (enabled when credentials are present).
- **Argon2id + signed HttpOnly cookie** — password hashing and browser session token.
- **Socket.IO** — live message notifications and typing events; REST remains the source of truth.
- **Jest + Supertest** — API security tests.

The browser never stores an auth token in localStorage. In production, serve the app and API over HTTPS, set `NODE_ENV=production`, and keep secrets in the hosting provider's secret manager.

## Features

- Email/password registration and login; optional Google, GitHub and Apple OAuth.
- Unique usernames, profile editing and logout.
- Username/display-name search and public profile previews.
- Recipient-approved private message requests.
- Persistent text messages with sender and timestamp.
- Group creation, member addition/removal and member departure.
- Read positions, live message events and named typing indicators.
- Block and report controls.
- Responsive desktop/mobile chat layout and loading/empty/error feedback.

## Local setup

Requirements: Node.js 20+, PostgreSQL 14+ and npm.

1. Create a PostgreSQL database, for example:

   ```sql
   CREATE DATABASE relay;
   ```

2. Configure the API:

   ```bash
   cd backend
   cp .env.example .env
   ```

   Set `DATABASE_URL` to your local PostgreSQL connection string and replace `JWT_SECRET` with a random value of at least 32 characters. Keep `.env` private; it is ignored by Git.

3. Install dependencies and create the schema:

   ```bash
   npm install
   npx prisma generate
   npx prisma migrate dev --name init
   npm run dev
   ```

   The API runs at `http://localhost:3001`.

4. In a second terminal:

   ```bash
   cd frontend
   npm install
   npm run dev
   ```

   Open `http://localhost:5173`. Vite proxies `/api` and Socket.IO to the backend.

## OAuth provider setup

OAuth is optional; email/password works without third-party credentials. Create an OAuth application with each provider and use these exact callback URLs during local development:

- Google: `http://localhost:3001/api/auth/oauth/google/callback`
- GitHub: `http://localhost:3001/api/auth/oauth/github/callback`
- Apple: `http://localhost:3001/api/auth/oauth/apple/callback` (Apple sends the callback as a POST).

Set the corresponding variables in `backend/.env`:

- Google: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
- GitHub: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`.
- Apple: `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` (the private key is a secret; use escaped `\\n` line breaks if entering it as one environment value).

For production, register the production callback URLs and set `API_URL`, `FRONTEND_URL`, `NODE_ENV=production`, `DATABASE_URL` and `JWT_SECRET` in the deployment environment. Apple requires an Apple Developer account and a configured Services ID / Sign in with Apple key. Never commit provider secrets or private keys.

## Tests

From `backend/`:

```bash
npm test
```

The security suite covers weak-password validation, unauthenticated access, request-approval ownership, duplicate requests after acceptance, private conversation membership, removed group-member access, group-management permissions and blocked messaging. These tests use mocked Prisma calls; they do not replace end-to-end testing against a real PostgreSQL database.

## API overview

- `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`
- `GET /api/users/search`, `GET /api/users/:username`, `PATCH /api/users/me`
- `POST /api/users/:id/block`, `POST /api/users/:id/report`
- `GET /api/requests`, `POST /api/requests`, `POST /api/requests/:id/respond`
- `GET /api/conversations`, `POST /api/conversations/groups`
- `POST /api/conversations/:id/members`, `DELETE /api/conversations/:id/members/:userId`
- `GET /api/conversations/:id/messages`, `POST /api/conversations/:id/messages`, `POST /api/conversations/:id/read`

## Authorization and safety rules

- Every private conversation and group-history read checks current membership in the API. Removed group members lose access immediately.
- A private conversation is created only after its recipient accepts the request. A pending or declined request does not create a readable chat.
- Either-direction blocking prevents new requests and private message sending. Blocking also declines pending requests between the pair. Existing private membership is retained in the database but the API denies further messaging while the block exists.
- Group creators manage membership; members can leave. Only current members can read or send in a group.
- Reports are stored for later moderation review; this starter project does not include a moderator dashboard or automated enforcement.
- Auth endpoints are rate-limited, request bodies are size-limited, inputs are validated, and Helmet security headers are enabled.
- Session cookies are HttpOnly and SameSite=Lax; production cookies are Secure. Configure HTTPS and a strict trusted-origin deployment.

## Deployment guidance

Deploy the API and frontend behind HTTPS, provision a managed PostgreSQL database, run `npm ci` and `npx prisma migrate deploy` in the backend release step, and set the environment variables above. Build the frontend with `npm run build` and serve `frontend/dist` using a static host or reverse proxy. Configure the reverse proxy to forward `/api` and `/socket.io` to the API and preserve WebSocket upgrades. Set `FRONTEND_URL` and `API_URL` to the deployed origins. Keep database and OAuth credentials in deployment secrets.

## Current limitations / next steps

- Apple OAuth should be verified against a real Apple Developer configuration; provider-specific consent and account-linking edge cases need production testing.
- The initial UI exposes group creation and messaging; richer member management UI and profile-based block/report screens are sensible next additions.
- Read receipts currently persist a per-user read timestamp; a dedicated per-message receipt model would support precise multi-device receipts.
- Notifications are in-app real-time events only; email and push delivery are not included.
- Add CSRF-token protection if deployment ever requires cross-site cookie flows; keep same-site hosting where possible.
- Add moderation tooling, account recovery/email verification, pagination, audit logging, and E2E tests before operating as a public service.
- Messages are protected by HTTPS in transit and database access controls at rest; they are **not end-to-end encrypted**.
