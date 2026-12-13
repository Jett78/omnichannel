/**
 * Platform users probe — runs against a RUNNING local server plus
 * the local database (seeded: superadmin + launch plans).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-users.ts      (terminal 2)
 *
 * Base URL override: PLATFORM_USERS_TEST_BASE_URL
 *
 * Proves the /admin/users redesign's server contract:
 *  - granting platform admin requires the acting admin's password
 *    (missing → 400, wrong → 403 and nothing granted, correct → 200);
 *  - revoking is password-gated the same way;
 *  - the last platform admin can never be revoked;
 *  - signed-out and non-admin callers get 404;
 *  - GET /api/admin/users returns distinct workspace roles per user
 *    (drives the Owner/Admin/Agent/Viewer filter + badges).
 *
 * Probe rows use unique emails per run and are cleaned up.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_USERS_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);
const SUPERADMIN_EMAIL = process.env.SUPERADMIN_EMAIL ?? "superadmin@gmail.com";
const SUPERADMIN_PASSWORD = process.env.SUPERADMIN_PASSWORD ?? "Superadmin@123";
const TARGET_PASSWORD = "target-password-123";

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

let passed = 0;
let failed = 0;
const cleanupUserIds: string[] = [];
let demotedAdminIds: string[] = [];

function check(name: string, condition: boolean, detail?: string) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(
  method: string,
  path: string,
  cookie?: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      origin: BASE,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // HTML page — json stays null
  }
  return { status: res.status, json };
}

async function signIn(
  email: string,
  password: string,
): Promise<{ status: number; cookie: string }> {
  await sleep(1200); // stay under Better Auth's sign-in rate limiter
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  return { status: res.status, cookie };
}

async function createUserWithPassword(name: string, email: string, password: string) {
  const user = await prisma.user.create({
    data: { name, email, emailVerified: true },
  });
  cleanupUserIds.push(user.id);
  await prisma.account.create({
    data: {
      userId: user.id,
      accountId: user.id,
      providerId: "credential",
      password: await hashPassword(password),
    },
  });
  return user;
}

async function main(): Promise<void> {
  console.log(`Platform users probe (run ${runId}) against ${BASE}\n`);

  const admin = await signIn(SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD);
  check("seeded superadmin signs in", admin.status === 200, `status ${admin.status}`);
  const adminCookie = admin.cookie;

  // Target user with OWNER + AGENT memberships in two workspaces,
  // so the roles payload must dedupe to [OWNER, AGENT] owner-first.
  const target = await createUserWithPassword(
    "Users Probe Target",
    `users-target-${runId}@probe.local`,
    TARGET_PASSWORD,
  );
  const org = await prisma.organization.create({
    data: { name: `Users Probe Co ${runId}`, slug: `users-probe-${runId}` },
  });
  const wsA = await prisma.workspace.create({
    data: { name: "Users Probe A", slug: `users-probe-a-${runId}`, organizationId: org.id },
  });
  const wsB = await prisma.workspace.create({
    data: { name: "Users Probe B", slug: `users-probe-b-${runId}`, organizationId: org.id },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: wsA.id, userId: target.id, role: "OWNER" },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: wsB.id, userId: target.id, role: "AGENT" },
  });

  const member = await createUserWithPassword(
    "Users Probe Member",
    `users-member-${runId}@probe.local`,
    "member-password-123",
  );
  const memberSignIn = await signIn(member.email, "member-password-123");
  check("non-admin member signs in", memberSignIn.status === 200, `status ${memberSignIn.status}`);

  // ── Roles payload ─────────────────────────────────────────────────
  const list = await request(
    "GET",
    `/api/admin/users?search=${encodeURIComponent(target.email)}`,
    adminCookie,
  );
  check("GET /api/admin/users → 200", list.status === 200, `status ${list.status}`);
  const rows = (list.json?.items as { id: string; roles?: string[] }[] | undefined) ?? [];
  const targetRow = rows.find((row) => row.id === target.id);
  check(
    "target roles deduped owner-first [OWNER, AGENT]",
    JSON.stringify(targetRow?.roles) === JSON.stringify(["OWNER", "AGENT"]),
    `got ${JSON.stringify(targetRow?.roles)}`,
  );

  // ── Guards ────────────────────────────────────────────────────────
  const anon = await request("PATCH", `/api/admin/users/${target.id}/platform-admin`, undefined, {
    isPlatformAdmin: true,
    password: SUPERADMIN_PASSWORD,
  });
  check("signed-out grant is 404", anon.status === 404, `status ${anon.status}`);
  const nonAdmin = await request(
    "PATCH",
    `/api/admin/users/${target.id}/platform-admin`,
    memberSignIn.cookie,
    { isPlatformAdmin: true, password: "member-password-123" },
  );
  check("non-admin grant is 404", nonAdmin.status === 404, `status ${nonAdmin.status}`);

  // ── Grant requires the acting admin's password ────────────────────
  const missing = await request(
    "PATCH",
    `/api/admin/users/${target.id}/platform-admin`,
    adminCookie,
    { isPlatformAdmin: true },
  );
  check("grant without password is 400", missing.status === 400, `status ${missing.status}`);

  const wrongGrant = await request(
    "PATCH",
    `/api/admin/users/${target.id}/platform-admin`,
    adminCookie,
    { isPlatformAdmin: true, password: "definitely-wrong-password" },
  );
  check("grant with wrong password is 403", wrongGrant.status === 403, `status ${wrongGrant.status}`);
  const afterWrong = await prisma.user.findUnique({
    where: { id: target.id },
    select: { isPlatformAdmin: true },
  });
  check("wrong password granted nothing", afterWrong?.isPlatformAdmin === false);

  const grant = await request("PATCH", `/api/admin/users/${target.id}/platform-admin`, adminCookie, {
    isPlatformAdmin: true,
    password: SUPERADMIN_PASSWORD,
  });
  check("grant with correct password → 200", grant.status === 200, `status ${grant.status}`);
  check(
    "grant response reports emailSent (mail attempted, never blocks)",
    typeof (grant.json?.user as { emailSent?: unknown } | undefined)?.emailSent ===
      "boolean",
    `got ${JSON.stringify(grant.json)}`,
  );
  const afterGrant = await prisma.user.findUnique({
    where: { id: target.id },
    select: { isPlatformAdmin: true },
  });
  check("target is platform admin after grant", afterGrant?.isPlatformAdmin === true);

  // ── Revoke is password-gated too ──────────────────────────────────
  const wrongRevoke = await request(
    "PATCH",
    `/api/admin/users/${target.id}/platform-admin`,
    adminCookie,
    { isPlatformAdmin: false, password: "definitely-wrong-password" },
  );
  check("revoke with wrong password is 403", wrongRevoke.status === 403, `status ${wrongRevoke.status}`);
  const afterWrongRevoke = await prisma.user.findUnique({
    where: { id: target.id },
    select: { isPlatformAdmin: true },
  });
  check("wrong password revoked nothing", afterWrongRevoke?.isPlatformAdmin === true);

  // ── Last-admin guard (target as the only admin, self-revoke) ──────
  const targetSignIn = await signIn(target.email, TARGET_PASSWORD);
  check("granted target signs in", targetSignIn.status === 200, `status ${targetSignIn.status}`);
  const otherAdmins = await prisma.user.findMany({
    where: { isPlatformAdmin: true, id: { not: target.id } },
    select: { id: true },
  });
  demotedAdminIds = otherAdmins.map((entry) => entry.id);
  await prisma.user.updateMany({
    where: { id: { in: demotedAdminIds } },
    data: { isPlatformAdmin: false },
  });
  const lastRevoke = await request(
    "PATCH",
    `/api/admin/users/${target.id}/platform-admin`,
    targetSignIn.cookie,
    { isPlatformAdmin: false, password: TARGET_PASSWORD },
  );
  check(
    "revoking the last platform admin refused → 400",
    lastRevoke.status === 400,
    `status ${lastRevoke.status}`,
  );
  await prisma.user.updateMany({
    where: { id: { in: demotedAdminIds } },
    data: { isPlatformAdmin: true },
  });
  demotedAdminIds = [];

  const revoke = await request(
    "PATCH",
    `/api/admin/users/${target.id}/platform-admin`,
    adminCookie,
    { isPlatformAdmin: false, password: SUPERADMIN_PASSWORD },
  );
  check("revoke with correct password → 200", revoke.status === 200, `status ${revoke.status}`);
  const afterRevoke = await prisma.user.findUnique({
    where: { id: target.id },
    select: { isPlatformAdmin: true },
  });
  check("target no longer platform admin", afterRevoke?.isPlatformAdmin === false);

  // ── Audit trail ───────────────────────────────────────────────────
  const audit = await prisma.platformAuditLog.findMany({
    where: { targetId: target.id },
    select: { action: true },
  });
  const actions = new Set(audit.map((entry) => entry.action));
  check("audit log has platform_admin.granted", actions.has("platform_admin.granted"));
  check("audit log has platform_admin.revoked", actions.has("platform_admin.revoked"));

  // Cleanup fixtures (memberships/workspaces/org cascade order).
  await prisma.workspace.deleteMany({ where: { organizationId: org.id } });
  await prisma.organization.delete({ where: { id: org.id } });
}

main()
  .catch((error) => {
    console.error(error);
    failed += 1;
  })
  .finally(async () => {
    if (demotedAdminIds.length > 0) {
      await prisma.user
        .updateMany({ where: { id: { in: demotedAdminIds } }, data: { isPlatformAdmin: true } })
        .catch(() => undefined);
    }
    if (cleanupUserIds.length > 0) {
      await prisma.platformAuditLog
        .deleteMany({ where: { targetId: { in: cleanupUserIds } } })
        .catch(() => undefined);
      await prisma.user
        .deleteMany({ where: { id: { in: cleanupUserIds } } })
        .catch(() => undefined);
    }
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
  });
