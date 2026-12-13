import { Building2, Layers } from "lucide-react";
import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import {
  SuspendedBadge,
  WorkspaceAdminActions,
} from "@/features/admin/workspace-admin-actions";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/**
 * Workspaces (Phase B): every customer workspace, grouped under its
 * organization so workspace vs organization is never ambiguous even
 * when both share a name (backfilled orgs do). Rows carry the same
 * Edit / Suspend / Resume actions as the Organizations page.
 */
export default async function AdminWorkspacesPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  const [workspaces, users] = await Promise.all([
    platformProvisioningService.listWorkspaces(),
    platformProvisioningService.listUsers(),
  ]);
  const owners = users.map((user) => ({ id: user.id, name: user.name, email: user.email }));

  const groups = new Map<
    string,
    { organization: (typeof workspaces)[number]["organization"]; workspaces: typeof workspaces }
  >();
  for (const workspace of workspaces) {
    const group = groups.get(workspace.organization.id) ?? {
      organization: workspace.organization,
      workspaces: [],
    };
    group.workspaces.push(workspace);
    groups.set(workspace.organization.id, group);
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Workspaces"
        description="Every workspace across all organizations, grouped by customer. Edit, suspend or resume a workspace here; create new ones from the Organizations page."
      />

      {workspaces.length === 0 ? (
        <p className="text-muted-foreground bg-card rounded-2xl border px-4 py-10 text-center text-sm">
          No workspaces yet. Create an organization first, then its workspace.
        </p>
      ) : (
        [...groups.values()].map(({ organization, workspaces: orgWorkspaces }) => (
          <section
            key={organization.id}
            className="bg-card rounded-2xl border"
            aria-label={`Workspaces of ${organization.name}`}
          >
            <div className="bg-muted/30 flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3.5 sm:px-5">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300">
                <Building2 className="size-4.5" />
              </span>
              <div className="min-w-0 flex-1">
                <span className="text-muted-foreground block text-[11px] font-semibold tracking-wider uppercase">
                  Organization
                </span>
                <h3 className="truncate text-sm font-semibold">{organization.name}</h3>
              </div>
              <span className="bg-muted text-muted-foreground shrink-0 rounded-full px-2 py-0.5 text-xs font-medium tabular-nums">
                {orgWorkspaces.length} workspace{orgWorkspaces.length === 1 ? "" : "s"}
              </span>
            </div>

            <ul className="divide-y">
              {orgWorkspaces.map((workspace) => (
                <li
                  key={workspace.id}
                  className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 sm:px-5 ${
                    workspace.suspendedAt ? "opacity-60" : ""
                  }`}
                >
                  <span className="bg-muted/40 text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-lg border">
                    <Layers className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1 basis-48">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="truncate text-sm font-medium">{workspace.name}</span>
                      {workspace.suspendedAt ? <SuspendedBadge /> : null}
                    </span>
                    <span className="text-muted-foreground block truncate font-mono text-xs">
                      /{workspace.slug}
                    </span>
                    {workspace.suspendedAt ? (
                      <span className="text-muted-foreground block truncate text-xs">
                        Suspended{" "}
                        {workspace.suspendedAt.toLocaleDateString("en-GB", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
                        {workspace.suspendedByEmail ? ` by ${workspace.suspendedByEmail}` : ""}
                        {workspace.suspensionReason ? ` — ${workspace.suspensionReason}` : ""}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-muted-foreground min-w-0 text-xs">
                    {workspace.owner ? (
                      <>
                        Owner{" "}
                        <span className="text-foreground font-medium">{workspace.owner.name}</span>{" "}
                        <span className="break-all">({workspace.owner.email})</span>
                      </>
                    ) : (
                      <span className="text-amber-600 dark:text-amber-400">No owner</span>
                    )}
                  </span>
                  <span className="text-muted-foreground ml-auto shrink-0 text-xs tabular-nums">
                    {workspace.memberCount} member{workspace.memberCount === 1 ? "" : "s"} ·{" "}
                    {workspace.channelCount} channel{workspace.channelCount === 1 ? "" : "s"} ·{" "}
                    {workspace.createdAt.toLocaleDateString("en-GB", {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                    })}
                  </span>
                  <WorkspaceAdminActions
                    workspace={{
                      id: workspace.id,
                      name: workspace.name,
                      slug: workspace.slug,
                      suspendedAt: workspace.suspendedAt?.toISOString() ?? null,
                      suspendedByEmail: workspace.suspendedByEmail,
                      suspensionReason: workspace.suspensionReason,
                      owner: workspace.owner,
                    }}
                    owners={owners}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
