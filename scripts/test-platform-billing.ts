/* eslint-disable @typescript-eslint/no-explicit-any -- probe script: untyped JSON responses */
/**
 * Phase E manual-billing probe — runs against a RUNNING local server
 * plus the local database (seeded: superadmin + launch plans).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-billing.ts    (terminal 2)
 *
 * Base URL override: PLATFORM_BILLING_TEST_BASE_URL
 *
 * Proves:
 *  - trial org renewal invoice (Rs 24,000) paid manually → PAID,
 *    subscription ACTIVE, trial cleared, ~1 year period;
 *  - partial payment keeps invoice OPEN with no extension; paying
 *    the remainder extends from the previous period end;
 *  - upgrade proration quote math + paying the upgrade invoice
 *    switches plan and carries add-ons;
 *  - downgrade schedules, lifecycle sweep applies it at period end
 *    and generates the renewal invoice;
 *  - customer upgrade request → admin approve generates invoice;
 *    agent 403; duplicate pending 409; reject path;
 *  - invoice isolation between organizations; non-admin 404s;
 *  - dunning reminder stamped once, throttled on re-run;
 *  - PAID invoice cannot be voided; refund reopens an invoice.
 *
 * Probe rows use unique names/emails per run and are cleaned up.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_BILLING_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);
const PASSWORD = "probe-password-123";
const DAY_MS = 24 * 60 * 60 * 1000;

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ?? "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

let passed = 0;
let failed = 0;
const cleanupUserEmails: string[] = [];
const cleanupOrganizationIds: string[] = [];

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

async function signIn(email: string, password: string) {
  // Better Auth rate-limits sign-in attempts per IP; space them out
  // and retry once after the window if limited.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await sleep(attempt === 0 ? 3500 : 11000);
    const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ email, password }),
    });
    await res.text();
    if (res.status === 429 && attempt === 0) continue;
    const cookie = res.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
    return { status: res.status, cookie };
  }
  return { status: 429, cookie: "" };
}

async function request(
  method: string,
  path: string,
  cookie?: string,
  body?: unknown,
): Promise<{ status: number; text: string; json: Record<string, any> | null }> {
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
  let json: Record<string, any> | null = null;
  try {
    json = JSON.parse(text) as Record<string, any>;
  } catch {
    // HTML page
  }
  return { status: res.status, text, json };
}

/** Org + owner (password set) + workspace + subscription on `planId`. */
async function makeCustomer(
  superadminCookie: string,
  planId: string,
  label: string,
  startTrial: boolean,
) {
  const orgRes = await request("POST", "/api/admin/organizations", superadminCookie, {
    name: `Probe Billing ${label} ${runId}`,
  });
  const organization = orgRes.json?.organization;
  if (!organization?.id) throw new Error(`org create failed: ${orgRes.status}`);
  cleanupOrganizationIds.push(organization.id);

  const ownerEmail = `bill-${label}-owner-${runId}@test.local`;
  cleanupUserEmails.push(ownerEmail);
  const owner = await prisma.user.create({
    data: { name: `Billing ${label} Owner`, email: ownerEmail, emailVerified: true },
  });
  await prisma.account.create({
    data: {
      userId: owner.id,
      accountId: owner.id,
      providerId: "credential",
      password: await hashPassword(PASSWORD),
    },
  });

  const wsRes = await request(
    "POST",
    `/api/admin/organizations/${organization.id}/workspaces`,
    superadminCookie,
    { name: `Probe Billing ${label} WS ${runId}`, ownerUserId: owner.id },
  );
  const workspace = wsRes.json?.workspace;
  if (!workspace?.id) throw new Error(`workspace create failed: ${wsRes.status}`);

  const assign = await request("POST", "/api/admin/subscriptions", superadminCookie, {
    organizationId: organization.id,
    planId,
    billingInterval: "YEAR",
    startTrial,
  });
  const subscription = assign.json?.subscription;
  if (!subscription?.id) throw new Error(`assign failed: ${assign.status}`);

  return { organization, owner, ownerEmail, workspace, subscription };
}

