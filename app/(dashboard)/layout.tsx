import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { AppShell } from "@/components/layout/app-shell";
import { getActiveWorkspace } from "@/lib/active-workspace";
import { getWorkspacePlanBanner } from "@/lib/entitlement-enforcement";
import { getCurrentUser } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { workspaceService } from "@/services/workspace.service";

/**
 * The REAL auth gate for the dashboard group (the proxy is only an
 * optimistic cookie check): no session → /api/session-expired (clears the stale cookie, then /login).
 */
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/api/session-expired");

  const activeWorkspace = await getActiveWorkspace(user.id);
  const [
    workspaces,
    notifications,
    inboxUnreadCount,
    searchContacts,
    searchConversations,
    dbUser,
    planBanner,
  ] = await Promise.all([
      workspaceService.listWorkspacesForUser(user.id),
      prisma.notification.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        take: 10,
      }),
      activeWorkspace
        ? prisma.conversation
            .aggregate({
              where: { workspaceId: activeWorkspace.id, status: "OPEN" },
              _sum: { unreadCount: true },
            })
            .then((result) => result._sum.unreadCount ?? 0)
        : Promise.resolve(0),
      // Real rows for the header ⌘K search (contacts + recent threads).
      activeWorkspace
        ? prisma.contact.findMany({
            where: { workspaceId: activeWorkspace.id },
            orderBy: { updatedAt: "desc" },
            take: 100,
            select: { id: true, displayName: true, email: true },
          })
        : Promise.resolve([]),
      activeWorkspace
        ? prisma.conversation.findMany({
            where: { workspaceId: activeWorkspace.id },
            orderBy: { lastMessageAt: "desc" },
            take: 50,
            select: {
              id: true,
              contact: { select: { displayName: true } },
              messages: {
                orderBy: { createdAt: "desc" },
                take: 1,
                select: { body: true },
              },
            },
          })
        : Promise.resolve([]),
      // Platform-admin flag from the DB (not the session cookie cache)
      // so the sidebar's Admin console entry appears/disappears as soon
      // as the flag changes (Phase A).
      prisma.user.findUnique({
        where: { id: user.id },
        select: { isPlatformAdmin: true },
      }),
      // Phase D plan banner (lifecycle state / near-limit usage).
      // Best-effort: a banner failure must never break the dashboard.
      activeWorkspace
        ? getWorkspacePlanBanner(activeWorkspace.id).catch(() => null)
        : Promise.resolve(null),
    ]);

  const activeRole = activeWorkspace
    ? workspaces.find((w) => w.id === activeWorkspace.id)?.members[0]?.role
    : undefined;

  return (
    <AppShell
      user={{ name: user.name, email: user.email }}
      isPlatformAdmin={dbUser?.isPlatformAdmin ?? false}
      canViewSubscription={activeRole ? hasPermission(activeRole, "workspace.update") : false}
      planBanner={planBanner}
      inboxUnreadCount={inboxUnreadCount}
      searchContacts={searchContacts.map((c) => ({
        id: c.id,
        name: c.displayName,
        email: c.email,
      }))}
      searchConversations={searchConversations.map((c) => ({
        id: c.id,
        contactName: c.contact.displayName,
        snippet: c.messages[0]?.body ?? "Attachment",
      }))}
      workspaces={workspaces.map((w) => ({ id: w.id, name: w.name, slug: w.slug }))}
      activeWorkspaceId={activeWorkspace?.id ?? null}
      notifications={notifications.map((n) => ({
        id: n.id,
        title: n.title,
        body: n.body,
        isRead: n.isRead,
        createdAtLabel: n.createdAt.toLocaleString("en-GB", {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        }),
      }))}
    >
      {children}
    </AppShell>
  );
}
