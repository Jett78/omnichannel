import { queryOptions, type QueryClient, type QueryKey } from "@tanstack/react-query";

/**
 * Shared React Query contract for the platform-admin console.
 *
 * Every admin query key starts with ["admin", <scope>, ...] so a
 * mutation can invalidate a whole area with invalidateAdminQueries
 * (e.g. "organizations") without knowing individual filter/page keys.
 *
 * Server-paginated lists (useServerList) use the key shape
 *   [...baseKey, params, page]
 * e.g. ["admin", "organizations", { status: "ALL", plan: "ALL" }, 1].
 * The *PageOptions() helpers below build page 1 with the exported
 * DEFAULT params constants, and the managers build their initial
 * params from those same constants — so a sidebar hover-prefetch and
 * the manager's first render hit the exact same cache entry.
 * (React Query hashes keys as sorted JSON, so `search: undefined`
 * in a manager's params hashes identically to the key being absent.)
 *
 * Client-only: fetchAdminJson uses relative URLs.
 */

export const ADMIN_PAGE_SIZE = 20;
export const SEARCH_DEBOUNCE_MS = 300;

/**
 * One freshness policy for the whole console, shared by the query
 * provider defaults (query-provider.tsx) and the prefetch options
 * below: 30s stale makes sidebar hover-prefetch + back-navigation
 * instant without serving noticeably old admin data, and 5min gc
 * keeps visited pages warm for a quick return. Mutations invalidate
 * their scope explicitly, so neither window can hide a change the
 * admin just made.
 */
export const ADMIN_STALE_TIME_MS = 30_000;
export const ADMIN_GC_TIME_MS = 5 * 60_000;

/** One page of a server-paginated admin list endpoint. */
export interface ServerListPageData<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /** Extra endpoint fields (totals, filter options, view, …). */
  [key: string]: unknown;
}

export type AdminListParams = Record<string, string | undefined>;

/**
 * Fetch JSON from an admin API route. Throws an Error carrying the
 * server's error.message when present, otherwise `fallbackMessage`
 * (or a generic status message).
 */
export async function fetchAdminJson<T>(url: string, fallbackMessage?: string): Promise<T> {
  const res = await fetch(url);
  const data = (await res.json().catch(() => null)) as
    (T & { error?: { message?: string } }) | null;
  if (!res.ok) {
    throw new Error(data?.error?.message ?? fallbackMessage ?? `Request failed (${res.status}).`);
  }
  if (data === null) {
    throw new Error(fallbackMessage ?? "Empty response from the server.");
  }
  return data;
}

/** List endpoint URL: page/pageSize plus non-empty filter params. */
export function adminListUrl(endpoint: string, params: AdminListParams, page: number): string {
  const query = new URLSearchParams({
    page: String(page),
    pageSize: String(ADMIN_PAGE_SIZE),
  });
  for (const [key, value] of Object.entries(params)) {
    if (value) query.set(key, value);
  }
  return `${endpoint}?${query.toString()}`;
}

export const adminKeys = {
  all: ["admin"] as const,
  overview: ["admin", "overview"] as const,
  organizations: (params: Record<string, unknown>) => ["admin", "organizations", params] as const,
  users: (params: Record<string, unknown>) => ["admin", "users", params] as const,
  platformAdmins: ["admin", "users", "platform-admins"] as const,
  workspaces: (params: Record<string, unknown>) => ["admin", "workspaces", params] as const,
  plans: ["admin", "plans"] as const,
  subscriptions: (params: Record<string, unknown>) => ["admin", "subscriptions", params] as const,
  subscriptionDetail: (organizationId: string) =>
    ["admin", "subscriptions", "detail", organizationId] as const,
  usage: (params: Record<string, unknown>) => ["admin", "usage", params] as const,
  audit: (params: Record<string, unknown>) => ["admin", "audit", params] as const,
};

/**
 * Invalidate whole admin areas by scope ("organizations", "users", …).
 * No scopes invalidates everything under ["admin"]. Prefix matching
 * covers every params/page variant, including nested keys such as
 * subscriptionDetail under "subscriptions".
 */
export function invalidateAdminQueries(
  queryClient: QueryClient,
  ...scopes: string[]
): Promise<void> {
  const keys: QueryKey[] =
    scopes.length === 0 ? [adminKeys.all] : scopes.map((scope) => ["admin", scope]);
  return Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey }))).then(
    () => undefined,
  );
}

