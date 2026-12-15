"use client";

import { Search, X } from "lucide-react";
import { useEffect, useState } from "react";

import { PaginationBar } from "@/components/pagination-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatLimit, formatUsageValue } from "@/features/admin/plan-format";
import { AdminListSkeleton } from "@/features/admin/admin-skeletons";
import {
  ADMIN_PAGE_SIZE,
  SEARCH_DEBOUNCE_MS,
  useServerList,
} from "@/features/admin/use-server-list";
import {
  ENTITLEMENT_REGISTRY,
  FEATURE_KEYS,
  QUANTITY_KEYS,
  type EntitlementKey,
} from "@/lib/entitlements-registry";

export interface AdminUsageRow {
  organization: { id: string; name: string; slug: string };
  effective: {
    plan: { id: string; code: string; version: number; name: string } | null;
    subscription: { status: string; enforcementMode: string } | null;
    values: Record<EntitlementKey, number | boolean | null>;
    sources: Record<EntitlementKey, string>;
  };
  usage: {
    seats: number;
    pendingInvitations: number;
    seatsWithPending: number;
    channelsConnected: number;
    channelsCounted: number;
    workspaces: number;
    byKey: Partial<Record<EntitlementKey, number>>;
  };
}

/**
 * Usage list: SERVER-paginated organizations (20/page) with
 * debounced search; entitlements/usage are computed batched for
 * the page only.
 */
export function UsageManager() {
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  const list = useServerList<AdminUsageRow>({
    endpoint: "/api/admin/usage",
    // Initial params match USAGE_DEFAULT_PARAMS (search hashes away
    // when undefined) so the sidebar prefetch hits this cache.
    params: { search: debouncedSearch.trim() || undefined },
    errorMessage: "Could not load usage.",
    queryKey: ["admin", "usage"],
  });
  const { setPage } = list;

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, setPage]);

  return (
    <div className="flex flex-col gap-6">
      <section
        className="bg-card flex flex-wrap items-center gap-3 rounded-2xl border p-4 sm:p-5"
        aria-label="Search organizations"
      >
        <div className="relative min-w-56 flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Label htmlFor="usage-search" className="sr-only">
            Search organizations
          </Label>
          <Input
            id="usage-search"
            className="pl-8"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by organization name…"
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
          {list.loading ? "Loading…" : `${list.total} organization${list.total === 1 ? "" : "s"}`}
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
        <div className="flex flex-col gap-6">
          <AdminListSkeleton rows={4} />
          <AdminListSkeleton rows={4} />
        </div>
      ) : (
        <div className={list.loading ? "flex flex-col gap-6 opacity-60" : "flex flex-col gap-6"}>
          {list.items.length === 0 ? (
            <Card>
              <CardContent className="text-muted-foreground py-8 text-center text-sm">
                {debouncedSearch.trim()
                  ? "No organizations match this search."
                  : "No organizations yet. Create one on the Organizations page."}
              </CardContent>
            </Card>
          ) : null}

          {list.items.map(({ organization, effective, usage }) => (
            <Card key={organization.id}>
              <CardHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle>{organization.name}</CardTitle>
                  {effective.plan ? (
                    <Badge variant="info">
                      {effective.plan.name} ({effective.plan.code} v{effective.plan.version})
                    </Badge>
                  ) : (
                    <Badge variant="warning">No plan assigned</Badge>
                  )}
                  {effective.subscription ? (
                    <>
                      <Badge
                        variant={effective.subscription.status === "ACTIVE" ? "success" : "warning"}
                      >
                        {effective.subscription.status}
                      </Badge>
                      <Badge variant="muted">{effective.subscription.enforcementMode}</Badge>
                    </>
                  ) : null}
                </div>
                <CardDescription>
                  {usage.seatsWithPending} seat{usage.seatsWithPending === 1 ? "" : "s"} in use
                  {usage.pendingInvitations > 0
                    ? ` (${usage.seats} members + ${usage.pendingInvitations} pending invitation${usage.pendingInvitations === 1 ? "" : "s"})`
                    : ""}{" "}
                  · {usage.channelsCounted} channels counted ({usage.channelsConnected} connected) ·{" "}
                  {usage.workspaces} workspace{usage.workspaces === 1 ? "" : "s"}
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="grid gap-x-8 gap-y-3 md:grid-cols-2">
                  {QUANTITY_KEYS.map((key) => {
                    const limit = effective.values[key];
                    const used = usage.byKey[key];
                    const over =
                      typeof limit === "number" && typeof used === "number" && used > limit;
                    const percent =
                      typeof limit === "number" && limit > 0 && typeof used === "number"
                        ? Math.min(100, Math.round((used / limit) * 100))
                        : null;
                    return (
                      <div key={key}>
                        <div className="flex items-baseline justify-between gap-2 text-sm">
                          <span className="text-muted-foreground">
                            {ENTITLEMENT_REGISTRY[key].label}
                            {effective.sources[key] === "override" ? (
                              <Badge variant="outline" className="ml-2">
                                override
                              </Badge>
                            ) : effective.sources[key] === "addon" ? (
                              <Badge variant="outline" className="ml-2">
                                +add-on
                              </Badge>
                            ) : null}
                          </span>
                          <span className={over ? "text-destructive font-semibold" : "font-medium"}>
                            {typeof used === "number" ? formatUsageValue(key, used) : "—"} /{" "}
                            {formatLimit(key, limit)}
                            {over ? " — over limit" : ""}
                          </span>
                        </div>
                        {percent !== null ? (
                          <div className="bg-muted mt-1.5 h-1.5 overflow-hidden rounded-full">
                            <div
                              className={
                                over
                                  ? "bg-destructive h-full rounded-full"
                                  : percent >= 80
                                    ? "bg-amber-500 h-full rounded-full"
                                    : "bg-primary h-full rounded-full"
                              }
                              style={{ width: `${percent}%` }}
                            />
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {FEATURE_KEYS.map((key) => (
                    <Badge
                      key={key}
                      variant={effective.values[key] ? "info" : "muted"}
                      title={ENTITLEMENT_REGISTRY[key].description}
                    >
                      {ENTITLEMENT_REGISTRY[key].label}
                      {effective.values[key] ? "" : " — off"}
                    </Badge>
                  ))}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <PaginationBar
        page={list.page}
        pageCount={list.totalPages}
        onPageChange={setPage}
        summary={
          list.total > 0
            ? `Showing ${(list.page - 1) * ADMIN_PAGE_SIZE + 1}–${Math.min(list.page * ADMIN_PAGE_SIZE, list.total)} of ${list.total} organizations`
            : undefined
        }
      />
    </div>
  );
}
