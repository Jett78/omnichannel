/* eslint-disable @typescript-eslint/no-explicit-any -- probe script: untyped JSON responses */
/**
 * Workspace/seat plan-limit probe (Jeet 2026-12-15: "in test plan if
 * workspace limit is 3 then when going to create check those too").
 * Runs against a RUNNING local server + seeded local DB.
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-workspace-limits.ts (terminal 2)
 *
 * Proves:
 *  - Test Plan workspaces.max=3, HARD: admin creates 3, 4th → 403
 *    PLAN_LIMIT_EXCEEDED naming plan + limit + usage;
 *  - customer POST /api/workspaces stays admin-only 403;
 *  - override workspaces.max=5 allows 4th+5th, 6th blocked;
 *  - seat bypass closed: workspace with a NEW owner consumes a
 *    members.max seat; owner transfer to a new user likewise;
 *  - SHADOW allows past both limits; no-plan org never blocks;
 *  - onboard with a workspaces.max=0 / members.max=0 plan → 403
 *    before anything is created;
 *  - organizations list carries workspaceLimit + enforcementMode.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_WORKSPACE_LIMITS_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);
const PASSWORD = "probe-password-123";

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

let passed = 0;
let failed = 0;
const cleanupUserEmails: string[] = [];
const cleanupOrganizationIds: string[] = [];
const cleanupPlanIds: string[] = [];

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
  await sleep(1200);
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

async function makeUser(label: string) {
  const email = `wslimit-${label}-${runId}@test.local`;
  cleanupUserEmails.push(email);
  const user = await prisma.user.create({
    data: { name: `WS Limit ${label}`, email, emailVerified: true },
  });
  await prisma.account.create({
    data: {
      userId: user.id,
      accountId: user.id,
      providerId: "credential",
      password: await hashPassword(PASSWORD),
    },
  });
  return { ...user, email };
}

async function makePlan(
  cookie: string,
  starterId: string,
  name: string,
  entitlements: Record<string, number>,
) {
  const created = await request("POST", "/api/admin/plans", cookie, {
    name,
    cloneFromPlanId: starterId,
  });
  const planId = created.json?.plan?.id as string;
  if (!planId) throw new Error(`plan create failed: ${created.status} ${created.text}`);
  cleanupPlanIds.push(planId);
  const edited = await request("PATCH", `/api/admin/plans/${planId}`, cookie, {
    entitlements,
  });
  if (edited.status !== 200) throw new Error(`plan edit failed: ${edited.status}`);
  const published = await request("POST", `/api/admin/plans/${planId}/status`, cookie, {
    status: "PUBLISHED",
  });
  if (published.json?.plan?.status !== "PUBLISHED") {
    throw new Error(`plan publish failed: ${published.status}`);
  }
  return planId;
}

async function main(): Promise<void> {
  console.log(`Workspace limits probe (run ${runId}) against ${BASE}\n`);

  const superadmin = await signIn("superadmin@gmail.com", "Superadmin@123");
  check("superadmin sign-in → 200", superadmin.status === 200, `got ${superadmin.status}`);

  const plansRes = await request("GET", "/api/admin/plans", superadmin.cookie);
  const starter = (plansRes.json?.plans ?? []).find(
    (p: any) => p.code === "starter" && p.version === 1,
  );
  check("starter plan exists", Boolean(starter?.id));

  // Test Plan: 3 workspaces, 2 seats.
  const testPlanId = await makePlan(superadmin.cookie, starter.id, `Test Plan ${runId}`, {
    "workspaces.max": 3,
    "members.max": 2,
  });

  const orgRes = await request("POST", "/api/admin/organizations", superadmin.cookie, {
    name: `WS Limit Org ${runId}`,
  });
  const organization = orgRes.json?.organization;
  if (!organization?.id) throw new Error(`org create failed: ${orgRes.status}`);
  cleanupOrganizationIds.push(organization.id);

  const owner = await makeUser("owner");
  const assign = await request("POST", "/api/admin/subscriptions", superadmin.cookie, {
    organizationId: organization.id,
    planId: testPlanId,
    billingInterval: "YEAR",
  });
  const subscription = assign.json?.subscription;
  check(
    "assign Test Plan → ACTIVE HARD",
    assign.status === 201 && subscription?.enforcementMode === "HARD",
    `got ${assign.status}`,
  );

  const createWs = (name: string, ownerUserId: string) =>
    request(
      "POST",
      `/api/admin/organizations/${organization.id}/workspaces`,
      superadmin.cookie,
      { name, ownerUserId },
    );

  const ws1 = await createWs(`WS1 ${runId}`, owner.id);
  const ws2 = await createWs(`WS2 ${runId}`, owner.id);
  const ws3 = await createWs(`WS3 ${runId}`, owner.id);
  check(
    "admin creates workspaces 1-3 within limit → 201",
    [ws1, ws2, ws3].every((r) => r.status === 201),
    `got ${[ws1, ws2, ws3].map((r) => r.status).join(",")}`,
  );

  const ws4 = await createWs(`WS4 ${runId}`, owner.id);
  check(
    "4th workspace HARD → 403 PLAN_LIMIT_EXCEEDED naming plan/limit/usage",
    ws4.status === 403 &&
      ws4.json?.error?.code === "PLAN_LIMIT_EXCEEDED" &&
      String(ws4.json?.error?.message).includes(`Test Plan ${runId}`) &&
      String(ws4.json?.error?.message).includes("3 workspaces") &&
      String(ws4.json?.error?.message).includes("3 are in use"),
    `got ${ws4.status}: ${ws4.text.slice(0, 240)}`,
  );

  // Customer path: workspace creation is provisioning-only.
  const ownerSession = await signIn(owner.email, PASSWORD);
  const customerCreate = await request("POST", "/api/workspaces", ownerSession.cookie, {
    name: `Customer WS ${runId}`,
  });
  check(
    "customer POST /api/workspaces → 403 admin-only (no self-serve bypass)",
    customerCreate.status === 403,
    `got ${customerCreate.status}`,
  );

  // Org list payload drives the Add-workspace UI state.
  const list = await request(
    "GET",
    `/api/admin/organizations?search=${encodeURIComponent(`WS Limit Org ${runId}`)}`,
    superadmin.cookie,
  );
  const row = (list.json?.items ?? []).find((o: any) => o.id === organization.id);
  check(
    "organizations list carries workspaceLimit=3 + HARD + count=3",
    row?.workspaceLimit === 3 &&
      row?.enforcementMode === "HARD" &&
      row?.workspaceCount === 3,
    JSON.stringify({
      limit: row?.workspaceLimit,
      mode: row?.enforcementMode,
      count: row?.workspaceCount,
    }),
  );

  // Override raises the cap.
  const override = await request("POST", "/api/admin/overrides", superadmin.cookie, {
    organizationId: organization.id,
    key: "workspaces.max",
    value: 5,
    reason: "Probe: raise workspace limit",
  });
  check("override workspaces.max=5 → 201", override.status === 201, `got ${override.status}`);
  const ws4b = await createWs(`WS4 ${runId}`, owner.id);
  const ws5 = await createWs(`WS5 ${runId}`, owner.id);
  const ws6 = await createWs(`WS6 ${runId}`, owner.id);
  check(
    "override allows 4th+5th, 6th blocked",
    ws4b.status === 201 && ws5.status === 201 && ws6.status === 403,
    `got ${ws4b.status},${ws5.status},${ws6.status}`,
  );

  // Seat bypass: new owner consumes a seat (members.max=2, owner=1).
  await request("POST", "/api/admin/overrides", superadmin.cookie, {
    organizationId: organization.id,
    key: "workspaces.max",
    value: 10,
    reason: "Probe: workspace room for seat test",
  });
  const owner2 = await makeUser("owner2");
  const owner3 = await makeUser("owner3");
  const wsSeat2 = await createWs(`WS Seat2 ${runId}`, owner2.id);
  check(
    "workspace with new owner takes seat 2/2 → 201",
    wsSeat2.status === 201,
    `got ${wsSeat2.status}: ${wsSeat2.text.slice(0, 200)}`,
  );
  const wsSeat3 = await createWs(`WS Seat3 ${runId}`, owner3.id);
  check(
    "workspace with another new owner beyond seats → 403 PLAN_LIMIT_EXCEEDED",
    wsSeat3.status === 403 &&
      wsSeat3.json?.error?.code === "PLAN_LIMIT_EXCEEDED" &&
      String(wsSeat3.json?.error?.message).includes("team members"),
    `got ${wsSeat3.status}: ${wsSeat3.text.slice(0, 240)}`,
  );

  // Owner transfer to a user new to the org is also a seat.
  const transferBlocked = await request(
    "PATCH",
    `/api/admin/workspaces/${ws1.json?.workspace?.id}`,
    superadmin.cookie,
    { ownerUserId: owner3.id },
  );
  check(
    "owner transfer to new user beyond seats → 403",
    transferBlocked.status === 403 &&
      transferBlocked.json?.error?.code === "PLAN_LIMIT_EXCEEDED",
    `got ${transferBlocked.status}: ${transferBlocked.text.slice(0, 240)}`,
  );
  const transferOk = await request(
    "PATCH",
    `/api/admin/workspaces/${ws1.json?.workspace?.id}`,
    superadmin.cookie,
    { ownerUserId: owner2.id },
  );
  check(
    "owner transfer to existing org member → 200 (no new seat)",
    transferOk.status === 200,
    `got ${transferOk.status}: ${transferOk.text.slice(0, 200)}`,
  );

  // SHADOW: nothing blocks.
  await request("PATCH", `/api/admin/subscriptions/${subscription.id}`, superadmin.cookie, {
    enforcementMode: "SHADOW",
  });
  const wsShadow = await createWs(`WS Shadow ${runId}`, owner3.id);
  check(
    "SHADOW workspace past limits → 201 (log only)",
    wsShadow.status === 201,
    `got ${wsShadow.status}`,
  );

  // No plan: never blocks.
  const noPlanOrgRes = await request("POST", "/api/admin/organizations", superadmin.cookie, {
    name: `WS Limit NoPlan ${runId}`,
  });
  const noPlanOrg = noPlanOrgRes.json?.organization;
  cleanupOrganizationIds.push(noPlanOrg.id);
  let noPlanOk = true;
  for (let i = 1; i <= 4; i += 1) {
    const res = await request(
      "POST",
      `/api/admin/organizations/${noPlanOrg.id}/workspaces`,
      superadmin.cookie,
      { name: `NoPlan WS${i} ${runId}`, ownerUserId: owner.id },
    );
    if (res.status !== 201) noPlanOk = false;
  }
  check("no-plan org creates 4 workspaces → all 201", noPlanOk);

  // Onboard with a plan that allows no workspace / no seat: rejected
  // before anything is created.
  for (const [label, entitlements] of [
    ["ZeroWS", { "workspaces.max": 0 }],
    ["ZeroSeat", { "members.max": 0 }],
  ] as const) {
    const zeroPlanId = await makePlan(
      superadmin.cookie,
      starter.id,
      `${label} Plan ${runId}`,
      entitlements,
    );
    const orgName = `${label} Co ${runId}`;
    const onboard = await request(
      "POST",
      "/api/admin/organizations/onboard",
      superadmin.cookie,
      {
        organizationName: orgName,
        ownerName: "Zero Owner",
        ownerEmail: `wslimit-${label.toLowerCase()}-${runId}@test.local`,
        workspaceName: orgName,
        planId: zeroPlanId,
        billingInterval: "YEAR",
      },
    );
    const createdOrgs = await prisma.organization.count({ where: { name: orgName } });
    check(
      `onboard with ${label} plan → 403 PLAN_LIMIT_EXCEEDED, nothing created`,
      onboard.status === 403 &&
        onboard.json?.error?.code === "PLAN_LIMIT_EXCEEDED" &&
        createdOrgs === 0,
      `got ${onboard.status} orgs=${createdOrgs}: ${onboard.text.slice(0, 240)}`,
    );
  }

  console.log(`\n${passed} passed, ${failed} failed`);
}

async function cleanup(): Promise<void> {
  for (const organizationId of cleanupOrganizationIds) {
    await prisma.entitlementOverride.deleteMany({ where: { organizationId } });
    await prisma.subscription.deleteMany({ where: { organizationId } });
    await prisma.workspace.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
  }
  for (const planId of cleanupPlanIds) {
    await prisma.plan.deleteMany({ where: { id: planId } });
  }
  for (const email of cleanupUserEmails) {
    await prisma.user.deleteMany({ where: { email } });
  }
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
