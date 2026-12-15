import { entitlementDefinition, type EntitlementKey } from "@/lib/entitlements-registry";

/** Shared display formatting for plans/subscriptions/usage (Phase C). */

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3)
    return `${(bytes / 1024 ** 3).toFixed(bytes % 1024 ** 3 === 0 ? 0 : 1)} GB`;
  if (bytes >= 1024 ** 2)
    return `${(bytes / 1024 ** 2).toFixed(bytes % 1024 ** 2 === 0 ? 0 : 1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

export function formatLimit(key: EntitlementKey, value: number | boolean | null): string {
  if (value === null) return "Unlimited";
  if (typeof value === "boolean") return value ? "Included" : "Not included";
  if (entitlementDefinition(key).unit === "bytes") return formatBytes(value);
  if (entitlementDefinition(key).unit === "days") return `${value} days`;
  return value.toLocaleString("en-IN");
}

export function formatUsageValue(key: EntitlementKey, usage: number): string {
  if (entitlementDefinition(key).unit === "bytes") return formatBytes(usage);
  return usage.toLocaleString("en-IN");
}

export function formatNpr(amount: number): string {
  return `Rs ${amount.toLocaleString("en-IN")}`;
}

/** Human labels for API enums — raw values never reach the UI. */
const SUBSCRIPTION_STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Active",
  PAST_DUE: "Past due",
  READ_ONLY: "Read-only",
  SUSPENDED: "Suspended",
  CANCELLED: "Cancelled",
};

export function subscriptionStatusLabel(status: string): string {
  return SUBSCRIPTION_STATUS_LABELS[status] ?? humanizeEnum(status);
}

export type SubscriptionStatusBadgeVariant = "success" | "warning" | "destructive" | "muted";

/** One status→badge mapping shared by list, detail, and usage. */
export function subscriptionStatusBadgeVariant(status: string): SubscriptionStatusBadgeVariant {
  if (status === "ACTIVE") return "success";
  if (status === "SUSPENDED") return "destructive";
  if (status === "CANCELLED") return "muted";
  return "warning";
}

const ENFORCEMENT_LABELS: Record<string, string> = {
  SHADOW: "Shadow",
  SOFT: "Soft",
  HARD: "Hard",
};

export function enforcementLabel(mode: string): string {
  return ENFORCEMENT_LABELS[mode] ?? humanizeEnum(mode);
}

const PLAN_STATUS_LABELS: Record<string, string> = {
  PUBLISHED: "Published",
  DRAFT: "Draft",
  ARCHIVED: "Archived",
};

export function planStatusLabel(status: string): string {
  return PLAN_STATUS_LABELS[status] ?? humanizeEnum(status);
}

export function billingIntervalLabel(interval: string): string {
  return interval === "YEAR" ? "Yearly" : "Monthly";
}

function humanizeEnum(value: string): string {
  const words = value.replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : value;
}

export async function adminFetch(
  url: string,
  method: string,
  body?: unknown,
): Promise<string | null> {
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.ok) return null;
  const data = (await res.json().catch(() => null)) as {
    error?: { message?: string };
  } | null;
  return data?.error?.message ?? "Something went wrong. Please try again.";
}
