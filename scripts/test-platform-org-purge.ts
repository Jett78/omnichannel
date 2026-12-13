/**
 * Organization permanent-delete (purge) probe — runs against a
 * RUNNING local server plus the local database (seeded: superadmin +
 * launch plans).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-org-purge.ts (terminal 2)
 *
 * Base URL override: PLATFORM_ORG_PURGE_TEST_BASE_URL
 *
 * Proves purge end to end over HTTP:
 *  - purging an ALIVE organization is 409 (soft-delete first);
 *  - signed-out and non-admin callers get 404;
 *  - wrong admin password is rejected (403) and deletes nothing;
 *  - correct password purges: organization, workspace, channel,
 *    subscription, invoice and payment rows are gone, the owner
 *    user account remains, organization.purged audit row survives;
 *  - purging again (unknown id) is 404.
 *
 * Probe rows use unique names/emails per run and are cleaned up.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_ORG_PURGE_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);
const SUPERADMIN_EMAIL = process.env.SUPERADMIN_EMAIL ?? "superadmin@gmail.com";
const SUPERADMIN_PASSWORD = process.env.SUPERADMIN_PASSWORD ?? "Superadmin@123";

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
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
  console.log(`Platform organization purge probe (run ${runId}) against ${BASE}\n`);

  const admin = await signIn(SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD);
  check("seeded superadmin signs in", admin.status === 200, `status ${admin.status}`);
  const adminCookie = admin.cookie;

  // ── Onboard a customer to purge ───────────────────────────────────
  const ownerEmail = `orgpurge-owner-${runId}@probe.local`;
  cleanupUserEmails.push(ownerEmail);
  const onboard = await request("POST", "/api/admin/organizations/onboard", adminCookie, {
    organizationName: `Purge Co ${runId}`,
    ownerName: "Purge Owner",
    ownerEmail,
    workspaceName: `Purge Co ${runId}`,
  });
  check("onboard returns 201", onboard.status === 201, `status ${onboard.status}`);
  const organization = onboard.json?.organization as { id?: string } | undefined;
  const workspace = onboard.json?.workspace as { id?: string } | undefined;
  organizationId = organization?.id ?? null;
  if (!organizationId || !workspace?.id) throw new Error("onboard did not return ids");
  const workspaceId = workspace.id;

  // A non-admin member, for the guard check.
  const memberEmail = `orgpurge-member-${runId}@probe.local`;
  cleanupUserEmails.push(memberEmail);
  const member = await prisma.user.create({
    data: { name: "Purge Member", email: memberEmail, emailVerified: true },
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

  // Billing + channel fixtures: purge must remove every row.
  const plan = await prisma.plan.findFirst({ where: { code: "starter" } });
  if (!plan) throw new Error("starter plan missing — seed first");
  const subscription = await prisma.subscription.create({
    data: { organizationId, planId: plan.id, status: "ACTIVE" },
  });
  const invoice = await prisma.invoice.create({
    data: {
      number: `INV-PURGE-${runId}`,
      organizationId,
      subscriptionId: subscription.id,
      status: "PAID",
      subtotal: 24000,
      total: 24000,
      issuedAt: new Date(),
      dueAt: new Date(),
    },
  });
  const payment = await prisma.payment.create({
    data: {
      organizationId,
      invoiceId: invoice.id,
      subscriptionId: subscription.id,
      amount: 24000,
      method: "MANUAL_BANK",
      paidAt: new Date(),
    },
  });
  const channel = await prisma.channel.create({
    data: {
      workspaceId,
      provider: "WHATSAPP",
      externalAccountId: `purge-${runId}`,
      displayName: "Purge Channel",
    },
  });

  // ── Alive organization cannot be purged ───────────────────────────
  const alivePurge = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/purge`,
    adminCookie,
    { password: SUPERADMIN_PASSWORD },
  );
  check("purging alive org is 409", alivePurge.status === 409, `status ${alivePurge.status}`);
  const aliveRow = await prisma.organization.findUnique({ where: { id: organizationId } });
  check("alive org intact after 409", aliveRow !== null && aliveRow.deletedAt === null);

  // ── Guards ────────────────────────────────────────────────────────
  const anonPurge = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/purge`,
    undefined,
    { password: SUPERADMIN_PASSWORD },
  );
  check("signed-out purge is 404", anonPurge.status === 404, `status ${anonPurge.status}`);
  const memberPurge = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/purge`,
    memberCookie,
    { password: "member-password-123" },
  );
  check("non-admin purge is 404", memberPurge.status === 404, `status ${memberPurge.status}`);

  // ── Soft-delete first ─────────────────────────────────────────────
  const deleted = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/delete`,
    adminCookie,
    { password: SUPERADMIN_PASSWORD },
  );
  check("soft delete returns 200", deleted.status === 200, `status ${deleted.status}`);

  // ── Wrong password purges nothing ─────────────────────────────────
  const wrong = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/purge`,
    adminCookie,
    { password: "definitely-wrong-password" },
  );
  check("wrong password is 403", wrong.status === 403, `status ${wrong.status}`);
  const afterWrong = await prisma.organization.findUnique({ where: { id: organizationId } });
  check("wrong password purged nothing", afterWrong !== null);

  // ── Correct password purges everything ────────────────────────────
  const purged = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/purge`,
    adminCookie,
    { password: SUPERADMIN_PASSWORD },
  );
  check("correct password purges (200)", purged.status === 200, `status ${purged.status}`);
  const counts = (purged.json?.organization as { counts?: Record<string, number> } | undefined)
    ?.counts;
  check(
    "purge returns deleted counts",
    counts?.workspaces === 1 &&
      counts?.subscriptions === 1 &&
      counts?.invoices === 1 &&
      counts?.payments === 1,
    JSON.stringify(counts),
  );

  const [orgRow, workspaceRow, channelRow, subRow, invoiceRow, paymentRow, ownerRow] =
    await Promise.all([
      prisma.organization.findUnique({ where: { id: organizationId } }),
      prisma.workspace.findUnique({ where: { id: workspaceId } }),
      prisma.channel.findUnique({ where: { id: channel.id } }),
      prisma.subscription.findUnique({ where: { id: subscription.id } }),
      prisma.invoice.findUnique({ where: { id: invoice.id } }),
      prisma.payment.findUnique({ where: { id: payment.id } }),
      prisma.user.findUnique({ where: { email: ownerEmail } }),
    ]);
  check("organization row gone", orgRow === null);
  check("workspace row gone", workspaceRow === null);
  check("channel row gone (cascade)", channelRow === null);
  check("subscription row gone", subRow === null);
  check("invoice row gone", invoiceRow === null);
  check("payment row gone", paymentRow === null);
  check("owner user account remains", ownerRow !== null);

  const auditPurge = await prisma.platformAuditLog.findFirst({
    where: { action: "organization.purged", targetId: organizationId },
  });
  check("organization.purged audit row survives", auditPurge !== null);

  const again = await request(
    "POST",
    `/api/admin/organizations/${organizationId}/purge`,
    adminCookie,
    { password: SUPERADMIN_PASSWORD },
  );
  check("purging again is 404", again.status === 404, `status ${again.status}`);
  organizationId = null; // already purged — nothing to clean up
}

main()
  .catch((error) => {
    failed += 1;
    console.error(error);
  })
  .finally(async () => {
    if (organizationId) {
      await prisma.payment.deleteMany({ where: { organizationId } }).catch(() => null);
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
