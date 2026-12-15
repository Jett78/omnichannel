"use client";

import {
  ArrowLeft,
  BarChart3,
  Building2,
  CreditCard,
  Layers,
  LayoutDashboard,
  Receipt,
  ScrollText,
  ShieldCheck,
  Users,
} from "lucide-react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { AvatarWithBadge } from "@/components/avatar-with-badge";
import { LogoutButton } from "@/components/layout/logout-button";
import {
  auditOptions,
  organizationsPageOptions,
  overviewOptions,
  plansOptions,
  subscriptionsPageOptions,
  usagePageOptions,
  usersPageOptions,
  workspacesPageOptions,
} from "@/features/admin/admin-queries";
import { cn } from "@/lib/utils";

/**
 * Superadmin console navigation, grouped by job: who the customers
 * are (Platform), what they pay for (Billing), and the record of
 * admin actions (System). Group labels render on desktop only; on
 * mobile the same items collapse into one horizontal strip.
 */
const NAV_GROUPS = [
  {
    label: "Platform",
    items: [
      { href: "/admin", label: "Overview", icon: LayoutDashboard },
      { href: "/admin/organizations", label: "Organizations", icon: Building2 },
      { href: "/admin/users", label: "Users", icon: Users },
      { href: "/admin/workspaces", label: "Workspaces", icon: Layers },
    ],
  },
  {
    label: "Plans",
    items: [
      { href: "/admin/plans", label: "Plans", icon: CreditCard },
      { href: "/admin/subscriptions", label: "Subscriptions", icon: Receipt },
      { href: "/admin/usage", label: "Usage", icon: BarChart3 },
    ],
  },
  {
    label: "System",
    items: [{ href: "/admin/audit", label: "Audit log", icon: ScrollText }],
  },
] as const;

/**
 * Hover/focus/touch prefetch per nav item: warm page 1 (or the
 * area's single query) in the React Query cache so the click lands
 * on data, not a skeleton. Keys/params come from admin-queries,
 * matching what each manager requests first. Prefetch failures are
 * swallowed by React Query; the page itself surfaces any real error
 * on mount.
 */
const PREFETCH_BY_HREF: Record<string, (queryClient: QueryClient) => Promise<void>> = {
  "/admin": (queryClient) => queryClient.prefetchQuery(overviewOptions()),
  "/admin/organizations": (queryClient) => queryClient.prefetchQuery(organizationsPageOptions()),
  "/admin/users": (queryClient) => queryClient.prefetchQuery(usersPageOptions()),
  "/admin/workspaces": (queryClient) => queryClient.prefetchQuery(workspacesPageOptions()),
  "/admin/plans": (queryClient) => queryClient.prefetchQuery(plansOptions()),
  "/admin/subscriptions": (queryClient) => queryClient.prefetchQuery(subscriptionsPageOptions()),
  "/admin/usage": (queryClient) => queryClient.prefetchQuery(usagePageOptions()),
  "/admin/audit": (queryClient) => queryClient.prefetchQuery(auditOptions()),
};

const NAV_LINK_CLASS =
  "relative flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-3 text-sm whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring/60";

export function AdminSidebar({ admin }: { admin: { name: string; email: string } }) {
  const pathname = usePathname();
  const queryClient = useQueryClient();

  function isActive(href: string) {
    return href === "/admin"
      ? pathname === "/admin"
      : pathname === href || pathname.startsWith(`${href}/`);
  }

  function prefetch(href: string) {
    // Already here — the mounted page owns this query.
    if (isActive(href)) return;
    const runPrefetch = PREFETCH_BY_HREF[href];
    if (runPrefetch) void runPrefetch(queryClient);
  }

  return (
    <aside className="bg-sidebar text-sidebar-foreground flex w-full shrink-0 flex-col border-b md:sticky md:top-0 md:h-dvh md:w-60 md:border-r md:border-b-0">
      <div className="flex h-14 shrink-0 items-center gap-2.5 border-b px-4">
        <span className="bg-primary text-primary-foreground relative flex size-8 shrink-0 items-center justify-center rounded-lg">
          <ShieldCheck className="size-4" aria-hidden="true" />
          <span
            className="bg-brand absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2 ring-[var(--sidebar)]"
            aria-hidden="true"
          />
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-sm font-semibold tracking-tight">Admin console</p>
          <p className="text-muted-foreground truncate text-xs">Platform superadmin</p>
        </div>
      </div>

      <nav
        className="flex gap-1 overflow-x-auto px-3 py-2.5 [scrollbar-width:none] md:flex-1 md:flex-col md:gap-5 md:overflow-x-visible md:overflow-y-auto md:py-4 [&::-webkit-scrollbar]:hidden"
        aria-label="Admin navigation"
      >
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className="flex gap-1 md:flex-col md:gap-0.5">
            <p
              className="text-muted-foreground hidden px-3 pt-1 pb-1.5 text-[11px] font-semibold tracking-wider uppercase md:block"
              aria-hidden="true"
            >
              {group.label}
            </p>
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = isActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  onMouseEnter={() => prefetch(item.href)}
                  onFocus={() => prefetch(item.href)}
                  onTouchStart={() => prefetch(item.href)}
                  className={cn(
                    NAV_LINK_CLASS,
                    active
                      ? "bg-sidebar-accent text-sidebar-accent-foreground font-semibold before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-brand"
                      : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground font-medium",
                  )}
                >
                  <Icon
                    className={cn("size-4 shrink-0", active && "text-primary")}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1">{item.label}</span>
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="mt-auto hidden shrink-0 border-t p-3 md:block">
        <Link
          href="/dashboard"
          className={cn(
            NAV_LINK_CLASS,
            "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground font-medium",
          )}
        >
          <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />
          Back to customer app
        </Link>
        <div className="mt-2 flex items-center gap-2.5 border-t px-2.5 pt-3 pb-0.5">
          <AvatarWithBadge name={admin.name || admin.email} size="sm" />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-sm font-medium">{admin.name}</p>
            <p className="text-muted-foreground truncate text-xs">{admin.email}</p>
          </div>
          <LogoutButton iconOnly />
        </div>
      </div>

      {/* Mobile: identity + exit actions under the nav strip. */}
      <div className="flex items-center gap-2.5 border-t px-4 py-2.5 md:hidden">
        <AvatarWithBadge name={admin.name || admin.email} size="sm" />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-sm font-medium">{admin.name}</p>
          <p className="text-muted-foreground truncate text-xs">{admin.email}</p>
        </div>
        <Link
          href="/dashboard"
          aria-label="Back to customer app"
          className="text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring/60"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          App
        </Link>
        <LogoutButton iconOnly />
      </div>
    </aside>
  );
}
