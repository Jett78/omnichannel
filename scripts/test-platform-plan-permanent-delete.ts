/* eslint-disable @typescript-eslint/no-explicit-any -- probe script: untyped JSON responses */
/**
 * Plan permanent-delete probe — runs against a RUNNING local server
 * plus the local database (seeded superadmin + launch plans).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-plan-permanent-delete.ts (terminal 2)
 *
 * Proves: wrong password → 403 nothing deleted; correct password
 * removes plan + subscriptions, org becomes no-plan (defaults),
 * audit plan.deleted_permanently with counts; zero-history plan
 * permanent-deletes; signed-out → 404.
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_PLANS_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);
const ADMIN_PASSWORD = process.env.SUPERADMIN_PASSWORD ?? "Superadmin@123";

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ?? "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

let passed = 0;
let failed = 0;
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

async function request(method: string, path: string, cookie?: string, body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      origin: BASE,
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* html */
  }
  return { status: res.status, json, text };
}

async function main() {
  const superadmin = await signIn(
    process.env.SUPERADMIN_EMAIL ?? "superadmin@gmail.com",
    ADMIN_PASSWORD,
  );
  check("superadmin sign-in → 200", superadmin.status === 200, `got ${superadmin.status}`);
  const cookie = superadmin.cookie;

  // Plan with a subscriber.
  const created = await request("POST", "/api/admin/plans", cookie, {
    name: `Perm Delete Probe ${runId}`,
  });
  const planId = created.json?.plan?.id as string;
  check("create probe plan → 201", created.status === 201 && Boolean(planId));
  await request("PATCH", `/api/admin/plans/${planId}`, cookie, {
    entitlements: { "members.max": 7 },
  });
  await request("POST", `/api/admin/plans/${planId}/status`, cookie, { status: "PUBLISHED" });
  const orgRes = await request("POST", "/api/admin/organizations", cookie, {
    name: `Perm Delete Org ${runId}`,
  });
  const organization = orgRes.json?.organization;
  const assigned = await request("POST", "/api/admin/subscriptions", cookie, {
    organizationId: organization.id,
    planId,
    billingInterval: "YEAR",
  });
  check("assign probe plan", [200, 201].includes(assigned.status), `got ${assigned.status}`);

  // Counts in list payload for the dialog.
  const plansRes = await request("GET", "/api/admin/plans", cookie);
  const row = (plansRes.json?.plans ?? []).find((p: any) => p.id === planId);
  check(
    "list counts: 1 subscription, 1 org, prices/entitlements > 0",
    row?.totalSubscriptionCount === 1 &&
      row?.affectedOrganizationCount === 1 &&
      row?.priceCount > 0 &&
      row?.entitlementCount > 0,
    JSON.stringify(row),
  );

  // Wrong password → 403, nothing deleted.
  const wrong = await request("POST", `/api/admin/plans/${planId}/permanent`, cookie, {
    password: "wrong-password",
  });
  check("wrong password → 403", wrong.status === 403, `got ${wrong.status}`);
  check(
    "plan + subscription survive wrong password",
    (await prisma.plan.count({ where: { id: planId } })) === 1 &&
      (await prisma.subscription.count({ where: { planId } })) === 1,
  );

  // Correct password → plan + subscriptions gone, org no-plan.
  const done = await request("POST", `/api/admin/plans/${planId}/permanent`, cookie, {
    password: ADMIN_PASSWORD,
  });
  check(
    "permanent delete → 200 with counts",
    done.status === 200 &&
      done.json?.deleted === true &&
      done.json?.counts?.subscriptions === 1 &&
      done.json?.counts?.organizations === 1,
    JSON.stringify(done.json),
  );
  check(
    "plan/prices/entitlements/subscriptions gone in DB",
    (await prisma.plan.count({ where: { id: planId } })) === 0 &&
      (await prisma.planPrice.count({ where: { planId } })) === 0 &&
      (await prisma.planEntitlement.count({ where: { planId } })) === 0 &&
      (await prisma.subscription.count({ where: { planId } })) === 0,
  );
  const usage = await request("GET", "/api/admin/usage?pageSize=100", cookie);
  const usageRow = (usage.json?.items ?? []).find(
    (r: any) => r.organization?.id === organization.id,
  );
  check(
    "org becomes no-plan (no subscription, defaults not plan value)",
    usageRow != null &&
      !usageRow.subscription &&
      usageRow.effective?.values?.["members.max"] !== 7,
    JSON.stringify(usageRow?.effective?.values?.["members.max"]),
  );
  const audit = await prisma.platformAuditLog.findFirst({
    where: { action: "plan.deleted_permanently", targetId: planId },
    orderBy: { createdAt: "desc" },
  });
  check(
    "audit plan.deleted_permanently with counts",
    (audit?.metadata as any)?.counts?.subscriptions === 1 &&
      (audit?.metadata as any)?.counts?.organizations === 1,
    JSON.stringify(audit?.metadata),
  );

  // Zero-history plan permanent-deletes too.
  const temp = await request("POST", "/api/admin/plans", cookie, {
    name: `Perm Temp ${runId}`,
  });
  const tempId = temp.json?.plan?.id as string;
  const tempDone = await request("POST", `/api/admin/plans/${tempId}/permanent`, cookie, {
    password: ADMIN_PASSWORD,
  });
  check(
    "zero-history permanent delete → 200, row gone",
    tempDone.status === 200 &&
      tempDone.json?.counts?.subscriptions === 0 &&
      (await prisma.plan.count({ where: { id: tempId } })) === 0,
  );

  // Guards.
  const anon = await request("POST", `/api/admin/plans/${tempId}/permanent`, undefined, {
    password: ADMIN_PASSWORD,
  });
  check("signed-out permanent delete → 404", anon.status === 404, `got ${anon.status}`);
  const missing = await request("POST", `/api/admin/plans/${tempId}/permanent`, cookie, {
    password: ADMIN_PASSWORD,
  });
  check("already-deleted plan → 404", missing.status === 404, `got ${missing.status}`);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
