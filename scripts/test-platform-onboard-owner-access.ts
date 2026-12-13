/**
 * Onboarded-owner access probe — the owner who sets their password
 * from the email link must land in their workspace, never on the
 * zero-workspace "being set up" screen.
 *
 * Runs against a RUNNING local server plus the local database
 * (seeded: superadmin@gmail.com exists).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-onboard-owner-access.ts
 *
 * Base URL override: PLATFORM_ONBOARD_TEST_BASE_URL
 *
 * Proves:
 *  - onboard → set-password token → reset → sign in → /api/workspaces
 *    lists the workspace and /dashboard renders it (no setup screen);
 *  - /login?reset=1 is NOT bounced to /dashboard by an existing
 *    session cookie (proxy auth-intent guard), plain /login still is;
 *  - reusing an account that never set a password sends a
 *    set-password link, and that owner reaches their workspace;
 *  - a mixed-case stored email is reused case-insensitively instead
 *    of twinning a second account that owns the workspace.
 *
 * Probe rows use unique names/emails per run and are cleaned up.
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_ONBOARD_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

let passed = 0;
let failed = 0;
const cleanupOrganizationIds: string[] = [];
const cleanupUserEmails: string[] = [];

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
): Promise<{ status: number; json: Record<string, unknown> | null; text: string; location: string | null }> {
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
  return { status: res.status, json, text, location: res.headers.get("location") };
}

async function signIn(email: string, password: string): Promise<{ status: number; cookie: string }> {
  await sleep(3000); // stay under Better Auth's sign-in rate limiter
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  await res.text();
  return { status: res.status, cookie };
}

/** Latest set-password token issued for a user (SMTP is not required). */
async function setPasswordToken(userId: string): Promise<string | null> {
  const row = await prisma.verification.findFirst({
    where: { value: userId, identifier: { startsWith: "reset-password:" } },
    orderBy: { createdAt: "desc" },
    select: { identifier: true },
  });
  return row ? row.identifier.replace("reset-password:", "") : null;
}

/** Owner sets password from the link, signs in, must reach workspace. */
async function ownerReachesWorkspace(
  label: string,
  email: string,
  userId: string,
  workspaceName: string,
): Promise<string> {
  const token = await setPasswordToken(userId);
  check(`${label}: set-password token issued`, token !== null);
  const reset = await request("POST", "/api/auth/reset-password", undefined, {
    token,
    newPassword: "OwnerPass@123",
  });
  check(`${label}: password set via token`, reset.status === 200, `status ${reset.status}`);
  const { status, cookie } = await signIn(email, "OwnerPass@123");
  check(`${label}: owner signs in`, status === 200, `status ${status}`);
  const list = await request("GET", "/api/workspaces", cookie);
  const workspaces = (list.json?.workspaces ?? []) as { name: string }[];
  check(
    `${label}: workspace list contains the workspace`,
    workspaces.some((workspace) => workspace.name === workspaceName),
    `got ${JSON.stringify(workspaces.map((w) => w.name))}`,
  );
  const dashboard = await request("GET", "/dashboard", cookie);
  check(
    `${label}: /dashboard renders workspace, not setup screen`,
    dashboard.status === 200 &&
      dashboard.text.includes(workspaceName) &&
      !dashboard.text.includes("being set up"),
    `status ${dashboard.status}`,
  );
  return cookie;
}

