# Deploying on a VPS with Dokploy

Production stack: `docker-compose.dokploy.yml` (the root
`docker-compose.yml` stays as the local-dev Postgres/Redis stack —
do not deploy that one).

Four containers from one image (`Dockerfile`):

| Service    | Command            | Port | Public?                          |
| ---------- | ------------------ | ---- | -------------------------------- |
| `web`      | `npm run start`    | 3000 | Yes — your app domain            |
| `worker`   | `npm run worker`   | —    | No                               |
| `realtime` | `npm run realtime` | 4001 | Yes — a separate socket domain   |
| `redis`    | Redis 7 (AOF)      | 6379 | No — internal only, data volume  |

Postgres is **not** in the stack: `DATABASE_URL` keeps pointing at
the existing Neon database, so all production data carries over
untouched. Redis moves in-house (the `redis` service), which also
ends the Upstash command-cap problem.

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
- `DATABASE_URL` — copy the current value from Vercel/Render (Neon).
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

Do **not** set `REDIS_URL`, `PORT`, or `SOCKET_PORT` — the compose
file wires those internally.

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
four services running, `web` healthcheck green, worker logs showing
the BullMQ workers started and the boot recovery sweep ran.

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
  all there (same Neon database).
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

Rollback is simple: the Vercel deployment is untouched by all of
this — point DNS and the external callbacks back, and stop the VPS
worker before restarting anything on Render.
