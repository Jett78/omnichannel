"use client";

import { Building2, ChevronRight, Search, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import { PaginationBar } from "@/components/pagination-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  invalidateAdminQueries,
  SUBSCRIPTIONS_DEFAULT_PARAMS,
} from "@/features/admin/admin-queries";
import { AdminTableSkeleton } from "@/features/admin/admin-skeletons";
import { adminFetch, formatLimit, formatNpr } from "@/features/admin/plan-format";
import {
  ADMIN_PAGE_SIZE,
  SEARCH_DEBOUNCE_MS,
  useServerList,
} from "@/features/admin/use-server-list";
import { ENTITLEMENT_KEYS, ENTITLEMENT_REGISTRY, QUANTITY_KEYS } from "@/lib/entitlements-registry";

export interface AdminSubscriptionRow {
  organization: { id: string; name: string; slug: string };
  subscription: {
    id: string;
    plan: { id: string; code: string; version: number; name: string };
    status: string;
    billingInterval: string;
    enforcementMode: string;
    currentPeriodEndLabel: string | null;
    trialEndsAtLabel: string | null;
    pendingPlanId: string | null;
    pendingInterval: string | null;
    addons: { key: string; quantity: number }[];
  } | null;
  overrides: {
    id: string;
    workspaceId: string | null;
    key: string;
    value: number | boolean | null;
    reason: string;
    expiresAtLabel: string | null;
  }[];
}

export interface AdminSubscriptionSummaryRow extends AdminSubscriptionRow {
  usageSummary: {
    seats: number;
    seatsLimit: number | boolean | null;
    channels: number;
    channelsLimit: number | boolean | null;
  };
  openInvoiceCount: number;
  openInvoiceTotal: number;
}

export interface PublishedPlanOption {
  id: string;
  code: string;
  version: number;
  name: string;
  trialDays: number;
  prices: { interval: string; amount: number }[];
}

interface PlanChangeQuote {
  direction: "upgrade" | "downgrade" | "same";
  currentPrice: number;
  newPrice: number;
  prorationCredit: number;
  dueNow: number;
  remainingDays: number;
}

const selectClass = "border-input bg-background mt-1.5 h-9 w-full rounded-md border px-3 text-sm";
const STATUSES = ["TRIALING", "ACTIVE", "PAST_DUE", "READ_ONLY", "SUSPENDED", "CANCELLED"];

function statusBadgeVariant(status: string) {
  return status === "ACTIVE"
    ? ("success" as const)
    : status === "TRIALING"
      ? ("info" as const)
      : status === "CANCELLED"
        ? ("muted" as const)
        : ("warning" as const);
}

function usageLabel(usage: number, limit: number | boolean | null) {
  return typeof limit === "number" ? `${usage} / ${limit}` : `${usage} / ∞`;
}

/** Raw API row (ISO dates) → rendered row (date labels). */
export interface AdminSubscriptionSummaryApiRow {
  organization: { id: string; name: string; slug: string };
  subscription: {
    id: string;
    plan: { id: string; code: string; version: number; name: string };
    status: string;
    billingInterval: string;
    enforcementMode: string;
    currentPeriodEnd: string | Date | null;
    trialEndsAt: string | Date | null;
    pendingPlanId: string | null;
    pendingInterval: string | null;
    addons: { key: string; quantity: number }[];
  } | null;
  overrides: {
    id: string;
    workspaceId: string | null;
    key: string;
    value: number | boolean | null;
    reason: string;
    expiresAt: string | Date | null;
  }[];
  usageSummary: AdminSubscriptionSummaryRow["usageSummary"];
  openInvoiceCount: number;
  openInvoiceTotal: number;
}

function label(value: string | Date | null): string | null {
  return value
    ? new Date(value).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : null;
}

export function toSubscriptionSummaryRow(
  row: AdminSubscriptionSummaryApiRow,
): AdminSubscriptionSummaryRow {
  return {
    organization: row.organization,
    subscription: row.subscription
      ? {
          id: row.subscription.id,
          plan: row.subscription.plan,
          status: row.subscription.status,
          billingInterval: row.subscription.billingInterval,
          enforcementMode: row.subscription.enforcementMode,
          currentPeriodEndLabel: label(row.subscription.currentPeriodEnd),
          trialEndsAtLabel: label(row.subscription.trialEndsAt),
          pendingPlanId: row.subscription.pendingPlanId,
          pendingInterval: row.subscription.pendingInterval,
          addons: row.subscription.addons,
        }
      : null,
    overrides: row.overrides.map((override) => ({
      id: override.id,
      workspaceId: override.workspaceId,
      key: override.key,
      value: override.value,
      reason: override.reason,
      expiresAtLabel: label(override.expiresAt),
    })),
    usageSummary: row.usageSummary,
    openInvoiceCount: row.openInvoiceCount,
    openInvoiceTotal: row.openInvoiceTotal,
  };
}

