"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { SearchableSelect, type SearchableSelectOption } from "@/components/ui/searchable-select";
import { fetchAdminJson } from "@/features/admin/admin-queries";

export interface UserPickerOption {
  id: string;
  name: string;
  email: string;
}

const DEBOUNCE_MS = 300;

/**
 * Workspace-owner picker backed by server search
 * (GET /api/admin/users/search, max 10) instead of loading every
 * user into the page — safe with thousands of accounts. Typing is
 * debounced 300ms into the React Query key; previous results stay
 * visible while the next search loads. The selected option is
 * remembered locally so its label survives later searches that no
 * longer include it.
 */
export function UserPicker({
  id,
  value,
  onChange,
  initialOption,
  placeholder = "Choose the workspace owner…",
  className,
}: {
  id?: string;
  value: string;
  onChange: (userId: string) => void;
  /** Current owner (edit dialog) so the label shows before any search. */
  initialOption?: UserPickerOption | null;
  placeholder?: string;
  className?: string;
}) {
  const [selected, setSelected] = useState<SearchableSelectOption | null>(
    initialOption
      ? { value: initialOption.id, label: initialOption.name, sublabel: initialOption.email }
      : null,
  );
  // null until the combobox first asks for results (open/typing).
  const [query, setQuery] = useState<string | null>(null);
  const [debouncedQuery, setDebouncedQuery] = useState<string | null>(null);

  useEffect(() => {
    if (query === null) return;
    const timer = setTimeout(() => setDebouncedQuery(query), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const search = useQuery({
    queryKey: ["admin", "users", "search", debouncedQuery],
    queryFn: async (): Promise<{ items: UserPickerOption[]; total: number }> => {
      const params = new URLSearchParams({ q: debouncedQuery ?? "", limit: "10" });
      const data = await fetchAdminJson<{
        items: UserPickerOption[];
        total: number;
      }>(`/api/admin/users/search?${params.toString()}`, "Search failed.");
      if (!Array.isArray(data.items)) throw new Error("Search failed.");
      return data;
    },
    enabled: debouncedQuery !== null,
    placeholderData: keepPreviousData,
  });

  const options: SearchableSelectOption[] = search.isError
    ? []
    : (search.data?.items ?? []).map((user) => ({
        value: user.id,
        label: user.name,
        sublabel: user.email,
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
      searchPlaceholder="Search by name or email…"
      emptyText={
        search.isError
          ? "Couldn't search users — keep typing to retry."
          : "No users match — try a different name or email."
      }
      onQueryChange={setQuery}
      totalMatches={total}
      loading={loading}
    />
  );
}
