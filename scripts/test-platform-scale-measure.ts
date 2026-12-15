/**
 * Scale measurement probe (workstream D) — times the admin list /
 * picker / detail / overview service calls against a large local
 * fixture and reports wall time, JSON payload bytes and SQL query
 * count (pg_stat_statements, when the rig enables it).
 *
 * Rig (fresh Postgres+Redis, migrate+seed, then SQL fixture:
 * 10k users, 5k orgs/workspaces/subscriptions, 50k audit rows,
 * 100k messages):
 *   DATABASE_URL=postgresql://uoi@127.0.0.1:55433/uoi \
 *   REDIS_URL=redis://127.0.0.1:56379 \
 *   npx tsx scripts/test-platform-scale-measure.ts
 *
 * Read-only: never writes. Audit/overview route queries are
 * replicated here because the routes themselves need an admin
 * session; the service calls are the real code paths.
 */
import { prisma } from "@/lib/prisma";
import { platformAnalyticsService } from "@/services/platform-analytics.service";
import { platformPlansService } from "@/services/platform-plans.service";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

async function queryCount(): Promise<number | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ calls: bigint }>>`
      SELECT coalesce(sum(calls), 0)::bigint AS calls
      FROM pg_stat_statements
      WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND query NOT LIKE '%pg_stat_statements%'
        AND query NOT LIKE '%pg_stat_statements_reset%'`;
    return Number(rows[0]?.calls ?? 0);
  } catch {
    return null;
  }
}

async function resetStats(): Promise<void> {
  try {
    await prisma.$queryRaw`SELECT pg_stat_statements_reset()::text AS reset`;
  } catch {
    // Rig without pg_stat_statements: query counts report as n/a.
  }
}

