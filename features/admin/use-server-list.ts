"use client";

import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import {
  ADMIN_PAGE_SIZE,
  adminListUrl,
  fetchAdminJson,
  type AdminListParams,
  type ServerListPageData,
} from "@/features/admin/admin-queries";

export { ADMIN_PAGE_SIZE, SEARCH_DEBOUNCE_MS } from "@/features/admin/admin-queries";
export type { ServerListPageData } from "@/features/admin/admin-queries";

/**
 * Shared client state for server-paginated admin lists, on React
 * Query: search/filter/page changes fetch one page from the API
 * (debounced search is the caller's job — pass the debounced value
 * in `params`), previous page stays visible while the next loads
 * (keepPreviousData), and returning to a visited page/filter within
 * the stale window is served from cache.
 *
 * Query key shape: [...queryKey, params, page] — pass the area base
 * key, e.g. ["admin", "organizations"], so invalidateAdminQueries /
 * `reload` can drop every params/page variant by prefix. Cached data
 * is the RAW endpoint response; `mapItem` runs in `select`, so a
 * sidebar prefetch of page 1 (admin-queries *PageOptions) and this
 * hook share one cache entry even when rows need mapping.
 */
export function useServerList<T>({
  endpoint,
  params,
  mapItem,
  errorMessage = "Could not load the list.",
  queryKey,
}: {
  endpoint: string;
  /** Filter params (excluding page/pageSize); undefined/"" omitted. */
  params: AdminListParams;
  /** Convert an API row (dates as strings) to the rendered row. */
  mapItem?: (item: T) => T;
  errorMessage?: string;
  /** Area base key, e.g. ["admin", "organizations"]. */
  queryKey: readonly unknown[];
}) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  // queryKey is an inline array at call sites; stabilise it by value
  // so `reload` (and the query key) do not churn every render.
  const baseKeyJson = JSON.stringify(queryKey);
  const baseKey = useMemo(() => JSON.parse(baseKeyJson) as unknown[], [baseKeyJson]);

  const select = useCallback(
    (data: ServerListPageData<T>): ServerListPageData<T> =>
      mapItem ? { ...data, items: data.items.map(mapItem) } : data,
    [mapItem],
  );

  const query = useQuery({
    queryKey: [...baseKey, params, page],
    queryFn: async (): Promise<ServerListPageData<T>> => {
      const data = await fetchAdminJson<ServerListPageData<T>>(
        adminListUrl(endpoint, params, page),
        errorMessage,
      );
      if (!Array.isArray(data.items)) throw new Error(errorMessage);
      return data;
    },
    placeholderData: keepPreviousData,
    select,
  });

  const data = query.data;

  /** Invalidate every params/page variant under the area base key
   * (after a mutation changed the data). */
  const reload = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: baseKey });
  }, [queryClient, baseKey]);

  const { refetch } = query;
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);

  return {
    items: data?.items ?? [],
    total: data?.total ?? 0,
    totalPages: data?.totalPages ?? 1,
    page,
    setPage,
    /** Full endpoint response (extra fields), or an empty-page
     * default before the first load lands. */
    meta: (data ?? {
      items: [],
      total: 0,
      page,
      pageSize: ADMIN_PAGE_SIZE,
      totalPages: 1,
    }) as ServerListPageData<T>,
    /** Any fetch in flight (initial, page/filter change, reload). */
    loading: query.isFetching,
    /** First load only — no data (not even a previous page) yet. */
    initialLoading: query.isPending,
    fetching: query.isFetching,
    loadError: query.error
      ? query.error instanceof Error
        ? query.error.message
        : errorMessage
      : null,
    reload,
    retry,
  };
}
