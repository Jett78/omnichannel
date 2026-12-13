"use client";

import { Ban, Pencil, Play } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";

export interface AdminWorkspaceRow {
  id: string;
  name: string;
  slug: string;
  /** ISO timestamp when suspended, null when active. */
  suspendedAt: string | null;
  suspendedByEmail: string | null;
  suspensionReason: string | null;
  owner: { id: string; name: string; email: string } | null;
}

export interface AdminWorkspaceOwnerOption {
  id: string;
  name: string;
  email: string;
}

async function sendJson(
  method: string,
  url: string,
  body: unknown,
): Promise<string | null> {
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.ok) return null;
  const data = (await res.json().catch(() => null)) as {
    error?: { message?: string };
  } | null;
  return data?.error?.message ?? "Something went wrong. Please try again.";
}

/** Amber Suspended badge shown on workspace rows in admin lists. */
export function SuspendedBadge() {
  return (
    <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
      Suspended
    </span>
  );
}

/**
 * Per-workspace admin actions, shared by the Organizations page
 * workspace rows and the Workspaces page: Edit (name/slug/owner),
 * Suspend (confirm + optional reason, no password — reversible),
 * Resume (immediate, like organization Restore).
 */
export function WorkspaceAdminActions({
  workspace,
  owners,
}: {
  workspace: AdminWorkspaceRow;
  owners: AdminWorkspaceOwnerOption[];
}) {
  const router = useRouter();
  const suspended = workspace.suspendedAt !== null;

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState(workspace.name);
  const [editSlug, setEditSlug] = useState(workspace.slug);
  const [editOwnerId, setEditOwnerId] = useState(workspace.owner?.id ?? "");
  const [editError, setEditError] = useState<string | null>(null);
  const [editPending, setEditPending] = useState(false);

  const [suspendOpen, setSuspendOpen] = useState(false);
  const [suspendReason, setSuspendReason] = useState("");
  const [suspendError, setSuspendError] = useState<string | null>(null);
  const [suspendPending, setSuspendPending] = useState(false);

  const [resumeError, setResumeError] = useState<string | null>(null);
  const [resumePending, setResumePending] = useState(false);

  const slugChanged = editSlug.trim() !== workspace.slug;
  const ownerChanged = editOwnerId !== "" && editOwnerId !== (workspace.owner?.id ?? "");

  function openEdit() {
    setEditName(workspace.name);
    setEditSlug(workspace.slug);
    setEditOwnerId(workspace.owner?.id ?? "");
    setEditError(null);
    setEditOpen(true);
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editOwnerId) {
      setEditError("Choose the workspace owner.");
      return;
    }
    setEditError(null);
    setEditPending(true);
    const error = await sendJson("PATCH", `/api/admin/workspaces/${workspace.id}`, {
      name: editName.trim(),
      slug: editSlug.trim(),
      ownerUserId: editOwnerId,
    });
    setEditPending(false);
    if (error) {
      setEditError(error);
      return;
    }
    setEditOpen(false);
    router.refresh();
  }

  async function suspend() {
    setSuspendError(null);
    setSuspendPending(true);
    const error = await sendJson("POST", `/api/admin/workspaces/${workspace.id}/suspend`, {
      ...(suspendReason.trim() ? { reason: suspendReason.trim() } : {}),
    });
    setSuspendPending(false);
    if (error) {
      setSuspendError(error);
      return;
    }
    setSuspendOpen(false);
    setSuspendReason("");
    router.refresh();
  }

  async function resume() {
    setResumeError(null);
    setResumePending(true);
    const error = await sendJson("POST", `/api/admin/workspaces/${workspace.id}/resume`, {});
    setResumePending(false);
    if (error) {
      setResumeError(error);
      return;
    }
    router.refresh();
  }

  return (
    <span className="flex shrink-0 flex-wrap items-center gap-1">
      <Button type="button" variant="ghost" size="sm" onClick={openEdit}>
        <Pencil className="size-4" />
        Edit
      </Button>
      {suspended ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={resumePending}
          onClick={() => void resume()}
        >
          <Play className="size-4" />
          {resumePending ? "Resuming…" : "Resume"}
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-amber-700 hover:bg-amber-50 hover:text-amber-800 dark:text-amber-300 dark:hover:bg-amber-500/10 dark:hover:text-amber-200"
          onClick={() => {
            setSuspendReason("");
            setSuspendError(null);
            setSuspendOpen(true);
          }}
        >
          <Ban className="size-4" />
          Suspend
        </Button>
      )}
      {resumeError ? (
        <span className="text-destructive w-full text-xs" role="alert">
          {resumeError}
        </span>
      ) : null}

      <Dialog
        open={editOpen}
        onOpenChange={(open) => {
          if (!editPending) setEditOpen(open);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit workspace</DialogTitle>
            <DialogDescription>
              Name, slug and owner for “{workspace.name}”. Suspended workspaces can be edited
              too.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void saveEdit(e)} className="flex flex-col gap-4">
            <div>
              <Label htmlFor={`edit-ws-name-${workspace.id}`}>Workspace name</Label>
              <Input
                id={`edit-ws-name-${workspace.id}`}
                className="mt-1.5"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                required
                minLength={2}
                maxLength={80}
              />
            </div>
            <div>
              <Label htmlFor={`edit-ws-slug-${workspace.id}`}>Slug</Label>
              <Input
                id={`edit-ws-slug-${workspace.id}`}
                className="mt-1.5 font-mono"
                value={editSlug}
                onChange={(e) => setEditSlug(e.target.value)}
                required
                minLength={2}
                maxLength={50}
                pattern="[a-z0-9-]+"
                title="Lowercase letters, numbers and hyphens only"
              />
              <p className="text-muted-foreground mt-1 text-xs">
                Lowercase letters, numbers and hyphens.
              </p>
              {slugChanged ? (
                <p className="mt-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
                  Changing the slug from /{workspace.slug} breaks widget embeds and links that
                  use the old slug.
                </p>
              ) : null}
            </div>
            <div>
              <Label htmlFor={`edit-ws-owner-${workspace.id}`}>Owner</Label>
              <SearchableSelect
                id={`edit-ws-owner-${workspace.id}`}
                className="mt-1.5"
                value={editOwnerId}
                onChange={setEditOwnerId}
                options={owners.map((owner) => ({
                  value: owner.id,
                  label: owner.name,
                  sublabel: owner.email,
                }))}
                placeholder="Choose the workspace owner…"
                searchPlaceholder="Search by name or email…"
                emptyText="No users match."
              />
              {ownerChanged ? (
                <p className="text-muted-foreground mt-1.5 text-xs">
                  The new owner gets full OWNER access
                  {workspace.owner
                    ? `; ${workspace.owner.name} (${workspace.owner.email}) is demoted to ADMIN and keeps access.`
                    : "."}
                </p>
              ) : null}
            </div>
            {editError ? (
              <p className="text-destructive text-sm" role="alert">
                {editError}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={editPending}
                onClick={() => setEditOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={editPending}>
                {editPending ? "Saving…" : "Save changes"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={suspendOpen}
        onOpenChange={(open) => {
          if (!suspendPending) setSuspendOpen(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Suspend {workspace.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Members immediately lose access to this workspace, its channels stop processing
              and sending messages, and automation and AI turn off. Other workspaces in the
              organization are unaffected. All data is kept, members and channels still count
              toward plan limits while suspended, and you can resume anytime.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void suspend();
            }}
            className="flex flex-col gap-3"
          >
            <div>
              <Label htmlFor={`suspend-reason-${workspace.id}`}>Reason (optional)</Label>
              <Input
                id={`suspend-reason-${workspace.id}`}
                className="mt-1.5"
                value={suspendReason}
                onChange={(e) => setSuspendReason(e.target.value)}
                placeholder="Internal note, shown in admin only"
                maxLength={500}
              />
            </div>
            {suspendError ? (
              <p className="text-destructive text-sm" role="alert">
                {suspendError}
              </p>
            ) : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={suspendPending}>Cancel</AlertDialogCancel>
              <Button type="submit" disabled={suspendPending}>
                <Ban className="size-4" />
                {suspendPending ? "Suspending…" : "Suspend workspace"}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </span>
  );
}
