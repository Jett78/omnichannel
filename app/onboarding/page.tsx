import { CirclePause, Hourglass, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { OnboardingWizard } from "@/features/workspaces/onboarding-wizard";
import { getWorkspaceAccessState } from "@/lib/active-workspace";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { workspaceService } from "@/services/workspace.service";

/**
 * Zero-access landing (Phase B: provisioning, not self-serve).
 *
 * Every "no usable workspace" redirect in the app lands here, and
 * this page decides:
 *  - has an available workspace → /dashboard;
 *  - pending invitation → /accept-invite (existing behavior);
 *  - platform admin → the create-workspace wizard (admins may still
 *    create workspaces directly);
 *  - memberships exist but every workspace is suspended →
 *    "temporarily suspended" (never show the internal reason);
 *  - memberships exist but every organization is soft-deleted →
 *    "no longer available" (restore is possible, so not "deleted");
 *  - no memberships at all → "your workspace is being set up" —
 *    Nepal Tech creates the workspace and adds them.
 */
export default async function OnboardingPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/api/session-expired");

  const access = await getWorkspaceAccessState(user.id);
  if (access.state === "active") redirect("/dashboard");

  const pendingInvitations = await workspaceService.listPendingInvitationsForUser(user.id);
  if (pendingInvitations.length > 0) redirect("/accept-invite");

  const dbUser = await prisma.user.findUnique({
    where: { id: user.id },
    select: { isPlatformAdmin: true },
  });
  if (dbUser?.isPlatformAdmin) {
    return <OnboardingWizard userName={user.name} />;
  }

  if (access.state === "suspended") {
    return (
      <AccessScreen
        icon={<CirclePause className="size-6 text-amber-600 dark:text-amber-400" />}
        iconClassName="bg-amber-50 dark:bg-amber-500/10"
        title="Your workspace has been temporarily suspended"
      >
        Hi {user.name} — access to {formatNames(access.workspaceNames)} has been paused by
        the administrator. Your data is safe and nothing has been deleted. Please contact
        Nepal Tech to restore access.
      </AccessScreen>
    );
  }

  if (access.state === "org-deleted") {
    return (
      <AccessScreen
        icon={<ShieldAlert className="text-destructive size-6" />}
        iconClassName="bg-destructive/10"
        title="Your workspace is no longer available"
      >
        Hi {user.name} — access to {formatNames(access.workspaceNames)} has been
        deactivated. If this is unexpected, please contact Nepal Tech.
      </AccessScreen>
    );
  }

  return (
    <AccessScreen
      icon={<Hourglass className="text-muted-foreground size-6" />}
      iconClassName="bg-muted"
      title="Your workspace is being set up"
    >
      Hi {user.name} — your account is ready, but Nepal Tech has not added you to a workspace
      yet. Once your workspace is set up, it will appear here automatically. If this takes
      longer than expected, contact Nepal Tech.
    </AccessScreen>
  );
}

function formatNames(names: string[]): string {
  const quoted = names.map((name) => `“${name}”`);
  if (quoted.length <= 2) return quoted.join(" and ");
  return `${quoted.slice(0, -1).join(", ")} and ${quoted[quoted.length - 1]}`;
}

function AccessScreen({
  icon,
  iconClassName,
  title,
  children,
}: {
  icon: ReactNode;
  iconClassName: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="bg-card w-full max-w-md rounded-2xl border p-6 text-center sm:p-8">
        <span
          className={`mx-auto flex size-12 items-center justify-center rounded-2xl ${iconClassName}`}
        >
          {icon}
        </span>
        <h1 className="mt-4 text-xl font-bold tracking-tight">{title}</h1>
        <p className="text-muted-foreground mt-2 text-sm leading-relaxed">{children}</p>
        <Button asChild variant="outline" className="mt-6 rounded-full px-5">
          <Link href="/dashboard">Check again</Link>
        </Button>
      </div>
    </main>
  );
}
