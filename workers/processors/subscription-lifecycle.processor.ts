import { pruneAuditLog } from "@/services/audit-retention.service";
import { runLifecycleSweep } from "@/services/subscription-lifecycle.service";

/**
 * Subscription lifecycle processor (Phase D) — daily sweep.
 * Transitions are date-chained in the service, so a missed tick
 * (worker down, Redis outage) self-heals on the next run.
 *
 * The same daily tick prunes platform audit entries older than the
 * retention window (default 1 year). Each half runs in its own
 * try/catch so a failure in one never blocks the other; a lifecycle
 * failure still fails the job (after pruning) so BullMQ retries it.
 */
export async function processSubscriptionLifecycleJob(
): Promise<void> {
  let lifecycleError: unknown = null;
  try {
    const { transitions } = await runLifecycleSweep();
    if (transitions.length > 0) {
      console.log(
        `[worker:subscription-lifecycle] ${transitions.length} transition(s): ` +
          transitions
            .map((t) => `${t.organizationName} ${t.from} → ${t.to}`)
            .join(", "),
      );
    }
  } catch (error) {
    lifecycleError = error;
    console.error(
      `[worker:subscription-lifecycle] lifecycle sweep failed: ${
        error instanceof Error ? error.message : "unknown error"
      }`,
    );
  }

  try {
    const { deleted, retentionDays, capped } = await pruneAuditLog();
    if (deleted > 0) {
      console.log(
        `[worker:audit-retention] deleted ${deleted} audit entr${deleted === 1 ? "y" : "ies"} ` +
          `older than ${retentionDays} days${capped ? " (batch cap hit; rest tomorrow)" : ""}`,
      );
    }
  } catch (error) {
    console.error(
      `[worker:audit-retention] prune failed: ${
        error instanceof Error ? error.message : "unknown error"
      }`,
    );
  }
  if (lifecycleError) throw lifecycleError;
}
