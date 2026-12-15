"use client";

import { Check, CircleAlert, Gauge, Minus, Search, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { PaginationBar } from "@/components/pagination-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { USAGE_DEFAULT_PARAMS } from "@/features/admin/admin-queries";
import {
  enforcementLabel,
  formatLimit,
  formatUsageValue,
  subscriptionStatusBadgeVariant,
  subscriptionStatusLabel,
} from "@/features/admin/plan-format";
import { SortSelect, type AdminSortValue } from "@/features/admin/sort-select";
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
  maxUsagePercent: number;
  health: "OK" | "NEAR" | "OVER" | "NO_PLAN";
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

const filterSelectClass =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-9 w-full rounded-md border px-3 text-sm shadow-none outline-none focus-visible:ring-[3px] sm:w-auto";

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: "ALL", label: "All statuses" },
  { value: "ACTIVE", label: "Active" },
  { value: "PAST_DUE", label: "Past due" },
  { value: "READ_ONLY", label: "Read-only" },
  { value: "SUSPENDED", label: "Suspended" },
  { value: "NO_PLAN", label: "No plan" },
];

const HEALTH_FILTERS: { value: string; label: string }[] = [
  { value: "ALL", label: "All usage" },
  { value: "NEAR", label: "Near limit (≥80%)" },
  { value: "OVER", label: "Over limit" },
  { value: "NO_PLAN", label: "No plan" },
];

/**
 * Usage list: SERVER-paginated organizations (20/page) with
 * debounced search and usage-suited filters — plan, subscription
 * status, usage health (near/over limit, no plan) — plus sort
 * (newest/oldest/name/highest usage %). Entitlements/usage are
 * computed batched for the page only (bounded candidate set when
 * health or usage sort is active; the API flags truncation).
 */