async function measure<T>(label: string, fn: () => Promise<T>): Promise<void> {
  // One warm-up run (pool + plan cache), then median of 3.
  await fn();
  await resetStats();
  const times: number[] = [];
  let result!: T;
  for (let i = 0; i < 3; i += 1) {
    const start = performance.now();
    result = await fn();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const ms = times[1] ?? 0;
  const callsTotal = await queryCount();
  const callsPerRun = callsTotal === null ? null : Math.round(callsTotal / 3);
  const calls = callsPerRun;
  const bytes = Buffer.byteLength(JSON.stringify(result) ?? "");
  const items = (result as { items?: unknown[] })?.items;
  console.log(
    `${label.padEnd(38)} ${ms.toFixed(1).padStart(8)}ms  ` +
      `${String(bytes).padStart(8)}B  queries=${calls ?? "n/a"}` +
      (Array.isArray(items) ? `  items=${items.length}` : ""),
  );
}

async function main(): Promise<void> {
  const counts = await prisma.$queryRaw<
    Array<{ users: bigint; orgs: bigint; audit: bigint; messages: bigint }>
  >`SELECT (SELECT count(*) FROM "User") AS users,
           (SELECT count(*) FROM "Organization") AS orgs,
           (SELECT count(*) FROM "PlatformAuditLog") AS audit,
           (SELECT count(*) FROM "Message") AS messages`;
  console.log("fixture:", JSON.stringify(counts[0], (_, v) => (typeof v === "bigint" ? Number(v) : v)));

  await measure("users page1", () =>
    platformProvisioningService.listUsersPage({ page: 1, pageSize: 20 }),
  );
  await measure("users search scale999", () =>
    platformProvisioningService.listUsersPage({ search: "scale999", page: 1, pageSize: 20 }),
  );
  await measure("users role OWNER", () =>
    platformProvisioningService.listUsersPage({ role: "OWNER", page: 1, pageSize: 20 }),
  );
  await measure("users picker q=scale999", () =>
    platformProvisioningService.searchUsers({ q: "scale999", limit: 10 }),
  );
  await measure("platform admins", () => platformProvisioningService.listPlatformAdmins());
  await measure("orgs page1", () =>
    platformProvisioningService.listOrganizationsPage({ page: 1, pageSize: 20 }),
  );
  await measure("orgs search Needle", () =>
    platformProvisioningService.listOrganizationsPage({ search: "Needle", page: 1, pageSize: 20 }),
  );
  await measure("orgs status PAST_DUE", () =>
    platformProvisioningService.listOrganizationsPage({ status: "PAST_DUE", page: 1, pageSize: 20 }),
  );
  await measure("orgs deleted view", () =>
    platformProvisioningService.listOrganizationsPage({ status: "DELETED", page: 1, pageSize: 20 }),
  );
  await measure("orgs picker q=ScaleOrg 499", () =>
    platformProvisioningService.searchOrganizations({ q: "ScaleOrg 499", limit: 10 }),
  );
  await measure("workspaces page1", () =>
    platformProvisioningService.listWorkspacesPage({ page: 1, pageSize: 20 }),
  );
  await measure("workspaces search ScaleWs 499", () =>
    platformProvisioningService.listWorkspacesPage({ search: "ScaleWs 499", page: 1, pageSize: 20 }),
  );
  await measure("workspaces SUSPENDED", () =>
    platformProvisioningService.listWorkspacesPage({ status: "SUSPENDED", page: 1, pageSize: 20 }),
  );
  await measure("subscriptions page1", () =>
    platformPlansService.listSubscriptionSummariesPage({ page: 1, pageSize: 20 }),
  );
  await measure("subscriptions NO_PLAN", () =>
    platformPlansService.listSubscriptionSummariesPage({ status: "NO_PLAN", page: 1, pageSize: 20 }),
  );
  await measure("usage page1", () =>
    platformPlansService.usageReportPage({ page: 1, pageSize: 20 }),
  );
  await measure("usage health OVER", () =>
    platformPlansService.usageReportPage({ health: "OVER", page: 1, pageSize: 20 }),
  );
  await measure("usage sort usage_desc", () =>
    platformPlansService.usageReportPage({ sort: "usage_desc", page: 1, pageSize: 20 }),
  );
  await measure("plans list", () => platformPlansService.listPlans());
  await measure("subscription detail org-100", () =>
    platformPlansService.subscriptionDetail("scale-org-100"),
  );
  await measure("analytics (overview)", () =>
    platformAnalyticsService.getPlatformAnalytics(),
  );
  await measure("overview counts", () =>
    platformAnalyticsService.getOverviewCounts(),
  );
  // Audit route queries, replicated (search + count + page + actions).
  await measure("audit search common (replicated)", async () => {
    const pattern = "%subscription.assigned%";
    const [countRows, actionRows] = await Promise.all([
      prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*)::bigint AS count FROM "PlatformAuditLog"
        WHERE ("actorEmail" ILIKE ${pattern} OR "action" ILIKE ${pattern}
          OR "targetType" ILIKE ${pattern} OR "targetId" ILIKE ${pattern}
          OR "metadata"::text ILIKE ${pattern})`,
      prisma.platformAuditLog.groupBy({ by: ["action"], orderBy: { action: "asc" } }),
    ]);
    const items = await prisma.$queryRaw`
      SELECT "id", "action", "actorEmail", "targetType", "targetId", "metadata", "createdAt"
      FROM "PlatformAuditLog"
      WHERE ("actorEmail" ILIKE ${pattern} OR "action" ILIKE ${pattern}
        OR "targetType" ILIKE ${pattern} OR "targetId" ILIKE ${pattern}
        OR "metadata"::text ILIKE ${pattern})
      ORDER BY "createdAt" DESC, "id" DESC LIMIT 25 OFFSET 0`;
    return { total: Number(countRows[0]?.count ?? 0), actions: actionRows.length, items };
  });
  await measure("audit search selective (replicated)", async () => {
    const pattern = "%admin7@example%";
    const countRows = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*)::bigint AS count FROM "PlatformAuditLog"
      WHERE ("actorEmail" ILIKE ${pattern} OR "action" ILIKE ${pattern}
        OR "targetType" ILIKE ${pattern} OR "targetId" ILIKE ${pattern}
        OR "metadata"::text ILIKE ${pattern})`;
    const items = await prisma.$queryRaw`
      SELECT "id", "action", "actorEmail", "targetType", "targetId", "metadata", "createdAt"
      FROM "PlatformAuditLog"
      WHERE ("actorEmail" ILIKE ${pattern} OR "action" ILIKE ${pattern}
        OR "targetType" ILIKE ${pattern} OR "targetId" ILIKE ${pattern}
        OR "metadata"::text ILIKE ${pattern})
      ORDER BY "createdAt" DESC, "id" DESC LIMIT 25 OFFSET 0`;
    return { total: Number(countRows[0]?.count ?? 0), items };
  });
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
