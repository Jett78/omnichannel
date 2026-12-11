import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/** Workspaces (Phase B): every customer workspace, read-only. */
export default async function AdminWorkspacesPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  const workspaces = await platformProvisioningService.listWorkspaces();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Workspaces"
        description="Every workspace across all organizations. Create new ones from the Organizations page."
      />
      <section className="bg-card rounded-2xl border" aria-label="All workspaces">
        {workspaces.length === 0 ? (
          <p className="text-muted-foreground px-4 py-10 text-center text-sm">
            No workspaces yet. Create an organization first, then its workspace.
          </p>
        ) : (
          <ul className="divide-y">
            {workspaces.map((workspace) => (
              <li
                key={workspace.id}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-3 sm:px-5"
              >
                <span className="text-sm font-medium">{workspace.name}</span>
                <span className="text-muted-foreground font-mono text-xs">/{workspace.slug}</span>
                <span className="text-muted-foreground text-xs">
                  {workspace.organization.name}
                  {workspace.owner ? ` · owner ${workspace.owner.email}` : " · no owner"}
                </span>
                <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                  {workspace.memberCount} member{workspace.memberCount === 1 ? "" : "s"} ·{" "}
                  {workspace.channelCount} channel{workspace.channelCount === 1 ? "" : "s"} ·{" "}
                  {workspace.createdAt.toLocaleDateString("en-GB", {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                  })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
