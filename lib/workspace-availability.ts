/**
 * Workspace availability — the single definition of "this workspace
 * is cut off", shared by every gate (member access, active-workspace
 * resolution, enforcement, webhook/gmail/widget inbound, automation,
 * outbound delivery):
 *
 *  - its organization is soft-deleted (Organization.deletedAt), or
 *  - the workspace itself is suspended (Workspace.suspendedAt).
 *
 * Both keep all data and are reversible (restore / resume); both cut
 * access and processing immediately. Organization deletion wins when
 * both apply — it is the broader action.
 */

export type WorkspaceUnavailableReason = "organization_deleted" | "workspace_suspended";

export interface WorkspaceAvailabilityFields {
  suspendedAt: Date | null;
  organization: { deletedAt: Date | null };
}

export function workspaceUnavailableReason(
  workspace: WorkspaceAvailabilityFields,
): WorkspaceUnavailableReason | null {
  if (workspace.organization.deletedAt) return "organization_deleted";
  if (workspace.suspendedAt) return "workspace_suspended";
  return null;
}

/**
 * Prisma `where` fragment for workspace queries that must only match
 * available workspaces, e.g.
 *   prisma.workspace.findMany({ where: { ...availableWorkspaceWhere, members: ... } })
 * For channel-style queries nest it: `workspace: availableWorkspaceWhere`.
 */
export const availableWorkspaceWhere = {
  suspendedAt: null,
  organization: { deletedAt: null },
} as const;

/** Select shape matching WorkspaceAvailabilityFields. */
export const workspaceAvailabilitySelect = {
  suspendedAt: true,
  organization: { select: { deletedAt: true } },
} as const;
