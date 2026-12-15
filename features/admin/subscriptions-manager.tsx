"use client";

import { Building2, ChevronRight, Search, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";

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
  DEFAULT_PLAN_DURATION,
  PlanDurationFields,
  planDurationPayload,
  type PlanDuration,
} from "@/features/admin/plan-duration-fields";
import {
  ADMIN_PAGE_SIZE,
  SEARCH_DEBOUNCE_MS,
  useServerList,
} from "@/features/admin/use-server-list";
import {
  ENTITLEMENT_REGISTRY,
  entitlementDefinition,
  FEATURE_KEYS,
  isEntitlementKey,
  QUANTITY_KEYS,
} from "@/lib/entitlements-registry";

export interface AdminSubscriptionRow {
  organization: { id: string; name: string; slug: string };
  subscription: {
    id: string;
    plan: { id: string; code: string; version: number; name: string };
    status: string;
    billingInterval: string;
    enforcementMode: string;
    currentPeriodEnd: string | null;
    currentPeriodEndLabel: string | null;
    pendingPlanId: string | null;
    pendingInterval: string | null;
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
const STATUSES = ["ACTIVE", "PAST_DUE", "READ_ONLY", "SUSPENDED", "CANCELLED"];

function statusBadgeVariant(status: string) {
  return status === "ACTIVE"
    ? ("success" as const)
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
    pendingPlanId: string | null;
    pendingInterval: string | null;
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
          currentPeriodEnd: row.subscription.currentPeriodEnd
            ? new Date(row.subscription.currentPeriodEnd).toISOString()
            : null,
          currentPeriodEndLabel: label(row.subscription.currentPeriodEnd),
          pendingPlanId: row.subscription.pendingPlanId,
          pendingInterval: row.subscription.pendingInterval,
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

  const filters = ["ALL", "ACTIVE", "PAST_DUE", "READ_ONLY", "SUSPENDED", "NO_PLAN"];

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
          Moves expired periods to past-due, then read-only, then suspended. Also runs daily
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
                  <th className="px-3 py-2.5 font-medium">Period end</th>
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
                        {sub?.currentPeriodEndLabel ?? "—"}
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

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Active",
  PAST_DUE: "Past due",
  READ_ONLY: "Read-only",
  SUSPENDED: "Suspended",
  CANCELLED: "Cancelled",
};

const STATUS_HELP: Record<string, string> = {
  ACTIVE: "Paid period is running; everything works.",
  PAST_DUE: "Expiry passed, inside the 7-day grace period — still fully usable while payment is chased.",
  READ_ONLY: "Grace ended unpaid: customer can view, but sending/connecting/inviting is blocked.",
  SUSPENDED: "Long unpaid: like read-only, and automations stop too. Inbound is still captured.",
  CANCELLED: "Subscription ended; no plan limits apply from this subscription.",
};

const ENFORCEMENT_HELP: Record<string, string> = {
  SHADOW: "Report only — usage is tracked, nothing is ever blocked.",
  SOFT: "Plan limits and features block (e.g. seat limit, webhooks off).",
  HARD: "Limits block, plus unpaid lifecycle locks (read-only/suspended). Default for paying customers.",
};

function overrideValueLabel(key: string, value: number | boolean | null): string {
  if (!isEntitlementKey(key)) return String(value ?? "Unlimited");
  if (ENTITLEMENT_REGISTRY[key].kind === "feature") return value ? "Enabled" : "Disabled";
  return formatLimit(key, value);
}

interface OverrideDraft {
  key: string;
  enabled: boolean;
  amount: string;
  unlimited: boolean;
  reason: string;
  expiresAt: string;
}

const DEFAULT_OVERRIDE_DRAFT: OverrideDraft = {
  key: "webhooks.enabled",
  enabled: true,
  amount: "",
  unlimited: false,
  reason: "",
  expiresAt: "",
};

function SectionCard({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/**
 * Subscription detail actions for ONE organization, grouped into
 * section cards: Plan (admin switch, no invoice), Status &
 * enforcement, Billing (paid changes with invoice/proration), and
 * Entitlement overrides (the only per-customer adjustment).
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
    Record<string, { planId: string; duration: PlanDuration }>
  >({});
  const [expiryDrafts, setExpiryDrafts] = useState<Record<string, string>>({});
  const [overrideDrafts, setOverrideDrafts] = useState<Record<string, OverrideDraft>>({});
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
        duration: DEFAULT_PLAN_DURATION,
      }
    );
  }

  async function assign(event: FormEvent<HTMLFormElement>, orgId: string) {
    event.preventDefault();
    const draft = assignDraft(orgId);
    const duration = planDurationPayload(draft.duration);
    if (!duration) {
      setError("Pick a future expiry date for the paid duration.");
      return;
    }
    await run(`assign-${orgId}`, () =>
      adminFetch("/api/admin/subscriptions", "POST", {
        organizationId: orgId,
        planId: draft.planId,
        billingInterval: duration.billingInterval,
        currentPeriodEnd: duration.currentPeriodEnd,
      }),
    );
  }

  const org = row.organization;
  const sub = row.subscription;
  const draft = assignDraft(org.id);
  const quote = quotes[org.id];
  const overrideDraft = overrideDrafts[org.id] ?? DEFAULT_OVERRIDE_DRAFT;
  const overrideDef = isEntitlementKey(overrideDraft.key)
    ? entitlementDefinition(overrideDraft.key)
    : null;
  const changeDraft = changeDrafts[org.id] ?? {
    planId: publishedPlans[0]?.id ?? "",
    billingInterval: "YEAR",
  };

  function setOverrideDraft(next: Partial<OverrideDraft>) {
    setOverrideDrafts({ ...overrideDrafts, [org.id]: { ...overrideDraft, ...next } });
  }

  function submitOverride(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!overrideDef || !isEntitlementKey(overrideDraft.key)) return;
    let value: number | boolean | null;
    if (overrideDef.kind === "feature") {
      value = overrideDraft.enabled;
    } else if (overrideDraft.unlimited) {
      value = null;
    } else {
      const amount = Number(overrideDraft.amount);
      if (!Number.isFinite(amount) || amount < 0 || overrideDraft.amount.trim() === "") {
        setError(`Enter a value for ${overrideDef.label}, or tick Unlimited.`);
        return;
      }
      // Storage is entered in MB for humans; the API stores bytes.
      value = overrideDef.unit === "bytes" ? Math.round(amount * 1024 ** 2) : Math.round(amount);
    }
    void run(`override-${org.id}`, () =>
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
  }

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

      <SectionCard
        title={sub ? "Plan — admin switch (no invoice)" : "Plan"}
        description={
          sub
            ? "Switch the plan directly, free of charge — no invoice, no proration. Use Billing below when the customer pays for the change. Paid duration sets the new expiry date from today."
            : "Assign a published plan — hard enforcement by default (limits block; unpaid accounts lock after the 7-day grace period). Paid duration sets the expiry date from today."
        }
      >
        <form onSubmit={(e) => assign(e, org.id)} className="flex flex-col gap-4">
          <div className="grid items-start gap-4 md:grid-cols-2">
            <div>
              <Label htmlFor={`assign-plan-${org.id}`}>{sub ? "Switch to plan" : "Plan"}</Label>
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
                    {plan.name} (v{plan.version})
                  </option>
                ))}
              </select>
            </div>
            <PlanDurationFields
              idPrefix={`assign-${org.id}`}
              value={draft.duration}
              onChange={(duration) =>
                setAssignDrafts({ ...assignDrafts, [org.id]: { ...draft, duration } })
              }
            />
          </div>
          <div>
            <Button type="submit" disabled={pending === `assign-${org.id}`}>
              {sub ? "Switch plan (no invoice)" : "Assign plan"}
            </Button>
          </div>
        </form>
      </SectionCard>

      {sub ? (
        <SectionCard
          title="Status, enforcement & expiry"
          description="Lifecycle state and how strictly limits apply. Status normally moves by itself after expiry (past due → read-only → suspended); changing it here is a manual override."
        >
          <div className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_auto]">
            <div>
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
                    {STATUS_LABELS[status] ?? status}
                  </option>
                ))}
              </select>
            </div>
            <div>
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
                <option value="SHADOW">Shadow (report only)</option>
                <option value="SOFT">Soft (limits block)</option>
                <option value="HARD">Hard (limits + lifecycle)</option>
              </select>
            </div>
            <div>
              <Label htmlFor={`expiry-${org.id}`}>Expiry date</Label>
              <Input
                id={`expiry-${org.id}`}
                className="mt-1.5"
                type="date"
                value={
                  expiryDrafts[org.id] ??
                  (sub.currentPeriodEnd
                    ? new Date(sub.currentPeriodEnd).toLocaleDateString("en-CA", {
                        timeZone: "Asia/Kathmandu",
                      })
                    : "")
                }
                disabled={pending === `expiry-${org.id}`}
                onChange={(e) =>
                  setExpiryDrafts({ ...expiryDrafts, [org.id]: e.target.value })
                }
              />
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={pending === `expiry-${org.id}` || !expiryDrafts[org.id]}
              onClick={() => {
                const date = expiryDrafts[org.id];
                if (!date) return;
                const end = new Date(`${date}T23:59:59+05:45`);
                if (Number.isNaN(end.getTime()) || end.getTime() <= Date.now()) {
                  setError("Expiry date must be in the future.");
                  return;
                }
                void run(`expiry-${org.id}`, () =>
                  adminFetch(`/api/admin/subscriptions/${sub.id}`, "PATCH", {
                    currentPeriodEnd: end.toISOString(),
                  }),
                );
              }}
            >
              Save expiry
            </Button>
          </div>
          <ul className="text-muted-foreground mt-4 flex flex-col gap-1 text-xs">
            <li>
              <span className="text-foreground font-medium">
                {STATUS_LABELS[sub.status] ?? sub.status}:
              </span>{" "}
              {STATUS_HELP[sub.status] ?? ""}
            </li>
            <li>
              <span className="text-foreground font-medium">
                {sub.enforcementMode.charAt(0) + sub.enforcementMode.slice(1).toLowerCase()}{" "}
                enforcement:
              </span>{" "}
              {ENFORCEMENT_HELP[sub.enforcementMode] ?? ""}
            </li>
            <li>
              <span className="text-foreground font-medium">Grace period:</span> 7 days after the
              expiry date. The account stays fully usable (past due) during grace, then goes
              read-only, then suspended until renewed.
            </li>
          </ul>
        </SectionCard>
      ) : null}

      {sub ? (
        <SectionCard
          title="Billing — paid changes (invoice / proration)"
          description="Money path: renewal invoices and paid plan changes. Upgrades invoice immediately and apply on payment (unused time on the old plan is credited); downgrades apply at period end with nothing due now."
        >
          {sub.pendingPlanId ? (
            <p className="bg-muted/40 mb-4 rounded-lg px-4 py-3 text-sm">
              Scheduled change:{" "}
              <span className="font-medium">
                {publishedPlans.find((plan) => plan.id === sub.pendingPlanId)?.name ??
                  "another plan"}
              </span>{" "}
              ({sub.pendingInterval === "MONTH" ? "monthly" : "yearly"}) applies at period end.
              <Button
                variant="ghost"
                size="sm"
                className="ml-2"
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
            </p>
          ) : null}

          <div className="grid gap-6 lg:grid-cols-[1fr_2fr]">
            <div>
              <h4 className="text-sm font-semibold">Renewal invoice</h4>
              <p className="text-muted-foreground mt-1 text-xs">
                Creates an invoice for the next period at the current plan price. Paying it
                extends the expiry date.
              </p>
              <Button
                variant="outline"
                className="mt-3"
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
            </div>

            <div>
              <h4 className="text-sm font-semibold">Paid plan change</h4>
              <p className="text-muted-foreground mt-1 text-xs">
                Quote first to see the proration, then create the invoice or schedule the
                downgrade.
              </p>
              <div className="mt-3 grid items-end gap-3 sm:grid-cols-[1fr_10rem_auto]">
                <div>
                  <Label htmlFor={`change-plan-${org.id}`}>Change to plan</Label>
                  <select
                    id={`change-plan-${org.id}`}
                    className={selectClass}
                    value={changeDraft.planId}
                    onChange={(e) =>
                      setChangeDrafts({
                        ...changeDrafts,
                        [org.id]: { ...changeDraft, planId: e.target.value },
                      })
                    }
                  >
                    {publishedPlans.map((plan) => (
                      <option key={plan.id} value={plan.id}>
                        {plan.name} —{" "}
                        {formatNpr(
                          plan.prices.find((price) => price.interval === "MONTH")?.amount ?? 0,
                        )}
                        /mo ·{" "}
                        {formatNpr(
                          plan.prices.find((price) => price.interval === "YEAR")?.amount ?? 0,
                        )}
                        /yr
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label htmlFor={`change-interval-${org.id}`}>Interval</Label>
                  <select
                    id={`change-interval-${org.id}`}
                    className={selectClass}
                    value={changeDraft.billingInterval}
                    onChange={(e) =>
                      setChangeDrafts({
                        ...changeDrafts,
                        [org.id]: { ...changeDraft, billingInterval: e.target.value },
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
                    setError(null);
                    setPending(`quote-${org.id}`);
                    const res = await fetch("/api/admin/billing/quote", {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({
                        subscriptionId: sub.id,
                        planId: changeDraft.planId,
                        billingInterval: changeDraft.billingInterval,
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
              </div>
              {quote ? (
                <div className="bg-muted/40 mt-4 flex flex-wrap items-center gap-3 rounded-lg px-4 py-3 text-sm">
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
                        const ok = await run(`plan-change-${org.id}`, () =>
                          adminFetch("/api/admin/billing/plan-change", "POST", {
                            subscriptionId: sub.id,
                            planId: changeDraft.planId,
                            billingInterval: changeDraft.billingInterval,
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
          </div>
        </SectionCard>
      ) : null}

      <SectionCard
        title="Entitlement overrides"
        description="One-off exceptions for this customer only — replaces the plan value (special deals, compensation, grandfathering). Everyone else on the plan is unaffected."
      >
        {row.overrides.length === 0 ? (
          <p className="text-muted-foreground text-sm">No overrides — plan values apply as-is.</p>
        ) : (
          <ul className="divide-y">
            {row.overrides.map((override) => (
              <li
                key={override.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm"
              >
                <span className="font-medium">
                  {isEntitlementKey(override.key)
                    ? ENTITLEMENT_REGISTRY[override.key].label
                    : override.key}
                </span>
                <Badge variant="info">{overrideValueLabel(override.key, override.value)}</Badge>
                <span className="text-muted-foreground text-xs">
                  {override.reason}
                  {override.expiresAtLabel ? ` · expires ${override.expiresAtLabel}` : ""}
                  {override.workspaceId ? " · workspace-scoped" : ""}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="ml-auto"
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
          className="mt-5 grid items-end gap-3 border-t pt-5 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1.4fr_1fr_auto]"
          onSubmit={submitOverride}
        >
          <div>
            <Label htmlFor={`override-key-${org.id}`}>Limit or feature</Label>
            <select
              id={`override-key-${org.id}`}
              className={selectClass}
              value={overrideDraft.key}
              onChange={(e) =>
                setOverrideDraft({ key: e.target.value, amount: "", unlimited: false })
              }
            >
              <optgroup label="Limits">
                {QUANTITY_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {ENTITLEMENT_REGISTRY[key].label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Features">
                {FEATURE_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {ENTITLEMENT_REGISTRY[key].label}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>

          <div>
            <Label htmlFor={`override-value-${org.id}`}>Value</Label>
            {overrideDef?.kind === "feature" ? (
              <select
                id={`override-value-${org.id}`}
                className={selectClass}
                value={overrideDraft.enabled ? "enabled" : "disabled"}
                onChange={(e) => setOverrideDraft({ enabled: e.target.value === "enabled" })}
              >
                <option value="enabled">Enabled</option>
                <option value="disabled">Disabled</option>
              </select>
            ) : (
              <div className="mt-1.5 flex items-center gap-2">
                <Input
                  id={`override-value-${org.id}`}
                  type="number"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  placeholder={
                    overrideDef?.unit === "bytes"
                      ? "MB"
                      : overrideDef?.unit === "days"
                        ? "Days"
                        : "e.g. 10"
                  }
                  value={overrideDraft.amount}
                  disabled={overrideDraft.unlimited}
                  onChange={(e) => setOverrideDraft({ amount: e.target.value })}
                />
                <label className="flex shrink-0 items-center gap-1.5 text-sm whitespace-nowrap">
                  <input
                    type="checkbox"
                    className="accent-indigo-600"
                    checked={overrideDraft.unlimited}
                    onChange={(e) => setOverrideDraft({ unlimited: e.target.checked })}
                  />
                  Unlimited
                </label>
              </div>
            )}
          </div>

          <div>
            <Label htmlFor={`override-reason-${org.id}`}>Reason</Label>
            <Input
              id={`override-reason-${org.id}`}
              className="mt-1.5"
              placeholder="Why is this granted?"
              value={overrideDraft.reason}
              onChange={(e) => setOverrideDraft({ reason: e.target.value })}
              required
              minLength={3}
            />
          </div>

          <div>
            <Label htmlFor={`override-expires-${org.id}`}>Expires (optional)</Label>
            <Input
              id={`override-expires-${org.id}`}
              className="mt-1.5"
              type="date"
              value={overrideDraft.expiresAt}
              onChange={(e) => setOverrideDraft({ expiresAt: e.target.value })}
            />
          </div>

          <Button type="submit" variant="outline" disabled={pending === `override-${org.id}`}>
            Grant override
          </Button>

          {overrideDef ? (
            <p className="text-muted-foreground text-xs sm:col-span-2 lg:col-span-5">
              {overrideDef.description}{" "}
              <span className="ml-1 font-mono text-[11px]">({overrideDraft.key})</span>
            </p>
          ) : null}
        </form>
      </SectionCard>
    </div>
  );
}
