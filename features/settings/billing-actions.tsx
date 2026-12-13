"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatNpr } from "@/features/admin/plan-format";

export interface BillingPlanOption {
  id: string;
  code: string;
  name: string;
  prices: { interval: string; amount: number }[];
}

const selectClass = "border-input bg-background mt-1.5 h-9 w-full rounded-md border px-3 text-sm";

/**
 * Request a plan change (Phase E). There is no online checkout yet:
 * Nepal Tech reviews the request and sends an invoice; the plan
 * activates when payment is recorded.
 */
export function UpgradeRequestForm({
  workspaceId,
  plans,
  currentPlanId,
}: {
  workspaceId: string;
  plans: BillingPlanOption[];
  currentPlanId: string | null;
}) {
  const router = useRouter();
  const [planId, setPlanId] = useState(
    plans.find((plan) => plan.id !== currentPlanId)?.id ?? plans[0]?.id ?? "",
  );
  const [billingInterval, setBillingInterval] = useState("YEAR");
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);
    const res = await fetch(`/api/workspaces/${workspaceId}/billing/upgrade-request`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ planId, billingInterval, note: note || null }),
    });
    const json = (await res.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    setPending(false);
    if (!res.ok) {
      setError(json?.error?.message ?? "Could not send the request. Please try again.");
      return;
    }
    setDone(true);
    router.refresh();
  }

  if (done) {
    return (
      <p className="rounded-lg border px-4 py-3 text-sm">
        Request sent. Nepal Tech will review it and send you an invoice — your plan changes
        once payment is recorded.
      </p>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-52 flex-1">
          <Label htmlFor="upgrade-plan">Request plan</Label>
          <select
            id="upgrade-plan"
            className={selectClass}
            value={planId}
            onChange={(e) => setPlanId(e.target.value)}
            required
          >
            {plans.map((plan) => {
              const yearly = plan.prices.find((p) => p.interval === "YEAR")?.amount;
              const monthly = plan.prices.find((p) => p.interval === "MONTH")?.amount;
              return (
                <option key={plan.id} value={plan.id}>
                  {plan.name}
                  {yearly !== undefined ? ` — ${formatNpr(yearly)}/yr` : ""}
                  {monthly !== undefined ? ` · ${formatNpr(monthly)}/mo` : ""}
                  {plan.id === currentPlanId ? " (current)" : ""}
                </option>
              );
            })}
          </select>
        </div>
        <div className="w-36">
          <Label htmlFor="upgrade-interval">Billing</Label>
          <select
            id="upgrade-interval"
            className={selectClass}
            value={billingInterval}
            onChange={(e) => setBillingInterval(e.target.value)}
          >
            <option value="YEAR">Yearly</option>
            <option value="MONTH">Monthly</option>
          </select>
        </div>
        <div className="min-w-48 flex-1">
          <Label htmlFor="upgrade-note">Note (optional)</Label>
          <Input
            id="upgrade-note"
            className="mt-1.5"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Anything Nepal Tech should know?"
          />
        </div>
        <Button type="submit" disabled={pending || !planId}>
          Request upgrade
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">
        No online payment yet — we&apos;ll send you an invoice, and the new plan activates
        when payment is recorded. WhatsApp/Meta messaging fees are not included in plan
        prices and are billed by Meta directly.
      </p>
      {error ? <p className="text-destructive text-sm">{error}</p> : null}
    </form>
  );
}
