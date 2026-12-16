"use client";

import { CircleAlert, ScrollText, Search, SearchX, X } from "lucide-react";
import { useEffect, useState } from "react";

import { PaginationBar } from "@/components/pagination-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AUDIT_DEFAULT_PARAMS } from "@/features/admin/admin-queries";
import { AdminListSkeleton } from "@/features/admin/admin-skeletons";
import {
  ADMIN_PAGE_SIZE,
  SEARCH_DEBOUNCE_MS,
  useServerList,
} from "@/features/admin/use-server-list";

interface AuditEntry {
  id: string;
  action: string;
  actorEmail: string;
  targetType: string | null;
  targetId: string | null;
  metadata: unknown;
  /** ISO date string from /api/admin/audit. */
  createdAt: string;
}

/** Human labels for known platform actions; unknown ones humanize. */
const ACTION_LABELS: Record<string, string> = {
  "customer.onboarded": "Customer onboarded",
  "entitlement.override_created": "Override granted",
  "entitlement.override_deleted": "Override removed",
  "organization.created": "Organization created",
  "organization.deleted": "Organization deleted",
  "organization.purged": "Organization purged",
  "organization.restored": "Organization restored",
  "plan.archived": "Plan archived",
  "plan.created": "Plan created",
  "plan.deleted": "Plan deleted",
  "plan.deleted_permanently": "Plan permanently deleted",
  "plan.published": "Plan published",
  "plan.unarchived": "Plan unarchived",
  "plan.updated": "Plan updated",
  "platform_admin.granted": "Platform admin granted",
  "platform_admin.revoked": "Platform admin revoked",
  "subscription.assigned": "Plan assigned",
  "subscription.lifecycle_transition": "Subscription lifecycle",
  "subscription.updated": "Subscription updated",
  "user.created": "User created",
  "user.deleted": "User deleted",
  "user.set_password_resent": "Set-password resent",
  "workspace.created": "Workspace created",
  "workspace.resumed": "Workspace resumed",
  "workspace.suspended": "Workspace suspended",
  "workspace.updated": "Workspace updated",
};

