import Link from "next/link";

import { Button } from "@/components/ui/button";
import { AuthCard } from "@/features/auth/auth-card";

/**
 * Self-serve registration is closed (Phase B): accounts are created
 * by Nepal Tech (superadmin provisioning) or by workspace invitation.
 * The route stays so old links land on an explanation, not a 404.
 * Invitees create their account from the invitation link itself
 * (/accept-invite), never from here.
 */
export default function RegisterPage() {
  return (
    <AuthCard
      title="Accounts are created by Nepal Tech"
      description="Unified Inbox is set up for you by our team — there is no public sign-up."
    >
      <div className="flex flex-col gap-4 text-center">
        <p className="text-muted-foreground text-sm leading-relaxed">
          If Nepal Tech created an account for you, open the set-password email we sent. If you
          were invited to a workspace, open your invitation link. Otherwise, contact Nepal Tech
          to get started.
        </p>
        <Button asChild className="h-12 w-full rounded-full">
          <Link href="/login">Go to sign in</Link>
        </Button>
      </div>
    </AuthCard>
  );
}
