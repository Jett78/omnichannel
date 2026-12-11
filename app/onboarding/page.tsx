import { Hourglass } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Button } from "@/components/ui/button";
import { OnboardingWizard } from "@/features/workspaces/onboarding-wizard";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { workspaceService } from "@/services/workspace.service";

/**
 * Zero-workspace landing (Phase B: provisioning, not self-serve).
 *
 * Every "no workspace yet" redirect in the app lands here, and this
 * page decides:
 *  - pending invitation → /accept-invite (existing behavior);
 *  - platform admin → the create-workspace wizard (admins may still
 *    create workspaces directly);
 *  - everyone else → "your workspace is being set up" — Nepal Tech
 *    creates the workspace and adds them; there is nothing to fill in.
 */
export default async function OnboardingPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/api/session-expired");
  const workspaces = await workspaceService.listWorkspacesForUser(user.id);
  if (workspaces.length > 0) redirect("/dashboard");

  const pendingInvitations = await workspaceService.listPendingInvitationsForUser(user.id);
  if (pendingInvitations.length > 0) redirect("/accept-invite");

  const dbUser = await prisma.user.findUnique({
    where: { id: user.id },
    select: { isPlatformAdmin: true },
  });
  if (dbUser?.isPlatformAdmin) {
    return <OnboardingWizard userName={user.name} />;
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="bg-card w-full max-w-md rounded-2xl border p-6 text-center sm:p-8">
        <span className="bg-muted mx-auto flex size-12 items-center justify-center rounded-2xl">
          <Hourglass className="text-muted-foreground size-6" />
        </span>
        <h1 className="mt-4 text-xl font-bold tracking-tight">
          Your workspace is being set up
        </h1>
        <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
          Hi {user.name} — your account is ready, but Nepal Tech has not added you to a workspace
          yet. Once your workspace is set up, it will appear here automatically. If this takes
          longer than expected, contact Nepal Tech.
        </p>
        <Button asChild variant="outline" className="mt-6 rounded-full px-5">
          <Link href="/dashboard">Check again</Link>
        </Button>
      </div>
    </main>
  );
}
