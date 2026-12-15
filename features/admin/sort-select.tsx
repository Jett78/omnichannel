"use client";

import { ArrowUpDown, ChevronDown } from "lucide-react";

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
 * Usage page's highest-usage-% order. Native select underneath, so
 * keyboard/screen-reader behaviour stays the platform default; the
 * icons are decoration only.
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
    <div className="relative min-w-0">
      <Label htmlFor={id} className="sr-only">
        Sort
      </Label>
      <ArrowUpDown
        className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
        aria-hidden="true"
      />
      <select
        id={id}
        aria-label="Sort"
        className="border-input bg-background hover:border-foreground/30 focus-visible:border-ring focus-visible:ring-ring/40 h-9 w-full cursor-pointer appearance-none rounded-lg border pr-8 pl-8 text-sm transition-colors outline-none focus-visible:ring-2 sm:w-auto"
        value={value}
        onChange={(e) => onChange(e.target.value as AdminSortValue)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown
        className="text-muted-foreground pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2"
        aria-hidden="true"
      />
    </div>
  );
}
