"use client";

import { Label } from "@/components/ui/label";

export type AdminSortValue = "newest" | "oldest" | "name_asc" | "name_desc" | "usage_desc";

const BASE_OPTIONS: { value: AdminSortValue; label: string }[] = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "name_asc", label: "Name A–Z" },
  { value: "name_desc", label: "Name Z–A" },
];

/**
 * Shared sort select for admin lists (server-side sort; changing it
 * resets to page 1 at the call site). `includeUsage` adds the
 * Usage page's highest-usage-% order.
 */
export function SortSelect({
  id,
  value,
  onChange,
  includeUsage = false,
}: {
  id: string;
  value: AdminSortValue;
  onChange: (sort: AdminSortValue) => void;
  includeUsage?: boolean;
}) {
  const options = includeUsage
    ? [...BASE_OPTIONS, { value: "usage_desc" as const, label: "Highest usage %" }]
    : BASE_OPTIONS;
  return (
    <div>
      <Label htmlFor={id} className="sr-only">
        Sort
      </Label>
      <select
        id={id}
        className="border-input bg-background h-9 rounded-md border px-3 text-sm"
        value={value}
        onChange={(e) => onChange(e.target.value as AdminSortValue)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
