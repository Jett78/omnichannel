/* eslint-disable @typescript-eslint/no-explicit-any -- probe script: untyped JSON responses */
/**
 * Admin lists server-pagination probe — Organizations, Workspaces,
 * Subscriptions, Usage + organization picker, against a RUNNING
 * local server plus the local database (seeded: superadmin, plans).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-admin-lists-pagination.ts
 *
 * Seeds 25 alive organizations (1 workspace each; 10 Starter ACTIVE,
 * 5 Pro TRIALING, 10 no plan) + 3 soft-deleted, then proves every
 * list pages/searches/filters on the server with consistent totals,
 * page 2 holds the remainder with no overlap, the picker caps at
 * 10, and the subscription detail page renders for one org.
 * Fixtures are cleaned up afterwards.
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_LISTS_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);
const PREFIX = `ListProbe ${runId}`;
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

function check(name: string, condition: boolean, detail?: string) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function request(
  method: string,
  path: string,
  cookie?: string,
  body?: unknown,
): Promise<{ status: number; json: any; text: string }> {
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
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // HTML page — json stays null
  }
  return { status: res.status, json, text };
}

async function signIn(email: string, password: string) {
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, password }),
    redirect: "manual",
  });
  const cookie = (res.headers.get("set-cookie") ?? "")
    .split(/,(?=[^;]+?=)/)
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
  return { status: res.status, cookie };
}

const orgIds: string[] = [];

async function main() {
  const { status, cookie } = await signIn(SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD);
  check("superadmin signs in", status === 200 && cookie.length > 0, `status ${status}`);

  // ── Fixtures: 25 alive + 3 deleted organizations ──────────────────
  const base = Date.now() - 1000 * 60 * 60;
  for (let i = 0; i < 28; i += 1) {
    const deleted = i >= 25;
    const org = await prisma.organization.create({
      data: {
        name: `${PREFIX} Org ${String(i).padStart(2, "0")}`,
        slug: `listprobe-${runId}-${i}`,
        createdAt: new Date(base + i * 1000),
        ...(deleted
          ? { deletedAt: new Date(base + i * 1000), deletedByEmail: "probe@example.com" }
          : {}),
        workspaces: {
          create: {
            name: `${PREFIX} Workspace ${String(i).padStart(2, "0")}`,
            slug: `listprobe-ws-${runId}-${i}`,
            createdAt: new Date(base + i * 1000),
          },
        },
      },
    });
    orgIds.push(org.id);
    if (i < 10) {
      await prisma.subscription.create({
        data: { organizationId: org.id, planId: "plan_starter_v1", status: "ACTIVE" },
      });
    } else if (i < 15) {
      await prisma.subscription.create({
        data: { organizationId: org.id, planId: "plan_pro_v1", status: "TRIALING" },
      });
    }
  }
  const q = encodeURIComponent(PREFIX);

  // ── Organizations ─────────────────────────────────────────────────
  const orgs1 = await request("GET", `/api/admin/organizations?search=${q}&page=1`, cookie);
  check(
    "organizations page 1: 20 of 25, 2 pages",
    orgs1.json?.items?.length === 20 &&
      orgs1.json?.total === 25 &&
      orgs1.json?.totalPages === 2 &&
      orgs1.json?.pageSize === 20,
    JSON.stringify({ total: orgs1.json?.total, n: orgs1.json?.items?.length }),
  );
  check(
    "organizations newest first",
    orgs1.json?.items?.[0]?.name === `${PREFIX} Org 24`,
    orgs1.json?.items?.[0]?.name,
  );
  check(
    "organization row carries nested workspaces + plan badge fields",
    Array.isArray(orgs1.json?.items?.[0]?.workspaces) &&
      "planName" in (orgs1.json?.items?.[0] ?? {}),
  );
  const orgs2 = await request("GET", `/api/admin/organizations?search=${q}&page=2`, cookie);
  const page1Ids = new Set((orgs1.json?.items ?? []).map((o: any) => o.id));
  check(
    "organizations page 2: remaining 5, no overlap",
    orgs2.json?.items?.length === 5 &&
      (orgs2.json?.items ?? []).every((o: any) => !page1Ids.has(o.id)),
  );
  const orgsActive = await request(
    "GET",
    `/api/admin/organizations?search=${q}&status=ACTIVE`,
    cookie,
  );
  check("organizations status=ACTIVE → 10", orgsActive.json?.total === 10, `${orgsActive.json?.total}`);
  const orgsNoPlan = await request(
    "GET",
    `/api/admin/organizations?search=${q}&status=NO_PLAN`,
    cookie,
  );
  check("organizations status=NO_PLAN → 10", orgsNoPlan.json?.total === 10, `${orgsNoPlan.json?.total}`);
  const orgsPlan = await request(
    "GET",
    `/api/admin/organizations?search=${q}&plan=Starter`,
    cookie,
  );
  check("organizations plan=Starter → 10", orgsPlan.json?.total === 10, `${orgsPlan.json?.total}`);
  const orgsDeleted = await request(
    "GET",
    `/api/admin/organizations?search=${q}&status=DELETED`,
    cookie,
  );
  check(
    "organizations DELETED view → 3 with counts",
    orgsDeleted.json?.total === 3 &&
      orgsDeleted.json?.view === "deleted" &&
      orgsDeleted.json?.items?.[0]?.workspaceCount === 1 &&
      "channelCount" in (orgsDeleted.json?.items?.[0] ?? {}),
    JSON.stringify({ total: orgsDeleted.json?.total, view: orgsDeleted.json?.view }),
  );
  const orgsClamp = await request(
    "GET",
    `/api/admin/organizations?search=${q}&pageSize=500`,
    cookie,
  );
  check("organizations pageSize clamped to 100", orgsClamp.json?.pageSize === 100);
  const orgsEmpty = await request(
    "GET",
    `/api/admin/organizations?search=${q}-no-such-thing`,
    cookie,
  );
  check(
    "organizations empty search → 0 items, total 0",
    orgsEmpty.json?.total === 0 && orgsEmpty.json?.items?.length === 0,
  );

  // ── Workspaces ────────────────────────────────────────────────────
  const ws1 = await request("GET", `/api/admin/workspaces?search=${q}&page=1`, cookie);
  check(
    "workspaces page 1: 20 of 25 alive (deleted org hidden)",
    ws1.json?.items?.length === 20 && ws1.json?.total === 25,
    JSON.stringify({ total: ws1.json?.total, n: ws1.json?.items?.length }),
  );
  const ws2 = await request("GET", `/api/admin/workspaces?search=${q}&page=2`, cookie);
  check("workspaces page 2: remaining 5", ws2.json?.items?.length === 5);
  check(
    "workspaces ordered by organization name (grouping contiguous)",
    ws1.json?.items?.[0]?.organization?.name === `${PREFIX} Org 00`,
    ws1.json?.items?.[0]?.organization?.name,
  );

  // ── Subscriptions ─────────────────────────────────────────────────
  const subs1 = await request("GET", `/api/admin/subscriptions?search=${q}&page=1`, cookie);
  check(
    "subscriptions page 1: 20 of 25 with usage summary",
    subs1.json?.items?.length === 20 &&
      subs1.json?.total === 25 &&
      subs1.json?.items?.[0]?.usageSummary !== undefined,
    JSON.stringify({ total: subs1.json?.total }),
  );
  const subsActive = await request(
    "GET",
    `/api/admin/subscriptions?search=${q}&status=ACTIVE`,
    cookie,
  );
  check("subscriptions status=ACTIVE → 10", subsActive.json?.total === 10);
  const subsNoPlan = await request(
    "GET",
    `/api/admin/subscriptions?search=${q}&status=NO_PLAN`,
    cookie,
  );
  check("subscriptions status=NO_PLAN → 10", subsNoPlan.json?.total === 10);
  // Detail data is client-fetched via React Query now: the page is a
  // shell and the direct-fetch API carries the org.
  const detail = await request("GET", `/admin/subscriptions/${orgIds[0]}`, cookie);
  const detailApi = await request(
    "GET",
    `/api/admin/subscriptions/detail/${orgIds[0]}`,
    cookie,
  );
  check(
    "subscription detail page renders (direct fetch)",
    detail.status === 200 &&
      detailApi.status === 200 &&
      detailApi.json?.detail?.organization?.name === `${PREFIX} Org 00`,
    `page ${detail.status} api ${detailApi.status}`,
  );

  // ── Usage ─────────────────────────────────────────────────────────
  const usage1 = await request("GET", `/api/admin/usage?search=${q}&page=1`, cookie);
  check(
    "usage page 1: 20 of 25 with effective + usage",
    usage1.json?.items?.length === 20 &&
      usage1.json?.total === 25 &&
      usage1.json?.items?.[0]?.effective?.values !== undefined &&
      usage1.json?.items?.[0]?.usage?.byKey !== undefined,
    JSON.stringify({ total: usage1.json?.total }),
  );
  const usage2 = await request("GET", `/api/admin/usage?search=${q}&page=2`, cookie);
  check("usage page 2: remaining 5", usage2.json?.items?.length === 5);
  const usageStarter = (usage1.json?.items ?? []).find(
    (r: any) => r.organization.id === orgIds[0],
  );
  check(
    "usage effective entitlements = Starter for fixture org",
    usageStarter?.effective?.plan?.code === "starter" &&
      usageStarter?.effective?.values?.["members.max"] === 2,
  );

  // ── Organization picker ───────────────────────────────────────────
  const picker = await request(
    "GET",
    `/api/admin/organizations/search?q=${q}&limit=50`,
    cookie,
  );
  check(
    "org picker caps at 10, total counts alive matches only",
    picker.json?.items?.length === 10 && picker.json?.total === 25,
    JSON.stringify({ n: picker.json?.items?.length, total: picker.json?.total }),
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (orgIds.length > 0) {
      await prisma.subscription.deleteMany({ where: { organizationId: { in: orgIds } } });
      await prisma.workspace.deleteMany({ where: { organizationId: { in: orgIds } } });
      await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    }
    await prisma.$disconnect();
  });
