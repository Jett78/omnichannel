"use client";

import { Building2, Layers, Plus, UserPlus } from "lucide-react";
import Link from "next/link";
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

interface OnboardResult {
  organization: { name: string };
  owner: { name: string; email: string; created: boolean; emailSent: boolean | null };
  workspace: { name: string };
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
  const [onboard, setOnboard] = useState({
    organizationName: "",
    ownerName: "",
    ownerEmail: "",
    workspaceName: "",
  });
  // Workspace name follows the organization name until edited by hand.
  const [workspaceTouched, setWorkspaceTouched] = useState(false);
  const [onboardError, setOnboardError] = useState<string | null>(null);
  const [onboardNotice, setOnboardNotice] = useState<string | null>(null);
  const [onboardPending, setOnboardPending] = useState(false);
  const [orgName, setOrgName] = useState("");
  const [orgError, setOrgError] = useState<string | null>(null);
  const [orgPending, setOrgPending] = useState(false);
  const [workspaceDrafts, setWorkspaceDrafts] = useState<
    Record<string, { name: string; ownerUserId: string }>
  >({});
  const [workspaceErrors, setWorkspaceErrors] = useState<Record<string, string | null>>({});
  const [workspacePending, setWorkspacePending] = useState<string | null>(null);

  async function onboardCustomer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setOnboardError(null);
    setOnboardNotice(null);
    setOnboardPending(true);
    const res = await fetch("/api/admin/organizations/onboard", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(onboard),
    });
    const data = (await res.json().catch(() => null)) as
      | (OnboardResult & { error?: { message?: string } })
      | null;
    setOnboardPending(false);
    if (!res.ok || !data) {
      setOnboardError(data?.error?.message ?? "Something went wrong. Please try again.");
      // A partial failure may still have created the organization —
      // refresh so it shows at the top of the list either way.
      router.refresh();
      return;
    }
    const ownerNote = data.owner.created
      ? data.owner.emailSent === false
        ? `Owner account created for ${data.owner.email}, but the set-password email could not be sent — resend it from the Users page.`
        : `A set-password email was sent to ${data.owner.email}.`
      : `Existing account ${data.owner.email} was made the owner — no email sent.`;
    setOnboardNotice(
      `Onboarded "${data.organization.name}" with workspace "${data.workspace.name}". ${ownerNote}`,
    );
    setOnboard({ organizationName: "", ownerName: "", ownerEmail: "", workspaceName: "" });
    setWorkspaceTouched(false);
    router.refresh();
  }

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
      <section className="bg-card rounded-2xl border p-4 sm:p-5" aria-label="Onboard customer">
        <h3 className="text-sm font-semibold">Onboard customer</h3>
        <p className="text-muted-foreground mt-0.5 text-xs">
          Creates the organization, the owner&apos;s account and their workspace in one go. The
          owner gets an email to set their own password (valid 7 days); if that email already has
          an account, it becomes the owner instead.
        </p>
        <form
          onSubmit={(e) => void onboardCustomer(e)}
          className="mt-4 grid gap-3 sm:grid-cols-2"
        >
          <div>
            <Label htmlFor="onboard-org-name">Organization name</Label>
            <Input
              id="onboard-org-name"
              className="mt-1.5"
              value={onboard.organizationName}
              onChange={(e) =>
                setOnboard((prev) => ({
                  ...prev,
                  organizationName: e.target.value,
                  workspaceName: workspaceTouched ? prev.workspaceName : e.target.value,
                }))
              }
              placeholder="Customer / company name"
              required
              minLength={2}
              maxLength={80}
            />
          </div>
          <div>
            <Label htmlFor="onboard-workspace-name">Workspace name</Label>
            <Input
              id="onboard-workspace-name"
              className="mt-1.5"
              value={onboard.workspaceName}
              onChange={(e) => {
                setWorkspaceTouched(true);
                setOnboard((prev) => ({ ...prev, workspaceName: e.target.value }));
              }}
              placeholder="Workspace name"
              required
              minLength={2}
              maxLength={80}
            />
          </div>
          <div>
            <Label htmlFor="onboard-owner-name">Owner name</Label>
            <Input
              id="onboard-owner-name"
              className="mt-1.5"
              value={onboard.ownerName}
              onChange={(e) => setOnboard((prev) => ({ ...prev, ownerName: e.target.value }))}
              placeholder="Full name"
              required
              minLength={2}
              maxLength={100}
            />
          </div>
          <div>
            <Label htmlFor="onboard-owner-email">Owner email</Label>
            <Input
              id="onboard-owner-email"
              className="mt-1.5"
              type="email"
              value={onboard.ownerEmail}
              onChange={(e) => setOnboard((prev) => ({ ...prev, ownerEmail: e.target.value }))}
              placeholder="customer@company.com"
              required
            />
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" disabled={onboardPending}>
              <UserPlus className="size-4" />
              {onboardPending ? "Onboarding…" : "Onboard customer"}
            </Button>
          </div>
        </form>
        {onboardError ? (
          <p className="text-destructive mt-3 text-sm" role="alert">
            {onboardError}
          </p>
        ) : null}
        {onboardNotice ? (
          <p className="mt-3 text-sm text-emerald-600">{onboardNotice}</p>
        ) : null}
      </section>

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
              className="bg-card overflow-hidden rounded-2xl border"
              aria-label={`Organization ${organization.name}`}
            >
              {/* Organization header — the customer. Workspaces nest below. */}
              <div className="bg-muted/30 flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-4 sm:px-5">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300">
                  <Building2 className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-muted-foreground text-[11px] font-semibold tracking-wider uppercase">
                      Organization
                    </span>
                    <Link
                      href="/admin/subscriptions"
                      className="bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300 rounded-full px-2 py-0.5 text-xs font-medium"
                      title="Manage subscription"
                    >
                      {organization.planLabel ?? "No plan assigned"}
                    </Link>
                  </div>
                  <h3 className="mt-0.5 truncate text-base font-semibold">{organization.name}</h3>
                </div>
                <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                  Customer since {organization.createdLabel}
                </span>
              </div>

              <div className="flex flex-col gap-4 px-4 py-4 sm:px-5">
                {/* Workspaces belonging to this organization */}
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h4 className="text-sm font-semibold">Workspaces</h4>
                    <span className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-xs font-medium tabular-nums">
                      {organization.workspaceCount}
                    </span>
                    <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                      {organization.memberCount} member
                      {organization.memberCount === 1 ? "" : "s"} across this organization
                    </span>
                  </div>

                  {organization.workspaces.length === 0 ? (
                    <p className="text-muted-foreground bg-muted/30 mt-2.5 rounded-xl border border-dashed px-3.5 py-4 text-sm">
                      No workspaces yet — add the first one below.
                    </p>
                  ) : (
                    <ul className="bg-muted/30 mt-2.5 divide-y overflow-hidden rounded-xl border">
                      {organization.workspaces.map((workspace) => (
                        <li
                          key={workspace.id}
                          className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5"
                        >
                          <span className="bg-card text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-lg border">
                            <Layers className="size-4" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">
                              {workspace.name}
                            </span>
                            <span className="text-muted-foreground block truncate font-mono text-xs">
                              /{workspace.slug}
                            </span>
                          </span>
                          <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                            {workspace.memberCount} member
                            {workspace.memberCount === 1 ? "" : "s"} · {workspace.channelCount}{" "}
                            channel{workspace.channelCount === 1 ? "" : "s"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <form
                  className="bg-muted/30 flex flex-wrap items-end gap-3 rounded-xl border p-3.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void createWorkspace(organization.id);
                  }}
                >
                  <div className="w-full">
                    <h4 className="text-sm font-semibold">Add workspace</h4>
                    <p className="text-muted-foreground mt-0.5 truncate text-xs">
                      Creates a new workspace under {organization.name}.
                    </p>
                  </div>
                  <div className="min-w-48 flex-1">
                    <Label htmlFor={`ws-name-${organization.id}`}>Workspace name</Label>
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
                  <Button
                    type="submit"
                    variant="outline"
                    disabled={workspacePending === organization.id}
                  >
                    <Plus className="size-4" />
                    {workspacePending === organization.id ? "Creating…" : "Create workspace"}
                  </Button>
                  {error ? (
                    <p className="text-destructive w-full text-sm" role="alert">
                      {error}
                    </p>
                  ) : null}
                </form>
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}
