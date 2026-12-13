/**
 * Phase B provisioning probe — runs against a RUNNING local server
 * plus the local database (seeded: superadmin@gmail.com exists).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-provisioning.ts   (terminal 2)
 *
 * Base URL override: PLATFORM_PROVISIONING_TEST_BASE_URL
 *
 * Proves the Phase B boundary end to end over HTTP:
 *  - seeded superadmin signs in and opens /admin;
 *  - stranger sign-up is rejected (self-serve closed), /register has
 *    no form, but a pending invitee can still create an account;
 *  - non-admins cannot create workspaces (403) and get 404 on every
 *    /admin provisioning page and API;
 *  - admin provisions organization → user (set-password token) →
 *    user sets password, email ends verified, signs in → workspace
 *    created under the org with the user as OWNER;
 *  - grant/revoke platform admin works, last-admin revoke refused;
 *  - audit log records every provisioning action;
 *  - re-running the seed never resets a changed superadmin password.
 *
 * Probe rows use unique names/emails per run and are cleaned up.
 * Sign-ins are spaced to stay under Better Auth's rate limiter.
 */
import { execSync } from "node:child_process";

import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_PROVISIONING_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);
const PASSWORD = "probe-password-123";

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ?? "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

let passed = 0;
let failed = 0;
const cleanupUserEmails: string[] = [];
const cleanupOrganizationIds: string[] = [];
const cleanupAuditTargetIds: string[] = [];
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

async function signIn(
  email: string,
  password: string,
): Promise<{ status: number; cookie: string; isPlatformAdmin: unknown }> {
  await sleep(1200); // stay under Better Auth's sign-in rate limiter
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, password }),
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

async function signUp(email: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ name: "Probe User", email, password: PASSWORD }),
  });
  return { status: res.status, text: await res.text() };
}

async function request(
  method: string,
  path: string,
  cookie?: string,
  body?: unknown,
): Promise<{ status: number; text: string; json: Record<string, unknown> | null }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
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
  return { status: res.status, text, json };
}

