import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { prisma } from "@/lib/prisma";

/** Platform audit log (Phase B): read-only superadmin action trail. */
export default async function AdminAuditPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  const entries = await prisma.platformAuditLog.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Audit log"
        description="Latest 100 platform actions — provisioning, grants, and revocations."
      />
      <section className="bg-card rounded-2xl border" aria-label="Platform audit entries">
        {entries.length === 0 ? (
          <p className="text-muted-foreground px-4 py-10 text-center text-sm">
            No platform actions recorded yet.
          </p>
        ) : (
          <ul className="divide-y">
            {entries.map((entry) => (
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
