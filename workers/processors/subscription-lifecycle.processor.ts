import { runLifecycleSweep } from "@/services/subscription-lifecycle.service";

/**
 * Subscription lifecycle processor (Phase D) — daily sweep.
 * Transitions are date-chained in the service, so a missed tick
 * (worker down, Redis outage) self-heals on the next run.
 */
export async function processSubscriptionLifecycleJob(
): Promise<void> {
  const { transitions } = await runLifecycleSweep();
  if (transitions.length > 0) {
    console.log(
      `[worker:subscription-lifecycle] ${transitions.length} transition(s): ` +
        transitions
          .map((t) => `${t.organizationName} ${t.from} → ${t.to}`)
          .join(", "),
    );
  }
}
