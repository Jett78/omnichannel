"use client";

import { AlertCircle, Layers, Search, X } from "lucide-react";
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
    <section className="bg-card min-w-0 rounded-xl border" aria-label="Workspaces">
      <div className="flex flex-wrap items-center gap-3 border-b px-5 py-4 sm:px-6">
        <div className="relative min-w-0 flex-1 basis-56 sm:max-w-sm">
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
        <div className="w-full min-w-0 sm:w-56">
          <Label htmlFor="workspace-org-filter" className="sr-only">
            Filter by organization
          </Label>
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
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by status">
          {STATUS_FILTERS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={statusFilter === value}
              onClick={() => {
                setStatusFilter(value);
                setPage(1);
              }}
              className={
                statusFilter === value
                  ? value === "SUSPENDED"
                    ? "focus-visible:ring-ring/50 inline-flex h-8 items-center rounded-full bg-amber-500 px-3 text-xs font-medium text-white outline-none focus-visible:ring-[3px]"
                    : "bg-primary text-primary-foreground focus-visible:ring-ring/50 inline-flex h-8 items-center rounded-full px-3 text-xs font-medium outline-none focus-visible:ring-[3px]"
                  : "bg-card text-muted-foreground hover:text-foreground hover:border-primary/40 focus-visible:ring-ring/50 inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium outline-none transition-colors focus-visible:ring-[3px]"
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
        <div className="flex flex-col items-center gap-2 px-5 py-12 text-center">
          <span className="bg-destructive/10 text-destructive flex size-10 items-center justify-center rounded-xl">
            <AlertCircle className="size-5" aria-hidden="true" />
          </span>
          <p className="text-sm font-medium">Could not load workspaces</p>
          <p className="text-muted-foreground max-w-sm text-sm" role="alert">
            {list.loadError}
          </p>
          <Button type="button" variant="outline" size="sm" className="mt-1" onClick={list.retry}>
            Retry
          </Button>
        </div>
      ) : list.initialLoading ? (
        <AdminTableSkeleton />
      ) : list.total === 0 && !filtersActive ? (
        <div className="flex flex-col items-center gap-2 px-5 py-12 text-center">
          <span className="bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300 flex size-10 items-center justify-center rounded-xl">
            <Layers className="size-5" aria-hidden="true" />
          </span>
          <p className="text-sm font-medium">No workspaces yet</p>
          <p className="text-muted-foreground max-w-sm text-sm">
            Onboard a customer from the Organizations page — their first workspace is created with
            them.
          </p>
        </div>
      ) : list.items.length === 0 && !list.loading ? (
        <div className="flex flex-col items-center gap-2 px-5 py-12 text-center">
          <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-xl">
            <Search className="size-5" aria-hidden="true" />
          </span>
          <p className="text-sm font-medium">No matches</p>
          <p className="text-muted-foreground max-w-sm text-sm">
            No workspaces match this search and filters.
          </p>
          <Button type="button" variant="outline" size="sm" className="mt-1" onClick={clearFilters}>
            <X className="size-4" />
            Clear filters
          </Button>
        </div>
      ) : (
        <>
          <div
            aria-busy={list.loading || undefined}
            className={
              list.loading
                ? "overflow-x-auto [contain:paint] opacity-60 transition-opacity"
                : "overflow-x-auto [contain:paint] transition-opacity"
            }
          >
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="bg-muted/30 text-muted-foreground border-b text-left text-[11px] font-semibold tracking-wider uppercase">
                  <th scope="col" className="px-5 py-2.5 sm:px-6">
                    Workspace
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    Organization
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    Owner
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right">
                    Members
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right">
                    Channels
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    Status
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    Created
                  </th>
                  <th scope="col" className="px-5 py-2.5 text-right sm:px-6">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {list.items.map((workspace) => (
                  <tr
                    key={workspace.id}
                    className={`hover:bg-muted/30 transition-colors ${workspace.suspendedAt ? "opacity-60" : ""}`}
                  >
                    <td className="px-5 py-3 sm:px-6">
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
                        <Badge variant="warning">No owner</Badge>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">{workspace.memberCount}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{workspace.channelCount}</td>
                    <td className="px-3 py-3">
                      {workspace.suspendedAt ? (
                        <SuspendedBadge />
                      ) : (
                        <Badge variant="success">Active</Badge>
                      )}
                    </td>
                    <td className="text-muted-foreground px-3 py-3 whitespace-nowrap tabular-nums">
                      {dateLabel(workspace.createdAt)}
                    </td>
                    <td className="px-5 py-3 sm:px-6">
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
          <div className="border-t px-5 py-3.5 sm:px-6">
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