async function main(): Promise<void> {
  console.log(`Onboarded-owner access probe (run ${runId}) against ${BASE}\n`);

  const admin = await signIn(
    process.env.SUPERADMIN_EMAIL ?? "superadmin@gmail.com",
    process.env.SUPERADMIN_PASSWORD ?? "Superadmin@123",
  );
  check("seeded superadmin signs in", admin.status === 200, `status ${admin.status}`);

  // ── Fresh onboard → owner access ──────────────────────────────────
  const ownerEmail = `access-owner-${runId}@probe.local`;
  cleanupUserEmails.push(ownerEmail);
  const happy = await request("POST", "/api/admin/organizations/onboard", admin.cookie, {
    organizationName: `Access Co ${runId}`,
    ownerName: "Access Owner",
    ownerEmail,
    workspaceName: `Access Co ${runId}`,
  });
  check("onboard returns 201", happy.status === 201, `status ${happy.status}`);
  const orgId = (happy.json?.organization as { id?: string } | undefined)?.id;
  const ownerId = (happy.json?.owner as { id?: string } | undefined)?.id;
  if (orgId) cleanupOrganizationIds.push(orgId);
  const ownerCookie = await ownerReachesWorkspace(
    "fresh onboard",
    ownerEmail,
    ownerId ?? "",
    `Access Co ${runId}`,
  );

  // ── Proxy auth-intent guard ───────────────────────────────────────
  const loginReset = await request("GET", "/login?reset=1", ownerCookie);
  check(
    "/login?reset=1 with session cookie is not bounced",
    loginReset.status === 200,
    `status ${loginReset.status} location ${loginReset.location}`,
  );
  const loginPlain = await request("GET", "/login", ownerCookie);
  check(
    "plain /login with session cookie still redirects to /dashboard",
    loginPlain.status >= 300 &&
      loginPlain.status < 400 &&
      (loginPlain.location ?? "").includes("/dashboard"),
    `status ${loginPlain.status} location ${loginPlain.location}`,
  );

  // ── Reuse of a password-less account sends a link ─────────────────
  const reuseEmail = `access-reuse-${runId}@probe.local`;
  cleanupUserEmails.push(reuseEmail);
  const created = await request("POST", "/api/admin/users", admin.cookie, {
    name: "Reuse Owner",
    email: reuseEmail,
  });
  check("admin creates password-less user", created.status === 201, `status ${created.status}`);
  const reuseUserId = (created.json?.user as { id?: string } | undefined)?.id ?? "";
  // Consume the first link's token row so only the onboard-issued
  // token can satisfy the owner flow below.
  await prisma.verification.deleteMany({ where: { value: reuseUserId } });
  const reuse = await request("POST", "/api/admin/organizations/onboard", admin.cookie, {
    organizationName: `Access Reuse Co ${runId}`,
    ownerName: "Reuse Owner",
    ownerEmail: reuseEmail,
    workspaceName: `Access Reuse Co ${runId}`,
  });
  const reuseOrgId = (reuse.json?.organization as { id?: string } | undefined)?.id;
  const reuseOwner = reuse.json?.owner as
    | { created?: boolean; emailSent?: boolean | null }
    | undefined;
  if (reuseOrgId) cleanupOrganizationIds.push(reuseOrgId);
  check(
    "password-less reuse reports set-password email outcome",
    reuseOwner?.created === false &&
      (reuseOwner?.emailSent === true || reuseOwner?.emailSent === false),
    `emailSent=${String(reuseOwner?.emailSent)}`,
  );
  await ownerReachesWorkspace(
    "password-less reuse",
    reuseEmail,
    reuseUserId,
    `Access Reuse Co ${runId}`,
  );

  // ── Mixed-case stored email is reused, not twinned ────────────────
  const caseEmailLower = `access-case-${runId}@probe.local`;
  cleanupUserEmails.push(caseEmailLower);
  const caseCreated = await request("POST", "/api/admin/users", admin.cookie, {
    name: "Case Owner",
    email: caseEmailLower,
  });
  const caseUserId = (caseCreated.json?.user as { id?: string } | undefined)?.id ?? "";
  // Simulate an older account stored with mixed-case email.
  await prisma.user.update({
    where: { id: caseUserId },
    data: { email: `Access-Case-${runId}@Probe.Local` },
  });
  const caseOnboard = await request("POST", "/api/admin/organizations/onboard", admin.cookie, {
    organizationName: `Access Case Co ${runId}`,
    ownerName: "Case Owner",
    ownerEmail: caseEmailLower,
    workspaceName: `Access Case Co ${runId}`,
  });
  const caseOrgId = (caseOnboard.json?.organization as { id?: string } | undefined)?.id;
  const caseOwner = caseOnboard.json?.owner as { id?: string; created?: boolean } | undefined;
  if (caseOrgId) cleanupOrganizationIds.push(caseOrgId);
  check(
    "mixed-case account reused case-insensitively",
    caseOwner?.created === false && caseOwner?.id === caseUserId,
    `created=${String(caseOwner?.created)} id=${caseOwner?.id}`,
  );
  const caseCount = await prisma.user.count({
    where: { email: { equals: caseEmailLower, mode: "insensitive" } },
  });
  check("no twin account created", caseCount === 1, `count ${caseCount}`);
}

main()
  .catch((error) => {
    failed += 1;
    console.error(error);
  })
  .finally(async () => {
    for (const id of cleanupOrganizationIds) {
      await prisma.workspace.deleteMany({ where: { organizationId: id } }).catch(() => null);
      await prisma.organization.delete({ where: { id } }).catch(() => null);
    }
    for (const email of cleanupUserEmails) {
      await prisma.user
        .deleteMany({ where: { email: { equals: email, mode: "insensitive" } } })
        .catch(() => null);
    }
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
  });
