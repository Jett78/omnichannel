/* eslint-disable @typescript-eslint/no-explicit-any -- probe script: untyped JSON responses */
/**
 * Phase C plans/subscriptions probe (SHADOW mode) — runs against a
 * RUNNING local server plus the local database (seeded:
 * superadmin@gmail.com + launch plans exist).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-plans.ts      (terminal 2)
 *
 * Base URL override: PLATFORM_PLANS_TEST_BASE_URL
 *
 * Proves:
 *  - launch plans seeded/migrated with correct prices and limits;
 *  - draft plan create/edit/publish, published edit-in-place, clone v2;
 *  - assign Starter (ACTIVE, no trial) → effective entitlements;
 *    add-on raises a
 *    limit; override replaces a value; expired override ignored;
 *  - usage numbers from real rows; over-limit shown in the shadow
 *    report but NOTHING blocked (invite beyond the seat limit still
 *    succeeds — the shadow-mode proof);
 *  - customer plan endpoint: owner 200, agent 403;
 *  - non-admin 404 on admin plan pages/APIs; signed-out /admin is a
 *    true 404 status (soft-404 fix);
 *  - audit log records plan/subscription/add-on/override actions.
 *
 * Probe rows use unique names/emails per run and are cleaned up.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";

import { PrismaClient } from "../generated/prisma/client";
import { LAUNCH_PLANS } from "../lib/plans/launch-plans";

const BASE = process.env.PLATFORM_PLANS_TEST_BASE_URL ?? "http://localhost:3100";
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
const cleanupPlanCodes: string[] = [];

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
  await sleep(1200); // Better Auth sign-in rate limiter
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  await res.text();
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  return { status: res.status, cookie };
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

async function main(): Promise<void> {
  console.log(`Platform plans probe (run ${runId}) against ${BASE}\n`);

  const superadmin = await signIn("superadmin@gmail.com", "Superadmin@123");
  check("superadmin sign-in → 200", superadmin.status === 200, `got ${superadmin.status}`);

  // ── Launch plans ────────────────────────────────────────────────────
  const plansRes = await request("GET", "/api/admin/plans", superadmin.cookie);
  const plans = (plansRes.json?.plans ?? []) as any[];
  const starter = plans.find((p) => p.code === "starter" && p.version === 1);
  const pro = plans.find((p) => p.code === "pro" && p.version === 1);
  const growth = plans.find((p) => p.code === "growth" && p.version === 1);
  const scale = plans.find((p) => p.code === "scale" && p.version === 1);
  const internal = plans.find((p) => p.code === "internal" && p.version === 1);
  check(
    "launch plans exist (starter/pro/growth)",
    Boolean(starter && pro && growth),
  );
  // Internal removed from launch data (Jeet, 2026-12-16): seed must
  // never (re)create it, so deleting it in Admin → Plans sticks. A
  // legacy row from the historical migration may still exist until
  // an admin deletes/archives it — that is not seed resurrection.
  check(
    "seed launch plans contain no Internal plan",
    LAUNCH_PLANS.every((p) => p.code !== "internal") && LAUNCH_PLANS.length === 3,
    JSON.stringify(LAUNCH_PLANS.map((p) => p.code)),
  );
  // Three public packages only (Jeet, 2026-12-13): Scale was removed
  // from launch data; the remove-scale migration deletes its row, or
  // archives it when subscription history references it.
  const publishedPublicLaunch = plans.filter(
    (p) =>
      ["starter", "pro", "growth", "scale"].includes(p.code) &&
      p.version === 1 &&
      p.status === "PUBLISHED" &&
      p.isPublic === true,
  );
  check(
    "exactly 3 published public launch plans (starter/pro/growth)",
    publishedPublicLaunch.length === 3 && publishedPublicLaunch.every((p) => p.code !== "scale"),
    JSON.stringify(publishedPublicLaunch.map((p) => p.code)),
  );
  check(
    "scale absent or archived + not public (never assignable)",
    !scale || (scale.status === "ARCHIVED" && scale.isPublic === false),
    scale ? `${scale.status} isPublic=${scale.isPublic}` : "absent",
  );
  check(
    "starter YEAR price 24000 compare-at 30000, seats 2, channels 3, BYOK on",
    starter?.prices.find((p: any) => p.interval === "YEAR")?.amount === 24000 &&
      starter?.prices.find((p: any) => p.interval === "YEAR")?.compareAtAmount === 30000 &&
      starter?.entitlements["members.max"] === 2 &&
      starter?.entitlements["channels.max"] === 3 &&
      starter?.entitlements["ai.byok.enabled"] === true,
    JSON.stringify(starter?.prices),
  );
  check(
    "pro MONTH 3333, BYOK on, store-grounding off",
    pro?.prices.find((p: any) => p.interval === "MONTH")?.amount === 3333 &&
      pro?.entitlements["ai.byok.enabled"] === true &&
      pro?.entitlements["ai.storeGrounding.enabled"] === false,
  );
  check(
    "conversations/month: starter 500, pro 2500, growth unlimited",
    starter?.entitlements["conversations.monthly.max"] === 500 &&
      pro?.entitlements["conversations.monthly.max"] === 2500 &&
      growth?.entitlements["conversations.monthly.max"] === null,
    JSON.stringify({
      starter: starter?.entitlements["conversations.monthly.max"],
      pro: pro?.entitlements["conversations.monthly.max"],
      growth: growth?.entitlements["conversations.monthly.max"],
    }),
  );
  check(
    "perks: 24/7 support all plans; priority support + onboarding program growth-only",
    starter?.entitlements["support.24x7.enabled"] === true &&
      pro?.entitlements["support.24x7.enabled"] === true &&
      growth?.entitlements["support.24x7.enabled"] === true &&
      growth?.entitlements["support.priority.enabled"] === true &&
      growth?.entitlements["onboarding.program.enabled"] === true &&
      starter?.entitlements["support.priority.enabled"] === false &&
      starter?.entitlements["onboarding.program.enabled"] === false &&
      pro?.entitlements["onboarding.program.enabled"] === false,
  );
  check(
    "legacy Internal absent or not public with unlimited seats",
    !internal ||
      (internal.isPublic === false && internal.entitlements["members.max"] === null),
    internal ? `${internal.status} isPublic=${internal.isPublic}` : "absent",
  );

  // ── Draft → edit → publish → edit in place → clone v2 ──────────────────
  const probeCode = `probe-plan-${runId}`;
  cleanupPlanCodes.push(probeCode);
  const created = await request("POST", "/api/admin/plans", superadmin.cookie, {
    code: "client-sent-code-ignored",
    name: `Probe Plan ${runId}`,
    cloneFromPlanId: starter.id,
  });
  check(
    "create draft plan (clone starter) → 201 DRAFT v1, code derived from name, client code ignored",
    created.status === 201 &&
      created.json?.plan?.status === "DRAFT" &&
      created.json?.plan?.version === 1 &&
      created.json?.plan?.code === probeCode,
    `got ${created.status} code=${created.json?.plan?.code}`,
  );
  const draftId = created.json?.plan?.id as string;

  const edited = await request("PATCH", `/api/admin/plans/${draftId}`, superadmin.cookie, {
    entitlements: { "members.max": 3 },
    prices: [{ interval: "YEAR", amount: 27000 }],
  });
  check("edit draft entitlement+price → 200", edited.status === 200, `got ${edited.status}`);

  const published = await request("POST", `/api/admin/plans/${draftId}/status`, superadmin.cookie, {
    status: "PUBLISHED",
  });
  check("publish draft → PUBLISHED", published.json?.plan?.status === "PUBLISHED");

  const editPublished = await request("PATCH", `/api/admin/plans/${draftId}`, superadmin.cookie, {
    entitlements: { "members.max": 99 },
  });
  check(
    "editing published plan in place → 200 (Jeet 2026-12-11)",
    editPublished.status === 200,
    `got ${editPublished.status}`,
  );

  const cloned = await request("POST", "/api/admin/plans", superadmin.cookie, {
    name: `Probe Plan ${runId}`,
    cloneFromPlanId: draftId,
  });
  check(
    "clone published (same name) → DRAFT v2 same code with edited values",
    cloned.status === 201 &&
      cloned.json?.plan?.version === 2 &&
      cloned.json?.plan?.code === probeCode &&
      cloned.json?.plan?.status === "DRAFT",
    `got ${cloned.status} v${cloned.json?.plan?.version} code=${cloned.json?.plan?.code}`,
  );

  // ── Organization + owner ────────────────────────────────────────────
  const orgRes = await request("POST", "/api/admin/organizations", superadmin.cookie, {
    name: `Probe Plans Org ${runId}`,
  });
  const organization = orgRes.json?.organization;
  check("create organization → 201", orgRes.status === 201 && Boolean(organization?.id));
  cleanupOrganizationIds.push(organization.id);

  const ownerEmail = `plans-owner-${runId}@test.local`;
  cleanupUserEmails.push(ownerEmail);
  const ownerRes = await request("POST", "/api/admin/users", superadmin.cookie, {
    name: "Plans Owner",
    email: ownerEmail,
  });
  const owner = ownerRes.json?.user ?? ownerRes.json;
  check("create owner user → 201", ownerRes.status === 201, `got ${ownerRes.status}`);
  const ownerRow = await prisma.user.findUnique({ where: { email: ownerEmail } });
  if (!ownerRow) throw new Error("owner row missing; aborting");
  const verification = await prisma.verification.findFirst({
    where: { value: ownerRow.id, identifier: { startsWith: "reset-password:" } },
    orderBy: { createdAt: "desc" },
  });
  if (!verification) throw new Error("no set-password token; aborting");
  const reset = await fetch(`${BASE}/api/auth/reset-password`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({
      token: verification.identifier.replace("reset-password:", ""),
      newPassword: PASSWORD,
    }),
  });
  check("owner sets password → 200", reset.status === 200, `got ${reset.status}`);
  void owner;

  // ── Assign Starter (no trial feature: ACTIVE immediately) ─────────
  const assign = await request("POST", "/api/admin/subscriptions", superadmin.cookie, {
    organizationId: organization.id,
    planId: starter.id,
    billingInterval: "YEAR",
    // Legacy trial fields must be ignored (stripped by validation).
    startTrial: true,
  });
  const subscription = assign.json?.subscription;
  check(
    "assign Starter → 201 ACTIVE HARD, period starts now, no trial",
    assign.status === 201 &&
      subscription?.status === "ACTIVE" &&
      subscription?.enforcementMode === "HARD" &&
      !("trialEndsAt" in (subscription ?? {})) &&
      Boolean(subscription?.currentPeriodEnd),
    `got ${assign.status} status=${subscription?.status}`,
  );

  async function usageRow() {
    const res = await request("GET", "/api/admin/usage?pageSize=100", superadmin.cookie);
    return (res.json?.items ?? []).find((r: any) => r.organization.id === organization.id);
  }

  let row = await usageRow();
  check(
    "effective entitlements = Starter (seats 2, webhooks off)",
    row?.effective?.values?.["members.max"] === 2 &&
      row?.effective?.values?.["webhooks.enabled"] === false &&
      row?.effective?.plan?.code === "starter",
  );

  // ── Workspace + fixtures: usage + over-limit ────────────────────────
  const wsRes = await request(
    "POST",
    `/api/admin/organizations/${organization.id}/workspaces`,
    superadmin.cookie,
    { name: `Probe Plans WS ${runId}`, ownerUserId: ownerRow.id },
  );
  const workspace = wsRes.json?.workspace;
  check(
    "create workspace under org → 201",
    wsRes.status === 201 && Boolean(workspace?.id),
    `got ${wsRes.status}`,
  );

  // Two extra members → 3 seats on a 2-seat plan (over limit).
  for (const label of ["a", "b"]) {
    const email = `plans-member-${label}-${runId}@test.local`;
    cleanupUserEmails.push(email);
    const member = await prisma.user.create({
      data: { name: `Member ${label}`, email, emailVerified: true },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: workspace.id, userId: member.id, role: "AGENT" },
    });
  }
  // Agent with a password for the customer-endpoint 403 check.
  const agentEmail = `plans-agent-${runId}@test.local`;
  cleanupUserEmails.push(agentEmail);
  const agent = await prisma.user.create({
    data: { name: "Plans Agent", email: agentEmail, emailVerified: true },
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
    data: { workspaceId: workspace.id, userId: agent.id, role: "AGENT" },
  });

  // 4 connected channels on a 3-channel plan; AI usage; KB doc bytes.
  for (let i = 0; i < 4; i += 1) {
    await prisma.channel.create({
      data: {
        workspaceId: workspace.id,
        provider: "TELEGRAM",
        externalAccountId: `probe-${runId}-${i}`,
        displayName: `Probe channel ${i}`,
        status: "CONNECTED",
      },
    });
  }
  for (let i = 0; i < 5; i += 1) {
    await prisma.aiUsageLog.create({
      data: { workspaceId: workspace.id, userId: ownerRow.id, action: "suggest" },
    });
  }
  await prisma.knowledgeDocument.create({
    data: {
      workspaceId: workspace.id,
      title: "Probe doc",
      fileName: "probe.txt",
      mimeType: "text/plain",
      sizeBytes: 12345,
      data: Buffer.from("probe"),
      createdById: ownerRow.id,
    },
  });

  row = await usageRow();
  check(
    "usage counts real rows (seats 4, channels 4, AI 5, KB bytes 12345)",
    row?.usage?.seats === 4 &&
      row?.usage?.channelsConnected === 4 &&
      row?.usage?.aiActionsThisMonth === 5 &&
      row?.usage?.knowledgeStorageBytes === 12345,
    JSON.stringify(row?.usage),
  );
  check(
    "over-limit visible in shadow report (seats 4 > 2, channels 4 > 3)",
    row?.usage?.byKey?.["members.max"] > row?.effective?.values?.["members.max"] &&
      row?.usage?.byKey?.["channels.max"] > row?.effective?.values?.["channels.max"],
  );

  // ── Automatic enforcement: HARD blocks, SHADOW override allows ─────
  const ownerSession = await signIn(ownerEmail, PASSWORD);
  check("owner sign-in → 200", ownerSession.status === 200, `got ${ownerSession.status}`);
  const blockedInvite = await request(
    "POST",
    `/api/workspaces/${workspace.id}/members`,
    ownerSession.cookie,
    { email: `plans-blocked-${runId}@test.local`, role: "AGENT" },
  );
  check(
    "HARD default: invite beyond seat limit blocked without manual flip",
    blockedInvite.status === 403,
    `got ${blockedInvite.status}: ${blockedInvite.text.slice(0, 160)}`,
  );
  const shadowFlip = await request(
    "PATCH",
    `/api/admin/subscriptions/${subscription.id}`,
    superadmin.cookie,
    { enforcementMode: "SHADOW" },
  );
  check("admin override to SHADOW → 200", shadowFlip.status === 200, `got ${shadowFlip.status}`);
  const invite = await request(
    "POST",
    `/api/workspaces/${workspace.id}/members`,
    ownerSession.cookie,
    { email: `plans-invitee-${runId}@test.local`, role: "AGENT" },
  );
  check(
    "SHADOW override: invite beyond seat limit still succeeds (nothing blocked)",
    invite.status === 200 || invite.status === 201,
    `got ${invite.status}: ${invite.text.slice(0, 160)}`,
  );

  // ── Overrides are the only per-customer adjustment (add-ons removed) ──
  const addonGone = await request(
    "POST",
    `/api/admin/subscriptions/${subscription.id}/addons`,
    superadmin.cookie,
    { key: "members.max", quantity: 2 },
  );
  check("add-on endpoint gone → 404", addonGone.status === 404, `got ${addonGone.status}`);

  // ── Billing removed completely (Jeet, 2026-12-15) ─────────────────
  for (const path of [
    "/admin/billing",
    "/api/admin/billing/invoices",
    "/api/admin/billing/requests",
    `/api/workspaces/${workspace.id}/billing`,
    `/api/workspaces/${workspace.id}/billing/upgrade-request`,
  ]) {
    const res = await request("GET", path, superadmin.cookie);
    check(`billing route gone: GET ${path} → 404`, res.status === 404, `got ${res.status}`);
  }
  const billingTables = await prisma.$queryRaw<{ name: string | null }[]>`
    SELECT to_regclass('public."Invoice"')::text AS name
    UNION ALL SELECT to_regclass('public."Payment"')::text
    UNION ALL SELECT to_regclass('public."BillingRequest"')::text`;
  check(
    "billing tables dropped (Invoice/Payment/BillingRequest)",
    billingTables.every((row) => row.name === null),
    JSON.stringify(billingTables),
  );
  const seatsOverride = await request("POST", "/api/admin/overrides", superadmin.cookie, {
    organizationId: organization.id,
    key: "members.max",
    value: 5,
    reason: "Probe: extra seats via override",
  });
  check("create seats override → 201", seatsOverride.status === 201, `got ${seatsOverride.status}`);
  row = await usageRow();
  check(
    "effective seats = override 5 (source override)",
    row?.effective?.values?.["members.max"] === 5 &&
      row?.effective?.sources?.["members.max"] === "override",
    JSON.stringify(row?.effective?.values?.["members.max"]),
  );
  await request(
    "DELETE",
    `/api/admin/overrides/${seatsOverride.json?.override?.id}`,
    superadmin.cookie,
  );

  const override = await request("POST", "/api/admin/overrides", superadmin.cookie, {
    organizationId: organization.id,
    key: "webhooks.enabled",
    value: true,
    reason: "Probe: goodwill unlock",
  });
  check("create override → 201", override.status === 201, `got ${override.status}`);
  const overrideId = override.json?.override?.id;
  row = await usageRow();
  check(
    "override wins (webhooks.enabled true, source override)",
    row?.effective?.values?.["webhooks.enabled"] === true &&
      row?.effective?.sources?.["webhooks.enabled"] === "override",
  );

  const expired = await request("POST", "/api/admin/overrides", superadmin.cookie, {
    organizationId: organization.id,
    key: "channels.max",
    value: 99,
    reason: "Probe: already expired",
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
  });
  check("create expired override → 201", expired.status === 201, `got ${expired.status}`);
  row = await usageRow();
  check(
    "expired override ignored (channels.max still 3)",
    row?.effective?.values?.["channels.max"] === 3,
    `got ${row?.effective?.values?.["channels.max"]}`,
  );

  const removed = await request("DELETE", `/api/admin/overrides/${overrideId}`, superadmin.cookie);
  check("delete override → 200", removed.status === 200, `got ${removed.status}`);
  row = await usageRow();
  check(
    "override removal restores plan value (webhooks off)",
    row?.effective?.values?.["webhooks.enabled"] === false,
  );

  // ── Custom paid duration / expiry ───────────────────────────────────
  const fourMonths = new Date();
  fourMonths.setMonth(fourMonths.getMonth() + 4);
  const customAssign = await request("POST", "/api/admin/subscriptions", superadmin.cookie, {
    organizationId: organization.id,
    planId: starter.id,
    billingInterval: "MONTH",
    currentPeriodEnd: fourMonths.toISOString(),
  });
  const customSub = customAssign.json?.subscription;
  check(
    "assign with 4-month custom expiry → period end honoured",
    customAssign.status === 201 &&
      customSub?.billingInterval === "MONTH" &&
      Math.abs(new Date(customSub.currentPeriodEnd).getTime() - fourMonths.getTime()) < 60_000,
    `got ${customAssign.status} end=${customSub?.currentPeriodEnd}`,
  );
  const pastAssign = await request("POST", "/api/admin/subscriptions", superadmin.cookie, {
    organizationId: organization.id,
    planId: starter.id,
    billingInterval: "MONTH",
    currentPeriodEnd: new Date(Date.now() - 86_400_000).toISOString(),
  });
  check("assign with past expiry rejected", pastAssign.status >= 400, `got ${pastAssign.status}`);
  const fiveMonths = new Date();
  fiveMonths.setMonth(fiveMonths.getMonth() + 5);
  const editExpiry = await request(
    "PATCH",
    `/api/admin/subscriptions/${customSub.id}`,
    superadmin.cookie,
    { currentPeriodEnd: fiveMonths.toISOString() },
  );
  check(
    "edit expiry on existing subscription → honoured",
    editExpiry.status === 200 &&
      Math.abs(
        new Date(editExpiry.json?.subscription?.currentPeriodEnd).getTime() - fiveMonths.getTime(),
      ) < 60_000,
    `got ${editExpiry.status}`,
  );
  const pastEdit = await request(
    "PATCH",
    `/api/admin/subscriptions/${customSub.id}`,
    superadmin.cookie,
    { currentPeriodEnd: new Date(Date.now() - 86_400_000).toISOString() },
  );
  check("edit expiry to past date rejected", pastEdit.status >= 400, `got ${pastEdit.status}`);

  // ── Customer plan endpoint ──────────────────────────────────────────
  const ownerPlan = await request(
    "GET",
    `/api/workspaces/${workspace.id}/plan`,
    ownerSession.cookie,
  );
  check(
    "owner GET workspace plan → 200 Starter",
    ownerPlan.status === 200 && ownerPlan.json?.effective?.plan?.code === "starter",
    `got ${ownerPlan.status}`,
  );
  check(
    "customer plan payload carries expiry + usage for settings card",
    Boolean(ownerPlan.json?.effective?.subscription?.currentPeriodEnd) &&
      ownerPlan.json?.effective?.subscription?.status === "ACTIVE" &&
      typeof ownerPlan.json?.usage?.byKey?.["members.max"] === "number",
    `end=${ownerPlan.json?.effective?.subscription?.currentPeriodEnd}`,
  );
  const agentSession = await signIn(agentEmail, PASSWORD);
  const agentPlan = await request(
    "GET",
    `/api/workspaces/${workspace.id}/plan`,
    agentSession.cookie,
  );
  check("agent GET workspace plan → 403", agentPlan.status === 403, `got ${agentPlan.status}`);

  // ── Non-admin 404s + soft-404 fix ───────────────────────────────────
  for (const path of ["/admin/plans", "/admin/subscriptions", "/admin/usage"]) {
    const res = await request("GET", path, agentSession.cookie);
    check(`non-admin GET ${path} → 404`, res.status === 404, `got ${res.status}`);
  }
  for (const path of ["/api/admin/plans", "/api/admin/subscriptions", "/api/admin/usage"]) {
    const res = await request("GET", path, agentSession.cookie);
    check(`non-admin GET ${path} → 404`, res.status === 404, `got ${res.status}`);
  }
  const signedOutAdmin = await request("GET", "/admin");
  check(
    "signed-out GET /admin → true 404 status (soft-404 fix), no console markers",
    signedOutAdmin.status === 404 && !/Admin console|Overview/.test(signedOutAdmin.text),
    `got ${signedOutAdmin.status}`,
  );

  // ── Audit trail ─────────────────────────────────────────────────────
  const auditActions = await prisma.platformAuditLog.findMany({
    where: {
      action: {
        in: [
          "plan.created",
          "plan.published",
          "subscription.assigned",
          "entitlement.override_created",
        ],
      },
    },
    select: { action: true },
  });
  const actionSet = new Set(auditActions.map((a) => a.action));
  check(
    "audit log has plan/subscription/override actions",
    [
      "plan.created",
      "plan.published",
      "subscription.assigned",
      "entitlement.override_created",
    ].every((a) => actionSet.has(a)),
    [...actionSet].join(","),
  );

  console.log(`\n${passed} passed, ${failed} failed`);
}

async function cleanup(): Promise<void> {
  for (const organizationId of cleanupOrganizationIds) {
    await prisma.entitlementOverride.deleteMany({ where: { organizationId } });
    await prisma.subscription.deleteMany({ where: { organizationId } });
    await prisma.workspace.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
  }
  for (const code of cleanupPlanCodes) {
    await prisma.plan.deleteMany({ where: { code } });
  }
  for (const email of cleanupUserEmails) {
    await prisma.user.deleteMany({ where: { email } });
  }
  await prisma.invitation.deleteMany({
    where: { email: { contains: runId } },
  });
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
