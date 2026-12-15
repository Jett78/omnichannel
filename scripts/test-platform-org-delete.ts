/**
 * Organization soft-delete probe — runs against a RUNNING local
 * server plus the local database (seeded: superadmin + launch plans).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-org-delete.ts (terminal 2)
 *
 * Base URL override: PLATFORM_ORG_DELETE_TEST_BASE_URL
 *
 * Proves soft delete + restore end to end over HTTP:
 *  - signed-out and non-admin callers get 404;
 *  - wrong admin password is rejected (403) and deletes nothing;
 *  - correct password soft-deletes: org leaves the admin list and
 *    subscriptions table, member workspace API access becomes 404,
 *    lifecycle/dunning sweeps skip it, audit row written;
 *  - deleting again is 409;
 *  - restore brings access and listings back; restoring again is 409.
 *
 * Probe rows use unique names/emails per run and are cleaned up.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_ORG_DELETE_TEST_BASE_URL ?? "http://localhost:3100";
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

async function main(): Promise<void> {
  console.log(`Platform organization soft-delete probe (run ${runId}) against ${BASE}\n`);

  const admin = await signIn(SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD);
  check("seeded superadmin signs in", admin.status === 200, `status ${admin.status}`);
  const adminCookie = admin.cookie;

  // ── Onboard a customer to delete ──────────────────────────────────
  const ownerEmail = `orgdel-owner-${runId}@probe.local`;
  cleanupUserEmails.push(ownerEmail);
  const onboard = await request("POST", "/api/admin/organizations/onboard", adminCookie, {
    organizationName: `Delete Co ${runId}`,
    ownerName: "Delete Owner",
    ownerEmail,
    workspaceName: `Delete Co ${runId}`,
  });
  check("onboard returns 201", onboard.status === 201, `status ${onboard.status}`);
  const organization = onboard.json?.organization as { id?: string } | undefined;
  const workspace = onboard.json?.workspace as { id?: string } | undefined;
  organizationId = organization?.id ?? null;
  if (!organizationId || !workspace?.id) throw new Error("onboard did not return ids");
  const workspaceId = workspace.id;

  // A member with a real password, so workspace access can be probed.
  const memberEmail = `orgdel-member-${runId}@probe.local`;
  cleanupUserEmails.push(memberEmail);
  const member = await prisma.user.create({
    data: { name: "Delete Member", email: memberEmail, emailVerified: true },
  });
  await prisma.account.create({
    data: {
      userId: member.id,
      accountId: member.id,
      providerId: "credential",
      password: await hashPassword("member-password-123"),
    },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId, userId: member.id, role: "AGENT" },
  });
  const memberSignIn = await signIn(memberEmail, "member-password-123");
  check("member signs in", memberSignIn.status === 200, `status ${memberSignIn.status}`);
  const memberCookie = memberSignIn.cookie;

  const before = await request(
    "GET",
    `/api/workspaces/${workspaceId}/conversations`,
    memberCookie,
  );
  check("member can read workspace before delete", before.status === 200, `status ${before.status}`);

  // Past-due subscription + overdue invoice: sweeps must skip both
  // once the organization is deleted (no transition, no dunning).
  const plan = await prisma.plan.findFirst({ where: { code: "starter" } });
  if (!plan) throw new Error("starter plan missing — seed first");
  const past = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const subscription = await prisma.subscription.create({
    data: {
      organizationId,
      planId: plan.id,
      status: "PAST_DUE",
      graceEndsAt: past,
      statusChangedAt: past,
    },
  });
  const invoice = await prisma.invoice.create({
    data: {
      number: `INV-PROBE-${runId}`,
      organizationId,
      subscriptionId: subscription.id,
      status: "OPEN",
      subtotal: 24000,
      total: 24000,
      issuedAt: past,
      dueAt: past,
    },
  });

  // ── Guards ────────────────────────────────────────────────────────
  const anonDelete = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/delete`,
    undefined,
    { password: SUPERADMIN_PASSWORD },
  );
  check("signed-out delete is 404", anonDelete.status === 404, `status ${anonDelete.status}`);
  const anonRestore = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/restore`,
    undefined,
    {},
  );
  check("signed-out restore is 404", anonRestore.status === 404, `status ${anonRestore.status}`);
  const memberDelete = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/delete`,
    memberCookie,
    { password: "member-password-123" },
  );
  check("non-admin delete is 404", memberDelete.status === 404, `status ${memberDelete.status}`);

  // ── Wrong password deletes nothing ────────────────────────────────
  const wrong = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/delete`,
    adminCookie,
    { password: "definitely-wrong-password" },
  );
  check("wrong password is 403", wrong.status === 403, `status ${wrong.status}`);
  const afterWrong = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { deletedAt: true },
  });
  check("wrong password deleted nothing", afterWrong?.deletedAt === null);

  // ── Correct password soft-deletes ─────────────────────────────────
  const deleted = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/delete`,
    adminCookie,
    { password: SUPERADMIN_PASSWORD },
  );
  check("correct password deletes (200)", deleted.status === 200, `status ${deleted.status}`);
  const row = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { deletedAt: true, deletedByEmail: true },
  });
  check("deletedAt stamped", row?.deletedAt !== null);
  check("deletedByEmail is the acting admin", row?.deletedByEmail === SUPERADMIN_EMAIL);

  const list = await request("GET", "/api/admin/organizations?search=" + encodeURIComponent(organizationId) + "&pageSize=100", adminCookie);
  const listed = (list.json?.items ?? []) as { id: string }[];
  check("deleted org leaves admin organizations list", !listed.some((o) => o.id === organizationId));

  const subs = await request("GET", "/api/admin/subscriptions?pageSize=100", adminCookie);
  const subRows = (subs.json?.items ?? []) as { organization: { id: string } }[];
  check(
    "deleted org leaves subscriptions table",
    !subRows.some((r) => r.organization.id === organizationId),
  );

  const memberAfter = await request(
    "GET",
    `/api/workspaces/${workspaceId}/conversations`,
    memberCookie,
  );
  check(
    "member workspace access is 404 after delete",
    memberAfter.status === 404,
    `status ${memberAfter.status}`,
  );

  const sweep = await request("POST", "/api/admin/subscriptions/lifecycle/run", adminCookie, {});
  check("lifecycle sweep runs", sweep.status === 200, `status ${sweep.status}`);
  const transitions = (sweep.json?.transitions ?? []) as { organizationId: string }[];
  check(
    "sweep does not transition deleted org",
    !transitions.some((t) => t.organizationId === organizationId),
  );
  const subAfter = await prisma.subscription.findUnique({
    where: { id: subscription.id },
    select: { status: true },
  });
  check("subscription status untouched by sweep", subAfter?.status === "PAST_DUE");
  const invoiceAfter = await prisma.invoice.findUnique({
    where: { id: invoice.id },
    select: { lastReminderAt: true },
  });
  check("no dunning reminder for deleted org", invoiceAfter?.lastReminderAt === null);

  const auditDelete = await prisma.platformAuditLog.findFirst({
    where: { action: "organization.deleted", targetId: organizationId },
  });
  check("organization.deleted audit row written", auditDelete !== null);

  const again = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/delete`,
    adminCookie,
    { password: SUPERADMIN_PASSWORD },
  );
  check("deleting again is 409", again.status === 409, `status ${again.status}`);

  // ── Restore ───────────────────────────────────────────────────────
  const restored = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/restore`,
    adminCookie,
    {},
  );
  check("restore returns 200", restored.status === 200, `status ${restored.status}`);
  const rowAfterRestore = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { deletedAt: true, deletedByEmail: true },
  });
  check(
    "deletedAt cleared on restore",
    rowAfterRestore?.deletedAt === null && rowAfterRestore?.deletedByEmail === null,
  );

  const memberRestored = await request(
    "GET",
    `/api/workspaces/${workspaceId}/conversations`,
    memberCookie,
  );
  check(
    "member workspace access back after restore",
    memberRestored.status === 200,
    `status ${memberRestored.status}`,
  );

  const listAfter = await request("GET", "/api/admin/organizations?pageSize=100", adminCookie);
  const listedAfter = (listAfter.json?.items ?? []) as { id: string }[];
  check(
    "restored org back in admin list",
    listedAfter.some((o) => o.id === organizationId),
  );

  const auditRestore = await prisma.platformAuditLog.findFirst({
    where: { action: "organization.restored", targetId: organizationId },
  });
  check("organization.restored audit row written", auditRestore !== null);

  const restoreAgain = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/restore`,
    adminCookie,
    {},
  );
  check("restoring again is 409", restoreAgain.status === 409, `status ${restoreAgain.status}`);
}

main()
  .catch((error) => {
    failed += 1;
    console.error(error);
  })
  .finally(async () => {
    if (organizationId) {
      await prisma.invoice.deleteMany({ where: { organizationId } }).catch(() => null);
      await prisma.subscription.deleteMany({ where: { organizationId } }).catch(() => null);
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
