"use client";

import { Check, ChevronDown, Search, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { cn } from "@/lib/utils";

export interface SearchableSelectOption {
  value: string;
  label: string;
  /** Secondary text (e.g. email) — shown under the label, also searched. */
  sublabel?: string;
}

/** Dropdown never renders more than this many options at once. */
const MAX_VISIBLE = 10;

/**
 * Searchable single-select combobox (no popover/command primitive in
 * this codebase): type to filter by label/sublabel, at most
 * MAX_VISIBLE results with a "keep typing" hint when truncated,
 * arrow keys + Enter + Escape, clear button to change selection.
 * Value semantics match a native <select>: onChange gets the option
 * value, "" when cleared.
 */
export function SearchableSelect({
  id,
  value,
  onChange,
  options,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  emptyText = "No matches.",
  disabled = false,
  className,
  onQueryChange,
  totalMatches,
  loading = false,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: SearchableSelectOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string;
  /**
   * Async mode: called with the typed query (and "" on open) so the
   * parent can fetch server-side matches into `options`. Local
   * filtering still applies on top — server matches by the same
   * label/sublabel text pass through unchanged.
   */
  onQueryChange?: (query: string) => void;
  /** Full server match count for the "keep typing" hint (async mode). */
  totalMatches?: number;
  loading?: boolean;
}) {
  const listboxId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [dropUp, setDropUp] = useState(false);
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState(0);

  const selected = options.find((option) => option.value === value) ?? null;

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return options;
    return options.filter(
      (option) =>
        option.label.toLowerCase().includes(needle) ||
        (option.sublabel?.toLowerCase().includes(needle) ?? false),
    );
  }, [options, query]);
  const visible = matches.slice(0, MAX_VISIBLE);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  function openDropdown() {
    if (disabled) return;
    // Flip upward when there is not enough room below the field.
    const rect = rootRef.current?.getBoundingClientRect();
    if (rect) {
      const below = window.innerHeight - rect.bottom;
      setDropUp(below < 320 && rect.top > below);
    }
    setOpen(true);
    setQuery("");
    onQueryChange?.("");
    const selectedIndex = options.findIndex((option) => option.value === value);
    setHighlighted(selectedIndex >= 0 && selectedIndex < MAX_VISIBLE ? selectedIndex : 0);
  }

  function choose(option: SearchableSelectOption) {
    onChange(option.value);
    setOpen(false);
    setQuery("");
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openDropdown();
        return;
      }
      if (visible.length === 0) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setHighlighted((prev) => (prev + delta + visible.length) % visible.length);
    } else if (event.key === "Enter") {
      if (open && visible[highlighted]) {
        event.preventDefault();
        choose(visible[highlighted]);
      }
    } else if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        setOpen(false);
        setQuery("");
      }
    } else if (event.key === "Tab") {
      setOpen(false);
      setQuery("");
    }
  }

  return (
    <div ref={rootRef} className={cn("relative w-full", className)}>
      <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={
          open && visible[highlighted] ? `${listboxId}-${highlighted}` : undefined
        }
        aria-autocomplete="list"
        autoComplete="off"
        disabled={disabled}
        placeholder={open ? searchPlaceholder : placeholder}
        value={open ? query : (selected?.label ?? "")}
        onFocus={openDropdown}
        onClick={() => {
          if (!open) openDropdown();
        }}
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlighted(0);
          onQueryChange?.(event.target.value);
          if (!open) setOpen(true);
        }}
        onKeyDown={onKeyDown}
        className="border-input bg-background placeholder:text-muted-foreground focus-visible:ring-ring/50 h-9 w-full rounded-md border pr-14 pl-8 text-sm outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50"
      />
      {selected && !disabled ? (
        <button
          type="button"
          aria-label="Clear selection"
          className="text-muted-foreground hover:text-foreground absolute top-1/2 right-7 -translate-y-1/2"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onChange("");
            setQuery("");
            inputRef.current?.focus();
          }}
        >
          <X className="size-4" />
        </button>
      ) : null}
      <ChevronDown className="text-muted-foreground pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2" />

      {open ? (
        <div
          className={cn(
            "bg-popover text-popover-foreground absolute right-0 left-0 z-50 overflow-hidden rounded-xl border",
            dropUp ? "bottom-full mb-1.5" : "top-full mt-1.5",
          )}
        >
          <ul id={listboxId} role="listbox" className="max-h-72 overflow-y-auto p-1">
            {visible.length === 0 ? (
              <li className="text-muted-foreground px-2.5 py-3 text-sm">
                {loading ? "Searching…" : emptyText}
              </li>
            ) : (
              visible.map((option, index) => {
                const isSelected = option.value === value;
                return (
                  <li
                    key={option.value}
                    id={`${listboxId}-${index}`}
                    role="option"
                    aria-selected={isSelected}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm",
                      index === highlighted && "bg-muted",
                    )}
                    onMouseEnter={() => setHighlighted(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(option)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{option.label}</span>
                      {option.sublabel ? (
                        <span className="text-muted-foreground block truncate text-xs">
                          {option.sublabel}
                        </span>
                      ) : null}
                    </span>
                    {isSelected ? <Check className="size-4 shrink-0" /> : null}
                  </li>
                );
              })
            )}
          </ul>
          {(totalMatches ?? matches.length) > MAX_VISIBLE ? (
            <p className="text-muted-foreground border-t px-3 py-2 text-xs">
              Showing {MAX_VISIBLE} of {totalMatches ?? matches.length} — keep typing to
              narrow.
            </p>
          ) : loading ? (
            <p className="text-muted-foreground border-t px-3 py-2 text-xs">Searching…</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
