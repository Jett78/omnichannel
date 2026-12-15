/**
 * Admin workspace edit + suspend/resume probe — runs against a
 * RUNNING local server plus the local database (seeded: superadmin).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-workspace-admin.ts (terminal 2)
 *
 * Base URL override: PLATFORM_WORKSPACE_ADMIN_TEST_BASE_URL
 *
 * Proves over HTTP:
 *  - rename auto-derives slug (client-sent slug ignored), duplicate
 *    derived slug dedupes with -2, unchanged name keeps slug;
 *  - owner transfer: new owner OWNER, previous owner demoted to ADMIN,
 *    existing member upgraded;
 *  - suspend one of two workspaces: member API 404 there, other
 *    workspace unaffected, admin lists still show it as suspended;
 *  - double-suspend 409, resume restores access, resume-again 409;
 *  - signed-out and non-admin callers get 404 on every endpoint;
 *  - audit rows for workspace.updated / .suspended / .resumed.
 *
 * Probe rows use unique names/emails per run and are cleaned up.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_WORKSPACE_ADMIN_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);
const SUPERADMIN_EMAIL = process.env.SUPERADMIN_EMAIL ?? "superadmin@gmail.com";
const SUPERADMIN_PASSWORD = process.env.SUPERADMIN_PASSWORD ?? "Superadmin@123";

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ?? "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

let passed = 0;
let failed = 0;
let organizationId: string | null = null;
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
): Promise<{ status: number; json: Record<string, unknown> | null; text: string }> {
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
  return { status: res.status, json, text };
}

async function signIn(email: string, password: string): Promise<{ status: number; cookie: string }> {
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

async function makeUser(name: string, email: string) {
  cleanupUserEmails.push(email);
  const user = await prisma.user.create({
    data: { name, email, emailVerified: true },
  });
  await prisma.account.create({
    data: {
      userId: user.id,
      accountId: user.id,
      providerId: "credential",
      password: await hashPassword("member-password-123"),
    },
  });
  return user;
}

async function main(): Promise<void> {
  console.log(`Platform workspace admin probe (run ${runId}) against ${BASE}\n`);

  const admin = await signIn(SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD);
  check("seeded superadmin signs in", admin.status === 200, `status ${admin.status}`);
  const adminCookie = admin.cookie;

  // ── Onboard org + first workspace, add a second workspace ─────────
  const ownerEmail = `wsadmin-owner-${runId}@probe.local`;
  cleanupUserEmails.push(ownerEmail);
  const onboard = await request("POST", "/api/admin/organizations/onboard", adminCookie, {
    organizationName: `WsAdmin Co ${runId}`,
    ownerName: "WsAdmin Owner",
    ownerEmail,
    workspaceName: `WsAdmin Main ${runId}`,
  });
  check("onboard returns 201", onboard.status === 201, `status ${onboard.status}`);
  const organization = onboard.json?.organization as { id?: string } | undefined;
  const workspaceA = onboard.json?.workspace as { id?: string; slug?: string } | undefined;
  const owner = onboard.json?.owner as { id?: string } | undefined;
  organizationId = organization?.id ?? null;
  if (!organizationId || !workspaceA?.id || !owner?.id) throw new Error("onboard ids missing");
  const workspaceAId = workspaceA.id;
  const ownerId = owner.id;

  const second = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/workspaces`,
    adminCookie,
    { name: `WsAdmin Second ${runId}`, ownerUserId: ownerId },
  );
  check("second workspace created", second.status === 201, `status ${second.status}`);
  const workspaceB = second.json?.workspace as { id?: string; slug?: string } | undefined;
  if (!workspaceB?.id) throw new Error("second workspace id missing");
  const workspaceBId = workspaceB.id;

  // Member of both workspaces, with a real password.
  const member = await makeUser("WsAdmin Member", `wsadmin-member-${runId}@probe.local`);
  await prisma.workspaceMember.createMany({
    data: [
      { workspaceId: workspaceAId, userId: member.id, role: "AGENT" },
      { workspaceId: workspaceBId, userId: member.id, role: "AGENT" },
    ],
  });
  const memberSignIn = await signIn(member.email, "member-password-123");
  check("member signs in", memberSignIn.status === 200, `status ${memberSignIn.status}`);
  const memberCookie = memberSignIn.cookie;

  // ── Guards: signed-out + non-admin 404 everywhere ─────────────────
  for (const [label, cookie] of [
    ["signed-out", undefined],
    ["non-admin", memberCookie],
  ] as const) {
    const edit = await request("PATCH", `/api/admin/workspaces/${workspaceAId}`, cookie, {
      name: "Nope",
    });
    check(`${label} edit is 404`, edit.status === 404, `status ${edit.status}`);
    const suspend = await request(
      "POST",
      `/api/admin/workspaces/${workspaceAId}/suspend`,
      cookie,
      {},
    );
    check(`${label} suspend is 404`, suspend.status === 404, `status ${suspend.status}`);
    const resume = await request(
      "POST",
      `/api/admin/workspaces/${workspaceAId}/resume`,
      cookie,
      {},
    );
    check(`${label} resume is 404`, resume.status === 404, `status ${resume.status}`);
  }

  // ── Edit: rename auto-derives slug, client slug ignored ──────────
  const derivedSlug = `wsadmin-renamed-${runId}`;
  const renamed = await request("PATCH", `/api/admin/workspaces/${workspaceAId}`, adminCookie, {
    name: `WsAdmin Renamed ${runId}`,
    slug: "client-sent-slug-must-be-ignored",
  });
  check("rename 200", renamed.status === 200, `status ${renamed.status}`);
  const rowA = await prisma.workspace.findUnique({
    where: { id: workspaceAId },
    select: { name: true, slug: true },
  });
  check(
    "slug derived from name, client slug ignored",
    rowA?.name === `WsAdmin Renamed ${runId}` && rowA?.slug === derivedSlug,
    `slug ${rowA?.slug}`,
  );

  // Renaming B to the same name dedupes the derived slug with -2.
  const dupe = await request("PATCH", `/api/admin/workspaces/${workspaceBId}`, adminCookie, {
    name: `WsAdmin Renamed ${runId}`,
  });
  check("rename to duplicate name 200", dupe.status === 200, `status ${dupe.status}`);
  const rowB = await prisma.workspace.findUnique({
    where: { id: workspaceBId },
    select: { slug: true },
  });
  check("duplicate derived slug deduped -2", rowB?.slug === `${derivedSlug}-2`, `slug ${rowB?.slug}`);

  // Name unchanged → slug unchanged (no re-derivation churn).
  const noop = await request("PATCH", `/api/admin/workspaces/${workspaceBId}`, adminCookie, {
    name: `WsAdmin Renamed ${runId}`,
  });
  check("unchanged-name edit 200", noop.status === 200, `status ${noop.status}`);
  const rowB2 = await prisma.workspace.findUnique({
    where: { id: workspaceBId },
    select: { slug: true },
  });
  check("unchanged name keeps slug", rowB2?.slug === `${derivedSlug}-2`, `slug ${rowB2?.slug}`);

  // ── Owner transfer: member (AGENT) becomes OWNER, owner → ADMIN ───
  const transfer = await request("PATCH", `/api/admin/workspaces/${workspaceAId}`, adminCookie, {
    ownerUserId: member.id,
  });
  check("owner transfer 200", transfer.status === 200, `status ${transfer.status}`);
  const roles = await prisma.workspaceMember.findMany({
    where: { workspaceId: workspaceAId },
    select: { userId: true, role: true },
  });
  check(
    "new owner is OWNER",
    roles.find((r) => r.userId === member.id)?.role === "OWNER",
  );
  check(
    "previous owner demoted to ADMIN",
    roles.find((r) => r.userId === ownerId)?.role === "ADMIN",
  );
  check("exactly one OWNER", roles.filter((r) => r.role === "OWNER").length === 1);

  // Transfer back so the member is a plain member for suspend checks.
  const transferBack = await request(
    "PATCH",
    `/api/admin/workspaces/${workspaceAId}`,
    adminCookie,
    { ownerUserId: ownerId },
  );
  check("owner transfer back 200", transferBack.status === 200, `status ${transferBack.status}`);

  const auditEdit = await prisma.platformAuditLog.findFirst({
    where: { action: "workspace.updated", targetId: workspaceAId },
    orderBy: { createdAt: "asc" },
  });
  check("workspace.updated audit row written", auditEdit !== null);
  const auditMeta = auditEdit?.metadata as
    | { changedFields?: string[]; slugFrom?: string; slugTo?: string }
    | null
    | undefined;
  check(
    "audit records slug from/to",
    auditMeta?.changedFields?.includes("slug") === true &&
      auditMeta?.slugFrom === workspaceA.slug &&
      auditMeta?.slugTo === derivedSlug,
    JSON.stringify(auditMeta),
  );

  // ── Suspend workspace A only ──────────────────────────────────────
  const beforeA = await request("GET", `/api/workspaces/${workspaceAId}/conversations`, memberCookie);
  check("member reads workspace A before suspend", beforeA.status === 200, `status ${beforeA.status}`);

  const suspended = await request(
    "POST",
    `/api/admin/workspaces/${workspaceAId}/suspend`,
    adminCookie,
    { reason: "probe suspension" },
  );
  check("suspend returns 200", suspended.status === 200, `status ${suspended.status}`);
  const suspendedRow = await prisma.workspace.findUnique({
    where: { id: workspaceAId },
    select: { suspendedAt: true, suspendedByEmail: true, suspensionReason: true },
  });
  check("suspendedAt stamped", suspendedRow?.suspendedAt !== null);
  check("suspendedByEmail is the acting admin", suspendedRow?.suspendedByEmail === SUPERADMIN_EMAIL);
  check("suspension reason stored", suspendedRow?.suspensionReason === "probe suspension");

  const afterA = await request("GET", `/api/workspaces/${workspaceAId}/conversations`, memberCookie);
  check("member access to suspended workspace is 404", afterA.status === 404, `status ${afterA.status}`);
  const afterB = await request("GET", `/api/workspaces/${workspaceBId}/conversations`, memberCookie);
  check("other workspace in org unaffected", afterB.status === 200, `status ${afterB.status}`);

  const adminList = await request("GET", "/api/admin/workspaces?pageSize=100", adminCookie);
  const listed = (adminList.json?.items ?? []) as {
    id: string;
    suspendedAt: string | null;
  }[];
  check(
    "admin list still shows suspended workspace, marked suspended",
    listed.some((w) => w.id === workspaceAId && w.suspendedAt !== null),
  );
  check(
    "admin list shows sibling workspace active",
    listed.some((w) => w.id === workspaceBId && w.suspendedAt === null),
  );

  const orgsPage = await request("GET", "/admin/organizations", adminCookie);
  check(
    "organizations page shows Suspended badge + Resume",
    orgsPage.status === 200 &&
      orgsPage.text.includes("Suspended") &&
      orgsPage.text.includes("Resume"),
    `status ${orgsPage.status}`,
  );

  const auditSuspend = await prisma.platformAuditLog.findFirst({
    where: { action: "workspace.suspended", targetId: workspaceAId },
  });
  check("workspace.suspended audit row written", auditSuspend !== null);

  const suspendAgain = await request(
    "POST",
    `/api/admin/workspaces/${workspaceAId}/suspend`,
    adminCookie,
    {},
  );
  check("double-suspend is 409", suspendAgain.status === 409, `status ${suspendAgain.status}`);

  // Editing a suspended workspace still works.
  const editSuspended = await request(
    "PATCH",
    `/api/admin/workspaces/${workspaceAId}`,
    adminCookie,
    { name: `WsAdmin Renamed ${runId} (edited while suspended)` },
  );
  check("edit while suspended 200", editSuspended.status === 200, `status ${editSuspended.status}`);

  // ── Resume ────────────────────────────────────────────────────────
  const resumed = await request(
    "POST",
    `/api/admin/workspaces/${workspaceAId}/resume`,
    adminCookie,
    {},
  );
  check("resume returns 200", resumed.status === 200, `status ${resumed.status}`);
  const resumedRow = await prisma.workspace.findUnique({
    where: { id: workspaceAId },
    select: { suspendedAt: true, suspendedByEmail: true, suspensionReason: true },
  });
  check(
    "suspension fields cleared on resume",
    resumedRow?.suspendedAt === null &&
      resumedRow?.suspendedByEmail === null &&
      resumedRow?.suspensionReason === null,
  );
  const memberBack = await request(
    "GET",
    `/api/workspaces/${workspaceAId}/conversations`,
    memberCookie,
  );
  check("member access back after resume", memberBack.status === 200, `status ${memberBack.status}`);

  const auditResume = await prisma.platformAuditLog.findFirst({
    where: { action: "workspace.resumed", targetId: workspaceAId },
  });
  check("workspace.resumed audit row written", auditResume !== null);

  const resumeAgain = await request(
    "POST",
    `/api/admin/workspaces/${workspaceAId}/resume`,
    adminCookie,
    {},
  );
  check("resume when not suspended is 409", resumeAgain.status === 409, `status ${resumeAgain.status}`);

  const unknown = await request(
    "POST",
    "/api/admin/workspaces/does-not-exist/suspend",
    adminCookie,
    {},
  );
  check("unknown workspace suspend is 404", unknown.status === 404, `status ${unknown.status}`);

  // ── Zero-access screen states ─────────────────────────────────────
  // Suspend BOTH of the member's workspaces: onboarding must say
  // "temporarily suspended", not "being set up", and must not leak
  // the internal suspension reason.
  await request("POST", `/api/admin/workspaces/${workspaceAId}/suspend`, adminCookie, {
    reason: "internal-only-reason",
  });
  await request("POST", `/api/admin/workspaces/${workspaceBId}/suspend`, adminCookie, {});
  const suspendedScreen = await request("GET", "/onboarding", memberCookie);
  check(
    "suspended-only member sees suspended screen",
    suspendedScreen.status === 200 &&
      suspendedScreen.text.includes("Your workspace has been temporarily suspended") &&
      !suspendedScreen.text.includes("being set up") &&
      !suspendedScreen.text.includes("internal-only-reason"),
    `status ${suspendedScreen.status}`,
  );
  await request("POST", `/api/admin/workspaces/${workspaceAId}/resume`, adminCookie, {});
  await request("POST", `/api/admin/workspaces/${workspaceBId}/resume`, adminCookie, {});
  const backToApp = await request("GET", "/onboarding", memberCookie);
  check(
    "resume returns member to the app (redirect)",
    (backToApp.status >= 300 && backToApp.status < 400) ||
      backToApp.text.includes("NEXT_REDIRECT"),
    `status ${backToApp.status}`,
  );

  // Org soft-deleted only → "no longer available", not "being set up".
  const deletedOrg = await prisma.organization.create({
    data: {
      name: `WsAdmin Deleted Co ${runId}`,
      slug: `wsadmin-deleted-${runId}`,
      deletedAt: new Date(),
      deletedByEmail: SUPERADMIN_EMAIL,
    },
  });
  const deletedWs = await prisma.workspace.create({
    data: {
      organizationId: deletedOrg.id,
      name: `WsAdmin Deleted Ws ${runId}`,
      slug: `wsadmin-deleted-ws-${runId}`,
    },
  });
  const deletedMember = await makeUser(
    "WsAdmin Deleted Member",
    `wsadmin-deleted-member-${runId}@probe.local`,
  );
  await prisma.workspaceMember.create({
    data: { workspaceId: deletedWs.id, userId: deletedMember.id, role: "AGENT" },
  });
  const deletedSignIn = await signIn(deletedMember.email, "member-password-123");
  const deletedScreen = await request("GET", "/onboarding", deletedSignIn.cookie);
  check(
    "org-deleted-only member sees unavailable screen",
    deletedScreen.status === 200 &&
      deletedScreen.text.includes("Your workspace is no longer available") &&
      !deletedScreen.text.includes("being set up"),
    `status ${deletedScreen.status}`,
  );
  // Restore → back to the app.
  await prisma.organization.update({
    where: { id: deletedOrg.id },
    data: { deletedAt: null, deletedByEmail: null },
  });
  const restoredScreen = await request("GET", "/onboarding", deletedSignIn.cookie);
  check(
    "org restore returns member to the app (redirect)",
    (restoredScreen.status >= 300 && restoredScreen.status < 400) ||
      restoredScreen.text.includes("NEXT_REDIRECT"),
    `status ${restoredScreen.status}`,
  );
  await prisma.workspace.delete({ where: { id: deletedWs.id } }).catch(() => null);
  await prisma.organization.delete({ where: { id: deletedOrg.id } }).catch(() => null);

  // No memberships at all → keeps the "being set up" message.
  // (deletedMember's only workspace was just deleted above, so the
  // same session now has zero memberships — no extra sign-in, which
  // would trip the auth rate limiter.)
  const loneScreen = await request("GET", "/onboarding", deletedSignIn.cookie);
  check(
    "no-membership user keeps being-set-up screen",
    loneScreen.status === 200 && loneScreen.text.includes("Your workspace is being set up"),
    `status ${loneScreen.status}`,
  );
}

main()
  .catch((error) => {
    failed += 1;
    console.error(error);
  })
  .finally(async () => {
    if (organizationId) {
      await prisma.workspace.deleteMany({ where: { organizationId } }).catch(() => null);
      await prisma.organization.delete({ where: { id: organizationId } }).catch(() => null);
    }
    await prisma.user
      .deleteMany({ where: { email: { in: cleanupUserEmails } } })
      .catch(() => null);
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