export function actionLabel(action: string): string {
  const known = ACTION_LABELS[action];
  if (known) return known;
  const words = action.replace(/[._]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : action;
}

function humanizeKey(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[._-]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

function metadataValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.map(metadataValue).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * Metadata as readable "Label: value" pairs (max 3 shown) instead
 * of raw JSON. The full payload stays available via the title.
 */
function metadataPairs(
  metadata: unknown,
): { pairs: { label: string; value: string }[]; extra: number; full: string } | null {
  if (metadata === null || metadata === undefined) return null;
  if (typeof metadata === "string") {
    return metadata.trim()
      ? { pairs: [{ label: "Details", value: metadata }], extra: 0, full: metadata }
      : null;
  }
  if (typeof metadata !== "object") return null;
  const entries = Object.entries(metadata as Record<string, unknown>).filter(
    ([, value]) => value !== null && value !== undefined && value !== "",
  );
  if (entries.length === 0) return null;
  return {
    pairs: entries.slice(0, 3).map(([key, value]) => ({
      label: humanizeKey(key),
      value: metadataValue(value),
    })),
    extra: Math.max(0, entries.length - 3),
    full: JSON.stringify(metadata),
  };
}

function targetLabel(entry: AuditEntry): string | null {
  if (!entry.targetType) return null;
  return humanizeKey(entry.targetType);
}

/**
 * Platform audit log: server-paginated superadmin actions from
 * GET /api/admin/audit via useServerList (React Query,
 * keepPreviousData). Search (actor/action/target/metadata), action
 * filter and date range all run in the database; changing any of
 * them resets to page 1.
 */
export function AuditManager() {
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [actionFilter, setActionFilter] = useState(AUDIT_DEFAULT_PARAMS.action ?? "ALL");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const { items, total, totalPages, page, setPage, meta, initialLoading, loadError, retry } =
    useServerList<AuditEntry>({
      endpoint: "/api/admin/audit",
      queryKey: ["admin", "audit"],
      params: {
        search: debouncedSearch.trim() || undefined,
        action: actionFilter,
        from: from || undefined,
        to: to || undefined,
      },
      errorMessage: "Could not load the audit log.",
    });
  const actions = Array.isArray(meta.actions) ? (meta.actions as string[]) : [];
  const retentionDays =
    typeof meta.retentionDays === "number" && meta.retentionDays > 0 ? meta.retentionDays : 365;
  const retentionLabel = retentionDays === 365 ? "1 year" : `${retentionDays} days`;

  // Debounce search typing into one server request.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, setPage]);

  const filtersActive =
    debouncedSearch.trim() !== "" || actionFilter !== "ALL" || from !== "" || to !== "";

  function clearFilters() {
    setSearch("");
    setDebouncedSearch("");
    setActionFilter("ALL");
    setFrom("");
    setTo("");
    setPage(1);
  }

  return (
    <div className="flex flex-col gap-4">
      {loadError ? (
        <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3">
          <CircleAlert className="text-destructive size-4 shrink-0" aria-hidden />
          <p className="text-destructive text-sm" role="alert">
            {loadError}
            {items.length > 0 ? " Showing the last loaded data." : ""}
          </p>
          <Button type="button" variant="outline" size="sm" className="shadow-none" onClick={retry}>
            Retry
          </Button>
        </div>
      ) : null}

      <section
        className="bg-card flex flex-wrap items-end gap-3 rounded-xl border p-4"
        aria-label="Filter audit log"
      >
        <div className="relative min-w-56 flex-1 sm:max-w-sm">
          <Label htmlFor="audit-search" className="sr-only">
            Search audit log
          </Label>
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input
            id="audit-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search actor, action, target…"
            className="pl-8 shadow-none"
          />
        </div>
        <div>
          <Label htmlFor="audit-action-filter" className="sr-only">
            Filter by action
          </Label>
          <select
            id="audit-action-filter"
            className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-9 w-full rounded-md border px-3 text-sm shadow-none outline-none focus-visible:ring-[3px] sm:w-auto"
            value={actionFilter}
            onChange={(e) => {
              setActionFilter(e.target.value);
              setPage(1);
            }}
          >
            <option value="ALL">All actions</option>
            {actions.map((action) => (
              <option key={action} value={action}>
                {actionLabel(action)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="audit-from" className="text-muted-foreground text-xs">
            From
          </Label>
          <Input
            id="audit-from"
            type="date"
            value={from}
            max={to || undefined}
            onChange={(e) => {
              setFrom(e.target.value);
              setPage(1);
            }}
            className="mt-1 h-9 w-full shadow-none tabular-nums sm:w-auto"
          />
        </div>
        <div>
          <Label htmlFor="audit-to" className="text-muted-foreground text-xs">
            To
          </Label>
          <Input
            id="audit-to"
            type="date"
            value={to}
            min={from || undefined}
            onChange={(e) => {
              setTo(e.target.value);
              setPage(1);
            }}
            className="mt-1 h-9 w-full shadow-none tabular-nums sm:w-auto"
          />
        </div>
        {filtersActive ? (
          <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
            <X className="size-4" />
            Clear filters
          </Button>
        ) : null}
        <span
          className="text-muted-foreground ml-auto pb-2 text-xs tabular-nums"
          aria-live="polite"
        >
          {total} entr{total === 1 ? "y" : "ies"}
        </span>
        <p className="text-muted-foreground w-full text-xs">
          Entries older than {retentionLabel} are automatically deleted.
        </p>
      </section>

      {initialLoading ? (
        <AdminListSkeleton rows={8} />
      ) : (
        <section
          className="bg-card overflow-hidden rounded-xl border"
          aria-label="Platform audit entries"
        >
          {items.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
              {filtersActive ? (
                <SearchX className="text-muted-foreground size-5" aria-hidden />
              ) : (
                <ScrollText className="text-muted-foreground size-5" aria-hidden />
              )}
              <p className="text-sm font-medium">
                {filtersActive ? "No entries match these filters" : "No actions recorded yet"}
              </p>
              <p className="text-muted-foreground max-w-sm text-sm">
                {filtersActive
                  ? "Try a different search, action, or date range."
                  : "Platform actions such as plan changes and grants will appear here."}
              </p>
              {filtersActive ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-1 shadow-none"
                  onClick={clearFilters}
                >
                  Clear filters
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[820px] text-sm">
                  <thead>
                    <tr className="bg-muted/30 text-muted-foreground border-b text-left text-[11px] tracking-wide uppercase">
                      <th scope="col" className="px-4 py-2.5 font-medium sm:px-5">
                        Action
                      </th>
                      <th scope="col" className="px-3 py-2.5 font-medium">
                        Actor
                      </th>
                      <th scope="col" className="px-3 py-2.5 font-medium">
                        Target
                      </th>
                      <th scope="col" className="px-3 py-2.5 font-medium">
                        Details
                      </th>
                      <th
                        scope="col"
                        className="px-3 py-2.5 pr-4 font-medium whitespace-nowrap sm:pr-5"
                      >
                        When
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {items.map((entry) => {
                      const meta = metadataPairs(entry.metadata);
                      const target = targetLabel(entry);
                      return (
                        <tr key={entry.id} className="hover:bg-muted/30 align-top">
                          <td className="px-4 py-3 sm:px-5">
                            <span className="bg-muted inline-block rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap">
                              {actionLabel(entry.action)}
                            </span>
                          </td>
                          <td className="max-w-48 px-3 py-3">
                            <span className="block truncate" title={entry.actorEmail}>
                              {entry.actorEmail}
                            </span>
                          </td>
                          <td className="max-w-44 px-3 py-3">
                            {target ? (
                              <>
                                <span className="block font-medium">{target}</span>
                                {entry.targetId ? (
                                  <span
                                    className="text-muted-foreground block truncate font-mono text-[11px]"
                                    title={entry.targetId}
                                  >
                                    {entry.targetId}
                                  </span>
                                ) : null}
                              </>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="max-w-72 px-3 py-3">
                            {meta ? (
                              <span className="block" title={meta.full}>
                                {meta.pairs.map((pair) => (
                                  <span key={pair.label} className="block truncate text-xs">
                                    <span className="text-muted-foreground">{pair.label}:</span>{" "}
                                    <span className="font-medium">{pair.value}</span>
                                  </span>
                                ))}
                                {meta.extra > 0 ? (
                                  <span className="text-muted-foreground block text-xs">
                                    +{meta.extra} more
                                  </span>
                                ) : null}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="px-3 py-3 pr-4 whitespace-nowrap sm:pr-5">
                            <time
                              dateTime={entry.createdAt}
                              className="text-muted-foreground text-xs tabular-nums"
                            >
                              {new Date(entry.createdAt).toLocaleString("en-GB", {
                                day: "numeric",
                                month: "short",
                                year: "numeric",
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </time>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="border-t px-4 py-3 sm:px-5">
                <PaginationBar
                  page={page}
                  pageCount={totalPages}
                  onPageChange={setPage}
                  summary={
                    <>
                      Showing {(page - 1) * ADMIN_PAGE_SIZE + 1}–
                      {Math.min(page * ADMIN_PAGE_SIZE, total)} of {total} entr
                      {total === 1 ? "y" : "ies"}
                    </>
                  }
                />
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