/**
 * Subscriptions table: one summary row per organization; click a
 * row for the full detail page. Status filter chips + lifecycle
 * sweep live here; everything else is inside the detail.
 */
export function SubscriptionsTable() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<string>("ALL");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [pending, setPending] = useState(false);
  const [lifecycleResult, setLifecycleResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filters = ["ALL", "TRIALING", "ACTIVE", "PAST_DUE", "READ_ONLY", "SUSPENDED", "NO_PLAN"];

  // SERVER-paginated (20/page): search + status filter run in the
  // database; usage is computed for the page's organizations only.
  // Stable mapper: useServerList runs it in React Query `select`
  // over the raw cached response (shared with the sidebar prefetch).
  const mapItem = useCallback(
    (row: AdminSubscriptionSummaryRow) =>
      toSubscriptionSummaryRow(row as unknown as AdminSubscriptionSummaryApiRow),
    [],
  );
  const list = useServerList<AdminSubscriptionSummaryRow>({
    endpoint: "/api/admin/subscriptions",
    // Initial params match SUBSCRIPTIONS_DEFAULT_PARAMS (search
    // hashes away when undefined) so the sidebar prefetch hits.
    params: {
      search: debouncedSearch.trim() || undefined,
      status: filter === "ALL" ? SUBSCRIPTIONS_DEFAULT_PARAMS.status : filter,
    },
    mapItem,
    errorMessage: "Could not load subscriptions.",
    queryKey: ["admin", "subscriptions"],
  });
  const { setPage } = list;
  const visible = list.items;

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, setPage]);

  async function runLifecycle() {
    setError(null);
    setLifecycleResult(null);
    setPending(true);
    try {
      const res = await fetch("/api/admin/subscriptions/lifecycle/run", { method: "POST" });
      const json = (await res.json().catch(() => null)) as {
        transitions?: { organizationName: string; from: string; to: string }[];
        error?: { message?: string };
      } | null;
      if (!res.ok) {
        setError(json?.error?.message ?? `Lifecycle run failed (${res.status})`);
        return;
      }
      const transitions = json?.transitions ?? [];
      setLifecycleResult(
        transitions.length === 0
          ? "Lifecycle check complete — no transitions."
          : `Lifecycle check complete — ${transitions
              .map((t) => `${t.organizationName}: ${t.from} → ${t.to}`)
              .join(", ")}`,
      );
      // Transitions change statuses, usage enforcement and the
      // overview attention counts — invalidate all three areas.
      void invalidateAdminQueries(queryClient, "subscriptions", "usage", "overview");
    } catch {
      setError("Lifecycle run failed — network error");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" disabled={pending} onClick={runLifecycle}>
          Run lifecycle check
        </Button>
        <p className="text-muted-foreground text-sm">
          Moves expired trials/periods to past-due, then read-only, then suspended. Also runs daily
          in the worker.
        </p>
      </div>
      {lifecycleResult ? (
        <p className="rounded-lg border px-4 py-3 text-sm">{lifecycleResult}</p>
      ) : null}
      {error ? (
        <p className="border-destructive/40 bg-destructive/5 text-destructive rounded-lg border px-4 py-3 text-sm">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Label htmlFor="subscription-search" className="sr-only">
            Search organizations
          </Label>
          <Input
            id="subscription-search"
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
      </div>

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

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by status">
        {filters.map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => {
              setFilter(value);
              setPage(1);
            }}
            className={
              filter === value
                ? "bg-indigo-600 rounded-full px-3 py-1 text-xs font-medium text-white"
                : "bg-card text-muted-foreground hover:text-foreground rounded-full border px-3 py-1 text-xs font-medium"
            }
          >
            {value === "ALL" ? "All" : value === "NO_PLAN" ? "No plan" : value.replace("_", " ")}
          </button>
        ))}
      </div>

      {list.initialLoading ? (
        <AdminTableSkeleton />
      ) : (
        <section
          className={`bg-card overflow-hidden rounded-2xl border ${list.loading ? "opacity-60" : ""}`}
          aria-label="Subscriptions"
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="bg-muted/30 text-muted-foreground border-b text-left text-xs">
                  <th className="px-4 py-2.5 font-medium sm:px-5">Organization</th>
                  <th className="px-3 py-2.5 font-medium">Plan</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-3 py-2.5 font-medium">Enforcement</th>
                  <th className="px-3 py-2.5 font-medium">Period / trial end</th>
                  <th className="px-3 py-2.5 font-medium">Usage</th>
                  <th className="px-3 py-2.5 font-medium">Billing</th>
                  <th className="px-3 py-2.5" aria-label="Open" />
                </tr>
              </thead>
              <tbody className="divide-y">
                {visible.map((row) => {
                  const org = row.organization;
                  const sub = row.subscription;
                  return (
                    <tr
                      key={org.id}
                      className="hover:bg-muted/30 cursor-pointer"
                      onClick={() => router.push(`/admin/subscriptions/${org.id}`)}
                    >
                      <td className="px-4 py-3 sm:px-5">
                        <span className="flex items-center gap-2.5">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300">
                            <Building2 className="size-4" />
                          </span>
                          <span className="min-w-0">
                            <Link
                              href={`/admin/subscriptions/${org.id}`}
                              className="block truncate font-medium hover:underline"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {org.name}
                            </Link>
                            <span className="text-muted-foreground block truncate font-mono text-xs">
                              /{org.slug}
                            </span>
                          </span>
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        {sub ? (
                          <span className="font-medium">
                            {sub.plan.name}
                            <span className="text-muted-foreground block text-xs">
                              {sub.billingInterval === "YEAR" ? "Yearly" : "Monthly"}
                              {sub.pendingPlanId ? " · change scheduled" : ""}
                            </span>
                          </span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        {sub ? (
                          <Badge variant={statusBadgeVariant(sub.status)}>{sub.status}</Badge>
                        ) : (
                          <Badge variant="warning">No plan</Badge>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        {sub ? <Badge variant="muted">{sub.enforcementMode}</Badge> : "—"}
                      </td>
                      <td className="text-muted-foreground px-3 py-3 whitespace-nowrap tabular-nums">
                        {sub?.trialEndsAtLabel
                          ? `Trial ${sub.trialEndsAtLabel}`
                          : (sub?.currentPeriodEndLabel ?? "—")}
                      </td>
                      <td className="text-muted-foreground px-3 py-3 whitespace-nowrap tabular-nums">
                        {usageLabel(row.usageSummary.seats, row.usageSummary.seatsLimit)} seats ·{" "}
                        {usageLabel(row.usageSummary.channels, row.usageSummary.channelsLimit)}{" "}
                        channels
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        {row.openInvoiceCount > 0 ? (
                          <span className="font-medium text-amber-600 dark:text-amber-400">
                            {row.openInvoiceCount} open · {formatNpr(row.openInvoiceTotal)}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">No open invoices</span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <ChevronRight className="text-muted-foreground size-4" />
                      </td>
                    </tr>
                  );
                })}
                {visible.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-muted-foreground px-4 py-10 text-center">
                      No organizations match this search and filter.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>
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

/**
 * Subscription detail: assign/change plans, adjust status/enforcement
 * mode, add-ons, billing actions and overrides for ONE organization.
 * HARD is the default for new subscriptions (automatic, like
 * competitors). SHADOW = report only, never blocks (admin override
 * for special cases). SOFT = plan limits/features block. HARD =
 * SOFT + lifecycle restrictions.
 */
export function SubscriptionDetailManager({
  row,
  publishedPlans,
}: {
  row: AdminSubscriptionRow;
  publishedPlans: PublishedPlanOption[];
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [assignDrafts, setAssignDrafts] = useState<
    Record<string, { planId: string; billingInterval: string; startTrial: boolean }>
  >({});
  const [addonDrafts, setAddonDrafts] = useState<Record<string, { key: string; quantity: string }>>(
    {},
  );
  const [overrideDrafts, setOverrideDrafts] = useState<
    Record<string, { key: string; value: string; reason: string; expiresAt: string }>
  >({});
  const [changeDrafts, setChangeDrafts] = useState<
    Record<string, { planId: string; billingInterval: string }>
  >({});
  const [quotes, setQuotes] = useState<Record<string, PlanChangeQuote>>({});
  const [billingNotice, setBillingNotice] = useState<string | null>(null);

  async function run(action: string, fn: () => Promise<string | null>) {
    setError(null);
    setPending(action);
    const failure = await fn();
    setPending(null);
    if (failure) {
      setError(failure);
      return false;
    }
    invalidateAdminQueries(queryClient, "subscriptions", "usage", "billing", "overview", "organizations");
    return true;
  }

  function assignDraft(orgId: string) {
    return (
      assignDrafts[orgId] ?? {
        planId: publishedPlans[0]?.id ?? "",
        billingInterval: "YEAR",
        startTrial: false,
      }
    );
  }

  async function assign(event: FormEvent<HTMLFormElement>, orgId: string) {
    event.preventDefault();
    const draft = assignDraft(orgId);
    await run(`assign-${orgId}`, () =>
      adminFetch("/api/admin/subscriptions", "POST", {
        organizationId: orgId,
        planId: draft.planId,
        billingInterval: draft.billingInterval,
        startTrial: draft.startTrial,
      }),
    );
  }

  const org = row.organization;
  const sub = row.subscription;
  const draft = assignDraft(org.id);
  const addonDraft = addonDrafts[org.id] ?? { key: "members.max", quantity: "" };
  const quote = quotes[org.id];
  const overrideDraft = overrideDrafts[org.id] ?? {
    key: "webhooks.enabled",
    value: "true",
    reason: "",
    expiresAt: "",
  };

  return (
    <div className="flex flex-col gap-6">
      {billingNotice ? (
        <p className="rounded-lg border px-4 py-3 text-sm">{billingNotice}</p>
      ) : null}
      {error ? (
        <p className="border-destructive/40 bg-destructive/5 text-destructive rounded-lg border px-4 py-3 text-sm">
          {error}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>{org.name}</CardTitle>
            {sub ? (
              <>
                <Badge variant="info">
                  {sub.plan.name} ({sub.plan.code} v{sub.plan.version})
                </Badge>
                <Badge variant={sub.status === "ACTIVE" ? "success" : "warning"}>
                  {sub.status}
                </Badge>
                <Badge variant="outline">{sub.billingInterval}</Badge>
                <Badge variant="muted">{sub.enforcementMode}</Badge>
              </>
            ) : (
              <Badge variant="warning">No plan assigned</Badge>
            )}
          </div>
          <CardDescription>
            {sub
              ? [
                  sub.trialEndsAtLabel ? `Trial ends ${sub.trialEndsAtLabel}` : null,
                  sub.currentPeriodEndLabel ? `Period ends ${sub.currentPeriodEndLabel}` : null,
                  sub.enforcementMode === "SHADOW"
                    ? "Shadow mode: usage is tracked, nothing is blocked."
                    : sub.enforcementMode === "SOFT"
                      ? "Soft enforcement: plan limits and features block."
                      : "Hard enforcement: limits block, and read-only/suspended restricts sending.",
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "Assign a published plan — hard enforcement by default (limits block; unpaid accounts lock after grace). Override the mode per organization after assigning if needed."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <form onSubmit={(e) => assign(e, org.id)} className="flex flex-wrap items-end gap-3">
            <div className="min-w-56 flex-1">
              <Label htmlFor={`assign-plan-${org.id}`}>{sub ? "Change plan" : "Plan"}</Label>
              <select
                id={`assign-plan-${org.id}`}
                className={selectClass}
                value={draft.planId}
                onChange={(e) =>
                  setAssignDrafts({
                    ...assignDrafts,
                    [org.id]: { ...draft, planId: e.target.value },
                  })
                }
                required
              >
                {publishedPlans.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.name} ({plan.code} v{plan.version}
                    {plan.trialDays > 0 ? `, ${plan.trialDays}-day trial` : ""})
                  </option>
                ))}
              </select>
            </div>
            <div className="w-36">
              <Label htmlFor={`assign-interval-${org.id}`}>Interval</Label>
              <select
                id={`assign-interval-${org.id}`}
                className={selectClass}
                value={draft.billingInterval}
                onChange={(e) =>
                  setAssignDrafts({
                    ...assignDrafts,
                    [org.id]: { ...draft, billingInterval: e.target.value },
                  })
                }
              >
                <option value="YEAR">Yearly</option>
                <option value="MONTH">Monthly</option>
              </select>
            </div>
            <label className="flex h-9 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.startTrial}
                onChange={(e) =>
                  setAssignDrafts({
                    ...assignDrafts,
                    [org.id]: { ...draft, startTrial: e.target.checked },
                  })
                }
              />
              Start trial
            </label>
            <Button type="submit" disabled={pending === `assign-${org.id}`}>
              {sub ? "Change plan" : "Assign plan"}
            </Button>
          </form>

          {sub ? (
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-44">
                <Label htmlFor={`status-${org.id}`}>Status</Label>
                <select
                  id={`status-${org.id}`}
                  className={selectClass}
                  value={sub.status}
                  disabled={pending === `status-${org.id}`}
                  onChange={(e) =>
                    run(`status-${org.id}`, () =>
                      adminFetch(`/api/admin/subscriptions/${sub.id}`, "PATCH", {
                        status: e.target.value,
                      }),
                    )
                  }
                >
                  {STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-44">
                <Label htmlFor={`mode-${org.id}`}>Enforcement mode</Label>
                <select
                  id={`mode-${org.id}`}
                  className={selectClass}
                  value={sub.enforcementMode}
                  disabled={pending === `mode-${org.id}`}
                  onChange={(e) =>
                    run(`mode-${org.id}`, () =>
                      adminFetch(`/api/admin/subscriptions/${sub.id}`, "PATCH", {
                        enforcementMode: e.target.value,
                      }),
                    )
                  }
                >
                  <option value="SHADOW">SHADOW (report only)</option>
                  <option value="SOFT">SOFT (limits block)</option>
                  <option value="HARD">HARD (limits + lifecycle)</option>
                </select>
              </div>
              <div className="min-w-56 flex-1">
                <Label htmlFor={`addon-key-${org.id}`}>Add-on (extra quantity)</Label>
                <div className="flex gap-2">
                  <select
                    id={`addon-key-${org.id}`}
                    className={selectClass}
                    value={addonDraft.key}
                    onChange={(e) =>
                      setAddonDrafts({
                        ...addonDrafts,
                        [org.id]: { ...addonDraft, key: e.target.value },
                      })
                    }
                  >
                    {QUANTITY_KEYS.map((key) => (
                      <option key={key} value={key}>
                        {ENTITLEMENT_REGISTRY[key].label}
                      </option>
                    ))}
                  </select>
                  <Input
                    className="mt-1.5 w-24"
                    type="number"
                    min={0}
                    placeholder="Qty"
                    value={addonDraft.quantity}
                    onChange={(e) =>
                      setAddonDrafts({
                        ...addonDrafts,
                        [org.id]: { ...addonDraft, quantity: e.target.value },
                      })
                    }
                  />
                  <Button
                    variant="outline"
                    className="mt-1.5"
                    disabled={pending === `addon-${org.id}`}
                    onClick={() =>
                      run(`addon-${org.id}`, () =>
                        adminFetch(`/api/admin/subscriptions/${sub.id}/addons`, "POST", {
                          key: addonDraft.key,
                          quantity: Number(addonDraft.quantity) || 0,
                        }),
                      )
                    }
                  >
                    Set
                  </Button>
                </div>
                {sub.addons.length > 0 ? (
                  <p className="text-muted-foreground mt-1.5 text-xs">
                    Current:{" "}
                    {sub.addons
                      .map(
                        (a) =>
                          `+${a.quantity} ${ENTITLEMENT_REGISTRY[a.key as keyof typeof ENTITLEMENT_REGISTRY]?.label ?? a.key}`,
                      )
                      .join(", ")}{" "}
                    (set quantity 0 to clear)
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          {sub ? (
            <div className="rounded-lg border px-4 py-3">
              <p className="text-sm font-medium">Billing</p>
              <p className="text-muted-foreground mt-1 text-xs">
                Renewal invoice charges the current plan price. A plan change quotes proration
                first: upgrades invoice immediately (apply on payment), downgrades schedule at
                period end.
                {sub.pendingPlanId
                  ? ` Scheduled change pending: ${
                      publishedPlans.find((plan) => plan.id === sub.pendingPlanId)?.name ??
                      "another plan"
                    } (${sub.pendingInterval ?? sub.billingInterval}) at period end.`
                  : ""}
              </p>
              <div className="mt-3 flex flex-wrap items-end gap-3">
                <Button
                  variant="outline"
                  disabled={pending === `renewal-${org.id}`}
                  onClick={async () => {
                    const ok = await run(`renewal-${org.id}`, () =>
                      adminFetch("/api/admin/billing/invoices/generate-renewal", "POST", {
                        subscriptionId: sub.id,
                      }),
                    );
                    if (ok) router.push("/admin/billing");
                  }}
                >
                  Generate renewal invoice
                </Button>
                <div className="min-w-48 flex-1">
                  <Label htmlFor={`change-plan-${org.id}`}>Change to plan</Label>
                  <select
                    id={`change-plan-${org.id}`}
                    className={selectClass}
                    value={(changeDrafts[org.id] ?? { planId: publishedPlans[0]?.id ?? "" }).planId}
                    onChange={(e) =>
                      setChangeDrafts({
                        ...changeDrafts,
                        [org.id]: {
                          billingInterval: changeDrafts[org.id]?.billingInterval ?? "YEAR",
                          planId: e.target.value,
                        },
                      })
                    }
                  >
                    {publishedPlans.map((plan) => (
                      <option key={plan.id} value={plan.id}>
                        {plan.name} (
                        {formatNpr(
                          plan.prices.find((price) => price.interval === "YEAR")?.amount ?? 0,
                        )}
                        /yr)
                      </option>
                    ))}
                  </select>
                </div>
                <div className="w-36">
                  <Label htmlFor={`change-interval-${org.id}`}>Interval</Label>
                  <select
                    id={`change-interval-${org.id}`}
                    className={selectClass}
                    value={changeDrafts[org.id]?.billingInterval ?? "YEAR"}
                    onChange={(e) =>
                      setChangeDrafts({
                        ...changeDrafts,
                        [org.id]: {
                          planId: changeDrafts[org.id]?.planId ?? publishedPlans[0]?.id ?? "",
                          billingInterval: e.target.value,
                        },
                      })
                    }
                  >
                    <option value="YEAR">Yearly</option>
                    <option value="MONTH">Monthly</option>
                  </select>
                </div>
                <Button
                  variant="outline"
                  disabled={pending === `quote-${org.id}`}
                  onClick={async () => {
                    const draft = changeDrafts[org.id] ?? {
                      planId: publishedPlans[0]?.id ?? "",
                      billingInterval: "YEAR",
                    };
                    setError(null);
                    setPending(`quote-${org.id}`);
                    const res = await fetch("/api/admin/billing/quote", {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({
                        subscriptionId: sub.id,
                        planId: draft.planId,
                        billingInterval: draft.billingInterval,
                      }),
                    });
                    const json = (await res.json().catch(() => null)) as {
                      quote?: PlanChangeQuote;
                      error?: { message?: string };
                    } | null;
                    setPending(null);
                    if (!res.ok || !json?.quote) {
                      setError(json?.error?.message ?? "Quote failed");
                      return;
                    }
                    setQuotes({ ...quotes, [org.id]: json.quote });
                  }}
                >
                  Quote plan change
                </Button>
                {sub.pendingPlanId ? (
                  <Button
                    variant="ghost"
                    disabled={pending === `cancel-scheduled-${org.id}`}
                    onClick={() =>
                      run(`cancel-scheduled-${org.id}`, () =>
                        adminFetch("/api/admin/billing/plan-change/cancel-scheduled", "POST", {
                          subscriptionId: sub.id,
                        }),
                      )
                    }
                  >
                    Cancel scheduled change
                  </Button>
                ) : null}
              </div>
              {quote ? (
                <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
                  <span>
                    {quote.direction === "same"
                      ? "Already on this plan and interval."
                      : quote.direction === "downgrade"
                        ? `Downgrade: ${formatNpr(quote.currentPrice)} → ${formatNpr(quote.newPrice)}. Nothing due now; applies at period end.`
                        : `Upgrade: ${formatNpr(quote.newPrice)} − ${formatNpr(quote.prorationCredit)} proration credit (${quote.remainingDays} days left) = ${formatNpr(quote.dueNow)} due now.`}
                  </span>
                  {quote.direction !== "same" ? (
                    <Button
                      disabled={pending === `plan-change-${org.id}`}
                      onClick={async () => {
                        const draft = changeDrafts[org.id] ?? {
                          planId: publishedPlans[0]?.id ?? "",
                          billingInterval: "YEAR",
                        };
                        const ok = await run(`plan-change-${org.id}`, () =>
                          adminFetch("/api/admin/billing/plan-change", "POST", {
                            subscriptionId: sub.id,
                            planId: draft.planId,
                            billingInterval: draft.billingInterval,
                          }),
                        );
                        if (ok) {
                          setBillingNotice(
                            quote.direction === "downgrade"
                              ? "Downgrade scheduled at period end."
                              : "Upgrade invoice created — see Billing.",
                          );
                          setQuotes({ ...quotes, [org.id]: undefined as never });
                        }
                      }}
                    >
                      {quote.direction === "downgrade"
                        ? "Schedule downgrade"
                        : "Create upgrade invoice"}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <div>
            <p className="text-sm font-medium">Entitlement overrides</p>
            {row.overrides.length === 0 ? (
              <p className="text-muted-foreground mt-1 text-sm">None.</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-1.5 text-sm">
                {row.overrides.map((override) => (
                  <li key={override.id} className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{override.key}</Badge>
                    <span className="font-medium">
                      {formatLimit(
                        override.key as Parameters<typeof formatLimit>[0],
                        override.value,
                      )}
                    </span>
                    <span className="text-muted-foreground">
                      {override.reason}
                      {override.expiresAtLabel ? ` · expires ${override.expiresAtLabel}` : ""}
                      {override.workspaceId ? " · workspace-scoped" : ""}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={pending === `override-del-${override.id}`}
                      onClick={() =>
                        run(`override-del-${override.id}`, () =>
                          adminFetch(`/api/admin/overrides/${override.id}`, "DELETE"),
                        )
                      }
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <form
              className="mt-3 flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                const raw = overrideDraft.value.trim();
                const value =
                  raw === "true"
                    ? true
                    : raw === "false"
                      ? false
                      : raw === "null" || raw === ""
                        ? null
                        : Number(raw);
                run(`override-${org.id}`, () =>
                  adminFetch("/api/admin/overrides", "POST", {
                    organizationId: org.id,
                    key: overrideDraft.key,
                    value,
                    reason: overrideDraft.reason,
                    expiresAt: overrideDraft.expiresAt
                      ? new Date(overrideDraft.expiresAt).toISOString()
                      : null,
                  }),
                );
              }}
            >
              <div className="min-w-48 flex-1">
                <Label htmlFor={`override-key-${org.id}`}>Key</Label>
                <select
                  id={`override-key-${org.id}`}
                  className={selectClass}
                  value={overrideDraft.key}
                  onChange={(e) =>
                    setOverrideDrafts({
                      ...overrideDrafts,
                      [org.id]: { ...overrideDraft, key: e.target.value },
                    })
                  }
                >
                  {ENTITLEMENT_KEYS.map((key) => (
                    <option key={key} value={key}>
                      {ENTITLEMENT_REGISTRY[key].label} ({key})
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-36">
                <Label htmlFor={`override-value-${org.id}`}>Value</Label>
                <Input
                  id={`override-value-${org.id}`}
                  className="mt-1.5"
                  placeholder="true / 10 / null"
                  value={overrideDraft.value}
                  onChange={(e) =>
                    setOverrideDrafts({
                      ...overrideDrafts,
                      [org.id]: { ...overrideDraft, value: e.target.value },
                    })
                  }
                  required
                />
              </div>
              <div className="min-w-48 flex-1">
                <Label htmlFor={`override-reason-${org.id}`}>Reason</Label>
                <Input
                  id={`override-reason-${org.id}`}
                  className="mt-1.5"
                  placeholder="Why is this granted?"
                  value={overrideDraft.reason}
                  onChange={(e) =>
                    setOverrideDrafts({
                      ...overrideDrafts,
                      [org.id]: { ...overrideDraft, reason: e.target.value },
                    })
                  }
                  required
                  minLength={3}
                />
              </div>
              <div className="w-44">
                <Label htmlFor={`override-expires-${org.id}`}>Expires (optional)</Label>
                <Input
                  id={`override-expires-${org.id}`}
                  className="mt-1.5"
                  type="date"
                  value={overrideDraft.expiresAt}
                  onChange={(e) =>
                    setOverrideDrafts({
                      ...overrideDrafts,
                      [org.id]: { ...overrideDraft, expiresAt: e.target.value },
                    })
                  }
                />
              </div>
              <Button type="submit" variant="outline" disabled={pending === `override-${org.id}`}>
                Grant override
              </Button>
            </form>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
