import { entitlementDefinition, type EntitlementKey } from "@/lib/entitlements-registry";

/** Shared display formatting for plans/subscriptions/usage (Phase C). */

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(bytes % 1024 ** 3 === 0 ? 0 : 1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(bytes % 1024 ** 2 === 0 ? 0 : 1)} MB`;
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
