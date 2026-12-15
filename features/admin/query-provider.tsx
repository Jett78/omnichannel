"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import { ADMIN_GC_TIME_MS, ADMIN_STALE_TIME_MS } from "@/features/admin/admin-queries";

/**
 * React Query provider for the platform-admin console only (mounted
 * in app/admin/layout.tsx, inside the server-side admin guard).
 * Freshness comes from the shared constants in admin-queries.ts so
 * provider defaults, sidebar prefetch options and manager queries
 * can never drift apart; mutations invalidate their scope
 * explicitly and are never retried automatically (a retried admin
 * action could apply twice).
 */
export function AdminQueryProvider({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: ADMIN_STALE_TIME_MS,
            gcTime: ADMIN_GC_TIME_MS,
            retry: 1,
            refetchOnWindowFocus: false,
            refetchOnReconnect: true,
          },
          mutations: {
            retry: 0,
          },
        },
      }),
  );

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
