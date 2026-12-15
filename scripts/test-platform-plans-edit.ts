/* eslint-disable @typescript-eslint/no-explicit-any -- probe script: untyped JSON responses */
/**
 * Plan edit/delete probe — runs against a RUNNING local server plus
 * the local database (seeded: superadmin@gmail.com + launch plans).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-plans-edit.ts (terminal 2)
 *
 * Proves: edit published plan price+entitlement reflected in
 * effective entitlements; delete zero-history plan hard-deletes;
 * delete in-use plan archives (assignment rejected, existing
 * subscription still resolves, unarchive works); Internal plan
 * protected from archive/delete; non-admin 404.
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_PLANS_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);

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
    process.env.SUPERADMIN_PASSWORD ?? "Superadmin@123",
  );
  check("superadmin sign-in → 200", superadmin.status === 200, `got ${superadmin.status}`);
  const cookie = superadmin.cookie;

  const plansRes = await request("GET", "/api/admin/plans", cookie);
  const plans: any[] = plansRes.json?.plans ?? plansRes.json ?? [];
  const internal = plans.find((p) => p.code === "internal");
  check("launch plans listed incl. Internal", Boolean(internal));

  // ── Create + publish a probe plan, assign to a probe org ──────────
  const code = `edit-probe-${runId}`;
  const created = await request("POST", "/api/admin/plans", cookie, {
    code: "client-sent-code-ignored",
    name: `Edit Probe ${runId}`,
  });
  const planId = created.json?.plan?.id as string;
  check(
    "create draft plan → 201, code derived from name, client code ignored",
    created.status === 201 && Boolean(planId) && created.json?.plan?.code === code,
    `got ${created.status} code=${created.json?.plan?.code}`,
  );
  // Duplicate name (no clone) dedupes code with -2 suffix.
  const duplicate = await request("POST", "/api/admin/plans", cookie, {
    name: `Edit Probe ${runId}`,
  });
  check(
    "duplicate plan name → code deduped -2",
    duplicate.status === 201 && duplicate.json?.plan?.code === `${code}-2`,
    `got ${duplicate.status} code=${duplicate.json?.plan?.code}`,
  );
  if (duplicate.json?.plan?.id) {
    await request("DELETE", `/api/admin/plans/${duplicate.json.plan.id}`, cookie);
  }
  await request("PATCH", `/api/admin/plans/${planId}`, cookie, {
    prices: [
      { interval: "YEAR", amount: 10000 },
      { interval: "MONTH", amount: 1000 },
    ],
    entitlements: { "members.max": 2, "webhooks.enabled": false },
  });
  const published = await request("POST", `/api/admin/plans/${planId}/status`, cookie, {
    status: "PUBLISHED",
  });
  check("publish probe plan", published.json?.plan?.status === "PUBLISHED");

  const orgRes = await request("POST", "/api/admin/organizations", cookie, {
    name: `Edit Probe Org ${runId}`,
  });
  const organization = orgRes.json?.organization;
  check("create organization → 201", orgRes.status === 201 && Boolean(organization?.id));

  const assigned = await request("POST", "/api/admin/subscriptions", cookie, {
    organizationId: organization.id,
    planId,
    billingInterval: "YEAR",
  });
  check(
    "assign probe plan → 201/200",
    [200, 201].includes(assigned.status),
    `got ${assigned.status}`,
  );

  // ── Edit published plan: entitlement applies immediately ──────────
  const edited = await request("PATCH", `/api/admin/plans/${planId}`, cookie, {
    name: "Edit Probe Renamed",
    prices: [{ interval: "YEAR", amount: 12000, compareAtAmount: 15000 }],
    entitlements: { "members.max": 5, "webhooks.enabled": true },
  });
  check("edit published plan → 200", edited.status === 200, `got ${edited.status}`);
  const renamedRow = await prisma.plan.findUnique({ where: { id: planId } });
  check(
    "rename derives new code from name",
    Boolean(renamedRow?.code.startsWith("edit-probe-renamed")),
    `code=${renamedRow?.code}`,
  );

  const usage = await request("GET", "/api/admin/usage?pageSize=100", cookie);
  const rows: any[] = usage.json?.items ?? [];
  const row = rows.find((r) => r.organization?.id === organization.id);
  check(
    "effective entitlements reflect edit (members.max 5, webhooks on)",
    row?.effective?.values?.["members.max"] === 5 &&
      row?.effective?.values?.["webhooks.enabled"] === true,
    JSON.stringify(row?.effective?.values?.["members.max"]),
  );

  const audit = await prisma.platformAuditLog.findFirst({
    where: { action: "plan.updated", targetId: planId },
    orderBy: { createdAt: "desc" },
  });
  const changed = (audit?.metadata as any)?.changed ?? [];
  check(
    "audit plan.updated lists changed fields",
    changed.includes("price.YEAR") && changed.includes("entitlement.members.max"),
    JSON.stringify(changed),
  );

  // ── Delete in-use plan → archives, existing sub still resolves ────
  const deleted = await request("DELETE", `/api/admin/plans/${planId}`, cookie);
  check(
    "delete in-use plan → archived, not deleted",
    deleted.status === 200 && deleted.json?.archived === true && deleted.json?.deleted === false,
    JSON.stringify(deleted.json),
  );
  const planRow = await prisma.plan.findUnique({ where: { id: planId } });
  check("plan row archived in DB", planRow?.status === "ARCHIVED");

  const reassign = await request("POST", "/api/admin/subscriptions", cookie, {
    organizationId: organization.id,
    planId,
    billingInterval: "YEAR",
  });
  check("assign archived plan rejected → 400", reassign.status === 400, `got ${reassign.status}`);

  const usageAfter = await request("GET", "/api/admin/usage?pageSize=100", cookie);
  const rowsAfter: any[] =
    usageAfter.json?.items ?? [];
  const rowAfter = rowsAfter.find((r) => r.organization?.id === organization.id);
  check(
    "existing subscription still resolves on archived plan",
    rowAfter?.effective?.values?.["members.max"] === 5,
  );

  // ── Unarchive ──────────────────────────────────────────────────────
  const unarchived = await request("POST", `/api/admin/plans/${planId}/status`, cookie, {
    status: "PUBLISHED",
  });
  check("unarchive → PUBLISHED", unarchived.json?.plan?.status === "PUBLISHED");

  // ── Delete zero-history plan → hard delete ─────────────────────────
  const temp = await request("POST", "/api/admin/plans", cookie, {
    name: `Temp Plan ${runId}`,
  });
  const tempId = temp.json?.plan?.id as string;
  const tempDeleted = await request("DELETE", `/api/admin/plans/${tempId}`, cookie);
  check(
    "delete zero-history plan → hard deleted",
    tempDeleted.json?.deleted === true && tempDeleted.json?.archived === false,
    JSON.stringify(tempDeleted.json),
  );
  const tempRow = await prisma.plan.findUnique({ where: { id: tempId } });
  check("temp plan row gone", tempRow === null);

  // ── Internal protection ────────────────────────────────────────────
  const internalDelete = await request("DELETE", `/api/admin/plans/${internal.id}`, cookie);
  check(
    "delete Internal rejected → 400",
    internalDelete.status === 400,
    `got ${internalDelete.status}`,
  );
  const internalArchive = await request("POST", `/api/admin/plans/${internal.id}/status`, cookie, {
    status: "ARCHIVED",
  });
  check(
    "archive Internal rejected → 400",
    internalArchive.status === 400,
    `got ${internalArchive.status}`,
  );

  // ── Non-admin guard ────────────────────────────────────────────────
  const anonDelete = await request("DELETE", `/api/admin/plans/${planId}`);
  check("signed-out DELETE plan → 404", anonDelete.status === 404, `got ${anonDelete.status}`);
  const anonPatch = await request("PATCH", `/api/admin/plans/${planId}`, undefined, {
    name: "Hacked",
  });
  check("signed-out PATCH plan → 404", anonPatch.status === 404, `got ${anonPatch.status}`);

  // ── Cleanup: archive probe plan again, cancel subscription ────────
  await prisma.subscription.updateMany({
    where: { organizationId: organization.id },
    data: { status: "CANCELLED" },
  });
  await request("DELETE", `/api/admin/plans/${planId}`, cookie);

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
