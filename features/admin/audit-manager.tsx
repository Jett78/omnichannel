"use client";

import { Search, X } from "lucide-react";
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

function actionLabel(action: string): string {
  const known = ACTION_LABELS[action];
  if (known) return known;
  const words = action.replace(/[._]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : action;
}

function metadataSummary(metadata: unknown): string | null {
  if (metadata === null || metadata === undefined) return null;
  const text = typeof metadata === "string" ? metadata : JSON.stringify(metadata);
  if (!text || text === "{}" || text === "null") return null;
  return text.length > 140 ? `${text.slice(0, 140)}…` : text;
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
    typeof meta.retentionDays === "number" && meta.retentionDays > 0
      ? meta.retentionDays
      : 365;
  const retentionLabel =
    retentionDays === 365 ? "1 year" : `${retentionDays} days`;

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

  if (initialLoading) return <AdminListSkeleton rows={8} />;

  return (
    <>
      {loadError ? (
        <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3">
          <p className="text-destructive text-sm" role="alert">
            {loadError}
            {items.length > 0 ? " Showing the last loaded data." : ""}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={retry}>
            Retry
          </Button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-end gap-3">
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
            className="pl-8"
          />
        </div>
        <div>
          <Label htmlFor="audit-action-filter" className="sr-only">
            Filter by action
          </Label>
          <select
            id="audit-action-filter"
            className="border-input bg-background h-9 rounded-md border px-3 text-sm"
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
            className="mt-1 h-9 w-auto"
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
            className="mt-1 h-9 w-auto"
          />
        </div>
        {filtersActive ? (
          <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
            <X className="size-4" />
            Clear filters
          </Button>
        ) : null}
      </div>

      <p className="text-muted-foreground text-xs">
        Entries older than {retentionLabel} are automatically deleted.
      </p>

      <section className="bg-card rounded-2xl border" aria-label="Platform audit entries">
        {items.length === 0 ? (
          <p className="text-muted-foreground px-4 py-10 text-center text-sm">
            {filtersActive
              ? "No audit entries match these filters."
              : "No platform actions recorded yet."}
          </p>
        ) : (
          <>
            <ul className="divide-y">
              {items.map((entry) => {
                const summary = metadataSummary(entry.metadata);
                return (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-3 sm:px-5"
                  >
                    <span className="bg-muted rounded-md px-1.5 py-0.5 text-xs font-medium">
                      {actionLabel(entry.action)}
                    </span>
                    <span className="text-muted-foreground font-mono text-[11px]">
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
                      {summary ? (
                        <span className="text-muted-foreground block truncate font-mono text-[11px]">
                          {summary}
                        </span>
                      ) : null}
                    </span>
                    <time className="text-muted-foreground shrink-0 text-xs tabular-nums">
                      {new Date(entry.createdAt).toLocaleString("en-GB", {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                  </li>
                );
              })}
            </ul>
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
    </>
  );
}
