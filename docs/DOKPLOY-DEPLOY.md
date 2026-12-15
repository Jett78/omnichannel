# Deploying on a VPS with Dokploy

Production stack: `docker-compose.dokploy.yml` (the root
`docker-compose.yml` stays as the local-dev Postgres/Redis stack —
do not deploy that one).

Five containers — four from one image (`Dockerfile`), plus Postgres:

| Service    | Command            | Port | Public?                          |
| ---------- | ------------------ | ---- | -------------------------------- |
| `web`      | `npm run start`    | 3000 | Yes — your app domain            |
| `worker`   | `npm run worker`   | —    | No                               |
| `realtime` | `npm run realtime` | 4001 | Yes — a separate socket domain   |
| `postgres` | Postgres 16        | 5432 | No — internal only, data volume  |
| `redis`    | Redis 7 (AOF)      | 6379 | No — internal only, data volume  |

Postgres is self-hosted (the `postgres` service): `DATABASE_URL` is
wired internally by the compose file from `POSTGRES_USER` /
`POSTGRES_PASSWORD` / `POSTGRES_DB`. Production data does **not**
move by itself — dump Neon and restore it into the container before
cutover (see "Database migration" below). Redis also moves in-house
(the `redis` service), which ends the Upstash command-cap problem.

## 0. Before you start

- A VPS with Dokploy installed (2 vCPU / 4 GB RAM is comfortable).
- Two DNS A records pointing at the VPS:
  - your app domain, e.g. `inbox.yourdomain.com`
  - a socket domain, e.g. `ws.yourdomain.com`
  (The socket needs its own domain because the browser connects to it
  directly — it is baked into the page as `NEXT_PUBLIC_SOCKET_URL`.)

## 1. Create the Compose service in Dokploy

1. New Project → **Compose**.
2. Provider: GitHub, repository `Jett78/omnichannel`, branch `main`.
3. Compose file path: `docker-compose.dokploy.yml`.
4. Do **not** deploy yet — environment and domains come first.

## 2. Environment (Dokploy → this service → Environment)

Paste values for the variables the compose file references. Where
each value comes from:

- `APP_URL` — `https://` + your app domain.
- `BETTER_AUTH_URL` — same value as `APP_URL`.
- `NEXT_PUBLIC_SOCKET_URL` — `https://` + your socket domain.
  This is also a **build argument**: it is baked into the browser
  bundle, so it must be set before the first deploy, and changing it
  later needs a redeploy.
- `POSTGRES_USER`, `POSTGRES_DB` — optional; both default to
  `omnichannel`. `POSTGRES_PASSWORD` — **required**: set a strong
  password. Avoid URL-special characters (`@ : / # ?`) in it — the
  compose file interpolates it into `DATABASE_URL`. Do **not** set
  `DATABASE_URL` itself; it is built internally from these three.
- `BETTER_AUTH_SECRET`, `ENCRYPTION_KEY` — copy the **exact** current
  production values. A different `ENCRYPTION_KEY` makes every stored
  channel credential (Meta/WhatsApp/Telegram/Gmail tokens) unreadable;
  a different `BETTER_AUTH_SECRET` logs every user out.
- `MAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`,
  `SMTP_PASS` — copy from the current deployment.
