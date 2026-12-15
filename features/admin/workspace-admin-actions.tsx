"use client";

import { useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Ban, Pencil, Play } from "lucide-react";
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
import { Badge } from "@/components/ui/badge";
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
import { invalidateAdminQueries } from "@/features/admin/admin-queries";
import { UserPicker } from "@/features/admin/user-picker";
import { slugify } from "@/lib/slug";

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

async function sendJson(method: string, url: string, body: unknown): Promise<string | null> {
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
  return <Badge variant="warning">Suspended</Badge>;
}

/**
 * Per-workspace admin actions, shared by the Organizations page
 * workspace rows and the Workspaces page: Edit (name/owner; the
 * slug auto-derives from the name on rename), Suspend (confirm +
 * optional reason, no password — reversible), Resume (immediate,
 * like organization Restore).
 */
export function WorkspaceAdminActions({
  workspace,
  onChanged,
}: {
  workspace: AdminWorkspaceRow;
  /**
   * Called after a successful edit/suspend/resume. Server-paginated
   * lists pass their reload; default invalidates the organizations
   * and workspaces queries (both embed workspace rows).
   */
  onChanged?: () => void;
}) {
  const queryClient = useQueryClient();
  const notifyChanged = () => {
    if (onChanged) onChanged();
    else {
      void invalidateAdminQueries(queryClient, "organizations", "workspaces");
    }
  };
  const suspended = workspace.suspendedAt !== null;

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState(workspace.name);
  const [editOwnerId, setEditOwnerId] = useState(workspace.owner?.id ?? "");
  const [editError, setEditError] = useState<string | null>(null);
  const [editPending, setEditPending] = useState(false);

  const [suspendOpen, setSuspendOpen] = useState(false);
  const [suspendReason, setSuspendReason] = useState("");
  const [suspendError, setSuspendError] = useState<string | null>(null);
  const [suspendPending, setSuspendPending] = useState(false);

  const [resumeError, setResumeError] = useState<string | null>(null);
  const [resumePending, setResumePending] = useState(false);

  // Slug is derived server-side from the name on rename (deduped
  // with a -2/-3 suffix if taken); preview the base derivation.
  const nameChanged = editName.trim() !== workspace.name;
  const derivedSlug = nameChanged ? slugify(editName) : workspace.slug;
  const slugWillChange = derivedSlug !== workspace.slug;
  const ownerChanged = editOwnerId !== "" && editOwnerId !== (workspace.owner?.id ?? "");

  function openEdit() {
    setEditName(workspace.name);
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
      ownerUserId: editOwnerId,
    });
    setEditPending(false);
    if (error) {
      setEditError(error);
      return;
    }
    setEditOpen(false);
    notifyChanged();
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
    notifyChanged();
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
    notifyChanged();
  }

  return (
    <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`Edit workspace ${workspace.name}`}
        onClick={openEdit}
      >
        <Pencil className="size-4" />
        Edit
      </Button>
      {suspended ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={resumePending}
          aria-label={`Resume workspace ${workspace.name}`}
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
          aria-label={`Suspend workspace ${workspace.name}`}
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
        <span
          className="border-destructive/40 bg-destructive/5 text-destructive flex w-full items-start gap-1.5 rounded-lg border px-2.5 py-2 text-left text-xs"
          role="alert"
        >
          <AlertCircle className="mt-px size-3.5 shrink-0" aria-hidden="true" />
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
              Name and owner for “{workspace.name}”. The URL slug follows the name automatically.
              Suspended workspaces can be edited too.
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
              {slugWillChange ? (
                <p className="mt-1.5 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                  <AlertCircle className="mt-px size-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    URL slug will change from <span className="font-mono">/{workspace.slug}</span>{" "}
                    to <span className="font-mono">/{derivedSlug}</span> — widget embeds and links
                    using the old slug will break.
                  </span>
                </p>
              ) : (
                <p className="text-muted-foreground mt-1.5 text-xs">
                  Current URL slug: <span className="font-mono">/{workspace.slug}</span>
                </p>
              )}
            </div>
            <div>
              <Label htmlFor={`edit-ws-owner-${workspace.id}`}>Owner</Label>
              <UserPicker
                id={`edit-ws-owner-${workspace.id}`}
                className="mt-1.5"
                value={editOwnerId}
                onChange={setEditOwnerId}
                initialOption={workspace.owner}
              />
              {ownerChanged ? (
                <p className="mt-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                  The new owner gets full OWNER access
                  {workspace.owner
                    ? `; ${workspace.owner.name} (${workspace.owner.email}) is demoted to ADMIN and keeps access.`
                    : "."}
                </p>
              ) : (
                <p className="text-muted-foreground mt-1.5 text-xs">
                  Search by name or email — up to 10 matches are shown.
                </p>
              )}
            </div>
            {editError ? (
              <p
                className="border-destructive/40 bg-destructive/5 text-destructive flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm"
                role="alert"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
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
              Members immediately lose access to this workspace, its channels stop processing and
              sending messages, and automation and AI turn off. Other workspaces in the organization
              are unaffected. All data is kept, members and channels still count toward plan limits
              while suspended, and you can resume anytime.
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
                aria-describedby={`suspend-reason-help-${workspace.id}`}
                maxLength={500}
              />
              <p
                id={`suspend-reason-help-${workspace.id}`}
                className="text-muted-foreground mt-1.5 text-xs"
              >
                Shown next to the workspace in admin lists only — members never see it. Suspension
                is reversible with Resume.
              </p>
            </div>
            {suspendError ? (
              <p
                className="border-destructive/40 bg-destructive/5 text-destructive flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm"
                role="alert"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                {suspendError}
              </p>
            ) : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={suspendPending}>Cancel</AlertDialogCancel>
              <Button
                type="submit"
                disabled={suspendPending}
                className="bg-amber-500 text-white hover:bg-amber-600"
              >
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
