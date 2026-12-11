"use client";

import { Building2, Layers, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface AdminOrganizationRow {
  id: string;
  name: string;
  slug: string;
  createdLabel: string;
  workspaceCount: number;
  memberCount: number;
  /** Current plan label (Phase C), or null when unassigned. */
  planLabel: string | null;
  workspaces: {
    id: string;
    name: string;
    slug: string;
    memberCount: number;
    channelCount: number;
  }[];
}

export interface AdminOwnerOption {
  id: string;
  name: string;
  email: string;
}

async function postJson(url: string, body: unknown): Promise<string | null> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.ok) return null;
  const data = (await res.json().catch(() => null)) as {
    error?: { message?: string };
  } | null;
  return data?.error?.message ?? "Something went wrong. Please try again.";
}

/**
 * Organizations (Phase B): create a customer organization, then create
 * workspaces under it with an existing user as owner. Provisioning
 * order is organization → user (Users page) → workspace.
 */
export function OrganizationsManager({
  organizations,
  owners,
}: {
  organizations: AdminOrganizationRow[];
  owners: AdminOwnerOption[];
}) {
  const router = useRouter();
  const [orgName, setOrgName] = useState("");
  const [orgError, setOrgError] = useState<string | null>(null);
  const [orgPending, setOrgPending] = useState(false);
  const [workspaceDrafts, setWorkspaceDrafts] = useState<
    Record<string, { name: string; ownerUserId: string }>
  >({});
  const [workspaceErrors, setWorkspaceErrors] = useState<Record<string, string | null>>({});
  const [workspacePending, setWorkspacePending] = useState<string | null>(null);

  async function createOrganization(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setOrgError(null);
    setOrgPending(true);
    const error = await postJson("/api/admin/organizations", { name: orgName });
    setOrgPending(false);
    if (error) {
      setOrgError(error);
      return;
    }
    setOrgName("");
    router.refresh();
  }

  async function createWorkspace(organizationId: string) {
    const draft = workspaceDrafts[organizationId] ?? { name: "", ownerUserId: "" };
    setWorkspaceErrors((prev) => ({ ...prev, [organizationId]: null }));
    setWorkspacePending(organizationId);
    const error = await postJson(`/api/admin/organizations/${organizationId}/workspaces`, draft);
    setWorkspacePending(null);
    if (error) {
      setWorkspaceErrors((prev) => ({ ...prev, [organizationId]: error }));
      return;
    }
    setWorkspaceDrafts((prev) => ({ ...prev, [organizationId]: { name: "", ownerUserId: "" } }));
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="bg-card rounded-2xl border p-4 sm:p-5" aria-label="Create organization">
        <h3 className="text-sm font-semibold">New organization</h3>
        <p className="text-muted-foreground mt-0.5 text-xs">
          One organization per customer. Assign their plan on the Subscriptions page.
        </p>
        <form onSubmit={(e) => void createOrganization(e)} className="mt-4 flex flex-wrap gap-3">
          <div className="min-w-56 flex-1">
            <Label htmlFor="org-name" className="sr-only">
              Organization name
            </Label>
            <Input
              id="org-name"
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              placeholder="Customer / company name"
              required
              minLength={2}
              maxLength={80}
            />
          </div>
          <Button type="submit" disabled={orgPending}>
            <Plus className="size-4" />
            {orgPending ? "Creating…" : "Create organization"}
          </Button>
        </form>
        {orgError ? (
          <p className="text-destructive mt-3 text-sm" role="alert">
            {orgError}
          </p>
        ) : null}
      </section>

      {organizations.length === 0 ? (
        <p className="text-muted-foreground bg-card rounded-2xl border px-4 py-10 text-center text-sm">
          No organizations yet. Create the first customer organization above.
        </p>
      ) : (
        organizations.map((organization) => {
          const draft = workspaceDrafts[organization.id] ?? { name: "", ownerUserId: "" };
          const error = workspaceErrors[organization.id];
          return (
            <section
              key={organization.id}
              className="bg-card rounded-2xl border"
              aria-label={`Organization ${organization.name}`}
            >
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b px-4 py-3 sm:px-5">
                <Building2 className="text-muted-foreground size-4 shrink-0 translate-y-0.5" />
                <h3 className="text-sm font-semibold">{organization.name}</h3>
                <span className="text-muted-foreground font-mono text-xs">/{organization.slug}</span>
                <a
                  href="/admin/subscriptions"
                  className="bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300 rounded-full px-2 py-0.5 text-xs font-medium"
                  title="Manage subscription"
                >
                  {organization.planLabel ?? "No plan assigned"}
                </a>
                <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                  {organization.workspaceCount} workspace
                  {organization.workspaceCount === 1 ? "" : "s"} · {organization.memberCount}{" "}
                  member{organization.memberCount === 1 ? "" : "s"} · since{" "}
                  {organization.createdLabel}
                </span>
              </div>

              {organization.workspaces.length === 0 ? (
                <p className="text-muted-foreground px-4 py-4 text-sm sm:px-5">
                  No workspaces yet — create the first one below.
                </p>
              ) : (
                <ul className="divide-y">
                  {organization.workspaces.map((workspace) => (
                    <li
                      key={workspace.id}
                      className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-3 sm:px-5"
                    >
                      <Layers className="text-muted-foreground size-4 shrink-0 translate-y-0.5" />
                      <span className="text-sm font-medium">{workspace.name}</span>
                      <span className="text-muted-foreground font-mono text-xs">
                        /{workspace.slug}
                      </span>
                      <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                        {workspace.memberCount} member{workspace.memberCount === 1 ? "" : "s"} ·{" "}
                        {workspace.channelCount} channel{workspace.channelCount === 1 ? "" : "s"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              <form
                className="flex flex-wrap items-end gap-3 border-t px-4 py-4 sm:px-5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void createWorkspace(organization.id);
                }}
              >
                <div className="min-w-48 flex-1">
                  <Label htmlFor={`ws-name-${organization.id}`}>New workspace</Label>
                  <Input
                    id={`ws-name-${organization.id}`}
                    className="mt-1.5"
                    value={draft.name}
                    onChange={(e) =>
                      setWorkspaceDrafts((prev) => ({
                        ...prev,
                        [organization.id]: { ...draft, name: e.target.value },
                      }))
                    }
                    placeholder="Workspace name"
                    required
                    minLength={2}
                    maxLength={80}
                  />
                </div>
                <div className="min-w-56 flex-1">
                  <Label htmlFor={`ws-owner-${organization.id}`}>Owner</Label>
                  <select
                    id={`ws-owner-${organization.id}`}
                    className="border-input bg-background mt-1.5 h-9 w-full rounded-md border px-3 text-sm"
                    value={draft.ownerUserId}
                    onChange={(e) =>
                      setWorkspaceDrafts((prev) => ({
                        ...prev,
                        [organization.id]: { ...draft, ownerUserId: e.target.value },
                      }))
                    }
                    required
                  >
                    <option value="" disabled>
                      Choose the workspace owner…
                    </option>
                    {owners.map((owner) => (
                      <option key={owner.id} value={owner.id}>
                        {owner.name} ({owner.email})
                      </option>
                    ))}
                  </select>
                </div>
                <Button type="submit" variant="outline" disabled={workspacePending === organization.id}>
                  <Plus className="size-4" />
                  {workspacePending === organization.id ? "Creating…" : "Create workspace"}
                </Button>
                {error ? (
                  <p className="text-destructive w-full text-sm" role="alert">
                    {error}
                  </p>
                ) : null}
              </form>
            </section>
          );
        })
      )}
    </div>
  );
}
