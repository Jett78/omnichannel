"use client";

import { Search, X } from "lucide-react";
import { useEffect, useState } from "react";

import { PaginationBar } from "@/components/pagination-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { WORKSPACES_DEFAULT_PARAMS } from "@/features/admin/admin-queries";
import { AdminTableSkeleton } from "@/features/admin/admin-skeletons";
import { OrganizationPicker } from "@/features/admin/organization-picker";
import { SortSelect, type AdminSortValue } from "@/features/admin/sort-select";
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

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "ACTIVE", label: "Active" },
  { value: "SUSPENDED", label: "Suspended" },
];

/**
 * Workspaces list: table like Users, SERVER-paginated (20/page)
 * with debounced search, server-side sort (newest/oldest/name),
 * status filter and an async organization picker filter (max 10).
 */
export function WorkspacesManager() {
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sort, setSort] = useState<AdminSortValue>(
    (WORKSPACES_DEFAULT_PARAMS.sort as AdminSortValue) ?? "newest",
  );
  const [statusFilter, setStatusFilter] = useState(WORKSPACES_DEFAULT_PARAMS.status ?? "ALL");
  const [organizationId, setOrganizationId] = useState("");

  const list = useServerList<AdminWorkspaceListRow>({
    endpoint: "/api/admin/workspaces",
    // Initial params match WORKSPACES_DEFAULT_PARAMS (search and
    // organizationId hash away when undefined) so the sidebar
    // prefetch hits this cache.
    params: {
      search: debouncedSearch.trim() || undefined,
      sort,
      status: statusFilter,
      organizationId: organizationId || undefined,
    },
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

  const filtersActive =
    debouncedSearch.trim() !== "" || statusFilter !== "ALL" || organizationId !== "";

  function clearFilters() {
    setSearch("");
    setDebouncedSearch("");
    setStatusFilter("ALL");
    setOrganizationId("");
    setPage(1);
  }

  return (
    <section className="bg-card rounded-2xl border" aria-label="Workspaces">
      <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3 sm:px-5">
        <div className="relative min-w-56 flex-1 sm:max-w-sm">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Label htmlFor="workspace-search" className="sr-only">
            Search workspaces
          </Label>
          <Input
            id="workspace-search"
            className="pl-8"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search workspace or organization…"
          />
        </div>
        <div className="w-56">
          <OrganizationPicker
            id="workspace-org-filter"
            value={organizationId}
            onChange={(next) => {
              setOrganizationId(next);
              setPage(1);
            }}
            placeholder="All organizations"
          />
        </div>
        <SortSelect
          id="workspace-sort"
          value={sort}
          onChange={(next) => {
            setSort(next);
            setPage(1);
          }}
        />
        <div className="flex flex-wrap gap-1.5" aria-label="Filter by status">
          {STATUS_FILTERS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              onClick={() => {
                setStatusFilter(value);
                setPage(1);
              }}
              className={
                statusFilter === value
                  ? "bg-indigo-600 rounded-full px-3 py-1 text-xs font-medium text-white"
                  : "bg-card text-muted-foreground hover:text-foreground rounded-full border px-3 py-1 text-xs font-medium"
              }
            >
              {label}
            </button>
          ))}
        </div>
        {filtersActive ? (
          <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
            <X className="size-4" />
            Clear filters
          </Button>
        ) : null}
        <span className="text-muted-foreground ml-auto text-xs tabular-nums">
          {list.loading ? "Loading…" : `${list.total} workspace${list.total === 1 ? "" : "s"}`}
        </span>
      </div>

      {list.loadError ? (
        <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
          <p className="text-destructive text-sm" role="alert">
            {list.loadError}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={list.retry}>
            Retry
          </Button>
        </div>
      ) : list.initialLoading ? (
        <AdminTableSkeleton />
      ) : list.total === 0 && !filtersActive ? (
        <p className="text-muted-foreground px-4 py-10 text-center text-sm">
          No workspaces yet. Create an organization first, then its workspace.
        </p>
      ) : list.items.length === 0 && !list.loading ? (
        <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
          <p className="text-muted-foreground text-sm">
            No workspaces match this search and filters.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
            Clear filters
          </Button>
        </div>
      ) : (
        <>
          <div className={list.loading ? "overflow-x-auto opacity-60" : "overflow-x-auto"}>
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="bg-muted/30 text-muted-foreground border-b text-left text-xs">
                  <th className="px-4 py-2.5 font-medium sm:px-5">Workspace</th>
                  <th className="px-3 py-2.5 font-medium">Organization</th>
                  <th className="px-3 py-2.5 font-medium">Owner</th>
                  <th className="px-3 py-2.5 font-medium">Members</th>
                  <th className="px-3 py-2.5 font-medium">Channels</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-3 py-2.5 font-medium">Created</th>
                  <th className="px-3 py-2.5 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {list.items.map((workspace) => (
                  <tr
                    key={workspace.id}
                    className={`hover:bg-muted/30 ${workspace.suspendedAt ? "opacity-60" : ""}`}
                  >
                    <td className="px-4 py-3 sm:px-5">
                      <p className="font-medium">{workspace.name}</p>
                      <p className="text-muted-foreground font-mono text-xs">/{workspace.slug}</p>
                      {workspace.suspendedAt ? (
                        <p className="text-muted-foreground text-xs">
                          Suspended {dateLabel(workspace.suspendedAt)}
                          {workspace.suspendedByEmail ? ` by ${workspace.suspendedByEmail}` : ""}
                          {workspace.suspensionReason ? ` — ${workspace.suspensionReason}` : ""}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-3 py-3">
                      <p className="font-medium">{workspace.organization.name}</p>
                      <p className="text-muted-foreground font-mono text-xs">
                        /{workspace.organization.slug}
                      </p>
                    </td>
                    <td className="px-3 py-3">
                      {workspace.owner ? (
                        <>
                          <p className="font-medium">{workspace.owner.name}</p>
                          <p className="text-muted-foreground text-xs break-all">
                            {workspace.owner.email}
                          </p>
                        </>
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400">No owner</span>
                      )}
                    </td>
                    <td className="px-3 py-3 tabular-nums">{workspace.memberCount}</td>
                    <td className="px-3 py-3 tabular-nums">{workspace.channelCount}</td>
                    <td className="px-3 py-3">
                      {workspace.suspendedAt ? (
                        <SuspendedBadge />
                      ) : (
                        <Badge variant="success">Active</Badge>
                      )}
                    </td>
                    <td className="text-muted-foreground px-3 py-3 whitespace-nowrap">
                      {dateLabel(workspace.createdAt)}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex justify-end">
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
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="border-t px-4 py-3 sm:px-5">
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
        </>
      )}
    </section>
  );
}
