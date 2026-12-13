"use client";

import { useEffect, useRef, useState } from "react";

import {
  SearchableSelect,
  type SearchableSelectOption,
} from "@/components/ui/searchable-select";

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
 * debounced 300ms; stale responses are dropped by sequence number.
 * The selected option is remembered locally so its label survives
 * later searches that no longer include it.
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
  const [options, setOptions] = useState<SearchableSelectOption[]>([]);
  const [total, setTotal] = useState<number | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<SearchableSelectOption | null>(
    initialOption
      ? { value: initialOption.id, label: initialOption.name, sublabel: initialOption.email }
      : null,
  );
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sequenceRef = useRef(0);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      sequenceRef.current += 1;
    },
    [],
  );

  function handleQueryChange(query: string) {
    if (timerRef.current) clearTimeout(timerRef.current);
    const sequence = ++sequenceRef.current;
    setLoading(true);
    timerRef.current = setTimeout(() => {
      void (async () => {
        try {
          const params = new URLSearchParams({ q: query, limit: "10" });
          const res = await fetch(`/api/admin/users/search?${params.toString()}`);
          if (sequence !== sequenceRef.current) return;
          if (!res.ok) throw new Error("search failed");
          const data = (await res.json()) as {
            items: UserPickerOption[];
            total: number;
          };
          if (sequence !== sequenceRef.current) return;
          setOptions(
            data.items.map((user) => ({
              value: user.id,
              label: user.name,
              sublabel: user.email,
            })),
          );
          setTotal(data.total);
        } catch {
          if (sequence !== sequenceRef.current) return;
          setOptions([]);
          setTotal(0);
        } finally {
          if (sequence === sequenceRef.current) setLoading(false);
        }
      })();
    }, DEBOUNCE_MS);
  }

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
        setSelected(
          next ? (mergedOptions.find((option) => option.value === next) ?? null) : null,
        );
        onChange(next);
      }}
      options={mergedOptions}
      placeholder={placeholder}
      searchPlaceholder="Search by name or email…"
      emptyText="No users match."
      onQueryChange={handleQueryChange}
      totalMatches={total}
      loading={loading}
    />
  );
}
