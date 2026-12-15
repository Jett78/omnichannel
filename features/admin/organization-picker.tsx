"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { SearchableSelect, type SearchableSelectOption } from "@/components/ui/searchable-select";
import { fetchAdminJson } from "@/features/admin/admin-queries";

export interface OrganizationPickerOption {
  id: string;
  name: string;
  slug: string;
}

const DEBOUNCE_MS = 300;

/**
 * Organization picker backed by server search
 * (GET /api/admin/organizations/search, max 10) instead of loading
 * every organization into the page — safe with thousands of
 * customers. Typing is debounced 300ms into the React Query key;
 * previous results stay visible while the next search loads. The
 * selected option is remembered locally so its label survives
 * later searches that no longer include it.
 */
export function OrganizationPicker({
  id,
  value,
  onChange,
  placeholder = "Choose the organization…",
  className,
}: {
  id?: string;
  value: string;
  onChange: (organizationId: string) => void;
  placeholder?: string;
  className?: string;
}) {
  const [selected, setSelected] = useState<SearchableSelectOption | null>(null);
  // null until the combobox first asks for results (open/typing).
  const [query, setQuery] = useState<string | null>(null);
  const [debouncedQuery, setDebouncedQuery] = useState<string | null>(null);

  useEffect(() => {
    if (query === null) return;
    const timer = setTimeout(() => setDebouncedQuery(query), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const search = useQuery({
    queryKey: ["admin", "organizations", "search", debouncedQuery],
    queryFn: async (): Promise<{
      items: OrganizationPickerOption[];
      total: number;
    }> => {
      const params = new URLSearchParams({ q: debouncedQuery ?? "", limit: "10" });
      const data = await fetchAdminJson<{
        items: OrganizationPickerOption[];
        total: number;
      }>(`/api/admin/organizations/search?${params.toString()}`, "Search failed.");
      if (!Array.isArray(data.items)) throw new Error("Search failed.");
      return data;
    },
    enabled: debouncedQuery !== null,
    placeholderData: keepPreviousData,
  });

  const options: SearchableSelectOption[] = search.isError
    ? []
    : (search.data?.items ?? []).map((organization) => ({
        value: organization.id,
        label: organization.name,
        sublabel: `/${organization.slug}`,
      }));
  const total = search.isError ? 0 : search.data?.total;
  const loading = query !== null && (query !== debouncedQuery || search.isFetching);

  const mergedOptions =
    selected && !options.some((option) => option.value === selected.value)
      ? [selected, ...options]
      : options;

  return (
    <SearchableSelect
      id={id}
      className={className}
      value={value}
      onChange={(next) => {
        setSelected(next ? (mergedOptions.find((option) => option.value === next) ?? null) : null);
        onChange(next);
      }}
      options={mergedOptions}
      placeholder={placeholder}
      searchPlaceholder="Search organizations…"
      emptyText={
        search.isError
          ? "Couldn't search organizations — keep typing to retry."
          : "No organizations match — try a different name."
      }
      onQueryChange={setQuery}
      totalMatches={total}
      loading={loading}
    />
  );
}
