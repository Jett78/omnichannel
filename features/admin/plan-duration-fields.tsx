"use client";

import { useState } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * Paid-duration picker shared by assign/change-plan and onboard.
 * Clients often pay for a few months (1, 4, 5…) rather than a full
 * year, so duration is separate from the plan itself: presets in
 * calendar months, or a custom expiry date. The billing interval
 * stored on the subscription (used for renewal pricing) is derived:
 * 12 months = YEAR, anything else = MONTH.
 */
export interface PlanDuration {
  /** "1" | "3" | "4" | "5" | "6" | "12" months, or "custom". */
  mode: string;
  /** yyyy-mm-dd, only used when mode is "custom". */
  customDate: string;
}

export const DEFAULT_PLAN_DURATION: PlanDuration = { mode: "12", customDate: "" };

const PRESETS: { value: string; label: string }[] = [
  { value: "1", label: "1 month" },
  { value: "3", label: "3 months" },
  { value: "4", label: "4 months" },
  { value: "5", label: "5 months" },
  { value: "6", label: "6 months" },
  { value: "12", label: "12 months (yearly)" },
  { value: "custom", label: "Custom expiry date" },
];

const selectClass =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 mt-1.5 h-9 w-full rounded-md border px-3 text-sm shadow-none outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50";

/** Calendar-month addition (15 Dec + 4 months = 15 Apr), day clamped. */
function addMonths(from: Date, months: number): Date {
  const result = new Date(from);
  const day = result.getDate();
  result.setMonth(result.getMonth() + months);
  if (result.getDate() !== day) result.setDate(0); // e.g. 31 Jan + 1mo → 28 Feb
  return result;
}

/**
 * Duration → assign payload. Custom date expires at end of that day
 * in Asia/Kathmandu so the customer gets the full paid day.
 * Returns null when a custom date is missing/invalid (form blocks).
 */
export function planDurationPayload(
  duration: PlanDuration,
): { billingInterval: "MONTH" | "YEAR"; currentPeriodEnd: string } | null {
  if (duration.mode === "custom") {
    if (!duration.customDate) return null;
    const end = new Date(`${duration.customDate}T23:59:59+05:45`);
    if (Number.isNaN(end.getTime()) || end.getTime() <= Date.now()) return null;
    return { billingInterval: "MONTH", currentPeriodEnd: end.toISOString() };
  }
  const months = Number(duration.mode);
  if (!Number.isInteger(months) || months < 1) return null;
  return {
    billingInterval: months === 12 ? "YEAR" : "MONTH",
    currentPeriodEnd: addMonths(new Date(), months).toISOString(),
  };
}

function expiryPreview(duration: PlanDuration): string | null {
  if (duration.mode === "custom") {
    if (!duration.customDate) return null;
    return new Date(`${duration.customDate}T12:00:00+05:45`).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "Asia/Kathmandu",
    });
  }
  const months = Number(duration.mode);
  return Number.isInteger(months) && months >= 1
    ? `${months} month${months === 1 ? "" : "s"} from today`
    : null;
}

export function PlanDurationFields({
  idPrefix,
  value,
  onChange,
  disabled,
}: {
  idPrefix: string;
  value: PlanDuration;
  onChange: (next: PlanDuration) => void;
  disabled?: boolean;
}) {
  // Paid duration = how long the paid period lasts from today; it
  // sets the expiry date. Grace = 7 extra days after expiry
  // (past due) before the account goes read-only.
  const preview = expiryPreview(value);
  const customInvalid =
    value.mode === "custom" && value.customDate !== "" && planDurationPayload(value) === null;
  const [tomorrow] = useState(() =>
    new Date(Date.now() + 24 * 60 * 60 * 1000).toLocaleDateString("en-CA", {
      timeZone: "Asia/Kathmandu",
    }),
  );
  return (
    <div className="flex w-full flex-wrap items-start gap-3">
      <div className="w-full sm:w-48">
        <Label htmlFor={`${idPrefix}-duration`}>Paid duration</Label>
        <select
          id={`${idPrefix}-duration`}
          className={selectClass}
          aria-describedby={`${idPrefix}-duration-help`}
          value={value.mode}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, mode: e.target.value })}
        >
          {PRESETS.map((preset) => (
            <option key={preset.value} value={preset.value}>
              {preset.label}
            </option>
          ))}
        </select>
      </div>
      {value.mode === "custom" ? (
        <div className="w-full sm:w-44">
          <Label htmlFor={`${idPrefix}-expiry`}>Expiry date</Label>
          <Input
            id={`${idPrefix}-expiry`}
            className="mt-1.5 shadow-none tabular-nums"
            aria-describedby={`${idPrefix}-duration-help`}
            aria-invalid={customInvalid || undefined}
            type="date"
            min={tomorrow}
            value={value.customDate}
            disabled={disabled}
            required
            onChange={(e) => onChange({ ...value, customDate: e.target.value })}
          />
        </div>
      ) : null}
      <p
        id={`${idPrefix}-duration-help`}
        className={
          customInvalid ? "text-destructive w-full text-xs" : "text-muted-foreground w-full text-xs"
        }
        role={customInvalid ? "alert" : undefined}
      >
        {customInvalid
          ? "Pick a future expiry date."
          : preview
            ? `Expires ${preview} (Asia/Kathmandu), then a 7-day grace period before read-only.`
            : "Sets the expiry date. After expiry there is a 7-day grace period before read-only."}
      </p>
    </div>
  );
}
