# ─── Unified Omnichannel Inbox — one image, three processes ─────────────────
# The same image runs every app service; only the command differs:
#   web      → npm run start     (Next.js, port 3000)
#   worker   → npm run worker    (BullMQ processors, no port)
#   realtime → npm run realtime  (Socket.IO, SOCKET_PORT 4001)
#
# The runner copies the WHOLE built app (source included) because the
# worker and realtime processes run TypeScript sources via tsx and
# import from lib/, services/ and integrations/ — copying only .next
# (the old Phase 1 layout) leaves them unable to start.
#
# Debian slim (glibc), not Alpine: Prisma's generate step and native
# deps are unreliable on musl.

FROM node:22-slim AS base
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# ─── Dependencies ─────────────────────────────────────────────────────────────
FROM base AS deps
COPY package.json package-lock.json ./
# prisma/ must be present before install: the postinstall script runs
# `prisma generate`, which reads the schema.
COPY prisma ./prisma
RUN npm ci

# ─── Build ────────────────────────────────────────────────────────────────────
FROM base AS builder
# NEXT_PUBLIC_* values are inlined into the browser bundle at build
# time, so the socket URL must arrive as a build argument. The
# compose file passes it from the deployment environment.
ARG NEXT_PUBLIC_SOCKET_URL
ENV NEXT_PUBLIC_SOCKET_URL=$NEXT_PUBLIC_SOCKET_URL
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# generated/ is gitignored, so a fresh clone (Dokploy's build context)
# does not contain the Prisma client — generate it here explicitly.
RUN npx prisma generate
RUN npm run build

# ─── Runner ───────────────────────────────────────────────────────────────────
FROM base AS runner
ENV NODE_ENV=production
COPY --from=builder /app ./
EXPOSE 3000 4001
CMD ["npm", "run", "start"]