async function main(): Promise<void> {
  console.log(`Platform provisioning probe (run ${runId}) against ${BASE}\n`);

  // ── Seeded superadmin ───────────────────────────────────────────────
  const superadmin = await signIn("superadmin@gmail.com", "Superadmin@123");
  check("seeded superadmin sign-in → 200", superadmin.status === 200, `got ${superadmin.status}`);
  check(
    "seeded superadmin isPlatformAdmin=true (login routes to /admin)",
    superadmin.isPlatformAdmin === true,
    `got ${String(superadmin.isPlatformAdmin)}`,
  );
  const adminHome = await request("GET", "/admin", superadmin.cookie);
  check("superadmin GET /admin → 200", adminHome.status === 200, `got ${adminHome.status}`);

  // ── Self-serve closed ───────────────────────────────────────────────
  const strangerEmail = `stranger-${runId}@test.local`;
  cleanupUserEmails.push(strangerEmail);
  const stranger = await signUp(strangerEmail);
  check(
    "stranger sign-up rejected (403, clear message)",
    stranger.status === 403 && /created by Nepal Tech/i.test(stranger.text),
    `got ${stranger.status}: ${stranger.text.slice(0, 160)}`,
  );
  const strangerRow = await prisma.user.findUnique({ where: { email: strangerEmail } });
  check("stranger account was NOT created", strangerRow === null);

  const register = await request("GET", "/register");
  check(
    "/register explains provisioning, no sign-up form",
    register.status === 200 &&
      register.text.includes("Accounts are created by Nepal Tech") &&
      !register.text.includes('type="password"'),
    `got ${register.status}`,
  );

  // ── Invitee sign-up still works ─────────────────────────────────────
  const inviteOrg = await prisma.organization.create({
    data: { name: `Invite Org ${runId}`, slug: `invite-org-${runId}` },
  });
  cleanupOrganizationIds.push(inviteOrg.id);
  const inviteWorkspace = await prisma.workspace.create({
    data: {
      organizationId: inviteOrg.id,
      name: `Invite Workspace ${runId}`,
      slug: `invite-workspace-${runId}`,
    },
  });
  const inviteeEmail = `invitee-${runId}@test.local`;
  cleanupUserEmails.push(inviteeEmail);
  await prisma.invitation.create({
    data: {
      workspaceId: inviteWorkspace.id,
      email: inviteeEmail,
      role: "AGENT",
      token: `probe-invite-${runId}`,
      status: "PENDING",
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
  });
  const invitee = await signUp(inviteeEmail);
  check("invitee sign-up with pending invitation → 200", invitee.status === 200, `got ${invitee.status}`);
  await prisma.user.update({
    where: { email: inviteeEmail },
    data: { emailVerified: true },
  });
  const inviteeSignIn = await signIn(inviteeEmail, PASSWORD);
  check("invitee sign-in → 200", inviteeSignIn.status === 200, `got ${inviteeSignIn.status}`);

  // ── Non-admin boundaries ────────────────────────────────────────────
  const createWs = await request("POST", "/api/workspaces", inviteeSignIn.cookie, {
    name: `Sneaky ${runId}`,
  });
  check("non-admin POST /api/workspaces → 403", createWs.status === 403, `got ${createWs.status}`);
  for (const path of ["/admin/organizations", "/admin/users", "/admin/workspaces", "/admin/audit"]) {
    const page = await request("GET", path, inviteeSignIn.cookie);
    check(`non-admin GET ${path} → 404`, page.status === 404, `got ${page.status}`);
  }
  for (const path of ["/api/admin/organizations", "/api/admin/users", "/api/admin/workspaces"]) {
    const api = await request("GET", path, inviteeSignIn.cookie);
    check(`non-admin GET ${path} → 404`, api.status === 404, `got ${api.status}`);
  }
  const sneakyOrg = await request("POST", "/api/admin/organizations", inviteeSignIn.cookie, {
    name: `Sneaky Org ${runId}`,
  });
  check("non-admin POST /api/admin/organizations → 404", sneakyOrg.status === 404, `got ${sneakyOrg.status}`);

  // ── Admin provisions organization → user → workspace ───────────────
  const orgRes = await request("POST", "/api/admin/organizations", superadmin.cookie, {
    name: `Customer ${runId}`,
  });
  const organization = orgRes.json?.organization as { id?: string } | undefined;
  check(
    "admin creates organization → 201",
    orgRes.status === 201 && Boolean(organization?.id),
    `got ${orgRes.status}: ${orgRes.text.slice(0, 160)}`,
  );
  if (!organization?.id) throw new Error("organization creation failed; aborting probe");
  cleanupOrganizationIds.push(organization.id);
  cleanupAuditTargetIds.push(organization.id);

  const customerEmail = `customer-${runId}@test.local`;
  cleanupUserEmails.push(customerEmail);
  const userRes = await request("POST", "/api/admin/users", superadmin.cookie, {
    name: "Probe Customer",
    email: customerEmail,
  });
  const createdUser = userRes.json?.user as { id?: string } | undefined;
  check(
    "admin creates user → 201",
    userRes.status === 201 && Boolean(createdUser?.id),
    `got ${userRes.status}: ${userRes.text.slice(0, 160)}`,
  );
  if (!createdUser?.id) throw new Error("user creation failed; aborting probe");
  cleanupAuditTargetIds.push(createdUser.id);

  const duplicate = await request("POST", "/api/admin/users", superadmin.cookie, {
    name: "Probe Customer Again",
    email: customerEmail,
  });
  check("duplicate email create → 400", duplicate.status === 400, `got ${duplicate.status}`);

  const userRow = await prisma.user.findUnique({
    where: { id: createdUser.id },
    select: {
      emailVerified: true,
      accounts: { where: { providerId: "credential" }, select: { id: true } },
    },
  });
  check(
    "admin-created user: unverified, no credential account yet",
    userRow?.emailVerified === false && userRow.accounts.length === 0,
  );

  const verification = await prisma.verification.findFirst({
    where: { value: createdUser.id, identifier: { startsWith: "reset-password:" } },
    orderBy: { createdAt: "desc" },
  });
  check("set-password token issued", Boolean(verification));
  if (!verification) throw new Error("no set-password token; aborting probe");
  const setToken = verification.identifier.replace("reset-password:", "");

  // Resend before password is set → fresh token.
  const resend = await request(
    "POST",
    `/api/admin/users/${createdUser.id}/resend-set-password`,
    superadmin.cookie,
  );
  check("resend set-password (no password yet) → 200", resend.status === 200, `got ${resend.status}`);

  const reset = await fetch(`${BASE}/api/auth/reset-password`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ token: setToken, newPassword: PASSWORD }),
  });
  check("user sets password via emailed token → 200", reset.status === 200, `got ${reset.status}`);

  const verifiedRow = await prisma.user.findUnique({
    where: { id: createdUser.id },
    select: { emailVerified: true },
  });
  check("email verified after setting password", verifiedRow?.emailVerified === true);

  const resendAfter = await request(
    "POST",
    `/api/admin/users/${createdUser.id}/resend-set-password`,
    superadmin.cookie,
  );
  check(
    "resend set-password after password set → 400",
    resendAfter.status === 400,
    `got ${resendAfter.status}`,
  );

  const customerSignIn = await signIn(customerEmail, PASSWORD);
  check("provisioned user sign-in → 200", customerSignIn.status === 200, `got ${customerSignIn.status}`);

  const wsRes = await request(
    "POST",
    `/api/admin/organizations/${organization.id}/workspaces`,
    superadmin.cookie,
    { name: `Customer Workspace ${runId}`, ownerUserId: createdUser.id },
  );
  const workspace = wsRes.json?.workspace as { id?: string; organizationId?: string } | undefined;
  check(
    "admin creates workspace under organization → 201",
    wsRes.status === 201 && workspace?.organizationId === organization.id,
    `got ${wsRes.status}: ${wsRes.text.slice(0, 160)}`,
  );
  if (!workspace?.id) throw new Error("workspace creation failed; aborting probe");
  cleanupAuditTargetIds.push(workspace.id);

  const membership = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: workspace.id, userId: createdUser.id } },
    select: { role: true },
  });
  check("provisioned user is workspace OWNER", membership?.role === "OWNER", `got ${membership?.role}`);

  const myWorkspaces = await request("GET", "/api/workspaces", customerSignIn.cookie);
  const listed = (myWorkspaces.json?.workspaces as { id: string }[] | undefined) ?? [];
  check(
    "provisioned user sees their workspace",
    listed.some((entry) => entry.id === workspace.id),
  );

  // ── Grant / revoke / last-admin guard ───────────────────────────────
  const grant = await request(
    "PATCH",
    `/api/admin/users/${createdUser.id}/platform-admin`,
    superadmin.cookie,
    { isPlatformAdmin: true, password: "Superadmin@123" },
  );
  check("grant platform admin → 200", grant.status === 200, `got ${grant.status}`);
  const grantedHome = await request("GET", "/admin", customerSignIn.cookie);
  check("granted user GET /admin → 200", grantedHome.status === 200, `got ${grantedHome.status}`);

  // Make the probe user the ONLY admin, then try to revoke them.
  const otherAdmins = await prisma.user.findMany({
    where: { isPlatformAdmin: true, id: { not: createdUser.id } },
    select: { id: true },
  });
  demotedAdminIds = otherAdmins.map((entry) => entry.id);
  await prisma.user.updateMany({
    where: { id: { in: demotedAdminIds } },
    data: { isPlatformAdmin: false },
  });
  const lastRevoke = await request(
    "PATCH",
    `/api/admin/users/${createdUser.id}/platform-admin`,
    customerSignIn.cookie,
    { isPlatformAdmin: false, password: PASSWORD },
  );
  check(
    "revoking the last platform admin refused → 400",
    lastRevoke.status === 400,
    `got ${lastRevoke.status}: ${lastRevoke.text.slice(0, 160)}`,
  );
  await prisma.user.updateMany({
    where: { id: { in: demotedAdminIds } },
    data: { isPlatformAdmin: true },
  });
  demotedAdminIds = [];

  const revoke = await request(
    "PATCH",
    `/api/admin/users/${createdUser.id}/platform-admin`,
    superadmin.cookie,
    { isPlatformAdmin: false, password: "Superadmin@123" },
  );
  check("revoke platform admin → 200", revoke.status === 200, `got ${revoke.status}`);
  const revokedHome = await request("GET", "/admin", customerSignIn.cookie);
  check("revoked user GET /admin → 404 again", revokedHome.status === 404, `got ${revokedHome.status}`);

  // ── Audit trail ─────────────────────────────────────────────────────
  const audit = await prisma.platformAuditLog.findMany({
    where: { targetId: { in: cleanupAuditTargetIds } },
    select: { action: true },
  });
  const actions = new Set(audit.map((entry) => entry.action));
  for (const expected of [
    "organization.created",
    "user.created",
    "user.set_password_resent",
    "workspace.created",
    "platform_admin.granted",
    "platform_admin.revoked",
  ]) {
    check(`audit log has ${expected}`, actions.has(expected));
  }

  // ── Seed never resets a changed superadmin password ─────────────────
  const superadminRow = await prisma.user.findUnique({
    where: { email: "superadmin@gmail.com" },
    select: {
      id: true,
      accounts: {
        where: { providerId: "credential" },
        select: { id: true, password: true },
        take: 1,
      },
    },
  });
  const account = superadminRow?.accounts[0];
  if (!account?.password) throw new Error("seeded superadmin credential missing; aborting probe");
  const originalHash = account.password;
  const changedHash = await hashPassword("Changed@123");
  await prisma.account.update({ where: { id: account.id }, data: { password: changedHash } });
  try {
    execSync("npx tsx prisma/seed.ts", { stdio: "pipe", env: process.env });
    const afterSeed = await prisma.account.findUnique({
      where: { id: account.id },
      select: { password: true },
    });
    check("re-running seed leaves changed superadmin password untouched", afterSeed?.password === changedHash);
    // The probe has made many auth calls by now; wait out Better
    // Auth's rate-limit window before the final sign-ins.
    await sleep(30000);
    const changedSignIn = await signIn("superadmin@gmail.com", "Changed@123");
    check("sign-in with changed password → 200", changedSignIn.status === 200, `got ${changedSignIn.status}`);
    await sleep(10000);
    const defaultSignIn = await signIn("superadmin@gmail.com", "Superadmin@123");
    check(
      "sign-in with old default password rejected",
      defaultSignIn.status === 401,
      `got ${defaultSignIn.status}`,
    );
  } finally {
    await prisma.account.update({ where: { id: account.id }, data: { password: originalHash } });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    // Restore any admins demoted for the last-admin check, whatever happened.
    if (demotedAdminIds.length > 0) {
      await prisma.user
        .updateMany({ where: { id: { in: demotedAdminIds } }, data: { isPlatformAdmin: true } })
        .catch(() => undefined);
    }
    const probeUsers = await prisma.user
      .findMany({ where: { email: { in: cleanupUserEmails } }, select: { id: true } })
      .catch(() => []);
    await prisma.verification
      .deleteMany({ where: { value: { in: probeUsers.map((entry) => entry.id) } } })
      .catch(() => undefined);
    await prisma.user
      .deleteMany({ where: { email: { in: cleanupUserEmails } } })
      .catch(() => undefined);
    // Workspaces first (organization FK is RESTRICT), then organizations.
    await prisma.workspace
      .deleteMany({ where: { organizationId: { in: cleanupOrganizationIds } } })
      .catch(() => undefined);
    await prisma.organization
      .deleteMany({ where: { id: { in: cleanupOrganizationIds } } })
      .catch(() => undefined);
    await prisma.platformAuditLog
      .deleteMany({ where: { targetId: { in: cleanupAuditTargetIds } } })
      .catch(() => undefined);
    await prisma.$disconnect();
  });
