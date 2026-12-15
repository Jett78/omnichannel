/**
 * One-form onboarding probe — runs against a RUNNING local server
 * plus the local database (seeded: superadmin@gmail.com exists).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-onboard.ts    (terminal 2)
 *
 * Base URL override: PLATFORM_ONBOARD_TEST_BASE_URL
 *
 * Proves POST /api/admin/organizations/onboard end to end over HTTP:
 *  - happy path creates organization + owner account + workspace with
 *    OWNER membership, and the new organization lists first;
 *  - an existing owner email is reused (no new account, no email);
 *  - invalid input is rejected with 400 and creates nothing;
 *  - signed-out callers get 404.
 *
 * Probe rows use unique names/emails per run and are cleaned up.
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_ONBOARD_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ?? "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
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

async function main(): Promise<void> {
  console.log(`Platform onboard probe (run ${runId}) against ${BASE}\n`);

  await sleep(1200); // stay under Better Auth's sign-in rate limiter
  const signInRes = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({
      email: process.env.SUPERADMIN_EMAIL ?? "superadmin@gmail.com",
      password: process.env.SUPERADMIN_PASSWORD ?? "Superadmin@123",
    }),
  });
  const cookie = signInRes.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  check("seeded superadmin signs in", signInRes.status === 200, `status ${signInRes.status}`);

  // ── Signed-out caller ─────────────────────────────────────────────
  const anon = await request("POST", "/api/admin/organizations/onboard", undefined, {
    organizationName: `Anon Org ${runId}`,
    ownerName: "Anon Owner",
    ownerEmail: `anon-${runId}@probe.local`,
    workspaceName: `Anon Org ${runId}`,
  });
  check("signed-out onboard is 404", anon.status === 404, `status ${anon.status}`);

  // ── Happy path ────────────────────────────────────────────────────
  const ownerEmail = `onboard-owner-${runId}@probe.local`;
  cleanupUserEmails.push(ownerEmail);
  const happy = await request("POST", "/api/admin/organizations/onboard", cookie, {
    organizationName: `Onboard Co ${runId}`,
    ownerName: "Onboard Owner",
    ownerEmail,
    workspaceName: `Onboard Co ${runId}`,
  });
  check("happy path returns 201", happy.status === 201, `status ${happy.status}`);
  const organization = happy.json?.organization as { id?: string; name?: string } | undefined;
  const owner = happy.json?.owner as
    | { id?: string; email?: string; created?: boolean; emailSent?: boolean | null }
    | undefined;
  const workspace = happy.json?.workspace as { id?: string; name?: string } | undefined;
  if (organization?.id) cleanupOrganizationIds.push(organization.id);
  check("response names the organization", organization?.name === `Onboard Co ${runId}`);
  check("owner account was created", owner?.created === true && owner?.email === ownerEmail);
  check(
    "set-password email outcome reported",
    owner?.emailSent === true || owner?.emailSent === false,
    `emailSent=${String(owner?.emailSent)}`,
  );
  check("workspace created", Boolean(workspace?.id));

  const membership = workspace?.id
    ? await prisma.workspaceMember.findFirst({
        where: { workspaceId: workspace.id },
        select: { role: true, user: { select: { email: true } } },
      })
    : null;
  check(
    "owner holds OWNER membership",
    membership?.role === "OWNER" && membership?.user.email === ownerEmail,
  );

  const list = await request("GET", "/api/admin/organizations?pageSize=100", cookie);
  const organizations = (list.json?.items ?? []) as { id: string }[];
  check(
    "new organization lists first (newest on top)",
    organizations[0]?.id === organization?.id,
  );

  // ── Existing-email reuse ──────────────────────────────────────────
  const reuse = await request("POST", "/api/admin/organizations/onboard", cookie, {
    organizationName: `Reuse Co ${runId}`,
    ownerName: "Ignored Name",
    ownerEmail,
    workspaceName: `Reuse Co ${runId}`,
  });
  check("existing-email onboard returns 201", reuse.status === 201, `status ${reuse.status}`);
  const reuseOrg = reuse.json?.organization as { id?: string } | undefined;
  const reuseOwner = reuse.json?.owner as
    | { id?: string; created?: boolean; emailSent?: boolean | null }
    | undefined;
  if (reuseOrg?.id) cleanupOrganizationIds.push(reuseOrg.id);
  // The reused account never set a password, so onboard sends it a
  // set-password link (emailSent true/false by SMTP reachability).
  check(
    "existing account reused, set-password email sent (no password yet)",
    reuseOwner?.created === false &&
      (reuseOwner?.emailSent === true || reuseOwner?.emailSent === false) &&
      reuseOwner?.id === owner?.id,
  );
  const userCount = await prisma.user.count({ where: { email: ownerEmail } });
  check("still exactly one account for the email", userCount === 1, `count ${userCount}`);

  // ── Onboard with plan + custom paid duration ──────────────────────
  const plansRes = await request("GET", "/api/admin/plans", cookie);
  const starter = (
    (plansRes.json?.plans ?? []) as { id: string; code: string; status: string }[]
  ).find((p) => p.code === "starter" && p.status === "PUBLISHED");
  const fiveMonths = new Date();
  fiveMonths.setMonth(fiveMonths.getMonth() + 5);
  const planOwnerEmail = `onboard-plan-owner-${runId}@probe.local`;
  cleanupUserEmails.push(planOwnerEmail);
  const withPlan = await request("POST", "/api/admin/organizations/onboard", cookie, {
    organizationName: `Plan Co ${runId}`,
    ownerName: "Plan Owner",
    ownerEmail: planOwnerEmail,
    workspaceName: `Plan Co ${runId}`,
    planId: starter?.id,
    billingInterval: "MONTH",
    currentPeriodEnd: fiveMonths.toISOString(),
  });
  check("onboard with plan returns 201", withPlan.status === 201, `status ${withPlan.status}`);
  const planOrg = withPlan.json?.organization as { id?: string } | undefined;
  if (planOrg?.id) cleanupOrganizationIds.push(planOrg.id);
  const planSub = withPlan.json?.subscription as
    | { planName?: string; currentPeriodEnd?: string }
    | null
    | undefined;
  check(
    "onboard assigns plan with 5-month expiry",
    planSub?.planName === "Starter" &&
      Boolean(planSub?.currentPeriodEnd) &&
      Math.abs(new Date(planSub!.currentPeriodEnd!).getTime() - fiveMonths.getTime()) < 60_000,
    `plan=${planSub?.planName} end=${planSub?.currentPeriodEnd}`,
  );
  const badPlan = await request("POST", "/api/admin/organizations/onboard", cookie, {
    organizationName: `Bad Plan Co ${runId}`,
    ownerName: "Bad Plan Owner",
    ownerEmail: `onboard-badplan-${runId}@probe.local`,
    workspaceName: `Bad Plan Co ${runId}`,
    planId: "plan_does_not_exist",
    billingInterval: "MONTH",
    currentPeriodEnd: fiveMonths.toISOString(),
  });
  check("onboard with unknown plan rejected", badPlan.status >= 400, `status ${badPlan.status}`);
  const badPlanOrg = await prisma.organization.findFirst({
    where: { name: `Bad Plan Co ${runId}` },
  });
  check("unknown-plan onboard created nothing", badPlanOrg === null);

  // ── Validation failure ────────────────────────────────────────────
  const invalid = await request("POST", "/api/admin/organizations/onboard", cookie, {
    organizationName: "X",
    ownerName: "Valid Name",
    ownerEmail: "not-an-email",
    workspaceName: "Valid Workspace",
  });
  check("invalid input is 400", invalid.status === 400, `status ${invalid.status}`);
  const strayOrg = await prisma.organization.findFirst({ where: { name: "X" } });
  check("validation failure created nothing", strayOrg === null);

  // ── Audit ─────────────────────────────────────────────────────────
  const audit = organization?.id
    ? await prisma.platformAuditLog.findFirst({
        where: { action: "customer.onboarded", targetId: organization.id },
      })
    : null;
  check("customer.onboarded audit row written", audit !== null);
}

main()
  .catch((error) => {
    failed += 1;
    console.error(error);
  })
  .finally(async () => {
    // Clean up probe rows (workspaces cascade from organizations;
    // memberships cascade from workspaces/users).
    for (const id of cleanupOrganizationIds) {
      await prisma.subscription.deleteMany({ where: { organizationId: id } }).catch(() => null);
      await prisma.workspace.deleteMany({ where: { organizationId: id } }).catch(() => null);
      await prisma.organization.delete({ where: { id } }).catch(() => null);
    }
    await prisma.user
      .deleteMany({ where: { email: { in: cleanupUserEmails } } })
      .catch(() => null);
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
