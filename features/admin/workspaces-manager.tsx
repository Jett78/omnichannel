"use client";

import { Building2, Layers, Search, X } from "lucide-react";
import { useEffect, useState } from "react";

import { PaginationBar } from "@/components/pagination-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AdminListSkeleton } from "@/features/admin/admin-skeletons";
import {
  ADMIN_PAGE_SIZE,
  SEARCH_DEBOUNCE_MS,
  useServerList,
} from "@/features/admin/use-server-list";
import { SuspendedBadge, WorkspaceAdminActions } from "@/features/admin/workspace-admin-actions";

export interface AdminWorkspaceListRow {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  suspendedAt: string | null;
  suspendedByEmail: string | null;
  suspensionReason: string | null;
  organization: { id: string; name: string; slug: string };
  owner: { id: string; name: string; email: string } | null;
  memberCount: number;
  channelCount: number;
}

function dateLabel(value: string): string {
  return new Date(value).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/**
 * Workspaces list: SERVER-paginated (20/page) with debounced search
 * by workspace/organization name. Rows arrive ordered by
 * organization name, so grouping under organization headers stays
 * contiguous within the page.
 */
export function WorkspacesManager() {
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  const list = useServerList<AdminWorkspaceListRow>({
    endpoint: "/api/admin/workspaces",
    // Initial params match WORKSPACES_DEFAULT_PARAMS (search hashes
    // away when undefined) so the sidebar prefetch hits this cache.
    params: { search: debouncedSearch.trim() || undefined },
    errorMessage: "Could not load workspaces.",
    queryKey: ["admin", "workspaces"],
  });
  const { setPage } = list;

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, setPage]);

  const groups = new Map<
    string,
    { organization: AdminWorkspaceListRow["organization"]; workspaces: AdminWorkspaceListRow[] }
  >();
  for (const workspace of list.items) {
    const group = groups.get(workspace.organization.id) ?? {
      organization: workspace.organization,
      workspaces: [],
    };
    group.workspaces.push(workspace);
    groups.set(workspace.organization.id, group);
  }

  return (
    <div className="flex flex-col gap-6">
      <section
        className="bg-card flex flex-wrap items-center gap-3 rounded-2xl border p-4 sm:p-5"
        aria-label="Search workspaces"
      >
        <div className="relative min-w-56 flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Label htmlFor="workspace-search" className="sr-only">
            Search workspaces
          </Label>
          <Input
            id="workspace-search"
            className="pl-8"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by workspace or organization name…"
          />
        </div>
        {debouncedSearch.trim() ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearch("");
              setDebouncedSearch("");
              setPage(1);
            }}
          >
            <X className="size-4" />
            Clear search
          </Button>
        ) : null}
        <span className="text-muted-foreground ml-auto text-xs tabular-nums">
          {list.loading ? "Loading…" : `${list.total} workspace${list.total === 1 ? "" : "s"}`}
        </span>
      </section>

      {list.loadError ? (
        <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3">
          <p className="text-destructive text-sm" role="alert">
            {list.loadError}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={list.retry}>
            Retry
          </Button>
        </div>
      ) : null}

      {list.initialLoading ? (
        <AdminListSkeleton />
      ) : (
        <div className={list.loading ? "flex flex-col gap-6 opacity-60" : "flex flex-col gap-6"}>
          {list.items.length === 0 ? (
            <p className="text-muted-foreground bg-card rounded-2xl border px-4 py-10 text-center text-sm">
              {debouncedSearch.trim()
                ? "No workspaces match this search."
                : "No workspaces yet. Create an organization first, then its workspace."}
            </p>
          ) : (
            [...groups.values()].map(({ organization, workspaces }) => (
              <section
                key={organization.id}
                className="bg-card rounded-2xl border"
                aria-label={`Workspaces of ${organization.name}`}
              >
                <div className="bg-muted/30 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-t-2xl border-b px-4 py-3.5 sm:px-5">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300">
                    <Building2 className="size-4.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <span className="text-muted-foreground block text-[11px] font-semibold tracking-wider uppercase">
                      Organization
                    </span>
                    <h3 className="truncate text-sm font-semibold">{organization.name}</h3>
                  </div>
                  <span className="bg-muted text-muted-foreground shrink-0 rounded-full px-2 py-0.5 text-xs font-medium tabular-nums">
                    {workspaces.length} workspace{workspaces.length === 1 ? "" : "s"}
                    {list.totalPages > 1 ? " on this page" : ""}
                  </span>
                </div>

                <ul className="divide-y">
                  {workspaces.map((workspace) => (
                    <li
                      key={workspace.id}
                      className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 sm:px-5 ${
                        workspace.suspendedAt ? "opacity-60" : ""
                      }`}
                    >
                      <span className="bg-muted/40 text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-lg border">
                        <Layers className="size-4" />
                      </span>
                      <span className="min-w-0 flex-1 basis-48">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="truncate text-sm font-medium">{workspace.name}</span>
                          {workspace.suspendedAt ? <SuspendedBadge /> : null}
                        </span>
                        <span className="text-muted-foreground block truncate font-mono text-xs">
                          /{workspace.slug}
                        </span>
                        {workspace.suspendedAt ? (
                          <span className="text-muted-foreground block truncate text-xs">
                            Suspended {dateLabel(workspace.suspendedAt)}
                            {workspace.suspendedByEmail ? ` by ${workspace.suspendedByEmail}` : ""}
                            {workspace.suspensionReason ? ` — ${workspace.suspensionReason}` : ""}
                          </span>
                        ) : null}
                      </span>
                      <span className="text-muted-foreground min-w-0 text-xs">
                        {workspace.owner ? (
                          <>
                            Owner{" "}
                            <span className="text-foreground font-medium">
                              {workspace.owner.name}
                            </span>{" "}
                            <span className="break-all">({workspace.owner.email})</span>
                          </>
                        ) : (
                          <span className="text-amber-600 dark:text-amber-400">No owner</span>
                        )}
                      </span>
                      <span className="text-muted-foreground ml-auto shrink-0 text-xs tabular-nums">
                        {workspace.memberCount} member{workspace.memberCount === 1 ? "" : "s"} ·{" "}
                        {workspace.channelCount} channel{workspace.channelCount === 1 ? "" : "s"} ·{" "}
                        {dateLabel(workspace.createdAt)}
                      </span>
                      <WorkspaceAdminActions
                        onChanged={list.reload}
                        workspace={{
                          id: workspace.id,
                          name: workspace.name,
                          slug: workspace.slug,
                          suspendedAt: workspace.suspendedAt,
                          suspendedByEmail: workspace.suspendedByEmail,
                          suspensionReason: workspace.suspensionReason,
                          owner: workspace.owner,
                        }}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      )}

      <PaginationBar
        page={list.page}
        pageCount={list.totalPages}
        onPageChange={setPage}
        summary={
          list.total > 0
            ? `Showing ${(list.page - 1) * ADMIN_PAGE_SIZE + 1}–${Math.min(list.page * ADMIN_PAGE_SIZE, list.total)} of ${list.total} workspaces`
            : undefined
        }
      />
    </div>
  );
}
