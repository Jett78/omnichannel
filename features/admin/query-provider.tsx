"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

/**
 * React Query provider for the platform-admin console only (mounted
 * in app/admin/layout.tsx, inside the server-side admin guard).
 * 30s staleTime makes sidebar hover-prefetch + back-navigation
 * instant without serving noticeably old admin data; mutations
 * invalidate their scope explicitly (see admin-queries.ts).
 */
export function AdminQueryProvider({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            gcTime: 5 * 60_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
