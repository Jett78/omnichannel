/* eslint-disable @typescript-eslint/no-explicit-any -- probe script: untyped JSON responses */
/**
 * Admin audit-log server-pagination probe — GET /api/admin/audit
 * against a RUNNING local server plus the local database (seeded:
 * superadmin, demo user).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-audit-pagination.ts
 *
 * Seeds 130 audit rows (two actions, a metadata marker, spread
 * dates) under a unique actor prefix, then proves the list pages /
 * searches / filters on the server with consistent totals, page 2
 * holds different rows, and non-admins get 404. Fixtures are
 * cleaned up afterwards.
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_AUDIT_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);
const ACTOR = `auditprobe-${runId}@example.com`;
const MARKER = `marker-${runId}`;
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

async function request(method: string, path: string, cookie?: string) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), origin: BASE },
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

async function main() {
  const { status, cookie } = await signIn(SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD);
  check("superadmin signs in", status === 200 && cookie.length > 0, `status ${status}`);

  // ── Fixtures: 130 rows, 80 plan.updated + 50 organization.created,
  //    every 10th carries the metadata marker, one per hour back. ──
  const base = Date.now() - 200 * 60 * 60 * 1000;
  await prisma.platformAuditLog.createMany({
    data: Array.from({ length: 130 }, (_, i) => ({
      actorEmail: ACTOR,
      action: i < 80 ? "plan.updated" : "organization.created",
      targetType: "organization",
      targetId: `auditprobe-target-${i}`,
      metadata: i % 10 === 0 ? { note: MARKER, i } : { i },
      createdAt: new Date(base + i * 60 * 60 * 1000),
    })),
  });
  const q = encodeURIComponent(ACTOR);

  try {
    // ── Pagination ──────────────────────────────────────────────────
    const page1 = await request("GET", `/api/admin/audit?search=${q}&page=1`, cookie);
    check(
      "page 1: 25 of 130 (default pageSize 25), 6 pages",
      page1.json?.items?.length === 25 &&
        page1.json?.total === 130 &&
        page1.json?.totalPages === 6 &&
        page1.json?.pageSize === 25,
      JSON.stringify({ total: page1.json?.total, n: page1.json?.items?.length }),
    );
    check(
      "newest first",
      page1.json?.items?.[0]?.targetId === "auditprobe-target-129",
      page1.json?.items?.[0]?.targetId,
    );
    const page2 = await request("GET", `/api/admin/audit?search=${q}&page=2`, cookie);
    const page1Ids = new Set((page1.json?.items ?? []).map((e: any) => e.id));
    check(
      "page 2: 25 different rows, no overlap",
      page2.json?.items?.length === 25 &&
        (page2.json?.items ?? []).every((e: any) => !page1Ids.has(e.id)),
    );
    const lastPage = await request("GET", `/api/admin/audit?search=${q}&page=6`, cookie);
    check(
      "last page: remaining 5 rows, oldest last",
      lastPage.json?.items?.length === 5 &&
        lastPage.json?.items?.[4]?.targetId === "auditprobe-target-0",
      JSON.stringify({ n: lastPage.json?.items?.length }),
    );
    const clamped = await request("GET", `/api/admin/audit?search=${q}&page=99`, cookie);
    check("page beyond range clamps to last page", clamped.json?.page === 6);

    // ── Search + filters ────────────────────────────────────────────
    const byAction = await request(
      "GET",
      `/api/admin/audit?search=${q}&action=plan.updated`,
      cookie,
    );
    check(
      "action filter narrows to 80, all matching",
      byAction.json?.total === 80 &&
        (byAction.json?.items ?? []).every((e: any) => e.action === "plan.updated"),
      `${byAction.json?.total}`,
    );
    const byMarker = await request(
      "GET",
      `/api/admin/audit?search=${encodeURIComponent(MARKER)}`,
      cookie,
    );
    check("metadata text search narrows to 13", byMarker.json?.total === 13, `${byMarker.json?.total}`);
    const byTarget = await request(
      "GET",
      `/api/admin/audit?search=${encodeURIComponent("auditprobe-target-7")}`,
      cookie,
    );
    check(
      "target search matches substring rows (7, 70–79)",
      byTarget.json?.total === 11,
      `${byTarget.json?.total}`,
    );
    // Rows 0..23 fall on the first Kathmandu day of the fixture span
    // only if aligned; instead filter a window covering rows 100..129
    // by their exact dates (30 hourly rows = >1 day, so use from the
    // date of row 120 to the date of row 129 and count in the DB).
    const fromDate = new Date(base + 120 * 60 * 60 * 1000);
    const fromStr = fromDate.toLocaleDateString("en-CA", { timeZone: "Asia/Kathmandu" });
    const expectedFrom = await prisma.platformAuditLog.count({
      where: {
        actorEmail: ACTOR,
        createdAt: { gte: new Date(`${fromStr}T00:00:00.000+05:45`) },
      },
    });
    const byFrom = await request("GET", `/api/admin/audit?search=${q}&from=${fromStr}`, cookie);
    check(
      "date-from filter matches DB count",
      byFrom.json?.total === expectedFrom && expectedFrom > 0 && expectedFrom < 130,
      `api ${byFrom.json?.total} db ${expectedFrom}`,
    );
    const empty = await request(
      "GET",
      `/api/admin/audit?search=${encodeURIComponent(`nope-${runId}`)}`,
      cookie,
    );
    check(
      "empty result: total 0, no items",
      empty.json?.total === 0 && empty.json?.items?.length === 0,
    );
    check(
      "retentionDays reported for the UI note (default 365)",
      page1.json?.retentionDays === 365,
      `${page1.json?.retentionDays}`,
    );
    check(
      "actions list carries distinct fixture actions",
      Array.isArray(page1.json?.actions) &&
        page1.json.actions.includes("plan.updated") &&
        page1.json.actions.includes("organization.created"),
    );

    // ── Guards ──────────────────────────────────────────────────────
    const signedOut = await request("GET", "/api/admin/audit");
    check("signed-out GET /api/admin/audit → 404", signedOut.status === 404, `${signedOut.status}`);
    const demo = await signIn("demo@uoi.local", "demo-password-123");
    if (demo.status === 200 && demo.cookie) {
      const nonAdmin = await request("GET", "/api/admin/audit", demo.cookie);
      check("non-admin GET /api/admin/audit → 404", nonAdmin.status === 404, `${nonAdmin.status}`);
    } else {
      check("non-admin GET /api/admin/audit → 404", false, `demo sign-in ${demo.status}`);
    }
  } finally {
    await prisma.platformAuditLog.deleteMany({ where: { actorEmail: ACTOR } });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