/**
 * Initial filter params for each server-paginated list. Managers MUST
 * derive their initial params from these constants (adding
 * `search: undefined` is fine — it hashes away) so the page-1
 * prefetch options below share their cache entry.
 */
export const ORGANIZATIONS_DEFAULT_PARAMS: AdminListParams = {
  status: "ALL",
  plan: "ALL",
};
export const USERS_DEFAULT_PARAMS: AdminListParams = { role: "ALL" };
export const WORKSPACES_DEFAULT_PARAMS: AdminListParams = {
  sort: "newest",
  status: "ALL",
};
export const SUBSCRIPTIONS_DEFAULT_PARAMS: AdminListParams = {
  status: "ALL",
};
export const USAGE_DEFAULT_PARAMS: AdminListParams = {
  sort: "newest",
  plan: "ALL",
  status: "ALL",
  health: "ALL",
};
export const AUDIT_DEFAULT_PARAMS: AdminListParams = { action: "ALL" };

export const ADMIN_DEFAULT_PARAMS = {
  organizations: ORGANIZATIONS_DEFAULT_PARAMS,
  users: USERS_DEFAULT_PARAMS,
  workspaces: WORKSPACES_DEFAULT_PARAMS,
  subscriptions: SUBSCRIPTIONS_DEFAULT_PARAMS,
  usage: USAGE_DEFAULT_PARAMS,
  audit: AUDIT_DEFAULT_PARAMS,
} as const;

/** Deleted-organizations preview params (Organizations page bottom). */
export const DELETED_ORGANIZATIONS_PARAMS: AdminListParams = {
  status: "DELETED",
  plan: "ALL",
};

function listPageOptions<T>(
  baseKey: readonly unknown[],
  endpoint: string,
  params: AdminListParams,
  errorMessage: string,
) {
  return queryOptions({
    // Same shape useServerList builds: [...baseKey, params, page].
    queryKey: [...baseKey, params, 1],
    staleTime: ADMIN_STALE_TIME_MS,
    gcTime: ADMIN_GC_TIME_MS,
    queryFn: async (): Promise<ServerListPageData<T>> => {
      const data = await fetchAdminJson<ServerListPageData<T>>(
        adminListUrl(endpoint, params, 1),
        errorMessage,
      );
      if (!Array.isArray(data.items)) throw new Error(errorMessage);
      return data;
    },
  });
}

export function organizationsPageOptions<T = unknown>() {
  return listPageOptions<T>(
    ["admin", "organizations"],
    "/api/admin/organizations",
    ORGANIZATIONS_DEFAULT_PARAMS,
    "Could not load organizations.",
  );
}

export function usersPageOptions<T = unknown>() {
  return listPageOptions<T>(
    ["admin", "users"],
    "/api/admin/users",
    USERS_DEFAULT_PARAMS,
    "Could not load users.",
  );
}

export function workspacesPageOptions<T = unknown>() {
  return listPageOptions<T>(
    ["admin", "workspaces"],
    "/api/admin/workspaces",
    WORKSPACES_DEFAULT_PARAMS,
    "Could not load workspaces.",
  );
}

export function subscriptionsPageOptions<T = unknown>() {
  return listPageOptions<T>(
    ["admin", "subscriptions"],
    "/api/admin/subscriptions",
    SUBSCRIPTIONS_DEFAULT_PARAMS,
    "Could not load subscriptions.",
  );
}

export function usagePageOptions<T = unknown>() {
  return listPageOptions<T>(
    ["admin", "usage"],
    "/api/admin/usage",
    USAGE_DEFAULT_PARAMS,
    "Could not load usage.",
  );
}

export function plansOptions<T = unknown>() {
  return queryOptions({
    queryKey: adminKeys.plans,
    queryFn: () => fetchAdminJson<T>("/api/admin/plans", "Could not load plans."),
    staleTime: ADMIN_STALE_TIME_MS,
    gcTime: ADMIN_GC_TIME_MS,
  });
}

export function auditOptions<T = unknown>() {
  return listPageOptions<T>(
    ["admin", "audit"],
    "/api/admin/audit",
    AUDIT_DEFAULT_PARAMS,
    "Could not load the audit log.",
  );
}

export function overviewOptions<T = unknown>() {
  return queryOptions({
    queryKey: adminKeys.overview,
    queryFn: () => fetchAdminJson<T>("/api/admin/overview", "Could not load the overview."),
    staleTime: ADMIN_STALE_TIME_MS,
    gcTime: ADMIN_GC_TIME_MS,
  });
}
