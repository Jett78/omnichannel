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
  Wallet,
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
 * Superadmin console navigation. Overview (Phase A), provisioning
 * (Phase B) and plans/subscriptions/usage (Phase C, shadow mode)
 * are live.
 */
const NAV_ITEMS = [
  { href: "/admin", label: "Overview", icon: LayoutDashboard, phase: null },
  { href: "/admin/organizations", label: "Organizations", icon: Building2, phase: null },
  { href: "/admin/users", label: "Users", icon: Users, phase: null },
  { href: "/admin/workspaces", label: "Workspaces", icon: Layers, phase: null },
  { href: "/admin/plans", label: "Plans", icon: CreditCard, phase: null },
  { href: "/admin/subscriptions", label: "Subscriptions", icon: Receipt, phase: null },
  { href: "/admin/billing", label: "Billing", icon: Wallet, phase: null },
  { href: "/admin/usage", label: "Usage", icon: BarChart3, phase: null },
  { href: "/admin/audit", label: "Audit log", icon: ScrollText, phase: null },
] as const;

/**
 * Hover/focus prefetch per nav item: warm page 1 (or the area's
 * single query) in the React Query cache so the click lands on data,
 * not a skeleton. Keys/params come from admin-queries, matching what
 * each manager requests first. Audit has no client query — skipped.
 * Prefetch failures are swallowed by React Query; the page itself
 * surfaces any real error on mount.
 */
const PREFETCH_BY_HREF: Record<string, (queryClient: QueryClient) => Promise<void>> = {
  "/admin": (queryClient) => queryClient.prefetchQuery(overviewOptions()),
  "/admin/organizations": (queryClient) => queryClient.prefetchQuery(organizationsPageOptions()),
  "/admin/users": (queryClient) => queryClient.prefetchQuery(usersPageOptions()),
  "/admin/workspaces": (queryClient) => queryClient.prefetchQuery(workspacesPageOptions()),
  "/admin/plans": (queryClient) => queryClient.prefetchQuery(plansOptions()),
  "/admin/subscriptions": (queryClient) => queryClient.prefetchQuery(subscriptionsPageOptions()),
  "/admin/audit": (queryClient) => queryClient.prefetchQuery(auditOptions()),
  "/admin/usage": (queryClient) => queryClient.prefetchQuery(usagePageOptions()),
};

export function AdminSidebar({ admin }: { admin: { name: string; email: string } }) {
  const pathname = usePathname();
  const queryClient = useQueryClient();

  function prefetch(href: string) {
    const runPrefetch = PREFETCH_BY_HREF[href];
    if (runPrefetch) void runPrefetch(queryClient);
  }
  return (
    <aside className="bg-sidebar text-sidebar-foreground flex w-full shrink-0 flex-col border-b md:sticky md:top-0 md:h-screen md:w-64 md:border-r md:border-b-0">
      <div className="flex h-14 items-center gap-2 border-b px-4">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 text-white">
          <ShieldCheck className="size-4" />
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-sm font-semibold">Admin console</p>
          <p className="text-muted-foreground truncate text-xs">Platform superadmin</p>
        </div>
      </div>

      <nav
        className="flex gap-1 overflow-x-auto px-3 py-3 md:flex-col md:overflow-y-auto md:py-4"
        aria-label="Admin navigation"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          if (item.phase) {
            return (
              <span
                key={item.href}
                aria-disabled="true"
                title={`Coming in Phase ${item.phase}`}
                className="text-muted-foreground/60 flex shrink-0 cursor-not-allowed items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap"
              >
                <Icon className="size-4 shrink-0" />
                <span className="min-w-0 flex-1">{item.label}</span>
                <span className="bg-muted text-muted-foreground rounded-full px-1.5 py-0.5 text-[10px] font-semibold">
                  Phase {item.phase}
                </span>
              </span>
            );
          }
          const active =
            item.href === "/admin"
              ? pathname === "/admin"
              : pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <Link
              key={item.href}
              href={item.href}
              onMouseEnter={() => prefetch(item.href)}
              onFocus={() => prefetch(item.href)}
              className={cn(
                "relative flex shrink-0 items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors",
                active
                  ? "bg-sidebar-accent text-sidebar-accent-foreground font-semibold before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-brand"
                  : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
              )}
            >
              <Icon className="size-4 shrink-0" />
              <span className="min-w-0 flex-1">{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="mt-auto hidden border-t p-3 md:block">
        <Link
          href="/dashboard"
          className="text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors"
        >
          <ArrowLeft className="size-4 shrink-0" />
          Back to customer app
        </Link>
        <div className="bg-sidebar-accent/60 mt-2 flex items-center gap-2.5 rounded-xl px-2.5 py-2">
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
          className="text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-2 text-sm font-medium"
        >
          <ArrowLeft className="size-4" />
          App
        </Link>
        <LogoutButton iconOnly />
      </div>
    </aside>
  );
}
