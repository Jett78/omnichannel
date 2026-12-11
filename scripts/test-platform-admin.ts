/**
 * Phase A platform-admin probe — runs against a RUNNING local server
 * plus the local database.
 *
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-admin.ts      (terminal 2)
 *
 * Base URL override: PLATFORM_ADMIN_TEST_BASE_URL=http://localhost:3000
 *
 * Proves the /admin boundary end to end over HTTP:
 *  - signed-out and non-admin users get 404 on /admin and
 *    /api/admin/me (the console is invisible, never a redirect/403);
 *  - a platform admin gets 200 on both;
 *  - a sign-up payload carrying isPlatformAdmin:true does NOT grant it
 *    (input:false in lib/auth.ts), checked against the DB row;
 *  - sign-in responses carry the flag the login form routes on;
 *  - a normal user's /dashboard still works.
 *
 * Test users use unique emails per run and are deleted at the end.
 * Email verification is flipped directly in the DB (mail does not
 * deliver locally); sign-ins are spaced to stay under Better Auth's
 * rate limiter.
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_ADMIN_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);
const PASSWORD = "probe-password-123";

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ?? "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

let passed = 0;
let failed = 0;
const createdEmails: string[] = [];

function pass(name: string) {
  passed += 1;
  console.log(`  PASS  ${name}`);
}

function fail(name: string, detail?: string) {
  failed += 1;
  console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}

function check(name: string, condition: boolean, detail?: string) {
  if (condition) pass(name);
  else fail(name, detail);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function signUp(
  label: string,
  extra: Record<string, unknown> = {},
): Promise<{ email: string; status: number }> {
  const email = `platform-admin-${label}-${runId}@test.local`;
  createdEmails.push(email);
  const res = await fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ name: `Probe ${label}`, email, password: PASSWORD, ...extra }),
  });
  return { email, status: res.status };
}

async function signIn(
  email: string,
): Promise<{ status: number; cookie: string; isPlatformAdmin: unknown }> {
  await sleep(1200); // stay under Better Auth's sign-in rate limiter
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const body = (await res.json().catch(() => null)) as {
    user?: { isPlatformAdmin?: unknown };
  } | null;
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  return { status: res.status, cookie, isPlatformAdmin: body?.user?.isPlatformAdmin };
}

async function get(path: string, cookie?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${BASE}${path}`, {
    headers: cookie ? { cookie } : {},
    redirect: "manual",
  });
  return { status: res.status, text: await res.text() };
}

let probeWorkspaceId: string | null = null;
let probeOrganizationId: string | null = null;

async function main(): Promise<void> {
  console.log(`Platform-admin probe (run ${runId}) against ${BASE}\n`);

  // ── Setup: invitations first (Phase B closed self-serve sign-up;
  // only pending invitees may create an account) ─────────────────────
  const organization = await prisma.organization.create({
    data: { name: `Probe Org ${runId}`, slug: `probe-org-${runId}` },
  });
  probeOrganizationId = organization.id;
  const workspace = await prisma.workspace.create({
    data: {
      organizationId: organization.id,
      name: `Probe Workspace ${runId}`,
      slug: `probe-workspace-${runId}`,
    },
  });
  probeWorkspaceId = workspace.id;
  for (const label of ["admin", "user", "evil"]) {
    await prisma.invitation.create({
      data: {
        workspaceId: workspace.id,
        email: `platform-admin-${label}-${runId}@test.local`,
        role: "AGENT",
        token: `probe-invite-${label}-${runId}`,
        status: "PENDING",
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });
  }

  // ── Setup: three accounts via the real sign-up API ──────────────────
  const admin = await signUp("admin");
  const user = await signUp("user");
  const evil = await signUp("evil", { isPlatformAdmin: true });
  check(
    "setup: sign-ups accepted",
    [admin.status, user.status, evil.status].every((s) => s === 200),
    `statuses ${admin.status}/${user.status}/${evil.status}`,
  );

  // The self-grant attempt must not have landed.
  const evilRow = await prisma.user.findUnique({
    where: { email: evil.email },
    select: { isPlatformAdmin: true },
  });
  check(
    "sign-up payload isPlatformAdmin:true does NOT grant admin",
    evilRow?.isPlatformAdmin === false,
    `db value: ${String(evilRow?.isPlatformAdmin)}`,
  );

  // Verify emails directly (no local mail delivery), promote the admin.
  await prisma.user.updateMany({
    where: { email: { in: [admin.email, user.email] } },
    data: { emailVerified: true },
  });
  await prisma.user.update({
    where: { email: admin.email },
    data: { isPlatformAdmin: true },
  });

  // ── Signed out: console invisible ───────────────────────────────────
  const anonAdmin = await get("/admin");
  check("signed-out GET /admin → 404", anonAdmin.status === 404, `got ${anonAdmin.status}`);
  check(
    "signed-out /admin body has no console markers",
    !anonAdmin.text.includes("Platform-wide totals") && !anonAdmin.text.includes("Admin console"),
  );
  const anonMe = await get("/api/admin/me");
  check("signed-out GET /api/admin/me → 404", anonMe.status === 404, `got ${anonMe.status}`);

  // ── Normal user: console invisible, dashboard fine ──────────────────
  const userSignIn = await signIn(user.email);
  check("normal user sign-in → 200", userSignIn.status === 200, `got ${userSignIn.status}`);
  check(
    "normal user sign-in response isPlatformAdmin=false",
    userSignIn.isPlatformAdmin === false,
    `got ${String(userSignIn.isPlatformAdmin)}`,
  );
  const userAdmin = await get("/admin", userSignIn.cookie);
  check("non-admin GET /admin → 404", userAdmin.status === 404, `got ${userAdmin.status}`);
  check(
    "non-admin /admin body has no console markers",
    !userAdmin.text.includes("Platform-wide totals") && !userAdmin.text.includes("Admin console"),
  );
  const userMe = await get("/api/admin/me", userSignIn.cookie);
  check("non-admin GET /api/admin/me → 404", userMe.status === 404, `got ${userMe.status}`);
  const userDashboard = await get("/dashboard", userSignIn.cookie);
  check(
    "normal user GET /dashboard still works (200 or onboarding redirect)",
    userDashboard.status === 200 || (userDashboard.status >= 300 && userDashboard.status < 400),
    `got ${userDashboard.status}`,
  );

  // ── Platform admin: console opens ───────────────────────────────────
  const adminSignIn = await signIn(admin.email);
  check("admin sign-in → 200", adminSignIn.status === 200, `got ${adminSignIn.status}`);
  check(
    "admin sign-in response isPlatformAdmin=true (login routes to /admin)",
    adminSignIn.isPlatformAdmin === true,
    `got ${String(adminSignIn.isPlatformAdmin)}`,
  );
  const adminPage = await get("/admin", adminSignIn.cookie);
  check("admin GET /admin → 200", adminPage.status === 200, `got ${adminPage.status}`);
  check(
    "admin /admin renders Overview with real totals",
    adminPage.text.includes("Overview") && adminPage.text.includes("Platform-wide totals"),
  );
  const adminMe = await get("/api/admin/me", adminSignIn.cookie);
  check("admin GET /api/admin/me → 200", adminMe.status === 200, `got ${adminMe.status}`);
  let meBody: { email?: string; isPlatformAdmin?: unknown } = {};
  try {
    meBody = JSON.parse(adminMe.text) as typeof meBody;
  } catch {
    // handled by the check below
  }
  check(
    "/api/admin/me returns the admin identity",
    meBody.email === admin.email && meBody.isPlatformAdmin === true,
    adminMe.text.slice(0, 200),
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    // Clean up probe accounts (sessions/accounts cascade), then the
    // probe workspace (invitations cascade) and organization.
    await prisma.user
      .deleteMany({ where: { email: { in: createdEmails } } })
      .catch(() => undefined);
    if (probeWorkspaceId) {
      await prisma.workspace.delete({ where: { id: probeWorkspaceId } }).catch(() => undefined);
    }
    if (probeOrganizationId) {
      await prisma.organization
        .delete({ where: { id: probeOrganizationId } })
        .catch(() => undefined);
    }
    await prisma.$disconnect();
  });
