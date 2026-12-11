import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { prisma } from "@/lib/prisma";

/**
 * Superadmin overview (Phase A): real platform-wide counts straight
 * from the database — no sample data. Provisioning, plans, and usage
 * sections arrive in Phases B–D.
 */
export default async function AdminOverviewPage() {
  await connection();
  // Guard again here, before any query: with streaming, the layout
  // guard alone does not stop this page rendering into the payload.
  await requirePlatformAdminPage();

  const [
    userCount,
    platformAdminCount,
    workspaceCount,
    channelCount,
    connectedChannelCount,
    conversationCount,
    openConversationCount,
    messageCount,
    recentAudit,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { isPlatformAdmin: true } }),
    prisma.workspace.count(),
    prisma.channel.count(),
    prisma.channel.count({ where: { status: "CONNECTED" } }),
    prisma.conversation.count(),
    prisma.conversation.count({ where: { status: "OPEN" } }),
    prisma.message.count(),
    prisma.platformAuditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
  ]);

  const stats = [
    {
      label: "Users",
      value: userCount,
      hint: `${platformAdminCount} platform admin${platformAdminCount === 1 ? "" : "s"}`,
    },
    { label: "Workspaces", value: workspaceCount, hint: "Customer workspaces" },
    {
      label: "Channels",
      value: channelCount,
      hint: `${connectedChannelCount} connected`,
    },
    {
      label: "Conversations",
      value: conversationCount,
      hint: `${openConversationCount} open`,
    },
    { label: "Messages", value: messageCount, hint: "All time, all channels" },
  ];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Overview"
        description="Platform-wide totals across every customer workspace."
      />

      <section
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5"
        aria-label="Platform totals"
      >
        {stats.map((stat) => (
          <div key={stat.label} className="bg-card rounded-2xl border p-4">
            <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              {stat.label}
            </p>
            <p className="mt-1.5 text-2xl font-bold tracking-tight tabular-nums">
              {stat.value.toLocaleString("en-US")}
            </p>
            <p className="text-muted-foreground mt-0.5 text-xs">{stat.hint}</p>
          </div>
        ))}
      </section>

      <section className="bg-card rounded-2xl border" aria-label="Recent platform activity">
        <div className="border-b px-4 py-3 sm:px-5">
          <h3 className="text-sm font-semibold">Recent platform activity</h3>
          <p className="text-muted-foreground text-xs">
            Superadmin actions recorded in the platform audit log.
          </p>
        </div>
        {recentAudit.length === 0 ? (
          <p className="text-muted-foreground px-4 py-8 text-center text-sm sm:px-5">
            No platform actions recorded yet. Granting or revoking a platform admin will appear
            here.
          </p>
        ) : (
          <ul className="divide-y">
            {recentAudit.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-3 sm:px-5"
              >
                <span className="bg-muted rounded-md px-1.5 py-0.5 font-mono text-xs">
                  {entry.action}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm">
                  {entry.actorEmail}
                  {entry.targetType ? (
                    <span className="text-muted-foreground">
                      {" "}
                      → {entry.targetType}
                      {entry.targetId ? ` ${entry.targetId}` : ""}
                    </span>
                  ) : null}
                </span>
                <time className="text-muted-foreground shrink-0 text-xs tabular-nums">
                  {entry.createdAt.toLocaleString("en-GB", {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