async function currentSubscription(organizationId: string) {
  return prisma.subscription.findFirst({
    where: { organizationId, status: { not: "CANCELLED" } },
    orderBy: { createdAt: "desc" },
    include: { plan: { select: { code: true } }, addons: true },
  });
}

async function main(): Promise<void> {
  console.log(`Platform billing probe (run ${runId}) against ${BASE}\n`);

  const superadmin = await signIn("superadmin@gmail.com", "Superadmin@123");
  check("superadmin sign-in → 200", superadmin.status === 200, `got ${superadmin.status}`);
  const admin = superadmin.cookie;

  const plansRes = await request("GET", "/api/admin/plans", admin);
  const plans: any[] = plansRes.json?.plans ?? [];
  const starter = plans.find((p) => p.code === "starter" && p.version === 1);
  const pro = plans.find((p) => p.code === "pro" && p.version === 1);
  check("starter + pro plans exist", Boolean(starter?.id && pro?.id));

  // ── Trial → renewal invoice → manual payment → ACTIVE ─────────────
  const trial = await makeCustomer(admin, starter.id, "trial", true);
  const renewal = await request(
    "POST",
    "/api/admin/billing/invoices/generate-renewal",
    admin,
    { subscriptionId: trial.subscription.id },
  );
  const trialInvoice = renewal.json?.invoice;
  check(
    "renewal invoice OPEN Rs 24,000 with INV number",
    renewal.status === 201 &&
      trialInvoice?.status === "OPEN" &&
      trialInvoice?.total === 24000 &&
      /^INV-\d{4}-\d{4}$/.test(trialInvoice?.number ?? ""),
    `got ${renewal.status}: ${renewal.text.slice(0, 200)}`,
  );

  const payTrial = await request(
    "POST",
    `/api/admin/billing/invoices/${trialInvoice.id}/payments`,
    admin,
    { amount: 24000, method: "MANUAL_BANK", providerRef: `probe-${runId}` },
  );
  check(
    "record full payment → invoice PAID",
    payTrial.status === 201 && payTrial.json?.invoice?.status === "PAID",
    `got ${payTrial.status}: ${payTrial.text.slice(0, 200)}`,
  );
  const trialSub = await currentSubscription(trial.organization.id);
  const trialPeriodDays =
    trialSub?.currentPeriodStart && trialSub?.currentPeriodEnd
      ? (trialSub.currentPeriodEnd.getTime() - trialSub.currentPeriodStart.getTime()) / DAY_MS
      : 0;
  check(
    "subscription ACTIVE, trial cleared, ~1 year period",
    trialSub?.status === "ACTIVE" &&
      trialSub?.trialEndsAt === null &&
      trialPeriodDays >= 364 &&
      trialPeriodDays <= 367,
    `status=${trialSub?.status} trialEndsAt=${trialSub?.trialEndsAt} days=${trialPeriodDays}`,
  );

  const voidPaid = await request(
    "POST",
    `/api/admin/billing/invoices/${trialInvoice.id}/void`,
    admin,
  );
  check("PAID invoice cannot be voided → 400", voidPaid.status === 400, `got ${voidPaid.status}`);

  // ── Partial payment: no extension until fully paid ────────────────
  const partial = await makeCustomer(admin, starter.id, "partial", false);
  const beforePartial = await currentSubscription(partial.organization.id);
  const partialInvoiceRes = await request(
    "POST",
    "/api/admin/billing/invoices/generate-renewal",
    admin,
    { subscriptionId: partial.subscription.id },
  );
  const partialInvoice = partialInvoiceRes.json?.invoice;
  const payPart = await request(
    "POST",
    `/api/admin/billing/invoices/${partialInvoice.id}/payments`,
    admin,
    { amount: 10000, method: "MANUAL_CASH" },
  );
  check(
    "partial payment → invoice stays OPEN, balance 14,000",
    payPart.status === 201 &&
      payPart.json?.invoice?.status === "OPEN" &&
      payPart.json?.invoice?.balanceDue === 14000,
    `got ${payPart.status}: ${payPart.text.slice(0, 200)}`,
  );
  const midPartial = await currentSubscription(partial.organization.id);
  check(
    "partial payment does not extend period",
    midPartial?.currentPeriodEnd?.getTime() === beforePartial?.currentPeriodEnd?.getTime(),
  );
  const payRest = await request(
    "POST",
    `/api/admin/billing/invoices/${partialInvoice.id}/payments`,
    admin,
    { amount: 14000, method: "MANUAL_BANK" },
  );
  const afterPartial = await currentSubscription(partial.organization.id);
  const extensionDays =
    beforePartial?.currentPeriodEnd && afterPartial?.currentPeriodEnd
      ? (afterPartial.currentPeriodEnd.getTime() -
          beforePartial.currentPeriodEnd.getTime()) /
        DAY_MS
      : 0;
  check(
    "remainder paid → PAID, extended from previous period end (+~1 year)",
    payRest.json?.invoice?.status === "PAID" && extensionDays >= 364 && extensionDays <= 367,
    `extensionDays=${extensionDays}`,
  );

  // ── Upgrade proration ─────────────────────────────────────────────
  const upgrade = await makeCustomer(admin, starter.id, "upgrade", false);
  const now = Date.now();
  await prisma.subscription.update({
    where: { id: upgrade.subscription.id },
    data: {
      currentPeriodStart: new Date(now - 182 * DAY_MS),
      currentPeriodEnd: new Date(now + 183 * DAY_MS),
    },
  });
  await request("POST", `/api/admin/subscriptions/${upgrade.subscription.id}/addons`, admin, {
    key: "members.max",
    quantity: 2,
  });
  const quoteRes = await request("POST", "/api/admin/billing/quote", admin, {
    subscriptionId: upgrade.subscription.id,
    planId: pro.id,
    billingInterval: "YEAR",
  });
  const quote = quoteRes.json?.quote;
  check(
    "proration quote: credit ≈ half of 24,000, due = 32,000 − credit",
    quoteRes.status === 200 &&
      quote?.direction === "upgrade" &&
      quote.prorationCredit >= 11500 &&
      quote.prorationCredit <= 12500 &&
      quote.dueNow === 32000 - quote.prorationCredit,
    `got ${quoteRes.status}: ${JSON.stringify(quote)}`,
  );
  const changeRes = await request("POST", "/api/admin/billing/plan-change", admin, {
    subscriptionId: upgrade.subscription.id,
    planId: pro.id,
    billingInterval: "YEAR",
  });
  const upgradeInvoice = changeRes.json?.invoice;
  check(
    "plan change creates upgrade invoice for the quoted due amount",
    changeRes.status === 201 &&
      changeRes.json?.action === "invoice" &&
      upgradeInvoice?.kind === "upgrade" &&
      upgradeInvoice?.total === quote.dueNow,
    `got ${changeRes.status}: ${changeRes.text.slice(0, 200)}`,
  );
  const payUpgrade = await request(
    "POST",
    `/api/admin/billing/invoices/${upgradeInvoice.id}/payments`,
    admin,
    { amount: upgradeInvoice.total, method: "MANUAL_BANK" },
  );
  const upgradedSub = await currentSubscription(upgrade.organization.id);
  check(
    "paying upgrade invoice switches to Pro, add-ons carried",
    payUpgrade.json?.invoice?.status === "PAID" &&
      upgradedSub?.plan.code === "pro" &&
      upgradedSub?.status === "ACTIVE" &&
      upgradedSub.addons.some((a) => a.key === "members.max" && a.quantity === 2),
    `plan=${upgradedSub?.plan.code} addons=${JSON.stringify(upgradedSub?.addons)}`,
  );

  // ── Scheduled downgrade applied by lifecycle sweep ────────────────
  const downgrade = await makeCustomer(admin, pro.id, "downgrade", false);
  const scheduleRes = await request("POST", "/api/admin/billing/plan-change", admin, {
    subscriptionId: downgrade.subscription.id,
    planId: starter.id,
    billingInterval: "YEAR",
  });
  const scheduledSub = await currentSubscription(downgrade.organization.id);
  check(
    "downgrade scheduled, plan unchanged until period end",
    scheduleRes.status === 201 &&
      scheduleRes.json?.action === "scheduled" &&
      scheduledSub?.plan.code === "pro" &&
      scheduledSub?.pendingPlanId === starter.id,
    `got ${scheduleRes.status}: ${scheduleRes.text.slice(0, 200)}`,
  );
  await prisma.subscription.update({
    where: { id: downgrade.subscription.id },
    data: {
      currentPeriodStart: new Date(now - 366 * DAY_MS),
      currentPeriodEnd: new Date(now - 1 * DAY_MS),
    },
  });
  const sweep1 = await request(
    "POST",
    "/api/admin/subscriptions/lifecycle/run",
    admin,
  );
  const downgradedSub = await currentSubscription(downgrade.organization.id);
  const downgradeInvoice = await prisma.invoice.findFirst({
    where: { organizationId: downgrade.organization.id, kind: "renewal", status: "OPEN" },
    orderBy: { createdAt: "desc" },
  });
  check(
    "sweep applies downgrade + generates OPEN renewal invoice Rs 24,000",
    sweep1.status === 200 &&
      downgradedSub?.plan.code === "starter" &&
      downgradeInvoice?.total === 24000,
    `plan=${downgradedSub?.plan.code} invoice=${downgradeInvoice?.number}/${downgradeInvoice?.total}`,
  );

  // ── Dunning: overdue reminder once, throttled ─────────────────────
  await prisma.invoice.update({
    where: { id: downgradeInvoice!.id },
    data: { dueAt: new Date(now - 1 * DAY_MS), lastReminderAt: null },
  });
  const sweep2 = await request("POST", "/api/admin/subscriptions/lifecycle/run", admin);
  const reminded = await prisma.invoice.findUnique({
    where: { id: downgradeInvoice!.id },
    select: { lastReminderAt: true },
  });
  const reminderAudit = await prisma.platformAuditLog.findFirst({
    where: { action: "invoice.reminder_sent", targetId: downgradeInvoice!.id },
  });
  check(
    "dunning reminder sent + stamped + audit-logged",
    sweep2.status === 200 && reminded?.lastReminderAt !== null && Boolean(reminderAudit),
    `reminders=${sweep2.json?.reminders}`,
  );
  await request("POST", "/api/admin/subscriptions/lifecycle/run", admin);
  const remindedAgain = await prisma.invoice.findUnique({
    where: { id: downgradeInvoice!.id },
    select: { lastReminderAt: true },
  });
  check(
    "second sweep same day does not re-remind (throttled)",
    remindedAgain?.lastReminderAt?.getTime() === reminded?.lastReminderAt?.getTime(),
  );

  // ── Customer upgrade request flow ─────────────────────────────────
  const requester = await makeCustomer(admin, starter.id, "request", false);
  const ownerReq = await signIn(requester.ownerEmail, PASSWORD);
  check("requester owner sign-in → 200", ownerReq.status === 200);
  const createReq = await request(
    "POST",
    `/api/workspaces/${requester.workspace.id}/billing/upgrade-request`,
    ownerReq.cookie,
    { planId: pro.id, billingInterval: "YEAR", note: "Probe upgrade" },
  );
  check(
    "owner upgrade request → 201 PENDING",
    createReq.status === 201 && createReq.json?.request?.status === "PENDING",
    `got ${createReq.status}: ${createReq.text.slice(0, 200)}`,
  );
  const duplicateReq = await request(
    "POST",
    `/api/workspaces/${requester.workspace.id}/billing/upgrade-request`,
    ownerReq.cookie,
    { planId: pro.id, billingInterval: "YEAR" },
  );
  check("second pending request → 409", duplicateReq.status === 409, `got ${duplicateReq.status}`);

  const agentEmail = `bill-agent-${runId}@test.local`;
  cleanupUserEmails.push(agentEmail);
  const agent = await prisma.user.create({
    data: { name: "Billing Agent", email: agentEmail, emailVerified: true },
  });
  await prisma.account.create({
    data: {
      userId: agent.id,
      accountId: agent.id,
      providerId: "credential",
      password: await hashPassword(PASSWORD),
    },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: requester.workspace.id, userId: agent.id, role: "AGENT" },
  });
  const agentSession = await signIn(agentEmail, PASSWORD);
  const agentReq = await request(
    "POST",
    `/api/workspaces/${requester.workspace.id}/billing/upgrade-request`,
    agentSession.cookie,
    { planId: pro.id, billingInterval: "YEAR" },
  );
  check("agent upgrade request → 403", agentReq.status === 403, `got ${agentReq.status}`);

  const approveRes = await request(
    "POST",
    `/api/admin/billing/requests/${createReq.json?.request?.id}/approve`,
    admin,
    { reviewNote: "Probe approval" },
  );
  check(
    "admin approves → invoice generated, request APPROVED",
    approveRes.status === 200 &&
      approveRes.json?.request?.status === "APPROVED" &&
      Boolean(approveRes.json?.invoice?.id),
    `got ${approveRes.status}: ${approveRes.text.slice(0, 200)}`,
  );

  const rejecter = await makeCustomer(admin, starter.id, "reject", false);
  const ownerRej = await signIn(rejecter.ownerEmail, PASSWORD);
  check("rejecter owner sign-in → 200", ownerRej.status === 200, `got ${ownerRej.status}`);
  const createRej = await request(
    "POST",
    `/api/workspaces/${rejecter.workspace.id}/billing/upgrade-request`,
    ownerRej.cookie,
    { planId: pro.id, billingInterval: "MONTH" },
  );
  const rejectRes = await request(
    "POST",
    `/api/admin/billing/requests/${createRej.json?.request?.id}/reject`,
    admin,
    { reviewNote: "Probe rejection" },
  );
  check(
    "admin rejects → request REJECTED, no invoice",
    rejectRes.status === 200 &&
      rejectRes.json?.request?.status === "REJECTED" &&
      !rejectRes.json?.invoice,
    `got ${rejectRes.status} (create was ${createRej.status}: ${createRej.text.slice(0, 160)})`,
  );

  // ── Isolation + guards ────────────────────────────────────────────
  const foreignInvoice = await request(
    "GET",
    `/api/workspaces/${requester.workspace.id}/billing/invoices/${trialInvoice.id}`,
    ownerReq.cookie,
  );
  check(
    "other organization's invoice → 404",
    foreignInvoice.status === 404,
    `got ${foreignInvoice.status}`,
  );
  const ownBilling = await request(
    "GET",
    `/api/workspaces/${requester.workspace.id}/billing`,
    ownerReq.cookie,
  );
  check(
    "customer billing bundle lists own invoices + plans",
    ownBilling.status === 200 &&
      Array.isArray(ownBilling.json?.billing?.invoices) &&
      ownBilling.json.billing.invoices.length >= 1 &&
      // Three public packages only (Scale removed 2026-12-13).
      ownBilling.json.billing.plans.length === 3 &&
      ownBilling.json.billing.plans.every(
        (p: any) => p.code !== "scale",
      ),
    `got ${ownBilling.status}`,
  );
  const nonAdminApi = await request("GET", "/api/admin/billing/invoices", ownerReq.cookie);
  check("non-admin admin billing API → 404", nonAdminApi.status === 404, `got ${nonAdminApi.status}`);
  const nonAdminPage = await request("GET", "/admin/billing", ownerReq.cookie);
  check(
    "non-admin /admin/billing page → 404, no billing markers",
    nonAdminPage.status === 404 && !nonAdminPage.text.includes("Upgrade requests"),
    `got ${nonAdminPage.status}`,
  );

  // ── Manual invoice lifecycle: draft → issue → pay → refund ───────
  const manual = await request("POST", "/api/admin/billing/invoices", admin, {
    organizationId: partial.organization.id,
    lineItems: [{ description: "Setup fee", quantity: 1, unitAmount: 5000 }],
    taxRatePercent: 13,
    dueInDays: 7,
    issueImmediately: false,
  });
  const manualInvoice = manual.json?.invoice;
  check(
    "manual draft invoice totals server-side (5000 + 13% = 5650)",
    manual.status === 201 &&
      manualInvoice?.status === "DRAFT" &&
      manualInvoice?.subtotal === 5000 &&
      manualInvoice?.taxAmount === 650 &&
      manualInvoice?.total === 5650,
    `got ${manual.status}: ${manual.text.slice(0, 200)}`,
  );
  const payDraft = await request(
    "POST",
    `/api/admin/billing/invoices/${manualInvoice.id}/payments`,
    admin,
    { amount: 5650, method: "MANUAL_BANK" },
  );
  check("paying a DRAFT invoice → 400", payDraft.status === 400, `got ${payDraft.status}`);
  const issued = await request(
    "POST",
    `/api/admin/billing/invoices/${manualInvoice.id}/issue`,
    admin,
    { dueInDays: 7 },
  );
  check("issue draft → OPEN", issued.json?.invoice?.status === "OPEN", `got ${issued.status}`);
  const payManual = await request(
    "POST",
    `/api/admin/billing/invoices/${manualInvoice.id}/payments`,
    admin,
    { amount: 5650, method: "MANUAL_BANK" },
  );
  const manualPaymentId = payManual.json?.payment?.id;
  check(
    "pay manual invoice → PAID",
    payManual.json?.invoice?.status === "PAID" && Boolean(manualPaymentId),
    `got ${payManual.status}`,
  );
  const refund = await request(
    "POST",
    `/api/admin/billing/payments/${manualPaymentId}/refund`,
    admin,
  );
  const afterRefund = await request(
    "GET",
    `/api/admin/billing/invoices/${manualInvoice.id}`,
    admin,
  );
  check(
    "refund reopens the invoice",
    refund.status === 200 && afterRefund.json?.invoice?.status === "OPEN",
    `refund=${refund.status} invoice=${afterRefund.json?.invoice?.status}`,
  );

  console.log(`\n${passed} passed, ${failed} failed`);
}

async function cleanup(): Promise<void> {
  for (const organizationId of cleanupOrganizationIds) {
    await prisma.payment.deleteMany({ where: { organizationId } });
    await prisma.invoice.deleteMany({ where: { organizationId } });
    await prisma.billingRequest.deleteMany({ where: { organizationId } });
    await prisma.entitlementOverride.deleteMany({ where: { organizationId } });
    const subs = await prisma.subscription.findMany({
      where: { organizationId },
      select: { id: true },
    });
    for (const sub of subs) {
      await prisma.subscriptionAddon.deleteMany({ where: { subscriptionId: sub.id } });
    }
    await prisma.subscription.deleteMany({ where: { organizationId } });
    await prisma.workspace.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
  }
  for (const email of cleanupUserEmails) {
    await prisma.user.deleteMany({ where: { email } });
  }
  await prisma.invitation.deleteMany({ where: { email: { contains: runId } } });
}

main()
  .catch((error) => {
    console.error(error);
    failed += 1;
  })
  .finally(async () => {
    await cleanup().catch((error) => console.error("cleanup failed", error));
    await prisma.$disconnect();
    process.exit(failed > 0 ? 1 : 0);
  });