- `META_*`, `INSTAGRAM_*`, `WHATSAPP_*` — copy from the current
  deployment, **including `META_APP_SECRET_2`** (the WhatsApp test
  number lives under the second Meta app). For the three
  `*_REDIRECT_URI` values, take the current value and replace only
  the domain with your new app domain.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` — copy over.
  `GOOGLE_REDIRECT_URI` — same path as now, new domain.
- `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL` — copy over (fallback only;
  per-workspace keys set in the app take precedence).
- `TIKTOK_*` — copy over if present; harmless either way.

Do **not** set `DATABASE_URL`, `REDIS_URL`, `PORT`, or
`SOCKET_PORT` — the compose file wires those internally.

## 3. Domains (Dokploy → this service → Domains)

- Add domain: your app domain → service `web`, port **3000**, HTTPS on.
- Add domain: your socket domain → service `realtime`, port **4001**,
  HTTPS on.

Both services already join `dokploy-network` in the compose file,
which is what lets Dokploy's Traefik route to them. No host ports are
published.

## 4. Deploy

Deploy and watch the logs. The first build takes several minutes
(dependencies + Next.js production build). Expected end state: all
five services running, `web` healthcheck green, worker logs showing
the BullMQ workers started and the boot recovery sweep ran.

Schema migrations run automatically: the `web` service command is
`npx prisma migrate deploy && npx tsx scripts/ensure-platform-admin.ts && npm run start`, so every redeploy
(including CI/CD auto-deploys) applies pending migrations before
serving traffic, and `worker`/`realtime` wait for web to be healthy.
Never deploy code with a schema change expecting a manual migration
step afterwards — that gap left the VPS database behind the code on
2026-12-15 and every sign-in failed with a 500. If a migration
fails, web does not start and its healthcheck stays red; check the
web logs for the Prisma error.

Platform admin without terminal access: on boot,
`scripts/ensure-platform-admin.ts` promotes
`SUPERADMIN_EMAIL` (default `jeet.nepaltech@gmail.com`) to platform
admin, creating the account with `SUPERADMIN_PASSWORD` (default
`Admin@123`) only if it does not exist yet. Existing passwords are
never reset unless `SUPERADMIN_RESET_PASSWORD=true`. Sign out/in to
land on `/admin`, and change the default password after first
sign-in.

## Database migration (Neon → the postgres container)

Do this once, at cutover, while the old deployment is quiet (the
Render worker is suspended, so nothing is writing):

1. Dump Neon from any machine with `pg_dump` (use the current Neon
   `DATABASE_URL` from Render's worker env):
   `pg_dump "<NEON_DATABASE_URL>" -Fc -f omnichannel.dump`
2. Copy the dump to the VPS and restore it into the running
   container (Dokploy's terminal for the `postgres` service works):
   `pg_restore -U omnichannel -d omnichannel --no-owner omnichannel.dump`
   (adjust user/db if you changed the `POSTGRES_*` defaults).
3. Sanity-check before going live: row counts on a few tables
   (`Channel`, `Conversation`, `Message`, `User`) should match Neon.
4. `ENCRYPTION_KEY` must be the exact production value (step 2) —
   the restored channel credentials are encrypted with it.

After cutover, the VPS Postgres is the only live database. Neon
becomes a stale snapshot: any rollback after cutover loses data
written since, unless it is dumped back the same way. Back up the
`postgres-data` volume (or schedule `pg_dump` on the VPS) — there is
no Neon safety net anymore.

## 5. Point the outside world at the new domain

Until these are done, the VPS app works but channel callbacks still
target the old Vercel address:

- **Meta apps (both `OmniChannel` and `OmniChannel Dev`)**: webhook
  callback URLs → `https://<app-domain>/api/webhooks/facebook`,
  `/api/webhooks/instagram`, `/api/webhooks/whatsapp`; add the new
  `*_REDIRECT_URI` values in the Facebook/Instagram login settings.
- **Google Cloud console** (project "OmniChannel"): add the new
  `GOOGLE_REDIRECT_URI` to the OAuth client's authorized redirect
  URIs.
- **Telegram**: in the app, disconnect and reconnect the Telegram
  channel — reconnecting re-registers the bot webhook at the new
  domain.
- **Website widget** on your portfolio: re-copy the embed snippet
  from Channels → website channel (the snippet points at the app
  domain). The channel token itself does not change.
- **TikTok** (when the Business API app is approved): set the
  redirect URL to the new domain in the TikTok portal.

## 6. Verify

- Open the app domain: login works, your workspaces and history are
  all there (restored from the Neon dump — spot-check a known
  conversation).
- Inbox: open a conversation — new messages appear live (socket
  connected to the socket domain).
- Send a test message from the website widget on your portfolio and
  reply from the inbox.
- Dokploy logs for `worker`: no Redis connection errors.

## Cutover warning

Run the worker in **exactly one place**. Two workers on the same
queues would double-process events and double-send messages. The
Render worker is currently suspended, so starting the VPS worker is
safe — but if you ever revive the Render services, stop the VPS
worker first (or the other way round).

Rollback: the Vercel deployment is untouched by all of this —
point DNS and the external callbacks back, and stop the VPS worker
before restarting anything on Render. But note the database caveat
above: after cutover the VPS Postgres holds the live data, so a
rollback also needs the data dumped back to Neon, or whatever was
written on the VPS after cutover is lost.
