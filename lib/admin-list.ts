/**
 * Shared server-pagination plumbing for unbounded admin lists
 * (users, organizations, workspaces, subscriptions, usage).
 * Every such list pages on the server — 20/page by default, hard
 * cap 100 — with search/filters/sort in the database query and a
 * count using the same conditions, so the console stays fast with
 * thousands of customers. Response shape matches GET /api/admin/users.
 */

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
