"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Shared client state for server-paginated admin lists (the Users
 * pattern): the server renders page 1, then search/filter/page
 * changes fetch one page from the API — debounced search is the
 * caller's job (pass the debounced value in `params`). Stale
 * responses are dropped by sequence number; `reload` refetches the
 * current page after a mutation.
 */

export interface ServerListPageData<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /** Extra endpoint fields (totals, filter options, view, …). */
  [key: string]: unknown;
}

export const ADMIN_PAGE_SIZE = 20;
export const SEARCH_DEBOUNCE_MS = 300;

export function useServerList<T>({
  endpoint,
  initial,
  params,
  mapItem,
  errorMessage = "Could not load the list.",
}: {
  endpoint: string;
  initial: ServerListPageData<T>;
  /** Filter params (excluding page/pageSize); undefined/"" omitted. */
  params: Record<string, string | undefined>;
  /** Convert an API row (dates as strings) to the rendered row. */
  mapItem?: (item: T) => T;
  errorMessage?: string;
}) {
  const [items, setItems] = useState<T[]>(initial.items);
  const [total, setTotal] = useState(initial.total);
  const [totalPages, setTotalPages] = useState(initial.totalPages);
  const [page, setPage] = useState(initial.page);
  const [meta, setMeta] = useState<ServerListPageData<T>>(initial);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const paramsKey = JSON.stringify(params);
  const requestSequence = useRef(0);
  // The initial page arrived with the server render for exactly
  // these params — don't refetch it on mount.
  const fetchedKey = useRef(`${paramsKey}|${initial.page}`);
  const paramsRef = useRef(params);
  const pageRef = useRef(page);
  useEffect(() => {
    paramsRef.current = params;
    pageRef.current = page;
  }, [params, page]);

  const fetchPage = useCallback(
    async (targetPage: number) => {
      const sequence = ++requestSequence.current;
      setLoading(true);
      setLoadError(null);
      try {
        const query = new URLSearchParams({
          page: String(targetPage),
          pageSize: String(ADMIN_PAGE_SIZE),
        });
        for (const [key, value] of Object.entries(paramsRef.current)) {
          if (value) query.set(key, value);
        }
        const res = await fetch(`${endpoint}?${query.toString()}`);
        if (sequence !== requestSequence.current) return;
        const data = (await res.json().catch(() => null)) as
          | (ServerListPageData<T> & { error?: { message?: string } })
          | null;
        if (!res.ok || !data?.items) {
          throw new Error(data?.error?.message ?? errorMessage);
        }
        setItems(mapItem ? data.items.map(mapItem) : data.items);
        setTotal(data.total ?? 0);
        setTotalPages(data.totalPages ?? 1);
        setPage(data.page ?? targetPage);
        setMeta(data);
        fetchedKey.current = `${JSON.stringify(paramsRef.current)}|${data.page ?? targetPage}`;
      } catch (error) {
        if (sequence !== requestSequence.current) return;
        setLoadError(error instanceof Error ? error.message : errorMessage);
      } finally {
        if (sequence === requestSequence.current) setLoading(false);
      }
    },
    [endpoint, errorMessage, mapItem],
  );

  useEffect(() => {
    const key = `${paramsKey}|${page}`;
    if (key === fetchedKey.current) return;
    void fetchPage(page);
  }, [fetchPage, paramsKey, page]);

  /** Refetch the current page (after a mutation changed the data). */
  const reload = useCallback(() => {
    void fetchPage(pageRef.current);
  }, [fetchPage]);

  const retry = useCallback(() => {
    void fetchPage(pageRef.current);
  }, [fetchPage]);

  return {
    items,
    total,
    totalPages,
    page,
    setPage,
    meta,
    loading,
    loadError,
    reload,
    retry,
    fetchPage,
  };
}