export function UsageManager() {
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sort, setSort] = useState<AdminSortValue>(
    (USAGE_DEFAULT_PARAMS.sort as AdminSortValue) ?? "newest",
  );
  const [planFilter, setPlanFilter] = useState(USAGE_DEFAULT_PARAMS.plan ?? "ALL");
  const [statusFilter, setStatusFilter] = useState(USAGE_DEFAULT_PARAMS.status ?? "ALL");
  const [healthFilter, setHealthFilter] = useState(USAGE_DEFAULT_PARAMS.health ?? "ALL");

  const list = useServerList<AdminUsageRow>({
    endpoint: "/api/admin/usage",
    // Initial params match USAGE_DEFAULT_PARAMS (search hashes away
    // when undefined) so the sidebar prefetch hits this cache.
    params: {
      search: debouncedSearch.trim() || undefined,
      sort,
      plan: planFilter,
      status: statusFilter,
      health: healthFilter,
    },
    errorMessage: "Could not load usage.",
    queryKey: ["admin", "usage"],
  });
  const { setPage } = list;
  const plans = Array.isArray(list.meta.plans) ? (list.meta.plans as string[]) : [];
  const healthCapped = list.meta.healthCapped === true;
  const filtersActive =
    debouncedSearch.trim() !== "" ||
    planFilter !== "ALL" ||
    statusFilter !== "ALL" ||
    healthFilter !== "ALL";

  function clearFilters() {
    setSearch("");
    setDebouncedSearch("");
    setPlanFilter("ALL");
    setStatusFilter("ALL");
    setHealthFilter("ALL");
    setPage(1);
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, setPage]);

  return (
    <div className="flex flex-col gap-5">
      <section
        className="bg-card flex flex-wrap items-center gap-3 rounded-xl border p-4"
        aria-label="Search organizations"
      >
        <div className="relative min-w-56 flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Label htmlFor="usage-search" className="sr-only">
            Search organizations
          </Label>
          <Input
            id="usage-search"
            className="pl-8 shadow-none"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by organization name…"
          />
        </div>
        <div>
          <Label htmlFor="usage-plan-filter" className="sr-only">
            Filter by plan
          </Label>
          <select
            id="usage-plan-filter"
            className={filterSelectClass}
            value={planFilter}
            onChange={(e) => {
              setPlanFilter(e.target.value);
              setPage(1);
            }}
          >
            <option value="ALL">All plans</option>
            {plans.map((plan) => (
              <option key={plan} value={plan}>
                {plan}
              </option>
            ))}
            <option value="NO_PLAN">No plan</option>
          </select>
        </div>
        <div>
          <Label htmlFor="usage-status-filter" className="sr-only">
            Filter by subscription status
          </Label>
          <select
            id="usage-status-filter"
            className={filterSelectClass}
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
          >
            {STATUS_FILTERS.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="usage-health-filter" className="sr-only">
            Filter by usage health
          </Label>
          <select
            id="usage-health-filter"
            className={filterSelectClass}
            value={healthFilter}
            onChange={(e) => {
              setHealthFilter(e.target.value);
              setPage(1);
            }}
          >
            {HEALTH_FILTERS.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <SortSelect
          id="usage-sort"
          value={sort}
          includeUsage
          onChange={(next) => {
            setSort(next);
            setPage(1);
          }}
        />
        {filtersActive ? (
          <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
            <X className="size-4" />
            Clear filters
          </Button>
        ) : null}
        <span className="text-muted-foreground ml-auto text-xs tabular-nums" aria-live="polite">
          {list.loading ? "Loading…" : `${list.total} organization${list.total === 1 ? "" : "s"}`}
        </span>
        {healthCapped ? (
          <p className="text-muted-foreground w-full text-xs">
            Usage-health results cover the first 1,000 matching organizations — narrow the search or
            filters to see the rest.
          </p>
        ) : null}
      </section>

      {list.loadError ? (
        <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3">
          <CircleAlert className="text-destructive size-4 shrink-0" aria-hidden />
          <p className="text-destructive text-sm" role="alert">
            {list.loadError}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shadow-none"
            onClick={list.retry}
          >
            Retry
          </Button>
        </div>
      ) : null}

      {list.initialLoading ? (
        <div className="flex flex-col gap-5">
          <AdminListSkeleton rows={4} />
          <AdminListSkeleton rows={4} />
        </div>
      ) : (
        <div className={list.loading ? "flex flex-col gap-5 opacity-60" : "flex flex-col gap-5"}>
          {list.items.length === 0 ? (
            <Card className="rounded-xl py-5">
              <CardContent className="flex flex-col items-center gap-2 px-5 py-6 text-center">
                <Gauge className="text-muted-foreground size-5" aria-hidden />
                <p className="text-sm font-medium">No usage to show</p>
                <p className="text-muted-foreground max-w-sm text-sm">
                  {filtersActive
                    ? "No organizations match this search and filters."
                    : "No organizations yet. Create one on the Organizations page."}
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
              </CardContent>
            </Card>
          ) : null}

          {list.items.map(({ organization, effective, usage, maxUsagePercent, health }) => (
            <Card key={organization.id} className="gap-4 rounded-xl py-5">
              <CardHeader className="px-5">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle className="min-w-0 text-base tracking-tight">
                    <Link
                      href={`/admin/subscriptions/${organization.id}`}
                      className="focus-visible:ring-ring/50 block truncate rounded-sm outline-none hover:underline focus-visible:ring-[3px]"
                    >
                      {organization.name}
                    </Link>
                  </CardTitle>
                  {effective.plan ? (
                    <Badge variant="info">
                      {effective.plan.name} · v{effective.plan.version}
                    </Badge>
                  ) : (
                    <Badge variant="warning">No plan assigned</Badge>
                  )}
                  {effective.subscription ? (
                    <>
                      <Badge
                        variant={subscriptionStatusBadgeVariant(effective.subscription.status)}
                      >
                        {subscriptionStatusLabel(effective.subscription.status)}
                      </Badge>
                      <Badge variant="muted">
                        {enforcementLabel(effective.subscription.enforcementMode)} enforcement
                      </Badge>
                    </>
                  ) : null}
                  <span className="ml-auto">
                    {health === "OVER" ? (
                      <Badge variant="destructive">Over limit · {maxUsagePercent}%</Badge>
                    ) : health === "NEAR" ? (
                      <Badge variant="warning">Near limit · {maxUsagePercent}%</Badge>
                    ) : effective.plan ? (
                      <Badge variant="muted">Peak usage {maxUsagePercent}%</Badge>
                    ) : null}
                  </span>
                </div>
                <CardDescription className="text-xs tabular-nums">
                  {usage.seatsWithPending} seat{usage.seatsWithPending === 1 ? "" : "s"} in use
                  {usage.pendingInvitations > 0
                    ? ` (${usage.seats} members + ${usage.pendingInvitations} pending invitation${usage.pendingInvitations === 1 ? "" : "s"})`
                    : ""}{" "}
                  · {usage.channelsCounted} channels counted ({usage.channelsConnected} connected) ·{" "}
                  {usage.workspaces} workspace{usage.workspaces === 1 ? "" : "s"}
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4 px-5">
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
                                Override
                              </Badge>
                            ) : null}
                          </span>
                          <span
                            className={
                              over
                                ? "text-destructive shrink-0 font-semibold tabular-nums"
                                : "shrink-0 font-medium tabular-nums"
                            }
                          >
                            {typeof used === "number" ? formatUsageValue(key, used) : "—"} /{" "}
                            {formatLimit(key, limit)}
                            {percent !== null ? (
                              <span className="text-muted-foreground ml-1.5 text-xs font-normal">
                                {percent}%
                              </span>
                            ) : null}
                            {over ? <span className="sr-only"> — over limit</span> : null}
                          </span>
                        </div>
                        {percent !== null ? (
                          <div
                            className="bg-muted mt-1.5 h-1.5 overflow-hidden rounded-full"
                            role="progressbar"
                            aria-label={`${ENTITLEMENT_REGISTRY[key].label} usage`}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={percent}
                          >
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
                <div className="border-t pt-3.5">
                  <h4 className="text-muted-foreground text-[11px] font-semibold tracking-wide uppercase">
                    Features
                  </h4>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {FEATURE_KEYS.map((key) => (
                      <Badge
                        key={key}
                        variant={effective.values[key] ? "info" : "muted"}
                        title={ENTITLEMENT_REGISTRY[key].description}
                      >
                        {effective.values[key] ? <Check aria-hidden /> : <Minus aria-hidden />}
                        {ENTITLEMENT_REGISTRY[key].label}
                        {effective.values[key] ? "" : " — off"}
                      </Badge>
                    ))}
                  </div>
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
