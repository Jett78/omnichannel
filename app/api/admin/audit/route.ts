import { NextResponse } from "next/server";

import {
  capAdminSearch,
  clampPageSize,
  escapeLikeTerm,
  resolvePage,
} from "@/lib/admin-list";
import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { prisma } from "@/lib/prisma";
import { getAuditRetentionDays } from "@/services/audit-retention.service";
import { Prisma } from "@/generated/prisma/client";

interface AuditRow {
  id: string;
  action: string;
  actorEmail: string;
  targetType: string | null;
  targetId: string | null;
  metadata: unknown;
  createdAt: Date;
}

/** ILIKE pattern matching the term literally (wildcards escaped). */
function likePattern(term: string): string {
  return `%${escapeLikeTerm(term)}%`;
}

/**
 * Parse a YYYY-MM-DD date filter as an Asia/Kathmandu day boundary
 * (the console's business timezone). Returns null for absent/invalid.
 */
function dayBoundary(value: string | null, endOfDay: boolean): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}+05:45`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Platform admin only (404 for everyone else). Server-paginated
 * platform audit entries for /admin/audit: ?search=&action=&from=&to=
 * &page=&pageSize= (default 25, cap 100). Search, filter, sort and
 * the total count all run in the database with the same conditions;
 * order is createdAt desc with id as the stable tiebreaker. Search
 * covers actor email, action, target type/id and the metadata JSON
 * as text. `actions` lists the distinct recorded actions (bounded)
 * for the filter select. Dates serialize to ISO strings.
 */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const params = new URL(request.url).searchParams;
    const search = capAdminSearch(params.get("search"));
    const action = capAdminSearch(params.get("action"));
    const from = dayBoundary(params.get("from"), false);
    const to = dayBoundary(params.get("to"), true);
    const pageSize = clampPageSize(Number(params.get("pageSize") ?? 25));
    const requestedPage = Number(params.get("page") ?? 1);

    const conditions: Prisma.Sql[] = [];
    if (search) {
      const pattern = likePattern(search);
      conditions.push(Prisma.sql`(
        "actorEmail" ILIKE ${pattern}
        OR "action" ILIKE ${pattern}
        OR "targetType" ILIKE ${pattern}
        OR "targetId" ILIKE ${pattern}
        OR "metadata"::text ILIKE ${pattern}
      )`);
    }
    if (action && action !== "ALL") {
      conditions.push(Prisma.sql`"action" = ${action}`);
    }
    if (from) conditions.push(Prisma.sql`"createdAt" >= ${from}`);
    if (to) conditions.push(Prisma.sql`"createdAt" <= ${to}`);
    const where =
      conditions.length > 0
        ? Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}`
        : Prisma.empty;

    const [countRows, actionRows] = await Promise.all([
      prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*)::bigint AS count FROM "PlatformAuditLog" ${where}
      `,
      // Distinct recorded actions for the filter select — bounded
      // by the action vocabulary in code, capped regardless.
      prisma.platformAuditLog.groupBy({
        by: ["action"],
        orderBy: { action: "asc" },
        take: 100,
      }),
    ]);
    const total = Number(countRows[0]?.count ?? 0);
    const { page, totalPages, skip } = resolvePage(total, requestedPage, pageSize);

    const items = await prisma.$queryRaw<AuditRow[]>`
      SELECT "id", "action", "actorEmail", "targetType", "targetId",
             "metadata", "createdAt"
      FROM "PlatformAuditLog"
      ${where}
      ORDER BY "createdAt" DESC, "id" DESC
      LIMIT ${pageSize} OFFSET ${skip}
    `;

    return NextResponse.json({
      items,
      total,
      page,
      pageSize,
      totalPages,
      actions: actionRows.map((row) => row.action),
      retentionDays: getAuditRetentionDays(),
    });
  } catch (error) {
    return apiError(error);
  }
}
