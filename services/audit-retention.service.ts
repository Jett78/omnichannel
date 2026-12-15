import { getEnv } from "@/lib/env";
import { prisma } from "@/lib/prisma";

/**
 * Platform audit-log retention.
 *
 * PlatformAuditLog grows forever otherwise; entries older than the
 * retention window (default 365 days, AUDIT_RETENTION_DAYS env
 * override) are auto-deleted by the daily worker sweep
 * (subscription-lifecycle job). Deletion runs in bounded batches so
 * a huge backlog never holds one long lock — anything left over is
 * picked up by the next day's run.
 *
 * The cleanup deliberately does NOT write its own audit entry: the
 * log records admin actions, and a daily self-entry would be noise
 * that itself needs pruning. The deleted count goes to the worker
 * console log instead.
 */

export const DEFAULT_AUDIT_RETENTION_DAYS = 365;
/** Floor so a typo (e.g. "1") can never wipe recent history. */
export const MIN_AUDIT_RETENTION_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 1000;
/** Per-run bound: at most 100k rows/day; the rest waits for tomorrow. */
const DEFAULT_MAX_BATCHES = 100;

/**
 * Resolve the retention window in days. An explicit value wins, then
 * AUDIT_RETENTION_DAYS, then the 365-day default. Anything that is
 * not a whole number >= MIN_AUDIT_RETENTION_DAYS falls back to the
 * default rather than failing the sweep or pruning too aggressively.
 */
export function getAuditRetentionDays(raw?: string | number | null): number {
  const value = raw ?? getEnv().AUDIT_RETENTION_DAYS;
  if (value === undefined || value === null || value === "") {
    return DEFAULT_AUDIT_RETENTION_DAYS;
  }
  const days = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(days) || days < MIN_AUDIT_RETENTION_DAYS) {
    return DEFAULT_AUDIT_RETENTION_DAYS;
  }
  return days;
}

export interface PruneAuditLogResult {
  deleted: number;
  batches: number;
  retentionDays: number;
  cutoff: Date;
  /** True when the per-run batch bound stopped the sweep early. */
  capped: boolean;
}

/**
 * Delete audit entries older than the retention window, oldest
 * first, in batches. Options exist for probes; production calls it
 * bare from the daily worker job.
 */
export async function pruneAuditLog(options?: {
  now?: Date;
  retentionDays?: number;
  batchSize?: number;
  maxBatches?: number;
}): Promise<PruneAuditLogResult> {
  const retentionDays = getAuditRetentionDays(options?.retentionDays ?? null);
  const now = options?.now ?? new Date();
  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
  const batchSize = Math.max(1, Math.floor(options?.batchSize ?? DEFAULT_BATCH_SIZE));
  const maxBatches = Math.max(1, Math.floor(options?.maxBatches ?? DEFAULT_MAX_BATCHES));

  let deleted = 0;
  let batches = 0;
  let capped = false;
  for (;;) {
    if (batches >= maxBatches) {
      capped = true;
      break;
    }
    const rows = await prisma.platformAuditLog.findMany({
      where: { createdAt: { lt: cutoff } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: batchSize,
      select: { id: true },
    });
    if (rows.length === 0) break;
    const result = await prisma.platformAuditLog.deleteMany({
      where: { id: { in: rows.map((row) => row.id) } },
    });
    deleted += result.count;
    batches += 1;
    if (rows.length < batchSize) break;
  }

  return { deleted, batches, retentionDays, cutoff, capped };
}
