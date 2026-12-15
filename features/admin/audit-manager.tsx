"use client";

import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { adminKeys, fetchAdminJson } from "@/features/admin/admin-queries";
import { AdminListSkeleton } from "@/features/admin/admin-skeletons";

interface AdminAuditData {
  entries: Array<{
    id: string;
    action: string;
    actorEmail: string;
    targetType: string | null;
    targetId: string | null;
    /** ISO date string from /api/admin/audit. */
    createdAt: string;
  }>;
}

/**
 * Platform audit log list: latest 100 superadmin actions from
 * GET /api/admin/audit via React Query, so revisiting the page
 * renders from cache while it refetches.
 */
export function AuditManager() {
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: adminKeys.audit,
    queryFn: () =>
      fetchAdminJson<AdminAuditData>("/api/admin/audit", "Could not load the audit log."),
  });

  if (isPending) return <AdminListSkeleton rows={8} />;

  if (!data) {
    return (
      <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3">
        <p className="text-destructive text-sm" role="alert">
          {error instanceof Error
            ? error.message
            : "Couldn't load the audit log. Please try again."}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  const { entries } = data;

  return (
    <>
      {isError ? (
        <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3">
          <p className="text-destructive text-sm" role="alert">
            {error instanceof Error
              ? error.message
              : "Couldn't refresh the audit log. Showing the last loaded data."}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
      <section className="bg-card rounded-2xl border" aria-label="Platform audit entries">
        {entries.length === 0 ? (
          <p className="text-muted-foreground px-4 py-10 text-center text-sm">
            No platform actions recorded yet.
          </p>
        ) : (
          <ul className="divide-y">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-3 sm:px-5"
              >
                <span className="bg-muted rounded-md px-1.5 py-0.5 font-mono text-xs">
                  {entry.action}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm">
                  {entry.actorEmail}
                  {entry.targetType ? (
                    <span className="text-muted-foreground">
                      {" "}
                      → {entry.targetType}
                      {entry.targetId ? ` ${entry.targetId}` : ""}
                    </span>
                  ) : null}
                </span>
                <time className="text-muted-foreground shrink-0 text-xs tabular-nums">
                  {new Date(entry.createdAt).toLocaleString("en-GB", {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
