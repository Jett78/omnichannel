/**
 * Shared server-pagination plumbing for unbounded admin lists
 * (users, organizations, workspaces, subscriptions, usage).
 * Every such list pages on the server — 20/page by default, hard
 * cap 100 — with search/filters/sort in the database query and a
 * count using the same conditions, so the console stays fast with
 * thousands of customers. Response shape matches GET /api/admin/users.
 */
import { prisma } from "@/lib/prisma";

export interface AdminListPage<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export function clampPageSize(pageSize?: number): number {
  return Math.min(100, Math.max(1, Math.floor(pageSize ?? 20) || 20));
}

/** Resolve a requested page against the real total (clamped in range). */
export function resolvePage(
  total: number,
  page: number | undefined,
  pageSize: number,
): { page: number; totalPages: number; skip: number } {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const resolved = Math.min(totalPages, Math.max(1, Math.floor(page ?? 1) || 1));
  return { page: resolved, totalPages, skip: (resolved - 1) * pageSize };
}

/**
 * Sort orders shared by admin lists. `usage_desc` (highest usage %)
 * only applies where usage is computed (Usage page); other lists
 * fall back to newest for unknown values.
 */
export type AdminSort = "newest" | "oldest" | "name_asc" | "name_desc" | "usage_desc";

export function parseAdminSort(value: string | null | undefined): AdminSort {
  switch (value) {
    case "oldest":
    case "name_asc":
    case "name_desc":
    case "usage_desc":
      return value;
    default:
      return "newest";
  }
}

/**
 * Hard cap on admin search terms. Names/emails/slugs are far shorter;
 * an unbounded term makes the ILIKE pattern (and its trigram lookup)
 * arbitrarily expensive for zero benefit.
 */
export const MAX_ADMIN_SEARCH_LENGTH = 100;

/** Trim + length-cap a raw search term; undefined when empty. */
export function capAdminSearch(search: string | null | undefined): string | undefined {
  const trimmed = search?.trim().slice(0, MAX_ADMIN_SEARCH_LENGTH);
  return trimmed ? trimmed : undefined;
}

/**
 * Escape LIKE/ILIKE wildcards so a term matches literally. Prisma's
 * `contains` does NOT escape: searching "%" or "_" would match every
 * row (verified against Postgres), and "100%" would act as a pattern.
 * Postgres LIKE's default escape character is the backslash, and
 * Prisma passes the term through inside %…%, so pre-escaping the term
 * makes contains a true substring match.
 */
export function escapeLikeTerm(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Normalize a search term for Prisma `contains` filters: trimmed,
 * length-capped and wildcard-escaped. Every admin list/picker search
 * must go through this (the audit route builds its own ILIKE pattern
 * from capAdminSearch + escapeLikeTerm).
 */
export function normalizeAdminSearch(
  search: string | null | undefined,
): string | undefined {
  const capped = capAdminSearch(search);
  return capped ? escapeLikeTerm(capped) : undefined;
}

/** Parse ?search=&page=&pageSize= shared by the admin list endpoints. */
export function parseAdminListParams(request: Request): {
  search?: string;
  page: number;
  pageSize: number;
  params: URLSearchParams;
} {
  const params = new URL(request.url).searchParams;
  return {
    search: params.get("search") ?? undefined,
    page: Number(params.get("page") ?? 1),
    pageSize: Number(params.get("pageSize") ?? 20),
    params,
  };
}

/**
 * Search prefilter via trigram-indexed UNION branches.
 *
 * A Prisma `contains` OR across relations (org name/slug OR any
 * workspace name/slug) makes Postgres scan the scoped index and
 * filter every row — the OR shape defeats the pg_trgm GIN indexes.
 * Resolving matching ids first as a UNION of single-table ILIKE
 * branches lets each branch use its trigram index; the list query
 * then filters `id IN (…)` with count and page sharing that WHERE.
 *
 * Bounded: at most SEARCH_PREFILTER_CAP ids are materialized. A
 * term matching more than that is unselective by definition, so we
 * return null and the caller falls back to the plain OR filter
 * (a scan the planner would choose anyway for such a term).
 */
const SEARCH_PREFILTER_CAP = 5000;

async function cappedIds(rows: Array<{ id: string }>): Promise<string[] | null> {
  return rows.length > SEARCH_PREFILTER_CAP ? null : rows.map((row) => row.id);
}

/** Org ids matching name/slug or any workspace name/slug. */
export async function matchingOrganizationIds(
  search: string,
): Promise<string[] | null> {
  const pattern = `%${search}%`;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM (
      SELECT id FROM "Organization"
      WHERE name ILIKE ${pattern} OR slug ILIKE ${pattern}
      UNION
      SELECT "organizationId" AS id FROM "Workspace"
      WHERE name ILIKE ${pattern} OR slug ILIKE ${pattern}
    ) matched
    LIMIT ${SEARCH_PREFILTER_CAP + 1}`;
  return cappedIds(rows);
}

/** Org ids matching organization name/slug only. */
export async function matchingOrganizationIdsByName(
  search: string,
): Promise<string[] | null> {
  const pattern = `%${search}%`;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Organization"
    WHERE name ILIKE ${pattern} OR slug ILIKE ${pattern}
    LIMIT ${SEARCH_PREFILTER_CAP + 1}`;
  return cappedIds(rows);
}

/** Workspace ids matching workspace or organization name/slug. */
export async function matchingWorkspaceIds(
  search: string,
): Promise<string[] | null> {
  const pattern = `%${search}%`;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM (
      SELECT id FROM "Workspace"
      WHERE name ILIKE ${pattern} OR slug ILIKE ${pattern}
      UNION
      SELECT w.id FROM "Workspace" w
      JOIN "Organization" o ON o.id = w."organizationId"
      WHERE o.name ILIKE ${pattern} OR o.slug ILIKE ${pattern}
    ) matched
    LIMIT ${SEARCH_PREFILTER_CAP + 1}`;
  return cappedIds(rows);
}
